// @ts-check
// THE API INDEX (safeinsights/sssb#854): writes `dist/api-index.md`, which ships with the package (`dist` is in the
// `files` allowlist). For every published subpath, a key of `package.json`'s `exports` map but `.` and `./package.json`,
// it lists the names the module exports (re-exports followed through relative specifiers), each with its signature
// (below) and the first sentence of its JSDoc, so an adopter's agent reads one file instead of the kit's sources.
//
//   node packages/kit/scripts/api-index.mjs                write dist/api-index.md
//   node packages/kit/scripts/api-index.mjs --out <file>   write it there instead
//
// The package's `prepack` runs it (after build-testing-e2e.mjs, which empties `dist/`), so the index is built from the
// sources it ships beside and is never committed: no drift to gate, and no generated file for parallel changes to
// conflict on. `pnpm api-index` writes one locally; `tests/tooling/api-index.test.ts` builds one and reads it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = path.join(KIT, 'dist/api-index.md')
const MAX_LINE = 130

/** The compiled subpath the package builds on pack, described from its source. */
/** @type {Record<string, string>} */
const BUILT_FROM = { './dist/testing/e2e.js': './src/testing/e2e.ts' }

/** @type {Map<string, ts.SourceFile>} */
const parsed = new Map()
/** @param {string} file */
function parse(file) {
    let source = parsed.get(file)
    if (!source) {
        const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
        source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, kind)
        parsed.set(file, source)
    }
    return source
}

/** The first sentence of a JSDoc's text, one line, markdown-safe, at most MAX_LINE characters. @param {string} text */
export function firstSentence(text) {
    let flat = text
        .replace(/\{@(?:link|linkcode|linkplain)\s+([^}|\s]+)[^}]*\}/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
    let end = flat.length
    for (const m of flat.matchAll(/[.!?](?=\s|$)/g)) {
        const upto = flat.slice(0, m.index + 1)
        if (/(?:\be\.g|\bi\.e|\betc|\bvs|\bcf)\.$/.test(upto)) continue
        end = m.index + 1
        break
    }
    flat = flat.slice(0, end)
    if (flat.length > MAX_LINE) flat = `${flat.slice(0, MAX_LINE - 3).replace(/\s+\S*$/, '')}...`
    if ((flat.match(/`/g) ?? []).length % 2) flat += '`'
    // Angle brackets are escaped outside code spans only: CommonMark shows a code span's text as written, so an
    // entity there would read `&lt;` and spoil a grep for the real text.
    return flat
        .split('`')
        .map((part, i) => (i % 2 ? part : part.replace(/</g, '&lt;').replace(/>/g, '&gt;')))
        .join('`')
}

// ---------------------------------------------------------------------------------------------------------------------
// SIGNATURES (safeinsights/sssb#1160): what to pass and what comes back, read from the declaration as written (no type
// checker: an inferred return type is left out, never guessed). Printed through TypeScript's printer with comments
// removed, so a member's JSDoc never lands inside a signature, then folded onto one line.
//
// THE BOUND. A signature that fits in SIGNATURE_MAX characters is written in the entry's own line, inside its code span:
// `formatInstant(value: string | number | Date, options: FormatInstantOptions): string`. A longer one is written as the
// name, then one indented line per parameter or member, at most MEMBERS_MAX of them (a line saying how many more were
// left out ends the list), each cut at MEMBER_MAX characters: a union one alternative a line, and any other type that
// has no members and is longer than MEMBER_MAX (a mapped type) a line of its printed text at a time. Each further
// overload is written the same way, under an `overload:` line, at most OVERLOADS_MAX overloads in all. A parameter
// whose type is written inline (a component's props), or is a same-file type the module does not export, is opened
// into its members when the signature is too long for its line. A same-file type the module does not export has no
// entry of its own, so it is shown under each entry that names it: opened into members where an exported type is
// built on it (`AbilityActor` on `PersonActorFields`), and otherwise on a `where` line, whatever the entry's length
// (`where HasHeaders = { readonly headers: Pick<Headers, 'get'> }`, or `where JobContext.db: DbPort` a member a line).
// The MEMBERS_MAX bound holds for a signature's own lines and, apart, for its `where` lines.
// ---------------------------------------------------------------------------------------------------------------------
const SIGNATURE_MAX = 160
const MEMBER_MAX = 200
const MEMBERS_MAX = 100
const OVERLOADS_MAX = 4

const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })

