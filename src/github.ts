/** A small GitHub REST client on top of fetch: auth, retries, caching and a concurrency limit. */

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export interface ClientOptions {
  token?: string;
  apiUrl?: string;
  concurrency?: number;
  userAgent?: string;
  fetchImpl?: typeof fetch;
}

export class GitHubClient {
  readonly apiUrl: string;
  private readonly token?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cache = new Map<string, Promise<unknown>>();
  private readonly limit: number;
  private readonly userAgent: string;
  private active = 0;
  private readonly queue: (() => void)[] = [];
  requests = 0;

  constructor(opts: ClientOptions = {}) {
    this.apiUrl = (opts.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
    this.token = opts.token || undefined;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.limit = opts.concurrency ?? 6;
    this.userAgent = opts.userAgent ?? 'actions-lock-review';
  }

  get authenticated(): boolean {
    return !!this.token;
  }

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }

  private async raw(
    method: string,
    path: string,
    accept: string,
    body?: unknown,
  ): Promise<{ status: number; text: string; headers: Headers }> {
    const url = path.startsWith('http') ? path : `${this.apiUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': this.userAgent,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    for (let attempt = 0; ; attempt++) {
      this.requests++;
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: 'follow',
        });
      } catch (e) {
        if (attempt < 2) {
          await sleep(500 * (attempt + 1));
          continue;
        }
        throw new HttpError(0, `network error calling ${method} ${path}: ${(e as Error).message}`);
      }
      const text = await res.text();
      const rateLimited =
        res.status === 429 ||
        (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0');
      const retryable =
        res.status >= 500 ||
        res.status === 429 ||
        (res.status === 403 && /secondary rate/i.test(text));
      if ((retryable || rateLimited) && attempt < 2) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const reset = Number(res.headers.get('x-ratelimit-reset'));
        let wait =
          Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * (attempt + 1);
        if (rateLimited && Number.isFinite(reset) && reset > 0)
          wait = reset * 1000 - Date.now() + 1000;
        // Never stall a CI job for long; give up instead.
        if (wait <= 20_000) {
          await sleep(Math.max(wait, 200));
          continue;
        }
      }
      if (res.status >= 400) {
        let msg = text;
        try {
          msg = (JSON.parse(text) as { message?: string }).message ?? text;
        } catch {
          /* not JSON */
        }
        if (rateLimited)
          msg = `GitHub API rate limit exceeded${this.token ? '' : ' (set a token to raise the limit)'}`;
        throw new HttpError(res.status, `${method} ${path} -> ${res.status} ${msg}`.slice(0, 300));
      }
      return { status: res.status, text, headers: res.headers };
    }
  }

  /** GET returning parsed JSON, memoised per path. */
  get<T>(path: string): Promise<T> {
    const key = `json:${path}`;
    let p = this.cache.get(key) as Promise<T> | undefined;
    if (!p) {
      p = this.slot(
        async () =>
          JSON.parse((await this.raw('GET', path, 'application/vnd.github+json')).text) as T,
      );
      this.cache.set(key, p);
    }
    return p;
  }

  /** GET returning the body as text with a custom media type, memoised per path. */
  getText(path: string, accept: string): Promise<string> {
    const key = `text:${accept}:${path}`;
    let p = this.cache.get(key) as Promise<string> | undefined;
    if (!p) {
      p = this.slot(async () => (await this.raw('GET', path, accept)).text);
      this.cache.set(key, p);
    }
    return p;
  }

  /** GET of a file's raw contents at a ref; resolves undefined on 404. */
  getFile(repo: string, path: string, ref: string): Promise<string | undefined> {
    const key = `file:${repo}:${path}@${ref}`;
    let p = this.cache.get(key) as Promise<string | undefined> | undefined;
    if (!p) {
      const url = `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`;
      p = this.slot(async () => {
        try {
          return (await this.raw('GET', url, 'application/vnd.github.raw+json')).text;
        } catch (e) {
          if (e instanceof HttpError && e.status === 404) return undefined;
          throw e;
        }
      });
      this.cache.set(key, p);
    }
    return p;
  }

  async request<T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const res = await this.slot(() => this.raw(method, path, 'application/vnd.github+json', body));
    return (res.text ? JSON.parse(res.text) : undefined) as T;
  }

  /** GET every page of a list endpoint (up to `maxPages`). */
  async paginate<T>(path: string, maxPages = 10): Promise<T[]> {
    const out: T[] = [];
    const sep = path.includes('?') ? '&' : '?';
    for (let page = 1; page <= maxPages; page++) {
      const items = await this.get<T[]>(`${path}${sep}per_page=100&page=${page}`);
      out.push(...items);
      if (items.length < 100) break;
    }
    return out;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isNotFound(e: unknown): boolean {
  return e instanceof HttpError && (e.status === 404 || e.status === 451);
}
