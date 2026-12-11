---
'@sssb/kit': patch
---

### An app's catalog can override a framework message

**Kind.** seam

**Action.** optional

**What changed.** An app can change any framework wording by putting the key in its own catalog under the framework's
namespace; its message wins on the server, in emails, in a person's copy of their data and in the static demo.
Every load site composes the catalogs with `composeMessages({ framework, app })` from `@sssb/kit/i18n/messages`. The
conformance suite's `i18n-partition` check now accepts such an override, holding it to a key the framework's catalog
has, present in every locale, with no argument or tag the framework does not pass, each argument formatted as a value
the framework passes can be. The sign-in screen's subtitle is
now neutral ("Sign in to continue.").

**To adopt.** To change a framework message, add it to `messages/en.json` and `messages/es.json` under its namespace,
for example `"auth": { "signInSubtitle": "Sign in with your work account." }`. Where your app composes catalogs itself
(a component workshop, a static demo), call `composeMessages({ framework, app })` in place of
`mergeMessages(framework, app)`.

**Now deletable.** A wrapper or prop that replaces a framework screen's copy, or a copy of a framework screen kept only
to change its words.
