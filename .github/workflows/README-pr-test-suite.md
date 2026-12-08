# PR test suite (manual)

Nothing in this suite runs automatically. A person dispatches one workflow,
`pr-test-suite.yml`, and it tests a pull request merged into its base branch.

## Dispatch

From the UI: Actions tab, "PR test suite", "Run workflow", pick the branch the
suite lives on, fill in the inputs.

From the CLI:

```sh
gh workflow run pr-test-suite.yml -R <owner>/<repo> --ref <suite-branch> \
  -f pr=https://github.com/wso2-open-operations/cs-tools/pull/123 \
  -f components=all
```

| Input | Default | Meaning |
|---|---|---|
| `pr` | required | A full PR URL, or a bare number (`123`, `#123`). A trailing slash, `/files` and `?query` are accepted. A URL for another repository (for example a fork) overrides `repository`. |
| `components` | `all` | `all`, or a comma list of `entity-service`, `go-services`, `webapps`, `openapi`. There is no path filtering: what you select is what runs, so runs are comparable. |
| `repository` | `wso2-open-operations/cs-tools` | Repository the bare PR number belongs to. |

## What is tested

The test ref is `refs/pull/<n>/merge`, the PR merged into its base. Exceptions,
all stated at the top of the run summary:

- PR has conflicts (not mergeable): no merge ref exists, so the head commit is
  tested alone. Results say nothing about the merged state.
- PR already merged: the commit it was merged as is tested.
- PR closed without merging: the head commit is tested.

## Components

| Component | Workflow | Checks |
|---|---|---|
| `entity-service` | `_pr-entity-service.yml` | Go build and tests of the entity service against an ephemeral Postgres with fictional data. |
| `go-services` | `_pr-go-services.yml` | Build and tests of the Go backend services. |
| `webapps` | `_pr-webapps.yml` | Install, type check, lint, tests and build of the web apps. |
| `openapi` | `_pr-openapi.yml` | `.github/scripts/check-openapi-specs.py` over every tracked OpenAPI spec: stray keys from unquoted commas, duplicate keys, files that do not parse. |

The `_pr-*.yml` files are `workflow_call` only and cannot be dispatched alone.

## Reading the result

Open the run, then the summary page. It shows, top to bottom: the PR header
(title, base, head sha, tested ref, components, changed files), one section per
component (what ran, counts, what was skipped and why), and a final table with
one row per component: `passed`, `not selected`, or the failing result. The
`Report` job fails when any selected component did not pass, so the run status
is the verdict. Failure logs and reports are attached as artifacts.

## Limits and known behaviour

- The suite code comes from the branch it is dispatched on; the code under test
  comes from the PR. A PR that edits these workflows is still tested by the
  suite's own version.
- GitHub lists `workflow_dispatch` workflows in the Actions UI, and lets
  `gh workflow run` find them by file name, only when the file exists on the
  default branch, or when the file has already been registered by an earlier
  event on another branch (for example a push). A dispatch-only workflow that
  lives solely on a non-default branch answers `HTTP 404: workflow ... not found
  on the default branch`. Deliver the suite by merging it to the default branch.
- Concurrency is per `repository` plus `pr` input string. A URL and a bare
  number for the same PR run in separate groups.
- The token is the built-in read-only `GITHUB_TOKEN`; no secrets are used. A
  PR in a repository the token cannot read reports "not found".
- `mergeable` is computed by GitHub on demand; the resolver retries for about
  20 seconds and then treats the PR as not mergeable.
