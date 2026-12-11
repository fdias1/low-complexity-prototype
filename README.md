## test if it works

# Low-complexity pull request prototype

Open pull requests against `staging`. This repository approves a small pull request as the GitHub App `low-complexity-prototype`. It does not merge.

The app is only an identity. Classification lives in this repository. The workflow reads the policy and the classifier from the **base** commit, then reads the diff from the API. It does not check out the pull request head and it does not run the head's code.

`main` is not an approval target. A pull request whose base is not `staging` is not approved, and a previous approval from this app is dismissed.

## What gets approved

From `.github/low-complexity-policy.yml` on the base branch:

- At most 10 files.
- At most 200 lines, counting additions and deletions together.
- At most one top-level area. The area is the first path segment: `docs/a.md` and `docs/b.md` are one area; `docs/a.md` and `src/b.js` are two. A file at the repository root is its own area.
- Base `staging` only.
- Not a draft and not from a fork.

These paths always need a human review, whatever the size:

- `.github/**`, `infrastructure/**`, `security/**`, Dockerfiles, Terraform, and this workflow
- `package.json`, `yarn.lock`, `pyproject.toml`, `poetry.lock`, `requirements*.txt`
- auth, permission, session, secrets, `.env*`, migrations, and schema

The title pattern `^[TAS-\d+]` is stored and **disabled**. This prototype does not use Notion.

## What this does not do

- No auto-merge.
- The app is not a bypass actor. Branch protection still requires a pull request and one approving review.
- No `pull_request_target`.
- No user PAT. `GITHUB_TOKEN` is read-only. `gh pr review --approve` uses an installation token from `actions/create-github-app-token`.
- Forks do not receive the Actions secrets, so they are not approved.
- A human "request changes" review is left in place and continues to block the merge.

## GitHub App

Create the app on the personal account. Do not reuse it for any other repository.

1. Settings → Developer settings → GitHub Apps → New GitHub App.
2. Name: `low-complexity-prototype`.
3. Homepage URL: `https://github.com/fdias1/low-complexity-prototype`.
4. Webhook: uncheck Active.
5. Repository permissions, and only these:
   - Contents: Read-only
   - Issues: Read and write
   - Pull requests: Read and write
   - Metadata: Read (GitHub requires this)
6. No organization permissions. No Administration.
7. Where can this GitHub App be installed: Only on this account.
8. After creating it, install it on this account and select only this repository.
9. Generate a private key. Put the App ID and the PEM into Actions secrets. Delete the local `.pem`. Do not commit it.

Actions secrets, repository scope:

| Name                             | Value                                            |
| -------------------------------- | ------------------------------------------------ |
| `LOW_COMPLEXITY_APP_ID`          | The app's numeric ID                             |
| `LOW_COMPLEXITY_APP_PRIVATE_KEY` | The whole PEM, including the BEGIN and END lines |

## Try it

After the secrets exist:

- A pull request to `staging` that only edits this README should be approved, commented, and labeled `low-complexity`.
- A pull request that touches `package.json`, or whose base is `main`, should get a comment and no approval.
- Changing the base away from `staging` dismisses the app's earlier approval. The workflow listens to `edited` for that reason. A `branches: [staging]` filter would not run in that case, and the old approval would remain.

## Branch protection on `staging`

- Pull request required before merging.
- One approving review.
- Stale reviews are dismissed on a new push.
- The `test` check is required. That check is the classifier test job, which runs the tests from the base commit.
- Administrators are included (no bypass).
- Auto-merge is off.

The personal account does not copy an organization ruleset or a bypass list.

## Limits

A pull request from this same repository can change `.github/workflows/autoApproveLowComplexity.yml`. GitHub then runs that edited workflow, with access to the app secret. The denylist stops the **base** workflow from approving such a diff. It cannot stop a replacement workflow. Read any pull request that touches the workflow or the policy before merging it.

On a protected branch, GitHub may refuse the dismiss API unless the caller is an admin. The workflow still removes the label and updates the comment. A later push drops the approval because stale reviews are dismissed. Changing the base away from protected `staging` dismisses through the API while the pull request targets the other branch.

The pulls API counts a binary file as zero lines. `git diff --numstat` marks binaries with `-`, and those are rejected because the line count is unknown.
