# Changelog

## 1.0.0 - 2026-11-28

First release.

- GitHub Action: reviews every change to `.github/workflows/actions.lock` in pull requests, merge
  queues and pushes, and audits all pins on other events.
- One PR comment kept up to date, a job summary, annotations on the lockfile lines, outputs, and a
  JSON report.
- Rules: `identity-changed`, `identity-mismatch`, `commit-not-on-ref`, `rollback`, `tag-moved`,
  `dead-runtime`, `invalid-lockfile`, `lockfile-deleted`, `history-diverged`, `fresh-commit`,
  `archived`, `young-repo`, `unpinned-image`, `workflow-unlocked`, `repo-unavailable`,
  `repo-renamed`, `branch-ref`, `new-action`, `ref-advanced`.
- `fail-on`, `min-age-days`, `ignore`, `trusted-owners`, `mode`, `comment` inputs.
- CLI with the same engine: git refs, two files, `--audit`, `--offline`, `--json`, `--markdown`.
