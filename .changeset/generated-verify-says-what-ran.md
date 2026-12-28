---
'@sssb/create': patch
---

### A green verify ends by naming what it ran, and the tests say whose locale they need

**Kind.** scaffold

**Action.** optional

**What changed.** A new workspace's `pnpm verify` ends by listing every script it ran, so the end of a long log says what
was checked. The generated app's `tests/people.ts` says that `teamAdmin` has the locale `en` (an invitation's link is in its
inviter's locale, and the team spec follows it to `/en/`), and `src/seed/people.test.ts` fails, naming the person, when
it has another.

**To adopt.** For the list, append to your root `package.json`'s `verify` string, as written here (already escaped for
JSON), naming the scripts yours runs:

```json
 && node -e \"console.log('verify passed:\\n  typecheck\\n  lint')\"
```

For the locale, add to `apps/<app>/src/seed/people.test.ts` a test that the person `seedPeople.teamAdmin` names has
`locale: 'en'`.
