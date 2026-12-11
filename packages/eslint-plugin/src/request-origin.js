// THE REQUEST'S OWN URL, followed from where it is made to where it is sent on: the URL half of
// sssb/no-raw-request-origin (./rules.js; the header half is ./patterns.js's visitorHeaderSelector). Behind SssbApp,
// `request.url` and `nextUrl` name the server's own bind address and port, never the visitor's host, so an absolute
// URL built on them is wrong wherever a visitor or a third party sees it. Its path and search parameters are right.
//
// A selector cannot follow a variable or a TypeScript wrapper, so this is a visitor over the scope manager's references
// (safeinsights/sssb#242). It starts from a SOURCE on the REQUEST: an object named like one (`req`, `request`,
// `nextRequest`, `_req`, `ctx.request`), or the first parameter of a route handler the file exports (`export function
// POST(r)`). Another object's `.url` or `.nextUrl` (a webhook's, a form field's, a router's `state.nextUrl`) is someone
// else's URL, and never a source.
// - the request's whole URL: a one-argument `new URL(<req>.url)` or `new URL(<req>.nextUrl)`, `<req>.nextUrl`, and
//   `<req>.nextUrl.clone()`, Next's idiom for a redirect with a new path;
// - `<req>.url`, the same URL as a string;
// - `new URL(path, <the request's URL>)`, an absolute URL on the server's own host.
// What it reports (a SINK), through `!`, `as`, `satisfies`, `<T>`, `?.` and parentheses on either side, and through any
// chain of `const` aliases (or a `let`/`var` never written again):
// - a `redirect`, `rewrite` or `permanentRedirect` (by member or by name) handed it, or a string of it, as its first
//   argument, except in the app's proxy (PROXY_FILE), where Next relativizes a same-origin Location however it was
//   built (`next/dist/server/web/adapter.js`); a route handler's sends the visitor to the server's bind address;
// - a string of the whole URL: `String(u)`, `u.toString()`, `u.toJSON()`, `${u}`, `u + ''` (a `+` with a string literal
//   or template on the other side), `u.href`; but not one handed straight to `console.*`, a log line no visitor follows;
// - its `origin`, `host`, `hostname`, `protocol` or `port`, read by member or destructuring;
// - `new URL(path, u)`, and `baseUrl: u` (or `baseUrl: request.url`), the argument SSSB's `sendOrgInvite` and
//   `applyDemoPreset` take.
// `new URL(path, <the request's URL>)` (on the URL or the string, directly or through an alias) is reported where it is
// made, except in the proxy, where only a string of it, its origin or a `baseUrl` of it is: a proxy builds its
// redirects that way, and hands them to a redirect, a helper of its own or a variable reassigned on a branch.
// Not reported: the string `request.url` anywhere but a redirect, `new URL(path, it)` or `baseUrl` (a log line, nearly
// always), a whole URL's path and search parameters, read or written, and a whole URL handed to anything else (a
// function of the app's own, a `fetch`, `JSON.stringify`). Still uncaught, as any alias the rule cannot see: a whole URL
// returned, stored in an object, an array or a class field, a default parameter, a variable reassigned (`let u = ...;
// u = ...`) or first assigned outside its declaration, a destructured `nextUrl`, a copy (`new URL(u)`), a computed
// member (`u['origin']`), and a request under another name (`incoming.url`) outside a route handler's parameters.
import { PROXY_FILE, visitorHeaderPattern } from './patterns.js'

const REQUEST_NAMED = /^_?(req|request|nextRequest)$/i
const REQUEST_MEMBER = /^(req|request)$/
const ROUTE_VERB = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/
const REDIRECT_NAME = /^(redirect|rewrite|permanentRedirect)$/
const ORIGIN_PART = /^(origin|host|hostname|protocol|port)$/
const PATH_PART = /^(pathname|search|searchParams|hash)$/
const BAD_ANYWHERE = new Set(['string', 'origin', 'baseUrl'])
const WRAPPERS = new Set([
    'TSNonNullExpression',
    'TSAsExpression',
    'TSSatisfiesExpression',
    'TSTypeAssertion',
    'ChainExpression',
    'ParenthesizedExpression',
])

