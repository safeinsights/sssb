'use client'

import { tours as appTours } from '@sssb/app-config/tours'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Person } from '../../components/simulator/people-app'
import type { SimulatorFocus } from '../../components/simulator/simulator-panel'
import type { ToursAppProps } from '../../components/simulator/tours-app'
import type { TourMiss, TourStep } from './contracts'
import {
    cancelScript,
    isDriverPaused,
    setDriverPaused,
    claimDriver,
    hideCursor,
    isDriving,
    pendingStart,
    reclaimDriver,
    releaseDriver,
    requestFastForward,
    runScript,
    setDriverSpeed,
    type StageBridge,
    trackStart,
} from './driver'
import { TourOverlay } from './tour-overlay'
import { TOUR_CONTROL_ATTR } from './tour-stage'

/**
 * The tour ENGINE — step state, spotlights, advance-on-Next, the derail guard, and the run report —
 * plus the two things a host needs to mount it: the Simulator tab's props and the overlay node.
 *
 * Hosts are the two places the Simulator panel is composed (the static shell and the server glue), and
 * both wire tours in two lines. The registered tours come from the SEAM (`@sssb/app-config/tours`), read
 * here exactly as SnapshotsApp reads `@sssb/app-config/simulator` flags, so SSSB hosts an app's walkthroughs
 * without learning a word of its vocabulary.
 *
 * A tour SURVIVES A RELOAD. That is not a nicety: on a server host, restoring a snapshot, switching
 * person and flipping a feature flag all reload the page, and a walkthrough that died on its own second
 * step would be useless there. The current tour + step is written to sessionStorage on every step and
 * resumed on mount; ending the tour clears it.
 *
 * ONE ENGINE PER PAGE (safeinsights/sssb#516). The driver and its cursor are the page's, one of each, so only one
 * mounted engine may drive them: the latest to mount. A host remounted mid-tour (a provider keyed by person above
 * `DemoShell`) unmounts the old engine, which then drives nothing more, and mounts a new one, which resumes the step
 * from the resume marker as after a reload. A second engine mounted beside a live one takes the page over and stops
 * the first. Every continuation of an engine's scripts checks that it is still the one driving.
 */

/** How long the spotlight effect waits for its target before calling it a miss. */
const SPOTLIGHT_TIMEOUT_MS = 1_500
const SPOTLIGHT_POLL_MS = 60
/** How often the derail guard samples the location (there is no event that covers every router). */
const DERAIL_POLL_MS = 400
/** Fast: a preview crawl, and the speed the CI walkthrough runs a whole tour at. */
const FAST_SPEED = 0.02
const RESUME_KEY = 'app-simulator-tour'
const FAST_KEY = 'app-simulator-tour-fast'

function readStoredFast(): boolean {
    try {
        return window.localStorage.getItem(FAST_KEY) === 'true'
    } catch {
        return false
    }
}

/**
 * Where a tour stands, kept across a reload: the tour, the step, and the misses so far. A server host reloads on a
 * snapshot restore, a person switch and a flag flip, and a miss recorded before one must still reach the run report.
 */
interface ResumeMarker {
    tourId: string
    idx: number
    misses?: TourMiss[]
}

function isMiss(value: unknown): value is TourMiss {
    const miss = value as { action?: unknown; target?: unknown } | null
    return typeof miss?.action === 'string' && typeof miss.target === 'string'
}

function readResumeMarker(): ResumeMarker | null {
    try {
        const raw = window.sessionStorage.getItem(RESUME_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw) as { tourId?: unknown; idx?: unknown; misses?: unknown }
        if (typeof parsed.tourId !== 'string' || typeof parsed.idx !== 'number') return null
        const misses = Array.isArray(parsed.misses) ? parsed.misses.filter(isMiss) : []
        return { tourId: parsed.tourId, idx: parsed.idx, misses }
    } catch {
        return null
    }
}

function writeResumeMarker(marker: ResumeMarker | null) {
    try {
        if (marker) window.sessionStorage.setItem(RESUME_KEY, JSON.stringify(marker))
        else window.sessionStorage.removeItem(RESUME_KEY)
    } catch {
        // A host with storage disabled loses only the resume-after-reload ability.
    }
}

/** The selector of the click a step's `advance` makes first: a viewer's click on it counts as Next (the click guard). */
function advanceTarget(step: TourStep | undefined): string | null {
    const click = step?.advance?.find((action): action is ['click', string] => action[0] === 'click')
    return click ? click[1] : null
}

