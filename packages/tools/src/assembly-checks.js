// @ts-check
// Checks over a synthesized CloudFormation assembly: pure functions over the template's `Resources` and over
// the Lambda bundles staged on disk, so an adopter whose infra does not use SSSB's construct can run them on
// their own assembly. This package never imports `@sssb/kit` and has no dependency on aws-cdk-lib.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/** @typedef {import('./assembly-checks.d.ts').Resources} Resources */
/** @typedef {import('./assembly-checks.d.ts').Resource} Resource */
/** @typedef {{ Effect?: unknown, Action?: unknown, NotAction?: unknown, Resource?: unknown }} Statement */

/**
 * The code staged for each Lambda whose asset has an `index.mjs` or `index.js`, keyed by logical id. For
 * a NodejsFunction that is what esbuild produced during the synth, with the tsconfig the stack passed, not a
 * re-creation of it. CDK's own provider handler ships a ready-made `index.js`, and is read like any other. A
 * placeholder asset with neither is left out.
 * @type {import('./assembly-checks.d.ts').lambdaBundles}
 */
export function lambdaBundles(resources, assemblyDir) {
    /** @type {Map<string, string>} */
    const found = new Map()
    for (const [id, r] of Object.entries(resources)) {
        if (r.Type !== 'AWS::Lambda::Function') continue
        const key = /** @type {{ S3Key?: unknown } | undefined} */ (r.Properties?.Code)?.S3Key
        if (typeof key !== 'string') continue
        const staged = path.join(assemblyDir, `asset.${key.replace(/\.zip$/, '')}`)
        const entry = ['index.mjs', 'index.js'].map((file) => path.join(staged, file)).find((file) => existsSync(file))
        if (entry) found.set(id, readFileSync(entry, 'utf8'))
    }
    return found
}

/** @type {import('./assembly-checks.d.ts').lambdaFunction} */
export function lambdaFunction(resources, namePrefix) {
    const found = Object.entries(resources).find(
        ([id, r]) => r.Type === 'AWS::Lambda::Function' && id.startsWith(namePrefix) && !id.includes('Provider'),
    )
    if (!found) throw new Error(`no ${namePrefix} function in the synthesized stack`)
    const props = found[1].Properties ?? {}
    const variables = /** @type {{ Variables?: Record<string, unknown> } | undefined} */ (props.Environment)?.Variables
    return { id: found[0], inVpc: props.VpcConfig !== undefined, env: variables ?? {} }
}

/**
 * Requiring the path comments makes the check fail CLOSED: a minified bundle carries no such comments, and
 * so fails here instead of passing every check that reads them.
 * @type {import('./assembly-checks.d.ts').migratorBundleProblems}
 */
export function migratorBundleProblems({ code, sources, migrations }) {
    if (code === undefined) return ['the migrator is not bundled by this synth']
    /** @type {string[]} */
    const problems = []
    if (code.includes('test-fixture')) problems.push('the migrator’s bundle holds code from a test-fixture directory')
    for (const source of sources) {
        if (!code.includes(`// ${source}\n`)) {
            problems.push(`the migrator's bundle names ${source} (an unminified bundle, built from the app's seam)`)
        }
    }
    for (const name of migrations) {
        if (!code.includes(`"${name}"`)) problems.push(`the migrator's bundle carries the app's migration ${name}`)
    }
    return problems
}

/**
 * The server must come up in `real` mode and carry no switch that turns on simulated or e2e behaviour. The
 * absence of the other two is judged by presence, not value: `DEMO_MODE: 'false'` is still a switch a later
 * change could flip.
 * @type {import('./assembly-checks.d.ts').failClosedEnvironmentProblems}
 */
export function failClosedEnvironmentProblems(env) {
    /** @type {string[]} */
    const problems = []
    if (env.APP_MODE !== 'real') problems.push(`APP_MODE is ${JSON.stringify(env.APP_MODE)}, not 'real'`)
    for (const name of ['DEMO_MODE', 'E2E_BUILD']) {
        if (name in env) problems.push(`${name} is set in the final environment`)
    }
    return problems
}

