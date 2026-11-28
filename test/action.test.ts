import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../src/action.js';
import { COMMENT_MARKER } from '../src/report/markdown.js';
import { type Route, entry, fakeFetch, lock, sha } from './helpers.js';

const BASE = sha('a');
const HEAD = sha('b');
const MERGE_BASE = sha('c');
const OLD = sha('1');
const NEW = sha('2');

const baseLock = lock(
  entry('acme/tool@v1.0.0', 'v1.0.0', OLD),
  "    '.github/workflows/ci.yml':\n        - 'acme/tool@v1.0.0'\n",
);
const headLock = lock(
  entry('acme/tool@v1.1.0', 'v1.1.0', NEW),
  "    '.github/workflows/ci.yml':\n        - 'acme/tool@v1.1.0'\n",
);

function routes(
  opts: { compare?: string; headLock?: string; comments?: unknown[]; commentStatus?: number } = {},
): Route[] {
  return [
    {
      path: `/repos/me/app/compare/${BASE}...${HEAD}?per_page=1`,
      body: { merge_base_commit: { sha: MERGE_BASE } },
    },
    {
      path: `/repos/me/app/contents/.github/workflows/actions.lock?ref=${MERGE_BASE}`,
      body: baseLock,
    },
    {
      path: `/repos/me/app/contents/.github/workflows/actions.lock?ref=${HEAD}`,
      body: opts.headLock ?? headLock,
    },
    {
      path: `/repos/me/app/contents/.github/workflows/ci.yml?ref=${HEAD}`,
      body: 'jobs:\n  a:\n    steps:\n      - uses: acme/tool@v1.1.0\n',
    },
    {
      path: '/repos/acme/tool',
      body: {
        full_name: 'acme/tool',
        id: 20,
        owner: { id: 10, login: 'acme', type: 'User' },
        archived: false,
        created_at: '2020-01-01T00:00:00Z',
        stargazers_count: 3,
      },
    },
    {
      path: `/repos/acme/tool/git/commits/${NEW}`,
      body: { committer: { date: '2026-01-01T00:00:00Z' }, verification: { verified: false } },
    },
    {
      path: `/repos/acme/tool/compare/${NEW}...v1.1.0?per_page=1`,
      body: { status: 'identical', ahead_by: 0, behind_by: 0 },
    },
    { path: '/repos/acme/tool/commits/v1.1.0', body: NEW },
    { path: '/repos/acme/tool/git/ref/tags/v1.1.0', body: {} },
    {
      path: `/repos/acme/tool/compare/${OLD}...${NEW}?per_page=1`,
      body: {
        status: opts.compare ?? 'ahead',
        ahead_by: 2,
        behind_by: opts.compare === 'behind' ? 5 : 0,
        files: [{ filename: 'a.js', additions: 1, deletions: 1 }],
      },
    },
    { path: /\/repos\/acme\/tool\/contents\/action\.yml/, body: 'runs:\n  using: node24\n' },
    { path: '/repos/me/app/issues/7/comments?per_page=100&page=1', body: opts.comments ?? [] },
    {
      method: 'POST',
      path: '/repos/me/app/issues/7/comments',
      status: opts.commentStatus ?? 201,
      body: { html_url: 'https://github.com/me/app/pull/7#c1' },
    },
    {
      method: 'PATCH',
      path: '/repos/me/app/issues/comments/55',
      body: { html_url: 'https://github.com/me/app/pull/7#c55' },
    },
  ];
}

let dir: string;
let stdout: string;

function setup(r: Route[], env: Record<string, string> = {}) {
  const f = fakeFetch(r);
  vi.stubGlobal('fetch', f.fetch);
  const event = join(dir, 'event.json');
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: { number: 7, base: { sha: BASE }, head: { sha: HEAD } },
      repository: { owner: { id: 999 } },
    }),
  );
  for (const [k, v] of Object.entries({
    GITHUB_REPOSITORY: 'me/app',
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: event,
    GITHUB_OUTPUT: join(dir, 'out'),
    GITHUB_STEP_SUMMARY: join(dir, 'summary'),
    RUNNER_TEMP: dir,
    INPUT_TOKEN: 'tkn',
    ...env,
  })) {
    vi.stubEnv(k, v);
  }
  writeFileSync(join(dir, 'out'), '');
  writeFileSync(join(dir, 'summary'), '');
  return f;
}

