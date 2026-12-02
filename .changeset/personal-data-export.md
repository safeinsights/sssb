---
'@sssb/kit': minor
'@sssb/tools': minor
---

### A copy of a person's data

**Kind.** seam

**Action.** required

**What changed.** A person can be given a copy of their data. `requestExport` and `downloadExport` join
`@sssb/kit/server-lib/personal-data`; the scheduled tick builds the copy (a zip of JSON sections, the app hook's files
and a README), stores it, tells the person by a new notification, `personal-data.export-ready`, and deletes it after
seven days. A copy is made only where the app uses storage: under storage `none`, `requestExport` refuses and
`sssb doctor` (`@sssb/tools`) reports that export is unavailable. Every entry in an app's personal-data inventory says
what it exports: `export` is required, with no `null`. The conformance suite's `personal-data` check builds each seed person's
copy and fails one that misses a row that names them, holds a row that does not, or holds another seed person's id or
address outside the rows that name them. A new ability action, `download`, admits only the person whose copy it is,
never an operator.

**To adopt.** Give every entry of `src/app-config/personal-data.ts` an `export` with a section and an explicit column
list, never a secret:

```ts
export: { section: 'items', columns: ['id', 'org_id', 'title', 'created_at'] },
```

and give each section a title and a description in both catalogs, under your app's own namespace
`personalDataSections`:

```json
"personalDataSections": { "items": { "title": "Items", "description": "The items you created." } }
```

adding `personalDataSections` to your app's namespace list. Name no two sections alike but for case, and none like one
of the framework's (`notifications`, `activity` and the rest) but for case. If your `export` hook returns sections or
files, hold them to the same rule; its file paths are relative, each once, ignoring case. Read the guide's "Personal data" section for the routes.

**Now deletable.** A hand-written script that gathers a person's rows into a file for a data-access request.
