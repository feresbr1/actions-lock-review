import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { GitHubClient } from './github.js';
import { DEFAULT_LOCKFILE_PATH } from './lockfile.js';
import { renderMarkdown } from './report/markdown.js';
import { renderTerminal, toJson } from './report/terminal.js';
import { review, shouldFail } from './review.js';
import { SEVERITIES, type Severity } from './rules.js';

const VERSION = '1.0.1';

const HELP = `actions-lock-review ${VERSION}
Review changes to your GitHub Actions lockfile (.github/workflows/actions.lock).

Usage
  actions-lock-review                      compare the working tree with the merge base of your default branch
  actions-lock-review --base v1.2.0        compare with any git ref
  actions-lock-review old.lock new.lock    compare two lockfiles
  actions-lock-review --audit              review every pin in the current lockfile

Options
  --base <ref>            git ref to compare against (default: merge base with origin/HEAD, main or master)
  --head <ref>            read the head lockfile from a git ref instead of the working tree
  --lockfile <path>       lockfile path (default: ${DEFAULT_LOCKFILE_PATH})
  --audit                 review every pin, not just the changes
  --offline               don't call the GitHub API; check the lockfile contents only
  --fail-on <severity>    critical | high | medium | low | info | never (default: high)
  --min-age-days <n>      report locked commits younger than n days (default: 3, 0 = off)
  --ignore <list>         comma-separated rule ids, owner/repo, rule:owner/repo or owner/*
  --trusted-owners <list> owners not reported as new third-party code (default: actions,github)
  --json                  print the JSON report
  --markdown              print the Markdown report (what the GitHub Action comments)
  --no-color              disable colors (also NO_COLOR=1)
  -h, --help              show this help
  -v, --version           show the version

Auth: uses GITHUB_TOKEN, GH_TOKEN or \`gh auth token\` when available (works without, at 60 requests/hour).
Exit codes: 0 ok, 1 a finding at or above --fail-on, 2 usage or runtime error.`;

class UsageError extends Error {}

function git(args: string[], cwd: string): string | undefined {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return undefined;
  }
}

function findToken(): string | undefined {
  const env = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (env) return env;
  try {
    const t = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}

function defaultBase(cwd: string): string {
  const candidates = [
    git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], cwd)?.trim(),
    'origin/main',
    'origin/master',
    'main',
    'master',
  ].filter((x): x is string => !!x);
  for (const ref of candidates) {
    if (git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd) === undefined) continue;
    const mb = git(['merge-base', 'HEAD', ref], cwd)?.trim();
    if (mb) return mb;
  }
  throw new UsageError('Could not find a default branch to compare with; pass --base <ref>.');
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      lockfile: { type: 'string', default: DEFAULT_LOCKFILE_PATH },
      audit: { type: 'boolean', default: false },
      offline: { type: 'boolean', default: false },
      'fail-on': { type: 'string', default: 'high' },
      'min-age-days': { type: 'string', default: '3' },
      ignore: { type: 'string', default: '' },
      'trusted-owners': { type: 'string', default: 'actions,github' },
      json: { type: 'boolean', default: false },
      markdown: { type: 'boolean', default: false },
      'no-color': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    console.log(VERSION);
    return 0;
  }

  const failOn = values['fail-on']!.toLowerCase();
  if (failOn !== 'never' && !SEVERITIES.includes(failOn as Severity)) {
    throw new UsageError(`--fail-on must be one of ${SEVERITIES.join(', ')}, never`);
  }
  const minAgeDays = Number(values['min-age-days']);
  if (!Number.isFinite(minAgeDays) || minAgeDays < 0)
    throw new UsageError('--min-age-days must be a number >= 0');
  if (positionals.length !== 0 && positionals.length !== 2) {
    throw new UsageError('Pass two lockfiles to compare (old new), or none to use git.');
  }

  const cwd = process.cwd();
  const lockfilePath = values.lockfile!;
  let baseText: string | undefined;
  let headText: string | undefined;
  let context: string;
  let readHeadFile: ((p: string) => Promise<string | undefined>) | undefined;

  if (positionals.length === 2) {
    const [a, b] = positionals as [string, string];
    for (const f of [a, b]) if (!existsSync(f)) throw new UsageError(`No such file: ${f}`);
    baseText = readFileSync(a, 'utf8');
    headText = readFileSync(b, 'utf8');
    context = `${a} → ${b}`;
  } else {
    const root = git(['rev-parse', '--show-toplevel'], cwd)?.trim();
    if (!root && !values.audit)
      throw new UsageError('Not inside a git repository. Pass two lockfiles, or run from a repo.');
    const top = root ?? cwd;
    if (values.head) {
      headText = git(['show', `${values.head}:${lockfilePath}`], top);
      readHeadFile = async (p) => git(['show', `${values.head}:${p}`], top);
    } else {
      const file = join(top, lockfilePath);
      headText = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
      readHeadFile = async (p) => {
        const f = resolve(top, p);
        return existsSync(f) ? readFileSync(f, 'utf8') : undefined;
      };
    }
    if (values.audit) {
      context = `audit of ${values.head ?? 'working tree'}`;
    } else {
      const base = values.base ?? defaultBase(top);
      if (git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], top) === undefined) {
        throw new UsageError(`Unknown git ref: ${base}`);
      }
      baseText = git(['show', `${base}:${lockfilePath}`], top);
      context = `${values.base ?? base.slice(0, 7)} → ${values.head ?? 'working tree'}`;
    }
  }

  const token = values.offline ? undefined : findToken();
  const client = values.offline
    ? undefined
    : new GitHubClient({ token, apiUrl: process.env.GITHUB_API_URL });

  const result = await review({
    mode: values.audit ? 'audit' : 'diff',
    baseText,
    headText,
    lockfilePath,
    readHeadFile,
    client,
    rules: {
      minAgeDays,
      trustedOwners: values['trusted-owners']!.split(/[\s,]+/)
        .map((s) => s.toLowerCase())
        .filter(Boolean),
    },
    ignore: values.ignore!.split(/[\s,]+/).filter(Boolean),
  });
  if (client && !token)
    result.warnings.push('No GitHub token found: unauthenticated requests are limited to 60/hour.');

  const failed = shouldFail(result, failOn as Severity | 'never');
  if (values.json) {
    console.log(JSON.stringify(toJson(result), null, 2));
  } else if (values.markdown) {
    console.log(renderMarkdown(result, { failOn: failOn as Severity | 'never', failed, context }));
  } else {
    const color = !values['no-color'] && !process.env.NO_COLOR && !!process.stdout.isTTY;
    console.log(
      renderTerminal(result, { color, context, failOn: failOn as Severity | 'never', failed }),
    );
  }
  return failed ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    const usage =
      e instanceof UsageError || (e as { code?: string })?.code?.startsWith('ERR_PARSE_ARGS');
    console.error(
      `actions-lock-review: ${(e as Error).message}${usage ? '\nRun with --help for usage.' : ''}`,
    );
    process.exitCode = 2;
  },
);