/** Whether a point in the viewport lies on an element `selector` matches, through the shield above it. */
function pointIsOn(x: number, y: number, selector: string): boolean {
    if (typeof document.elementsFromPoint !== 'function') return false
    try {
        return document.elementsFromPoint(x, y).some((element) => element.closest(selector) !== null)
    } catch {
        return false // a selector the browser refuses is a miss the driver reports, never a crash here
    }
}

const NAVIGATION_KEYS = new Set([
    'Tab',
    'Shift',
    'PageUp',
    'PageDown',
    'Home',
    'End',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
])

/** Blur whatever the ghost left focused in the app or the panel (never the tour's own controls). */
function releaseAppFocus() {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || active === document.body) return
    if (active.closest(`[${TOUR_CONTROL_ATTR}]`)) return
    active.blur()
}

/** Whether an event is aimed at the tour's own controls (the bar, the report, a dialog), which the guard leaves be. */
function atTourControl(event: Event): boolean {
    return event.target instanceof Element && event.target.closest(`[${TOUR_CONTROL_ATTR}]`) !== null
}

/**
 * What the keyboard guard does with a key aimed at the page (never at the tour's own controls) while a tour runs.
 * - Enter is Next (the ghost may leave focus in an app field, where Enter would submit it), once per press: a held
 *   Enter's repeats are held, so it cannot run every step's submissions in turn.
 * - Esc offers to leave.
 * - Tab passes, and so do the keys that scroll, while focus is on the page itself (on a control they would act: an
 *   arrow moves a tab list or a radio group).
 * - A key held with Ctrl, Meta or Alt passes (a reload, a zoom, a copy), but for the ones that act on a control as
 *   their plain key would: Enter and Space anywhere, an arrow or the like on a control. Whatever a modified key
 *   would write into a field (a paste, a cut, an undo, an AltGr character) is held by the input guard instead.
 * - Everything else, which would type into the app or press its buttons, is held.
 */
function guardKey(
    event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'target' | 'repeat' | 'isComposing'>,
): 'next' | 'prompt' | 'pass' | 'hold' {
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest(`[${TOUR_CONTROL_ATTR}]`)) return 'pass'
    // An input method's keys are never the page's.
    if (event.isComposing || event.key === 'Process') return 'hold'
    const onPage = target === null || target === document.body || target === document.documentElement
    // A modified key is a browser shortcut (a reload, a zoom, a copy), and passes, unless it is one that acts on the
    // focused control as its plain key would: Enter or Space (Ctrl+Space presses a button) anywhere, or an arrow or
    // the like on a control (Alt+Down opens a select). What a modified key would write is the input guard's.
    if (event.ctrlKey || event.metaKey || event.altKey) {
        if (event.key === 'Enter' || event.key === ' ') return 'hold'
        return NAVIGATION_KEYS.has(event.key) && !onPage ? 'hold' : 'pass'
    }
    if (event.key === 'Enter') return event.repeat ? 'hold' : 'next'
    if (event.key === 'Escape') return 'prompt'
    if (event.key === 'Tab' || event.key === 'Shift') return 'pass'
    if (NAVIGATION_KEYS.has(event.key) || /^F\d{1,2}$/.test(event.key)) return onPage ? 'pass' : 'hold'
    // Space scrolls a page whose focus is nowhere in particular; on a button or a field it would act.
    if (event.key === ' ' && onPage) return 'pass'
    return 'hold'
}

/**
 * The host's world, as the tour stage reads it (safeinsights/sssb#522): the same data and the same paths the host's
 * Simulator panel already uses, so a stage card can only ever show what the world holds and do what the panel does.
 */
export interface TourStageSource {
    /** The People tab's rows. */
    people: () => Person[]
    /** The People tab's current viewpoint (a person key), or null. */
    viewpoint: () => string | null
    /**
     * THE People tab's switch, by person key (`person:<id>`). Answers false when nothing switched (the host refused it,
     * or the request never arrived); a host that reloads the page on a switch answers a promise that never settles, so
     * nothing runs on the page being replaced.
     */
    select: (key: string) => Promise<boolean>
}