const unwrap = (node) => {
    while (node && WRAPPERS.has(node.type)) node = node.expression
    return node
}
/** The outermost wrapper around `node`, the node its real parent holds. */
const outermost = (node) => {
    while (node.parent && WRAPPERS.has(node.parent.type) && node.parent.expression === node) node = node.parent
    return node
}
const keyName = (node) =>
    node.computed ? undefined : node.key?.type === 'Identifier' ? node.key.name : node.key?.value
const memberName = (node) =>
    node?.type === 'MemberExpression' && !node.computed && node.property.type !== 'PrivateIdentifier'
        ? node.property.name
        : undefined
/** `new URL(…)`, `new globalThis.URL(…)`, `new window.URL(…)` or `new self.URL(…)`. */
const isUrlConstructor = (node) => {
    if (node?.type !== 'NewExpression') return false
    const callee = unwrap(node.callee)
    if (callee?.type === 'Identifier') return callee.name === 'URL'
    const of = unwrap(callee?.object)
    return memberName(callee) === 'URL' && of?.type === 'Identifier' && /^(globalThis|window|self)$/.test(of.name)
}
const isRedirectCallee = (callee) => {
    const target = unwrap(callee)
    return REDIRECT_NAME.test(target?.type === 'Identifier' ? target.name : (memberName(target) ?? ''))
}
const isConsoleCall = (call) => {
    const of = unwrap(unwrap(call.callee)?.object)
    return of?.type === 'Identifier' && of.name === 'console'
}
const isStringLiteral = (node) =>
    (node?.type === 'Literal' && typeof node.value === 'string') || node?.type === 'TemplateLiteral'

/** Whether `fn` is a function the file exports under an HTTP verb's name: a route handler Next hands the request. */
const isExportedRouteHandler = (fn) => {
    if (fn.type === 'FunctionDeclaration') {
        return fn.parent?.type === 'ExportNamedDeclaration' && ROUTE_VERB.test(fn.id?.name ?? '')
    }
    const declarator = outermost(fn).parent
    return (
        declarator?.type === 'VariableDeclarator' &&
        declarator.init === outermost(fn) &&
        declarator.id.type === 'Identifier' &&
        ROUTE_VERB.test(declarator.id.name) &&
        declarator.parent?.parent?.type === 'ExportNamedDeclaration'
    )
}

/**
 * The URL half of sssb/no-raw-request-origin: visitors that report with messageId `origin`.
 * @param {import('eslint').Rule.RuleContext} context
 */
