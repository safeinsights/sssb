---
'@sssb/kit': patch
---

### A Clerk test instance under a live instance's domain no longer answers 500

**Kind.** none

**Action.** none

**What changed.** A live Clerk instance sets its handshake cookies (`__clerk_handshake`, `__clerk_handshake_nonce`) on
its parent domain, so a browser also sends them to an app on a subdomain that runs a test instance (`pk_test_`). Clerk's
middleware there threw for the first, a 500 on every page, and redirected to the same address without end for the
second. `withAuthProxy` now leaves both cookies out of the request it shows Clerk when the publishable key is a test
one. Your proxy still gets the request as it was sent, and your routes no longer get the two cookies unless your proxy
lists its own request headers. A live instance is unchanged. A test instance still fails on a handshake in the query
string that it cannot verify, which usually means its keys do not match.

**Now deletable.** Code in your own proxy, or at your edge, that strips Clerk's handshake cookies for a test instance.