// THE IAM TYPES THE CHECKS READ, and the ones that grant nothing. A grant is read from a policy resource's own
// document (a policy, a managed policy, a role's, user's or group's policy), from a principal's inline policies, and,
// for an AWS-managed policy a principal attaches, judged by name (unreadablePolicies). Any other `AWS::IAM::*` type
// fails closed (unreadTypes): one this file does not know could carry a grant it cannot see.
const POLICY_TYPES = new Set([
    'AWS::IAM::Policy',
    'AWS::IAM::ManagedPolicy',
    'AWS::IAM::RolePolicy',
    'AWS::IAM::UserPolicy',
    'AWS::IAM::GroupPolicy',
])
const PRINCIPAL_TYPES = new Set(['AWS::IAM::Role', 'AWS::IAM::User', 'AWS::IAM::Group'])
// Each grants nothing of its own: a role's carrier for EC2, identity providers, a service-linked role (whose policy
// is the service's, fixed by AWS), credentials and certificates, and a user put in a group (the group's grants are
// read where the group is).
const GRANTS_NOTHING = new Set([
    'AWS::IAM::InstanceProfile',
    'AWS::IAM::OIDCProvider',
    'AWS::IAM::SAMLProvider',
    'AWS::IAM::ServiceLinkedRole',
    'AWS::IAM::ServerCertificate',
    'AWS::IAM::VirtualMFADevice',
    'AWS::IAM::AccessKey',
    'AWS::IAM::UserToGroupAddition',
])

/**
 * The permission documents a resource carries: a policy resource's own, or a role's, user's or group's inline ones.
 * @param {Resource} resource
 * @returns {unknown[]}
 */
function policyDocuments(resource) {
    if (POLICY_TYPES.has(resource.Type)) return [resource.Properties?.PolicyDocument]
    if (PRINCIPAL_TYPES.has(resource.Type)) {
        const inline = /** @type {{ PolicyDocument?: unknown }[] | undefined} */ (resource.Properties?.Policies) ?? []
        return inline.map((policy) => policy.PolicyDocument)
    }
    return []
}

/**
 * Each `AWS::IAM::*` resource of a type the checks neither read nor know to grant nothing, as `<id> (<type>)`.
 * @param {Resources} all
 * @returns {string[]}
 */
function unreadTypes(all) {
    return Object.entries(all)
        .filter(
            ([, r]) =>
                r.Type.startsWith('AWS::IAM::') &&
                !POLICY_TYPES.has(r.Type) &&
                !PRINCIPAL_TYPES.has(r.Type) &&
                !GRANTS_NOTHING.has(r.Type),
        )
        .map(([id, r]) => `${id} (${r.Type})`)
}

/**
 * Whether an IAM action pattern can name one of `service`'s actions. IAM matches `*` and `?` anywhere in
 * an action, so `*`, `rds-data:*` and `rds*:Execute*` all reach `rds-data:ExecuteStatement`.
 * @param {string} action
 * @param {string} service
 */
function reaches(action, service) {
    const prefix = action.includes(':') ? action.slice(0, action.indexOf(':')) : action
    const pattern = prefix
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')
    return new RegExp(`^${pattern}$`, 'i').test(service)
}

/**
 * Every Allow statement in the stack's IAM policy resources and its roles', users' and groups' inline policies that can
 * grant one of `service`'s actions (`rds-data`, `secretsmanager`): by naming one, by a wildcard that
 * reaches one (`*` reaches every service), or by `NotAction`, which grants everything it does not name.
 * Roles' trust policies grant nothing and are not read.
 * @param {Resources} all
 * @param {string} service
 * @returns {Statement[]}
 */
function grantsOf(all, service) {
    return placedGrantsOf(all, service).map(({ statement }) => statement)
}

/**
 * `grantsOf`, with the logical id of the resource each statement sits in.
 * @param {Resources} all
 * @param {string} service
 * @returns {{ holder: string, statement: Statement }[]}
 */
