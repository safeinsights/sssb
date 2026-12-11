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
- Staff still cannot grant admin or act on an admin, and the auth port refuses to take a team's last admin away (a 409
  `last-admin`).

**To adopt.**

- A stand-in `AuthPort` of your own (a test double, an adapter you wrote) must implement the four methods.
- To give your app the controls, mount the handlers as the guide's "Team management" rule lists, one line each:

    ```ts
    // src/app/api/org/members/[id]/route.ts
    export { changeMemberRolePUT as PUT, removeMemberDELETE as DELETE } from '@sssb/kit/server-lib/team-handlers'
    ```

    Then pass `viewer`, `grantableRoles(user.role)` and the spread of `useTeamActions(...)` to `OrgScreen`.

- Rename a team with `renameTeam` (`@sssb/kit/server-lib/team`), never by writing its row alone.

**Now deletable.** A hand-written invite route that checks the role and the address, mails the link and audits the
invitation itself; a team page that reads its name from the seed.
