---
'@sssb/kit': patch
---

### A mint or a login approval answers late after ten seconds behind the person's lock

**Kind.** seam

**Action.** optional

**What changed.** Since 0.39.0, `revokePersonalTokensIn` holds the person's lock on your transaction, and a mint, a
command-line approval or a device-login approval of that person waited for it with no bound. Each now waits ten
seconds at most, then answers 503 `late`, storing and deciding nothing, and the person tries again. The bound holds on
`pg` and on the RDS Data API, whose lock-timeout message now reads as SQLSTATE 55P03. The device-login approval route (`deviceLoginDecidePOST`)
answers 503 `late` too, which SSSB's device approval page shows as "That took too long. Approve again."

**To adopt.** Nothing. Your own call to `revokePersonalTokensIn` still waits for whatever holds the person's lock,
with no bound from SSSB. When that holder is a mint or approval of theirs, each lock wait it makes is now ten seconds at
most, and it is cut off after ten idle seconds, so your wait ends without a bound of yours, though not within one fixed
time. A `lock_timeout` you set before the call only so that this wait could not hang can go. Keep one if your request
must answer within a fixed time, or if two of your own transactions may revoke the same person at once: SSSB bounds
neither of those waits. SSSB's guide, topic `callers-and-tokens`, says what still holds: call it last, and never mint
for the person in the same transaction.

**Now deletable.** A `lock_timeout` set in an app's transaction before `revokePersonalTokensIn` only to bound its wait
behind the person's mint or approval.
