# The retarget gate on GitHub: only a workflow's latest run on a commit counts

2026-12-28 · `ci/retarget-live-proof` · safeinsights/sssb#1189, safeinsights/sssb#1180

`2026-12-21-int-pr-retarget.md` built `retarget.yml` without ever seeing a base change on GitHub, and assumed that of two
checks of one name the newer counts. The maintainer allowed a throwaway pull request to find out
(safeinsights/sssb#1285, closed unmerged). The assumption was wrong, and the gate had a hole.

**How it was read.** A pull request into `main` reads blocked or behind for reasons of its own (its missing review, a
base that moved) whatever its checks say, so every verdict below is GitHub's `mergeStateStatus` with an `int-*` branch
as the base: that ruleset requires the same nine checks as `main`'s and no review. It does not require an up-to-date
branch, as `main`'s does. **The verdict on `main` itself was not observed**; it is taken to judge the same checks the
same way. `gh pr checks --required` and the rollup are no verdict: both list checks of runs that no longer count, and
`gh pr checks` reported a failure on a pull request GitHub called clean, and exit status 0 on one it called blocked.

## The rule

Observed with cancelled and failed checks, on one head commit:

| The commit holds                                                                        | GitHub says |
| --------------------------------------------------------------------------------------- | ----------- |
| a failure from an older `retarget` run, a pass from a newer one                         | clean       |
| the same, and the older run re-run, so its failure is the newest check by every time    | clean       |
| a cancelled check from the latest `retarget` run, older passes of the name              | blocked     |
| the same, then a title edit, whose newer `retarget` run reports other names             | clean       |
| the latest `retarget` run cancelled, then `checks` re-run: its pass is the newest check | blocked     |
| the latest `retarget` run passing, a cancelled check of the name in `checks`            | blocked     |

So: **of each workflow's runs on a commit, only the latest run's checks count towards the required ones** (a re-run
does not make a run the latest), **and every check of a required name across those latest runs must pass.** Neither the
newest check nor any one passing check decides. This corrects the earlier record's open question 2 and its second case:
what matters between two runs of one workflow is which was started, never which finished last.

## What that did to the gate as built

- **A title or body edit after a retarget dropped its failure** (the fourth row). The edit's run, under
  `edit (base unchanged)`, became the latest of `retarget`, and `checks`' skipped passes were all that was left under the
  required names. Editing the title or body is a natural thing to do when retargeting. This was the real hole.
- **A push, then a retarget two seconds later, took the fast path anyway.** Push at 06:36:32, base changed to `main` at
  06:36:34; the `checks` run for the new commit carried `int-p2-wave9` in its event, started its job at 06:36:56 and
  skipped. Only the `retarget` run's failure held it.
- **A base change need not start a `retarget` run at all.** Twice a push and a retarget within about a second of each
  other started none; the `checks` run then carried `main` and took the full path (both cancelled before they finished).
  And safeinsights/sssb#1211's retarget on 2026-12-25 has none either: that head conflicts with the new base's tip when merged locally, and GitHub starts no `pull_request` run for a conflicted
  pull request, which is the likely reason. What holds that one is **`main`'s ruleset requiring
  an up-to-date branch**: a conflicting pull request lacks `main`'s tip, so it needs a push before it can merge. The gate
  depends on that setting.
- **Re-runs were no hole by themselves.** A re-run of an older `retarget` run does not count, and a re-run of the older
  `checks` run (safeinsights/sssb#1180) posts passes that the latest `retarget` run's failure still stands against. That
  failure is all that stood there, which the title edit removed.
- The rest held: the required names appear on a base change, red for `main` and green into an `int-*` branch; a title
  edit on its own posts `edit (base unchanged)`; a push at `main` takes both jobs down the full path (cancelled once
  seen) and leaves the red checks on the old commit.

## Decisions

- **`retarget.yml` reports under `adoption-probe` and `pack-and-consume` on every edit**, so its latest run always
  carries a verdict. The computed job names are gone. A pass there overrides nothing: the last row.
- **`retarget.sh` fails the run of a base change**, on the event's own word, unless the base is an integration branch.
  Any later edit it judges from the pull request's history: it passes on an integration base, where the base never
  changed, or where the head commit was pushed strictly after the last base change. Base changes come from the pull
  request's timeline (automatic ones included) and push times from the head branch's activity, GitHub's own record; a
  commit's date is whatever its author chose. Anything it cannot read fails. No rule that looks only at the current
  event could work: a title edit after a retarget looks like any title edit.
- **`int-pr.sh` reads the pull request's current base** and takes the fast path only when that and the run's own base
  are both integration branches, failing to the full run on any error. It can only take a fast path away. It covers the
  race above and a base change that starts no `retarget` run, and it is what safeinsights/sssb#1180 asked for, but for its stacked
  case (below).
- **`pull-requests: read`** on the four jobs that read the pull request. Nothing writes.

## The new gate, seen live

On a second throwaway pull request carrying it (safeinsights/sssb#1298, closed unmerged), with the token's
`contents: read` and `pull-requests: read` enough for both reads:

- A title edit with an `int-*` base passed; a retarget at `main` failed both jobs, on the event's own word.
- **A title edit while still at `main` failed both**, "the base changed at 07:00:12, and this commit was pushed before
  that, at 06:58:28": the hole, closed.
- A push then a retarget, again: once the `checks` run's event already carried `main`, and once it carried
  `int-p2-wave9` and read `main` ("this run started when it was int-p2-wave9"). It took the full path both times (cancelled before finishing),
  and the `retarget` run failed.
- A push at `main`, then a title edit: passed, "pushed at 07:11:50, after the last base change at 07:10:50". The
  full run that push started passed every required check, `adoption-probe` and `pack-and-consume` run in full.

## Accepted, and not covered

- A retargeted pull request needs a push, then every later edit passes; closing and reopening it does not clear it. A
  push in the same second as the base change fails; push again. A read that failed is cured by re-running the latest
  `retarget` run.
- **A retarget's run takes 2 to 3 seconds to exist.** A merge in that window, of a pull request already approved and up to
  date with `main`, sees only the old passes. No workflow can close this; a `main` ruleset requiring a check name that
  a fast-path run never posts would, and that is the maintainer's decision.
- A re-run of an integration-base `checks` run after a retarget does the full work on the run's original merge commit,
  which need not be a merge with `main`. The `retarget` failure still stands over it.
- A fork's head activity is read with this repository's token as public data: read without any token on another public
  repository's fork pull requests it answered; with the token it was not tried. Where it cannot be read, a retargeted
  fork pull request fails on each edit until a push.
- An edit within seconds of a base change trusts the timeline to show that change already. If it did not yet, the edit's
  run would pass as "never changed" and drop the base change's failure. Not seen, and not tried.
- The docs-only fast path and `changeset-required` are still judged on the base their run had, as before.
- **Two runs of one workflow on one commit from different events or pull requests** (an integration branch's push run
  beside its pull request into `main`; two pull requests with one head, the stacked case of the earlier record) were not
  tried, for `checks.yml` or for `retarget.yml`. If GitHub groups them as it groups two runs of one pull request, only
  the later one counts. safeinsights/sssb#1296.
- A retarget that lands after the fast-path job read the base and that starts no run would slip through, but for `main`'s
  up-to-date requirement where it conflicts. Beside a push, the job reads the base many seconds after it.
