import { LineCounter, isMap, isScalar, isSeq, parseDocument } from 'yaml';

export const DEFAULT_LOCKFILE_PATH = '.github/workflows/actions.lock';

/** One resolved entry of the `dependencies:` map. */
export interface Dependency {
  /** Canonical pin key, `owner/repo@ref` with owner and repo lowercased. */
  key: string;
  /** `owner/repo` lowercased. */
  repo: string;
  owner: string;
  name: string;
  /** The ref written in the pin key (a tag, branch or full SHA). */
  pinRef: string;
  /** The tag or branch the commit was resolved from (`ref:` field). */
  ref: string;
  /** Lowercase hex commit, without the `sha1-` prefix. */
  commit: string;
  algo: string;
  ownerId: number;
  repoId: number;
  hostname?: string;
  /** Direct dependencies of a composite action, as canonical pin keys. */
  uses: string[];
  /** 1-based line of the entry's key in the lockfile, when known. */
  line?: number;
}

export interface Lockfile {
  version: string;
  /** Workflow path -> flat transitive list of canonical pin keys. */
  workflows: Map<string, string[]>;
  dependencies: Map<string, Dependency>;
}

export class LockfileError extends Error {
  constructor(
    message: string,
    readonly line?: number,
  ) {
    super(line ? `line ${line}: ${message}` : message);
    this.name = 'LockfileError';
  }
}

const FULL_SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i;

export function isFullSha(ref: string): boolean {
  return FULL_SHA.test(ref);
}

export interface ParsedPin {
  owner: string;
  name: string;
  repo: string;
  ref: string;
  key: string;
  /** v0.0.1 keys carried the digest after a colon: `owner/repo@ref:sha1-hex`. */
  digest?: string;
}

/** Parses `owner/repo@ref` (and the legacy `owner/repo@ref:sha1-hex`) into its parts. */
export function parsePin(raw: string): ParsedPin | undefined {
  let value = raw.trim();
  let digest: string | undefined;
  const legacy = /^(.*):((?:sha1|sha256)-[0-9a-f]+)$/i.exec(value);
  if (legacy?.[1] && legacy[2]) {
    value = legacy[1];
    digest = legacy[2];
  }
  const at = value.indexOf('@');
  if (at <= 0 || at === value.length - 1) return undefined;
  const repoPath = value.slice(0, at);
  let ref = value.slice(at + 1);
  const parts = repoPath.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined;
  const owner = parts[0].toLowerCase();
  const name = parts[1].toLowerCase();
  if (isFullSha(ref)) ref = ref.toLowerCase();
  const repo = `${owner}/${name}`;
  return { owner, name, repo, ref, key: `${repo}@${ref}`, digest };
}

function splitDigest(value: string): { algo: string; hex: string } {
  const m = /^(sha1|sha256)-([0-9a-f]+)$/i.exec(value.trim());
  if (m?.[1] && m[2]) return { algo: m[1].toLowerCase(), hex: m[2].toLowerCase() };
  // Be lenient with a bare hex digest.
  if (/^[0-9a-f]{40,64}$/i.test(value.trim()))
    return { algo: 'sha1', hex: value.trim().toLowerCase() };
  throw new Error(`commit "${value}" is not an algo-prefixed digest such as sha1-<hex>`);
}

/**
 * Parses an `actions.lock` file (schema v0.0.1 – v0.0.3, as written by `gh actions-lock`).
 * Throws LockfileError with a line number when the file is not a usable lockfile.
 */