function placedGrantsOf(all, service) {
    return Object.entries(all)
        .flatMap(([holder, resource]) => policyDocuments(resource).map((document) => ({ holder, document })))
        .flatMap(({ holder, document }) =>
            /** @type {Statement[]} */ (
                /** @type {{ Statement?: unknown[] } | undefined} */ (document)?.Statement ?? []
            ).map((statement) => ({ holder, statement })),
        )
        .filter(({ statement: s }) => s.Effect !== 'Deny')
        .filter(({ statement: s }) => {
            if (s.NotAction !== undefined) return true
            const actions = Array.isArray(s.Action) ? s.Action : [s.Action]
            return actions.some((action) => typeof action === 'string' && reaches(action, service))
        })
}

/**
 * The AWS-managed policies a role may attach: the check cannot read their contents, so it allows only the
 * two Lambda execution policies CDK attaches (logs, and network interfaces on `pg`), which grant neither
 * service. A managed policy defined in the stack is read like any other (grantsOf).
 */
const KNOWN_AWS_POLICIES = ['service-role/AWSLambdaBasicExecutionRole', 'service-role/AWSLambdaVPCAccessExecutionRole']

/**
 * @param {Resources} all
 * @returns {string[]}
 */
function unreadablePolicies(all) {
    const inStack = new Set(
        Object.entries(all)
            .filter(([, r]) => r.Type === 'AWS::IAM::ManagedPolicy')
            .map(([id]) => id),
    )
    return Object.entries(all)
        .filter(([, r]) => PRINCIPAL_TYPES.has(r.Type))
        .flatMap(([id, r]) =>
            /** @type {unknown[] | undefined} */ (r.Properties?.ManagedPolicyArns ?? [])
                .filter((arn) => {
                    const text = JSON.stringify(arn)
                    const ref = /** @type {{ Ref?: string }} */ (arn).Ref
                    if (ref !== undefined && inStack.has(ref)) return false
                    return !KNOWN_AWS_POLICIES.some((name) =>
                        new RegExp(`:iam::aws:policy/${name}"[\\]}]*$`).test(text),
                    )
                })
                .map((arn) => `${id}: ${JSON.stringify(arn)}`),
        )
}

/**
 * The cluster's own secret: the attachment CDK makes for the cluster, and the secret it attaches.
 * @param {Resources} all
 * @param {string} clusterId
 * @returns {string[]}
 */
function databaseSecretIds(all, clusterId) {
    return Object.entries(all)
        .filter(
            ([, r]) =>
                r.Type === 'AWS::SecretsManager::SecretTargetAttachment' &&
                JSON.stringify(r.Properties?.TargetId) === JSON.stringify({ Ref: clusterId }),
        )
        .flatMap(([id, r]) => {
            const secret = /** @type {{ Ref?: string } | undefined} */ (r.Properties?.SecretId)?.Ref
            return secret ? [id, secret] : [id]
        })
}

/**
 * The roles the stack's Lambda functions run as, by logical id: the only principals a resource policy on the cluster's
 * secret may name (the server's and the migrator's are among them).
 * @param {Resources} all
 * @returns {Set<string>}
 */
function functionRoles(all) {
    return new Set(
        Object.values(all)
            .filter((r) => r.Type === 'AWS::Lambda::Function')
            .map((r) => roleOf(all, r))
            .filter((id) => id !== undefined),
    )
}

/**
 * The role a Lambda function runs as, by logical id, when it is exactly `{ Fn::GetAtt: [<role>, Arn] }` and that is an
 * `AWS::IAM::Role` of the stack.
 * @param {Resources} all
 * @param {Resource} fn
 * @returns {string | undefined}
 */
function roleOf(all, fn) {
    const att = /** @type {{ 'Fn::GetAtt'?: unknown[] } | undefined} */ (fn.Properties?.Role)?.['Fn::GetAtt']
    if (!Array.isArray(att) || att.length !== 2 || att[1] !== 'Arn' || typeof att[0] !== 'string') return undefined
    return all[att[0]]?.Type === 'AWS::IAM::Role' ? att[0] : undefined
}

