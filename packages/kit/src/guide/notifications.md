# SSSB app guide: Notifications

Read this before adding a notification kind, a channel, or changing notification emails or the preferences grid. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- Each notification kind the app registers has, in every locale, its preferences label and every key its
  `appNotificationCopy` returns that the channels the app delivers on use (the title and body for the bell and email,
  the subject and the link's label for email, `smsKey` for SMS), in the catalog's `appNotifications` namespace. The label is `kind<Name>`, the kind in
  PascalCase (`ticket.assigned` is `kindTicketAssigned`; `kindLabelKey`, `@sssb/kit/core/notifications`, derives it as
  the grid does). The conformance suite's `notification-copy` check reads the copy's keys by calling it with a stand-in
  payload, whose every field reads as the text `sample` and is strictly equal to no string or number (a method called on it returns it
  again, which is truthy), so name the keys without reading the payload: a copy that picks a key by a value
  (`p.status === 'failed'`) is checked for the branch the stand-in takes, the other branches are your own tests', and a
  key built from a value (`` `title${p.status}` ``) is asked for as `titlesample`. A copy that throws for it fails the
  check.
- SSSB's screens offer only what the app uses. The notification preferences grid (`NotificationPrefsSection`) offers
  the channels the app delivers on, which the notifications seam's optional `notificationChannels` export declares
  (`export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email']`, which is also the default
  without it), and the fan-out sends on no other: the declaration governs the delivery of every kind, SSSB's own included (a
  job's end, a copy of a person's data being ready), not only what the grid offers. The two notices of an erasure that
  must reach someone go out in-app as well, whatever it says: a held erasure's (`personal-data.erasure-held`), from
  whose entry in the bell a team's admin or staff pauses it, and the operators' alarm that one keeps failing
  (`personal-data.erasure-stuck`). They arrive in the bell, `NotificationBell` as your frame's `bell`, which the
  generated app renders: its frame glue reads the person's feed with `useNotificationFeed`
  (`@sssb/kit/components/notifications/notification-bell`) from two routes that each re-export a kit handler,
  `src/app/api/notifications/route.ts` (`notificationsGET`) and `src/app/api/notifications/read/route.ts`
  (`markNotificationsReadPOST`, `@sssb/kit/server-lib/notification-handlers`). Keep them while the app delivers
  `in_app`. `notifyMember` answers `true` only when a channel took the notice, or when none was due (the member's own
  preferences turned the kind off, or left only email and they have no address). The Simulator shows its Messages tab
  only to an app that delivers on SMS. The grid offers every registered kind, less the held-erasure notice under
  `notifyDuringHold: 'none'`; pass `kinds` to offer fewer (`job.completed`, say, in an app with no job kinds) and
  `channels` to offer fewer channels, and `title` and `hint` to render one section per group of your kinds. The static
  demo's team page shows the webhook endpoints card, with the team's deliveries under it, unless the webhooks seam
  exports `webhookEndpoints = false`; on the server, your team page mounts both cards, and the conformance suite's `webhook-endpoints` check holds an app that offers
  endpoints to a route that registers one (the vendors-and-environment topic).
- SSSB ships no SMS vendor. An app delivers SMS by listing `'sms'` and exporting its channel from the server-only seam,
  `src/app-config/server.ts`, as `smsChannel` (`SmsChannel`, `@sssb/kit/server-lib/sms`): a function over an adapter of
  its own in `adapters/real/`, which looks up the recipient's verified number by `recipientUserId` (SSSB holds none).
  Real mode sends through it, and the simulated world records every message to its catch-store instead. The conformance
  suite's `sms-channel` check fails an app that lists `'sms'` and exports no `smsChannel`; a deployment without one logs
  every SMS it could not send. SSSB's SMS recipe, in its repository, writes the channel for Twilio.
