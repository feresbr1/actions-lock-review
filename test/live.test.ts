/**
 * Live checks against the real GitHub API. Run with `npm run test:live` (uses GITHUB_TOKEN,
 * GH_TOKEN or `gh auth token`). Skipped otherwise so the default suite stays offline.
 */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { GitHubClient } from '../src/github.js';
import { review } from '../src/review.js';
import { fixture } from './helpers.js';

const live = process.env.LIVE === '1';
function token(): string | undefined {
  if (process.env.GITHUB_TOKEN || process.env.GH_TOKEN)
    return process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  } catch {
    return undefined;
  }
}

describe.skipIf(!live)('live GitHub API', () => {
  const rules = { minAgeDays: 0, trustedOwners: ['actions', 'github'] };

  it('reviews a real lockfile bump from backstage/backstage', async () => {
    const r = await review({
      mode: 'diff',
      baseText: fixture('backstage-before.lock'),
      headText: fixture('backstage-after.lock'),
      lockfilePath: '.github/workflows/actions.lock',
      client: new GitHubClient({ token: token() }),
      rules,
    });
    const c = r.changes[0]!;
    expect(c.facts?.repo?.id).toBe(1156386970);
    expect(c.facts?.compare).toMatchObject({ status: 'ahead', aheadBy: 4 });
    expect(c.facts?.reachable).toBe(true);
    expect(c.facts?.commit?.verified).toBe(true);
    expect(r.findings).toEqual([]);
  }, 60_000);

  it('catches every risky pattern in the scenario lockfiles', async () => {
    const r = await review({
      mode: 'diff',
      baseText: fixture('scenario-base.lock'),
      headText: fixture('scenario-head.lock'),
      lockfilePath: '.github/workflows/actions.lock',
      client: new GitHubClient({ token: token() }),
      rules,
    });
    const got = r.findings.map((f) => `${f.rule}:${f.repo ?? ''}`).sort();
    expect(got).toEqual(
      [
        'archived:actions/create-release',
        'branch-ref:actions/upload-artifact',
        'commit-not-on-ref:actions/checkout',
        'dead-runtime:actions/cache',
        'dead-runtime:actions/checkout',
        'dead-runtime:actions/checkout',
        'dead-runtime:actions/create-release',
        'dead-runtime:actions/setup-node',
        'identity-changed:actions/cache',
        'identity-mismatch:actions/cache',
        'identity-mismatch:actions/setup-node',
        'ref-advanced:actions/upload-artifact',
        'repo-unavailable:nonexistent-owner-zz9/nope',
        'rollback:actions/checkout',
        'tag-moved:actions/checkout',
        'workflow-unlocked:',
      ].sort(),
    );
  }, 60_000);
});
