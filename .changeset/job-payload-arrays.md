---
'@sssb/kit': patch
---

### A job payload that is an array is stored as it is

**Kind.** none

**Action.** none

**What changed.** `submitJob` stored a payload of `[]` as `{}` on a deployment, and refused any other array with
`invalid input syntax for type json`. `pnpm dev` stored both correctly, so nothing showed it there. A job whose payload
is JSON text of a string or of `null`, of a kind that retries, could not have its failure recorded, and stayed `running`.
Each is now stored as it was submitted, on every database transport, and so is its retry's copy. Payloads that are
objects were never affected. A job already stored with `{}` keeps it. A payload that is a string is still taken as JSON
text: the first attempt's handler gets the string, and a retry's gets the value in it.

**Now deletable.** An object wrapped around a list only so that a job would take it as its payload.
