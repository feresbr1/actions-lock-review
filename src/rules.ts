import type { DependencyChange, LockfileDiff } from './diff.js';
import type { DependencyFacts } from './inspect.js';
import { isFullSha } from './lockfile.js';

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export type Severity = (typeof SEVERITIES)[number];

export function severityRank(s: Severity): number {
  return SEVERITIES.length - SEVERITIES.indexOf(s);
}

export interface Finding {
  /** Stable rule id, usable in the `ignore` input. */
  rule: string;
  severity: Severity;
  /** `owner/repo` the finding is about, when it is about a dependency. */
  repo?: string;
  /** Pin key the finding is about. */
  key?: string;
  title: string;
  detail: string;
  /** Line in the head lockfile to annotate. */
  line?: number;
}

export interface RuleOptions {
  /** Commits younger than this many days are reported as fresh. 0 disables the rule. */
  minAgeDays: number;
  /** Owners whose new actions are not called out as new third-party code. */
  trustedOwners: string[];
  /** Owner id of the repository being reviewed: its own private actions are expected to be unreadable. */
  homeOwnerId?: number;
  now?: Date;
}

/** Node runtimes that GitHub-hosted runners no longer execute. */
const DEAD_NODE = new Set(['node12', 'node16', 'node20']);
const EXACT_SEMVER = /^v?\d+\.\d+\.\d+([-+].*)?$/;

const short = (sha: string) => sha.slice(0, 7);
const DAY = 86_400_000;

function age(date: string | undefined, now: Date): number | undefined {
  if (!date) return undefined;
  const t = Date.parse(date);
  return Number.isNaN(t) ? undefined : (now.getTime() - t) / DAY;
}

export function formatAge(days: number | undefined): string {
  if (days === undefined) return 'unknown';
  if (days < 1 / 24) return `${Math.max(1, Math.round(days * 24 * 60))} min`;
  if (days < 1) return `${Math.round(days * 24)} h`;
  if (days < 60) return `${Math.round(days)} d`;
  if (days < 730) return `${Math.round(days / 30)} mo`;
  return `${Math.round(days / 365)} y`;
}

/** Findings about the lockfile as a whole (created, deleted, workflows on/offboarded). */
export function lockfileFindings(
  diff: LockfileDiff,
  headWorkflowExists: (path: string) => boolean | undefined,
): Finding[] {
  const out: Finding[] = [];
  if (diff.deleted) {
    out.push({
      rule: 'lockfile-deleted',
      severity: 'high',
      title: 'The lockfile is deleted',
      detail:
        'Workflows lose their pins: tags and branches are resolved again at run time, so a moved tag runs new code without review. If an organization ruleset requires a lockfile, these workflows will stop running.',
    });
  }
  for (const wf of diff.workflows) {
    if (wf.kind === 'offboarded' && !diff.deleted) {
      const exists = headWorkflowExists(wf.path);
      if (exists !== false) {
        out.push({
          rule: 'workflow-unlocked',
          severity: 'medium',
          title: `\`${wf.path}\` is no longer locked`,
          detail:
            'The workflow was removed from the lockfile but the workflow file still exists, so its actions are resolved from mutable tags again.',
        });
      }
    }
  }
  return out;
}

