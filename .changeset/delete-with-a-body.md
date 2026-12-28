---
'@sssb/kit': minor
---

### `pnpm dev` and an e2e build refuse a DELETE with a body

**Kind.** seam

**Action.** required

**What changed.** Behind `SssbApp`'s distribution, a `DELETE` that carries a body has been seen to answer 403 before
the app was reached, while `pnpm dev` and the e2e runs accepted it. Why is not established. So `withAuthProxy`
(`@sssb/kit/adapters/proxy`) now refuses one on a simulated server that is not a hosted demo (`pnpm dev`, an e2e
build), on every route the proxy sees, those under `webhooks/` and `service/` included: 400
`{ error: 'delete-with-body' }`, with the fix in its `message` and in the server's log. A `DELETE` without a body passes
as before, whatever its content type. A real-mode server and a hosted demo (`DEMO_MODE=1`) refuse nothing new.

**To adopt.** Nothing, unless your app or a client of it sends a `DELETE` with a body. Look for
`method: 'DELETE'` beside a `body`, and for a `DELETE` handler that reads one (`request.json()`). Name what is deleted in
the path or the query string instead, or make the route a `POST` or a `PATCH`:

```ts
await fetch(`/api/items/${encodeURIComponent(id)}?reason=duplicate`, { method: 'DELETE' })
```

An app that is not served through `SssbApp` keeps working where it is deployed, but its `pnpm dev` and e2e runs refuse
the request too, so make the same change there.
