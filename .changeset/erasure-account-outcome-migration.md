---
'@sssb/kit': patch
---

### An erasure keeps what became of the account, and step 3's progress (migration 0025)

**Kind.** migration

**Action.** none

**What changed.** Framework migration 0025 adds two nullable columns to `personal_data_requests`. `account_outcome`
holds what an erasure's first pass did to the person's identity-provider account: `deleted`, `kept` or `absent`, as the
auth port's `deleteAccount` answered, or `unknown` from just before a call that may delete the account until an answer
that says more (a call that failed or was cut off may have deleted it); a CHECK admits those four and NULL. The settle
pass records it in the `personal-data.erased` audit event's detail as `account` (`{ "account": "deleted" }`); an
erasure replayed after a backup restore from before its first pass reached that step records no `account`.
`step3_done` (`text[]`) holds the invitation revocations the current pass's step 3 has finished, one
`<team slug> <address>` each, so a run released at its deadline, or failing, goes on where it stopped; it is cleared
when the request moves to `settling` and to `done`. The table's existing grants cover both columns. The migration names
only the table it alters, so it runs the same before or after your own migrations.
