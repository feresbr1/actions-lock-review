import { describe, expect, it } from 'vitest';
import {
  LockfileError,
  parseLockfile,
  parentsOf,
  parsePin,
  workflowsUsing,
} from '../src/lockfile.js';
import { fixture } from './helpers.js';

describe('parsePin', () => {
  it('parses owner/repo@ref and lowercases owner and repo', () => {
    expect(parsePin('Actions/Checkout@v4')).toMatchObject({
      repo: 'actions/checkout',
      ref: 'v4',
      key: 'actions/checkout@v4',
    });
  });
  it('keeps ref case but lowercases full SHAs', () => {
    expect(parsePin('a/b@Release/V1')?.ref).toBe('Release/V1');
    expect(parsePin(`a/b@${'A'.repeat(40)}`)?.ref).toBe('a'.repeat(40));
  });
  it('accepts the v0.0.1 digest suffix', () => {
    expect(parsePin(`a/b@v1:sha1-${'f'.repeat(40)}`)).toMatchObject({
      key: 'a/b@v1',
      digest: `sha1-${'f'.repeat(40)}`,
    });
  });
  it('rejects sub-paths and malformed pins', () => {
    for (const bad of ['a/b/c@v1', 'a@v1', 'a/b@', '@v1', 'a/b'])
      expect(parsePin(bad)).toBeUndefined();
  });
});

describe('parseLockfile', () => {
  it('parses a real lockfile (nats-io/nats-server)', () => {
    const lock = parseLockfile(fixture('real-nats-server.lock'));
    expect(lock.version).toBe('v0.0.3');
    expect(lock.workflows.get('.github/workflows/claude.yml')).toEqual([]);
    expect(lock.workflows.get('.github/workflows/cov.yaml')).toContain('actions/checkout@v7.0.1');
    const checkout = lock.dependencies.get('actions/checkout@v7.0.1')!;
    expect(checkout).toMatchObject({
      ref: 'v7.0.1',
      commit: '3d3c42e5aac5ba805825da76410c181273ba90b1',
      algo: 'sha1',
      ownerId: 44036562,
      repoId: 197814629,
    });
    expect(checkout.line).toBeGreaterThan(40);
    // SHA-pinned entries record the tag they resolved from.
    const bySha = lock.dependencies.get(
      'actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd',
    )!;
    expect(bySha.ref).toBe('v6.0.2');
    expect(bySha.pinRef).toBe('de0fac2e4500dabe0009e67214ff5f5447ce83dd');
  });

  it('records composite uses and answers who depends on what', () => {
    const lock = parseLockfile(fixture('real-backstage.lock'));
    expect(lock.dependencies.size).toBe(35);
    const parentsWithUses = [...lock.dependencies.values()].filter((d) => d.uses.length > 0);
    expect(parentsWithUses.length).toBeGreaterThan(0);
    const child = parentsWithUses[0]!.uses[0]!;
    expect(parentsOf(lock, child)).toContain(parentsWithUses[0]!.key);
    expect(workflowsUsing(lock, 'github/gh-aw-actions@v1.4.0').length).toBeGreaterThan(0);
  });

  it('reads legacy v0.0.1 files (tag/branch fields, digest in the key)', () => {
    const text = [
      'version: v0.0.1',
      'workflows:',
      `  .github/workflows/a.yml: ['actions/checkout@v4:sha1-${'a'.repeat(40)}']`,
      'dependencies:',
      `  actions/checkout@v4:sha1-${'a'.repeat(40)}:`,
      '    tag: v4.2.2',
      `    commit: sha1-${'a'.repeat(40)}`,
      '    owner_id: 1',
      '    repo_id: 2',
    ].join('\n');
    const lock = parseLockfile(text);
    expect(lock.workflows.get('.github/workflows/a.yml')).toEqual(['actions/checkout@v4']);
    expect(lock.dependencies.get('actions/checkout@v4')).toMatchObject({
      ref: 'v4.2.2',
      commit: 'a'.repeat(40),
    });
  });

  it('treats an empty file as an empty lockfile', () => {
    expect(parseLockfile('').dependencies.size).toBe(0);
    expect(parseLockfile('# just a comment\n').workflows.size).toBe(0);
  });

  it('reports problems with a line number', () => {
    const missingCommit =
      "version: 'v0.0.3'\ndependencies:\n  'a/b@v1':\n    ref: v1\n    owner_id: 1\n    repo_id: 2\n";
    expect(() => parseLockfile(missingCommit)).toThrowError(
      /line 3: dependency a\/b@v1 has no commit/,
    );
    const badIds = `dependencies:\n  'a/b@v1':\n    ref: v1\n    commit: sha1-${'a'.repeat(40)}\n    owner_id: x\n    repo_id: 2\n`;
    expect(() => parseLockfile(badIds)).toThrowError(/owner_id and repo_id/);
    const badKey = `dependencies:\n  'nope':\n    ref: v1\n`;
    expect(() => parseLockfile(badKey)).toThrowError(LockfileError);
    expect(() => parseLockfile('version: [unclosed')).toThrowError(LockfileError);
    expect(() => parseLockfile('- a\n- b\n')).toThrowError(/top level/);
    const badDigest = `dependencies:\n  'a/b@v1':\n    ref: v1\n    commit: md5-abc\n    owner_id: 1\n    repo_id: 2\n`;
    expect(() => parseLockfile(badDigest)).toThrowError(/algo-prefixed digest/);
  });
});
