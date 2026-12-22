#!/usr/bin/env bash
# What a pull request's base change owes the integration fast path (retarget.yml; docs/decisions/2026-12-21-int-pr-retarget.md).
#
# A required check is judged on the head commit, by name, and GitHub runs no `pull_request` workflow when a pull
# request's base changes. So a pull request opened into an integration branch (where checks.yml's `adoption-probe` and
# `pack-and-consume` only say they skipped) and then retargeted at `main`, with no new push, would keep those passes.
# retarget.yml's two jobs run on `edited` and are named `adoption-probe` and `pack-and-consume` ONLY when the base
# changed; this script is what they run. It reports what checks.yml would have reported for the NEW base:
#   - the base did not change (a title or body edit): nothing to do, exit 0 (the job is not under a required name);
#   - the new base is an integration branch (int-pr.sh says so): the fast path applies there, exit 0;
#   - any other new base: exit 1, asking for a push. Only a push makes checks.yml run the two jobs in full against the
#     new base; a re-run of this job, or of an older run, reuses the event it started from and fails or passes the same.
#
# Inputs, all environment: EVENT_NAME (github.event_name), BASE_CHANGED (`true` exactly when the event carries
# `changes.base`, the condition the jobs' names use, so the name and this script read one thing), BASE_REF
# (github.base_ref: the base NOW) and BASE_FROM (github.event.changes.base.ref.from: the base BEFORE the edit, for the
# message only; a base change with none is judged all the same), passed as environment, never interpolated into the
# script. Prints what it decided and why; the exit status is the verdict.
#
# A re-run of an OLDER checks.yml run is not judged here: it reuses the base that run started with, so "Re-run all jobs"
# on a pull request's earlier run can put new fast-path passes on the head commit after this job went red (the decision
# record names it as accepted, and what would close it).
set -euo pipefail

[ "${EVENT_NAME:-}" = pull_request ] || {
    echo "::error::not a pull request (${EVENT_NAME:-unset}): this check judges a base change on one"
    exit 1
}

if [ "${BASE_CHANGED:-}" != true ]; then
    echo "The pull request's base did not change: nothing to do (this job is not reporting under a required check's name)."
    exit 0
fi

from=${BASE_FROM:-an unknown base}
base=${BASE_REF:-}
here=$(dirname "${BASH_SOURCE[0]}")
# int-pr.sh's own answer, read from its first line: it writes to $GITHUB_OUTPUT too, which this run has no use for.
# The whole output is read before the first line is cut, never `| head -n 1`: int-pr.sh writes two lines, and a reader
# that quits after the first can hand it a SIGPIPE, which `pipefail` turns into exit 141 for a base that should pass.
output=$(GITHUB_OUTPUT='' EVENT_NAME=pull_request BASE_REF="$base" bash "$here/int-pr.sh")
answer=${output%%$'\n'*}

case "$answer" in
int-pr=true)
    echo "The base moved from $from to $base, an integration branch: the integration fast path applies to it, as to any pull request into it."
    ;;
int-pr=false)
    echo "::error::The base moved from $from to $base, which is not an integration branch, so the passes this commit holds were judged on the old base (the integration fast path skips adoption-probe and pack-and-consume, and the docs-only and changeset checks read the base too). Push a commit to the pull request: GitHub runs the checks on a push, against the new base, and a re-run of this job or of an older run reuses the old event."
    exit 1
    ;;
*)
    echo "::error::int-pr.sh gave no answer ('$answer'): failing, so nothing passes on a base change it could not judge."
    exit 1
    ;;
esac
