---
'@sssb/kit': patch
---

### A full hosted demo answers 507 on every route

**Kind.** none

**Action.** none

**What changed.** A hosted demo (`DEMO_MODE=1`) at its size bound answers 507 `demo-world-full` to a write until the world is
reset. A production build loads SSSB once for pages and once for route handlers, and when a page had opened the simulated
database first, a route's write answered 500 instead. `DemoWorldFullError` (`@sssb/kit/ports/errors`) is now known by its
name, so `instanceof` holds in either.