/**
 * Each resource policy on the cluster's secret that lets in a principal other than a role one of the stack's own
 * functions runs as, as `<id>`. A resource policy grants with no IAM resource at all (`Principal: "*"` and
 * `GetSecretValue` is the secret for anyone), so it is read here. Fails closed: a policy whose secret is not a `Ref` to
 * another secret of the stack counts as on the cluster's, and a principal that is not exactly
 * `{ AWS: { Fn::GetAtt: [<role>, Arn] } }` (or a list of those), a `NotPrincipal`, or a document the check cannot
 * read, is a problem.
 * @param {Resources} all
 * @param {readonly string[]} secretIds
 * @returns {string[]}
 */
function secretResourcePolicies(all, secretIds) {
    const roles = functionRoles(all)
    /** @param {unknown} principal */
    const isOwnRole = (principal) => {
        if (principal === null || typeof principal !== 'object' || Object.keys(principal).length !== 1) return false
        const att = /** @type {{ 'Fn::GetAtt'?: unknown[] }} */ (principal)['Fn::GetAtt']
        return (
            Array.isArray(att) &&
            att.length === 2 &&
            att[1] === 'Arn' &&
            typeof att[0] === 'string' &&
            roles.has(att[0])
        )
    }
    /** @param {unknown} principal */
    const onlyOwnRoles = (principal) => {
        if (principal === null || typeof principal !== 'object' || Array.isArray(principal)) return false
        const keys = Object.keys(principal)
        if (keys.length !== 1 || keys[0] !== 'AWS') return false
        const aws = /** @type {{ AWS: unknown }} */ (principal).AWS
        const list = Array.isArray(aws) ? aws : [aws]
        return list.length > 0 && list.every(isOwnRole)
    }
    return Object.entries(all)
        .filter(([, r]) => r.Type === 'AWS::SecretsManager::ResourcePolicy')
        .filter(([, r]) => {
            const ref = /** @type {{ Ref?: unknown } | undefined} */ (r.Properties?.SecretId)?.Ref
            const another =
                typeof ref === 'string' && !secretIds.includes(ref) && all[ref]?.Type === 'AWS::SecretsManager::Secret'
            return !another
        })
        .filter(([, r]) => {
            const statements = /** @type {{ Statement?: unknown } | undefined} */ (r.Properties?.ResourcePolicy)
                ?.Statement
            if (!Array.isArray(statements)) return true
            return statements.some((statement) => {
                const st = /** @type {Statement & { Principal?: unknown, NotPrincipal?: unknown }} */ (statement)
                if (st.Effect === 'Deny') return false
                return st.NotPrincipal !== undefined || !onlyOwnRoles(st.Principal)
            })
        })
        .map(([id]) => id)
}

/**
 * Whether every resource `statement` grants refers to one of `ids`, and none is a wildcard (`*` or `?`, which IAM
 * matches anywhere in a resource).
 * @param {Statement} statement
 * @param {readonly string[]} ids
 */
function namesOnly(statement, ids) {
    const granted = Array.isArray(statement.Resource) ? statement.Resource : [statement.Resource ?? '*']
    return granted.every((resource) => {
        const text = JSON.stringify(resource)
        return !/[*?]/.test(text) && ids.some((id) => text.includes(`"Ref":"${id}"`))
    })
}

/**
 * The template's database cluster, by logical id. Throws when there is none: every check that reasons about
 * "the cluster's own" anything is meaningless without one.
 * @param {Resources} all
 * @returns {[string, Resource]}
 */
function clusterOf(all) {
    const found = Object.entries(all).find(([, r]) => r.Type === 'AWS::RDS::DBCluster')
    if (!found) throw new Error('no AWS::RDS::DBCluster in the synthesized stack')
    return found
}

/** The actions a grant on the erasure log's key may hold: CDK's `grantRead`, and nothing that writes it. */
const ERASURE_LOG_KEY_READ = ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret']

/**
 * The resource types known NOT to run code as a role, which may name the server's role without running as it: a
 * resource policy that lets the role in (a bucket's, a topic's, a queue's, a KMS key's, a secret's, which this file
 * judges for the cluster's secret and the key itself), an alarm, a dashboard or a log group that names it, and the IAM
 * policies themselves (`POLICY_TYPES`), whose grants `placedGrantsOf` reads. Every other type is scanned, all its
 * properties (`serverOf`): one this check has never heard of that names the role is refused, since it may run as it.
 * The template's `Outputs` are not resources, and are not read.
 */
