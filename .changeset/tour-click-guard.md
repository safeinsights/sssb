---
'@sssb/kit': patch
---

### A running tour keeps the viewer's clicks and keys off the app

**Kind.** none

**Action.** none

**What changed.** While a guided tour runs, a click anywhere on the page or the Simulator panel no longer reaches the
app, where it used to change the world under the story and break the tour's next step. A click on the element the
step's Next would click counts as Next; any other click asks "You're in a guided tour", with Continue and Leave the
tour. Enter is Next and Esc offers to leave. The tour bar gains a Fast switch, since the Tours tab sits under the
guard. Every app's tours get this with no change; a test of your own that clicks the app while a tour is running
now has to leave the tour first.
