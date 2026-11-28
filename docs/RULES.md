# Rules

Every finding has a stable rule id. Use it in the `ignore` input (`ignore: fresh-commit`,
`ignore: archived:owner/repo`, `ignore: owner/*`) or the CLI's `--ignore`.

Severity decides whether the check fails: `fail-on: high` (the default) fails on `high` and
`critical` findings.

| Rule                | Severity        | What it means                                                                                                                                                                                                                                                                                                                          |
| ------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity-changed`  | critical        | An entry's `owner_id` or `repo_id` changed in this diff. The name now points at a different account or repository. GitHub's docs say to investigate before merging.                                                                                                                                                                    |
| `identity-mismatch` | critical        | The IDs recorded in the lockfile don't match the repository that has that name on GitHub today. The name was deleted and re-created, or moved to a different account (repojacking).                                                                                                                                                    |
| `commit-not-on-ref` | critical / high | The locked commit is not in the history of its recorded tag or branch. That is what an impostor commit (pushed to a fork, served under the parent repo's name) looks like. It also fires when the ref was force-moved or deleted. GitHub refuses to run such pins. Critical for exact release tags (`v1.2.3`), high for floating refs. |
| `rollback`          | high            | The new commit is an ancestor of the old one, so the action moves back in time. `gh actions-lock --verify` doesn't detect a floating ref moved back to an older commit.                                                                                                                                                                |
| `tag-moved`         | high            | The lockfile records commit A for release tag `v1.2.3`, but the tag now points at commit B. Release tags should never move. Re-pointed tags are how the tj-actions/changed-files compromise spread.                                                                                                                                    |
| `dead-runtime`      | high / medium   | The action at the locked commit declares `node12`, `node16` or `node20`. GitHub-hosted runners removed Node 20 on 2026-09-23, so the step fails. Medium when the file was found by scanning the repo, not from a path your workflows use.                                                                                              |
| `invalid-lockfile`  | high            | The head lockfile doesn't parse. GitHub rejects it, so onboarded workflows stop running.                                                                                                                                                                                                                                               |
| `lockfile-deleted`  | high            | The lockfile is removed: every pin is gone.                                                                                                                                                                                                                                                                                            |
| `history-diverged`  | medium          | The new commit isn't a descendant of the old one. That's normal when switching release lines, and also what a rewritten tag looks like.                                                                                                                                                                                                |
| `fresh-commit`      | medium / low    | The locked commit is younger than `min-age-days` (default 3). Compromised releases are usually caught within days. Low for `trusted-owners`.                                                                                                                                                                                           |
| `archived`          | medium          | The action's repository is archived: no more fixes.                                                                                                                                                                                                                                                                                    |
| `young-repo`        | medium          | A newly added action whose repository is less than 30 days old.                                                                                                                                                                                                                                                                        |
| `unpinned-image`    | medium          | A Docker action runs `docker://image:tag` without an `@sha256:` digest. Images are outside the lockfile.                                                                                                                                                                                                                               |
| `workflow-unlocked` | medium          | A workflow was removed from the lockfile while its file still exists, so its actions resolve from mutable tags again.                                                                                                                                                                                                                  |
| `repo-unavailable`  | medium / info   | The action's repository can't be read with the token. It's deleted or private. Info when the owner is your own organization (likely a private action).                                                                                                                                                                                 |
| `repo-renamed`      | low             | The repository was renamed or transferred (same IDs). Update `uses:` so the old name can't be claimed.                                                                                                                                                                                                                                 |
| `branch-ref`        | low             | The entry was locked from a branch. Every relock pulls whatever is on the branch.                                                                                                                                                                                                                                                      |
| `new-action`        | info            | A new third-party action (owner not in `trusted-owners`), with its owner and star count.                                                                                                                                                                                                                                               |
| `ref-advanced`      | info            | A floating ref (`v4`, `main`) has moved past the locked commit. Run `gh actions-lock --relock` when you want it.                                                                                                                                                                                                                       |

## What each change shows

Every changed entry gets a table row with:

- **Change**: the old and new ref and commit, linked.
- **Code**: commits ahead or behind, and files changed, linked to GitHub's compare view. That
  link is the real code review of a version bump.
- **Commit age**: how old the locked commit is.
- **Runtime**: what the action's `action.yml` declares (`node24`, `composite`, `docker`).
- **Signed**: whether GitHub verified the commit's signature.

## API usage

A changed entry costs about 8 REST requests. Responses are cached per run, and at most 6
requests run at once. Audit mode on lockfiles with more than 60 entries skips the runtime
lookups to stay within `GITHUB_TOKEN` limits.
