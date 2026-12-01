---
'@sssb/kit': minor
---

### A production server requires `CLERK_AUTHORIZED_PARTIES`

**Kind.** operator

**Action.** required

**What changed.** A real-mode server built for production (`NODE_ENV=production`, every server `next build` makes, the
deployed one and a local `next start`) now refuses to start when `CLERK_AUTHORIZED_PARTIES` is unset: `assertRealEnv`
lists it as a missing variable of cutover row `auth-dev`, and `withClerk` refuses to load. Unset, Clerk would accept a
session token minted for any origin its instance serves, and the new cross-site guard passes a request that carries no
`Sec-Fetch-Site`, as a machine replaying such a token would. `next dev` still runs without it, and `sssb check-real-env`
notes that a production build would refuse. `packages/kit/release-snapshots/required-env.json` lists it for both
database transports.

**To adopt.** Before you upgrade, set `CLERK_AUTHORIZED_PARTIES` on every deployment's server to every origin the app is
served from, comma-separated, each as the browser's `Origin` names it (`https://app.example.org,https://<id>.cloudfront.net`
while people use that host, and each preview host), or the server will not start. A wrong list signs everyone out, so
check a signed-in page after the deploy. `NODE_ENV=production pnpm exec sssb check-real-env`, with the server's
environment, reports it as missing; without `NODE_ENV` it is a notice. Set it for a local `next start` of a real build
too.

**Now deletable.** Nothing.
