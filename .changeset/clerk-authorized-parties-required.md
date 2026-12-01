---
'@sssb/kit': minor
---

### A production server requires `CLERK_AUTHORIZED_PARTIES`

**Kind.** operator

**Action.** required

**What changed.** Under `NODE_ENV=production`, which `next build` inlines into what it builds, `CLERK_AUTHORIZED_PARTIES`
is now required: `assertRealEnv` lists it as a missing variable of cutover row `auth-dev`, and `withClerk` refuses to
load. So a real-mode `next build` fails while it collects page data (the layouts load the adapter registry, which runs `assertRealEnv`), and a server built without it starts but answers every page and `/api` request with a 500 that names it in its log. Unset, Clerk would accept a
session token minted for any origin its instance serves, and the new cross-site guard passes a request that carries no
`Sec-Fetch-Site`, as a machine replaying such a token would. `next dev` still runs without it, and `sssb check-real-env`
notes that a production build would refuse. `packages/kit/release-snapshots/required-env.json` lists it for both
database transports.

**To adopt.** Before you upgrade, set `CLERK_AUTHORIZED_PARTIES` wherever your pipeline runs the real-mode `next build`
and on every deployment's server, to every origin the app is served from, comma-separated, each as the browser's `Origin` names it (`https://app.example.org,https://<id>.cloudfront.net`
while people use that host, and each preview host), or the build fails and the server answers every request with a 500. A job program or an operations script that builds
the real ports under `NODE_ENV=production` needs it too. A wrong list signs everyone out, so
check a signed-in page after the deploy. `NODE_ENV=production pnpm exec sssb check-real-env`, with the server's
environment, reports it as missing; without `NODE_ENV` it is a notice. Set it for a local `next start` of a real build
too.

**Now deletable.** Nothing.
