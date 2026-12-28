# A clock reset pulls schedules back, and nothing else

2026-12-28 · `fix/trial-and-pin-gaps` · safeinsights/sssb#1339

An advance moves a fired schedule's next run ahead with the world, so after a reset it waited out the advance again.
Decided:

- **Recompute it, rather than only document it**: it is a few lines on each host, and the alternative is a spec whose
  later advance runs nothing and does not say why.
- **A schedule is pulled back to its next slot after now, never moved later.** One already due stays due, and one whose
  spec does not parse is left as it is.
- **Only schedules.** A job's retry delay, a personal-data hold, a webhook delivery's next attempt and the rows stamped
  during the advance stay ahead: they record what happened, or a delay counted from it, and the simulator topic says so.
  Reset the world from the Snapshots tab to start over.
- **The server half lives in the Simulator's own module**, so no published module of the kit gains an export.
