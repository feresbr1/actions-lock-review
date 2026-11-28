import { describe, expect, it } from 'vitest';
import { type DependencyChange, diffLockfiles } from '../src/diff.js';
import type { DependencyFacts } from '../src/inspect.js';
import { parseLockfile } from '../src/lockfile.js';
import {
  type RuleOptions,
  applyIgnores,
  dependencyFindings,
  formatAge,
  lockfileFindings,
} from '../src/rules.js';
import { entry, lock, sha } from './helpers.js';

const NOW = new Date('2026-11-28T12:00:00Z');
const opts: RuleOptions = { minAgeDays: 3, trustedOwners: ['actions', 'github'], now: NOW };

const okRepo = (
  over: Partial<NonNullable<DependencyFacts['repo']>> = {},
): DependencyFacts['repo'] => ({
  status: 'ok',
  fullName: 'acme/tool',
  id: 20,
  ownerId: 10,
  ownerLogin: 'acme',
  ownerType: 'Organization',
  archived: false,
  createdAt: '2020-01-01T00:00:00Z',
  stars: 1234,
  ...over,
});

function change(baseDeps: string | undefined, headDeps: string): DependencyChange {
  const base = baseDeps === undefined ? undefined : parseLockfile(lock(baseDeps));
  const d = diffLockfiles(base, parseLockfile(lock(headDeps)));
  return d.dependencies.find((c) => c.after)!;
}

const rules = (
  c: DependencyChange,
  facts: Partial<DependencyFacts>,
  o: Partial<RuleOptions> = {},
) =>
  dependencyFindings(c, { errors: [], repo: okRepo(), ...facts }, { ...opts, ...o }).map(
    (f) => `${f.severity}:${f.rule}`,
  );

const bump = () =>
  change(
    entry('acme/tool@v1.0.0', 'v1.0.0', sha('1')),
    entry('acme/tool@v1.1.0', 'v1.1.0', sha('2')),
  );

