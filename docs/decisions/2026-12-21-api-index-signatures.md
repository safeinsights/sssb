# The API index's signatures: read from the declarations, bounded, and opened one level

2026-12-21 · `feat/api-index-signatures` · safeinsights/sssb#1160

The 0.39.0 agent trial's adopter agent read six kit source files for shapes the API index did not give. The index now
gives signatures; decided while building it:

1. **From the declarations as written, not the type checker.** The generator already parses each module on its own
   with TypeScript's parser. A signature is the declaration's own text, printed through TypeScript's printer with
   comments removed and folded onto one line. A return type the code leaves to inference is left out rather than
   computed: a whole-program checker over the kit would make the pack step slower and depend on the app's seam, which
   the kit's source does not have when it is packed.
2. **One line where it fits, a bounded list where it does not.** A signature of at most 160 characters sits in the
   entry's own code span, so a grep for the name returns it whole. A longer one is the name and its parameter names (and
   return type), then one indented line per parameter or member, each cut at 200 characters, at most 100 lines per
   entry (a last line says how many were left out; no entry in the kit reaches it today, `DemoWorld`'s 92 members being
   the most). A union too long for the line is written one alternative a line.
3. **Opened one level, where nothing else would show it.** A parameter whose type is written inline (a component's
   props, an options bag like `loadPeopleNames`' `deps`) is listed field by field (`deps.db: DbPort`). So is a type the
   module declares and does not export, when an exported one is built on it (`AbilityActor` on `PersonActorFields`):
   no other entry would show its fields. A reference to an exported type is left as its name, since that type has an
   entry of its own.
4. **Size.** The index grows from 160,864 to 280,396 bytes (1,980 to 3,370 lines). It is read by search, not loaded,
   so the size buys lines that answer a search; the bound keeps one entry from swamping a section.
5. **A component's destructured props are called `props`, an options object's `options`.** A binding pattern has no
   name of its own to show; a PascalCase function is read as a component.
