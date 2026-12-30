# A pack and consume run works in a directory of its checkout's own, and holds it

2026-12-29 · `fix/pack-and-consume-directory` · safeinsights/sssb#1280

The default directory was one per machine, and a run wipes it, so a second run deleted the first's workspace under its
gates.

- **The default is keyed on the checkout's path**, in a main checkout too: two clones are two main checkouts, so the
  "defaults in a main checkout" rule of `@sssb/tools/ports` would leave them sharing. The contract databases' port is
  keyed the same way for the same reason. The app servers' ports were already asked of the OS. CI passes `--dir`.
- **A directory a live run holds is refused**, since one checkout can start two. Each run writes a file named for its
  pid and only then looks for another's, so two that start at the same instant cannot both go on; both may stop. One
  lock file, taken over from a dead run by removing it, would let two such starts both go on. A file left by a killed
  run is removed by the next; where its pid now belongs to another program, the message names the file to delete.
- **Not covered**: two runs of one checkout given two `--dir`s still pack from the same source tree at once; and the
  file names the script's own process, so where that alone is killed, a gate it started can outlive it and write under
  the next run.
- **Disk**: each checkout now leaves a directory of its own, several GB after a multi-app run, and nothing removes it
  when the checkout goes.
