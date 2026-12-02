---
'@sssb/kit': minor
---

### Screens for a person's data, the routes' helpers, and the Simulator's clock

**Kind.** seam

**Action.** optional

**What changed.** Three router-agnostic screens, with copy in both catalogs and Ladle stories:
`@sssb/kit/components/personal-data/your-data-section` (`YourDataSection`: ask for a copy and download it, erase with the
address typed in full, see a held erasure's date and cancel it; what it offers follows the policy),
`.../requests-screen` (`PersonalDataRequestsScreen`, for operators: find a person by address, list the open requests,
approve, pause with a reason, resume and cancel, ask for someone's copy, start someone's erasure, find a disputed
agreement acceptance; it has no download) and `.../held-notice-screen` (`PersonalDataHeldNoticeScreen`, where a team
admin pauses a held erasure). Their view models are `@sssb/kit/core/personal-data-view`; the server builds them with
`@sssb/kit/server-lib/personal-data-views`, and `@sssb/kit/server-lib/personal-data-routes` gives a route the service's
dependencies, the session's tenant and org, and the person's own view. `NotificationBell` takes an optional `hrefFor`,
so a notice can link to a page. The Simulator's clock advance and run-due now run due erasures and copies, and the
replay after a restore, as the scheduled tick does.

**To adopt.** Nothing breaks. An app with people to erase adds routes in the shape the generated app's
`src/app/api/personal-data/` shows (each opens with `withPortErrors(request, …)`, authorizes on its own path, then calls
`@sssb/kit/server-lib/personal-data`) and mounts `YourDataSection` on its profile page; the guide's "Personal data"
section says how, and the `personal-data` recipe in SSSB's repository composes the routes, the hook and an outside tool.
