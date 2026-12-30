# With no display zone, a server-rendered time says UTC until the page is live

2026-12-29 · `feat/no-operators-and-zone` · safeinsights/sssb#1371

With no display zone set, `formatInstant` formats in the runtime's zone, which on a server is not the reader's. A client
component that calls it on a page the server renders gives React two texts.

- **Do SSSB's own screens do it?** No page of SSSB's or of either app does today. The audit list, the webhook deliveries, the
  job timeline and the bell read their rows once the page is live, as the Simulator does, and the screens that are handed
  rows on the server (accepted agreements, a person's data, their tokens) name UTC days. But the first three take their rows as
  props, so an app that passes them from its page gets the mismatch. A test renders them under one `TZ` and
  hydrates them under another.
- **A hook, `useFormatInstant`,** which those four and an app's components use. With no zone it says UTC, with its name, in the
  server's markup and the first client render, and the reader's zone, with no name, once the page is live: what the reader
  of such an app has always seen. It is how a person's "use my browser's zone" is already shown.
- **Not UTC for good.** It would be one text with no second render, but every reader of an app with no zone set would see
  their local times become UTC, and the audit list's day filters, which are read in the browser's zone there, would no longer
  match the times beside them.
- **Not `useDisplayTimeZone()` answering UTC until the page is live,** which would have fixed components already written.
  Apps read that hook for other things: the activity page's glue sends it as the zone of its day filters, and would
  have read the list once in UTC and again in the reader's zone.
- **The Simulator keeps `formatInstant`.** Its rows are never on a server's page.