/** Findings for one dependency change, given what GitHub told us about it. */
export function dependencyFindings(
  change: DependencyChange,
  facts: DependencyFacts | undefined,
  opts: RuleOptions,
): Finding[] {
  const out: Finding[] = [];
  const now = opts.now ?? new Date();
  const dep = change.after;
  if (!dep) return out; // removed entries run nothing
  const before = change.before;
  const push = (f: Omit<Finding, 'repo' | 'key' | 'line'>) =>
    out.push({ ...f, repo: dep.repo, key: dep.key, line: dep.line });

  // 1. Identity: the numeric IDs tie a name to the original owner and repository.
  if (before && (before.ownerId !== dep.ownerId || before.repoId !== dep.repoId)) {
    const what = [
      before.ownerId !== dep.ownerId ? `owner_id ${before.ownerId} → ${dep.ownerId}` : '',
      before.repoId !== dep.repoId ? `repo_id ${before.repoId} → ${dep.repoId}` : '',
    ]
      .filter(Boolean)
      .join(', ');
    push({
      rule: 'identity-changed',
      severity: 'critical',
      title: `\`${dep.repo}\` now points at a different ${before.ownerId !== dep.ownerId ? 'owner' : 'repository'}`,
      detail: `${what}. The same name now belongs to a different account or repository, which is how a deleted or renamed name is taken over (repojacking). GitHub's docs say to investigate before merging.`,
    });
  }

  const repo = facts?.repo;
  if (repo?.status === 'missing') {
    const ownOrg = opts.homeOwnerId !== undefined && opts.homeOwnerId === dep.ownerId;
    push({
      rule: 'repo-unavailable',
      severity: ownOrg ? 'info' : 'medium',
      title: `\`${dep.repo}\` can't be read`,
      detail: ownOrg
        ? 'This looks like a private action of your own organization. Pass a `token` that can read it to review it.'
        : 'The repository is deleted, private, or this token cannot read it. If it was deleted, workflows that use it fail and the name can be registered by someone else. For private actions, pass a `token` that can read them.',
    });
  } else if (repo?.status === 'ok') {
    if (repo.id !== dep.repoId || repo.ownerId !== dep.ownerId) {
      push({
        rule: 'identity-mismatch',
        severity: 'critical',
        title: `\`${dep.repo}\` on GitHub is not the repository the lockfile recorded`,
        detail: `Lockfile: owner_id ${dep.ownerId}, repo_id ${dep.repoId}. GitHub today: owner_id ${repo.ownerId}, repo_id ${repo.id}${repo.fullName ? ` (${repo.fullName})` : ''}. The name was deleted and re-created, or moved to a different account. Do not relock until you know who owns the name now.`,
      });
    } else if (repo.fullName && repo.fullName.toLowerCase() !== dep.repo) {
      push({
        rule: 'repo-renamed',
        severity: 'low',
        title: `\`${dep.repo}\` was renamed or transferred to \`${repo.fullName}\``,
        detail:
          'The IDs still match, so it is the same repository. Update `uses:` to the new name so the old name cannot be reclaimed by someone else.',
      });
    }
    if (repo.archived) {
      push({
        rule: 'archived',
        severity: 'medium',
        title: `\`${dep.repo}\` is archived`,
        detail:
          'The action is read-only and no longer maintained: it will not get security or runtime fixes. Look for a maintained replacement.',
      });
    }
    const repoAge = age(repo.createdAt, now);
    if (change.kind === 'added' && repoAge !== undefined && repoAge < 30) {
      push({
        rule: 'young-repo',
        severity: 'medium',
        title: `\`${dep.repo}\` was created ${formatAge(repoAge)} ago`,
        detail:
          'Brand-new action repositories have no track record. Check the owner and read the code you are adding.',
      });
    }
    const trusted = isTrusted(dep.owner, dep.ownerId, opts);
    if (change.kind === 'added' && !trusted && before === undefined) {
      push({
        rule: 'new-action',
        severity: 'info',
        title: `New third-party action \`${dep.repo}\``,
        detail: `Owned by ${repo.ownerType === 'Organization' ? 'organization' : 'user'} \`${repo.ownerLogin ?? dep.owner}\`${repo.stars !== undefined ? `, ${repo.stars.toLocaleString('en-US')} stars` : ''}. It will run with this workflow's token and secrets.`,
      });
    }
  }

  // 2. History: is the locked commit really part of its ref, and did it move forward?
  if (facts?.reachable === false) {
    const exact = EXACT_SEMVER.test(dep.ref);
    push({
      rule: 'commit-not-on-ref',
      severity: exact ? 'critical' : 'high',
      title: facts.refMissing
        ? `\`${dep.ref}\` no longer exists in \`${dep.repo}\``
        : `Commit \`${short(dep.commit)}\` is not in the history of \`${dep.ref}\``,
      detail: facts.refMissing
        ? 'The tag or branch the commit was resolved from was deleted. GitHub only runs locked commits that are reachable from their recorded ref, so this pin will fail.'
        : 'This is what an impostor commit looks like (a commit pushed to a fork, served under the parent repository name), or the ref was force-moved. GitHub only runs locked commits reachable from their ref, so this pin will fail.',
    });
  }

  const cmp = facts?.compare;
  if (cmp?.status === 'behind') {
    push({
      rule: 'rollback',
      severity: 'high',
      title: `\`${dep.repo}\` moves back ${cmp.behindBy} commit${cmp.behindBy === 1 ? '' : 's'}`,
      detail: `The new commit \`${short(dep.commit)}\` is an ancestor of the old one \`${short(before!.commit)}\`: this downgrades the action and can bring back fixed bugs or vulnerabilities. \`gh actions-lock --verify\` does not detect a floating ref moved back to an older commit.`,
    });
  } else if (cmp?.status === 'diverged') {
    push({
      rule: 'history-diverged',
      severity: 'medium',
      title: `\`${dep.repo}\` jumps to an unrelated line of history`,
      detail: `The new commit is not a descendant of the old one (${cmp.aheadBy} ahead, ${cmp.behindBy} behind). That is normal when moving to a release branch, but it is also what a rewritten tag looks like. Review the compare view.`,
    });
  }

  // 3. Ref behaviour.
  if (facts?.reachable && facts.refHead && facts.refHead !== dep.commit) {
    const exact = EXACT_SEMVER.test(dep.ref) && facts.refType !== 'branch';
    push({
      rule: exact ? 'tag-moved' : 'ref-advanced',
      severity: exact ? 'high' : 'info',
      title: exact
        ? `Tag \`${dep.ref}\` of \`${dep.repo}\` was moved after it was locked`
        : `\`${dep.ref}\` of \`${dep.repo}\` has moved on to \`${short(facts.refHead)}\``,
      detail: exact
        ? `The lockfile records \`${short(dep.commit)}\`, but the release tag now points at \`${short(facts.refHead)}\`. Release tags should never move; a re-pointed tag is how the tj-actions/changed-files compromise spread.`
        : `The lockfile keeps running \`${short(dep.commit)}\`. Run \`gh actions-lock --relock\` when you want the newer code.`,
    });
  }

  if (facts?.refType === 'branch' && !isFullSha(dep.ref)) {
    push({
      rule: 'branch-ref',
      severity: 'low',
      title: `\`${dep.repo}\` is locked from branch \`${dep.ref}\``,
      detail: 'Every relock pulls whatever is on the branch at that moment. Prefer a release tag.',
    });
  }

  // 4. Freshness (a cooldown, like Dependabot's): new code has had little time to be scrutinised.
  const commitAge = age(facts?.commit?.date, now);
  const codeChanged = !before || before.commit !== dep.commit;
  if (
    opts.minAgeDays > 0 &&
    codeChanged &&
    commitAge !== undefined &&
    commitAge < opts.minAgeDays
  ) {
    push({
      rule: 'fresh-commit',
      severity: isTrusted(dep.owner, dep.ownerId, opts) ? 'low' : 'medium',
      title: `\`${dep.repo}@${dep.ref}\` is only ${formatAge(commitAge)} old`,
      detail: `The locked commit was made less than ${opts.minAgeDays} day${opts.minAgeDays === 1 ? '' : 's'} ago. Compromised releases are usually caught within days; waiting costs little.`,
    });
  }

  // 5. Will it run, and is everything it runs locked?
  for (const meta of facts?.actions ?? []) {
    const where =
      meta.path === 'action.yml' || meta.path === 'action.yaml' ? '' : ` (\`${meta.path}\`)`;
    if (meta.using && DEAD_NODE.has(meta.using.toLowerCase())) {
      push({
        rule: 'dead-runtime',
        severity: meta.scanned ? 'low' : 'medium',
        title: `\`${dep.repo}@${dep.ref}\`${where} declares ${meta.using}`,
        detail: `Node 20 was removed from GitHub-hosted runners on 2026-09-23 and JavaScript actions now run on Node 24, so this action runs on a Node version it was not built or tested for. Upgrade to a release that declares \`node24\`, or replace it if it is unmaintained.${meta.scanned ? ' Found by scanning the repository; it matters only if your workflows use this sub-action.' : ''}`,
      });
    }
    if (
      meta.using === 'docker' &&
      meta.image?.startsWith('docker://') &&
      !meta.image.includes('@sha256:')
    ) {
      push({
        rule: 'unpinned-image',
        severity: 'medium',
        title: `\`${dep.repo}\`${where} runs container \`${meta.image.replace('docker://', '')}\` by tag`,
        detail:
          'Container images are outside the lockfile. Without an `@sha256:` digest the image can change without any commit changing.',
      });
    }
  }

  return out;
}

