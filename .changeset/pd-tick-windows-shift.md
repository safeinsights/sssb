---
'@sssb/kit': patch
---

### A long in-process job no longer keeps erasures and copies from starting

**Kind.** none

**Action.** none

**What changed.** When the scheduled tick's earlier work runs past the deliveries' window, its personal-data windows
now move later by as much, up to 4 seconds. That work includes a job that the in-process jobs runner runs inline for a
schedule or a retry. Erasures may then start until 22 seconds and the erasure log's replay until 24; a copy is started
until 21 at most, as before.
A due erasure or copy now starts on a tick whose daily job ran to about 20 seconds. Before, it waited for a tick with
nothing long due. The copy's own deadline, 27 seconds, does not move, and in a tick whose windows moved,
an export the tick reaches with under 6 seconds left before it makes no copy on that tick: it stays due, with no attempt spent (the run's
new `exportMinBudgetMs`, a second unless given, as before; its outcome's new reason `export.deadline`). The app guide's job rules now say that under the
in-process runner a job a schedule or a retry starts runs inside the tick and starves the tick's later work, and that a
long one belongs on the CodeBuild runner.

**To adopt.** Nothing to change. Run `pnpm exec sssb guide` to refresh your copy of the guide. If one of your scheduled
or retried job kinds takes more than a few seconds under `ports.jobs` `'in-process'`, move it to `'codebuild'`: the
tick's job retries and webhook deliveries still get no time on a tick where such a job runs past their windows.

**Now deletable.** A schedule of your own moved to a quiet hour so that its job would not hold up erasures and copies.
