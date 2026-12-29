---
'@sssb/tools': patch
---

### `sssb pin` and `sssb doctor` say why a workflow file is not readable YAML

**Kind.** none

**Action.** none

**What changed.** Each message now ends with the parser's first line, which for most errors names the line and column: `Map keys must be unique at line 4, column 9`, say.
