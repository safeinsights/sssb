---
'@sssb/kit': minor
---

### A `DATABASE_URL` with `query_timeout` is refused, and a deployment with one stops serving

**Kind.** operator

**Action.** required

**What changed.** On the `pg` transport, a server whose `DATABASE_URL` sets `query_timeout` now answers every page and API
request with a 500 that says so in its log, and `sssb check-real-env` fails. `pg` applies that timeout on its own side: it
stops waiting, and Postgres carries on. When the answer to a `begin` was the late one, the connection went back to the pool
and Postgres then opened a transaction nobody would commit, so the next write on it could report success and be lost. When
it was a `commit`'s, a change was reported as failed and kept.

**To adopt.** Before you upgrade, look at the `DATABASE_URL` of each deployment on `pg`, its server's and, under the
`codebuild` jobs runner, its job build's, which is refused too. The one `SssbApp` writes has no
`query_timeout`, so only a URL you wrote yourself can. For a server on Lambda, this prints the parameter if it is there, and
never the password:

```sh
aws lambda get-function-configuration --function-name <server function> \
    --query 'Environment.Variables.DATABASE_URL' --output text | grep -o 'query_timeout=[^&]*'
```

If it prints one, take the parameter out, or put `statement_timeout` in its place, in milliseconds
(`?statement_timeout=30000`): Postgres itself then ends a statement that runs longer. `pg` sends it as it connects, which a pooler in between may refuse:
there, set it on the server's login instead (`ALTER ROLE … SET statement_timeout`), unless your migrations use the same
login, whose long statements it would end too. Where they do, leave the timeout out. `query_timeout=0` is refused too; an
empty `query_timeout=`, which `pg` ignores, is not. A deployment on the RDS Data API has no `DATABASE_URL`, and nothing
to do.
