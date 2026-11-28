import { type Dependency, type Lockfile, parentsOf, workflowsUsing } from './lockfile.js';

export type ChangeKind = 'added' | 'removed' | 'updated' | 'modified';

export interface FieldChange {
  field: 'commit' | 'ref' | 'owner_id' | 'repo_id' | 'hostname' | 'uses' | 'key';
  before: string;
  after: string;
}

export interface DependencyChange {
  /**
   * added: new pin key for a repo that had no matching entry before.
   * removed: pin key gone, no replacement for that repo.
   * updated: pin key replaced by another key of the same repo (a version bump).
   * modified: same pin key, different recorded fields (a relock of `v4`, `main`...).
   */
  kind: ChangeKind;
  repo: string;
  before?: Dependency;
  after?: Dependency;
  fields: FieldChange[];
  /** True when the commit (the code that runs) is unchanged. */
  sameCommit: boolean;
  /** Workflows that use the new entry (or the removed one). */
  workflows: string[];
  /** Composite actions that pull this entry in. Empty for direct workflow dependencies. */
  parents: string[];
}

export interface WorkflowChange {
  path: string;
  kind: 'onboarded' | 'offboarded' | 'changed';
  added: string[];
  removed: string[];
}

export interface LockfileDiff {
  /** The lockfile did not exist on the base side. */
  created: boolean;
  /** The lockfile was deleted on the head side. */
  deleted: boolean;
  dependencies: DependencyChange[];
  workflows: WorkflowChange[];
}

const EMPTY: Lockfile = { version: '', workflows: new Map(), dependencies: new Map() };

function semverTuple(ref: string): number[] | undefined {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(ref);
  if (!m) return undefined;
  return [Number(m[1]), Number(m[2] ?? -1), Number(m[3] ?? -1)];
}

function compareRefs(a: Dependency, b: Dependency): number {
  const sa = semverTuple(a.ref);
  const sb = semverTuple(b.ref);
  if (sa && sb) {
    for (let i = 0; i < 3; i++) if (sa[i] !== sb[i]) return sa[i]! - sb[i]!;
  }
  return a.key.localeCompare(b.key);
}

function versionDistance(a: Dependency, b: Dependency): number {
  const sa = semverTuple(a.ref);
  const sb = semverTuple(b.ref);
  if (!sa || !sb) return 50;
  return Math.min(
    99,
    Math.abs(sa[0]! - sb[0]!) * 20 +
      Math.min(19, Math.abs(Math.max(sa[1]!, 0) - Math.max(sb[1]!, 0))),
  );
}

function fieldChanges(before: Dependency, after: Dependency): FieldChange[] {
  const out: FieldChange[] = [];
  if (before.key !== after.key) out.push({ field: 'key', before: before.key, after: after.key });
  if (before.ref !== after.ref) out.push({ field: 'ref', before: before.ref, after: after.ref });
  if (before.commit !== after.commit)
    out.push({ field: 'commit', before: before.commit, after: after.commit });
  if (before.ownerId !== after.ownerId)
    out.push({ field: 'owner_id', before: String(before.ownerId), after: String(after.ownerId) });
  if (before.repoId !== after.repoId)
    out.push({ field: 'repo_id', before: String(before.repoId), after: String(after.repoId) });
  if ((before.hostname ?? '') !== (after.hostname ?? ''))
    out.push({ field: 'hostname', before: before.hostname ?? '', after: after.hostname ?? '' });
  const bu = [...before.uses].sort().join(', ');
  const au = [...after.uses].sort().join(', ');
  if (bu !== au) out.push({ field: 'uses', before: bu, after: au });
  return out;
}

function overlap(a: string[], b: string[]): number {
  const set = new Set(a);
  return b.filter((x) => set.has(x)).length;
}

