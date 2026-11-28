import { type DependencyChange, type LockfileDiff, auditAll, diffLockfiles } from './diff.js';
import type { GitHubClient } from './github.js';
import { type DependencyFacts, collectUsedPaths, inspectChange } from './inspect.js';
import { type Lockfile, LockfileError, parseLockfile } from './lockfile.js';
import {
  type Finding,
  type RuleOptions,
  type Severity,
  applyIgnores,
  dependencyFindings,
  lockfileFindings,
  severityRank,
  sortFindings,
} from './rules.js';

export interface ReviewInput {
  mode: 'diff' | 'audit';
  /** Base lockfile text (undefined = file missing). Ignored in audit mode. */
  baseText?: string;
  /** Head lockfile text (undefined = file missing). */
  headText?: string;
  lockfilePath: string;
  /** Reads a workflow file on the head side; undefined when missing. */
  readHeadFile?: (path: string) => Promise<string | undefined>;
  client?: GitHubClient;
  rules: RuleOptions;
  ignore?: string[];
}

export interface ReviewedChange extends DependencyChange {
  facts?: DependencyFacts;
  findings: Finding[];
}

export interface Review {
  mode: 'diff' | 'audit';
  lockfilePath: string;
  online: boolean;
  diff?: LockfileDiff;
  changes: ReviewedChange[];
  findings: Finding[];
  ignored: Finding[];
  highest?: Severity;
  /** Head lockfile failed to parse. */
  parseError?: LockfileError;
  noLockfile: boolean;
  /** Notes about checks that could not run. */
  warnings: string[];
  apiRequests: number;
}

function safeParse(
  text: string | undefined,
  side: string,
): { lock?: Lockfile; error?: LockfileError } {
  if (text === undefined) return {};
  try {
    return { lock: parseLockfile(text) };
  } catch (e) {
    const err = e instanceof LockfileError ? e : new LockfileError((e as Error).message);
    err.message = `${side} lockfile: ${err.message}`;
    return { error: err };
  }
}

export async function review(input: ReviewInput): Promise<Review> {
  const warnings: string[] = [];
  const result: Review = {
    mode: input.mode,
    lockfilePath: input.lockfilePath,
    online: !!input.client,
    changes: [],
    findings: [],
    ignored: [],
    noLockfile: false,
    warnings,
    apiRequests: 0,
  };

  const head = safeParse(input.headText, 'head');
  if (head.error) {
    result.parseError = head.error;
    const f: Finding = {
      rule: 'invalid-lockfile',
      severity: 'high',
      title: 'The lockfile cannot be parsed',
      detail: `${head.error.message}. GitHub rejects an invalid lockfile, so onboarded workflows will not run. Regenerate it with \`gh actions-lock\` instead of editing it by hand.`,
      line: head.error.line,
    };
    result.findings = [f];
    result.highest = f.severity;
    return result;
  }

  let changes: DependencyChange[];
  if (input.mode === 'audit') {
    if (!head.lock) {
      result.noLockfile = true;
      return result;
    }
    changes = auditAll(head.lock);
  } else {
    const base = safeParse(input.baseText, 'base');
    if (base.error) warnings.push(`${base.error.message} (treating the base as empty)`);
    if (!base.lock && !head.lock) {
      result.noLockfile = true;
      return result;
    }
    result.diff = diffLockfiles(base.lock, head.lock);
    changes = result.diff.dependencies;
  }

  // Which sub-actions do the head workflows actually use? Lets the runtime check read the right files.
  let usedPaths: Map<string, Set<string>> | undefined;
  const workflowExists = new Map<string, boolean>();
  if (input.readHeadFile) {
    const paths = new Set<string>();
    if (head.lock) for (const p of head.lock.workflows.keys()) paths.add(p);
    for (const wf of result.diff?.workflows ?? []) paths.add(wf.path);
    const texts: string[] = [];
    await Promise.all(
      [...paths].map(async (p) => {
        try {
          const text = await input.readHeadFile!(p);
          workflowExists.set(p, text !== undefined);
          if (text !== undefined) texts.push(text);
        } catch {
          /* unknown */
        }
      }),
    );
    usedPaths = collectUsedPaths(texts);
  }

  const light = input.mode === 'audit' && changes.length > 60;
  if (light)
    warnings.push(
      `Large lockfile (${changes.length} entries): skipped runtime checks for some entries.`,
    );

  const reviewed: ReviewedChange[] = await Promise.all(
    changes.map(async (change) => {
      let facts: DependencyFacts | undefined;
      if (input.client && change.after) {
        facts = await inspectChange(input.client, change, { usedPaths, light });
        for (const e of facts.errors) warnings.push(`${change.after.key}: ${e}`);
      }
      return { ...change, facts, findings: dependencyFindings(change, facts, input.rules) };
    }),
  );

  const all = [
    ...(result.diff ? lockfileFindings(result.diff, (p) => workflowExists.get(p)) : []),
    ...reviewed.flatMap((c) => c.findings),
  ];
  const { kept, ignored } = applyIgnores(sortFindings(all), input.ignore ?? []);
  const ignoredSet = new Set(ignored);
  for (const c of reviewed) c.findings = c.findings.filter((f) => !ignoredSet.has(f));

  result.changes = reviewed;
  result.findings = kept;
  result.ignored = ignored;
  result.highest = kept.reduce<Severity | undefined>(
    (h, f) => (!h || severityRank(f.severity) > severityRank(h) ? f.severity : h),
    undefined,
  );
  result.apiRequests = input.client?.requests ?? 0;
  if (!input.client) warnings.push('Offline: only the lockfile itself was checked, not GitHub.');
  return result;
}

export function shouldFail(review: Review, failOn: Severity | 'never'): boolean {
  if (failOn === 'never' || !review.highest) return false;
  return severityRank(review.highest) >= severityRank(failOn);
}

/** True when the diff contains anything worth showing. */
export function hasChanges(review: Review): boolean {
  if (review.mode === 'audit') return true;
  if (review.parseError) return true;
  const d = review.diff;
  return !!d && (d.created || d.deleted || d.dependencies.length > 0 || d.workflows.length > 0);
}
