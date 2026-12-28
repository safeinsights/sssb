---
'@sssb/kit': patch
---

### Fewer RDS Data API calls for the agreements gate, the bell and other single reads

**Kind.** none

**Action.** none

**What changed.** On the RDS Data API, SSSB's agreements reads, notification preferences, a team's time zone
(`orgTimeZone`) and the people directory's names each take one call where they took four. The bell's feed reads its list
and its unread count in one statement, one call fewer a poll. A session's first request in a team makes two calls fewer
on a server that has just started, and under a fixed org source four fewer there and two fewer on one already
running. What each returns is unchanged. A test of yours that holds an exact number of calls over these reads needs a
lower one. On the `pg` transport the bell, and a first request under a fixed org source, send fewer queries.