/** A node as the printer lays it out, comments removed. @param {ts.Node} node @param {ts.SourceFile} source */
function printed(node, source) {
    return printer.printNode(ts.EmitHint.Unspecified, node, source)
}

/**
 * A node as code on one line: every line break folded, with the separator or trailing comma before a closing bracket,
 * and `{ }` written `{}`: `{ a: A; b: B }`, `['a', 'b']`. A line break or a `{ }` inside a string, template or regular
 * expression is folded too, which no export of the kit's shows today.
 * @param {ts.Node} node @param {ts.SourceFile} source
 */
function flat(node, source) {
    return printed(node, source)
        .replace(/([[{(])\n\s*/g, (_, open) => (open === '{' ? '{ ' : open))
        .replace(/[;,]?\n\s*([\]})])/g, (_, close) => (close === '}' ? ' }' : close))
        .replace(/\n\s*/g, ' ')
        .replace(/\{ \}/g, '{}')
        .replace(/;$/, '')
}

/** At most `max` characters, cut at a word where it can be. @param {string} text @param {number} max */
function cut(text, max) {
    return text.length <= max ? text : `${text.slice(0, max - 4).replace(/\s+\S*$/, '')} ...`
}

/**
 * A signature: `suffix` follows the name on one line when it fits (`(a: A): R`, ` { a: A }`, ` = A | B`, `: T`);
 * `head` follows it instead when it does not, and `lines` are the parameters or members under it. `where` are the
 * same-file private types it names, shown under the entry when it fits; `whereOpen` those its `lines` did not already
 * open, shown under them when it does not.
 * @typedef {{ suffix: string, head: string, lines: string[], more: number, where: string[], whereOpen: string[] }} Signature
 */

/**
 * @param {string} suffix @param {string} head @param {string[]} lines @param {string[]} [where]
 * @param {string[]} [whereOpen]
 * @returns {Signature}
 */
export function signature(suffix, head, lines, where = [], whereOpen = where) {
    return {
        suffix,
        head,
        lines: lines.slice(0, MEMBERS_MAX).map((l) => cut(l, MEMBER_MAX)),
        more: Math.max(0, lines.length - MEMBERS_MAX),
        where: where.map((l) => cut(l, MEMBER_MAX)),
        whereOpen: whereOpen.map((l) => cut(l, MEMBER_MAX)),
    }
}

/** @type {Map<ts.SourceFile, Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>>} */
const privateTypesCache = new Map()
/**
 * The same-file declarations a signature may open: interfaces and type aliases the module does not export.
 * @param {ts.SourceFile} source
 * @returns {Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>}
 */
function privateTypes(source) {
    let found = privateTypesCache.get(source)
    if (!found) {
        found = new Map()
        for (const st of source.statements)
            if ((ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) && !exported(st))
                found.set(st.name.text, st)
        privateTypesCache.set(source, found)
    }
    return found
}

/** A member's line under `prefix` (`props.`), after its modifiers: `readonly props.url: string`. @param {string} prefix @param {string} text */
function prefixed(prefix, text) {
    const modifiers = /^((?:readonly|static|abstract|public|protected|private) )+/.exec(text)?.[0] ?? ''
    return `${modifiers}${prefix}${text.slice(modifiers.length)}`
}

/**
 * A private interface's member lines, its private bases' members first and any other base said as `extends`.
 * @param {ts.InterfaceDeclaration} decl @param {ts.SourceFile} source @param {string} prefix
 * @returns {string[]}
 */
function interfaceMembers(decl, source, prefix) {
    /** @type {string[]} */
    const lines = []
    for (const base of decl.heritageClauses?.flatMap((h) => h.types) ?? []) {
        const local =
            ts.isIdentifier(base.expression) && !base.typeArguments
                ? privateTypes(source).get(base.expression.text)
                : undefined
        if (local && ts.isInterfaceDeclaration(local)) lines.push(...interfaceMembers(local, source, prefix))
        else lines.push(`${prefix ? `${prefix.slice(0, -1)} ` : ''}extends ${flat(base, source)}`)
    }
    lines.push(...decl.members.map((m) => prefixed(prefix, flat(m, source))))
    return lines
}

