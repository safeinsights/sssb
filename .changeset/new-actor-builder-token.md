---
'@sssb/create': patch
---

### `/sssb:new-actor` no longer lists the webhook-secret route among a builder actor's calls

**Kind.** none

**Action.** none

**What changed.** The plugin's `/sssb:new-actor` command says a completion-webhook actor posts each pending build's own
completion token, from `/api/simulator/actors/builds`, rather than the shared secret from
`/api/simulator/webhook-secret`, which the job-completion webhook now refuses.
