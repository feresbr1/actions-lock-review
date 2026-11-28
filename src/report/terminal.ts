import type { Review } from '../review.js';
import { type Severity, SEVERITIES } from '../rules.js';
import { SEVERITY_LABEL, changeSummary, codeDelta, commitAge, counts, runtimes } from './common.js';

export interface TerminalOptions {
  color: boolean;
  context?: string;
  failOn: Severity | 'never';
  failed: boolean;
}

export function renderTerminal(review: Review, opts: TerminalOptions): string {
  const c = (code: string) => (s: string) => (opts.color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const bold = c('1');
  const dim = c('2');
  const red = c('31');
  const green = c('32');
  const yellow = c('33');
  const blue = c('34');
  const magenta = c('35');
  const sevColor: Record<Severity, (s: string) => string> = {
    critical: (s) => bold(red(s)),
    high: red,
    medium: yellow,
    low: blue,
    info: dim,
  };
  const out: string[] = [];
  out.push(
    `${bold('actions-lock-review')}  ${review.lockfilePath}${opts.context ? dim(`  (${opts.context})`) : ''}`,
  );
  out.push('');

  if (review.noLockfile) {
    out.push(
      `  No lockfile at ${review.lockfilePath}. Create one with ${bold('gh actions-lock')}.`,
    );
    return out.join('\n');
  }

  if (!review.parseError) {
    if (review.changes.length === 0 && !(review.diff?.workflows.length || review.diff?.deleted)) {
      out.push(green('  No lockfile changes.'));
    }
    const marks = {
      updated: blue('↑'),
      modified: magenta('↻'),
      added: green('+'),
      removed: red('-'),
    };
    const width = Math.min(40, Math.max(10, ...review.changes.map((x) => x.repo.length)));
    for (const ch of review.changes) {
      const s = changeSummary(ch);
      const change =
        [s.from, s.to].filter(Boolean).join(' → ') + (s.note ? dim(` (${s.note})`) : '');
      const extra = [codeDelta(ch), commitAge(ch) && `${commitAge(ch)} old`, runtimes(ch)]
        .filter(Boolean)
        .join(dim(' · '));
      const top = ch.findings.find(() => true);
      out.push(
        `  ${marks[ch.kind]} ${ch.repo.padEnd(width)}  ${change}${extra ? dim('  ') + extra : ''}${top ? '  ' + sevColor[top.severity]('●') : ''}`,
      );
    }
    for (const wf of review.diff?.workflows ?? []) {
      if (wf.kind !== 'changed') out.push(`  ${dim('workflow')} ${wf.path} ${dim(wf.kind)}`);
    }
  }

  if (review.findings.length > 0) {
    out.push('');
    for (const f of review.findings) {
      out.push(
        `  ${sevColor[f.severity](SEVERITY_LABEL[f.severity].toUpperCase().padEnd(8))} ${f.title.replace(/`/g, '')} ${dim(`[${f.rule}]`)}`,
      );
      out.push(`  ${' '.repeat(8)} ${dim(f.detail.replace(/`/g, ''))}`);
    }
  }

  if (review.warnings.length > 0) {
    out.push('');
    for (const w of review.warnings.slice(0, 10)) out.push(dim(`  note: ${w}`));
    if (review.warnings.length > 10) out.push(dim(`  … ${review.warnings.length - 10} more notes`));
  }

  out.push('');
  const n = counts(review.findings);
  const summary = SEVERITIES.filter((s) => n[s] > 0)
    .map((s) => sevColor[s](`${n[s]} ${s}`))
    .join(', ');
  const verdict = opts.failed ? red(`fails at --fail-on ${opts.failOn}`) : green('ok');
  out.push(
    `  ${summary || green('no findings')}  ${dim('·')} ${verdict}${review.ignored.length ? dim(` · ${review.ignored.length} ignored`) : ''}`,
  );
  return out.join('\n');
}

export function toJson(review: Review): unknown {
  return {
    mode: review.mode,
    lockfile: review.lockfilePath,
    online: review.online,
    highest: review.highest ?? null,
    counts: counts(review.findings),
    findings: review.findings,
    ignored: review.ignored,
    changes: review.changes.map((c) => ({
      kind: c.kind,
      repo: c.repo,
      before: c.before ? { key: c.before.key, ref: c.before.ref, commit: c.before.commit } : null,
      after: c.after ? { key: c.after.key, ref: c.after.ref, commit: c.after.commit } : null,
      fields: c.fields,
      sameCommit: c.sameCommit,
      workflows: c.workflows,
      parents: c.parents,
      facts: c.facts ?? null,
      findings: c.findings.map((f) => f.rule),
    })),
    workflows: review.diff?.workflows ?? [],
    warnings: review.warnings,
    error: review.parseError?.message ?? null,
  };
}