/**
 * The member lines a type stands for, one level deep: a type literal's members, a same-file private type's, an
 * intersection's parts; or null when it is anything else (a reference to an exported type, a union, a primitive).
 * @param {ts.TypeNode} type @param {ts.SourceFile} source @param {string} prefix
 * @returns {string[] | null}
 */
function membersOf(type, source, prefix = '') {
    if (ts.isParenthesizedTypeNode(type)) return membersOf(type.type, source, prefix)
    if (ts.isTypeLiteralNode(type)) return type.members.map((m) => prefixed(prefix, flat(m, source)))
    if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments) {
        const local = privateTypes(source).get(type.typeName.text)
        if (local && ts.isInterfaceDeclaration(local)) return interfaceMembers(local, source, prefix)
        if (local && ts.isTypeAliasDeclaration(local)) return membersOf(local.type, source, prefix)
    }
    if (ts.isIntersectionTypeNode(type)) {
        /** @type {string[]} */
        const lines = []
        // A part with no members of its own is said as what the whole is joined with: `props & Pick<…>`.
        const joined = prefix ? `${prefix.slice(0, -1)} & ` : '& '
        for (const part of type.types)
            lines.push(...(membersOf(part, source, prefix) ?? [`${joined}${flat(part, source)}`]))
        return lines
    }
    return null
}

/** A type's printed text, a line at a time, for one too long for a line and with no members. @param {ts.TypeNode} type @param {ts.SourceFile} source */
function printedLines(type, source) {
    return printed(type, source)
        .split('\n')
        .map((l) => l.trimEnd())
        .filter((l) => l.trim())
}

/** The most same-file private types one entry's `where` lines show, and the most lines they take. */
const WHERE_TYPES_MAX = 12

/** The same-file private types a type opens into its members, so a `where` line need not show them. @param {ts.TypeNode} type */
function openedNames(type) {
    if (ts.isParenthesizedTypeNode(type)) return openedNames(type.type)
    if (ts.isIntersectionTypeNode(type)) return type.types.flatMap(openedNames)
    return ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments
        ? [type.typeName.text]
        : []
}

/**
 * `where` lines for the same-file private types `nodes` name and the signature has not opened, and those those types
 * name in turn: each as its declaration on one line (`where AssistantTool { def: LlmToolDef; … }`,
 * `where PatternParams<P extends string> = …`), or its members a line each (`where JobContext.db: DbPort`) when that
 * is too long. At most WHERE_TYPES_MAX types and MEMBERS_MAX lines, then a line saying what was left out.
 * @param {(ts.Node | undefined)[]} nodes @param {ts.SourceFile} source @param {Iterable<string>} opened
 * @returns {string[]}
 */
function whereLines(nodes, source, opened) {
    const skip = new Set(opened)
    /** @type {string[]} */
    const named = []
    /** @param {ts.Node} node */
    const visit = (node) => {
        if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
            const name = node.typeName.text
            if (privateTypes(source).has(name) && !skip.has(name) && !named.includes(name)) named.push(name)
        }
        ts.forEachChild(node, visit)
    }
    for (const node of nodes) if (node) visit(node)
    /** @type {string[]} */
    const lines = []
    // A private type a shown one names is shown too, once: `named` grows as each declaration is visited.
    for (let i = 0; i < named.length && i < WHERE_TYPES_MAX; i++) {
        const name = /** @type {string} */ (named[i])
        const decl = /** @type {ts.InterfaceDeclaration | ts.TypeAliasDeclaration} */ (privateTypes(source).get(name))
        skip.add(name)
        visit(decl)
        // The declaration as written, less its keyword: `HasHeaders { … }`, `Params<P> = …`.
        const one = `where ${flat(decl, source).replace(/^(?:declare )?(?:interface|type) /, '')}`
        const members = ts.isInterfaceDeclaration(decl)
            ? interfaceMembers(decl, source, `${name}.`)
            : membersOf(decl.type, source, `${name}.`)
        if (one.length <= MEMBER_MAX || !members) lines.push(one)
        else lines.push(...members.map((m) => `where ${m}`))
    }
    const shown = lines.slice(0, MEMBERS_MAX)
    const leftTypes = Math.max(0, named.length - WHERE_TYPES_MAX)
    const leftLines = lines.length - shown.length
    if (leftTypes || leftLines)
        shown.push(
            `where ... ${[leftLines && `${leftLines} more lines`, leftTypes && `${leftTypes} more types`].filter(Boolean).join(' and ')}`,
        )
    return shown
}

