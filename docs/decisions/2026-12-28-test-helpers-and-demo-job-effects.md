# An app's test runs the real fan-out and a real erasure, and the static demo tells the app when a job ends

2026-12-28 · `feat/test-helpers-and-demo-job-effects` · safeinsights/sssb#1271, safeinsights/sssb#1270

Three things an app author had to read the kit's source for: how to test a notice, how to test an erasure, and how to show
a job's effect in the static demo.

**`runFanOut` (`@sssb/kit/testing`)**

- **It runs `server-lib/notify.ts` itself, not a twin.** `NotifyDeps`, which was always injected, takes one more optional
  field, `harness`, that only the helper sets: a translator over the composed catalogs, since next-intl's needs a Next
  request, and an ear for the failures the fan-out isolates. Without it the fan-out behaves as before.
- **`notify.ts` loads the defer seam with the first notice**, no longer with itself. The seam imports the
  adapter registry, and so `server-only`, which refuses to load under Vitest; an app's test had to know to replace it. It is
  loaded once: two recipients told side by side under a test's `vi.mock` of the seam otherwise raced its factory, and one
  was lost. And it is loaded before any channel is tried, so a server that cannot load it delivers none of the notice, as
  when the import was static, never the bell's row alone.
- **A failure is thrown after the code under test has finished**, with a line for each channel, and comes before what that
  code threw, which it often explains. Three things a server gets past are failures here too: a message the catalog
  lacks, for which it sends the message's key; a `notificationEmailHtml` that throws, for which it sends SSSB's template;
  and a link that is not an absolute URL, which it leaves out.
- **A notice due to nobody is not a failure.** Excluding the actor is a thing to test, so it answers empty lists.
- **The mail and the SMS are handed back, not written to `.data`**, and the bell's rows are read from the database, where
  the bell reads them, in the order they were written: two rows can share a millisecond. The mail is in the default locale unless the test names one, since that is what a deployment sends.

**`erasePerson` (`@sssb/kit/testing`)**

- **It is the conformance check's own loop, moved** (`runErasure`, `packages/kit/src/testing/erase-person.ts`), and the
  `personal-data` check now calls it. The check keeps what is its own: a fresh copy of the seeded world for each person,
  and the comparison of every row before and after.
- **`expectPersonErased` takes the database port as well as the owner's handle**, so the pair takes the same three
  arguments. The port's `getDb()` is the owner's handle.
- **An erasure that does not finish says why**: the last thing a hook threw, else the last thing the database refused. The
  request keeps only the failing step's code, which does not name a missing grant.
- **It does not complain when nothing named the person.** Rows of SSSB's may name them (the people directory), so finding
  some would prove nothing about the table under test. The docs say to insert the row first.

**`useDemoWorld({ onJobCompleted })`**

- **Once for each job, not for each slot.** The world's clock coalesces the slots an advance passes, as the server's tick
  does, so there is one job for each schedule that was due. `at` is the world's time as the call is made, what the server's
  handler reads from `db.now()`.
- **One call a commit, in the order the jobs ended**, after the world shows the job completed, so that a callback reading
  this render's rows sees what the call before it changed. Called from inside the advance, two jobs over one team's records
  would each have found the same rows, and told the team twice.
- **A reset or a preset's load drops the calls still to come.** Their jobs are gone, and the queue is emptied in the same
  turn, so nothing of the old world lands in the new one.
- **A callback that throws is the page's uncaught error**, which a smoke test on `pageerror` sees. The job stays completed
  and the next calls come. Failing the job instead would make this world decide what a handler's failure is, which
  `jobOutcome` already says.
- **The callback is handed `logAudit`, `notifyAdminsOf` and `notifyMemberOf`.** Written as `world.logAudit(…)`, inside the
  very call that makes `world`, it passes the compiler and fails React's lint rules. Its `notifyAdminsOf` keeps to the
  job's tenant, since two tenants may each have a team of one slug.
- **`logAudit`'s fourth argument names the actor and the team together.** A scheduled job's team is seldom the one on
  screen, so an actor alone would have filed the change in the wrong team's trail. The callback's own `logAudit` requires it.

Demo bundles, before and after: the starter 1,042,829 to 1,043,662 bytes (budget 1,070,000), the showcase, which gained the
sweep's effect too, 1,238,406 to 1,239,925 (budget 1,260,000). Neither budget moved.
