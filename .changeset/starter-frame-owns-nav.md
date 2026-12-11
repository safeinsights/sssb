---
'@sssb/create': patch
---

### The generated app's frame owns its nav landmark

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's `src/components/app-nav.tsx` is now its links alone. Its page frame,
`src/components/app-frame.tsx`, wraps them in the `nav` element and lays them out, a row in the header. Making the frame
a sidebar is then a change to the frame alone (plus the catalog keys any new control names itself with), with one `nav`
landmark on the page. The page-frame specs find the nav's links wherever the frame puts them.

**To adopt.** If you took the nav with its Team link and your nav component renders its own `nav` element, move that
element into your frame and have the component return its links alone. Otherwise a frame that adds its own `nav`, as a
sidebar does, nests one nav landmark in another.
