# The static demo's notices take the world's clock, and its mail is read by id

2026-12-29 · `fix/simulator-and-demo` · safeinsights/sssb#1318

- **The clock.** A notice's bell row, mail and text message in the static demo take real time plus the clock's offset,
  as its audit rows do. A server's `notifications.created_at` is a column default and stays on real time, so after an
  advance the demo's bell and a simulated server's differ. The demo has no database default to copy, and a bell that
  says "today" beside a trail that says next month was the fault reported.
- **Seen mail.** The server compares a mail's time with when its reader last looked. That cannot hold in the demo, whose
  clock can be reset: a mail dated ahead stays new after the reset, and a mark set to the newest mail's date would read
  every later one. It keeps the ids each viewpoint has looked at, and hands the Mail tab `unread` on each mail.
- **The tenant.** A call that names no `tenantSlug` means the tenant on screen, or, when it has no team of that slug,
  the one tenant that does. An app's inbound twin, or a preset half that tells a team's managers, reaches another
  tenant's team by its slug alone; dropping those without a word was the worse fault, and where one tenant holds the
  slug there is nothing to confuse. A job's end and a preset's `notifyMemberOf` name their team's own. The digest's
  recipient, an invitation and an erasure's hold notice had the same lookup by slug alone, and keep to their tenant too.
  The member lists, the duplicate-invitation check, accepting an invitation and a renamed team's name still go by the
  slug alone (safeinsights/sssb#1396): the guide asks a seed to keep slugs unique across tenants.