const RUNS_NO_CODE = new Set([
    'AWS::S3::BucketPolicy',
    'AWS::SNS::TopicPolicy',
    'AWS::SQS::QueuePolicy',
    'AWS::KMS::Key',
    'AWS::SecretsManager::ResourcePolicy',
    'AWS::CloudWatch::Alarm',
    'AWS::CloudWatch::Dashboard',
    'AWS::Logs::LogGroup',
    ...POLICY_TYPES,
])

/** What `SssbApp` sets on its server alone (and `@sssb/kit` reads there): the server names it beside the key. */
const SERVER_MARKER = 'SSSB_EDGE'

/**
 * A Lambda function's environment variables, where it has any.
 * @param {Resource} fn
 * @returns {Record<string, unknown> | undefined}
 */
function variablesOf(fn) {
    return /** @type {{ Variables?: Record<string, unknown> } | undefined} */ (fn.Properties?.Environment)?.Variables
}

/**
 * Whether `value` (a resource's properties) names the role `roleId`: by its logical id, as a token (`Ref`,
 * `Fn::GetAtt`, `${Role.Arn}` in a `Fn::Sub`), or by the `RoleName` the stack gives it, as written in a literal ARN or a
 * bare name.
 * @param {unknown} value
 * @param {string} roleId
 * @param {unknown} roleName
 */
function namesRole(value, roleId, roleName) {
    const text = JSON.stringify(value ?? null)
    if (new RegExp(`(^|[^A-Za-z0-9])${roleId}([^A-Za-z0-9]|$)`).test(text)) return true
    if (typeof roleName !== 'string' || roleName === '') return false
    // An IAM role name is made of letters, digits and `+=,.@_-`: anything else ends it.
    const name = roleName.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^\\w+=,.@-])${name}([^\\w+=,.@-]|$)`).test(text)
}

/**
 * The server function: the ONE Lambda function whose environment names `ERASURE_LOG_KEY_SECRET_ARN` and sets
 * `SERVER_MARKER` (`SSSB_EDGE`), as `SssbApp` builds it under whatever construct id (`keyed`: the key it names is the
 * erasure log's); or, where none does, the ONE whose logical id starts with `Server` (CDK's provider functions aside,
 * as `lambdaFunction` finds it), whose variable names no key even where it has one. A function that names the variable
 * without the marker (the Migrator, another of the adopter's) is never the server. With the role it runs as, when that
 * role is an `AWS::IAM::Role` of the stack that nothing else runs as. Another function whose `Role` is not exactly a
 * `Fn::GetAtt` of a role of the stack (a `Fn::Sub` or `Fn::Join` of the server's, an ARN the check cannot place) may run
 * as it; any other resource that names it anywhere in its properties (`namesRole`) is refused for naming it, whether or
 * not it runs as it, unless its type is one known to run no code (`RUNS_NO_CODE`; safeinsights/sssb#406 holds the
 * shapes that name it harmlessly). Otherwise `why` says what was found: then nothing is the erasure log's key, and
 * a grant on it fails.
 * @param {Resources} all
 * @returns {{ server: { fn: Resource, roleId: string, keyed: boolean } } | { why: string }}
 */
function serverOf(all) {
    const functions = Object.entries(all).filter(([, r]) => r.Type === 'AWS::Lambda::Function')
    const naming = functions.filter(([, r]) => {
        const variables = variablesOf(r)
        return variables?.['ERASURE_LOG_KEY_SECRET_ARN'] !== undefined && variables[SERVER_MARKER] !== undefined
    })
    if (naming.length > 1) {
        return {
            why: `several Lambda functions name ERASURE_LOG_KEY_SECRET_ARN and set ${SERVER_MARKER}: ${naming.map(([id]) => id).join(', ')}`,
        }
    }
    const servers =
        naming.length === 1 ? naming : functions.filter(([id]) => id.startsWith('Server') && !id.includes('Provider'))
    if (servers.length === 0) return { why: 'no Lambda function’s logical id starts with Server' }
    if (servers.length > 1) {
        return {
            why: `several Lambda functions’ logical ids start with Server: ${servers.map(([id]) => id).join(', ')}`,
        }
    }
    const [serverId, fn] = /** @type {[string, Resource]} */ (servers[0])
    const roleId = roleOf(all, fn)
    if (roleId === undefined) return { why: `${serverId}’s Role is not a Fn::GetAtt of a role of the stack` }
    const roleName = all[roleId]?.Properties?.RoleName
    const others = Object.entries(all).filter(([id]) => id !== serverId && id !== roleId)
    const listed = (/** @type {[string, Resource][]} */ found) => found.map(([id, r]) => `${id} (${r.Type})`).join(', ')
    // A function whose role is the server's, or one the check cannot place, may run as it.
    const running = others.filter(
        ([, r]) => r.Type === 'AWS::Lambda::Function' && (roleOf(all, r) === undefined || roleOf(all, r) === roleId),
    )
    // Any other resource is refused for naming the role, whether or not it runs as it: only a type known to run no
    // code may (safeinsights/sssb#406 has the shapes that name it harmlessly).
    const namingRole = others.filter(
        ([, r]) =>
            r.Type !== 'AWS::Lambda::Function' &&
            !RUNS_NO_CODE.has(r.Type) &&
            namesRole(r.Properties ?? {}, roleId, roleName),
    )
    const why = [
        ...(running.length > 0 ? [`may run as the server’s role ${roleId}: ${listed(running)}`] : []),
        ...(namingRole.length > 0
            ? [
                  `names the server’s role ${roleId}, which only a resource that runs no code may name (safeinsights/sssb#406): ${listed(namingRole)}`,
              ]
            : []),
    ]
    if (why.length > 0) return { why: why.join('; ') }
    return { server: { fn, roleId, keyed: naming.length === 1 } }
}

