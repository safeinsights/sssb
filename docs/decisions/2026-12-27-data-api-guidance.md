# Data API guidance: two rules in the guide, the rest in a recipe

2026-12-27 · `docs/data-api-guidance` · safeinsights/sssb#1235

An adopter on the RDS Data API pays in latency for every call, and nothing said which of their own choices add one.
This answers the issue's three open questions.

## Where it goes

- **The guide (`data` topic) holds what binds every app**, two rules: no `withTenant` after another for work one would
  hold, and an audited read commits its audit row before it answers. Both hold on every transport. One line
  there names the recipe.
- **`docs/recipes/data-api-calls.md` holds the transport advice and its counts.** Not the Data API runbook, which is the
  procedure an operator runs once to prove the transport live, and not the guide, which every agent reads before a query
  and which would then carry numbers that go stale with each change to the driver.

The issue's rule was "one `withTenant` per route". It is narrower here, because other shapes are right. Two blocks
that run side by side make the request wait for fewer calls than one holding both (4 against 5, warm). `keysetPage`
opens its own. And work outside the database, a commit that must stand alone, a retry and a job's batches each need a
block apart; an independent review of the first wording found that a rule reading "never" forbade them.

## The bell feed

Yes, one statement is worth a call: the feed makes 6 calls warm (9 on a new server) and would make 5 (7), and the bell
polls every 30 seconds in each open tab. Nothing is built here. It is safeinsights/sssb#1258. (With the one-call read of
the same day, `2026-12-27-one-call-tenant-read.md`, the feed makes 3, or 4 on a new server.)

## The audited-read rule

In the `data` topic, after the rule that a change writes its audit row in its own transaction, which it extends. A route
that reveals something is written from that topic. The `teams-and-audit` topic's audit rules are about showing the
trail, what SSSB records itself and how long it is kept.

The same review added three things to the rule. A refusal that is counted or recorded has to commit, since a throw
inside the block erases it. A limit needs a lock. And a paged read's audit row cannot share `keysetPage`'s transaction.

## What was measured, and what was left out

Counted on the contract suite's Data API emulator, on this branch's base, with a throwaway contract test over SSSB's
fixture, beside the budget test. Nothing was timed on AWS. Two things the issue did not say, seen on the emulator (the
first on `pg` too):

- A `numeric` or a `bigint` nested by `jsonArrayFrom` arrives as a JSON number, not the string it is in a column.
- A window `count(*) over ()` inside `keysetPage` counts from the cursor on, so the recipe gives the total as a scalar
  sub-select.

The speculative first read beside the role read is left out: a safe form has to settle the abandoned read without
letting the refusal depend on it, and no route has been shown to need it.

## Addendum, 2026-12-28

The bell's feed is now one statement (safeinsights/sssb#1258,
`docs/decisions/2026-12-27-single-reads-in-one-call.md`).