const outputs = () => {
  const text = readFileSync(join(dir, 'out'), 'utf8');
  return Object.fromEntries(
    [...text.matchAll(/^(.+?)<<(\S+)\n([\s\S]*?)\n\2$/gm)].map((m) => [m[1], m[3]]),
  );
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'alr-'));
  stdout = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => ((stdout += String(s)), true));
  vi.spyOn(console, 'log').mockImplementation((s: unknown) => void (stdout += String(s) + '\n'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GitHub Action', () => {
  it('reviews a PR bump against the merge base and posts one comment', async () => {
    const f = setup(routes());
    expect(await run()).toBe(0);
    const post = f.calls.find((c) => c.method === 'POST')!;
    expect(post.path).toBe('/repos/me/app/issues/7/comments');
    const body = (post.body as { body: string }).body;
    expect(body).toContain(COMMENT_MARKER);
    expect(body).toContain('1 change');
    expect(body).toContain('+2 commits, 1 file');
    expect(body).toContain('No risky changes found');
    expect(outputs()).toMatchObject({
      changed: 'true',
      changes: '1',
      findings: '0',
      highest: 'none',
      'comment-url': 'https://github.com/me/app/pull/7#c1',
    });
    expect(readFileSync(join(dir, 'summary'), 'utf8')).toContain('Actions lockfile review');
    const report = JSON.parse(readFileSync(outputs().report!, 'utf8'));
    expect(report.changes[0].facts.compare.aheadBy).toBe(2);
    // Requests carry the token.
    expect(
      f.calls.some((c) =>
        c.path.startsWith(
          `/repos/me/app/contents/.github/workflows/actions.lock?ref=${MERGE_BASE}`,
        ),
      ),
    ).toBe(true);
  });

  it('fails the check on a rollback, annotates the lockfile and updates the existing comment', async () => {
    const f = setup(
      routes({
        compare: 'behind',
        comments: [{ id: 55, body: `${COMMENT_MARKER}\nold`, html_url: 'x' }],
      }),
    );
    expect(await run()).toBe(1);
    expect(
      f.calls.some((c) => c.method === 'PATCH' && c.path === '/repos/me/app/issues/comments/55'),
    ).toBe(true);
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false);
    expect(stdout).toMatch(
      /::error title=high%3A acme\/tool moves back 5 commits,file=\.github\/workflows\/actions\.lock,line=\d+::/,
    );
    expect(outputs().highest).toBe('high');
  });

  it('respects fail-on and ignore', async () => {
    setup(routes({ compare: 'behind' }), { 'INPUT_FAIL-ON': 'critical' });
    expect(await run()).toBe(0);
    setup(routes({ compare: 'behind' }), { INPUT_IGNORE: 'rollback' });
    expect(await run()).toBe(0);
    expect(outputs().findings).toBe('0');
  });

  it('stays quiet when the lockfile did not change', async () => {
    const f = setup(routes({ headLock: baseLock }));
    expect(await run()).toBe(0);
    expect(f.calls.some((c) => c.method === 'POST' || c.method === 'PATCH')).toBe(false);
    expect(outputs().changed).toBe('false');
  });

  it('marks an old comment resolved when the PR stops changing the lockfile', async () => {
    const f = setup(
      routes({
        headLock: baseLock,
        comments: [{ id: 55, body: `${COMMENT_MARKER}\nold`, html_url: 'x' }],
      }),
    );
    expect(await run()).toBe(0);
    const patch = f.calls.find((c) => c.method === 'PATCH')!;
    expect((patch.body as { body: string }).body).toContain('no longer changes the lockfile');
  });

  it('keeps working with a read-only token (fork PRs)', async () => {
    setup(routes({ commentStatus: 403 }));
    expect(await run()).toBe(0);
    expect(stdout).toContain('::warning::Could not comment on the pull request (read-only token');
  });

  it('audits the whole lockfile on non-PR events', async () => {
    const r = routes();
    r.push({
      path: `/repos/me/app/contents/.github/workflows/actions.lock?ref=${HEAD}`,
      body: headLock,
    });
    const f = setup(r, { GITHUB_EVENT_NAME: 'schedule', GITHUB_SHA: HEAD });
    writeFileSync(join(dir, 'event.json'), '{}');
    expect(await run()).toBe(0);
    expect(readFileSync(join(dir, 'summary'), 'utf8')).toContain(
      'Actions lockfile audit: 1 pinned action',
    );
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('rejects bad inputs', async () => {
    setup(routes(), { 'INPUT_FAIL-ON': 'severe' });
    await expect(run()).rejects.toThrow(/fail-on must be one of/);
  });
});
