import type { Review, ReviewedChange } from '../review.js';
import { type Finding, type Severity, SEVERITIES } from '../rules.js';
import {
  SEVERITY_LABEL,
  changeSummary,
  codeDelta,
  commitAge,
  counts,
  runtimes,
  shortSha,
} from './common.js';

export const COMMENT_MARKER = '<!-- actions-lock-review -->';
const MAX_LENGTH = 60_000;

const ICON: Record<Severity, string> = {
  critical: '🔴',
  high: '🟠',
  medium: '🟡',
  low: '🔵',
  info: '⚪',
};

const KIND_ICON: Record<ReviewedChange['kind'], string> = {
  updated: '⬆️',
  modified: '🔁',
  added: '➕',
  removed: '➖',
};

export interface MarkdownOptions {
  failOn: Severity | 'never';
  failed: boolean;
  /** e.g. "base 1a2b3c4 → head 5d6e7f8" */
  context?: string;
  serverUrl?: string;
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

function repoLink(repo: string, server: string): string {
  return `[\`${repo}\`](${server}/${repo})`;
}

function refLink(repo: string, ref: string, server: string): string {
  return `[\`${esc(ref)}\`](${server}/${repo}/tree/${encodeURI(ref)})`;
}

function commitLink(repo: string, sha: string, server: string): string {
  return `[\`${shortSha(sha)}\`](${server}/${repo}/commit/${sha})`;
}

function changeCell(c: ReviewedChange, server: string): string {
  const s = changeSummary(c);
  const repo = c.repo;
  const a = c.after;
  const b = c.before;
  switch (c.kind) {
    case 'added':
      return `${refLink(repo, a!.ref, server)} ${commitLink(repo, a!.commit, server)}`;
    case 'removed':
      return `~~${esc(b!.ref)}~~ removed`;
    case 'modified':
      if (b!.commit !== a!.commit)
        return `${refLink(repo, a!.ref, server)} relocked ${commitLink(repo, b!.commit, server)} → ${commitLink(repo, a!.commit, server)}`;
      return `${refLink(repo, a!.ref, server)} ${esc(s.note ?? '')}`;
    case 'updated':
      if (b!.commit === a!.commit)
        return `\`${esc(b!.pinRef)}\` → \`${esc(a!.pinRef)}\` (same code)`;
      if (b!.ref === a!.ref)
        return `${refLink(repo, a!.ref, server)} ${commitLink(repo, b!.commit, server)} → ${commitLink(repo, a!.commit, server)}`;
      return `\`${esc(b!.ref)}\` → ${refLink(repo, a!.ref, server)} ${commitLink(repo, a!.commit, server)}`;
  }
}

function diffCell(c: ReviewedChange): string {
  const text = codeDelta(c);
  const cmp = c.facts?.compare;
  if (cmp && text) return `[${text}](${cmp.url})`;
  if (
    !text &&
    c.before &&
    c.after &&
    c.before.commit !== c.after.commit &&
    c.before.repo === c.after.repo
  ) {
    return `[compare](https://github.com/${c.repo}/compare/${c.before.commit.slice(0, 12)}...${c.after.commit.slice(0, 12)})`;
  }
  return text || '—';
}

function signedCell(c: ReviewedChange): string {
  const v = c.facts?.commit?.verified;
  if (v === undefined) return '—';
  return v ? '✅' : '✖️';
}

function worst(c: ReviewedChange): string {
  if (c.findings.length === 0) return c.facts || c.kind === 'removed' ? '✅' : '';
  const top = SEVERITIES.find((s) => c.findings.some((f) => f.severity === s))!;
  return ICON[top];
}

function findingLine(f: Finding): string {
  return `- ${ICON[f.severity]} **${SEVERITY_LABEL[f.severity]}** · ${f.title}  \n  ${f.detail} <sub>\`${f.rule}\`</sub>`;
}

function summaryLine(review: Review, opts: MarkdownOptions): string {
  const c = counts(review.findings);
  const parts = SEVERITIES.filter((s) => s !== 'info' && c[s] > 0).map((s) => `${c[s]} ${s}`);
  if (review.findings.length === 0 || parts.length === 0) {
    return review.mode === 'audit'
      ? '✅ **No risky pins found.**'
      : '✅ **No risky changes found.** Review the code diffs below like any other dependency bump.';
  }
  if (opts.failed)
    return `⛔ **${parts.join(', ')}**: this check fails at \`fail-on: ${opts.failOn}\`.`;
  return `⚠️ **${parts.join(', ')}**: review before merging.`;
}

export function renderMarkdown(review: Review, opts: MarkdownOptions): string {
  const server = opts.serverUrl ?? 'https://github.com';
  const out: string[] = [COMMENT_MARKER];
  const diff = review.diff;

  if (review.parseError) {
    out.push(
      '### 🔒 Actions lockfile review',
      '',
      `⛔ **\`${review.lockfilePath}\` cannot be parsed.**`,
      '',
    );
    out.push(...review.findings.map(findingLine));
    return out.join('\n');
  }

  const n = review.changes.length;
  const title =
    review.mode === 'audit'
      ? `### 🔒 Actions lockfile audit: ${n} pinned action${n === 1 ? '' : 's'}`
      : diff?.deleted
        ? '### 🔒 Actions lockfile review: lockfile deleted'
        : `### 🔒 Actions lockfile review: ${n} change${n === 1 ? '' : 's'}${diff?.created ? ' (new lockfile)' : ''}`;
  out.push(title, '', summaryLine(review, opts), '');

  const nonInfo = review.findings.filter((f) => f.severity !== 'info');
  const info = review.findings.filter((f) => f.severity === 'info');
  if (nonInfo.length > 0) out.push(...nonInfo.map(findingLine), '');

  const rows = review.changes;
  if (rows.length > 0) {
    const table: string[] = [
      '| | Action | Change | Code | Commit age | Runtime | Signed |',
      '|:-:|---|---|---|---|---|:-:|',
    ];
    for (const c of rows) {
      table.push(
        `| ${worst(c) || KIND_ICON[c.kind]} | ${KIND_ICON[c.kind]} ${repoLink(c.repo, server)} | ${changeCell(c, server)} | ${diffCell(c)} | ${commitAge(c) || '—'} | ${esc(runtimes(c)) || '—'} | ${signedCell(c)} |`,
      );
    }
    const collapse = rows.length > 15 || review.mode === 'audit';
    if (collapse)
      out.push(
        `<details${review.mode === 'audit' ? '' : ' open'}><summary>All ${rows.length} entries</summary>`,
        '',
      );
    out.push(...table, '');
    if (collapse) out.push('</details>', '');
  }

  if (info.length > 0) {
    out.push(`<details><summary>${info.length} note${info.length === 1 ? '' : 's'}</summary>`, '');
    out.push(...info.map(findingLine), '', '</details>', '');
  }

  if (review.mode === 'diff' && diff) {
    const lines = new Map<string, string>();
    for (const wf of diff.workflows) {
      if (wf.kind === 'onboarded') lines.set(wf.path, `now locked (${wf.added.length} pins)`);
      if (wf.kind === 'offboarded') lines.set(wf.path, 'no longer locked');
    }
    const affected = new Map<string, Set<string>>();
    for (const c of review.changes) {
      for (const w of c.workflows) {
        if (lines.has(w) && !affected.has(w)) continue;
        if (!affected.has(w)) affected.set(w, new Set());
        affected.get(w)!.add(c.repo);
      }
    }
    for (const [w, repos] of affected) {
      lines.set(
        w,
        `uses changed ${[...repos]
          .sort()
          .map((r) => `\`${r}\``)
          .join(', ')}`,
      );
    }
    if (lines.size > 0) {
      out.push(`<details><summary>Workflows affected (${lines.size})</summary>`, '');
      for (const [w, text] of [...lines].sort((a, b) => a[0].localeCompare(b[0])))
        out.push(`- \`${w}\`: ${text}`);
      out.push('', '</details>', '');
    }
  }

  if (review.warnings.length > 0) {
    out.push(
      `<details><summary>${review.warnings.length} check${review.warnings.length === 1 ? '' : 's'} could not run</summary>`,
      '',
    );
    out.push(...review.warnings.slice(0, 30).map((w) => `- ${esc(w)}`), '', '</details>', '');
  }

  const footer = [
    'Reviewed by [actions-lock-review](https://github.com/feresbr1/actions-lock-review)',
    opts.context,
    review.ignored.length ? `${review.ignored.length} ignored` : '',
    `fail-on: ${opts.failOn}`,
  ].filter(Boolean);
  out.push(`<sub>${footer.join(' · ')}</sub>`);

  let md = out.join('\n');
  if (md.length > MAX_LENGTH) {
    md =
      md.slice(0, MAX_LENGTH) +
      '\n\n… report truncated; see the job summary or the JSON report for everything.';
  }
  return md;
}
