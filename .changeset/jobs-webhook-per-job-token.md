---
'@sssb/kit': minor
---

### A CodeBuild build reports its job's end with a token for that job alone

**Kind.** operator

**Action.** required

**What changed.** The CodeBuild runner no longer relies on the build holding `WEBHOOK_SECRET`. It hands each build a
`JOB_COMPLETION_TOKEN` environment override, a token good for that build's own job alone (each retry attempt is a job
of its own, with a token of its own), and the job-completion webhook now accepts only such a token, for a body naming
that job: `withWebhookSecret(handler, { jobCompletion: true })` from `@sssb/kit/service-auth/webhook` checks both, and
answers anything else with the opaque 401 before the handler runs. Before, any holder of the shared secret could complete or fail any job in any tenant,
and the same secret fired the cron route. `WEBHOOK_SECRET` stays a required server variable (the cron route takes it,
and the tokens are derived from it), and the webhook refuses it. In simulated mode, `listPendingBuilds`
(`@sssb/kit/adapters/fake/jobs`) gives each pending build a `completionToken`, and `jobCompletionToken` mints one.

**To adopt.** Only an app whose `params.ports.jobs` is `codebuild`. In the build project's final step, send
`x-sssb-webhook-secret: $JOB_COMPLETION_TOKEN` instead of `$WEBHOOK_SECRET`, then remove `WEBHOOK_SECRET` from the
project's environment. Guard the app's job-completion route (`POST /api/webhooks/jobs`) with
`export const POST = withWebhookSecret(handler, { jobCompletion: true })` in place of its shared-secret guard (an app
that mapped port errors in a guard of its own maps them inside `handler`); SSSB's showcase route
`apps/showcase/src/app/api/webhooks/jobs/route.ts` is the reference. Deploy both together: a build started by the
previous release has no token, so its completion is refused and the runner's sweep fails its job as lost. A Simulator
builder of your own that posted the shared secret sends each pending build's `completionToken` instead.

**Now deletable.** A build project environment variable or Secrets Manager reference that hands the build the
deployment's `WEBHOOK_SECRET`.
