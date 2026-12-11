---
'@sssb/kit': minor
---

### Team management: change roles, remove members, withdraw invitations, rename a team

**Kind.** seam

**Action.** required

**What changed.**

- `AuthPort` has four new methods, `updateMemberRole`, `removeMember`, `revokeInvite` and `updateOrgName`, with fake
  and Clerk adapters.
- `@sssb/kit/server-lib/team-handlers` mounts them as routes, and `OrgScreen` shows controls for them.
- An admin may now invite an admin.
- Staff may not grant admin, nor change, remove or withdraw the invitation of an admin. Nobody acts on themselves, and
  the auth port refuses to take a team's last admin away (a 409 `last-admin`).
- No invitation offers the role `none` any more.
- In the simulated world, accepting an invitation to an address an account of the tenant already holds adds the
  membership to that account, as Clerk does, rather than making a second person. An invitee no longer gets the
  person-level `restricted` flag: the `restricted` role still restricts them.

**To adopt.**

- A stand-in `AuthPort` of your own (a test double, an adapter you wrote) must implement the four methods.
- To give your app the controls, mount the handlers as the guide's "Team management" rule lists, one line each:

    ```ts
    // src/app/api/org/members/[id]/route.ts
    export { changeMemberRolePUT as PUT, removeMemberDELETE as DELETE } from '@sssb/kit/server-lib/team-handlers'
    ```

    Then render a page as the generated app's `src/app/[locale]/(protected)/org/` does: it authorizes the read, then
    hands `teamScreenProps(user)` (`@sssb/kit/server-lib/team`) and the spread of `useTeamActions(...)`
    (`@sssb/kit/components/team-actions`) to `OrgScreen`.

- Rename a team with `renameTeam` (`@sssb/kit/server-lib/team`), never by writing its row alone.
- SSSB now owns four more audit verbs: `membership.role-changed`, `membership.removed`, `membership.invite-revoked`
  and `org.renamed`. If your app's `AppAuditAction` already uses one, rename yours: a row with a framework verb is
  labelled with SSSB's text, and your `details` hook is not asked about it.

**Now deletable.** A hand-written invite route that checks the role and the address, mails the link and audits the
invitation itself; a team page that reads its name from the seed.
