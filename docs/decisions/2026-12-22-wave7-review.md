# What the wave-7 whole-branch review left as it is

2026-12-22 · `fix/wave7-review-notes` · safeinsights/sssb#1189, safeinsights/sssb#1191

The whole-branch review of `int-p2-wave7` before its release found no HIGH finding. Its fixes are in this branch (the
docs and the release notes) and in `fix/wave7-review-code`. These are the findings it decided to leave as they are,
and why:

1. **A throttled rollback after a lock wait's `late` is still sent again, though the two can add up to about 28 s.**
    - When a mint's ten-second wait for the person's lock ends in 55P03 on the RDS Data API, its transaction's
      rollback can be throttled. safeinsights/sssb#358 then sends it again within the call's resume budget (18 s by
      default). The 55P03 is thrown only once the rollback has settled, so under sustained throttling the route
      answers `late` at about 28 s, close to the shortest server limit (30 s).
    - Not sending that rollback again was rejected. An aborted Postgres transaction keeps its locks, the person's
      advisory lock among them, until it is rolled back, so the Data API would hold them for its three idle minutes:
      the hold #358 exists to end.
    - A shorter budget for a rollback after the database's own refusal is safeinsights/sssb#1191, together with pinning
      the real Data API's lock-timeout error, which only the emulator's form has proven.
2. **The retarget gate (safeinsights/sssb#1090) ships unproven on GitHub.** Its only run was a title edit. The order in
   which GitHub counts two checks of one name on a commit, and a re-run of the first retarget run, decide whether it
   holds in every case. Proving it means retargeting a scratch pull request at `main`, which is the maintainer's call:
   safeinsights/sssb#1189. Until then, a pull request into `main` is the release merge, whose push run on `main` runs
   both jobs in full before `release.yml` releases anything.
3. **Edges of the `<app>-routes` project** are safeinsights/sssb#1193:
    - a contract config that leaves out `routeProjects: false` (`sssb doctor` does not see it);
    - setup files the route project inherits;
    - `appTestProject` (one project, happy-dom);
    - a slug that `sssb add-app` would let collide.
4. **The lock bound's proofs and its clients**: safeinsights/sssb#1192 for two claims proven on neither driver (a
   later row wait, a `late` that spends nothing), and safeinsights/sssb#1190 for `Retry-After` and the reference
   command-line client, which ends a login on a `late`.
