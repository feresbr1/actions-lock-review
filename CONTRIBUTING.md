# Contributing

Thanks for helping. Bug reports with a lockfile diff that was reviewed wrongly are the most useful
thing you can send. Strip anything private first.

## Setup

```sh
git clone https://github.com/feresbr1/actions-lock-review
cd actions-lock-review
npm ci
npm run check      # format, lint, types, tests, build, and checks that dist/ is committed
npm run test:live  # optional: tests against the real GitHub API (uses gh auth token / GITHUB_TOKEN)
```

Node 24 is what the action runs on; the CLI supports Node 20+.

## Layout

| Path                           | What                                                           |
| ------------------------------ | -------------------------------------------------------------- |
| `src/lockfile.ts`              | Parser for `actions.lock` (schema v0.0.1–v0.0.3)               |
| `src/diff.ts`                  | Structural diff and pairing of old/new entries                 |
| `src/inspect.ts`               | GitHub API lookups for one entry                               |
| `src/rules.ts`                 | Findings and severities, see `docs/RULES.md`                   |
| `src/report/`                  | Markdown (PR comment), terminal and JSON output                |
| `src/action.ts`, `src/main.ts` | GitHub Action entrypoint                                       |
| `src/cli.ts`                   | CLI                                                            |
| `dist/`                        | Bundled output. **Commit it**: the action runs `dist/index.js` |

## Adding a rule

1. Add it to `dependencyFindings` (or `lockfileFindings`) in `src/rules.ts` with a stable id.
2. Write the title and detail as plain facts plus what to do about them.
3. Add a unit test in `test/rules.test.ts` and, if it needs new API data, a case in
   `test/inspect.test.ts`.
4. Document it in `docs/RULES.md`.
5. `npm run build` and commit `dist/`.

## Pull requests

Keep them focused, add tests, and update `CHANGELOG.md` under "Unreleased".