export interface ToursHandle {
    /** Hand to `<SimulatorPanel tours={…}>`. Undefined when the app registers no tours, which is how
     *  the tab disappears entirely for an adopter who wants none. */
    tab: ToursAppProps | undefined
    /** Render once, beside the panel: cursor, vignette, narration bar, run report. */
    overlay: React.ReactNode
    /** Hand to `<SimulatorPanel focus={…}>`: what the running tour narrows the panel to (its cast, tabs and work). */
    focus: SimulatorFocus | undefined
    /** Hand to `<SimulatorPanel expandRequest={…}>`: bumped by the tour bar's Simulator button. */
    expandRequest: number
}

/** The cast switcher on stage: who the pick is. */
interface CastStage {
    target: string
}

export function useTours(
    options: {
        /**
         * Put the world into the start a tour declares, before its first step — resolved by the host with
         * @sssb/kit/core/presets.ts `resolveWorldStart`: `'reset'` (the seeded world) and every registered demo
         * preset work on every host; a server host may also restore a saved snapshot. On a host where that
         * reloads the page, the tour resumes itself afterwards. Answer `false` when this host cannot
         * produce that world: the tour still runs, but its start is recorded as a miss, which fails the
         * CI walkthrough rather than letting a tour quietly begin in the wrong world.
         */
        onSnapshot?: (snapshot: string) => void | boolean | Promise<void | boolean>
        /** The host's world, for the tour stage's cards (the cast switcher). A host without one records each stage
         *  action as a miss. */
        stage?: TourStageSource | undefined
    } = {},
): ToursHandle {
    const { onSnapshot, stage: source } = options
    const t = useTranslations()
    const [activeId, setActiveId] = useState<string | null>(null)
    const [idx, setIdx] = useState(-1)
    const [advancing, setAdvancing] = useState(false)
    const [spotlight, setSpotlight] = useState<string | null>(null)
    const [spotlit, setSpotlit] = useState(false)
    const [misses, setMisses] = useState<TourMiss[]>([])
    const [derailed, setDerailed] = useState(false)
    const [report, setReport] = useState<{ steps: number; misses: TourMiss[] } | null>(null)
    const [fast, setFast] = useState(false)
    // The click guard's prompt (safeinsights/sssb#520): up after a stray click or Esc, until Continue or Leave.
    const [guardPrompt, setGuardPrompt] = useState(false)
    // A start is building its world (a reset, a preset): the shield is already up, so a click cannot change the world
    // the tour is about to describe, but there is no step to prompt about yet.
    const [starting, setStarting] = useState(false)
    // The tour stage's card (the cast switcher), and the pick it waits for.
    const [castStage, setCastStage] = useState<CastStage | null>(null)
    // A switch under way answers `cancelled` through this when the stage comes down first.
    const cancelSwitchRef = useRef<(() => void) | null>(null)
    // Set when a switch in the step's advance did not happen: the story must not move on as someone it is not.
    const holdStepRef = useRef(false)
    // Read by the driver's stage actions, which run after the render that started them.
    const sourceRef = useRef(source)
    useEffect(() => {
        sourceRef.current = source
    })
    // The tour bar's Simulator button: each press asks the panel to open or close.
    const [expandRequest, setExpandRequest] = useState(0)

    // Read by the scroll listener, which is registered once and must not be re-registered per step.
    // Synced in an effect rather than written during render: a ref write during render is banned
    // (react-hooks/refs), and this is the same "mirror state for a listener" shape world.ts uses.
    const idxRef = useRef(idx)
    useEffect(() => {
        idxRef.current = idx
    }, [idx])
    // Where the story is meant to be standing: captured when a step's entry script finishes, and the
    // place "Back to the tour" returns to.
    const stepLocationRef = useRef<string | null>(null)
    // Bumped on every goto and end, so a script that finishes AFTER the viewer pressed Back cannot light that
    // abandoned step's spotlight on the screen they are now looking at, and a Next whose advance script was
    // running when the viewer pressed Exit cannot re-open the tour they just closed.
    const runTokenRef = useRef(0)
    // This engine's claim on the page's driver (one engine per page, safeinsights/sssb#516), taken when it mounts.
    const claimRef = useRef<ReturnType<typeof claimDriver> | null>(null)

    const tour = appTours.find((candidate) => candidate.id === activeId) ?? null
    const steps = tour?.steps ?? []
    const touring = idx >= 0 && tour !== null
    // The guard is up while a tour runs, and while a start builds its world before the first step.
    const guarding = touring || starting

    // Mirrors the misses state for end(): next()'s closure predates any miss its own advance script
    // records, so the run report must read the CURRENT list, not the render-time one — a final-step
    // advance miss would otherwise vanish from the report (and from the CI gate that asserts on it).
    const missesRef = useRef<TourMiss[]>([])
    const addMiss = useCallback((miss: TourMiss) => {
        if (missesRef.current.some((seen) => seen.action === miss.action && seen.target === miss.target)) return
        missesRef.current = [...missesRef.current, miss]
        setMisses(missesRef.current)
        // Into the resume marker too, so a reload (a person switch on a server host) cannot lose it.
        const marker = readResumeMarker()
        if (marker) writeResumeMarker({ ...marker, misses: missesRef.current })
    }, [])

    /** Restore the misses a reload or a remount carried over in the resume marker. */
    function carryMisses(marker: ResumeMarker) {
        missesRef.current = marker.misses ?? []
        setMisses(missesRef.current)
    }

    // The controls below are deliberately PLAIN FUNCTIONS, not useCallbacks: they are event handlers,
    // nothing downstream memoizes on their identity, and a useCallback closing over the tour registry
    // is manual memoization the React Compiler cannot verify (it reports the module-level array as
    // "may be modified later"). `addMiss` above stays memoized because an effect depends on it.

    /** Take the stage down; a switch still under way is answered `cancelled`, so no script waits on it for ever. */
    function clearStage() {
        cancelSwitchRef.current?.()
        cancelSwitchRef.current = null
        setCastStage(null)
    }

    // What the driver's stage actions (./driver.ts `StageBridge`) reach through: the tour's cast and the host's world.
    const bridge: StageBridge = {
        openCast: (person) => {
            const world = sourceRef.current
            if (!tour?.cast?.some((member) => member.person === person)) return { miss: 'not in the cast' }
            if (!world) return { miss: 'this host has no stage' }
            if (!world.people().some((row) => row.key === `person:${person}`)) return { miss: 'not in the world' }
            setCastStage({ target: person })
            return { tile: `[data-testid="tour-cast-${person}"]` }
        },
        switchPerson: (person) => {
            const world = sourceRef.current
            if (!world) return Promise.resolve('refused')
            const cancelled = new Promise<'cancelled'>((settle) => {
                cancelSwitchRef.current = () => settle('cancelled')
            })
            const switched = Promise.resolve()
                .then(() => world.select(`person:${person}`))
                .catch(() => false)
                .then((made) => (made ? ('made' as const) : ('refused' as const)))
            return Promise.race([switched, cancelled])
        },
        closeStage: () => {
            cancelSwitchRef.current = null
            setCastStage(null)
        },
        holdStep: () => {
            holdStepRef.current = true
        },
    }

    function goto(tourId: string, next: number) {
        const target = appTours.find((candidate) => candidate.id === tourId)
        const step = target?.steps[next]
        if (!target || !step) return
        // An engine another mount idled drives again only once it holds the driver, which stops that other one.
        if (claimRef.current) reclaimDriver(claimRef.current)
        cancelScript()
        const token = (runTokenRef.current += 1)
        setActiveId(tourId)
        setIdx(next)
        setDerailed(false)
        setGuardPrompt(false)
        setStarting(false)
        clearStage()
        setReport(null)
        // The vignette lights AFTER the entry script, not before it: the script is usually what puts
        // the target on screen (it navigates, or opens a panel tab), so lighting first would race it —
        // and did, at presentation speed, where the wait timed out before the cursor had finished
        // walking there. It also paces better: dim, then halo, once the cursor arrives.
        setSpotlight(null)
        writeResumeMarker({ tourId, idx: next, misses: missesRef.current })
        stepLocationRef.current = window.location.href
        void runScript(step.script, addMiss, { phase: 'script', stage: bridge }).then(() => {
            if (runTokenRef.current !== token) return
            // The baseline for the derail guard is where the STEP left the viewer, not where it
            // started — a step whose script navigates has moved the story on purpose.
            stepLocationRef.current = window.location.href
            setSpotlight(step.spotlight ?? null)
            // The ghost leaves focus where it typed. Take it back to the page, so a key the viewer presses next
            // scrolls rather than reaching the app's field (the guard holds it either way); the value stays.
            releaseAppFocus()
        })
    }

    function end(stepsRun: number) {
        runTokenRef.current += 1
        cancelScript()
        hideCursor()
        writeResumeMarker(null)
        setReport({ steps: stepsRun, misses: missesRef.current })
        setActiveId(null)
        setIdx(-1)
        setAdvancing(false)
        setSpotlight(null)
        setDerailed(false)
        setGuardPrompt(false)
        setStarting(false)
        clearStage()
    }

    async function start(tourId: string) {
        const target = appTours.find((candidate) => candidate.id === tourId)
        if (!target) return
        // The latest start wins: a start, or a mount's resume, still waiting on an earlier world drives nothing more. An
        // engine another mount idled takes the driver back before it touches the world.
        const token = (runTokenRef.current += 1)
        if (claimRef.current) reclaimDriver(claimRef.current)
        missesRef.current = []
        setMisses([])
        setReport(null)
        // Snapshot first: a tour begins from a world it can describe, not from wherever the last person
        // clicked. On a server host this reloads, and the resume marker takes over.
        writeResumeMarker({ tourId, idx: 0 })
        if (target.snapshot && onSnapshot) {
            setStarting(true)
            // A host that could not produce the world answers false; one whose request failed outright
            // (a network error, a throw) is the same miss, never an unhandled rejection that leaves the
            // resume marker pointing at a tour that never began.
            const snapshot = target.snapshot
            const miss = await trackStart(
                Promise.resolve()
                    .then(() => onSnapshot(snapshot))
                    .catch(() => false as const)
                    .then((produced) => (produced === false ? { action: 'snapshot', target: snapshot } : null)),
            )
            // Unmounted, taken over or started again while the host produced the world: this start drives nothing
            // more (an engine mounted meanwhile carries the miss and resumes the tour).
            if (runTokenRef.current !== token) return
            setStarting(false)
            if (miss) addMiss(miss)
        }
        goto(tourId, 0)
    }

    async function next() {
        if (advancing || !tour) return
        const step = tour.steps[idx]
        const token = runTokenRef.current
        setAdvancing(true)
        // Next DURING an entry script fast-forwards it to completion rather than cancelling it: a
        // cancelled script leaves a half-typed form on screen, which reads as a bug.
        if (isDriving()) {
            requestFastForward()
            while (isDriving()) await new Promise((resolve) => setTimeout(resolve, 60))
            if (runTokenRef.current !== token) return
        }
        // Move the resume marker BEFORE the advance script runs. Every submission lives in `advance`,
        // and on a server host some of them reload the page (a feature flag, a person switch) — writing
        // the marker first is the difference between coming back on the next beat and replaying the
        // action that caused the reload.
        writeResumeMarker(
            idx + 1 < tour.steps.length ? { tourId: tour.id, idx: idx + 1, misses: missesRef.current } : null,
        )
        holdStepRef.current = false
        if (step?.advance) {
            setSpotlight(null) // the vignette lifts before the cursor clicks through it
            await runScript(step.advance, addMiss, { phase: 'advance', stage: bridge })
        }
        // Exit (or anything else that moved the tour) while this awaited: that already settled the tour.
        if (runTokenRef.current !== token) return
        // The step's switch did not happen: the next step's story is about someone the viewer has not become, so stay
        // here (the miss says why) and put the resume marker back, so Next tries again.
        if (holdStepRef.current) {
            writeResumeMarker({ tourId: tour.id, idx, misses: missesRef.current })
            setAdvancing(false)
            hideCursor()
            setSpotlight(step?.spotlight ?? null)
            return
        }
        setAdvancing(false)
        if (idx >= tour.steps.length - 1) end(tour.steps.length)
        else goto(tour.id, idx + 1)
    }

    function back() {
        if (idx > 0 && !advancing && tour) goto(tour.id, idx - 1)
    }

    /**
     * A viewer clicked the page while the tour runs: the click landed on the shield, never on the app. On the step's
     * own advance target it is Next (the ghost then makes the click); anywhere else it raises the prompt.
     */
    function onShieldPoint(x: number, y: number) {
        if (!touring) return
        const target = advanceTarget(steps[idx])
        if (target && !advancing && !guardPrompt && pointIsOn(x, y, target)) {
            void next()
            return
        }
        setGuardPrompt(true)
    }

    function resume() {
        setDerailed(false)
        if (!tour) return
        const home = stepLocationRef.current
        // Hash routing lands back in place without a reload; a real navigation reloads, and the resume
        // marker restarts the tour on the same step.
        if (home && window.location.href !== home) window.location.assign(home)
        goto(tour.id, idx)
    }

    useEffect(() => {
        // One engine per page: this mount takes the driver over, and an engine still mounted is idled, so its
        // pending scripts and continuations (each checks the run token) drive nothing more.
        const claim = claimDriver(() => {
            runTokenRef.current += 1
            setActiveId(null)
            setIdx(-1)
            setAdvancing(false)
            setSpotlight(null)
            setDerailed(false)
            setGuardPrompt(false)
            setStarting(false)
            clearStage()
        })
        claimRef.current = claim
        // Mount-only external-system reads: the persisted Fast preference, and a tour interrupted by a
        // reload (a snapshot restore, a person switch, a flag flip — all of which reload a server host).
        const storedFast = readStoredFast()
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setFast(storedFast)
        setDriverSpeed(storedFast ? FAST_SPEED : 1)
        const marker = readResumeMarker()
        const resumable = marker && appTours.some((candidate) => candidate.id === marker.tourId)
        const starting = pendingStart()
        if (marker && resumable && starting) {
            // A start was in flight when this engine mounted: resume once its world is built, with its miss.
            const token = runTokenRef.current
            void starting.then((miss) => {
                if (runTokenRef.current !== token) return
                const current = readResumeMarker()
                if (current) carryMisses(current)
                if (miss) addMiss(miss)
                if (current?.tourId === marker.tourId) goto(current.tourId, current.idx)
            })
        } else if (marker && resumable) {
            carryMisses(marker)
            goto(marker.tourId, marker.idx)
        }
        return () => {
            // Unmounted: nothing this engine started may drive again. The resume marker stays, so the engine that
            // mounts next (a remounted host) resumes the step.
            runTokenRef.current += 1
            releaseDriver(claim)
        }
        // Intentionally mount-only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        // The cursor is position:fixed, so the viewer's own scrolling makes its coordinates a lie —
        // hide it, and let the driver's next move bring it back.
        const onScroll = () => {
            if (idxRef.current >= 0 && !isDriving()) hideCursor()
        }
        window.addEventListener('scroll', onScroll)
        window.addEventListener('wheel', onScroll, { passive: true })
        return () => {
            window.removeEventListener('scroll', onScroll)
            window.removeEventListener('wheel', onScroll)
        }
    }, [])

    useEffect(() => {
        // The DERAIL GUARD. The template this is ported from wrapped the app's one navigation
        // function; this codebase has two hosts with two routers (hash and Next), so the guard watches
        // the LOCATION instead: if it moves while the driver is idle, the viewer went somewhere the
        // story did not, and the bar offers them the way back. The click guard (the shield) now keeps a
        // viewer's clicks off the app, so what is left for this to see is what the shield cannot: the
        // browser's Back button and the address bar.
        if (!touring) return
        let last = window.location.href
        const id = setInterval(() => {
            // A script held by the prompt is not driving: a navigation then is the viewer's (the Back button).
            if (isDriving() && !isDriverPaused()) {
                last = window.location.href
                return
            }
            if (window.location.href !== last) {
                last = window.location.href
                setDerailed(true)
            }
        }, DERAIL_POLL_MS)
        return () => clearInterval(id)
    }, [touring])

    useEffect(() => {
        // The vignette: dim the page, halo the target. The backdrop renders only once the target is
        // actually there, so a stale selector never leaves the page dimmed with nothing lit — and it
        // is recorded as a miss, because a spotlight that stopped pointing at anything is exactly the
        // rot this gate exists to catch.
        if (!spotlight || !touring) {
            // Syncing an external system (the DOM styles this effect owns) back to "nothing lit" — the
            // legitimate case the set-state-in-effect rule carves out.
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setSpotlit(false)
            return
        }
        let target: HTMLElement | null = null
        let halo: Animation | undefined
        let previous: { position: string; zIndex: string } | null = null
        const deadline = Date.now() + SPOTLIGHT_TIMEOUT_MS
        const poll = setInterval(() => {
            const el = document.querySelector<HTMLElement>(spotlight)
            if (!el) {
                if (Date.now() > deadline) {
                    clearInterval(poll)
                    addMiss({ action: 'spotlight', target: spotlight })
                }
                return
            }
            clearInterval(poll)
            target = el
            previous = { position: el.style.position, zIndex: el.style.zIndex }
            // Lift the target above the backdrop. `static` cannot take a z-index, so it becomes
            // relative — the smallest change that makes stacking work on an arbitrary element.
            if (getComputedStyle(el).position === 'static') el.style.position = 'relative'
            el.style.zIndex = '1150'
            halo = el.animate(
                [
                    { boxShadow: '0 0 0 6px rgba(252,196,25,.75), 0 0 60px 10px rgba(252,196,25,.35)' },
                    { boxShadow: '0 0 0 11px rgba(252,196,25,.5), 0 0 70px 16px rgba(252,196,25,.22)' },
                    { boxShadow: '0 0 0 6px rgba(252,196,25,.75), 0 0 60px 10px rgba(252,196,25,.35)' },
                ],
                { duration: 1500, iterations: Infinity },
            )
            setSpotlit(true)
            try {
                el.scrollIntoView({ block: 'center', behavior: 'smooth' })
            } catch {
                // no layout engine (unit tests) — the halo is still attached
            }
        }, SPOTLIGHT_POLL_MS)
        return () => {
            clearInterval(poll)
            halo?.cancel()
            if (target && previous) {
                target.style.position = previous.position
                target.style.zIndex = previous.zIndex
            }
            setSpotlit(false)
        }
    }, [addMiss, spotlight, touring])

    useEffect(() => {
        // Keep the bar from covering the bottom of the page while a tour runs — the same trick the
        // template used, minus a stylesheet.
        if (!touring && !report) return
        const previous = document.body.style.paddingBottom
        document.body.style.paddingBottom = '150px'
        return () => {
            document.body.style.paddingBottom = previous
        }
    }, [touring, report])

    // The keyboard guard's way to Next: the listener is registered once per tour, and Next must be this render's.
    const nextRef = useRef(next)
    useEffect(() => {
        nextRef.current = next
    })

    // Read by the keyboard guard, registered once per tour: Enter is not Next while the prompt is asking.
    const guardPromptRef = useRef(guardPrompt)
    useEffect(() => {
        guardPromptRef.current = guardPrompt
    }, [guardPrompt])

    useEffect(() => {
        // The KEYBOARD half of the click guard (the shield is the pointer half). Capture phase on the window, so a
        // key aimed at the page is decided before the app's own handlers see it.
        if (!guarding) return
        const onKeyDown = (event: KeyboardEvent) => {
            const verdict = guardKey(event)
            if (verdict === 'pass') return
            event.preventDefault()
            event.stopPropagation()
            // With the prompt up, Esc from anywhere is Continue (inside the dialog, its own handler says so), and
            // nothing else moves the tour.
            if (guardPromptRef.current) {
                if (verdict === 'prompt') setGuardPrompt(false)
                return
            }
            if (verdict === 'next') void nextRef.current()
            if (verdict === 'prompt') setGuardPrompt(true)
        }
        // The same key's keyup and keypress, held with it: a browser that clicks a button on Space's keyup, or an
        // app that listens for either, must not act on a key the guard held.
        const onKeyOther = (event: KeyboardEvent) => {
            if (guardKey(event) === 'pass') return
            event.preventDefault()
            event.stopPropagation()
        }
        // The INPUT guard: what a key with a modifier, a paste, a cut or a drop would write into the field the ghost
        // left focused. The ghost's own typing sets the value and fires `input`, never these.
        const onWrite = (event: Event) => {
            if (atTourControl(event)) return
            event.preventDefault()
            event.stopPropagation()
        }
        // An input method's composition cannot be cancelled (its `beforeinput` is not cancelable): end it by taking
        // focus away from the field it began in.
        const onCompose = (event: Event) => {
            if (atTourControl(event)) return
            if (event.target instanceof HTMLElement) event.target.blur()
        }
        const writes = ['beforeinput', 'paste', 'cut', 'drop'] as const
        window.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('keyup', onKeyOther, true)
        window.addEventListener('keypress', onKeyOther, true)
        for (const kind of writes) window.addEventListener(kind, onWrite, true)
        window.addEventListener('compositionstart', onCompose, true)
        return () => {
            window.removeEventListener('compositionstart', onCompose, true)
            window.removeEventListener('keydown', onKeyDown, true)
            window.removeEventListener('keyup', onKeyOther, true)
            window.removeEventListener('keypress', onKeyOther, true)
            for (const kind of writes) window.removeEventListener(kind, onWrite, true)
        }
    }, [guarding])

    useEffect(() => {
        // The prompt pauses the ghost where it is: a script that went on typing would pull focus out of the dialog,
        // and one that went on clicking would change the world while the viewer is being asked.
        setDriverPaused(touring && guardPrompt)
        return () => setDriverPaused(false)
    }, [touring, guardPrompt])

    useEffect(() => {
        // Frames are out of the guard's reach: a key inside one never reaches this window, and Tab can walk into it
        // (an actor's frame has buttons that act on the world). While a tour runs every frame on the page is inert,
        // which the driver never needs (it cannot reach into a frame either); the ones this made inert are restored.
        if (!guarding) return
        const made = new Set<Element>()
        const settle = () => {
            for (const frame of document.querySelectorAll('iframe')) {
                if (frame.hasAttribute('inert') || frame.closest(`[${TOUR_CONTROL_ATTR}]`)) continue
                frame.setAttribute('inert', '')
                made.add(frame)
            }
        }
        settle()
        const observer = new MutationObserver(settle)
        observer.observe(document.body, { childList: true, subtree: true })
        return () => {
            observer.disconnect()
            for (const frame of made) frame.removeAttribute('inert')
        }
    }, [guarding])

    const onFastChange = useCallback((value: boolean) => {
        setFast(value)
        setDriverSpeed(value ? FAST_SPEED : 1)
        try {
            window.localStorage.setItem(FAST_KEY, String(value))
        } catch {
            // preference only
        }
    }, [])

    const tab: ToursAppProps | undefined =
        appTours.length === 0
            ? undefined
            : {
                  tours: appTours.map((candidate) => ({
                      id: candidate.id,
                      title: t(candidate.titleKey),
                      summary: t(candidate.summaryKey),
                  })),
                  activeId,
                  fast,
                  onFastChange,
                  onStart: (tourId: string) => void start(tourId),
              }

    const step = touring ? steps[idx] : undefined

    // What the running tour narrows the Simulator to (#521): its cast, its tabs, its work, and whether the pill shows.
    const focus: SimulatorFocus | undefined =
        touring && tour
            ? {
                  ...(tour.cast ? { people: tour.cast.map((member) => `person:${member.person}`) } : {}),
                  ...(tour.tabs ? { tabs: tour.tabs } : {}),
                  ...(tour.focus?.jobs ? { jobKinds: tour.focus.jobs } : {}),
                  ...(tour.hideSimulator ? { pill: 'hidden' as const } : {}),
              }
            : undefined

    // The cast switcher's tiles: who each cast member is in the world (name, address), and their part in this tour.
    const viewpoint = source?.viewpoint() ?? null
    const castTiles =
        castStage && tour?.cast && source
            ? tour.cast.flatMap((member) => {
                  const row = source.people().find((candidate) => candidate.key === `person:${member.person}`)
                  return row
                      ? [
                            {
                                person: member.person,
                                name: row.name ?? row.email,
                                email: row.email,
                                role: t(member.roleKey),
                                current: viewpoint === row.key,
                            },
                        ]
                      : []
              })
            : null

    return {
        tab,
        focus,
        expandRequest,
        overlay: (
            <TourOverlay
                active={touring}
                shielded={touring || starting}
                stepIndex={Math.max(idx, 0)}
                total={steps.length}
                narration={step ? t.rich(step.textKey, { b: (chunks) => <b>{chunks}</b> }) : null}
                advancing={advancing}
                spotlit={spotlit}
                misses={misses}
                derailed={derailed}
                report={report}
                onNext={() => void next()}
                onBack={back}
                onExit={() => end(idx + 1)}
                onResume={resume}
                onDismissReport={() => setReport(null)}
                onShieldPoint={onShieldPoint}
                guardPrompt={guardPrompt}
                onGuardContinue={() => setGuardPrompt(false)}
                onGuardLeave={() => {
                    setGuardPrompt(false)
                    end(idx + 1)
                }}
                fast={fast}
                onFastChange={onFastChange}
                cast={castTiles && castStage ? { tiles: castTiles, target: castStage.target } : null}
                onStageEscape={() => setGuardPrompt(true)}
                onToggleSimulator={
                    touring && tour?.hideSimulator ? () => setExpandRequest((count) => count + 1) : undefined
                }
            />
        ),
    }
}
