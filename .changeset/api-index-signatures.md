---
'@sssb/kit': patch
---

### The API index gives each export's signature

**Kind.** none

**Action.** none

**What changed.** `node_modules/@sssb/kit/dist/api-index.md` now gives each export's signature as the kit declares it,
beside its name and the first sentence of its comment: a function's parameters and return type
(`formatInstant(value: string | number | Date, options: FormatInstantOptions): string`), an interface's or a type's
fields, a component's props and a constant's type or short value. A signature too long for one line is written one
parameter or member a line beneath the name, at most 100 of them, and an inline options or props type, or a type of
the module's own it does not export, is opened into its fields. So an agent finds what to pass and what comes back by
searching the index, without reading the kit's sources. The guide's line about the index says it now gives signatures.
The index grows from about 161 KB to about 294 KB.
