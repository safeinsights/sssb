---
'@sssb/kit': minor
---

### `authorize(...)` counts only with the caller the handler resolved

**Kind.** seam

**Action.** required

**What changed.** The conformance suite's `authz-mutations` check now looks at the actor an `authorize(...)` call is
handed, its first argument, and counts the call only when the handler, page or Server Action resolved that caller for
its own request. Three shapes used to pass and now fail: an inline `'use server'` function that authorizes the `user`
its page resolved while rendering (Next replays that value on every call, so a person removed or demoted since keeps
the action), a `'use server'` export that authorizes a `user` parameter (the client sends it), and a route that
authorizes a user read from the request's body. A failure names the call and why its actor did not count.

**To adopt.** Run the conformance suite. Where it names an `authorize(...)` call, resolve the caller inside the
handler or the action and authorize that:

```ts
export async function removeItem(id: string) {
    'use server'
    const user = await auth.requireUser()
    authorize(user, user.orgSlug, 'delete', { type: 'Item', orgId: user.orgSlug })
    // …
}
```

`auth.getCurrentUser()`, `abilityActorFromUser` over that user, a service route's `withServiceCaller` `actor`, a
helper imported from another module that is handed nothing of the request (`await currentUser()`) and a module-level
value count too. Shapes that now fail besides the three above: an actor from another wrapper's parameter
(`withPortErrors(async (request) => …)`), a helper handed the request, its body, `headers()` or `cookies()` (resolve
the caller with the session instead), and a function of your own that takes the user inside an object
(`guard({ user })`; pass it as an argument of its own).

**Now deletable.** A Server Action parameter, or a value closed over from the page, that carries the user only so the
action can authorize it.
