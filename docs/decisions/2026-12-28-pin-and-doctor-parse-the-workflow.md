# `sssb pin` and `sssb doctor` read a workflow from its parsed YAML

2026-12-28 · `fix/trial-and-pin-gaps` · safeinsights/sssb#1326, safeinsights/sssb#1288

Both read pins and secret-scan floors a line at a time, so a line of a script's heredoc was either one. Decided:

- **The YAML says what is a pin or a floor** (`packages/tools/src/commands/workflow-yaml.js`): a job's `uses:`, and a
  `SSSB_TOOLS_FLOOR` key of the `env` of a workflow, a job or a step. The edit is still made on the line's text, so the
  rest of the file is untouched.
- **A call of SSSB that cannot be edited on its line is a refusal**, and so is a file that holds a pin's line and is not
  YAML: saying nothing would leave a pin behind, and `sssb pin` writes all of them or none.
- **A file the YAML library rejects is not read, even where GitHub might** (a flow list whose bracket is under-indented,
  say): the library's parse of it is wrong data, so a loud refusal is safer than editing by it.
- **Which jobs run the check with no floor is one function for both commands** (safeinsights/sssb#1288).
- **A `#` comment is found by following quotes within the line.** A `#` inside a string opened on an earlier line is
  taken for a comment, which hides a mention and reports it, rather than inventing one.