/** Structural diff of two lockfiles. Either side may be undefined (file missing). */
export function diffLockfiles(
  base: Lockfile | undefined,
  head: Lockfile | undefined,
): LockfileDiff {
  const b = base ?? EMPTY;
  const h = head ?? EMPTY;
  const changes: DependencyChange[] = [];

  const make = (kind: ChangeKind, before?: Dependency, after?: Dependency): DependencyChange => {
    const side = after ? h : b;
    const dep = (after ?? before)!;
    const fields = before && after ? fieldChanges(before, after) : [];
    return {
      kind,
      repo: dep.repo,
      before,
      after,
      fields,
      sameCommit: !!before && !!after && before.commit === after.commit,
      workflows: workflowsUsing(side, dep.key),
      parents: parentsOf(side, dep.key),
    };
  };

  // Same key on both sides: modified when any field differs.
  for (const [key, after] of h.dependencies) {
    const before = b.dependencies.get(key);
    if (before && fieldChanges(before, after).length > 0)
      changes.push(make('modified', before, after));
  }

  // Keys only on one side, grouped by repo so bumps pair up as "updated".
  const removedByRepo = new Map<string, Dependency[]>();
  const addedByRepo = new Map<string, Dependency[]>();
  for (const [key, dep] of b.dependencies) {
    if (!h.dependencies.has(key))
      removedByRepo.set(dep.repo, [...(removedByRepo.get(dep.repo) ?? []), dep]);
  }
  for (const [key, dep] of h.dependencies) {
    if (!b.dependencies.has(key))
      addedByRepo.set(dep.repo, [...(addedByRepo.get(dep.repo) ?? []), dep]);
  }

  const repos = new Set([...removedByRepo.keys(), ...addedByRepo.keys()]);
  for (const repo of [...repos].sort()) {
    const removed = [...(removedByRepo.get(repo) ?? [])].sort(compareRefs);
    const added = [...(addedByRepo.get(repo) ?? [])].sort(compareRefs);
    // Score every pair by how many workflows/parents they share; pair the best first.
    const pairs: { r: number; a: number; score: number }[] = [];
    removed.forEach((rd, r) => {
      const rUsers = [...workflowsUsing(b, rd.key), ...parentsOf(b, rd.key)];
      added.forEach((ad, a) => {
        const aUsers = [...workflowsUsing(h, ad.key), ...parentsOf(h, ad.key)];
        // Shared users first, then the same commit (a ref rename), then the nearest version.
        const score =
          overlap(rUsers, aUsers) * 1000 +
          (rd.commit === ad.commit ? 500 : 0) +
          (100 - versionDistance(rd, ad));
        pairs.push({ r, a, score });
      });
    });
    pairs.sort((x, y) => y.score - x.score || x.r - y.r || x.a - y.a);
    const usedR = new Set<number>();
    const usedA = new Set<number>();
    for (const p of pairs) {
      if (usedR.has(p.r) || usedA.has(p.a)) continue;
      usedR.add(p.r);
      usedA.add(p.a);
      changes.push(make('updated', removed[p.r], added[p.a]));
    }
    removed.forEach((d, i) => {
      if (!usedR.has(i)) changes.push(make('removed', d, undefined));
    });
    added.forEach((d, i) => {
      if (!usedA.has(i)) changes.push(make('added', undefined, d));
    });
  }

  const order: Record<ChangeKind, number> = { updated: 0, modified: 1, added: 2, removed: 3 };
  changes.sort(
    (x, y) =>
      order[x.kind] - order[y.kind] ||
      x.repo.localeCompare(y.repo) ||
      (x.after ?? x.before)!.key.localeCompare((y.after ?? y.before)!.key),
  );

  const workflows: WorkflowChange[] = [];
  const paths = new Set([...b.workflows.keys(), ...h.workflows.keys()]);
  for (const path of [...paths].sort()) {
    const before = b.workflows.get(path);
    const after = h.workflows.get(path);
    if (!before && after) workflows.push({ path, kind: 'onboarded', added: after, removed: [] });
    else if (before && !after)
      workflows.push({ path, kind: 'offboarded', added: [], removed: before });
    else if (before && after) {
      const added = after.filter((k) => !before.includes(k));
      const removed = before.filter((k) => !after.includes(k));
      if (added.length || removed.length) workflows.push({ path, kind: 'changed', added, removed });
    }
  }

  return { created: !base && !!head, deleted: !!base && !head, dependencies: changes, workflows };
}

/** Every dependency of a lockfile presented as an "added" change; used by audit mode. */
export function auditAll(lockfile: Lockfile): DependencyChange[] {
  return [...lockfile.dependencies.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((dep) => ({
      kind: 'added' as const,
      repo: dep.repo,
      after: dep,
      fields: [],
      sameCommit: false,
      workflows: workflowsUsing(lockfile, dep.key),
      parents: parentsOf(lockfile, dep.key),
    }));
}
