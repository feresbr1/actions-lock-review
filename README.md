<div align="center">

# 🔒 actions-lock-review

**Code review for your GitHub Actions lockfile.**
Every pull request that changes `.github/workflows/actions.lock` gets one readable comment: what changed,
what the new code is, and whether any of it looks like an attack.

[![Release](https://img.shields.io/github/v/release/feresbr1/actions-lock-review)](https://github.com/feresbr1/actions-lock-review/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

[![The review actions-lock-review posted on a pull request that downgrades actions/checkout and adds an action that still declares node20](docs/screenshot.png)](https://github.com/feresbr1/actions-lock-review/pull/2)

<sub>The real review on [demo PR #2](https://github.com/feresbr1/actions-lock-review/pull/2), which downgrades `actions/checkout`, adds an action still on `node20`, and adds a third-party action.</sub>

GitHub's [workflow lockfiles](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles)
(GA since October 2026) pin every action to an exact commit. GitHub's docs also say the lockfile
"doesn't determine whether a dependency is safe", so you should review lockfile diffs. A lockfile diff looks
like this:

```diff
-    'github/gh-aw-actions@v1.2.2':
-        ref: 'v1.2.2'
-        commit: 'sha1-53d0749e19424a918acd82b4d140264ce48f2f14'
+    'github/gh-aw-actions@v1.4.0':
+        ref: 'v1.4.0'
+        commit: 'sha1-b907753c079ddd7d6829a0d8c24e02e818b4b45f'
```

Nobody can review that. **actions-lock-review** turns it into _"v1.2.2 → v1.4.0, +4 commits, 300+ files,
signed, 5 days old, runs on node24"_ with a link to the code diff. It also fails the check when the change
looks like an attack.

## What it catches

|     | Finding                                                                                             | Why it matters                                                      |
| --- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 🔴  | **Repojacking**: `owner_id`/`repo_id` changed, or no longer match GitHub                            | The name now belongs to someone else                                |
| 🔴  | **Impostor commits**: the locked commit isn't in its tag's history                                  | A fork's commit served under the real repo's name                   |
| 🟠  | **Rollbacks**: the new commit is _older_ than the old one                                           | Brings back fixed bugs; `gh actions-lock --verify` doesn't catch it |
| 🟠  | **Moved release tags**: `v1.2.3` now points elsewhere                                               | How the tj-actions/changed-files compromise spread                  |
| 🟡  | **Fresh releases**: commit younger than `min-age-days`                                              | Compromised releases are usually caught within days                 |
| 🟡  | **Outdated runtimes**: the action declares `node20`/`node16`/`node12`                               | Runners now force it onto Node 24, which it was never tested on     |
| 🟡  | Archived actions, brand-new repos, unpinned `docker://` images, workflows dropped from the lockfile |                                                                     |
| ⚪  | New third-party actions, branch-locked entries, refs that moved on                                  |                                                                     |

Every rule, with severities: [docs/RULES.md](docs/RULES.md).

## Quick start

Add `.github/workflows/actions-lock-review.yml`:

```yaml
name: Lockfile review
on:
  pull_request:
    paths: [.github/workflows/actions.lock]

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: feresbr1/actions-lock-review@v1
```

Then run `gh actions-lock` so the lockfile covers the new workflow too. That's it: Dependabot's next action
bump gets a review.

It needs no checkout, no account and no secrets. It reads everything through the GitHub API with the
workflow's own token, so it is safe on pull requests from forks. With a read-only token it writes the review
to the job summary instead of a comment.

## Inputs

| Input            | Default                          | Description                                                                                                                       |
| ---------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `fail-on`        | `high`                           | Fail when a finding has this severity or higher: `critical`, `high`, `medium`, `low`, `info`, `never`.                            |
| `min-age-days`   | `3`                              | Report locked commits younger than this. `0` turns it off.                                                                        |
| `comment`        | `true`                           | Post one PR comment and keep it updated. The job summary is always written.                                                       |
| `mode`           | `auto`                           | `auto`: diff on `pull_request`, `merge_group` and `push`, audit otherwise. `diff` or `audit` to force.                            |
| `ignore`         |                                  | Rule ids, `owner/repo`, `rule:owner/repo` or `owner/*`, comma- or newline-separated.                                              |
| `trusted-owners` | `actions,github`                 | Owners not called out as new third-party code; their fresh releases are reported as low. Your own organization is always trusted. |
| `lockfile`       | `.github/workflows/actions.lock` | Lockfile path.                                                                                                                    |
| `token`          | `${{ github.token }}`            | Needs `pull-requests: write` to comment. Use a token that can read your private actions to review those too.                      |

## Outputs

`changed` (`true`/`false`), `changes` (entries changed), `findings` (count above info), `highest` (`critical` …
`info`, or `none`), `report` (path to the full JSON report), `comment-url`.

```yaml
- uses: feresbr1/actions-lock-review@v1
  id: review
  with:
    fail-on: never
- if: steps.review.outputs.highest == 'critical'
  run: gh pr edit ${{ github.event.number }} --add-label security-review
  env:
    GH_TOKEN: ${{ github.token }}
```

## Weekly audit

On a `schedule` (or any non-PR event) it audits every pin in the lockfile. That catches tags moved after you
locked them, actions archived since, and outdated runtimes:

```yaml
on:
  schedule:
    - cron: '0 6 * * 1'
jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: feresbr1/actions-lock-review@v1
```

## CLI

The same engine runs locally, before you push:

```console
$ npx github:feresbr1/actions-lock-review            # working tree vs. merge base of your default branch
$ npx github:feresbr1/actions-lock-review --base v1.2.0
$ npx github:feresbr1/actions-lock-review old.lock new.lock
$ npx github:feresbr1/actions-lock-review --audit --json
```

```
actions-lock-review  .github/workflows/actions.lock  (backstage-before.lock → backstage-after.lock)

  ↑ github/gh-aw-actions  v1.2.2 → v1.4.0  +4 commits, 300+ files · 5 d old · composite, node24

  no findings  · ok
```

It uses `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token` when available. `--offline` checks only the lockfile
itself. Exit codes: `0` ok, `1` a finding at or above `--fail-on`, `2` usage error. Run `--help` for every flag.

## How it works

1. Finds the PR's merge base (like the "Files changed" tab) and reads the lockfile on both sides via the API.
2. Diffs the dependency graph and pairs old and new entries of the same repository into bumps, using the
   workflows that use them, then the commit, then the nearest version.
3. For each changed entry, asks GitHub: does the repository with this name still have these IDs? Is the
   commit in the ref's history? Is the new commit ahead of, behind, or unrelated to the old one? How old is
   it, is it signed, what runtime does its `action.yml` (or the sub-action your workflow uses) declare?
4. Posts one comment, updates it on every push, annotates the lockfile lines, and fails the check at
   `fail-on`.

About 8 API requests per changed entry, cached and rate-limit aware. The only bundled dependency is `yaml`.

## Limits

- Reviews github.com lockfiles (schema v0.0.1–v0.0.3). GHE.com data-residency hosts aren't supported yet.
- It reports facts and risk signals; it does not read the code for malware. The compare link is where the
  human review happens.
- `fresh-commit` uses the commit date, which can be older than the release date.
- Private actions in other repositories need a `token` that can read them. Otherwise they're reported as
  unreadable.
- With a `paths:` filter, a PR that later reverts its lockfile change won't re-run to update the comment.

## Contributing

Issues and PRs are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). `npm run check` runs everything CI
runs. [Report a bug](https://github.com/feresbr1/actions-lock-review/issues) ·
[Releases](https://github.com/feresbr1/actions-lock-review/releases) · [Security](SECURITY.md)

## License

[MIT](LICENSE)
