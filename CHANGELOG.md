# Changelog

## 1.0.1 - 2026-11-29

- `dead-runtime` is now **medium** (low when found by a repository scan), and its message is
  corrected. After Node 20 was removed, runners run `node12`/`node16`/`node20` actions on Node 24
  instead of failing them. 1.0.0 wrongly said the step fails.
- Actions owned by the repository's own organization are trusted: they're not called out as new
  third-party code, and their fresh releases are reported as low.
- CI: lint, types, unit, integration and live API tests; `actions.lock` verification; and the
  action reviewing this repository's own lockfile.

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
