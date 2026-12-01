---
'@sssb/kit': minor
---

### An `api/assistant/route.ts` is no longer exempt from `authorize(...)`

**Kind.** seam

**Action.** required

**What changed.** The conformance suite's `authz-mutations` check exempted any `src/app/api/assistant/route.ts` whose
handler called `llm.complete`, `llm.stream` or `llm.runToolLoop`, so an assistant route that read the team's rows (as
tools, or in its prompt) passed with no `authorize(...)`, and a signed-in person with no standing in the team (the
role `none`) could read them through it. The exemption is gone: such a route is judged as any route is.

**To adopt.** If your app has `src/app/api/assistant/route.ts`, make each handler authorize the read before it reads,
as any org-scoped read does:

```ts
const user = await auth.requireUser()
authorize(user, orgId, 'read', { type: 'Item', orgId })
```

with the subject its tools or prompt read. Run the conformance suite to see whether a handler there still fails.
