import type { ReviewedChange } from '../review.js';
import { type Severity, formatAge } from '../rules.js';

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

export function counts(findings: { severity: Severity }[]): Record<Severity, number> {
  const c: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) c[f.severity]++;
  return c;
}

export const shortSha = (sha: string) => sha.slice(0, 7);

export function changeSummary(c: ReviewedChange): { from?: string; to?: string; note?: string } {
  const b = c.before;
  const a = c.after;
  switch (c.kind) {
    case 'updated':
      if (b!.ref === a!.ref && b!.commit === a!.commit)
        return { from: b!.pinRef, to: a!.pinRef, note: 'same code' };
      if (b!.ref === a!.ref)
        return { from: `${b!.ref}@${shortSha(b!.commit)}`, to: shortSha(a!.commit) };
      return { from: b!.ref, to: a!.ref, note: c.sameCommit ? 'same code' : undefined };
    case 'modified':
      if (b!.commit !== a!.commit)
        return {
          from: `${a!.ref}@${shortSha(b!.commit)}`,
          to: shortSha(a!.commit),
          note: 'relocked',
        };
      return { to: a!.ref, note: c.fields.map((f) => f.field).join(', ') + ' changed' };
    case 'added':
      return { to: `${a!.ref} (${shortSha(a!.commit)})` };
    case 'removed':
      return { from: b!.ref };
  }
}

export function commitAge(c: ReviewedChange, now = new Date()): string {
  const d = c.facts?.commit?.date;
  if (!d) return '';
  return formatAge((now.getTime() - Date.parse(d)) / 86_400_000);
}

export function runtimes(c: ReviewedChange): string {
  const metas = c.facts?.actions;
  if (!metas || metas.length === 0) return '';
  const set = [...new Set(metas.map((m) => m.using ?? '?'))];
  return set.join(', ');
}

export function codeDelta(c: ReviewedChange): string {
  if (c.kind === 'added' || c.kind === 'removed') return '';
  if (c.sameCommit) return 'same commit';
  const cmp = c.facts?.compare;
  if (!cmp) return '';
  if (cmp.status === 'behind') return `${cmp.behindBy} back`;
  if (cmp.status === 'identical') return 'same commit';
  const files = `${cmp.files}${cmp.filesTruncated ? '+' : ''} file${cmp.files === 1 ? '' : 's'}`;
  const commits =
    cmp.status === 'diverged'
      ? `${cmp.aheadBy} ahead / ${cmp.behindBy} back`
      : `+${cmp.aheadBy} commit${cmp.aheadBy === 1 ? '' : 's'}`;
  return `${commits}, ${files}`;
}
