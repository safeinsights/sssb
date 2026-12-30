---
'@sssb/tools': patch
---

### `sssb serve-standalone` answers on a real-mode build

**Kind.** none

**Action.** none

**What changed.** `sssb serve-standalone` starts the server under `HOSTNAME=localhost`, bound to `127.0.0.1` as before. Under `127.0.0.1` a real-mode build could not answer a page: Next fetched what the auth provider's middleware rewrites from itself. A simulated build is unaffected.
