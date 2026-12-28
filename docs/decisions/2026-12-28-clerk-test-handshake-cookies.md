# A Clerk test instance is not shown a live instance's handshake cookies

2026-12-28 · `fix/clerk-test-handshake-cookie` · safeinsights/sssb#1275

A live instance hands its handshake back in the cookies `__clerk_handshake` and `__clerk_handshake_nonce`, set on its
parent domain. A browser sends them to an app on a subdomain too, and where that app runs a test instance (`pk_test_`)
Clerk's middleware failed every request. `withClerk` now leaves the two out of the request it shows Clerk, for a test
key only.

**What was checked.** `@clerk/backend` 3.41.0 with `@clerk/nextjs` 7.15.3, by reading the source and by running the real
middleware offline. That is what the lockfile resolves, the floor of the kit's range (`^7.15.3`), and the newest release
on this date, so the range holds no other version yet.

- **A development instance's handshake comes back in the query string.** The code that reads it does not say so:
  `initHandshakeValues` takes the query parameter, else the cookie, for either kind of instance. What says so is a comment
  in `handshake.ts` at the release's tag ("In development, the handshake token is being transferred in the URL as a query
  parameter"), `resolveHandshake`, which for a development instance redirects to the address without the parameters, and
  Clerk's own integration tests, which send every development result in the query and every production one in the cookie.
  A development instance's Frontend API is on one of Clerk's own domains, so it could not set a cookie for the app's.
- **No other path uses the cookies.** Satellite domains, a proxy URL and the nonce exchange all read through the same two
  fields. A satellite of a development instance is synced by a redirect through the primary's sign-in address. Whether
  Clerk's API would ever set the cookie for a development instance behind a proxy URL on the app's own domain cannot be
  read from the client's source; Clerk's comment admits no exception, and SSSB configures no proxy URL.
- **The nonce fails differently.** Clerk asks its API for the nonce's payload, logs the refusal, and redirects to the
  same address, which carries the cookie again: an endless redirect with an API call each time. Clerk also prefers a nonce
  to a token, so a stray one broke the test instance's own handshake where that came back as a token.
- **Clerk's other cookies do no such harm.** A live `__session` is recognised as another instance's by its issuer, and a
  person signed in to the test instance stays so beside a live `__client_uat`. A signed-out person with a live
  `__client_uat` is sent through the test instance's handshake first, until Clerk's count of redirects reaches three (a
  cookie that lives two seconds); then the page is served. That is Clerk's own behaviour, left alone here because the
  cookie carries a test instance's own state too (safeinsights/sssb#1279).

**Decisions.**

- **The cookies are removed, not judged.** Telling a foreign token from one's own means verifying it, and a development
  instance's own never arrives in a cookie. Removing one can sign nobody in: what is left is the session cookie, which
  Clerk verifies as before.
- **The app's proxy gets the request as it was sent; the route does not get the two cookies**, unless the proxy lists its
  own request headers. Clerk forwards the request it was shown, and putting back another instance's credential for a route
  that has no use for it would be more code for less. Clerk's `auth()` and `currentUser()` read the headers its middleware
  wrote, never these cookies, so a route that does get them is unharmed.
- **A throw out of `clerkMiddleware` is not caught.** With the cookies gone, the handshake it still throws for is in
  the query string: the instance's own, and so a wrong pair of keys, or one somebody made up, which fails that one request.
  Answering as if signed out would hide the first, and Clerk throws there on purpose, to stop a redirect loop.
- **The key is read as Clerk reads it**, from `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, which Next inlines into the proxy in
  this form (`process.env['...']`) under Turbopack and webpack alike, checked by building a small app with each.
