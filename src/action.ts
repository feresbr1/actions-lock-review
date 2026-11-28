import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitHubClient, HttpError } from './github.js';
import { DEFAULT_LOCKFILE_PATH } from './lockfile.js';
import { COMMENT_MARKER, renderMarkdown } from './report/markdown.js';
import { toJson } from './report/terminal.js';
import { type Review, hasChanges, review, shouldFail } from './review.js';
import { SEVERITIES, type Severity } from './rules.js';

// --- Minimal GitHub Actions runtime helpers (no @actions/* dependencies) ---------------------

export function getInput(name: string, fallback = ''): string {
  const v = process.env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
}

function escapeData(s: string): string {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeProperty(s: string): string {
  return escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

export function command(
  name: string,
  message: string,
  props: Record<string, string | number | undefined> = {},
): void {
  const p = Object.entries(props)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${escapeProperty(String(v))}`)
    .join(',');
  process.stdout.write(`::${name}${p ? ' ' + p : ''}::${escapeData(message)}\n`);
}

function setOutput(name: string, value: string): void {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const delimiter = `ghadelim_${Math.random().toString(36).slice(2)}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

function summary(markdown: string): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, markdown + '\n');
}

// ---------------------------------------------------------------------------------------------

interface Target {
  mode: 'diff' | 'audit';
  base?: string;
  head: string;
  pr?: number;
  context: string;
}

interface Payload {
  pull_request?: { number: number; base: { sha: string }; head: { sha: string } };
  merge_group?: { base_sha: string; head_sha: string };
  before?: string;
  after?: string;
  repository?: { owner?: { id?: number } };
}

async function resolveTarget(
  client: GitHubClient,
  repo: string,
  event: string,
  payload: Payload,
  modeInput: string,
): Promise<Target> {
  const sha = process.env.GITHUB_SHA ?? 'HEAD';
  let base: string | undefined;
  let head = sha;
  let pr: number | undefined;
  if (payload.pull_request) {
    base = payload.pull_request.base.sha;
    head = payload.pull_request.head.sha;
    pr = payload.pull_request.number;
  } else if (payload.merge_group) {
    base = payload.merge_group.base_sha;
    head = payload.merge_group.head_sha;
  } else if (event === 'push' && payload.before && !/^0+$/.test(payload.before)) {
    base = payload.before;
    head = payload.after ?? sha;
  }
  const mode = modeInput === 'audit' || (modeInput !== 'diff' && !base) ? 'audit' : 'diff';
  if (mode === 'audit' || !base) {
    return { mode: 'audit', head, pr, context: `audit of ${head.slice(0, 7)}` };
  }
  // Compare against the merge base, like the PR "Files changed" tab, so changes that landed on
  // the base branch after this branch was cut are not reported as this PR undoing them.
  try {
    const cmp = await client.get<{ merge_base_commit?: { sha: string } }>(
      `/repos/${repo}/compare/${base}...${head}?per_page=1`,
    );
    if (cmp.merge_base_commit?.sha) base = cmp.merge_base_commit.sha;
  } catch (e) {
    command(
      'warning',
      `Could not find the merge base, comparing with ${base.slice(0, 7)}: ${(e as Error).message}`,
    );
  }
  return { mode: 'diff', base, head, pr, context: `${base.slice(0, 7)} → ${head.slice(0, 7)}` };
}

async function upsertComment(
  client: GitHubClient,
  repo: string,
  pr: number,
  body: string | undefined,
): Promise<string | undefined> {
  const comments = await client.paginate<{ id: number; body?: string; html_url: string }>(
    `/repos/${repo}/issues/${pr}/comments`,
    20,
  );
  const existing = comments.find((c) => c.body?.includes(COMMENT_MARKER));
  if (!body) {
    if (!existing) return undefined;
    body = `${COMMENT_MARKER}\n### 🔒 Actions lockfile review\n\n✅ This pull request no longer changes the lockfile.`;
  }
  if (existing) {
    if (existing.body === body) return existing.html_url;
    const c = await client.request<{ html_url: string }>(
      'PATCH',
      `/repos/${repo}/issues/comments/${existing.id}`,
      { body },
    );
    return c.html_url;
  }
  const c = await client.request<{ html_url: string }>(
    'POST',
    `/repos/${repo}/issues/${pr}/comments`,
    { body },
  );
  return c.html_url;
}

function annotate(result: Review): void {
  const level: Record<Severity, 'error' | 'warning' | 'notice'> = {
    critical: 'error',
    high: 'error',
    medium: 'warning',
    low: 'notice',
    info: 'notice',
  };
  for (const f of result.findings) {
    if (f.severity === 'info') continue;
    command(level[f.severity], f.detail.replace(/`/g, ''), {
      title: `${f.severity}: ${f.title.replace(/`/g, '')}`,
      file: f.line ? result.lockfilePath : undefined,
      line: f.line,
    });
  }
}

export async function run(): Promise<number> {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo)
    throw new Error('GITHUB_REPOSITORY is not set; this entrypoint runs inside GitHub Actions.');
  const token = getInput('token', process.env.GITHUB_TOKEN ?? '');
  const lockfilePath = getInput('lockfile', DEFAULT_LOCKFILE_PATH);
  const failOnRaw = getInput('fail-on', 'high').toLowerCase();
  if (failOnRaw !== 'never' && !SEVERITIES.includes(failOnRaw as Severity)) {
    throw new Error(
      `fail-on must be one of ${SEVERITIES.join(', ')} or never (got "${failOnRaw}")`,
    );
  }
  const failOn = failOnRaw as Severity | 'never';
  const minAgeDays = Number(getInput('min-age-days', '3'));
  if (!Number.isFinite(minAgeDays) || minAgeDays < 0)
    throw new Error('min-age-days must be a number >= 0');
  const commentEnabled = !/^(false|no|0|off)$/i.test(getInput('comment', 'true'));
  const trustedOwners = getInput('trusted-owners', 'actions,github')
    .split(/[\s,]+/)
    .map((s) => s.toLowerCase())
    .filter(Boolean);
  const ignore = getInput('ignore')
    .split(/[\s,]+/)
    .filter(Boolean);
  const modeInput = getInput('mode', 'auto').toLowerCase();

  const event = process.env.GITHUB_EVENT_NAME ?? '';
  const payload: Payload = process.env.GITHUB_EVENT_PATH
    ? (JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) as Payload)
    : {};

  const client = new GitHubClient({ token, apiUrl: process.env.GITHUB_API_URL });
  const target = await resolveTarget(client, repo, event, payload, modeInput);

  const [baseText, headText] = await Promise.all([
    target.base ? client.getFile(repo, lockfilePath, target.base) : Promise.resolve(undefined),
    client.getFile(repo, lockfilePath, target.head),
  ]);

  const result = await review({
    mode: target.mode,
    baseText,
    headText,
    lockfilePath,
    readHeadFile: (p) => client.getFile(repo, p, target.head),
    client,
    rules: { minAgeDays, trustedOwners, homeOwnerId: payload.repository?.owner?.id },
    ignore,
  });

  const failed = shouldFail(result, failOn);
  const changed = hasChanges(result);
  const serverUrl = process.env.GITHUB_SERVER_URL ?? 'https://github.com';
  const md = renderMarkdown(result, { failOn, failed, context: target.context, serverUrl });

  if (result.noLockfile) {
    console.log(
      `No ${lockfilePath} on either side; nothing to review. Create one with \`gh actions-lock\`.`,
    );
  } else if (!changed) {
    console.log(`${lockfilePath} is unchanged (${target.context}).`);
  } else {
    console.log(md);
    summary(md);
    annotate(result);
  }

  let commentUrl: string | undefined;
  if (commentEnabled && target.pr && !result.noLockfile) {
    try {
      commentUrl = await upsertComment(client, repo, target.pr, changed ? md : undefined);
      if (commentUrl) console.log(`Comment: ${commentUrl}`);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 0;
      command(
        'warning',
        status === 403 || status === 404
          ? 'Could not comment on the pull request (read-only token, e.g. a fork PR, or missing `pull-requests: write`). The report is in the job summary.'
          : `Could not comment on the pull request: ${(e as Error).message}`,
      );
    }
  }

  const reportPath = join(process.env.RUNNER_TEMP ?? process.cwd(), 'actions-lock-review.json');
  writeFileSync(reportPath, JSON.stringify(toJson(result), null, 2));
  setOutput('report', reportPath);
  setOutput('changed', String(changed));
  setOutput('changes', String(result.changes.length));
  setOutput('findings', String(result.findings.filter((f) => f.severity !== 'info').length));
  setOutput('highest', result.highest ?? 'none');
  setOutput('comment-url', commentUrl ?? '');

  if (failed) {
    command(
      'error',
      `actions-lock-review: highest finding is ${result.highest}, at or above fail-on: ${failOn}.`,
    );
    return 1;
  }
  return 0;
}
