import type { TestProjectInlineConfiguration } from 'vitest/config'

export interface AppTestProjectOptions {
    /** The app's directory, absolute or relative to the working directory. */
    appDir: string
    /** The project's name. Defaults to the app directory's name. */
    name?: string
    /** Test globs beside `src/**\/*.test.{ts,tsx}`, relative to the app. */
    include?: string[]
    /** Aliases beside the preset's `@sssb/app-config` and `@`. */
    alias?: Record<string, string>
    /** Environment variables for the project's tests. */
    env?: Record<string, string>
    /** Setup files run after jest-dom's matchers are installed. */
    setupFiles?: string[]
    /** Per-test timeout; defaults to 20s (the first test cold-migrates pglite). */
    testTimeout?: number
}

/**
 * One app's Vitest project: rooted at the app, happy-dom, jest-dom, and the app's seam passed explicitly. It runs every
 * test of the app, a route's too, in happy-dom: `appTestProjects` is the pair that runs route tests in Node.
 */
export declare function appTestProject(options: AppTestProjectOptions): Promise<TestProjectInlineConfiguration>

/**
 * One app's two Vitest projects: `appTestProject`'s, without the app's route tests (every test under `src/app/api`, and
 * a `route.test.ts(x)` beside a route file elsewhere under `src/app`), and `<name>-routes`, which runs only those, in
 * Node. happy-dom drops the `sec-*` request headers a cross-site guard reads, so a route test run in it sends a header
 * the route never sees. `include` goes to the first project; the second's tests are the route ones alone.
 */
export declare function appTestProjects(options: AppTestProjectOptions): Promise<TestProjectInlineConfiguration[]>

export interface WorkspaceAppProjectsOptions {
    /** The workspace root, whose package.json's `sssb.apps` names the apps (else every `apps/<name>` that is a package). */
    root: string
    /** Each app's options beside its directory, given the app's absolute directory. */
    options?: (appDir: string) => Omit<AppTestProjectOptions, 'appDir'>
    /**
     * Whether each app's route tests are a project of their own, in Node (`appTestProjects`); default `true`. `false`
     * gives each app the one `appTestProject`: for a config that narrows the projects to other tests and sets their
     * environment itself, as a contract run does.
     */
    routeProjects?: boolean
}

/**
 * The projects of each app of the workspace, in the order `sssb.apps` names them (`appTestProjects`, or with
 * `routeProjects: false` `appTestProject`): the root's Vitest configs read the workspace's one list of apps rather than
 * keeping a copy. Each project is named for its app's directory, or its path from the root with `/` as `-` when two
 * apps' directories share a name (unless `options` names it), and the app's route tests' project adds `-routes`. Throws
 * when the workspace names no app.
 */
export declare function workspaceAppProjects(
    options: WorkspaceAppProjectsOptions,
): Promise<TestProjectInlineConfiguration[]>
