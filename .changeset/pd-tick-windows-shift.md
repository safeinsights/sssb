---
'@sssb/kit': patch
---

### An in-process job that overruns the deliveries' window by up to 4 seconds no longer keeps erasures from starting

**Kind.** operator

**Action.** optional

**What changed.** When the scheduled tick's earlier work runs past the deliveries' window, its personal-data windows
now move later by as much, up to 4 seconds. That work includes a job that the in-process jobs runner runs inline for a
schedule or a retry. Erasures may then start until 22 seconds and the erasure log's replay until 24.
A due erasure now starts on a tick whose earlier work ended by 22 seconds. A copy of a person's data starts only when the
tick reaches it by 21 seconds on the wall clock, as before, and the erasures, the replay and the exports' listing run
ahead of it, so on a small deployment that is after a job that ended by about 19 seconds. A copy reached later waits for
the next tick. The copy's own deadline, 27 seconds, does not move: in a tick whose windows moved, an export the tick
reaches with under 6 seconds left before it makes no copy on that tick and stays due, with no attempt spent, and the
tick's server log says so once (`export.deadline`). The run takes a new `exportMinBudgetMs` (a second unless given, as
before), and its outcome's `reason` union widens with `'export.deadline'`: code that switches on it exhaustively needs a
case for it. The app guide's job rules now say that under the in-process runner a job a schedule or a retry starts runs
inside the tick and starves the tick's later work, for as long as that recurs, and that a long one belongs on the
CodeBuild runner.

**To adopt.** If one of your scheduled or retried job kinds takes more than a few seconds under `ports.jobs`
`'in-process'`, run the app's jobs on the CodeBuild runner (`ports.jobs` `'codebuild'`, cutover row `job-runner`): the
tick's job retries and webhook deliveries still get no time on a tick where such a job runs past their windows, and its
personal-data work gets less. Run `pnpm exec sssb guide` to refresh your copy of the guide.
