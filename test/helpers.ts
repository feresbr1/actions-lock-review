import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

export interface Route {
  method?: string;
  /** Matched against the path + query (without the API host). */
  path: string | RegExp;
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface FakeFetch {
  fetch: typeof fetch;
  calls: { method: string; path: string; body?: unknown }[];
}

/** A fetch stand-in that serves canned GitHub API responses; unmatched requests get a 404. */
export function fakeFetch(routes: Route[]): FakeFetch {
  const calls: FakeFetch['calls'] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname + url.search;
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const route = routes.find(
      (r) =>
        (r.method ?? 'GET') === method &&
        (typeof r.path === 'string'
          ? path === r.path || url.pathname === r.path
          : r.path.test(path)),
    );
    if (!route) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    const text = typeof route.body === 'string' ? route.body : JSON.stringify(route.body ?? {});
    return new Response(text, { status: route.status ?? 200, headers: route.headers });
  };
  return { fetch: impl as typeof fetch, calls };
}

export const lock = (deps: string, workflows = '') =>
  `version: 'v0.0.3'\nworkflows:\n${workflows || "    '.github/workflows/ci.yml': []\n"}dependencies:\n${deps}`;

export const entry = (
  key: string,
  ref: string,
  commit: string,
  ownerId = 10,
  repoId = 20,
  uses?: string[],
) =>
  `    '${key}':\n        ref: '${ref}'\n        commit: 'sha1-${commit}'\n        owner_id: ${ownerId}\n        repo_id: ${repoId}\n` +
  (uses ? `        uses:\n${uses.map((u) => `            - '${u}'\n`).join('')}` : '');

export const sha = (c: string) => c.repeat(40).slice(0, 40);
