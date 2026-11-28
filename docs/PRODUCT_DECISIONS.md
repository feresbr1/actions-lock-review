# Product decisions

_Written 2026-11-28, when the project started._

## The opportunity

On 2026-10-28 GitHub made **workflow lockfiles** generally available: `gh actions-lock` writes
`.github/workflows/actions.lock`, which pins every action a workflow uses, transitive ones
included, to an exact commit plus the owner and repository IDs. Dependabot updates it in the
same PR as a version bump.

GitHub's own documentation says what the lockfile doesn't do:

- "Lockfiles help protect against unexpected dependency changes, but they don't determine
  whether a dependency is safe. Review dependencies before locking them." (GA changelog)
- "A changed `commit` is the code your workflows will run. Treat it the way you'd treat any
  other dependency version bump." A changed `owner_id` or `repo_id` "should be rare" and means
  "investigate before you merge." (how-to, "Reviewing lockfile changes")
- "A lockfile change that moves a floating ref (`v4`, `main`) back to an older commit in its
  history isn't detected, so review lockfile diffs or pin exact tags." (gh-actions-lock README)

So every lockfile PR now ends with "review this diff". In practice a lockfile diff is a wall of
`sha1-…` hashes and numeric IDs that no reviewer can read. I found no tool that reviews these
diffs. `gh actions-lock --verify` checks that the lockfile is in sync. It doesn't explain what
changed or whether it's risky.

Adoption is real and recent: lockfiles were already committed in nats-io/nats-server,
backstage/backstage, PyMySQL, panva/node-oidc-provider, crystal-lang, theupdateframework and
several ngrok repositories within weeks of GA.

## Candidates considered

| Idea                              | Evidence of demand                                      | Competition                                         | Verdict             |
| --------------------------------- | ------------------------------------------------------- | --------------------------------------------------- | ------------------- |
| **Lockfile diff reviewer (this)** | GitHub docs ask for it; GA one month ago; fast adoption | none found                                          | **chosen**          |
| Node 20 runtime scanner           | Node 20 removed 2026-09-23, lots of breakage reports    | deadline passed, short-lived                        | folded in as a rule |
| SHA-pinning tool                  | tj-actions compromise (2025)                            | pinact, ratchet, StepSecurity; now native lockfiles | saturated           |
| Workflow security linter          | high                                                    | zizmor dominates                                    | no edge             |
| Flaky-test detector               | steady                                                  | FlakeGuard, WithSecure, BuildPulse, Trunk           | crowded             |
| CI duration regression comments   | moderate                                                | workflow-timer, Trunk, Datadog                      | crowded             |
| Actions cost estimator            | the self-hosted fee was postponed                       | —                                                   | demand uncertain    |
| AI PR summaries                   | high                                                    | dozens of actions                                   | commodity           |
| Bundle-size comments              | moderate                                                | size-limit, compressed-size-action                  | solved              |
| Link checker                      | moderate                                                | lychee                                              | solved              |

## Product

- **Target user:** maintainers and reviewers of repositories that adopted `actions.lock`, and
  everyone reviewing Dependabot action bumps in those repositories.
- **Core workflow:** add one workflow step → every PR that touches the lockfile gets one
  comment, kept updated, that says in plain words what changed and whether any of it is risky.
  The check fails on high-risk findings.
- **Unique advantage:** it reads the lockfile's own data (commit, ref, IDs, the transitive graph)
  and checks it against GitHub: rollbacks, impostor commits, repojacking, moved release tags,
  fresh releases, dead Node runtimes, archived actions. No account, no service, no data leaves
  GitHub; it uses the workflow's own token.
- **Smallest complete version:** a Marketplace action (diff + audit modes, PR comment, job
  summary, annotations, outputs, ignore list) plus the same engine as a CLI for local use and
  pre-merge checks.
- **How we know it works:** unit tests on real lockfiles from public repositories, an Action
  end-to-end test against a fake GitHub API, live tests against the real API with scenario
  lockfiles that trigger every rule, and dogfooding on this repository's own lockfile.

## Deliberate choices

- **No `@actions/*` dependencies.** The action talks to the REST API with `fetch` and writes
  outputs itself, so the only bundled dependency is `yaml`.
- **Compare against the merge base,** like the PR "Files changed" tab, so changes that landed on
  the base branch are not reported as rollbacks.
- **Never checks out PR code.** Everything is read through the API, so it is safe on fork PRs.
  With a read-only token it skips the comment and still writes the job summary.
- **Severity reflects actionability.** Anything that GitHub will refuse to run, or that looks
  like an attack, is high or critical; signals that need a human glance are medium/low/info.
