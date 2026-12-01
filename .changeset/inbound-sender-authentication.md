---
'@sssb/kit': minor
---

### Inbound email matches a person only when its sender is authenticated

**Kind.** seam

**Action.** required

**What changed.** Security fix (GHSA-5p5j-5gj9-42q8). Inbound-email intake attributed a message to a member by the
sender address it claimed: nothing checked the mail provider's SPF or DKIM results, and Mailgun's webhook signature
proves only that Mailgun posted the message. `intakeInboundEmail` (`@sssb/kit/inbound-email/intake`) now takes a
required `senderVerdict` (`SenderVerdict`, `@sssb/kit/core/inbound-email`): the domains of the DKIM signatures the
provider verified as passing. A handler's `ctx.fromEmail` is now `string | null`: the `From` address only when a passing
signature was made by exactly its domain, and null otherwise. `ctx.claimedFrom` is the address the message
claims, and `ctx.senderAuthenticated` says which case applies. For Mailgun, `mailgunSenderVerdict(form)`
(`@sssb/kit/service-auth/mailgun`) reads the DKIM results from the `Authentication-Results` header Mailgun wrote above its `Received` line, and gives no verdict for a message with more than one `From` header.

**To adopt.** In your inbound webhook route, pass the `From` header and the verdict, and stop passing the envelope
sender:

```ts
import { mailgunSenderVerdict } from '@sssb/kit/service-auth/mailgun'

const outcome = await intakeInboundEmail(db, auth, {
    to: field('recipient'),
    from: field('from'),
    senderVerdict: mailgunSenderVerdict(form),
    subject: field('subject'),
    bodyText: field('stripped-text') || field('body-plain'),
    bodyHtml: field('body-html') || null,
})
```

In each handler in `src/app-config/inbound-email.ts` that matches a person, return `unmatched` when
`ctx.fromEmail === null`, before you look anyone up. Match by `ctx.fromEmail` only, never by `ctx.claimedFrom`. A
direct call of `intakeInboundEmail` elsewhere, such as a script or a test, passes `senderVerdict` too: `null`, or for
a simulated message `simulatedSenderVerdict(from)`. Then work the `email-inbound` cutover row's new sender check on
your live route. It sends a real member's message and a forged one: the forged one must be filed unmatched. A member
whose mail domain does not DKIM-sign as itself is now filed unmatched too. `sssb guide` brings the new rule.

**Now deletable.** A route that passes `sender || from`, and a handler that trusts a matched address because the
webhook's signature verified.