/** A parameter's name as a signature shows it. @param {ts.ParameterDeclaration} p @param {string} fn */
function paramName(p, fn) {
    const bound = ts.isIdentifier(p.name)
        ? p.name.text
        : ts.isObjectBindingPattern(p.name)
          ? /^[A-Z]/.test(fn)
              ? 'props'
              : 'options'
          : 'tuple'
    return `${p.dotDotDotToken ? '...' : ''}${bound}${p.questionToken || p.initializer ? '?' : ''}`
}

/** A declaration's type parameters as written, or nothing. @param {ts.NodeArray<ts.TypeParameterDeclaration> | undefined} params @param {ts.SourceFile} source */
function genericsOf(params, source) {
    return params?.length ? `<${params.map((t) => flat(t, source)).join(', ')}>` : ''
}

/**
 * A function's signature, from its declaration or its arrow function or function expression.
 * @param {ts.SignatureDeclarationBase} fn @param {ts.SourceFile} source @param {string} name
 * @returns {Signature}
 */
function functionSignature(fn, source, name) {
    const generics = genericsOf(fn.typeParameters, source)
    // An `async` function with no written return type still answers a promise: say so, without a checker to say of what.
    const isAsync = ts.canHaveModifiers(fn) && !!ts.getModifiers(fn)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
    const returns = fn.type ? `: ${flat(fn.type, source)}` : isAsync ? ': Promise<...>' : ''
    const params = fn.parameters.map((p) => ({ p, label: paramName(p, name) }))
    const whole = params.map(({ p, label }) => (p.type ? `${label}: ${flat(p.type, source)}` : label)).join(', ')
    /** @type {string[]} */
    const lines = []
    /** @type {Set<string>} */
    const opened = new Set()
    for (const { p, label } of params) {
        const expanded = p.type ? membersOf(p.type, source, `${label.replace(/\?$/, '')}.`) : null
        if (expanded && p.type) for (const n of openedNames(p.type)) opened.add(n)
        if (expanded) lines.push(...expanded)
        else lines.push(p.type ? `${label}: ${flat(p.type, source)}` : label)
    }
    const named = [...fn.parameters.map((p) => p.type), fn.type]
    return signature(
        `${generics}(${whole})${returns}`,
        `${generics}(${params.map(({ label }) => label).join(', ')})${returns}`,
        lines,
        whereLines(named, source, []),
        whereLines(named, source, opened),
    )
}

/**
 * A type's signature after a name and its generics: ` = T` (an alias) or `: T` (a const's annotation), opened into
 * members, alternatives or printed lines when it is too long for one line.
 * @param {string} lead @param {ts.TypeNode} type @param {ts.SourceFile} source
 * @returns {Signature}
 */
function typeSignature(lead, type, source) {
    const whole = flat(type, source)
    // Members where it has them, alternatives for a union, else the type on one line where it fits one, and its
    // printed lines only past that (a mapped type).
    const members =
        membersOf(type, source) ??
        (ts.isUnionTypeNode(type)
            ? type.types.map((t) => `| ${flat(t, source)}`)
            : whole.length <= MEMBER_MAX
              ? [whole]
              : printedLines(type, source))
    return signature(
        `${lead}${whole}`,
        lead.trimEnd(),
        members,
        whereLines([type], source, []),
        whereLines([type], source, membersOf(type, source) ? openedNames(type) : []),
    )
}

/**
 * The signature of one exported statement, or null where the declaration says nothing a caller needs.
 * @param {ts.Statement} st @param {ts.SourceFile} source @param {string} name
 * @returns {Signature | null}
 */