export function parseLockfile(text: string): Lockfile {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, uniqueKeys: false });
  const lineOf = (node: unknown): number | undefined => {
    const range = (node as { range?: [number, number, number] } | null)?.range;
    return range ? lineCounter.linePos(range[0]).line : undefined;
  };
  if (doc.errors.length > 0) {
    const err = doc.errors[0]!;
    throw new LockfileError(err.message.split('\n')[0] ?? 'invalid YAML', err.linePos?.[0]?.line);
  }
  const root = doc.contents;
  if (root === null || root === undefined) {
    return { version: '', workflows: new Map(), dependencies: new Map() };
  }
  if (!isMap(root))
    throw new LockfileError('expected a YAML mapping at the top level', lineOf(root));

  const lockfile: Lockfile = { version: '', workflows: new Map(), dependencies: new Map() };

  for (const pair of root.items) {
    const key = isScalar(pair.key) ? String(pair.key.value) : '';
    if (key === 'version') {
      lockfile.version = isScalar(pair.value) ? String(pair.value.value ?? '') : '';
    } else if (key === 'workflows') {
      if (pair.value === null || (isScalar(pair.value) && pair.value.value === null)) continue;
      if (!isMap(pair.value))
        throw new LockfileError('`workflows` must be a mapping', lineOf(pair.value));
      for (const wf of pair.value.items) {
        const path = isScalar(wf.key) ? String(wf.key.value) : '';
        const pins: string[] = [];
        if (isSeq(wf.value)) {
          for (const item of wf.value.items) {
            const pin = isScalar(item) ? parsePin(String(item.value)) : undefined;
            if (!pin) throw new LockfileError(`invalid pin in workflow ${path}`, lineOf(item));
            pins.push(pin.key);
          }
        } else if (!(wf.value === null || (isScalar(wf.value) && wf.value.value === null))) {
          throw new LockfileError(`workflow ${path} must list pins`, lineOf(wf.value));
        }
        lockfile.workflows.set(path, pins);
      }
    } else if (key === 'dependencies') {
      if (pair.value === null || (isScalar(pair.value) && pair.value.value === null)) continue;
      if (!isMap(pair.value))
        throw new LockfileError('`dependencies` must be a mapping', lineOf(pair.value));
      for (const entry of pair.value.items) {
        const rawKey = isScalar(entry.key) ? String(entry.key.value) : '';
        const line = lineOf(entry.key);
        const pin = parsePin(rawKey);
        if (!pin) throw new LockfileError(`invalid dependency key "${rawKey}"`, line);
        if (!isMap(entry.value))
          throw new LockfileError(`dependency ${rawKey} must be a mapping`, line);
        const fields = entry.value.toJSON() as Record<string, unknown>;
        const commitRaw = fields.commit ?? pin.digest;
        if (typeof commitRaw !== 'string')
          throw new LockfileError(`dependency ${rawKey} has no commit`, line);
        let digest: { algo: string; hex: string };
        try {
          digest = splitDigest(commitRaw);
        } catch (e) {
          throw new LockfileError(`dependency ${rawKey}: ${(e as Error).message}`, line);
        }
        const ownerId = Number(fields.owner_id);
        const repoId = Number(fields.repo_id);
        if (!Number.isInteger(ownerId) || ownerId < 1 || !Number.isInteger(repoId) || repoId < 1) {
          throw new LockfileError(`dependency ${rawKey} needs numeric owner_id and repo_id`, line);
        }
        const ref = String(fields.ref ?? fields.tag ?? fields.branch ?? pin.ref);
        const uses = Array.isArray(fields.uses)
          ? fields.uses.map((u) => {
              const child = parsePin(String(u));
              if (!child)
                throw new LockfileError(
                  `dependency ${rawKey} has an invalid uses entry "${u}"`,
                  line,
                );
              return child.key;
            })
          : [];
        lockfile.dependencies.set(pin.key, {
          key: pin.key,
          repo: pin.repo,
          owner: pin.owner,
          name: pin.name,
          pinRef: pin.ref,
          ref,
          commit: digest.hex,
          algo: digest.algo,
          ownerId,
          repoId,
          hostname: typeof fields.hostname === 'string' ? fields.hostname : undefined,
          uses,
          line,
        });
      }
    }
  }
  return lockfile;
}

/** Workflows whose flat transitive pin list contains `key`. */
export function workflowsUsing(lockfile: Lockfile, key: string): string[] {
  const out: string[] = [];
  for (const [path, pins] of lockfile.workflows) if (pins.includes(key)) out.push(path);
  return out.sort();
}

/** Dependencies that list `key` in their `uses:` (i.e. composite actions that pull it in). */
export function parentsOf(lockfile: Lockfile, key: string): string[] {
  const out: string[] = [];
  for (const dep of lockfile.dependencies.values()) if (dep.uses.includes(key)) out.push(dep.key);
  return out.sort();
}
