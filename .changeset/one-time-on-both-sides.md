---
'@sssb/kit': patch
---

### A time on a server-rendered page is one text on both sides, with no display zone set

**Kind.** seam

**Action.** optional

**What changed.** Where no display time zone is set, which is the generated app's default, `formatInstant` formats in the
zone of whatever runs it: the server's on the server, the reader's in the browser. A page that the server renders with a time
in it then had two texts, and React reported a hydration mismatch. A new hook, `useFormatInstant` in
`@sssb/kit/components/time-zone`, says UTC, with its name, until the page is live, and then the reader's own zone. The
audit list, the webhook deliveries card, the job timeline and the bell use it. An app with a zone set sees no change, nor does a
page that reads its times once it is live, as the generated app's do.

**To adopt.** In a client component that shows a time:

```tsx
import { useFormatInstant } from '@sssb/kit/components/time-zone'

const show = useFormatInstant()
return <time dateTime={row.at}>{show(row.at, 'dateTime')}</time>
```

**Now deletable.** `formatInstant(at, { …, timeZone: useDisplayTimeZone() ?? 'UTC' })`, and a flag that waits for the page
to mount before it shows a time. The first showed UTC for good; the hook goes on to the reader's own zone.
