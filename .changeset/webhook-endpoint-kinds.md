---
'@sssb/kit': minor
'@sssb/create': minor
---

### A team can change which events a webhook endpoint takes

**Kind.** seam

**Action.** optional

**What changed.** An endpoint took the event kinds it was registered with, for good: when an app added a kind, no endpoint its
teams already had heard of it, and registering the URL again made a new signing secret. Each endpoint on
`WebhookEndpointsCard` now says which kinds it does not take, and has a **Change events** button. The URL and the secret stay.

- `updateWebhookEndpointPATCH` takes `eventKinds` beside `enabled`, either or both. The list replaces the old one, and is
  checked as registering checks it: a 400 `invalid-event-kinds` when it is empty or names a kind the app does not register.
- Where the deployment requires a second factor of the person, adding a kind asks for a recent one, as registering does.
  Taking kinds away does not.
- A change writes the audit event `webhook-endpoint.kinds-changed`, whose detail names the kinds `added` and `removed`.
- It reaches events queued from then on. A delivery already queued for a kind you take away is still sent; turning the
  endpoint off stops those.

**To adopt.** If you added an event kind in an earlier release, tell the teams whose endpoints are older than it: those
endpoints still do not take it, until someone who manages the team adds it.

In code, nothing, if your team page spreads `useWebhookEndpoints`'s `endpointsCard` onto the card and mounts SSSB's
handlers, as the generated app does. A glue of your own passes `onChangeEventKinds`, which must reject when the change was
refused; without it the card is as it was. Here `run` is `useSecondFactorStepUp`'s, which asks for the second factor that adding a
kind may need, `kitFetch` is `useKitFetch()`'s, and `rest` is what you pass the card today:

```tsx
<WebhookEndpointsCard
    {...rest}
    onChangeEventKinds={async (id, eventKinds) => {
        const response = await run(() =>
            kitFetch(`/api/webhook-endpoints/${id}`, {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ eventKinds }),
            }),
        )
        if (!response.ok) throw new Error(`answered ${response.status}`)
        await readEndpoints() // your glue's own: it asks your list route again and sets the `endpoints` you pass above
    }}
/>
```

Keep that last line, and let it throw nothing when the list cannot be read, or the card says that a change which was made
failed. The request replaces the whole list, and the card works from the `endpoints` it is given: with an old
list there, the next change takes away what this one added. `useWebhookEndpoints` also reads the list just before it
sends, so that a kind somebody else has added stays.

A static demo that renders the card on a page of its own passes
`onChangeEventKinds={async (id, kinds) => world.changeEndpointKinds(id, kinds)}`. A route of your own calls
`updateEndpoint` (`@sssb/kit/db/webhooks`).
