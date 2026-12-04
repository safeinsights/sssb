---
'@sssb/kit': minor
---

### Bind every org row to its identity-provider organization, or its team is locked out

**Kind.** operator

**Action.** required

**What changed.** Under the provider's org source (`params.auth.orgSource` `'provider'`, the default), a person now
stands in an org only through the identity provider's organization whose id is stored on the org's row
(`organizations.provider_org_id`, migration 0026). Until now the org was matched by slug alone, so anyone who could
create a provider organization with the slug of an org row no organization held yet (the operator org before you
created it in the provider) became that org's admin, with the operator org's manage-all. **After this upgrade every
existing row is unbound, and an unbound row gives nobody standing in its team, its operators included**: everyone in
it acts in no team (role `none`), it is missing from the team switcher, credentials (personal tokens, inbound mail)
have no standing in it, and its member list is empty, until you bind it. A row bound to one organization refuses
every other, no request ever binds or rebinds a row, and a refused session or credential is recorded as an
`org.binding-refused` audit event in the team (once per process for each provider organization, naming the first person
refused). A fixed org source (`'fixed'`) has no provider organizations and is unaffected.

**To adopt.** As soon as migration 0026 has run, bind each org row, as the database owner (the role that runs
migrations, never the app's role). Find each organization's id in your identity provider: for Clerk, the `org_…` id on
the organization's page in the dashboard, or the `id` that Clerk's Backend API returns for `GET /v1/organizations/<slug>`.
That is whichever organization holds the slug now, which may be a look-alike someone made before you: check it is
yours (who created it, when, and who its members are) before you bind. Never bind from the `providerOrgId` an
`org.binding-refused` audit event names: that is the organization that was refused, which may be the look-alike. Then:

```sql
UPDATE organizations
SET provider_org_id = 'org_...'
WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'your-tenant')
  AND slug = 'your-team-slug'
  AND provider_org_id IS NULL;
```

Expect `UPDATE 1` for each row, and list the unbound ones with
`SELECT slug FROM organizations WHERE provider_org_id IS NULL`. A row you insert for a new team, as the owner, takes the id in
the same `INSERT`. The app's role holds no grant on the column, so a team your app creates at request time is unbound,
and gives nobody standing, until you bind it. (Neither SSSB nor its starter creates teams from a request. A grant would
have let one tenant's request bind its own row to another tenant's provider organization first, which the unique
constraint would then keep that tenant's operator from binding.)
To correct a binding, set it to NULL and bind it again, as the owner. In your identity provider, turn off members
creating organizations unless your app needs it (for Clerk, the dashboard's Organizations settings). Add the cutover row
`auth-org-binding` to your checklist: `sssb doctor` reports a checklist that does not mention it. Simulated worlds need
nothing: the seed binds its orgs, including those in an existing `.data`.

**Now deletable.** Nothing.
