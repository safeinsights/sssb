---
'@sssb/tools': minor
---

### The deployment check accepts the erasure log's key only on the server's own role

**Kind.** seam

**Action.** required

**What changed.** `@sssb/tools`' deployment check (`secretGrantProblems`, run by `sssb ci synth`) accepts a read of the
erasure log's key only for the secret the server function's `ERASURE_LOG_KEY_SECRET_ARN` names, only in a policy attached
to the server's own role alone (or that role's inline policy), and only when that secret is created in the stack with a
generated value. The server is the one Lambda function whose environment names `ERASURE_LOG_KEY_SECRET_ARN` and sets
`SSSB_EDGE`, as `SssbApp` builds it under any construct id; a function that names the variable without `SSSB_EDGE` is
never taken for it. Its role must be one no other function runs as, and that no resource of a type that may run code
names anywhere in its properties: every type is read but a few known to run none (bucket, topic, queue and secret
policies, a KMS key, an alarm, a dashboard, a log group, the IAM policies). A grant to the Migrator or another function,
a secret named by another function's variable, an imported secret, or any Secrets Manager resource policy on the key
now fails it, and when no single server can be told apart a second problem says why. Some shapes still pass it (a
trust policy letting another role assume the server's, a rotation of the key, a dynamic reference to it, `Fn::If` or a
nested stack carrying its ARN): safeinsights/sssb#406.

**To adopt.** Nothing on `SssbApp`. A stack of your own that keeps the key fails the check if it grants it elsewhere, if its server
function does not set `SSSB_EDGE` beside `ERASURE_LOG_KEY_SECRET_ARN`, or if any resource of a type that may run code
(a CodeBuild project, a state machine, a schedule's target, a type the check does not know) names the server's role:
grant the read on the server's role alone, and give anything else a role of its own.