export function requestUrlVisitors(context) {
    const inProxy = PROXY_FILE.test(context.filename)
    const { sourceCode } = context

    /** Whether `node` is the request: named like it, or by any name a route handler's one parameter it was handed. */
    const isRequest = (node) => {
        const target = unwrap(node)
        if (target?.type === 'MemberExpression') return REQUEST_MEMBER.test(memberName(target) ?? '')
        if (target?.type !== 'Identifier') return false
        if (REQUEST_NAMED.test(target.name)) return true
        for (let scope = sourceCode.getScope(target); scope; scope = scope.upper) {
            const variable = scope.set.get(target.name)
            if (!variable) continue
            const [def] = variable.defs
            return (
                variable.defs.length === 1 &&
                def.type === 'Parameter' &&
                def.node.params[0] === def.name &&
                isExportedRouteHandler(def.node)
            )
        }
        return false
    }
    /** `<req>.url`, the request's URL as a string. */
    const isRequestUrlString = (node) => {
        const target = unwrap(node)
        return memberName(target) === 'url' && isRequest(target.object)
    }
    /** The one declarator a `const`/`let` named by `id` is bound by, or undefined. */
    const declaratorOf = (id) => {
        for (let scope = sourceCode.getScope(id); scope; scope = scope.upper) {
            const variable = scope.set.get(id.name)
            if (!variable) continue
            const [def] = variable.defs
            return variable.defs.length === 1 && def.type === 'Variable' ? def.node : undefined
        }
        return undefined
    }
    /** `<req>.nextUrl`, or a `nextUrl` destructured from the request (`const { nextUrl } = request`). */
    const isRequestNextUrl = (node) => {
        const target = unwrap(node)
        if (target?.type === 'Identifier' && target.name === 'nextUrl') {
            const declarator = declaratorOf(target)
            return (
                declarator?.id.type === 'ObjectPattern' &&
                declarator.id.properties.some(
                    (p) =>
                        p.type === 'Property' &&
                        keyName(p) === 'nextUrl' &&
                        unwrap(p.value) === p.value &&
                        p.value.name === 'nextUrl',
                ) &&
                isRequest(declarator.init)
            )
        }
        return memberName(target) === 'nextUrl' && isRequest(target.object)
    }
    /** Whether `node` is the request's whole URL, as a URL. */
    const isWholeUrl = (node) => {
        const target = unwrap(node)
        if (isRequestNextUrl(target)) return true
        if (isUrlConstructor(target) && target.arguments.length === 1) {
            return isRequestUrlString(target.arguments[0]) || isRequestNextUrl(target.arguments[0])
        }
        if (target?.type === 'CallExpression' && target.arguments.length === 0) {
            const callee = unwrap(target.callee)
            return memberName(callee) === 'clone' && isRequestNextUrl(callee.object)
        }
        return false
    }
    /** `new URL(path, <the request's URL>)`, on the URL or its string. */
    const isUrlOnRequest = (node) =>
        isUrlConstructor(node) &&
        node.arguments.length === 2 &&
        (isRequestUrlString(node.arguments[1]) || isWholeUrl(node.arguments[1]))

    /** The identifiers that read a declarator's variable; `[undefined]` when it is written again after its initial value. */
    const referencesOf = (declarator) => {
        const [variable] = sourceCode.getDeclaredVariables(declarator)
        if (!variable || variable.references.some((ref) => ref.isWrite() && !ref.init)) return [undefined]
        return variable.references.filter((ref) => !ref.init && ref.isRead()).map((ref) => ref.identifier)
    }

    /**
     * Where the value at `node` goes, as a list of `{ kind, node }`: `redirect` (a redirect's first argument, directly or
     * as a string), `string`, `origin`, `base` (the base of a `new URL(path, it)`), `baseUrl`, `path` (its path or search
     * parameters, read or written), `log` or `unknown`. A variable's initial value is followed to each of its references,
     * each declarator once (`visited`), so no chain of aliases is walked twice.
     */
    const sinksOf = (node, visited = new Set()) => {
        const top = outermost(node)
        const parent = top.parent
        const unknown = [{ kind: 'unknown', node: top }]
        const stringOf = (stringNode) => {
            const at = outermost(stringNode)
            const call = at.parent
            if (call?.type !== 'CallExpression' || !call.arguments.includes(at))
                return [{ kind: 'string', node: stringNode }]
            if (isConsoleCall(call)) return [{ kind: 'log', node: stringNode }]
            return call.arguments[0] === at && isRedirectCallee(call.callee)
                ? [{ kind: 'redirect', node: call }]
                : [{ kind: 'string', node: stringNode }]
        }
        switch (parent?.type) {
            case 'CallExpression':
                if (parent.arguments[0] !== top) return unknown
                if (isRedirectCallee(parent.callee)) return [{ kind: 'redirect', node: parent }]
                if (
                    parent.callee.type === 'Identifier' &&
                    parent.callee.name === 'String' &&
                    parent.arguments.length === 1
                ) {
                    return stringOf(parent)
                }
                return unknown
            case 'MemberExpression': {
                if (parent.object !== top) return unknown
                const name = memberName(parent)
                const use = parent.parent
                const written =
                    (use.type === 'AssignmentExpression' && use.left === parent) ||
                    (use.type === 'UpdateExpression' && use.argument === parent) ||
                    (use.type === 'UnaryExpression' && use.operator === 'delete')
                if (name === 'toString' || name === 'toJSON') {
                    return use.type === 'CallExpression' && use.callee === parent ? stringOf(use) : unknown
                }
                if (written || PATH_PART.test(name ?? '')) return [{ kind: 'path', node: parent }]
                if (name === 'href') return stringOf(parent)
                if (ORIGIN_PART.test(name ?? '')) return [{ kind: 'origin', node: parent }]
                return unknown
            }
            case 'TemplateLiteral':
                return stringOf(parent)
            case 'BinaryExpression': {
                const other = parent.left === top ? parent.right : parent.left
                return parent.operator === '+' && isStringLiteral(unwrap(other)) ? stringOf(parent) : unknown
            }
            case 'NewExpression':
                return isUrlConstructor(parent) && parent.arguments.length === 2 && parent.arguments[1] === top
                    ? [{ kind: 'base', node: parent }]
                    : unknown
            case 'Property':
                return parent.value === top &&
                    parent.parent.type === 'ObjectExpression' &&
                    keyName(parent) === 'baseUrl'
                    ? [{ kind: 'baseUrl', node: parent }]
                    : unknown
            case 'VariableDeclarator':
                if (parent.init !== top) return unknown
                if (parent.id.type === 'ObjectPattern') {
                    return parent.id.properties.map((property) => {
                        const key = property.type === 'Property' ? keyName(property) : undefined
                        if (ORIGIN_PART.test(key ?? '') || key === 'href') return { kind: 'origin', node: property }
                        if (PATH_PART.test(key ?? '')) return { kind: 'path', node: property }
                        return { kind: 'unknown', node: property }
                    })
                }
                if (parent.id.type !== 'Identifier' || visited.has(parent)) return unknown
                visited.add(parent)
                return referencesOf(parent).flatMap((id) => (id ? sinksOf(id, visited) : unknown))
            default:
                return unknown
        }
    }

    const seen = new Set()
    const report = (node) => {
        if (seen.has(node)) return
        seen.add(node)
        context.report({ node, messageId: 'origin' })
    }
    /** `new URL(path, <the request's URL>)`, made directly or on an alias of the URL or its string. */
    const urlOnRequest = (node) => {
        if (!inProxy || sinksOf(node).some(({ kind }) => BAD_ANYWHERE.has(kind))) report(node)
    }
    /** What a source's sinks report; `whole` for the whole URL, false for its string. */
    const judgeSinks = (node, whole) => {
        for (const sink of sinksOf(node)) {
            if (sink.kind === 'redirect' ? !inProxy : whole ? BAD_ANYWHERE.has(sink.kind) : sink.kind === 'baseUrl') {
                report(sink.node)
            } else if (sink.kind === 'base' && sink.node.arguments[1] !== outermost(node)) {
                // A `new URL(path, <the URL>)` made directly is its own source; one made on an alias is not.
                urlOnRequest(sink.node)
            }
        }
    }
    // THE HEADERS UNDER ANOTHER NAME (the header half's selector knows `<x>.headers`, `headers()` and a name that says
    // header): a variable bound to `headers()`, `await headers()` or the request's `headers`, read for a header that
    // names the visitor (`const h = await headers(); h.get('host')`).
    const isHeadersHolder = (id) => {
        if (id?.type !== 'Identifier' || /header/i.test(id.name)) return false
        const declarator = declaratorOf(id)
        if (declarator?.id.type !== 'Identifier' || declarator.parent?.kind !== 'const') return false
        let init = unwrap(declarator.init)
        if (init?.type === 'AwaitExpression') init = unwrap(init.argument)
        if (init?.type === 'CallExpression') return init.callee.type === 'Identifier' && init.callee.name === 'headers'
        return memberName(init) === 'headers' && isRequest(init.object)
    }
    const headerName = (node) => {
        const value =
            node?.type === 'Literal'
                ? node.value
                : node?.type === 'TemplateLiteral' && node.expressions.length === 0
                  ? node.quasis[0].value.cooked
                  : undefined
        return typeof value === 'string' && visitorHeaderPattern.test(value)
    }
    return {
        'CallExpression[callee.type="MemberExpression"]'(node) {
            const name = memberName(node.callee)
            if (
                /^(get|has|getAll)$/.test(name ?? '') &&
                isHeadersHolder(unwrap(node.callee.object)) &&
                headerName(node.arguments[0])
            ) {
                context.report({ node, messageId: 'header' })
            }
        },
        'MemberExpression[computed=true]'(node) {
            if (isHeadersHolder(unwrap(node.object)) && headerName(node.property)) {
                context.report({ node, messageId: 'header' })
            }
        },
        MemberExpression(node) {
            if (isRequestUrlString(node)) judgeSinks(node, false)
            else if (isWholeUrl(node)) judgeSinks(node, true)
        },
        NewExpression(node) {
            if (isUrlOnRequest(node)) urlOnRequest(node)
            else if (isWholeUrl(node)) judgeSinks(node, true)
        },
        CallExpression(node) {
            if (isWholeUrl(node)) judgeSinks(node, true)
        },
    }
}