describe('dependencyFindings', () => {
  it('is quiet for a clean bump', () => {
    expect(
      rules(bump(), {
        reachable: true,
        refHead: sha('2'),
        refType: 'tag',
        commit: { date: '2026-11-01T00:00:00Z', verified: true },
        compare: {
          status: 'ahead',
          aheadBy: 3,
          behindBy: 0,
          files: 2,
          filesTruncated: false,
          additions: 5,
          deletions: 1,
          metadataChanged: false,
          workflowsChanged: false,
          url: 'u',
        },
        actions: [{ path: 'action.yml', using: 'node24', scanned: false }],
      }),
    ).toEqual([]);
  });

  it('flags a downgrade (rollback) and a diverged history', () => {
    const base = {
      aheadBy: 0,
      files: 1,
      filesTruncated: false,
      additions: 0,
      deletions: 0,
      metadataChanged: false,
      workflowsChanged: false,
      url: 'u',
    };
    expect(rules(bump(), { compare: { ...base, status: 'behind', behindBy: 4 } })).toEqual([
      'high:rollback',
    ]);
    expect(
      rules(bump(), { compare: { ...base, status: 'diverged', aheadBy: 2, behindBy: 4 } }),
    ).toEqual(['medium:history-diverged']);
  });

  it('flags identity changes in the diff and against GitHub', () => {
    const c = change(
      entry('acme/tool@v1', 'v1', sha('1'), 10, 20),
      entry('acme/tool@v1', 'v1', sha('1'), 99, 20),
    );
    expect(rules(c, {})).toEqual(['critical:identity-changed', 'critical:identity-mismatch']);
    const renamed = change(undefined, entry('acme/tool@v1', 'v1', sha('1')));
    expect(
      rules(renamed, { repo: okRepo({ fullName: 'acme-new/tool' }) }, { trustedOwners: ['acme'] }),
    ).toEqual(['low:repo-renamed']);
  });

  it('flags commits that are not on their ref, critical for exact release tags', () => {
    expect(rules(bump(), { reachable: false })).toEqual(['critical:commit-not-on-ref']);
    const floating = change(undefined, entry('acme/tool@v1', 'v1', sha('1')));
    expect(
      rules(floating, { reachable: false, refMissing: true }, { trustedOwners: ['acme'] }),
    ).toEqual(['high:commit-not-on-ref']);
  });

  it('distinguishes a moved release tag from a floating ref moving on', () => {
    expect(rules(bump(), { reachable: true, refHead: sha('9'), refType: 'tag' })).toEqual([
      'high:tag-moved',
    ]);
    const major = change(undefined, entry('acme/tool@v1', 'v1', sha('1')));
    expect(
      rules(
        major,
        { reachable: true, refHead: sha('9'), refType: 'tag' },
        { trustedOwners: ['acme'] },
      ),
    ).toEqual(['info:ref-advanced']);
    const branch = change(undefined, entry('acme/tool@main', 'main', sha('1')));
    expect(
      rules(
        branch,
        { reachable: true, refHead: sha('9'), refType: 'branch' },
        { trustedOwners: ['acme'] },
      ),
    ).toEqual(['info:ref-advanced', 'low:branch-ref']);
  });

  it('applies the freshness cooldown, softer for trusted owners', () => {
    const fresh = { commit: { date: '2026-11-27T12:00:00Z' } };
    expect(rules(bump(), fresh)).toEqual(['medium:fresh-commit']);
    expect(rules(bump(), fresh, { trustedOwners: ['acme'] })).toEqual(['low:fresh-commit']);
    expect(rules(bump(), fresh, { minAgeDays: 0 })).toEqual([]);
    expect(rules(bump(), { commit: { date: '2026-11-20T00:00:00Z' } })).toEqual([]);
  });

  it('does not call a pure ref rename fresh', () => {
    const rename = change(
      entry('acme/tool@v1', 'v1', sha('1')),
      entry('acme/tool@v1.0.0', 'v1.0.0', sha('1')),
    );
    expect(rules(rename, { commit: { date: '2026-11-28T00:00:00Z' } })).toEqual([]);
  });

  it('flags outdated Node runtimes and unpinned container images', () => {
    expect(
      rules(bump(), { actions: [{ path: 'action.yml', using: 'node20', scanned: false }] }),
    ).toEqual(['medium:dead-runtime']);
    expect(
      rules(bump(), { actions: [{ path: 'sub/action.yml', using: 'node16', scanned: true }] }),
    ).toEqual(['low:dead-runtime']);
    expect(
      rules(bump(), {
        actions: [
          { path: 'action.yml', using: 'docker', image: 'docker://alpine:3', scanned: false },
        ],
      }),
    ).toEqual(['medium:unpinned-image']);
    expect(
      rules(bump(), {
        actions: [
          {
            path: 'action.yml',
            using: 'docker',
            image: `docker://alpine@sha256:${'a'.repeat(64)}`,
            scanned: false,
          },
        ],
      }),
    ).toEqual([]);
  });

  it('describes new third-party actions, archived and young repos', () => {
    const added = change(undefined, entry('acme/tool@v1.0.0', 'v1.0.0', sha('1')));
    expect(
      rules(added, { repo: okRepo({ archived: true, createdAt: '2026-11-20T00:00:00Z' }) }),
    ).toEqual(['medium:archived', 'medium:young-repo', 'info:new-action']);
    expect(rules(added, {}, { trustedOwners: ['acme'] })).toEqual([]);
    expect(rules(added, {}, { homeOwnerId: 10 })).toEqual([]);
  });

  it('treats unreadable repos of your own org as private actions', () => {
    const added = change(undefined, entry('acme/tool@v1.0.0', 'v1.0.0', sha('1'), 10, 20));
    expect(rules(added, { repo: { status: 'missing' } })).toEqual(['medium:repo-unavailable']);
    expect(rules(added, { repo: { status: 'missing' } }, { homeOwnerId: 10 })).toEqual([
      'info:repo-unavailable',
    ]);
  });

  it('only checks identity offline', () => {
    const c = change(
      entry('acme/tool@v1', 'v1', sha('1'), 10, 20),
      entry('acme/tool@v1', 'v1', sha('2'), 10, 21),
    );
    expect(dependencyFindings(c, undefined, opts).map((f) => f.rule)).toEqual(['identity-changed']);
  });
});

describe('lockfileFindings', () => {
  it('flags a deleted lockfile and workflows that silently lost their pins', () => {
    const base = parseLockfile(
      lock('', "    '.github/workflows/a.yml': []\n    '.github/workflows/b.yml': []\n"),
    );
    const head = parseLockfile(lock('', "    '.github/workflows/a.yml': []\n"));
    expect(lockfileFindings(diffLockfiles(base, head), () => true).map((f) => f.rule)).toEqual([
      'workflow-unlocked',
    ]);
    expect(lockfileFindings(diffLockfiles(base, head), () => false)).toEqual([]);
    expect(lockfileFindings(diffLockfiles(base, undefined), () => true).map((f) => f.rule)).toEqual(
      ['lockfile-deleted'],
    );
  });
});

describe('applyIgnores', () => {
  const f = (rule: string, repo?: string) => ({
    rule,
    repo,
    severity: 'high' as const,
    title: '',
    detail: '',
  });
  it('matches rule ids, repos, rule:repo pairs and owner wildcards', () => {
    const all = [
      f('fresh-commit', 'a/b'),
      f('rollback', 'a/b'),
      f('archived', 'c/d'),
      f('dead-runtime', 'e/f'),
    ];
    const { kept, ignored } = applyIgnores(all, ['fresh-commit', 'archived:c/d', 'e/*']);
    expect(kept.map((x) => x.rule)).toEqual(['rollback']);
    expect(ignored).toHaveLength(3);
    expect(applyIgnores(all, ['A/B']).kept).toHaveLength(2);
  });
});

describe('formatAge', () => {
  it('formats durations compactly', () => {
    expect([
      formatAge(0.0001),
      formatAge(0.5),
      formatAge(3),
      formatAge(100),
      formatAge(1000),
      formatAge(undefined),
    ]).toEqual(['1 min', '12 h', '3 d', '3 mo', '3 y', 'unknown']);
  });
});
