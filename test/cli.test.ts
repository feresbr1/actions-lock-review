import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'dist', 'cli.js');
const fx = (n: string) => join(root, 'test', 'fixtures', n);

const runCli = (args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

beforeAll(() => {
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
});

describe('CLI (built bundle)', () => {
  it('prints help and version', () => {
    expect(runCli(['--help']).out).toContain('Usage');
    expect(runCli(['-v']).out.trim()).toBe('1.0.0');
  });

  it('compares two lockfiles offline', () => {
    const r = runCli([fx('backstage-before.lock'), fx('backstage-after.lock'), '--offline']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('github/gh-aw-actions  v1.2.2 → v1.4.0');
  });

  it('exits 1 at the fail-on threshold, and prints JSON', () => {
    const r = runCli([fx('scenario-base.lock'), fx('scenario-head.lock'), '--offline', '--json']);
    expect(r.code).toBe(1);
    const json = JSON.parse(r.out);
    expect(json.highest).toBe('critical');
    expect(json.findings.map((f: { rule: string }) => f.rule)).toEqual([
      'identity-changed',
      'workflow-unlocked',
    ]);
    expect(
      runCli([
        fx('scenario-base.lock'),
        fx('scenario-head.lock'),
        '--offline',
        '--fail-on',
        'never',
      ]).code,
    ).toBe(0);
  });

  it('prints the Markdown comment', () => {
    const r = runCli([
      fx('backstage-before.lock'),
      fx('backstage-after.lock'),
      '--offline',
      '--markdown',
    ]);
    expect(r.out).toContain('<!-- actions-lock-review -->');
  });

  it('exits 2 with a clear message on bad usage', () => {
    for (const args of [
      ['--fail-on', 'nope', 'a', 'b'],
      ['only-one'],
      ['missing.lock', 'other.lock'],
      ['--bogus'],
    ]) {
      const r = runCli(args);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/^actions-lock-review: /);
    }
  });
});
