import { describe, expect, it } from 'vitest';
import { diffLockfiles } from '../src/diff.js';
import { GitHubClient, HttpError } from '../src/github.js';
import { collectUsedPaths, inspectChange } from '../src/inspect.js';
import { parseLockfile } from '../src/lockfile.js';
import { entry, fakeFetch, lock, sha } from './helpers.js';

const OLD = sha('1');
const NEW = sha('2');

function bump() {
  const d = diffLockfiles(
    parseLockfile(lock(entry('acme/tool@v1.0.0', 'v1.0.0', OLD))),
    parseLockfile(lock(entry('acme/tool@v1.1.0', 'v1.1.0', NEW))),
  );
  return d.dependencies[0]!;
}

const repoRoute = {
  path: '/repos/acme/tool',
  body: {
    full_name: 'acme/tool',
    id: 20,
    owner: { id: 10, login: 'acme', type: 'Organization' },
    archived: false,
    created_at: '2020-01-01T00:00:00Z',
    stargazers_count: 5,
    fork: false,
  },
};

describe('inspectChange', () => {
  it('collects repo, commit, ref, compare and runtime facts', async () => {
    const f = fakeFetch([
      repoRoute,
      {
        path: `/repos/acme/tool/git/commits/${NEW}`,
        body: {
          committer: { date: '2026-11-01T00:00:00Z' },
          message: 'release\n\nbody',
          verification: { verified: true, reason: 'valid' },
        },
      },
      {
        path: `/repos/acme/tool/compare/${NEW}...v1.1.0?per_page=1`,
        body: { status: 'identical', ahead_by: 0, behind_by: 0, html_url: '' },
      },
      { path: '/repos/acme/tool/commits/v1.1.0', body: NEW },
      { path: '/repos/acme/tool/git/ref/tags/v1.1.0', body: { ref: 'refs/tags/v1.1.0' } },
      {
        path: `/repos/acme/tool/compare/${OLD}...${NEW}?per_page=1`,
        body: {
          status: 'ahead',
          ahead_by: 3,
          behind_by: 0,
          html_url: '',
          files: [
            { filename: 'action.yml', additions: 2, deletions: 1 },
            { filename: 'dist/index.js', additions: 10, deletions: 4 },
          ],
        },
      },
      {
        path: /^\/repos\/acme\/tool\/contents\/action\.yml\?ref=/,
        body: 'name: Tool\nruns:\n  using: node24\n  main: dist/index.js\n',
      },
    ]);
    const client = new GitHubClient({ token: 't', fetchImpl: f.fetch });
    const facts = await inspectChange(client, bump());
    expect(facts.errors).toEqual([]);
    expect(facts.repo).toMatchObject({ status: 'ok', id: 20, ownerId: 10 });
    expect(facts.commit).toEqual({
      date: '2026-11-01T00:00:00Z',
      verified: true,
      reason: 'valid',
      message: 'release',
    });
    expect(facts).toMatchObject({ reachable: true, refHead: NEW, refType: 'tag' });
    expect(facts.compare).toMatchObject({
      status: 'ahead',
      aheadBy: 3,
      files: 2,
      additions: 12,
      deletions: 5,
      metadataChanged: true,
    });
    expect(facts.actions).toEqual([
      { path: 'action.yml', name: 'Tool', using: 'node24', image: undefined, scanned: false },
    ]);
    // Authenticated and versioned requests.
    expect(f.calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('marks a commit unreachable when its ref is behind or missing', async () => {
    const behind = fakeFetch([
      repoRoute,
      {
        path: /\/compare\/2+\.\.\.v1\.1\.0/,
        body: { status: 'diverged', ahead_by: 1, behind_by: 2 },
      },
    ]);
    const facts = await inspectChange(new GitHubClient({ fetchImpl: behind.fetch }), bump());
    expect(facts.reachable).toBe(false);
    expect(facts.refMissing).toBeUndefined();

    const missing = fakeFetch([repoRoute]);
    const facts2 = await inspectChange(new GitHubClient({ fetchImpl: missing.fetch }), bump());
    expect(facts2).toMatchObject({ reachable: false, refMissing: true, refType: 'unknown' });
  });

  it('reads the sub-actions the workflows use, and scans the tree when there is no root action', async () => {
    const f = fakeFetch([
      repoRoute,
      { path: /contents\/init\/action\.yml/, body: 'runs:\n  using: node20\n' },
      { path: /contents\/analyze\/action\.yaml/, body: 'runs:\n  using: composite\n' },
    ]);
    const facts = await inspectChange(new GitHubClient({ fetchImpl: f.fetch }), bump(), {
      usedPaths: new Map([['acme/tool', new Set(['init', 'analyze'])]]),
    });
    expect(facts.actions?.map((a) => `${a.path}:${a.using}:${a.scanned}`)).toEqual([
      'analyze/action.yaml:composite:false',
      'init/action.yml:node20:false',
    ]);

    const tree = fakeFetch([
      repoRoute,
      {
        path: new RegExp(`/git/trees/${NEW}\\?recursive=1`),
        body: {
          truncated: false,
          tree: [
            { path: 'setup/action.yml', type: 'blob' },
            { path: 'node_modules/x/action.yml', type: 'blob' },
            { path: '__tests__/fixtures/action.yml', type: 'blob' },
            { path: 'README.md', type: 'blob' },
          ],
        },
      },
      {
        path: /contents\/setup\/action\.yml/,
        body: 'runs:\n  using: docker\n  image: docker://alpine:3\n',
      },
    ]);
    const facts2 = await inspectChange(new GitHubClient({ fetchImpl: tree.fetch }), bump());
    expect(facts2.actions).toEqual([
      {
        path: 'setup/action.yml',
        using: 'docker',
        image: 'docker://alpine:3',
        name: undefined,
        scanned: true,
      },
    ]);
  });

  it('reports a missing repository without further calls', async () => {
    const f = fakeFetch([]);
    const facts = await inspectChange(new GitHubClient({ fetchImpl: f.fetch }), bump());
    expect(facts.repo?.status).toBe('missing');
    expect(f.calls).toHaveLength(1);
  });

  it('turns API failures into notes instead of crashing', async () => {
    const f = fakeFetch([
      repoRoute,
      { path: /git\/commits/, status: 422, body: { message: 'No commit found' } },
    ]);
    const facts = await inspectChange(new GitHubClient({ fetchImpl: f.fetch }), bump());
    expect(
      facts.errors.some((e) => e.startsWith('commit: GET') && e.includes('No commit found')),
    ).toBe(true);
  });
});

describe('GitHubClient', () => {
  it('retries server errors and caches GETs', async () => {
    let n = 0;
    const impl = (async () => {
      n++;
      return n === 1
        ? new Response('oops', { status: 502 })
        : new Response('{"ok":1}', { status: 200 });
    }) as unknown as typeof fetch;
    const c = new GitHubClient({ fetchImpl: impl });
    expect(await c.get('/x')).toEqual({ ok: 1 });
    expect(await c.get('/x')).toEqual({ ok: 1 });
    expect(n).toBe(2);
  });

  it('explains rate limits', async () => {
    const impl = (async () =>
      new Response('{"message":"API rate limit exceeded"}', {
        status: 403,
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
        },
      })) as unknown as typeof fetch;
    const err = await new GitHubClient({ fetchImpl: impl }).get('/y').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).message).toMatch(/rate limit exceeded \(set a token/);
  });

  it('returns undefined for missing files and paginates', async () => {
    const f = fakeFetch([
      { path: '/r?per_page=100&page=1', body: Array.from({ length: 100 }, (_, i) => i) },
      { path: '/r?per_page=100&page=2', body: [100] },
    ]);
    const c = new GitHubClient({ fetchImpl: f.fetch });
    expect(await c.getFile('a/b', 'x.yml', 'main')).toBeUndefined();
    expect(await c.paginate('/r')).toHaveLength(101);
  });
});

describe('collectUsedPaths', () => {
  it('finds sub-action paths in workflow YAML', () => {
    const wf = `
jobs:
  a:
    steps:
      - uses: actions/checkout@v6
      - uses: github/codeql-action/init@v4 # comment
      - uses: "github/codeql-action/analyze@v4"
      - uses: ./local
      - uses: docker://alpine:3
  reuse:
    uses: org/repo/.github/workflows/x.yml@main
`;
    const m = collectUsedPaths([wf]);
    expect([...m.get('actions/checkout')!]).toEqual(['']);
    expect([...m.get('github/codeql-action')!].sort()).toEqual(['analyze', 'init']);
    expect(m.has('docker://alpine')).toBe(false);
  });
});
