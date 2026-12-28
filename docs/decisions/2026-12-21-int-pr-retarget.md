# A pull request retargeted from an integration branch cannot keep the fast path's passes

2026-12-21 · `ci/int-pr-retarget` · safeinsights/sssb#1090 (the gaps `2026-12-19-int-pr-fast-path.md` left)

A pull request into an integration branch (`integration`, `int-*`) takes the fast path: `adoption-probe` and
`pack-and-consume` report success after a step that says they skipped. A required check is judged on the head commit, by
name, and GitHub runs no `pull_request` workflow on a base change (checks.yml listens for `opened`, `synchronize` and
`reopened`). So a pull request retargeted at `main` with no push kept those passes. Decisions:

- **Case 1, retarget: closed by `.github/workflows/retarget.yml`.** It runs on `pull_request` `types: [edited]`, which a
  base change is, with two jobs whose ids are the required names. Each job's `name` is
  `${{ github.event.changes.base && '<required name>' || 'edit (base unchanged)' }}`: `changes.base` is an object (truthy)
  when the base changed and absent for a title or body edit, so only a base change reports under a required name, and a
  title edit posts a passing check of a name no ruleset requires. Both jobs run `.github/scripts/retarget.sh`, which
  judges the NEW base with `int-pr.sh` (one definition of "integration branch", case and slash included): green when the
  new base is an integration branch, where the fast path applies as to any pull request into it; red otherwise, with a
  message asking for a push. A push gives the pull request a new head commit, so the red check is no longer on it, and
  `checks.yml` runs both jobs in full against the new base.
- **Red on every base that is not an integration branch, not only from one.** The issue named a change from an integration
  branch to one that is not. The script fails any base change whose new base is not an integration branch (`main` to a
  release branch too): a pass judged on the old base (the fast path, the docs-only fast path, `changeset-required`'s
  `BASE_REF`) is no evidence for the new one, and a forced push there costs a minute. Int-to-int and main-to-int pass:
  the first is the fast path's own case, and the second only ever needs less than the full run the pull request had.
  Retargeting also invalidates `changeset-required` and the docs-only fast path's judgement, not only the two fast-path
  jobs; failing the two required names holds the pull request until a push, which re-runs everything.
- **No `if` anywhere, and nothing that changes how the step runs.** GitHub counts `skipped` as a pass (its "Troubleshooting required status checks": "Successful
  check statuses are `success`, `skipped`, and `neutral`"), and a skipped job shows its `name:` expression unevaluated. So
  the name and the step's exit status separate the cases. The script failing fails the job; no `continue-on-error`.
- **No concurrency group.** A group shared with `checks.yml` would let an edit cancel the pull request's real run, and a
  group of its own would let a title edit seconds after a retarget cancel the retarget's run (a cancelled check is no
  pass, so the pull request would wait for a push anyway). The jobs take seconds. `edited` also fires on every title and
  body edit; each costs two such jobs.
- **A push is the cure; a re-run is not.** Re-running a job re-uses the original event, base included: a re-run of the
  retarget's red job is red again. The message says push: closing and reopening starts `checks.yml` too, but leaves the
  red check on the same head commit, and only a new head commit is a clean slate.
- **The job's name and the script read one condition.** The workflow passes `BASE_CHANGED` (`changes.base != null`, the
  test the name uses); a base change with no `from` is judged on the new base like any other, never waved through.

**Accepted, with the reason.**

- **A re-run of an OLDER `checks.yml` run puts the fast path's passes back.** The old run's event still names the old
  base, so "Re-run all jobs" on it takes the fast path again and posts newer green `adoption-probe` and `pack-and-consume`
  after the retarget's red ones, on the same head commit (a review found it). It is the case-2 shape below (a deliberate
  re-run of one old run), and costs the same: a red `main` push run after the merge, never a release. What would close
  it is the fast-path step reading the pull request's CURRENT base from the API (`pull-requests: read` in both jobs, and
  an API call in each fast-path run, failing closed to the full run) instead of trusting the run's event; with it,
  `retarget.yml` would still be needed, since nothing else runs on a base change. Filed as a follow-up issue rather than
  widening two jobs' permissions here.
- **A retarget between two integration branches, or from `main` into one, passes.** The fast path's own case, but the
  docs-only fast path and `changeset-required` were judged against the old base, so a docs-only pull request retargeted
  at an integration branch that lacks the old base's code can land unproved until the push run of the merge. Proof after
  the merge is the integration design (`2026-12-19-int-pr-fast-path.md`).