/**
 * The erasure log's key (@sssb/kit's `adapters/real/erasure-log-key.ts`, ADR-0016 decision 7), and the role that may
 * read it: the `AWS::SecretsManager::Secret` the SERVER function's (`keyed`) `ERASURE_LOG_KEY_SECRET_ARN` names, as exactly
 * `{ Ref: <id> }`, which the stack generates (`GenerateSecretString`, and no `SecretString`: a value supplied from
 * elsewhere is a key someone outside the stack has had), and the server's role (`serverOf`). Undefined where there is
 * none (an app with storage `none`), or any of that does not hold. Another function's variable names no key. The
 * owner's decision of 2026-12-01 (docs/decision-log.md in SSSB's repository): the server's read on this secret is the one
 * Secrets Manager grant allowed beside the cluster's own.
 * @param {Resources} all
 * @param {{ fn: Resource, roleId: string, keyed: boolean }} server
 * @returns {{ keyId: string, roleId: string } | undefined}
 */
function erasureLogKeyOf(all, server) {
    if (!server.keyed) return undefined
    const value = variablesOf(server.fn)?.['ERASURE_LOG_KEY_SECRET_ARN']
    if (value === null || typeof value !== 'object' || Object.keys(value).length !== 1) return undefined
    const keyId = /** @type {{ Ref?: unknown }} */ (value).Ref
    if (typeof keyId !== 'string') return undefined
    const secret = all[keyId]
    if (secret?.Type !== 'AWS::SecretsManager::Secret') return undefined
    const generate = secret.Properties?.GenerateSecretString
    if (generate === null || typeof generate !== 'object' || 'SecretString' in (secret.Properties ?? {})) {
        return undefined
    }
    return { keyId, roleId: server.roleId }
}

/**
 * The secret of the stack a `{ Ref: <id> }` names, by logical id: the secret itself, or for a
 * `SecretTargetAttachment` (whose `Ref` is its secret's ARN) the secret its `SecretId` names, exactly by `Ref`.
 * Undefined for anything else.
 * @param {Resources} all
 * @param {unknown} value
 * @returns {string | undefined}
 */
