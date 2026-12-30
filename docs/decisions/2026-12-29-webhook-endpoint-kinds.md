# A team can change which events a webhook endpoint takes

2026-12-29 · `feat/webhook-endpoint-kinds` · safeinsights/sssb#1370, safeinsights/sssb#1372

An endpoint took the kinds it was registered with, for good, so a kind an app added later reached nobody who had an endpoint
already. `updateWebhookEndpointPATCH` now takes `eventKinds`, and the card has a picker on each endpoint.

- **A second factor is asked for when a kind is added, and only then.** More data then leaves for a URL than was approved,
  which is why registering asks. Taking kinds away sends less, and turning an endpoint back on, which asked for nothing
  before, still does not. A change that adds one kind and takes another away adds one.
- **What was added is read from the locked row, inside the transaction.** Read before it, a list could have lost a kind to
  somebody else in between: the request that puts it back would pass as adding nothing, and its audit row would say so. The
  step-up is therefore thrown from inside the transaction, which undoes the change, the switch beside it included. Whether the
  deployment asks this person at all is settled first, since that may read the database.
- **The last of two changes at once stands.** A version check would refuse the second, for a list a person can read and
  correct in a moment. Each audit row says what it `added` and `removed` against what the other left, so the trail adds up.
- **The card changes the kinds, it does not replace them.** The request carries the whole list, and a page may have read its
  copy hours ago: saving that copy with one kind added would take away a kind somebody else had added since. The picker holds
  what the person added and took away, `useWebhookEndpoints` reads the endpoint's kinds again as they save, and once more after
  a step-up, whose dialog can stand open for as long as they take, and the change is made to those. A request that added and removed kinds by name would close the last moment between the two, at the price of a
  second shape for a route that otherwise takes what registering takes.
- **The kinds an endpoint already takes change nothing**, in another order or named twice, and leave no audit row.
- **One change may write several audit rows.** A detail holds 1,024 bytes, which about 40 kinds fill. The alternative was a
  count, which does not say what the team now hears of.
- **A queued delivery is still sent** after its kind is taken away. It was queued while the endpoint took it, and turning the
  endpoint off is how a team stops what is queued.
- **The card says which kinds an endpoint does not take**, in a line under those it does. Nothing else tells a team that a
  kind was added. The line is there only where the page wires the change, and names only the kinds the page offers.
- **The picker keeps a kind the page does not offer, and drops one the app no longer registers.** An app may offer its teams
  fewer kinds than are registered; a save from the card must not quietly take away one an endpoint has. A retired kind would
  make the server refuse the whole list.

From safeinsights/sssb#1372:

- **The warning about a dropped notice is not in `fakeJobNotifier`'s catch alone**, where the issue put it. The fan-out loads
  the server's registry with the first notice, inside `notifyMember` and `notifyAdmins`, which catch the failure and answer
  `false` or `0`, so that catch never ran. `NotifyDeps` has a `noticeFailed` callback, SSSB's own, that the two call beside the
  test harness's, and only the simulated runner sets it. A job's own end notice stays silent there: a unit test that
  submits a job would otherwise print a line about a notice it did not ask for.
- **`role` narrows the managers, never widens them**: `'admin'` or `'staff'`. The static demo takes it among its options,
  since `notifyAdminsOf`'s arguments are positional.
- **A demo row is stamped with `Date.now() + world.clock.offsetMs`**, not `world.clock.worldNowIso`, which the issue named.
  That one is for showing the clock, and stands still between two advances.
