# Security policy

actions-lock-review is a security tool, so a false negative (a risky change it misses) counts as a
security bug as well as a crash.

## Reporting

Please report vulnerabilities privately through
[GitHub security advisories](https://github.com/feresbr1/actions-lock-review/security/advisories/new),
not public issues. Expect a first answer within a few days.

## Supported versions

The latest `v1.x` release.

## What the action can access

- It reads repository contents and public action repositories through the GitHub API with the token
  you pass (default `github.token`).
- It writes one pull request comment when the token allows it.
- It never checks out or executes pull request code, sends data anywhere other than the GitHub
  API, or stores anything outside the runner's temp directory.
