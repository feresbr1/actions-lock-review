import { describe, expect, it } from 'vitest';
import { COMMENT_MARKER, renderMarkdown } from '../src/report/markdown.js';
import { renderTerminal, toJson } from '../src/report/terminal.js';
import { review } from '../src/review.js';
import { entry, fixture, lock, sha } from './helpers.js';

const rules = { minAgeDays: 3, trustedOwners: ['actions', 'github'] };

describe('reports', () => {
  it('renders an offline review of a real bump', async () => {
    const r = await review({
      mode: 'diff',
      baseText: fixture('backstage-before.lock'),
      headText: fixture('backstage-after.lock'),
      lockfilePath: '.github/workflows/actions.lock',
      rules,
    });
    const md = renderMarkdown(r, { failOn: 'high', failed: false });
    expect(md.startsWith(COMMENT_MARKER)).toBe(true);
    expect(md).toContain('Actions lockfile review: 1 change');
    expect(md).toContain('No risky changes found');
    expect(md).toContain(
      '[compare](https://github.com/github/gh-aw-actions/compare/53d0749e1942...b907753c079d)',
    );
    expect(md).toContain('Workflows affected');
    const text = renderTerminal(r, { color: false, failOn: 'high', failed: false });
    expect(text).toContain('github/gh-aw-actions  v1.2.2 → v1.4.0');
    expect(text).toContain('no findings');
    expect(JSON.stringify(toJson(r))).toContain('"kind":"updated"');
  });

  it('renders findings, failure state and identity changes offline', async () => {
    const r = await review({
      mode: 'diff',
      baseText: lock(entry('a/b@v1', 'v1', sha('1'), 1, 2)),
      headText: lock(entry('a/b@v1', 'v1', sha('1'), 3, 2)),
      lockfilePath: 'actions.lock',
      rules,
    });
    expect(r.highest).toBe('critical');
    const md = renderMarkdown(r, { failOn: 'high', failed: true });
    expect(md).toContain('⛔ **1 critical**: this check fails at `fail-on: high`.');
    expect(md).toContain('🔴 **Critical**');
    expect(renderTerminal(r, { color: true, failOn: 'high', failed: true })).toContain('\x1b[');
  });

  it('explains an unparseable head lockfile', async () => {
    const r = await review({
      mode: 'diff',
      baseText: lock(''),
      headText: 'dependencies: [',
      lockfilePath: 'x.lock',
      rules,
    });
    expect(r.findings.map((f) => f.rule)).toEqual(['invalid-lockfile']);
    expect(renderMarkdown(r, { failOn: 'high', failed: true })).toContain('cannot be parsed');
  });

  it('handles a repo without any lockfile', async () => {
    const r = await review({ mode: 'diff', lockfilePath: 'x.lock', rules });
    expect(r.noLockfile).toBe(true);
    expect(renderTerminal(r, { color: false, failOn: 'high', failed: false })).toContain(
      'gh actions-lock',
    );
  });

  it('truncates very large comments', async () => {
    let deps = '';
    for (let i = 0; i < 700; i++)
      deps += entry(
        `owner${i}/some-long-action-name-${i}@v1.0.${i}`,
        `v1.0.${i}`,
        sha(String(i % 10)),
      );
    const r = await review({
      mode: 'diff',
      baseText: lock(''),
      headText: lock(deps),
      lockfilePath: 'x',
      rules,
    });
    const md = renderMarkdown(r, { failOn: 'high', failed: false });
    expect(md.length).toBeLessThan(61_000);
    expect(md).toContain('report truncated');
  });
});
