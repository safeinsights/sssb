---
'@sssb/tools': patch
---

### A lookalike URL is no longer taken for SSSB's repository

**Kind.** none

**Action.** none

**What changed.** `sssb doctor` and `sssb pin` read a repository's URL only where its host is github.com, or ssh.github.com for ssh on port 443. Before, `https://notgithub.com/safeinsights/sssb`, or a URL with `github.com/` further along it, was taken for SSSB's repository.