- **Not verifiable offline:** whether GitHub reads `retarget.yml` for a pull request whose head and old base both
  predate it (a workflow file is read from the pull request's merge commit), and a fork pull request whose runs wait for
  approval leaves the stale passes visible meanwhile. The live proof below shows the first on a branch cut after this
  lands; a branch cut before it needs a push anyway, to take in the workflow.

**Open question 1: is a job's computed `name` the check run's name, so the ruleset sees it?** What GitHub's documentation
establishes: `jobs.<job_id>.name` accepts the `github`, `needs`, `strategy`, `matrix`, `vars` and `inputs` contexts
(Contexts reference, "Context availability"), so `github.event.changes.base` is allowed there; an expression's operands
that are objects are truthy ("falsy values (`false`, `0`, `-0`, `""`, `''`, `null`) are coerced to `false` and truthy
(`true` and other non-falsy values) are coerced to `true`", Expressions); and a check is "named after the job" (the
rulesets here already require `sssb / unit (1/2)`, a name computed from `matrix.shard` and `inputs.unit-shards` in
`app-checks.yml`, by that computed name, which is working evidence that a ruleset reads the computed name). What the
documentation does not establish, and a live run must: that `github.event.changes.base` resolves in a job name on a real
`edited` event with the payload GitHub sends (the webhook documents `changes.base.ref.from` and `changes.base.sha.from`
for it). The pull request that carries this change can show half of it: its own title edit runs `retarget.yml`, and its
check runs must be named `edit (base unchanged)` (see the PR's report).

**Open question 2: which check of a name counts when several exist on one commit?** GitHub's documentation says the
required checks "must pass on the latest commit SHA" and, for check runs, that "required status checks only evaluate the
latest check suite for each workflow". Observed on this repository: the newest of a name counts. The design needs the
retarget workflow's red check to count against a green one of the same name from `checks.yml`, a different workflow, on the
same commit: newest-wins gives that (the retarget run is the later), and so would "all must pass". It does not survive "any
success satisfies".

**The gap that stays, to be tried live.** If only the LATEST check suite of `retarget.yml` is evaluated, a title or body
edit made after a retarget and before a push starts a newer retarget suite whose checks carry the non-required name, and
the red `adoption-probe` of the older suite stops counting, leaving `checks.yml`'s fast-path pass on the commit.
GitHub's text, quoted above, says this about check runs a workflow did not create itself; whether it holds for a workflow's
own older run is not documented. A fix would have to carry the verdict across edits (the job would have to know the head
commit's passes were judged on another base, which needs the Actions API and `actions: read`, or a commit status, which
needs `statuses: write` and outlives a close and reopen). Not built: it widens the workflow's permissions for a window
that needs a retarget, an unrelated edit, and a merge with no push, and `main`'s ruleset requires an up-to-date branch,
and `main`'s push run, which `release.yml` waits for, runs both jobs in full. What is lost is a red `main` after such a
merge, never a release. The live proof the manager can run (the issue's "one retarget on a throwaway pull request") has a
step 5 for it, below.

**Live proof, for the manager (nothing here was done: this change may create no throwaway pull request and retarget
none).** On a branch with a trivial change, once this workflow is on `integration` or the `int-*` branch used:

1. Open a pull request into `int-x`. Its checks run; `adoption-probe` and `pack-and-consume` say they skipped.
2. Edit its title. `gh api repos/safeinsights/sssb/commits/<head sha>/check-runs --jq '.check_runs[] | [.name,.conclusion,.app.slug] | @tsv'`
   must show two `edit (base unchanged)` check runs, success, and no new `adoption-probe`.
3. Retarget it at `main` (`gh pr edit <n> --base main`). Within a minute `adoption-probe` and `pack-and-consume` must each
   show a NEW check run, `failure`, from the `retarget` workflow, and the pull request's merge box must refuse the merge
   by those names.
4. Push an empty commit: `checks.yml` runs in full, both jobs run for real, and the red checks belong to the old commit.
5. (The gap) Repeat 1 and 3, then edit the title before pushing. If the merge box still refuses, the gap is closed by
   GitHub; if it allows the merge, the gap is real, and the fix above is owed.
6. Retarget a pull request from `main` into `int-x`: the two jobs pass and the merge box does not wait on a push.

**Case 2, stacked pull requests: accepted.** A head commit that is also the head of a pull request into an integration
branch (`int-x` into `int-y`) and of one into `main` carries a fast-path run beside the real one. The real one is created
at the same time and completes later, so it is the newer and counts; a stale pass can come only from someone re-running the
fast-path run after the real one went red. That takes a stack of an integration branch on another (the waves here cut
every `int-*` branch from `main`'s release commit), and a deliberate re-run of one run among the pull request's checks,
and what it costs is a red `main` push run after the merge, never a release (`release.yml` reads `main`'s push run, which
runs both jobs in full). The cure the issue proposed, `int-pr.sh` declining the fast path when the head commit is also the
head of an open pull request into `main`, needs `pull-requests: read` in both jobs and an API call in every fast-path run, to
close a hole that needs the unusual stack and a re-run of the wrong run. Not built; the rule for whoever stacks them is not
to re-run the fast-path run.

**Case 3, a re-run push run: already closed.** The issue described a skipped `changeset-required` on an integration
branch's tip, from a push run of `checks.yml`. That job moved to `changeset.yml`, a workflow only pull requests start
(`2026-12-19-wave4-review-code-fixes.md`), and `tests/tooling/app-checks-workflow.test.ts` ("reports changeset-required only
from a workflow no push starts") holds that no push-started workflow has a job of that name, so there is no push-run check to
re-run. A re-run of a push run of the two fast-path jobs re-runs full jobs: a push never takes the fast path.

`tests/tooling/retarget-workflow.test.ts` holds the workflow's shape (the computed names, `edited` alone, no `if`, no
concurrency group, the script's environment) and the script's verdicts; each was seen to fail with the shape broken (a
fixed name, a `push` trigger, a concurrency group, an `if`, a script that passes a non-integration base).

## Addendum, 2026-12-28

Seen live on GitHub (safeinsights/sssb#1189): the newest check of a name does not decide. Only each workflow's latest run on a
commit counts, so a title edit dropped this gate's failure. `2026-12-28-retarget-live-proof.md` records the rule and
the gate as it now is; the computed job names, the event-only verdict, open question 2's answer and the second
case's reasoning above are superseded.
