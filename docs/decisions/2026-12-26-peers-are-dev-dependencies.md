# A package's peers are its devDependencies too

2026-12-26 · `ci/dependabot-dedupe` · safeinsights/sssb#1109, safeinsights/sssb#875

- **Every package under `packages/` declares each of its peers as a devDependency (or a dependency) as well, at the
  root's range.** Dependabot moves every declaration of a package at once, but not a peer range that still admits the
  old version, and pnpm keeps what the lockfile resolved that range to. So `@types/react`, and then `next`,
  `@mantine/core` and `kysely`, were held twice, and the pull request failed on it. `packages/cdk` already declared its
  peers this way. `tests/tooling/peers-are-dev-dependencies.test.ts` holds the rule. The peer ranges, which are what an
  adopter's install reads, are unchanged.
- **How it was tried.** Both of Dependabot's bumps, replayed over their own base (the manifests edited as Dependabot
  edits them, then `pnpm install --lockfile-only`), gave the duplicates again; with the devDependencies in place, each
  of those packages resolved to one version. Dependabot itself has not run on it yet: its next pull request is the test.
- **Rejected: a workflow that runs `pnpm dedupe` on Dependabot's branches and pushes the lockfile.** A push made with
  the workflow's own token starts no checks, so it needs a credential that can write to the repository, for a fault the
  manifests can avoid. If a lockfile still arrives split, run `pnpm dedupe --lockfile-only` on the branch by hand.
- **The minor-and-patch group is two, `tooling` and `runtime`,** so a red pull request says which half broke. A name in
  neither list lands in `runtime`.
