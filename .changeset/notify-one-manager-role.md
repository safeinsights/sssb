---
'@sssb/kit': minor
'@sssb/create': minor
---

### A notice can go to a team's admins alone

**Kind.** seam

**Action.** optional

**What changed.** `notifyAdmins`, a job's `ctx.notify.admins` and the static demo's `world.notifyAdminsOf` tell a team's
admins and its staff. Each now takes a `role`, `'admin'` or `'staff'`, to tell only those. In the demo it took a
call for each admin, found by hand: a job's callback is handed no list of people.

**To adopt.**

```ts
await ctx.notify?.admins({ members, tenantId, orgId, kind, payload, role: 'admin' })
// The static demo:
world.notifyAdminsOf(orgSlug, kind, payload, undefined, { role: 'admin' })
```

A `codebuild` harness that builds `ctx.notify` over `notifyAdmins` passes the input on as it is, and needs no change.

**Now deletable.** `members: members.filter((m) => m.role === 'admin')`, and a loop over `world.notifyMemberOf` for a team's
admins.
