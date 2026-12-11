---
'@sssb/kit': patch
---

### A team's audit list: one page, with its filters, search, names and the app's hooks

**Kind.** seam

**Action.** optional

**What changed.** `loadAuditPage` (`@sssb/kit/server-lib/audit-list`) reads one page of the session's own team's
audit trail, after authorizing the read (safeinsights/sssb#473). It takes the URL's filters (`parseAuditListQuery`),
the zone the reader's screen shows times in, and a translator in the reader's locale. It returns:

- the page's rows, as the screen shows them (no actor id, and no erased person's pseudonym);
- the next cursor;
- the groups the filter offers;
- on a walk's first page, the people it offers as actors.

How it reads the page:

- **Actor filter.** It accepts only a person who acted in the team and whom the reader's people source names
  (`loadAuditActors` by id, so the team's members, its people directory, then your `appPeople`), and refuses any
  other id alike.
- **Day range.** Read as days in that zone.
- **Search.** Resolved to verbs (by their label in the reader's language), offered people (by the name shown),
  SSSB's writers, and the subjects your `subjectSearch` finds. It never reads a row's `detail`.

Your detail hooks run once per verb on the page. They are handed rows no erasure touched, without their actors, and a
context holding:

- the reader's scope;
- a transaction in the tenant;
- `can`, the reader's abilities;
- `personLabels`, names through the reader's people source.

What they answer is kept as a line of text and a link on this origin. A query the reader may not ask throws
`AuditListQueryError`, naming the field, which your route answers with a 400. `expectAuditHooksScoped`
(`@sssb/kit/testing`) proves in your own tests that your hooks never detail, link or find a subject the reader may not
see.

**To adopt.** To show your team's activity, add a `GET` route:

1. `auth.requireUser()`, then `authorize(user, user.orgSlug, 'read', auditListSubjectFor(user))`.
2. `parseDbKeysetCursor` and `parseAuditListQuery` on the request's parameters. Answer an `invalid` result with a 400.
3. Call
   `loadAuditPage({ db, auth }, user, { query, after, limit: clampKeysetLimit(limit, AUDIT_LIST_PAGE_SIZE), timeZone, translator: await getTranslations({ locale: user.locale }), locale: user.locale }, { details, subjectSearch })`.
   `timeZone` is the `tz` parameter your screen sends.
4. Answer `AuditListQueryError` with a 400.

Each hook keeps to `context.scope.orgId` and asks `context.can('read', subject)` before it answers; it names a person
only through `context.personLabels`, outside `withTenant`'s callback. Prove it with
`expectAuditHooksScoped({ deps, reader, details, subjectSearch, seed })`. `seed` creates, in your own tables:

- a subject in another team of the tenant;
- a subject of the reader's own team;

and returns, for each side, rows naming them (one per verb your hooks handle) and the subjects themselves, plus
search terms that both subjects' text holds. The helper runs each hook on a mixed batch and each search term, and
fails a hook that answers for the other team's subject, or a proof that proves nothing, one handed no hook and no
search among them. It cannot tell that your seed's subject in another team exists: seed real records. The screen is
"A team's audit list: the screen", in this release.

**Now deletable.** An app's own audit-list query, its search, its actor and day filters, and its detail lookups per
verb.
