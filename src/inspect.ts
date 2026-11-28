import { parse as parseYaml } from 'yaml';
import type { DependencyChange } from './diff.js';
import { type GitHubClient, HttpError, isNotFound } from './github.js';
import { type Dependency, isFullSha } from './lockfile.js';

export interface RepoFacts {
  status: 'ok' | 'missing' | 'error';
  message?: string;
  fullName?: string;
  id?: number;
  ownerId?: number;
  ownerLogin?: string;
  ownerType?: string;
  archived?: boolean;
  createdAt?: string;
  stars?: number;
  fork?: boolean;
}

export interface CommitFacts {
  date?: string;
  verified?: boolean;
  reason?: string;
  message?: string;
}

export interface CompareFacts {
  status: 'ahead' | 'behind' | 'diverged' | 'identical';
  aheadBy: number;
  behindBy: number;
  files: number;
  filesTruncated: boolean;
  additions: number;
  deletions: number;
  metadataChanged: boolean;
  workflowsChanged: boolean;
  url: string;
}

export interface ActionMeta {
  path: string;
  name?: string;
  using?: string;
  image?: string;
  /** Found by scanning the repository tree rather than from a path the workflows use. */
  scanned: boolean;
}

export interface DependencyFacts {
  repo?: RepoFacts;
  commit?: CommitFacts;
  /** Whether the locked commit is in the history of its recorded ref. */
  reachable?: boolean;
  refMissing?: boolean;
  /** The commit the ref resolves to right now. */
  refHead?: string;
  refType?: 'tag' | 'branch' | 'unknown';
  /** Previous locked commit -> new locked commit. */
  compare?: CompareFacts;
  actions?: ActionMeta[];
  errors: string[];
}

export interface InspectOptions {
  /** Sub-paths of each repo that the workflows reference, e.g. `github/codeql-action` -> ['init', 'analyze']. */
  usedPaths?: Map<string, Set<string>>;
  /** Skip the heavier lookups (used by audit mode on large lockfiles). */
  light?: boolean;
}

