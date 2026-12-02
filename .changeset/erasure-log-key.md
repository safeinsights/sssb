---
'@sssb/kit': minor
'@sssb/cdk': minor
'@sssb/tools': minor
---

### An erasure log in storage, its key, and the replay after a backup restore

**Kind.** operator

**Action.** required

**What changed.** Every finished erasure now writes an entry to storage at
`personal-data-log/<tenant id>/<request id>.json`, holding keyed hashes of the person's id and addresses (under the new
secret `ERASURE_LOG_KEY`), the evidence pseudonym and the day, and nothing in the clear. The scheduled tick reads the log
and erases again anyone a database restore brought back, under the same pseudonym (its answer gains `erasureReplay`).
`findErasedPseudonyms` (`@sssb/kit/server-lib/personal-data`) finds the pseudonym of a disputed agreement acceptance
from the address a person gives. A real deployment that uses storage now requires the key; `SssbApp` creates it in
Secrets Manager and gives the server its ARN, `ERASURE_LOG_KEY_SECRET_ARN`, and `@sssb/tools`' deployment check
(`secretGrantProblems`) now allows the server's read on that one secret beside the cluster's own, and nothing more.

**To adopt.** On `SssbApp`, deploy the stack (`cdk deploy`) before the new server code: it creates the secret and sets
the variable. Elsewhere, set `ERASURE_LOG_KEY` on the server to a random string of at least 32 characters, from a
secret store, and keep it: an erasure logged under a lost or rotated key is never replayed after a restore. Every process that boots the real
registry with storage needs the key, or the ARN and the right to read it: the server, and a CodeBuild job runner too;
`@sssb/tools`' deployment check accepts the read on the server's role alone, so a stack whose runner is given the key
fails it until safeinsights/sssb#405 is settled.
With `params.ports.storage` `none`, nothing is required and no log is kept. Then work through the cutover rows
`erasure-log-key` and `erasure-restore-drill`, and say in your privacy notice how long database backups are kept.
