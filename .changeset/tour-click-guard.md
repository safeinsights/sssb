---
'@sssb/kit': patch
---

### A running tour keeps the viewer's clicks and keys off the app

**Kind.** seam

**Action.** optional

**What changed.** While a guided tour runs, a click anywhere on the page or the Simulator panel no longer reaches the
app, where it used to change the world under the story and break the tour's next step. A click on the element the
step's Next would click counts as Next; any other click asks "You're in a guided tour", with Continue and Leave the
tour. Enter is Next and Esc offers to leave. The tour bar gains a Fast switch, since the Tours tab sits under the
guard. Every app's tours get this with no change.

**To adopt.** Nothing, unless a test of your own clicks or types into the app while a tour is running: such a test
must now leave the tour first (`tour-exit`, or Esc then `tour-guard-leave`), or drive the app through the tour's own
Next (`tour-next`).
