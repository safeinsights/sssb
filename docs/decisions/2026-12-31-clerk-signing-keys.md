# `CLERK_JWT_KEY` holds several keys, and one bad entry refuses them all

2026-12-31 · `fix/clerk-signing-keys` · safeinsights/sssb#1416

Clerk lets an instance switch its signing key to RSA-3072. SSSB's check took one 2048-bit key: right for @clerk/backend
3.29, which could read no other size, and wrong since the kit asks for a version that can.

- **The range is 2048 to 4096 bits, not the two sizes Clerk uses.** @clerk/backend 3.41 hands a key to WebCrypto and reads
  any size (run with 1024, 3072, 4096 and 8192). A check that names today's sizes is what this issue was about, so it
  leaves room for the next one. Under 2048 is too weak to accept, and nothing over 4096 is likely to be Clerk's.
- **One bad entry refuses the whole value.** Clerk passes over an entry it cannot read, so a bad new key beside a good old
  one works until the day of the switch, and then signs everyone out.
- **An empty entry is refused, a comma at the end included.** Clerk ignores one. But `$OLD,$NEW` with `NEW` unset is that
  value: the same trap. So is one key listed twice, the current one pasted where the new one goes.
- **The base64 body alone is refused,** though Clerk takes it. The `BEGIN` and `END` lines are what let the error say that
  something else, or half a key, was pasted.
- **What 0.44.0 let through is refused in a patch, with Action `optional`.** The variable was only ever documented as one
  public key, and 0.44.0's check meant to refuse anything else. It looked at the first key alone, since `createPublicKey`
  stops at its `END` line, so whatever started on a new line after that passed. Refusing it is a stricter check of
  malformed input, not a supported value taken away. Run on 0.44.0's check and @clerk/backend 3.41, after a good 2048-bit
  key and a line break:

    | What follows                                                 | On 0.44.0               | Now       |
    | ------------------------------------------------------------ | ----------------------- | --------- |
    | a comma and a good second key                                | both keys worked        | both work |
    | a comma and the second key's base64 body alone               | both keys worked        | refused   |
    | a lone comma, or a comment                                   | the key worked          | refused   |
    | a comma and an entry Clerk can't read, or the same key again | the key worked          | refused   |
    | a second 2048-bit key with no comma                          | the first key worked    | refused   |
    | a 3072-bit key with no comma                                 | everyone was signed out | refused   |

- **`assertRealEnv` checks it too,** so `sssb check-real-env`, and a build that has the variable, say it before a deploy. Neither says anything
  of an old key left pinned: only Clerk knows when it is revoked, so the reference says to take it out.
- **One key is handed to Clerk as the string it was, several as an array,** the two forms its `jwtKey` documents.
