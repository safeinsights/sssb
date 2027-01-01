---
'@sssb/kit': patch
---

### `CLERK_JWT_KEY` takes Clerk's 3072-bit keys, and two keys at once

**Kind.** operator

**Action.** optional

**What changed.** Don't switch the signing key in Clerk's dashboard until your server runs 0.44.1 with both keys, the old
and the new, in `CLERK_JWT_KEY`: a server that pins only the old key signs everyone out once Clerk signs with the new one.
This entry is only for a deployment that sets that variable. Without it, nothing changes: Clerk's middleware fetches the
keys, and follows a switch by itself.

`CLERK_JWT_KEY` took one key of 2048 bits. It now takes RSA keys of 2048 to 4096 bits, one or several with commas between
them, and a session token that any of them verifies is accepted.

One whole PEM key with nothing after its `END` line works as before. But 0.44.0 never looked past that line, and 0.44.1
checks the whole value: if anything else starts on a new line there (a lone comma, a comment, a second key with no
comma before it, a second entry that is not one whole usable PEM key or repeats the first), the server now refuses it and answers every
page and API request with a 500. With most of those values people could sign in on 0.44.0.

**To adopt.** If you set `CLERK_JWT_KEY`, run `sssb check-real-env` from 0.44.1 with your server's environment before you
deploy. It now checks this variable, names what is wrong with it and never prints the key; the real-mode `next build`
checks it too, where the variable is set there.

Then, only if you want Clerk's 3072-bit key, on its development instance first and its production one after:

1. With the server on 0.44.1, set `CLERK_JWT_KEY` to `<current key>,<new key>`, each a whole PEM with its `BEGIN` and `END`
   lines, and deploy. Clerk's dashboard shows the new key before the switch. If you set variables with the AWS CLI, pass
   them as JSON: its shorthand reads the comma as the end of a value.
2. Check that people can sign in, switch the key in the dashboard, and check again. You can roll back there until the old
   key is revoked.
3. Clerk revokes the old key 30 days after the switch. Take it out of `CLERK_JWT_KEY` then, and deploy: a server goes on
   accepting a key it pins.

The steps in full are in SSSB's `docs/adopting-reference.md`, "To switch the instance to Clerk's 3072-bit key".
