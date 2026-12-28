---
'@sssb/kit': patch
'@sssb/create': patch
---

### The docs say that `notifyAdmins` tells staff too

**Kind.** none

**Action.** none

**What changed.** `notifyAdmins`, `ctx.notify.admins` in a job, `world.notifyAdminsOf` in the static demo and a job's
end have always told a team's staff as well as its admins; the guide, the plugin's commands and the API index now say so.
Behaviour is unchanged. If a notice of yours is for the admins alone, filter the list you pass:
`members: members.filter((m) => m.role === 'admin')`.

The guide also says, and the held-erasure page now tells its reader, that a team's staff may pause the held erasure of a
member of their team, as its admins may. They always could; the page said "As a team admin".
