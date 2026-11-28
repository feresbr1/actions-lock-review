import { describe, expect, it } from 'vitest';
import { auditAll, diffLockfiles } from '../src/diff.js';
import { parseLockfile } from '../src/lockfile.js';
import { entry, fixture, lock, sha } from './helpers.js';

const wf = (path: string, pins: string[]) =>
  `    '${path}':\n${pins.map((p) => `        - '${p}'\n`).join('') || '        []\n'}`;

describe('diffLockfiles', () => {
  it('turns a real Renovate bump into one "updated" change (backstage)', () => {
    const d = diffLockfiles(
      parseLockfile(fixture('backstage-before.lock')),
      parseLockfile(fixture('backstage-after.lock')),
    );
    expect(d.dependencies).toHaveLength(1);
    const c = d.dependencies[0]!;
    expect(c.kind).toBe('updated');
    expect(c.before?.ref).toBe('v1.2.2');
    expect(c.after?.ref).toBe('v1.4.0');
    expect(c.fields.map((f) => f.field)).toEqual(['key', 'ref', 'commit']);
    expect(c.workflows.length).toBeGreaterThan(0);
    expect(d.workflows.every((w) => w.kind === 'changed')).toBe(true);
  });

  it('reports nothing for identical files', () => {
    const text = fixture('real-nats-server.lock');
    const d = diffLockfiles(parseLockfile(text), parseLockfile(text));
    expect(d.dependencies).toEqual([]);
    expect(d.workflows).toEqual([]);
  });

  it('pairs a ref rename with the same commit and marks it as same code', () => {
    const base = parseLockfile(
      lock(entry('a/b@v6', 'v6', sha('1')), wf('.github/workflows/ci.yml', ['a/b@v6'])),
    );
    const head = parseLockfile(
      lock(entry('a/b@v6.0.2', 'v6.0.2', sha('1')), wf('.github/workflows/ci.yml', ['a/b@v6.0.2'])),
    );
    const [c] = diffLockfiles(base, head).dependencies;
    expect(c).toMatchObject({ kind: 'updated', sameCommit: true });
  });

  it('pairs each removed version with the nearest added one', () => {
    const base = parseLockfile(
      lock(entry('a/b@v3.0.0', 'v3.0.0', sha('1')) + entry('a/b@v5.0.0', 'v5.0.0', sha('2'))),
    );
    const head = parseLockfile(
      lock(entry('a/b@v3.1.0', 'v3.1.0', sha('3')) + entry('a/b@v5.2.0', 'v5.2.0', sha('4'))),
    );
    const pairs = diffLockfiles(base, head).dependencies.map(
      (c) => `${c.before?.ref}->${c.after?.ref}`,
    );
    expect(pairs.sort()).toEqual(['v3.0.0->v3.1.0', 'v5.0.0->v5.2.0']);
  });

  it('classifies modified, added and removed entries', () => {
    const base = parseLockfile(
      lock(entry('a/b@main', 'main', sha('1')) + entry('c/d@v1', 'v1', sha('2'))),
    );
    const head = parseLockfile(
      lock(
        entry('a/b@main', 'main', sha('3'), 10, 20, ['e/f@v2']) + entry('e/f@v2', 'v2', sha('4')),
      ),
    );
    const d = diffLockfiles(base, head);
    expect(d.dependencies.map((c) => `${c.kind}:${(c.after ?? c.before)!.key}`)).toEqual([
      'modified:a/b@main',
      'added:e/f@v2',
      'removed:c/d@v1',
    ]);
    expect(d.dependencies[0]!.fields.map((f) => f.field)).toEqual(['commit', 'uses']);
    expect(d.dependencies[1]!.parents).toEqual(['a/b@main']);
  });

  it('detects owner_id / repo_id changes on the same key', () => {
    const base = parseLockfile(lock(entry('a/b@v1', 'v1', sha('1'), 10, 20)));
    const head = parseLockfile(lock(entry('a/b@v1', 'v1', sha('1'), 11, 20)));
    const [c] = diffLockfiles(base, head).dependencies;
    expect(c!.kind).toBe('modified');
    expect(c!.fields).toEqual([{ field: 'owner_id', before: '10', after: '11' }]);
  });

  it('reports workflow onboarding and offboarding', () => {
    const base = parseLockfile(
      lock('', wf('.github/workflows/a.yml', []) + wf('.github/workflows/b.yml', [])),
    );
    const head = parseLockfile(
      lock('', wf('.github/workflows/a.yml', []) + wf('.github/workflows/c.yml', [])),
    );
    expect(diffLockfiles(base, head).workflows.map((w) => `${w.kind}:${w.path}`)).toEqual([
      'offboarded:.github/workflows/b.yml',
      'onboarded:.github/workflows/c.yml',
    ]);
  });

  it('knows when the lockfile was created or deleted', () => {
    const l = parseLockfile(lock(entry('a/b@v1', 'v1', sha('1'))));
    expect(diffLockfiles(undefined, l)).toMatchObject({ created: true, deleted: false });
    expect(diffLockfiles(l, undefined)).toMatchObject({ created: false, deleted: true });
    expect(diffLockfiles(l, undefined).dependencies[0]!.kind).toBe('removed');
  });

  it('auditAll lists every entry', () => {
    const l = parseLockfile(fixture('real-nats-server.lock'));
    expect(auditAll(l)).toHaveLength(l.dependencies.size);
  });
});
