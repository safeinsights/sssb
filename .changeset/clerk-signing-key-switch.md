---
'@sssb/kit': patch
---

### `CLERK_JWT_KEY` takes Clerk's 3072-bit keys, and two keys at once

**Kind.** operator

**Action.** optional

**What changed.** If you pin Clerk's signing key (`CLERK_JWT_KEY`), don't switch the key in Clerk's dashboard until your
server runs 0.44.1 with both keys, the old and the new, in that variable: a server that pins only the old key signs
everyone out once Clerk signs with the new one. SSSB's check took one key of 2048 bits. It now takes RSA keys of 2048 to
4096 bits, one or several with commas between them, and a session token that any of them verifies is accepted. If you
don't set `CLERK_JWT_KEY`, nothing changes: Clerk's middleware fetches the keys, and follows a switch by itself.

One key in PEM works as before. But the whole value is now checked, where only its first key was, so 0.44.1 refuses three
values that 0.44.0 started with, and a server given one answers every page and API request with a 500: a comma after the
last key, any other text after a key's `END` line, and two keys with no comma between them (which signed everyone out).
`sssb check-real-env` and the real-mode `next build` now check the variable too. Run the first with your server's
environment before you deploy: it names what is wrong, and never prints the key.

**To adopt.** Nothing, until you switch the key. Then, on Clerk's development instance first and its production one after:

1. Upgrade to 0.44.1, set `CLERK_JWT_KEY` to `<current key>,<new key>`, each a whole PEM with its `BEGIN` and `END` lines,
   and deploy. Clerk's dashboard shows the new key before the switch. If you set variables with the AWS CLI, pass them as
   JSON: its shorthand reads the comma as the end of a value.
2. Check that people can sign in, switch the key in the dashboard, and check again. You can roll back there until the old
   key is revoked.
3. Clerk revokes the old key 30 days after the switch. Take it out of `CLERK_JWT_KEY` then, and deploy: a server goes on
   accepting a key it pins.

The steps in full are in SSSB's `docs/adopting-reference.md`, "To switch the instance to Clerk's 3072-bit key".
