#!/usr/bin/env bash
# Do the required passes on a pull request's head commit still stand for the base it has NOW? retarget.yml runs this on
# every `edited` event (a title, a body or a base change), in two jobs named `adoption-probe` and `pack-and-consume`
# (docs/decisions/2026-12-21-int-pr-retarget.md; docs/decisions/2026-12-28-retarget-live-proof.md).
#
# checks.yml skips those two on a pull request into an integration branch, where their checks pass unrun, and GitHub runs
# no `pull_request` workflow when a base changes. So a pull request retargeted at `main` keeps those passes until
# something fails them. And EVERY EDIT HAS TO JUDGE THAT AFRESH: of a workflow's runs on one commit, GitHub counts only
# the latest one's checks towards the required ones, so a title edit after a retarget drops whatever the retarget's run
# reported (seen live, safeinsights/sssb#1189). A pass here overrides no failure of checks.yml: every workflow's latest run
# must pass.
#
# The verdict is exit 0 when
#   - the pull request is into an integration branch, by the run's base AND its base now (int-pr.sh says so), where the
#     fast path applies; or, for an edit that did not itself change the base,
#   - its base has never changed, so this pull request's own runs checked this commit against this base; or
#   - this commit was pushed after the last base change, so checks.yml ran on it against the new base.
# Anything else is exit 1, asking for a push, an API that cannot be read included. A push makes checks.yml run both jobs
# against the base; a re-run of this job reads the same facts again, so it cures only a read that failed.
#
# A RUN FOR A BASE CHANGE FAILS on the event's own word, without asking the history, which may not show the change yet.
#
# Inputs, all environment, never interpolated into the script: EVENT_NAME (github.event_name), BASE_REF (github.base_ref),
# BASE_CHANGED (`true` when the event carries `changes.base`),
# PR_NUMBER (github.event.pull_request.number), REPO (github.repository), HEAD_SHA, HEAD_REF and HEAD_REPO (the head
# commit, its branch and that branch's repository, from github.event.pull_request.head) and GH_TOKEN (github.token, with
# `pull-requests: read` for the timeline and the pull request, and `contents: read` for the branch's activity). Prints what
# it decided and why; the exit status is the verdict.
set -euo pipefail

fail() {
    echo "::error::$1 The passes this commit holds may have been judged on another base (the integration fast path skips adoption-probe and pack-and-consume, and the docs-only and changeset checks read the base too). Push a commit to the pull request: GitHub runs the checks on a push, against its base then."
    exit 1
}

[ "${EVENT_NAME:-}" = pull_request ] || {
    echo "::error::not a pull request (${EVENT_NAME:-unset}): this check judges one's base"
    exit 1
}

here=$(dirname "${BASH_SOURCE[0]}")
# int-pr.sh's own answer, read from its first line, and why, from its second: it writes to $GITHUB_OUTPUT too, which this
# run has no use for. The whole output is read before a line is cut, never `| head -n 1`: a reader that quits after the
# first can hand int-pr.sh a SIGPIPE, which `pipefail` turns into exit 141 for a base that should pass.
output=$(GITHUB_OUTPUT='' bash "$here/int-pr.sh")
case "${output%%$'\n'*}" in
int-pr=true)
    echo "${output#*$'\n'}"
    exit 0
    ;;
int-pr=false) why=${output#*$'\n'} ;;
*) fail "int-pr.sh gave no answer ('${output%%$'\n'*}')." ;;
esac

[ "${BASE_CHANGED:-}" != true ] || fail "This edit changed the base ($why)."

number=${PR_NUMBER:-}
[[ $number =~ ^[0-9]+$ ]] || fail "There is no pull request number to read the history of."
sha=${HEAD_SHA:-}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || fail "There is no head commit to judge."
time_format='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'

# Every base change, automatic ones included (GitHub moves a pull request when its base branch is deleted).
changes=$(gh api --paginate "repos/${REPO:-}/issues/$number/timeline?per_page=100" \
    --jq '.[] | select(.event == "base_ref_changed" or .event == "automatic_base_change_succeeded") | .created_at // "unknown"') ||
    fail "The pull request's history could not be read from the API."
if [ -z "$changes" ]; then
    echo "The pull request's base has never changed, so this commit was checked against it. ($why)"
    exit 0
fi
changed=$(sort <<<"$changes" | tail -n 1)
[[ $changed =~ $time_format ]] || fail "The time of the last base change could not be read ('$changed')."

# When the head branch was moved to this commit, the last time it was: GitHub's own record of pushes, not the commit's
# date, which whoever made it chose.
pushes=$(gh api -X GET "repos/${HEAD_REPO:-}/activity" -f "ref=refs/heads/${HEAD_REF:-}" -f per_page=100 \
    --jq ".[] | select(.after == \"$sha\") | .timestamp // \"unknown\"") ||
    fail "The head branch's pushes could not be read from the API."
pushed=$(sort <<<"$pushes" | tail -n 1)
[[ $pushed =~ $time_format ]] || fail "No push of this commit is on record for the head branch."

# Strictly after: in the same second, which came first is not known.
[[ $pushed > $changed ]] ||
    fail "The base changed at $changed, and this commit was pushed before that, at $pushed."
echo "This commit was pushed at $pushed, after the last base change at $changed, so it was checked against the base it has. ($why)"
