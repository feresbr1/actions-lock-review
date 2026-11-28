# Launch kit

Nothing here has been posted. Every channel below needs the maintainer's own account. Read each
community's rules first, post once, and answer questions; don't cross-post the same text.

## One-liner

> Code review for your GitHub Actions lockfile: every PR that changes `actions.lock` gets a
> readable comment, and the check fails on rollbacks, impostor commits, repojacking and moved tags.

## GitHub release / announcement

**actions-lock-review 1.0: make `actions.lock` diffs reviewable**

GitHub's workflow lockfiles went GA on 2026-10-28. Its docs say lockfiles "don't determine whether
a dependency is safe" and ask you to review lockfile diffs. Those diffs are `sha1-…` hashes and
numeric IDs. This action turns each change into "v1.2.2 → v1.4.0, +4 commits, 300+ files, signed,
5 days old, node24", with a link to the code diff. It fails the check on:

- `owner_id`/`repo_id` changes or mismatches (repojacking)
- commits not reachable from their tag (impostor commits)
- rollbacks (the new commit is older), which `gh actions-lock --verify` doesn't detect
- release tags moved after locking

It also warns about actions that still declare node20/16/12, which runners now force onto Node 24.

One workflow step, no account, no checkout, works on fork PRs.

## Show HN

**Title:** Show HN: Review GitHub Actions lockfile diffs (rollbacks, impostor commits, repojacking)

**Text:**
GitHub shipped workflow lockfiles last month. `gh actions-lock` pins every action, transitive ones
too, to a commit plus the owner and repo IDs. The docs tell you to review lockfile changes, but a
lockfile diff is a column of hashes. I built a GitHub Action (and CLI) that diffs the lockfile
graph, pairs old and new entries, and checks each one against the API. It asks whether the commit
is in the tag's history, whether the new commit is behind the old one, whether the IDs still match
the name, how old the commit is, and what runtime it declares. Then it posts one comment and fails
on the risky cases. I tested it on real lockfile PRs from backstage and crystal-lang. Feedback on
the rules and severities is very welcome.

## Communities (check rules before posting)

| Where                                                  | Angle                                                                      | Notes                                                          |
| ------------------------------------------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------- |
| r/github                                               | "Reviewing the new actions.lock diffs"                                     | Self-promotion is allowed in moderation; lead with the problem |
| r/devops                                               | Supply-chain angle, tj-actions retrospective                               | Weekly self-promo thread where required                        |
| r/netsec                                               | Only as a technical write-up (impostor commits + repojacking in lockfiles) | No product posts; link a blog-style explanation                |
| Hacker News                                            | Show HN above                                                              | Post on a weekday morning US time                              |
| GitHub Community discussions, Actions category         | Answer questions about reviewing lockfile PRs                              | Only where it answers the question asked                       |
| github/gh-actions-lock discussions/issues              | Suggest a "Reviewing lockfile changes" link                                | Ask maintainers before linking                                 |
| awesome-actions, awesome-github-actions-security lists | PR adding the action                                                       | Follow each list's format                                      |
| Dev.to / Hashnode                                      | "What to look for in an actions.lock PR" tutorial                          | Real examples from public repos                                |

## Directories and registries

- **GitHub Marketplace:** publish the v1.0.0 release (Releases → edit → "Publish this Action to
  the GitHub Marketplace", category Security, secondary Code review).
- **npm:** `actions-lock-review` is unclaimed. Publishing needs `npm login`. Until then,
  `npx github:feresbr1/actions-lock-review` works.

## Integration ideas

- Suggest the action in the gh-actions-lock docs' "Reviewing lockfile changes" section.
- A Renovate/Dependabot recipe: auto-approve lockfile bumps when `highest` is `none`.
- An org-wide required workflow (ruleset) that runs the review on every repository.

## Keywords and search queries

`actions.lock`, `gh actions-lock`, GitHub Actions lockfile, workflow dependency lockfile, review
actions.lock diff, Dependabot actions.lock, GitHub Actions supply chain security, impostor commit
GitHub Actions, repojacking GitHub Actions, tag moved GitHub Action, node20 deprecated action,
pin GitHub Actions to SHA.
