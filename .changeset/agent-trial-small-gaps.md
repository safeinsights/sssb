---
'@sssb/kit': patch
'@sssb/tools': patch
'@sssb/create': patch
---

### Small gaps an agent trial found

**Kind.** none

**Action.** none

**What changed.**

- The simulated job runner warns when a handler's notice failed, with the cause. In a unit test that replaces none of the
  kit's modules every notice fails, and nothing said so: `ctx.notify` answered `false`, or `0`, and the job completed. The
  warning names `runFanOut`.
- The Simulator's language switch has a test id for each language, `simulator-locale-<locale>`, beside the whole control's.
- `registerWebhookEndpoint` (`@sssb/kit/testing/e2e`) presses the event picker again while its list stays closed. A press
  before React had hydrated the page was lost, and the spec waited until it timed out.
- `sssb remove-items` ends by saying that the browser test of tenant isolation went with the slice, and what to write in its
  place.
- The generated seed's comments say what a world needs, and no longer describe the people and teams it came with.
- The guide and the plugin's commands print the rule for a team's admins alone, say that one record's page answers a person
  it refuses with `notFound()`, give the time to stamp a static demo's row with, and say what "last changed by" is after a
  schedule's change.