function encodeRef(ref: string): string {
  return ref
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

function describe(e: unknown): string {
  if (e instanceof HttpError) return e.message;
  return (e as Error)?.message ?? String(e);
}

export async function repoFacts(client: GitHubClient, repo: string): Promise<RepoFacts> {
  try {
    const r = await client.get<{
      full_name: string;
      id: number;
      owner: { id: number; login: string; type: string };
      archived: boolean;
      created_at: string;
      stargazers_count: number;
      fork: boolean;
    }>(`/repos/${repo}`);
    return {
      status: 'ok',
      fullName: r.full_name,
      id: r.id,
      ownerId: r.owner.id,
      ownerLogin: r.owner.login,
      ownerType: r.owner.type,
      archived: r.archived,
      createdAt: r.created_at,
      stars: r.stargazers_count,
      fork: r.fork,
    };
  } catch (e) {
    if (isNotFound(e)) return { status: 'missing', message: describe(e) };
    return { status: 'error', message: describe(e) };
  }
}

async function commitFacts(client: GitHubClient, repo: string, sha: string): Promise<CommitFacts> {
  const c = await client.get<{
    committer?: { date?: string };
    author?: { date?: string };
    message?: string;
    verification?: { verified?: boolean; reason?: string };
  }>(`/repos/${repo}/git/commits/${sha}`);
  return {
    date: c.committer?.date ?? c.author?.date,
    verified: c.verification?.verified,
    reason: c.verification?.reason,
    message: c.message?.split('\n')[0],
  };
}

interface CompareResponse {
  status: CompareFacts['status'];
  ahead_by: number;
  behind_by: number;
  html_url: string;
  files?: { filename: string; additions: number; deletions: number }[];
}

async function compare(
  client: GitHubClient,
  repo: string,
  base: string,
  head: string,
): Promise<CompareResponse> {
  return client.get<CompareResponse>(
    `/repos/${repo}/compare/${encodeRef(base)}...${encodeRef(head)}?per_page=1`,
  );
}

const METADATA_RE = /(^|\/)action\.ya?ml$/;
const SKIP_SEGMENTS = new Set([
  'node_modules',
  'test',
  'tests',
  '__tests__',
  'fixtures',
  'testdata',
  'examples',
  '.git',
]);

function parseMeta(path: string, text: string, scanned: boolean): ActionMeta {
  try {
    const doc = parseYaml(text) as {
      name?: unknown;
      runs?: { using?: unknown; image?: unknown };
    } | null;
    return {
      path,
      scanned,
      name: typeof doc?.name === 'string' ? doc.name : undefined,
      using: typeof doc?.runs?.using === 'string' ? doc.runs.using : undefined,
      image: typeof doc?.runs?.image === 'string' ? doc.runs.image : undefined,
    };
  } catch {
    return { path, scanned };
  }
}

async function actionMetadata(
  client: GitHubClient,
  dep: Dependency,
  usedPaths: Set<string> | undefined,
): Promise<ActionMeta[]> {
  const paths = usedPaths && usedPaths.size > 0 ? [...usedPaths].sort() : [''];
  const found: ActionMeta[] = [];
  for (const sub of paths) {
    for (const file of ['action.yml', 'action.yaml']) {
      const path = sub ? `${sub}/${file}` : file;
      const text = await client.getFile(dep.repo, path, dep.commit);
      if (text !== undefined) {
        found.push(parseMeta(path, text, false));
        break;
      }
    }
  }
  if (found.length > 0) return found;

  // No metadata where we looked: scan the tree for action metadata files.
  const tree = await client.get<{ tree: { path: string; type: string }[]; truncated: boolean }>(
    `/repos/${dep.repo}/git/trees/${dep.commit}?recursive=1`,
  );
  const candidates = tree.tree
    .filter((t) => t.type === 'blob' && METADATA_RE.test(t.path))
    .filter((t) => !t.path.split('/').some((seg) => SKIP_SEGMENTS.has(seg)))
    .map((t) => t.path)
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    .slice(0, 25);
  const metas = await Promise.all(
    candidates.map(async (path) => {
      const text = await client.getFile(dep.repo, path, dep.commit);
      return text === undefined ? undefined : parseMeta(path, text, true);
    }),
  );
  return metas.filter((m): m is ActionMeta => !!m);
}

/** Collects what GitHub knows about one changed (or audited) dependency. */
export async function inspectChange(
  client: GitHubClient,
  change: DependencyChange,
  opts: InspectOptions = {},
): Promise<DependencyFacts> {
  const facts: DependencyFacts = { errors: [] };
  const dep = change.after;
  const attempt = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      facts.errors.push(`${label}: ${describe(e)}`);
    }
  };

  if (!dep) {
    // Removed entries: nothing will run, so only identify the repo.
    return facts;
  }

  facts.repo = await repoFacts(client, dep.repo);
  if (facts.repo.status !== 'ok') return facts;

  const tasks: Promise<void>[] = [];

  tasks.push(
    attempt(
      'commit',
      async () => void (facts.commit = await commitFacts(client, dep.repo, dep.commit)),
    ),
  );

  if (!isFullSha(dep.ref)) {
    tasks.push(
      attempt('ref', async () => {
        try {
          const c = await compare(client, dep.repo, dep.commit, dep.ref);
          // ahead: the ref has moved on past the locked commit; identical: it still points there.
          facts.reachable = c.status === 'ahead' || c.status === 'identical';
        } catch (e) {
          if (isNotFound(e)) {
            facts.reachable = false;
            facts.refMissing = true;
            return;
          }
          throw e;
        }
        if (!facts.refMissing) {
          facts.refHead = (
            await client.getText(
              `/repos/${dep.repo}/commits/${encodeRef(dep.ref)}`,
              'application/vnd.github.sha',
            )
          ).trim();
        }
      }),
    );
    tasks.push(
      attempt('ref type', async () => {
        try {
          await client.get(`/repos/${dep.repo}/git/ref/tags/${encodeRef(dep.ref)}`);
          facts.refType = 'tag';
        } catch (e) {
          if (!isNotFound(e)) throw e;
          try {
            await client.get(`/repos/${dep.repo}/git/ref/heads/${encodeRef(dep.ref)}`);
            facts.refType = 'branch';
          } catch (e2) {
            if (!isNotFound(e2)) throw e2;
            facts.refType = 'unknown';
          }
        }
      }),
    );
  }

  const before = change.before;
  if (before && before.commit !== dep.commit && before.repo === dep.repo) {
    tasks.push(
      attempt('compare', async () => {
        const c = await compare(client, dep.repo, before.commit, dep.commit);
        const files = c.files ?? [];
        facts.compare = {
          status: c.status,
          aheadBy: c.ahead_by,
          behindBy: c.behind_by,
          files: files.length,
          filesTruncated: files.length >= 300,
          additions: files.reduce((n, f) => n + f.additions, 0),
          deletions: files.reduce((n, f) => n + f.deletions, 0),
          metadataChanged: files.some((f) => METADATA_RE.test(f.filename)),
          workflowsChanged: files.some((f) => f.filename.startsWith('.github/workflows/')),
          url: `https://github.com/${dep.repo}/compare/${before.commit.slice(0, 12)}...${dep.commit.slice(0, 12)}`,
        };
      }),
    );
  }

  if (!opts.light || !before) {
    tasks.push(
      attempt('action metadata', async () => {
        facts.actions = await actionMetadata(client, dep, opts.usedPaths?.get(dep.repo));
      }),
    );
  }

  await Promise.all(tasks);
  return facts;
}

/**
 * Extracts `owner/repo/sub/path@ref` references from workflow YAML so the runtime check can read
 * the exact action metadata files a workflow runs. Returns repo -> set of sub-paths ('' = root).
 */
export function collectUsedPaths(workflowTexts: string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const re = /uses:\s*["']?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)((?:\/[^@\s"']+)?)@[^\s"'#]+/g;
  for (const text of workflowTexts) {
    for (const m of text.matchAll(re)) {
      const repo = `${m[1]}/${m[2]}`.toLowerCase();
      const sub = (m[3] ?? '').replace(/^\//, '').replace(/\/$/, '');
      if (!out.has(repo)) out.set(repo, new Set());
      out.get(repo)!.add(sub);
    }
  }
  return out;
}
