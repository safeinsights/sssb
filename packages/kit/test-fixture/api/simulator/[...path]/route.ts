import { isSimulated } from '../../stand-ins'

/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the cross-site guard's `simulator/[...path]/route.ts` entry (`MUTATION_GUARD` in
 * @sssb/kit/authz/route-policy.ts): the Simulator's catch-all, whose real handler (@sssb/kit/server-lib/simulator-api)
 * runs the guard itself and is loaded with `import()` after the simulated-mode 404, where the scan cannot follow it. So
 * this POST, which opens with the 404 and does not open with the guard, passes only by that entry.
 */
export async function POST(): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    return Response.json({ ok: true })
}
