---
'@sssb/kit': patch
---

### The request-timing line leaves out a freeze, marks RSC requests and places KeyValueStore

**Kind.** none

**Action.** none

**What changed.** The request-timing line now ends a request when its answer is handed over, so a server function
frozen right after answering no longer counts the freeze in `totalMs` and `appMs`. Two new fields, `rsc` and
`prefetch`, tell a click inside the app from a load of a page and from a prefetch (but for the
dynamic data of a `<Link prefetch={true}>`, which reads as a click). CloudFront KeyValueStore's data
calls count as `storage`, not `other`. The line's `v` stays 1 and its filter pattern is the same.

**Now deletable.** A request-timing line of your own that was kept for any of these: one written on the response's
`prefinish`, a flag for RSC requests, or a KeyValueStore bucket.