function secretNamed(all, value) {
    if (value === null || typeof value !== 'object' || Object.keys(value).length !== 1) return undefined
    const ref = /** @type {{ Ref?: unknown }} */ (value).Ref
    if (typeof ref !== 'string') return undefined
    const resource = all[ref]
    if (resource?.Type === 'AWS::SecretsManager::Secret') return ref
    if (resource?.Type !== 'AWS::SecretsManager::SecretTargetAttachment') return undefined
    const attached = /** @type {{ Ref?: unknown } | undefined} */ (resource.Properties?.SecretId)
    return attached !== null &&
        typeof attached === 'object' &&
        Object.keys(attached).length === 1 &&
        typeof attached.Ref === 'string' &&
        all[attached.Ref]?.Type === 'AWS::SecretsManager::Secret'
        ? attached.Ref
        : undefined
}

/**
 * Each resource policy that may be on the erasure log's key, as `<id>`: any `AWS::SecretsManager::ResourcePolicy` whose
 * `SecretId` is not exactly `{ Ref: <id> }` of another secret of the stack, or of an attachment of one (`secretNamed`:
 * the cluster's secret is often named by its attachment). Whoever it lets in, even a role one of the stack's own
 * functions runs as, it grants the key with no IAM statement for the checks to read, and only the server may hold the
 * key.
 * @param {Resources} all
 * @param {string} keyId
 * @returns {string[]}
 */
function keyResourcePolicies(all, keyId) {
    return Object.entries(all)
        .filter(([, r]) => r.Type === 'AWS::SecretsManager::ResourcePolicy')
        .filter(([, r]) => {
            const secret = secretNamed(all, r.Properties?.SecretId)
            return secret === undefined || secret === keyId
        })
        .map(([id]) => id)
}

/**
 * Whether the resource `holder` grants to the server's role `roleId` and to nothing else: an `AWS::IAM::Policy` whose
 * `Roles` is exactly that role and that names no user or group (as CDK's `grantRead` writes one), or that role's own
 * inline policies. Anything else (a managed policy, which a principal may also attach by ARN, a `RolePolicy`, a user's
 * or a group's) fails closed.
 * @param {Resources} all
 * @param {string} holder
 * @param {string} roleId
 */
function grantsServerAlone(all, holder, roleId) {
    if (holder === roleId) return true
    const resource = all[holder]
    if (resource?.Type !== 'AWS::IAM::Policy') return false
    const props = resource.Properties ?? {}
    const none = (/** @type {unknown} */ list) => list === undefined || (Array.isArray(list) && list.length === 0)
    return (
        JSON.stringify(props['Roles']) === JSON.stringify([{ Ref: roleId }]) &&
        none(props['Users']) &&
        none(props['Groups'])
    )
}

/**
 * Whether a statement grants only what the deployment may: every resource it names is the cluster's secret or the
 * erasure log's key, by name and never a wildcard (`namesOnly`), and one that names the key holds read actions alone
 * (no `NotAction`, no wildcard action, nothing that writes, rotates or deletes it) and sits where it grants the server's
 * role alone (`grantsServerAlone`).
 * @param {Resources} all
 * @param {{ holder: string, statement: Statement }} grant
 * @param {string[]} secretIds
 * @param {{ keyId: string, roleId: string } | undefined} key
 * @returns {boolean}
 */
function grantsOnlyOwnSecrets(all, { holder, statement }, secretIds, key) {
    const keyIds = key === undefined ? [] : [key.keyId]
    if (!namesOnly(statement, [...secretIds, ...keyIds])) return false
    const granted = Array.isArray(statement.Resource) ? statement.Resource : [statement.Resource ?? '*']
    const namesKey = granted.some((resource) => keyIds.some((id) => JSON.stringify(resource).includes(`"Ref":"${id}"`)))
    if (!namesKey || key === undefined) return true
    if (!grantsServerAlone(all, holder, key.roleId)) return false
    if (statement.NotAction !== undefined) return false
    const actions = Array.isArray(statement.Action) ? statement.Action : [statement.Action]
    return actions.every((action) => typeof action === 'string' && ERASURE_LOG_KEY_READ.includes(action))
}

