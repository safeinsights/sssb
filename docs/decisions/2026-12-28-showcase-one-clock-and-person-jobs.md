# The showcase's ticket times follow the world clock, and its job list is what a person started

2026-12-28, `fix/showcase-sweep-and-exports`, safeinsights/sssb#1327 and safeinsights/sssb#1328.

**`updated_at`.** The nightly sweep takes "today" from the world clock, so every write of the column it judges
(`createTicket`, `updateTicket`, the sweep itself) takes its time from the same clock, `db.now?.() ?? new Date()`, in
place of SQL's `now()` or the column's default. `created_at` stays the database's: the queue pages by it, and nothing
compares it with the world clock. Seeded rows need no change, since a fresh or reset world is seeded with its clock at
zero. The escalations' `updated_at` stays on `now()`: nothing judges it. In a deployment the value is the server's clock
rather than the database's, which against a 30 day limit makes no difference.

Rejected: saying beside the guide's handler that the two clocks mix, which leaves every copy of it wrong in `pnpm dev`.

**The job list.** `GET /api/jobs` lists the jobs a person asked for (`listJobs`'s new `requestedOnly`: a row with a
`requested_by`, retries included), filtered before the limit of ten, and the static demo's card filters the same way.

Rejected: filtering by kind (`startableJobKinds`, or exports alone), the two ways the issue suggests. The simulated
world schedules the frontline desk a nightly `export-tickets` of its own, so ten days on the Simulator's clock would
still push a person's export off. The card therefore no longer shows that scheduled export; the Simulator's Jobs tab
does. Bundle analyses stay, the card being the only place on the dashboard that shows one's progress and result. Ten
jobs a person asks for still push an older export off, which is what "recent" means.
