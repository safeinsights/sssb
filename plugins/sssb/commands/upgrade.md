---
description: Move the workspace to a new release of SSSB's packages, by its release notes
argument-hint: <the version to move to, e.g. 0.32.0>
---

Upgrade this workspace's SSSB packages to: $ARGUMENTS

SSSB's packages (`@sssb/kit`, `@sssb/tools`, `@sssb/eslint-plugin`, `@sssb/cdk`, `@sssb/create`) are released together,
at one version. Work from the workspace root, on a branch of its own, and commit at each step so the diff shows what
each one changed. This command is the release you are on; where it and the new release's notes differ, the notes win.

1. **Read the release notes of every release after yours**, oldest first: SSSB's GitHub releases carry them, one per
   version, and each opens with "Upgrading to this release", the steps below as commands with its version. Sort each
   entry by its Action and section:
    - **`required`**: the work. You apply its To adopt in step 6.
    - **`optional`**: a choice. List them for the person, with what each offers; apply only those they choose. With
      no one to choose, apply none and list them in your report: an optional entry asks nothing, so leaving it breaks
      nothing.
    - **Operator actions**: things done on a deployment (a variable to set, a secret, a resource), often "before you
      deploy". You cannot do them: list them for the person as what must be done before the upgraded app is deployed,
      and never work around one in code.
    - **Framework migrations**: they run when the app is deployed; an entry says if you must order an app migration
      around one.
2. **Apply first any "Scaffold changes to apply by hand" entry that touches how packages install**, or the install keeps
   the old release.
3. **Move every one of SSSB's packages to the new version together**, in the root's `package.json`, each app's
   `package.json`, each app's `infra/package.json`, and any package of your own that depends on one. Then install and
   commit the lockfile; `pnpm exec sssb doctor` fails while the packages are out of step:

    ```sh
    pnpm install
    ```

4. **Refresh the app guide**, which rewrites `.claude/sssb-guide.md` and its topic files beside it. Read the diff: it is
   what the rules your agents follow changed to, and a new rule may ask something of code you already have. Every file's
   first line is a stamp that changes each release, so `-I` leaves out the files where nothing else did (a new topic is
   untracked: `git status` shows it).

    ```sh
    pnpm exec sssb guide
    git diff -I'^<!-- sssb-guide sha256:' -- .claude/sssb-guide.md .claude/sssb-guide
    git status --short .claude
    ```

5. **Raise the pins**: `pnpm exec sssb pin` moves the CI workflow's pin and the plugin marketplace's to the release's
   commit (if it refuses, the notes say which lines to edit by hand: name the commit's SHA, never a tag), and raises
   the secret scan's `SSSB_TOOLS_FLOOR` to the lower bound of the root `package.json`'s `@sssb/tools` range. If it says
   the workflow has no floor, the floor is 0.40.0's optional scaffold entry: if it is chosen (step 1), replace the whole
   check step with the one that entry gives, since a floor in the step's `env` alone checks nothing. Each person
   then updates the plugin, from the workspace, and restarts Claude Code; until then the old commands run. `<repo>` and
   `<commit>` are the marketplace's `repo` and `ref` in `.claude/settings.json`, and the first command moves the
   marketplace to that commit, without which the update can answer that the old one is already the latest:

    ```sh
    claude plugin marketplace add '<repo>#<commit>' --scope project
    claude plugin marketplace update sssb
    claude plugin update sssb@sssb --scope project
    ```

    End the last command with the scope `claude plugin list` shows for the install, such as `--scope user` (a user-scope
    install is one copy for every workspace on this machine). Where `claude plugin marketplace add` is refused, your user
    or managed settings declare that marketplace differently: change that entry, then run it again.

6. **Apply each required entry's To adopt**, and the optional ones the person chose, in the order the notes give, and
   delete what each Now deletable names. Then `pnpm knip`, which finds what the upgrade left unused.
7. **`pnpm exec sssb doctor`, then `pnpm verify`.** A red that no entry explains is a bug in the release's notes: report
   it in SSSB's repository, with the gate and its message, rather than patching around it. End by listing for the person
   the operator actions still to do and the optional entries left unchosen.
