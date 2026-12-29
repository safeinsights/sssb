---
'@sssb/kit': minor
---

### Fewer RDS Data API calls for SSSB's own writes and lists

**Kind.** seam

**Action.** required

**What changed.** On the RDS Data API, a server that had just started asked Postgres for the parameter types of each of
SSSB's own writes the first time it made them, one call each. These no longer ask: an audit row (up to 140 in one list),
submitting a job and moving it on, queueing webhook events (up to 200 deliveries), a notice in the bell, and checking a personal API token. A
change of yours that records an audit row makes one call fewer on a new server.

These reads now take one call for each statement, on every server: the activity list's actors, the webhook endpoints
card, a person's own personal-data requests and the operators' list of them, a person's personal tokens, `listJobs` (two
calls where it made five on a warm server), `listServiceJobs` (one where it made four), and the lookup behind the notice
of a job's end (two where it made five).

What each writes and answers is unchanged. A running deployment needs nothing done: there is no migration and no new
setting, and servers of this release and the last can run side by side. `pg` and `pnpm dev` make the round trips they made, but for
the list of personal tokens, one statement where it was two.

**To adopt.** Only if a test of yours holds a route to an exact number of calls (`emulatedDataApi`): it needs a lower one
where the route does any of these, one fewer for a cold create that records an audit row, say. Nothing else changes.