function signatureOf(st, source, name) {
    if (ts.isFunctionDeclaration(st)) return functionSignature(st, source, name)
    if (ts.isInterfaceDeclaration(st)) {
        const generics = genericsOf(st.typeParameters, source)
        /** @type {string[]} */
        const lines = []
        /** @type {string[]} */
        const shownBases = []
        for (const base of st.heritageClauses?.flatMap((h) => h.types) ?? []) {
            const local =
                ts.isIdentifier(base.expression) && !base.typeArguments
                    ? privateTypes(source).get(base.expression.text)
                    : undefined
            if (local && ts.isInterfaceDeclaration(local)) lines.push(...interfaceMembers(local, source, ''))
            else shownBases.push(flat(base, source))
        }
        lines.push(...st.members.map((m) => flat(m, source)))
        const extendsText = shownBases.length ? ` extends ${shownBases.join(', ')}` : ''
        const body = lines.length ? ` { ${lines.join('; ')} }` : ' {}'
        // The private types its members name; a private base is already opened into its members.
        const bases = (st.heritageClauses ?? []).flatMap((h) => h.types)
        const opened = bases.flatMap((b) =>
            ts.isIdentifier(b.expression) && !b.typeArguments ? [b.expression.text] : [],
        )
        const where = whereLines([...st.members, ...bases], source, opened)
        return signature(`${generics}${extendsText}${body}`, `${generics}${extendsText}`, lines, where)
    }
    if (ts.isTypeAliasDeclaration(st))
        return typeSignature(`${genericsOf(st.typeParameters, source)} = `, st.type, source)
    if (ts.isClassDeclaration(st)) {
        const generics = genericsOf(st.typeParameters, source)
        const heritage = st.heritageClauses?.map((h) => ` ${flat(h, source).trim()}`).join('') ?? ''
        // The constructor a caller can use: a public one, never a private or protected overload.
        const ctor = st.members.find(
            (m) =>
                ts.isConstructorDeclaration(m) &&
                !ts
                    .getModifiers(m)
                    ?.some((x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword),
        )
        const params = ctor && ts.isConstructorDeclaration(ctor) ? functionSignature(ctor, source, name) : null
        const head = `${generics}${heritage}`
        return params
            ? signature(
                  `${head} new${params.suffix}`,
                  `${head} new${params.head}`,
                  params.lines,
                  params.where,
                  params.whereOpen,
              )
            : signature(head, head, [])
    }
    if (ts.isEnumDeclaration(st)) {
        const lines = st.members.map((m) => flat(m, source))
        return signature(` { ${lines.join(', ')} }`, '', lines)
    }
    return null
}

/**
 * The signature of one name a `const` declares: its annotated type (which a function value's own parameters would
 * leave untyped: `const send: SmsChannel = async (message) => …`), else its arrow function's or function expression's,
 * else a short literal value (`['a', 'b'] as const`); null otherwise.
 * @param {ts.VariableDeclaration} d @param {ts.SourceFile} source @param {string} name
 * @returns {Signature | null}
 */
function constSignature(d, source, name) {
    if (d.type) return typeSignature(': ', d.type, source)
    let init = d.initializer
    while (init && (ts.isParenthesizedExpression(init) || ts.isSatisfiesExpression(init))) init = init.expression
    if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)))
        return functionSignature(init, source, name)
    if (init && (ts.isAsExpression(init) || ts.isLiteralExpression(init) || ts.isArrayLiteralExpression(init))) {
        // A value too long for the line is cut at a word, never left out: a type may point at it
        // (`(typeof FRAMEWORK_AUDIT_ACTIONS)[number]`).
        const value = cut(flat(init, source), SIGNATURE_MAX)
        return signature(` = ${value}`, ` = ${value}`, [])
    }
    return null
}

