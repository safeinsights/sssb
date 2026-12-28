#!/usr/bin/env bash
# Is this run a pull request into an integration branch? checks.yml runs it in the jobs with an integration fast path
# (adoption-probe and pack-and-consume): true lets such a job skip its expensive steps. The job still RUNS and reports a
# conclusion, under its own name, so no required check goes missing (docs/decisions/2026-12-19-int-pr-fast-path.md).
#
# AN INTEGRATION BRANCH is `integration`, or `int-` followed by anything but a `/`: the branches the "integration and
# int-*" ruleset covers (a ruleset's `*` does not match `/`), and the ones checks.yml's `push` trigger names. A slice
# merged into one of them is proved after the merge, by the full run of that push; the pull request from the branch into
# `main` runs everything before anything reaches `main`.
#
# The answer is true only when BOTH the base the run started with AND the base the pull request has NOW are integration
# branches, and the event is `pull_request`. Anything else is false, and the job does its whole work: a push (to `main`,
# `integration` or an `int-*` branch) never takes the fast path.
#
# THE CURRENT BASE IS READ FROM THE API, because a re-run of a run reuses its event: "Re-run all jobs" on a run started
# into an integration branch, after the pull request was retargeted at `main`, would skip again and post newer passes
# over retarget.yml's failures (safeinsights/sssb#1180; docs/decisions/2026-12-28-retarget-live-proof.md). It fails
# closed: an API that errors or answers nothing is the full run. Reading it can only take a fast path away.
#
# A pull request's base can change with no push, and no run: retarget.yml judges that (retarget.sh asks this script
# about the new base; docs/decisions/2026-12-21-int-pr-retarget.md).
#
# Inputs, all environment: EVENT_NAME (github.event_name), BASE_REF (github.base_ref), PR_NUMBER
# (github.event.pull_request.number), REPO (github.repository) and GH_TOKEN (github.token, with `pull-requests: read`),
# passed as environment, never interpolated into the script, so a value cannot become shell. Writes `int-pr=true|false`
# to $GITHUB_OUTPUT when it is set, prints the answer and why either way, and exits 0.
set -euo pipefail

answer() {
    echo "int-pr=$1"
    echo "$2"
    if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "int-pr=$1" >> "$GITHUB_OUTPUT"; fi
    exit 0
}

# `integration`, or `int-` followed by anything but a `/`.
integration_branch() {
    case "$1" in
    */*) return 1 ;;
    integration | int-*) return 0 ;;
    *) return 1 ;;
    esac
}

[ "${EVENT_NAME:-}" = pull_request ] || answer false "not a pull request (${EVENT_NAME:-unset}): everything runs"

base=${BASE_REF:-}
integration_branch "$base" ||
    answer false "the pull request's base is ${base:-unset}, not an integration branch: everything runs"

number=${PR_NUMBER:-}
[[ $number =~ ^[0-9]+$ ]] || answer false "no pull request number to read the current base by: everything runs"
current=$(gh api "repos/${REPO:-}/pulls/$number" --jq .base.ref) ||
    answer false "the pull request's current base could not be read from the API: everything runs"
integration_branch "$current" ||
    answer false "the pull request's base is now ${current:-unreadable}, not an integration branch (this run started when it was $base): everything runs"

answer true "the pull request's base is $current, an integration branch: the jobs with an integration fast path skip their heavy steps, and the push of the merge runs them"
