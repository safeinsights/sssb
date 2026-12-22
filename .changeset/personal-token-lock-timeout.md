---
'@sssb/kit': patch
---

### A mint or a login approval answers late after ten seconds behind the person's lock

**Kind.** seam

**Action.** optional

**What changed.** Since 0.39.0, `revokePersonalTokensIn` holds the person's lock on your transaction, and a mint, a
command-line approval or a device-login approval of that person waited for it with no bound. Each now waits ten
seconds at most, then answers 503 `late`, storing and deciding nothing, and the person tries again. The bound holds on
`pg` and on the RDS Data API, whose lock-timeout message now reads as SQLSTATE 55P03. The device approval route answers
`late` with a 503 too, and `DeviceLoginRefusal` gains `late`, which its page shows as "That took too long. Approve
again."

**To adopt.** Nothing. `revokePersonalTokensIn` waits for a mint or approval already holding the person's lock, and
every lock wait of theirs is now bounded too, so a `lock_timeout` you set before the call to bound that wait can go. An exhaustive map or `switch` over `DeviceLoginRefusal` fails to typecheck
until it names `late`. SSSB's guide, topic `callers-and-tokens`, says what still holds: call it last, and never mint for
the person in the same transaction.

**Now deletable.** A `lock_timeout` of an app's own, set in its transaction before `revokePersonalTokensIn`.