/** A code span for `code`, which may hold backticks. @param {string} code */
function codeSpan(code) {
    const ticks = Math.max(0, ...[...code.matchAll(/`+/g)].map((m) => m[0].length)) + 1
    const fence = '`'.repeat(ticks)
    return ticks > 1 ? `${fence} ${code} ${fence}` : `${fence}${code}${fence}`
}

/**
 * One signature's lines: where it fits, the whole of it on the first line; otherwise its head there and a line per
 * parameter or member beneath, then its `where` lines.
 * @param {string} first the first line's text before the code span @param {string} after after it
 * @param {string} name @param {Signature} sig @param {string} indent
 * @returns {string[]}
 */
function signatureLines(first, after, name, sig, indent) {
    const inline = `${name}${sig.suffix}`
    const fits = inline.length <= SIGNATURE_MAX
    const lines = [`${first}${codeSpan(fits ? inline : `${name}${sig.head}`)}${after}`]
    if (!fits) {
        for (const l of sig.lines) lines.push(`${indent}- ${codeSpan(l)}`)
        if (sig.more) lines.push(`${indent}- ... and ${sig.more} more`)
    }
    for (const w of fits ? sig.where : sig.whereOpen) lines.push(`${indent}- ${codeSpan(w)}`)
    return lines
}

/**
 * An entry's lines: its first signature as `signatureLines` writes it, then each further overload the same way, under
 * an `overload:` line.
 * @param {string} name @param {string} kind @param {string} doc @param {Signature[]} sigs
 * @returns {string[]}
 */
export function entryLines(name, kind, doc, sigs) {
    const tail = ` (${kind})${doc ? `: ${doc}` : ''}`
    const [main, ...others] = sigs
    if (!main) return [`- ${codeSpan(name)}${tail}`]
    const lines = signatureLines('- ', tail, name, main, '  ')
    for (const sig of others.slice(0, OVERLOADS_MAX - 1))
        lines.push(...signatureLines('  - overload: ', '', name, sig, '    '))
    if (others.length > OVERLOADS_MAX - 1)
        lines.push(`  - ... and ${others.length - (OVERLOADS_MAX - 1)} more overloads`)
    return lines
}

/** @param {ts.Node} node */
function docOf(node) {
    const docs = /** @type {{ jsDoc?: ts.JSDoc[] }} */ (node).jsDoc
    const doc = docs?.at(-1)
    const text = doc ? ts.getTextOfJSDocComment(doc.comment) : undefined
    return text ? firstSentence(text) : ''
}

/** The module's own top-of-file JSDoc, when it is not the first export's. @param {ts.SourceFile} source */
function moduleDoc(source) {
    const text = source.text
    const ranges = ts.getLeadingCommentRanges(text, text.startsWith('#!') ? text.indexOf('\n') + 1 : 0) ?? []
    for (const range of ranges) {
        const body = text.slice(range.pos, range.end)
        if (!body.startsWith('/**')) continue
        const first = source.statements[0]
        const between = text.slice(range.end, first ? first.getStart(source) : text.length)
        if (!first || ts.isImportDeclaration(first) || ts.isExpressionStatement(first) || /\n\s*\n/.test(between)) {
            const inner = body
                .replace(/^\/\*\*+/, '')
                .replace(/\*+\/$/, '')
                .split('\n')
                .map((l) => l.replace(/^\s*\*? ?/, ''))
                .join('\n')
            return firstSentence(inner)
        }
        return ''
    }
    return ''
}

/** @param {ts.Node} node */
const exported = (node) =>
    ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
/** @param {ts.Node} node */
const isDefault = (node) =>
    ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)

/** @param {ts.BindingName} name @param {string[]} into */
function bindingNames(name, into) {
    if (ts.isIdentifier(name)) into.push(name.text)
    else for (const el of name.elements) if (ts.isBindingElement(el)) bindingNames(el.name, into)
}

/** @param {string} from @param {string} spec */
function resolveRelative(from, spec) {
    const base = path.resolve(path.dirname(from), spec)
    for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')])
        if (/\.tsx?$/.test(c) && existsSync(c)) return c
    return undefined
}

/**
 * The names a module exports.
 * @typedef {{ name: string, kind: string, doc: string, sigs: Signature[] }} Entry
 * @param {string} file
 * @returns {{ entries: Map<string, Entry>, notes: string[] }}
 */
function exportsOf(file) {
    const done = exportsCache.get(file)
    if (done) return done
    /** @type {Map<string, Entry>} */
    const entries = new Map()
    /** @type {string[]} */
    const notes = []
    // A cycle of re-exports reaches this file again before it is done: it adds nothing the first visit does not.
    if (inProgress.has(file)) return { entries, notes }
    inProgress.add(file)
    const source = parse(file)
    /** Names this module imports from a relative module, by local name. @type {Map<string, { target: string | undefined, name: string, typeOnly: boolean }>} */
    const imports = new Map()
    /** @type {Map<string, { kind: string, doc: string, sigs: Signature[] }>} */
    const locals = new Map()
    /** @param {string} name @param {string} kind @param {string} doc @param {Signature[]} sigs */
    const add = (name, kind, doc, sigs) => {
        const had = entries.get(name)
        if (!had) entries.set(name, { name, kind, doc, sigs: [...sigs] })
        else {
            if (!had.doc && doc) had.doc = doc
            // An overload: each declaration of a function adds its signature. A value and a type of one name, or merged
            // interfaces, keep the first.
            if (had.kind === 'function' && kind === 'function')
                for (const sig of sigs) if (!had.sigs.some((s) => s.suffix === sig.suffix)) had.sigs.push(sig)
        }
    }
    // A function with overloads is shown by its overloads, never by its implementation's signature.
    const overloaded = new Set(
        source.statements.flatMap((st) => (ts.isFunctionDeclaration(st) && st.name && !st.body ? [st.name.text] : [])),
    )
    for (const st of source.statements) {
        if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause) {
            const spec = st.moduleSpecifier.text
            const target = spec.startsWith('.') ? resolveRelative(file, spec) : undefined
            const clauseTypeOnly = st.importClause.isTypeOnly
            const bindings = st.importClause.namedBindings
            if (bindings && ts.isNamedImports(bindings))
                for (const el of bindings.elements)
                    imports.set(el.name.text, {
                        target,
                        name: (el.propertyName ?? el.name).text,
                        typeOnly: clauseTypeOnly || el.isTypeOnly,
                    })
            continue
        }
        /** @type {{ name: string, kind: string, sig?: Signature | null }[]} */
        const declared = []
        if (ts.isFunctionDeclaration(st) && st.name) declared.push({ name: st.name.text, kind: 'function' })
        else if (ts.isClassDeclaration(st) && st.name) declared.push({ name: st.name.text, kind: 'class' })
        else if (ts.isInterfaceDeclaration(st)) declared.push({ name: st.name.text, kind: 'interface' })
        else if (ts.isTypeAliasDeclaration(st)) declared.push({ name: st.name.text, kind: 'type' })
        else if (ts.isEnumDeclaration(st)) declared.push({ name: st.name.text, kind: 'enum' })
        else if (ts.isModuleDeclaration(st) && ts.isIdentifier(st.name))
            declared.push({ name: st.name.text, kind: 'namespace' })
        else if (ts.isVariableStatement(st)) {
            /** @type {string[]} */
            const names = []
            for (const d of st.declarationList.declarations) {
                const before = names.length
                bindingNames(d.name, names)
                // A destructured const has no one signature to show; a plain one has its value's or its type's.
                const sig = ts.isIdentifier(d.name) ? constSignature(d, source, d.name.text) : null
                for (const name of names.slice(before)) declared.push({ name, kind: 'const', sig })
            }
        }
        if (declared.length) {
            const doc = docOf(st)
            for (const d of declared) {
                const implementation = ts.isFunctionDeclaration(st) && !!st.body && overloaded.has(d.name)
                const sig = implementation ? null : d.sig !== undefined ? d.sig : signatureOf(st, source, d.name)
                const sigs = sig ? [sig] : []
                const known = locals.get(d.name)
                if (known) {
                    if (known.kind === 'function' && d.kind === 'function') for (const s of sigs) known.sigs.push(s)
                } else locals.set(d.name, { kind: d.kind, doc, sigs })
                if (exported(st)) add(isDefault(st) ? 'default' : d.name, d.kind, doc, sigs)
            }
        } else if (ts.isExportAssignment(st) && !st.isExportEquals) add('default', 'default', docOf(st), [])
        else if (ts.isExportDeclaration(st)) {
            const spec =
                st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : undefined
            const target = spec?.startsWith('.') ? resolveRelative(file, spec) : undefined
            const inner = target ? exportsOf(target) : undefined
            if (!st.exportClause) {
                if (inner) {
                    for (const e of inner.entries.values()) if (e.name !== 'default') add(e.name, e.kind, e.doc, e.sigs)
                } else notes.push(`re-exports everything from \`${spec}\``)
            } else if (ts.isNamedExports(st.exportClause)) {
                for (const el of st.exportClause.elements) {
                    const local = (el.propertyName ?? el.name).text
                    // A local export of an imported name (`import type { X } from './x'; export type { X }`) is
                    // described from the module it was imported from.
                    const imported = spec ? undefined : imports.get(local)
                    const there = spec
                        ? inner?.entries.get(local)
                        : (locals.get(local) ??
                          (imported?.target ? exportsOf(imported.target).entries.get(imported.name) : undefined))
                    const typeOnly = st.isTypeOnly || el.isTypeOnly || !!imported?.typeOnly
                    const fallback = typeOnly ? 'type' : spec || imported ? 're-export' : 'const'
                    add(el.name.text, there?.kind ?? fallback, there?.doc ?? '', there?.sigs ?? [])
                }
            } else notes.push(`re-exports \`${st.exportClause.name.text}\` as a namespace from \`${spec}\``)
        }
    }
    inProgress.delete(file)
    const result = { entries, notes }
    exportsCache.set(file, result)
    return result
}

/** @type {Map<string, { entries: Map<string, Entry>, notes: string[] }>} */
const exportsCache = new Map()
/** @type {Set<string>} */
const inProgress = new Set()

/** One line of what a non-TypeScript target is. @param {string} target */
function describeData(target) {
    if (target.endsWith('.json')) return 'JSON data file (a message catalog or registry); import it as JSON.'
    if (target.endsWith('.md')) return 'Markdown document, read as text.'
    if (target.endsWith('.css')) return 'Stylesheet.'
    return 'Data file.'
}

/** The whole file's text. */
export function buildIndex() {
    const manifest = JSON.parse(readFileSync(path.join(KIT, 'package.json'), 'utf8'))
    const subpaths = Object.keys(manifest.exports)
        .filter((k) => k !== '.' && k !== './package.json')
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const out = [
        '# @sssb/kit API index',
        '',
        `Generated when \`@sssb/kit\` is packed (its \`scripts/api-index.mjs\`), from the package's \`exports\` map and its JSDoc; do not edit. ${subpaths.length} published subpaths, each a key of \`exports\`, imported as \`@sssb/kit/<subpath>\`; nothing else in the package is surface.`,
        "Each section lists what the module exports, names alphabetically, each with its signature as declared (a function's parameters and return type, an interface's or a type's fields, a component's props) and the first sentence of its JSDoc. A signature too long for one line is written one parameter or member a line beneath the name, at most 100 of them. Search it from the app directory (`grep -n \"notifyMember\" node_modules/@sssb/kit/dist/api-index.md`) before opening a source file, then open the one module named.",
        '',
    ]
    for (const key of subpaths) {
        const given = manifest.exports[key]
        const target = typeof given === 'string' ? given : JSON.stringify(given)
        const built = BUILT_FROM[target]
        const rel = built ?? target
        const file = path.join(KIT, rel)
        out.push(`## \`@sssb/kit/${key.slice(2)}\``, '')
        if (!/\.tsx?$/.test(rel)) {
            out.push(describeData(rel), '')
            continue
        }
        const source = parse(file)
        const head = moduleDoc(source)
        if (built)
            out.push(
                `Built to \`${target.slice(2)}\` when the package is packed; described from \`${built.slice(2)}\`.`,
            )
        if (head) out.push(head)
        if (head || built) out.push('')
        const { entries, notes } = exportsOf(file)
        const names = [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        for (const e of names) out.push(...entryLines(e.name, e.kind, e.doc, e.sigs))
        for (const n of notes) out.push(`- ${n}`)
        if (!names.length && !notes.length) out.push('Exports nothing by name (a side-effect or type-only module).')
        out.push('')
    }
    return `${out.join('\n').trimEnd()}\n`
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const at = process.argv.indexOf('--out')
    const out = at === -1 ? DEFAULT_OUT : path.resolve(process.argv[at + 1] ?? '')
    if (at !== -1 && !process.argv[at + 1]) {
        process.stderr.write('usage: api-index.mjs [--out <file>]\n')
        process.exit(2)
    }
    const next = buildIndex()
    mkdirSync(path.dirname(out), { recursive: true })
    writeFileSync(out, next)
    process.stdout.write(`wrote ${path.relative(process.cwd(), out)} (${next.length} bytes)\n`)
}