/** Trusted: listed in trusted-owners, or the organization that owns the repository under review. */
function isTrusted(owner: string, ownerId: number, opts: RuleOptions): boolean {
  return (
    opts.trustedOwners.includes(owner) ||
    (opts.homeOwnerId !== undefined && opts.homeOwnerId === ownerId)
  );
}

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) ||
      (a.repo ?? '').localeCompare(b.repo ?? '') ||
      a.rule.localeCompare(b.rule),
  );
}

/** Applies `ignore` entries: `rule`, `owner/repo`, `rule:owner/repo` or `owner/*`. */
export function applyIgnores(
  findings: Finding[],
  ignores: string[],
): { kept: Finding[]; ignored: Finding[] } {
  const matchRepo = (pattern: string, repo: string | undefined) => {
    if (!repo) return false;
    const p = pattern.toLowerCase();
    if (p.endsWith('/*')) return repo.startsWith(p.slice(0, -1));
    return repo === p;
  };
  const kept: Finding[] = [];
  const ignored: Finding[] = [];
  for (const f of findings) {
    const hit = ignores.some((raw) => {
      const entry = raw.trim();
      if (!entry) return false;
      const colon = entry.indexOf(':');
      if (colon > 0)
        return entry.slice(0, colon) === f.rule && matchRepo(entry.slice(colon + 1), f.repo);
      if (entry.includes('/')) return matchRepo(entry, f.repo);
      return entry === f.rule;
    });
    (hit ? ignored : kept).push(f);
  }
  return { kept, ignored };
}
