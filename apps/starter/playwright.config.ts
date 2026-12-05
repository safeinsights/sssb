import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { originForApp } from '@sssb/tools/ports'
import { assertNoLiveDevTicker } from '@sssb/tools/ticker-marker'

// A dev server started with `DEV_TICK_SECONDS` set would be ADOPTED by `reuseExistingServer` below and tick under the
// suite; the ticker leaves a marker while it runs, and this refuses to load past it (@sssb/tools/ticker-marker).
assertNoLiveDevTicker()

/**
 * A port of this app's own: two apps in one workspace must be able to run (and be tested) side
 * by side without one silently reusing the other's dev server (or a foreign server squatting :3000,
 * which `reuseExistingServer` would otherwise adopt as this app's).
 *
 * Both numbers now come from @sssb/tools/ports rather than being written here, which extends that same
 * guarantee ACROSS checkouts: a linked worktree gets its own pair, so two agent sessions running e2e
 * at once no longer collide either. `pnpm dev` derives the identical number from the same function.
 */
const BASE_URL = originForApp(__dirname)

/**
 * Against a PRODUCTION build instead of `next dev` when `E2E_BUILD=1`, as CI's e2e job sets it (SSSB's reusable
 * workflow). A production build is the stronger check of this app: `next build` typechecks the routes, prerenders what
 * it can and enforces the server/client boundary, all of which `next dev` only meets route by route, when a test happens
 * to reach one. It is also faster on a cold runner, which compiles every route once up front instead of on each first
 * hit. Locally the suite stays on `next dev`, whose warm server `reuseExistingServer` keeps between runs.
 */
const E2E_BUILD = process.env['E2E_BUILD'] === '1'

/**
 * A second server, with a second factor required of every session (`AUTH_SECOND_FACTOR=all`), for the
 * `second-factor-required` project: the setting is read when a server starts, so it cannot share the first one. Its
 * port is 10000 above the app's own where that stays below 32768, Linux's first port for outbound connections, and
 * 10000 below it otherwise, so each app and each worktree has its own. Two cases still collide or reach that range, and
 * fail loudly (a port already in use): an app on 23000-23599 meets a built-in slot's second server (13000-13599), and an
 * app's own port of 42768 or more gives one at 32768 or more. `E2E_SECOND_FACTOR_PORT` overrides it. It has a
 * world of its own, emptied each time it starts, and the spec resets it before it begins, so nobody has a factor on a
 * retry either.
 *
 * It always serves a production build, since `next dev` allows one server per app directory: with `E2E_BUILD=1` the
 * build the first server made (Playwright starts them in order), otherwise one it makes while that dev server runs.
 * If you add a project, check which projects `sssb ci` runs in its e2e shards.
 */
const APP_PORT = Number(new URL(BASE_URL).port)
const SECOND_FACTOR_PORT =
    Number(process.env['E2E_SECOND_FACTOR_PORT']) ||
    (APP_PORT + 10_000 < 32_768 ? APP_PORT + 10_000 : APP_PORT - 10_000)
const SECOND_FACTOR_URL = `http://localhost:${SECOND_FACTOR_PORT}`
const SECOND_FACTOR_WORLD = path.join(
    tmpdir(),
    `e2e-second-factor-${createHash('sha256').update(__dirname).digest('hex').slice(0, 12)}`,
)
// The spec reads the server's session secret from this world, to age a session (the fake's own `sf` claim).
process.env['E2E_SECOND_FACTOR_WORLD'] = SECOND_FACTOR_WORLD
const SECOND_FACTOR_SPEC = '**/second-factor-required.spec.ts'

export default defineConfig({
    testDir: './tests/e2e',
    fullyParallel: true,
    // This app's whole suite is a few short specs, so the first always starts against a cold dev server and pays a
    // full Next compile on every route it touches — sign-in, dashboard, the items route, the Simulator's. The default
    // 30s is marginal for that (it timed out on the first run and passed on retry), and there is no
    // warm-up pass to inherit, so the budget is raised rather than left to flake.
    timeout: 60_000,
    // On a production build nothing compiles while a test runs, so the budgets only cover the app's own work: measured
    // in five CI runs (2026-11-28), the slowest test took 3.6 s and the slowest assertion 2.3 s, so an assertion gets
    // 10 s and a test 15 s (set on the project below), each over four times that. Under `next dev` they are as above.
    expect: { timeout: E2E_BUILD ? 10_000 : 15_000 },
    forbidOnly: !!process.env['CI'],
    retries: process.env['CI'] ? 2 : 1,
    // One worker, on CI too — this app's whole suite is a few short specs, so parallelism buys little here,
    // and more workers against one shared world (one `.data` behind one dev server) cost reliability rather than
    // saving time.
    workers: 1,
    reporter: process.env['CI'] ? 'github' : 'list',
    use: {
        baseURL: BASE_URL,
        trace: 'on-first-retry',
    },
    projects: [
        {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'] },
            testIgnore: SECOND_FACTOR_SPEC,
            timeout: E2E_BUILD ? 15_000 : 60_000,
        },
        {
            name: 'second-factor-required',
            use: { ...devices['Desktop Chrome'], baseURL: SECOND_FACTOR_URL },
            testMatch: SECOND_FACTOR_SPEC,
            // A production build either way.
            timeout: 30_000,
        },
    ],
    webServer: [
        {
            command: E2E_BUILD ? 'pnpm run build:e2e && pnpm run start:e2e' : 'pnpm dev',
            url: BASE_URL,
            // `pnpm dev` ticks the scheduler on a timer when DEV_TICK_SECONDS is set (`sssb dev-tick`). The e2e suite expects a
            // scheduler that does nothing until a test asks, so whatever is in the caller's shell, the server it starts is not ticked.
            env: { DEV_TICK_SECONDS: '' },
            // Never adopted for a build run: the second server serves the build this one makes.
            reuseExistingServer: !process.env['CI'] && !E2E_BUILD,
            // A production build compiles the whole app before it serves; `next dev` serves at once and compiles per route.
            // Build and start took 28 s on CI (2026-11-27): 180 s is over 6x that.
            timeout: E2E_BUILD ? 180_000 : 120_000,
        },
        {
            command:
                `node -e "require('node:fs').rmSync(process.env.APP_DATA_DIR,{recursive:true,force:true})" && ` +
                `${E2E_BUILD ? '' : 'pnpm run build:e2e && '}pnpm run start:e2e`,
            url: SECOND_FACTOR_URL,
            env: {
                AUTH_SECOND_FACTOR: 'all',
                APP_DATA_DIR: SECOND_FACTOR_WORLD,
                PORT: String(SECOND_FACTOR_PORT),
                DEV_TICK_SECONDS: '',
            },
            // Never adopted: it serves a build, and an earlier run's would be an older one.
            reuseExistingServer: false,
            timeout: 180_000,
        },
    ],
})
