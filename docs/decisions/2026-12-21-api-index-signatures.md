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
   return type), then one indented line per parameter or member, each cut at 200 characters, at most 100 of them per
   signature (a last line says how many were left out; no signature in the kit reaches it today, `DemoWorld`'s 92
   members being the most). A union too long for the line is written one alternative a line, and any other type with
   no members a line of its printed text at a time once it is longer than 200 characters (a mapped type), on one line
   below that. Every overload is written the same way, under an `overload:`
   line, at most four in all, so a later overload is never cut short (`keysetPage`'s second, where `orderBy` is
   optional).
3. **Opened one level, since no entry of its own shows it.** A parameter whose type is written inline (a component's
   props, an options bag like `loadPeopleNames`' `deps`), or is a type the module declares and does not export, is
   listed field by field when the signature is too long for its line (`deps.db: DbPort`). So is such a private type
   when an exported one is built on it (`AbilityActor` on `PersonActorFields`). Any other same-file private type a
   signature names, an interface's members included, is shown on a `where` line under each entry that names it, as its
   declaration, generics and all, whatever the entry's length (`clientAddress(request: HasHeaders)`, then `where HasHeaders = { readonly headers: Pick<Headers, 'get'> }`),
   or its members a line each when that is too long; a private type it names in turn is shown the same way, at most 12
   types and 100 `where` lines per signature, beside its own 100 (`DB` reaches the type bound: its tables' private row
   types, 122 lines under its entry). A reference to an
   exported type is left as its name. A type exported from a published subpath has an entry of its own there; one
   exported only from a module that is not published (`TourPage` in the e2e helpers) has none, which the wave-7 review
   filed as safeinsights/sssb#1197.
4. **Size.** The index grows from 160,864 to 293,655 bytes (1,980 to 3,585 lines), measured on `int-p2-wave7` with
   and without this change. It is read by search, not loaded,
   so the size buys lines that answer a search; the bound keeps one entry from swamping a section.
5. **A component's destructured props are called `props`, an options object's `options`.** A binding pattern has no
   name of its own to show; a PascalCase function is read as a component.
6. **A `const` is shown by its declared type first.** `const sendSms: SmsChannel = async (message) => ...` is
   `sendSms: SmsChannel`: the type is the contract, and the function value's own parameters are often untyped there.
   A const with no type shows its function value's signature, or a short literal value.
7. **Only a function's declarations are overloads.** A value and a type of one name, or merged interfaces, keep the
   first declaration's signature.
8. **Left as they are**, none occurring in the kit today: a default parameter before a required one is marked optional;
   two destructured parameters of one function are both named `options`; a class with overloaded constructors shows
   the first public one; and the folding onto one line also folds a line break or a `{ }` inside a string, template or
   regular-expression literal of a short constant's value.