/** @type {import('./assembly-checks.d.ts').secretGrantProblems} */
export function secretGrantProblems(resources) {
    const [clusterId] = clusterOf(resources)
    /** @type {string[]} */
    const problems = []
    // The database secret is read by name, on every shape, and beside it only the erasure log's key, read only and by
    // the server alone: never a wildcard, never another secret.
    const found = serverOf(resources)
    const key = 'server' in found ? erasureLogKeyOf(resources, found.server) : undefined
    // The key is never the cluster's secret, even attached to the cluster: a grant on it is judged as the key's.
    const secretIds = databaseSecretIds(resources, clusterId).filter(
        (id) => key === undefined || secretNamed(resources, { Ref: id }) !== key.keyId,
    )
    const secretGrants = placedGrantsOf(resources, 'secretsmanager')
    if (!(
        secretIds.length > 0 &&
        secretGrants.length > 0 &&
        secretGrants.every((grant) => grantsOnlyOwnSecrets(resources, grant, secretIds, key))
    )) {
        problems.push(
            'every Secrets Manager grant names the cluster’s own secret, or reads the erasure log’s key, alone',
        )
        // Where a function names a key but no single server could be told apart, or none that names one is the server,
        // say why: the grant alone reads as a wrong statement.
        const namingKey = Object.entries(resources)
            .filter(([, r]) => r.Type === 'AWS::Lambda::Function')
            .filter(([, r]) => variablesOf(r)?.['ERASURE_LOG_KEY_SECRET_ARN'] !== undefined)
            .map(([id]) => id)
        const why =
            'why' in found
                ? found.why
                : found.server.keyed
                  ? undefined
                  : `no function that names ERASURE_LOG_KEY_SECRET_ARN sets ${SERVER_MARKER}, as SssbApp’s server does: ${namingKey.join(', ')}`
        if (why !== undefined && namingKey.length > 0) {
            problems.push(`the erasure log’s key is read by one server function, on a role of its own: ${why}`)
        }
    }
    if (key !== undefined) {
        const onKey = keyResourcePolicies(resources, key.keyId)
        if (onKey.length > 0) problems.push(`no resource policy is on the erasure log’s key: ${onKey.join('; ')}`)
    }
    const unreadable = unreadablePolicies(resources)
    if (unreadable.length > 0) {
        problems.push(
            `no role, user or group attaches an AWS-managed policy the check cannot read: ${unreadable.join('; ')}`,
        )
    }
    const open = secretResourcePolicies(resources, secretIds)
    if (open.length > 0) {
        problems.push(
            `no resource policy on the cluster’s secret lets in any principal but the stack’s own functions’ roles: ${open.join('; ')}`,
        )
    }
    const unread = unreadTypes(resources)
    if (unread.length > 0) {
        problems.push(`no IAM resource is of a type this check does not read: ${unread.join('; ')}`)
    }
    return problems
}

/** @type {import('./assembly-checks.d.ts').dataApiShapeProblems} */
export function dataApiShapeProblems(resources) {
    const [clusterId, cluster] = clusterOf(resources)
    /** @type {string[]} */
    const problems = secretGrantProblems(resources)
    // Every statement that can grant a Data API action (see grantsOf) names this cluster, and nothing
    // wider: the grant plus the secret is the whole way in on this shape.
    const dataApiGrants = grantsOf(resources, 'rds-data')
    if (!dataApiGrants.some((s) => JSON.stringify(s.Action).includes('rds-data:ExecuteStatement'))) {
        problems.push('a role is granted rds-data:ExecuteStatement')
    }
    if (!dataApiGrants.every((s) => namesOnly(s, [clusterId]))) {
        problems.push('every rds-data grant is scoped to this cluster alone')
    }
    // Nothing reaches the database over the network on this shape: its security group admits nobody.
    const dbGroups = JSON.stringify(cluster.Properties?.VpcSecurityGroupIds ?? [])
    const ingress = Object.entries(resources).filter(
        ([id, r]) =>
            (r.Type === 'AWS::EC2::SecurityGroupIngress' &&
                dbGroups.includes(JSON.stringify(r.Properties?.GroupId ?? null))) ||
            (r.Type === 'AWS::EC2::SecurityGroup' &&
                dbGroups.includes(`"${id}"`) &&
                /** @type {unknown[] | undefined} */ (r.Properties?.SecurityGroupIngress ?? []).length > 0),
    )
    if (ingress.length > 0) problems.push('the database security group admits no inbound traffic')
    return problems
}
