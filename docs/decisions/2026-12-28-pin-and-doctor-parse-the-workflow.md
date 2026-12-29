# `sssb pin` and `sssb doctor` read a workflow from its parsed YAML

2026-12-28 · `fix/trial-and-pin-gaps` · safeinsights/sssb#1326, safeinsights/sssb#1288

Both read pins and secret-scan floors a line at a time, so a line of a script's heredoc was either one. Decided:

- **The YAML says what is a pin or a floor** (`packages/tools/src/commands/workflow-yaml.js`): a `uses:` of a job (or of
  a step, which GitHub refuses, and which was raised before), and a `SSSB_TOOLS_FLOOR` key of the `env` of a workflow, a
  job, its container or a step. The edit is still made on the line's text, so the rest of the file is untouched.
- **A call of SSSB that is not on the commit and cannot be edited on its line is a refusal**, and so is a file that holds
  a pin's line and is not YAML: saying nothing would leave a pin behind, and `sssb pin` writes all of them or none. One
  already on the commit is left alone, so a pin edited by hand, as the refusal asks, does not keep refusing.
- **A file the YAML library rejects is not read, whether or not GitHub would take it** (a flow list whose bracket is under-indented,
  say): the library's parse of one can be wrong data, so a loud refusal is safer than editing by it.
- **Which jobs run the check with no floor is one function for both commands** (safeinsights/sssb#1288).
- **A `#` comment is found by following quotes within the line.** In a string or a heredoc that spans lines it can take a
  `#` for a comment, or a comment for none. Carrying quote state across lines would be undone by an apostrophe in a
  heredoc, so it is not done.