- Notification emails use SSSB's template unless the notifications seam exports `notificationEmailHtml`
  (`NotificationEmailHtml`, `@sssb/kit/core/notifications`), which then makes the HTML part of every notification
  email, SSSB's kinds included, on the server and in the static demo alike; SSSB keeps the plain-text part, and
  invitations and the digest keep SSSB's templates. It is handed the kind, the locale and the copy already translated and
  HTML-escaped, with the link (when there is one) an absolute `http:` or `https:` URL, escaped the same way: interpolate
  them as they are, never escape them again, and never build markup from anything else a person typed. Keep it pure (no
  React, no DOM, no I/O, not `async`), since the seam is bundled for the browser too. A template that throws, or returns
  anything but a non-empty string, sends SSSB's template instead, with a warning in the server's log. A kind's link is
  the absolute `http:` or `https:` URL its caller passes as `actionUrl` (`notifyMember` and `notifyAdmins` take one, and
  the static demo's `world.notifyMemberOf` and `world.notifyAdminsOf` take it as a last `{ actionUrl }`); a relative
  one, or one with a user name or password in it, is dropped, with a warning naming the kind.
- `notifyAdmins` (`ctx.notify.admins` in a job, `world.notifyAdminsOf` in the static demo) tells everyone who manages the
  team, its admins and its staff, and so does a job's end. To tell the admins alone, pass `role: 'admin'`; the static
  demo's twin takes it in its options, `world.notifyAdminsOf(orgSlug, kind, payload, undefined, { role: 'admin' })`.
  `world`'s two tell the team of that slug in the tenant on screen, else in the one other tenant that has it (two others:
  nobody): to mean another tenant's team, pass `{ tenantSlug }` in their options. Those `onJobCompleted` is handed tell
  the job's tenant, and a preset step's `notifyMemberOf` the tenant of the team it names.
- Prove that a change tells whom it should with `runFanOut` (`@sssb/kit/testing`), over the simulated database (`db` is
  set up as the `tests-and-dev-loop` topic shows). It runs SSSB's real fan-out, your channels and copy included, and hands
  back the bell's rows and the mail and SMS it made; nothing is sent:

    ```ts
    const { notices, mail } = await runFanOut({ db }, ({ deps }) => assignItem(db, deps, { itemId, to: 'person-ada' }))
    expect(notices).toEqual([expect.objectContaining({ recipientUserId: 'person-ada', kind: 'item.assigned' })])
    expect(mail.map((message) => message.to)).toEqual(['ada@example.test'])
    ```

    Hand `deps` to the code that calls `notifyMember` or `notifyAdmins`, and await it; a job handler takes `notify`
    instead, as its `ctx.notify`. Code that builds its own, with `makeNotifyDeps()`, gets them through
    `vi.mock('@sssb/kit/server-lib/notify-deps', () => ({ makeNotifyDeps: async () => held.deps }))`, `held` a
    `vi.hoisted` object you set in the callback. A channel that fails in a deployment leaves a line in the server's
    log and nothing else; here it fails the test, naming the channel and the cause (a message the catalog lacks, an
    address no mailer would take, a relative `actionUrl`). The bell's copy is made in its reader's browser, so an
    app that delivers in-app alone has its missing messages found by the `notification-copy` check, not here. A
    notice due to nobody is no failure: `notices` and `mail` are empty. The mail is in the app's default locale, as
    a deployment's is; pass `locale` to read another.

- Under `pnpm dev` a notification's email and SMS are written in the recipient's own locale, and name their days in
  their own display zone, because the fake auth port can read both for anyone. A deployment's port reads them only from
  a person's own session, so there they are in the app's default locale and name days in the team's zone, else the
  deployment's: check the copy in the default locale too. A digest for a team with nobody to send it to goes to
  `<team>@digest.example` in dev and nowhere in a deployment, and `deferAfterResponse` runs its work inline in dev and
  after the response in a deployment, so work that depends on the response having been sent is not shown by dev.
