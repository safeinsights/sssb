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

The guide also says that a team's staff, like its admins, may pause the held erasure of a member of their team. They
always could; the held-erasure page said "As a team admin", and now says "You help manage this person's team".
