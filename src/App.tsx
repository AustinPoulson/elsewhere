import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent, ChangeEvent } from 'react';
import { Icon } from './Icons';
import { CarryController } from './app/carry';
import { StirController } from './app/stir';
import { SimulationClock } from './app/clock';
import { SAVE_KEY, WorldSession, type SaveStorage } from './app/session';
import { SHOWER_STUDY } from './app/study';
import { TidepoolRenderer } from './render/TidepoolRenderer';
import { cargoMiteDisplayPoint } from './render/cargoMiteDisplay';
import {
  catchUpShouldShowProgress,
  catchUpWorldChunked,
  planCatchUp,
  shouldPresentJournal,
  type CatchUpJournal,
  type CatchUpPlan,
} from './world/catchup';
import { addLight, createWorld, getStats, releaseNestPigment, stepWorld } from './world/simulation';
import { eraById, isReviewedEraId, namedEras } from './world/era-catalog';
import { keepLiveEra, MAX_ERA_CATALOG_BYTES, MAX_NAMED_ERAS, type NamedEra } from './world/eras';
import {
  addKeptEra,
  nextKeptEraId,
  readKeptEras,
  removeKeptEra,
  shelfRoom,
  writeKeptEras,
  type KeptEraShelf,
  type ShelfRoom,
} from './world/kept-eras';
import { restoreWorld, serializeWorld } from './world/persistence';
import { callRain, effectiveWeather } from './world/weather';
import { getDaylight } from './world/environment/daylight';
import { inDeepWater } from './world/environment/depth';
import { inStrandline, strandlineNote } from './world/environment/strandline';
import { MINERAL_SEAM } from './world/environment/mineral-seam';
import { lockedColorReturning } from './world/environment/locked-return';
import { looseColorSettling } from './world/environment/precipitation';
import { unusedNestsSlumping } from './world/environment/nest-slump';
import { unusedRemainsSlumping } from './world/environment/remain-slump';
import { getSeason } from './world/environment/seasons';
import { tideNote } from './world/environment/tide';
import { describeBulk, describeDrive } from './world/traits';
import { MAX_CURRENTS } from './world/actions/current';
import { FOSSIL_LABEL } from './world/species/fossils';
import { OPENING_POOL } from './world/habitat';
import { describeChronicle } from './world/chronicle';
import { describeShoreMemory, settleAwayTraces, visibleAwayTraces, type AwayTrace } from './world/traces';
import { isInPool, LIMITS, WORLD_HEIGHT, WORLD_WIDTH } from './world/types';
import type { Point, ShoreMemory, Tool, World } from './world/types';

type PoolControls = {
  paused: boolean;
  tool: Tool;
  selectedId: number | null;
  hintVisible: boolean;
  cursor: Point | null;
  keyboard: boolean;
};
type Panel = 'guide' | 'specimen' | 'pocket' | 'eras' | null;
type Visit = 'live' | 'study' | 'era';
function loadKeptShelf(): KeptEraShelf {
  try {
    return readKeptEras(localStorage);
  } catch {
    return { eras: [], files: [] };
  }
}
function shelfFullNotice(room: ShelfRoom): string {
  if (room === 'full-bytes') {
    return 'The shelf has reached its 4 MB bound. Remove one of your kept eras to make room. Reviewed worlds stay.';
  }
  return 'The shelf already holds eight eras. Remove one of your kept eras to make room. Reviewed worlds stay.';
}
function localSaveStorage(): SaveStorage {
  try {
    return localStorage;
  } catch {
    return {
      setItem() {
        throw new Error('Storage unavailable');
      },
    };
  }
}
function loadInitialWorld(): {
  world: World;
  remembered: boolean;
  storageAvailable: boolean;
  catchUpPlan: CatchUpPlan;
} {
  try {
    const saved = localStorage.getItem(SAVE_KEY);
    const world = saved ? restoreWorld(saved) : null;
    const loaded = world ?? createWorld();
    const settled = settleAwayTraces(loaded.awayTraces, loaded.shoreMemory, loaded.elapsed);
    loaded.awayTraces = settled.traces;
    loaded.shoreMemory = settled.memory;
    return {
      world: loaded,
      remembered: Boolean(world),
      storageAvailable: true,
      catchUpPlan: planCatchUp(loaded.lastSeenAt, Date.now()),
    };
  } catch {
    const world = createWorld();
    const settled = settleAwayTraces(world.awayTraces, world.shoreMemory, world.elapsed);
    world.awayTraces = settled.traces;
    world.shoreMemory = settled.memory;
    return {
      world,
      remembered: false,
      storageAvailable: false,
      catchUpPlan: planCatchUp(world.lastSeenAt, Date.now()),
    };
  }
}
function timeLabel(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  return `${String(mins).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}
function worldDaysMeta(days: number): string {
  if (days === 0) return 'OPENING';
  const rounded = Math.round(days * 10) / 10;
  const amount = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${amount} WORLD DAY${rounded === 1 ? '' : 'S'}`;
}

function waterPlace(x: number, y: number): string | null {
  if (inStrandline(x, y)) return 'On the strandline';
  return inDeepWater(x, y) ? 'In the deeper water' : null;
}

export function App() {
  const [initial] = useState(loadInitialWorld);
  const worldRef = useRef(initial.world);
  const sessionRef = useRef(new WorldSession<PoolControls>(initial.world));
  const [visit, setVisit] = useState<Visit>('live');
  const [keptShelf, setKeptShelf] = useState<KeptEraShelf>(loadKeptShelf);
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<TidepoolRenderer | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const panelReturnFocusRef = useRef<HTMLElement | null>(null);
  const resetRef = useRef<HTMLDialogElement>(null);
  const resetTriggerRef = useRef<HTMLElement | null>(null);
  const eraRef = useRef<HTMLDialogElement>(null);
  const eraTriggerRef = useRef<HTMLElement | null>(null);
  const keepRef = useRef<HTMLDialogElement>(null);
  const keepTriggerRef = useRef<HTMLElement | null>(null);
  const removeRef = useRef<HTMLDialogElement>(null);
  const removeTriggerRef = useRef<HTMLElement | null>(null);
  const [pendingEraId, setPendingEraId] = useState<string | null>(null);
  const [pendingKeep, setPendingKeep] = useState(false);
  const [pendingRemoveId, setPendingRemoveId] = useState<string | null>(null);
  const journalRef = useRef<HTMLDialogElement>(null);
  const catchingUpRef = useRef(initial.catchUpPlan.reason === 'ready');
  const catchUpLockRef = useRef(false);
  const [catchUpProgress, setCatchUpProgress] = useState<{ done: number; total: number } | null>(null);
  const [journal, setJournal] = useState<CatchUpJournal | null>(null);
  const [awayTraces, setAwayTraces] = useState<AwayTrace[]>(() => initial.world.awayTraces);
  const tracesRef = useRef<AwayTrace[]>(initial.world.awayTraces);
  const [shoreMemory, setShoreMemory] = useState<ShoreMemory[]>(() => initial.world.shoreMemory);
  const [reducedMotion, setReducedMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [paused, setPaused] = useState(reducedMotion);
  const [tool, setTool] = useState<Tool>('light');
  const [panel, setPanel] = useState<Panel>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [stats, setStats] = useState(() => getStats(initial.world));
  const [chronicleLines, setChronicleLines] = useState(() => describeChronicle(initial.world.lineageChronicle));
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [storageAvailable, setStorageAvailable] = useState(initial.storageAvailable);
  const [notice, setNoticeState] = useState(
    initial.remembered && initial.catchUpPlan.reason !== 'ready'
      ? 'Your tidepool remembers you.'
      : initial.remembered
        ? ''
        : 'Leave a little light. See what follows.',
  );
  const [feedback, setFeedback] = useState('');
  function setNotice(message: string): void {
    setNoticeState(message);
    setFeedback(message);
  }
  function rememberTraces(traces: AwayTrace[], memory: ShoreMemory[] = worldRef.current.shoreMemory): void {
    tracesRef.current = traces;
    setAwayTraces(traces);
    setShoreMemory(memory);
    rendererRef.current?.setAwayTraces(traces);
  }
  const controlsRef = useRef({ paused, tool, selectedId, reducedMotion });
  controlsRef.current = { paused, tool, selectedId, reducedMotion };
  const cursorRef = useRef<Point | null>(null);
  const heldRef = useRef(false);
  const carryRef = useRef(new CarryController());
  const stirRef = useRef(new StirController());
  const [stirring, setStirring] = useState(false);
  const pointerOwnerRef = useRef<number | null>(null);
  const lookingRef = useRef<{ x: number; y: number } | null>(null);
  const [carrying, setCarrying] = useState(false);
  const keyboardRef = useRef(false);
  const lastPlaceRef = useRef(0);
  const [hintVisible, setHintVisible] = useState(!initial.remembered);

  function cancelCarry(announce = false): void {
    const hadSource = carryRef.current.state !== null;
    const hadStroke = stirRef.current.state !== null;
    stirRef.current.cancel();
    setStirring(false);
    carryRef.current.cancel();
    pointerOwnerRef.current = null;
    setCarrying(false);
    if (announce && (hadSource || hadStroke))
      setNotice(hadStroke ? 'The stroke is gone. The water is unchanged.' : 'Light left where it was.');
  }
  function chooseTool(next: Tool): void {
    cancelCarry();
    heldRef.current = false;
    setTool(next);
  }
  function beginCarry(point: Point, input: 'pointer' | 'keyboard'): void {
    if (carryRef.current.begin(worldRef.current, point.x, point.y, input)) {
      setCarrying(true);
      setHintVisible(false);
      setNotice(
        input === 'pointer'
          ? 'Carry this light across the water. Release to set it down.'
          : 'Light held. Move with arrows, Enter to set down, Escape to cancel.',
      );
    } else setNotice('Choose an existing light to carry. Leave a little light first if the pool is dark.');
  }
  function finishCarry(point: Point): void {
    carryRef.current.update(point.x, point.y);
    const moved = carryRef.current.commit(worldRef.current);
    pointerOwnerRef.current = null;
    setCarrying(false);
    if (moved) {
      setStats(getStats(worldRef.current));
      saveWorld();
      setNotice('The same light, in a new place. Watch the lucents follow.');
    } else setNotice('Light stayed where it was. Choose a living light and set it inside the shore.');
  }

  function beginStir(point: Point, input: 'pointer' | 'keyboard'): void {
    cancelCarry();
    if (stirRef.current.begin(worldRef.current, point, input)) {
      setStirring(true);
      setHintVisible(false);
      setNotice(
        input === 'pointer'
          ? 'Draw a short path through the water, then release.'
          : 'Stroke started. Move with arrows, Enter to stir, Escape to cancel.',
      );
    } else setNotice('Begin your stroke inside the shoreline.');
  }
  function finishStir(point: Point): void {
    stirRef.current.update(point);
    const result = stirRef.current.commit(worldRef.current);
    pointerOwnerRef.current = null;
    setStirring(false);
    if (result.status === 'applied') {
      setStats(getStats(worldRef.current));
      saveWorld();
      setNotice(
        controlsRef.current.paused
          ? 'A current is waiting. Resume to carry life and color.'
          : 'Water follows your touch. Watch creatures and loose color drift.',
      );
    } else if (result.status === 'full')
      setNotice('Three currents are already moving. Let the water settle before stirring again.');
    else if (result.status === 'exhausted') setNotice('This world has no room for another current.');
    else setNotice('Draw a short stroke inside the shore: one to ten arrow steps. A tap leaves the water still.');
  }

  function rememberWorldStats(world: World = worldRef.current): void {
    setStats(getStats(world));
    setChronicleLines(describeChronicle(world.lineageChronicle));
  }

  function inviteRain(): void {
    if (!ready) return;
    heldRef.current = false;
    cancelCarry();
    const result = callRain(worldRef.current);
    setStats(getStats(worldRef.current));
    if (result.status === 'called') {
      saveWorld();
      setNotice(
        controlsRef.current.paused
          ? 'A shower is waiting. Resume to let its light spread.'
          : 'A passing shower answers. Existing light will reach a little farther.',
      );
    } else
      setNotice(
        `Let the water rest for ${Math.ceil(result.secondsRemaining)} world seconds before calling again. Pause holds this rest, too.`,
      );
  }

  function saveWorld(): void {
    if (sessionRef.current.preview || catchingUpRef.current) return;
    if (!document.hidden) worldRef.current.lastSeenAt = Date.now();
    try {
      setStorageAvailable(sessionRef.current.save(localStorage) === 'saved');
    } catch {
      setStorageAvailable(false);
    }
  }

  async function runCatchUp(plan: CatchUpPlan): Promise<void> {
    if (catchUpLockRef.current) return;
    if (sessionRef.current.preview || plan.reason !== 'ready') {
      catchingUpRef.current = false;
      setCatchUpProgress(null);
      if (!sessionRef.current.preview) worldRef.current.lastSeenAt = Date.now();
      return;
    }
    catchUpLockRef.current = true;
    catchingUpRef.current = true;
    const startedAt = performance.now();
    let progressVisible = false;
    try {
      const report = await catchUpWorldChunked(worldRef.current, plan, {
        onProgress(done, total) {
          if (progressVisible || catchUpShouldShowProgress(performance.now() - startedAt, done, total)) {
            progressVisible = true;
            setCatchUpProgress({ done, total });
          }
        },
      });
      worldRef.current.lastSeenAt = Date.now();
      rememberTraces(worldRef.current.awayTraces, worldRef.current.shoreMemory);
      setCatchUpProgress(null);
      rememberWorldStats();
      catchingUpRef.current = false;
      saveWorld();
      if (shouldPresentJournal(plan, report.events)) {
        setJournal(report.journal);
        setNotice('The pool lived while you were away.');
      } else {
        setNotice('The pool moved on a little while you were away.');
      }
    } finally {
      catchingUpRef.current = false;
      catchUpLockRef.current = false;
    }
  }

  useEffect(() => {
    let cancelled = false;
    let frame = 0;
    let lastTime = 0;
    let lastStats = 0;
    let revision = sessionRef.current.revision;
    const clock = new SimulationClock();
    const host = hostRef.current!;
    const hidden = () => {
      lastTime = 0;
      heldRef.current = false;
      cancelCarry();
      clock.reset();
      if (document.hidden) {
        cancelAnimationFrame(frame);
        if (!catchingUpRef.current) {
          worldRef.current.lastSeenAt = Date.now();
          saveWorld();
        }
      } else if (rendererRef.current) {
        void (async () => {
          if (!sessionRef.current.preview) {
            await runCatchUp(planCatchUp(worldRef.current.lastSeenAt, Date.now()));
          }
          if (!cancelled && rendererRef.current && !document.hidden && !catchingUpRef.current) {
            frame = requestAnimationFrame(tick);
          }
        })();
      }
    };
    const tick = (now: number) => {
      if (cancelled || document.hidden || catchingUpRef.current) return;
      const renderer = rendererRef.current;
      if (!renderer) return;
      if (revision !== sessionRef.current.revision) {
        revision = sessionRef.current.revision;
        clock.reset();
        lastTime = 0;
        lastStats = 0;
      }
      const delta = lastTime ? (now - lastTime) / 1000 : 0;
      lastTime = now;
      if (!controlsRef.current.paused) clock.advance(delta, (dt) => stepWorld(worldRef.current, dt));
      else clock.reset();
      if (
        heldRef.current &&
        controlsRef.current.tool === 'light' &&
        cursorRef.current &&
        now - lastPlaceRef.current > 180
      ) {
        addLight(worldRef.current, cursorRef.current.x, cursorRef.current.y);
        lastPlaceRef.current = now;
      }
      const carried = carryRef.current.state;
      if (carried && !worldRef.current.lights.some((light) => light.id === carried.sourceId && light.energy > 0.01)) {
        cancelCarry();
        setNotice('That light has faded. Choose another to carry.');
      }
      renderer.render(
        worldRef.current,
        controlsRef.current.selectedId,
        cursorRef.current,
        controlsRef.current.tool,
        carryRef.current.state?.sourceId ?? null,
        stirRef.current.state,
      );
      if (now - lastStats > 450) {
        const beforeMarks = worldRef.current.awayTraces.length;
        const beforeMemory = worldRef.current.shoreMemory.length;
        const settled = settleAwayTraces(
          worldRef.current.awayTraces,
          worldRef.current.shoreMemory,
          worldRef.current.elapsed,
        );
        worldRef.current.awayTraces = settled.traces;
        worldRef.current.shoreMemory = settled.memory;
        if (settled.traces.length !== beforeMarks || settled.memory.length !== beforeMemory) {
          rememberTraces(settled.traces, settled.memory);
        }
        rememberWorldStats();
        lastStats = now;
      }
      // A paused world still responds to cursor and tool changes.
      frame = requestAnimationFrame(tick);
    };
    function startLoop(): void {
      if (!cancelled && rendererRef.current && !document.hidden && !catchingUpRef.current) {
        frame = requestAnimationFrame(tick);
      }
    }
    void (async () => {
      if (initial.catchUpPlan.reason === 'ready' && !sessionRef.current.preview) {
        await runCatchUp(initial.catchUpPlan);
      } else if (!sessionRef.current.preview && worldRef.current.lastSeenAt == null) {
        worldRef.current.lastSeenAt = Date.now();
      }
      startLoop();
    })();
    TidepoolRenderer.create(host)
      .then((renderer) => {
        if (cancelled) {
          renderer.destroy();
          return;
        }
        rendererRef.current = renderer;
        renderer.setReducedMotion(controlsRef.current.reducedMotion);
        renderer.setAwayTraces(tracesRef.current);
        setReady(true);
        startLoop();
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'The tidepool could not open.');
      });
    document.addEventListener('visibilitychange', hidden);
    const pagehide = () => saveWorld();
    window.addEventListener('pagehide', pagehide);
    const saveTimer = window.setInterval(saveWorld, 5000);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      clearInterval(saveTimer);
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', pagehide);
      rendererRef.current?.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => {
      setReducedMotion(query.matches);
      if (query.matches) setPaused(true);
    };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 4500);
    return () => clearTimeout(timer);
  }, [feedback]);
  useEffect(() => {
    if (pendingEraId) eraRef.current?.showModal();
  }, [pendingEraId]);
  useEffect(() => {
    if (pendingKeep) keepRef.current?.showModal();
  }, [pendingKeep]);
  useEffect(() => {
    if (pendingRemoveId) removeRef.current?.showModal();
  }, [pendingRemoveId]);
  useEffect(() => {
    rendererRef.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion, ready]);
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !ready) return;
    function onWheel(event: WheelEvent): void {
      event.preventDefault();
      rendererRef.current?.zoomAt(event.deltaY < 0 ? 1.08 : 1 / 1.08);
    }
    host.addEventListener('wheel', onWheel, { passive: false });
    return () => host.removeEventListener('wheel', onWheel);
  }, [ready]);
  useEffect(() => {
    if (!panel) return;
    const previousFocus = document.activeElement as HTMLElement;
    panelRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => {
      const returnFocus = panelReturnFocusRef.current ?? previousFocus;
      panelReturnFocusRef.current = null;
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, [panel]);
  useEffect(() => {
    const dialog = journalRef.current;
    if (!dialog) return;
    if (catchUpProgress || journal) {
      if (!dialog.open) dialog.showModal();
      const focus = dialog.querySelector<HTMLButtonElement>('button');
      focus?.focus();
    } else if (dialog.open) dialog.close();
  }, [catchUpProgress, journal]);
  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPanel(null);
        setSelectedId(null);
        heldRef.current = false;
        lookingRef.current = null;
        cancelCarry(true);
        return;
      }
      if (
        resetRef.current?.open ||
        journalRef.current?.open ||
        catchingUpRef.current ||
        panelRef.current?.contains(event.target as Node)
      )
        return;
      const target = event.target as HTMLElement;
      if (target.closest('button,input,select,textarea,a') || target.isContentEditable || target === hostRef.current)
        return;
      if (event.key.toLowerCase() === 'l') chooseTool('light');
      if (event.key.toLowerCase() === 'o') chooseTool('observe');
      if (event.key.toLowerCase() === 'm') chooseTool('carry');
      if (event.key.toLowerCase() === 's') chooseTool('stir');
      if (event.key.toLowerCase() === 'r') inviteRain();
      if (event.code === 'Space') {
        event.preventDefault();
        setPaused((value) => !value);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [ready]);

  function activateAt(point: Point): void {
    if (!ready) return;
    if (tool === 'stir') {
      if (stirRef.current.state) finishStir(point);
      else beginStir(point, 'keyboard');
    } else if (tool === 'carry') {
      if (carryRef.current.state) finishCarry(point);
      else beginCarry(point, 'keyboard');
    } else if (tool === 'light') {
      if (addLight(worldRef.current, point.x, point.y)) {
        setHintVisible(false);
        setNotice('Light left in the water. The lucents will find it.');
        setStats(getStats(worldRef.current));
      } else if (isInPool(point.x, point.y)) setNotice('The pool is full of light. Let the lucents feed for a moment.');
      else setNotice('Leave your light inside the shoreline.');
    } else {
      let nearest = null;
      const origin = rendererRef.current!.screenToWorld(0, 0);
      const unit = rendererRef.current!.screenToWorld(1, 0);
      let distance = Math.max(48, Math.hypot(unit.x - origin.x, unit.y - origin.y) * 24);
      for (const organism of [
        ...worldRef.current.organisms,
        ...worldRef.current.grazers,
        ...worldRef.current.skimmers,
        ...worldRef.current.reedwells,
        ...worldRef.current.rainbells,
        ...worldRef.current.siltstitchers,
        ...worldRef.current.glassLimpets,
        ...worldRef.current.marlgrubs,
      ]) {
        const d = Math.hypot(organism.x - point.x, organism.y - point.y);
        if (d < distance) {
          nearest = organism;
          distance = d;
        }
      }
      for (const mite of worldRef.current.cargoMites) {
        const display = cargoMiteDisplayPoint(worldRef.current, mite);
        const d = Math.hypot(display.x - point.x, display.y - point.y);
        if (d < distance) {
          nearest = mite;
          distance = d;
        }
      }
      let nearestRemain = null;
      for (const remain of worldRef.current.remains) {
        const d = Math.hypot(remain.x - point.x, remain.y - point.y);
        if (d < Math.max(distance, remain.radius + 12) && d < distance) {
          nearestRemain = remain;
          distance = d;
        }
      }
      let nearestFossil = null;
      for (const fossil of worldRef.current.fossils) {
        const d = Math.hypot(fossil.x - point.x, fossil.y - point.y);
        if (d < Math.max(distance, fossil.radius + 14) && d < distance) {
          nearestFossil = fossil;
          distance = d;
        }
      }
      const chosen = nearest ?? nearestRemain ?? nearestFossil;
      setSelectedId(chosen?.id ?? null);
      if (chosen) {
        setPanel('specimen');
        setNotice(
          chosen.species === 'grazer'
            ? 'A keeper of borrowed colors.'
            : chosen.species === 'skimmer'
              ? 'A prism skimmer, turning color into light.'
              : chosen.species === 'reedwell'
                ? 'A rooted reedwell, gathering daylight.'
                : chosen.species === 'rainbell'
                  ? 'A rainbell, drawing food through water.'
                  : chosen.species === 'siltstitcher'
                    ? 'A siltstitcher, bearing color away from its nest.'
                    : chosen.species === 'glassLimpet'
                      ? 'A glass limpet, catching food carried by water.'
                      : chosen.species === 'cargoMite'
                        ? 'A cargo mite, feeding on color in a grazer’s bundle.'
                        : chosen.species === 'marlgrub'
                          ? 'A marlgrub, feeding on what death left behind.'
                          : chosen.species === 'remain'
                            ? 'Settled remains, slowly returning to the floor.'
                            : chosen.species === 'fossil'
                              ? 'A fossil, color that stayed after a lineage ended.'
                              : 'A lucent, briefly known.',
        );
      } else setNotice('Touch a living inhabitant, a remnant, or a fossil on the floor.');
    }
  }
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (
      !ready ||
      !event.isPrimary ||
      pointerOwnerRef.current !== null ||
      (event.pointerType === 'mouse' && event.button !== 0)
    )
      return;
    const point = rendererRef.current!.screenToWorld(event.clientX, event.clientY);
    cursorRef.current = point;
    keyboardRef.current = false;
    hostRef.current?.focus({ preventScroll: true });
    if (tool !== 'stir' && tool !== 'carry' && !isInPool(point.x, point.y)) {
      lookingRef.current = { x: event.clientX, y: event.clientY };
      pointerOwnerRef.current = event.pointerId;
      setHintVisible(false);
    } else if (tool === 'stir') {
      beginStir(point, 'pointer');
      if (stirRef.current.state) pointerOwnerRef.current = event.pointerId;
    } else if (tool === 'carry') {
      cancelCarry();
      beginCarry(point, 'pointer');
      if (carryRef.current.state) pointerOwnerRef.current = event.pointerId;
    } else activateAt(point);
    heldRef.current = tool === 'light' && lookingRef.current === null;
    lastPlaceRef.current = performance.now();
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!ready || !event.isPrimary || (pointerOwnerRef.current !== null && pointerOwnerRef.current !== event.pointerId))
      return;
    keyboardRef.current = false;
    if (lookingRef.current) {
      rendererRef.current!.panByScreen(event.clientX - lookingRef.current.x, event.clientY - lookingRef.current.y);
      lookingRef.current = { x: event.clientX, y: event.clientY };
      return;
    }
    cursorRef.current = rendererRef.current!.screenToWorld(event.clientX, event.clientY);
    if (carryRef.current.state) carryRef.current.update(cursorRef.current.x, cursorRef.current.y);
    stirRef.current.update(cursorRef.current);
  }
  function habitatKey(event: KeyboardEvent<HTMLDivElement>) {
    const point = cursorRef.current ?? { x: OPENING_POOL.x, y: OPENING_POOL.y };
    const renderer = rendererRef.current;
    if (event.key === 'Home') {
      event.preventDefault();
      renderer?.resetView();
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      renderer?.zoomAt(1.08);
      return;
    }
    if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      renderer?.zoomAt(1 / 1.08);
      return;
    }
    if (event.shiftKey && event.key.startsWith('Arrow')) {
      event.preventDefault();
      if (!renderer) return;
      const dx = event.key === 'ArrowRight' ? -48 : event.key === 'ArrowLeft' ? 48 : 0;
      const dy = event.key === 'ArrowDown' ? -48 : event.key === 'ArrowUp' ? 48 : 0;
      renderer.panByScreen(dx, dy);
      return;
    }
    if (event.key.startsWith('Arrow')) {
      event.preventDefault();
      const renderer = rendererRef.current;
      if (!renderer) return;
      const dx = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      const dy = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      const origin = renderer.screenToWorld(0, 0);
      const destination = renderer.screenToWorld(dx, dy);
      const length = Math.hypot(destination.x - origin.x, destination.y - origin.y);
      keyboardRef.current = true;
      cursorRef.current = {
        x: Math.max(0, Math.min(WORLD_WIDTH, point.x + ((destination.x - origin.x) / length) * 24)),
        y: Math.max(0, Math.min(WORLD_HEIGHT, point.y + ((destination.y - origin.y) / length) * 24)),
      };
      if (carryRef.current.state) carryRef.current.update(cursorRef.current.x, cursorRef.current.y);
      stirRef.current.update(cursorRef.current);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      activateAt(point);
    } else if (event.code === 'Space') {
      event.preventDefault();
      setPaused((value) => !value);
    } else if (event.key.toLowerCase() === 'l') chooseTool('light');
    else if (event.key.toLowerCase() === 'o') chooseTool('observe');
    else if (event.key.toLowerCase() === 'm') chooseTool('carry');
    else if (event.key.toLowerCase() === 's') chooseTool('stir');
    else if (event.key.toLowerCase() === 'r') inviteRain();
  }
  function returnNestColor(nestId: number): void {
    const result = releaseNestPigment(worldRef.current, nestId);
    if (result.status === 'released') {
      heldRef.current = false;
      cancelCarry();
      setStats(getStats(worldRef.current));
      saveWorld();
      panelReturnFocusRef.current = hostRef.current;
      setPanel(null);
      setNotice(`${result.amount.toFixed(1)} color returned as six grains. Watch the grazers find them.`);
    } else if (result.status === 'full') {
      setNotice('The floor is full of pigment. Let the grazers gather before returning more.');
    } else if (result.status === 'empty') {
      setNotice('This nest needs a little more color. Leave light nearby and let its grazer gather.');
    } else {
      setNotice('That nest is no longer here. Observe a grazer to find another.');
    }
  }
  function exportSnapshot() {
    const blob = new Blob([serializeWorld(worldRef.current)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${
      sessionRef.current.previewKind === 'era'
        ? 'elsewhere-era'
        : sessionRef.current.preview
          ? 'elsewhere-study-during-a-shower'
          : 'elsewhere-tidepool'
    }-${worldRef.current.seed}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(
      sessionRef.current.previewKind === 'era'
        ? 'A snapshot of this frozen moment, saved separately from your pool.'
        : sessionRef.current.preview
          ? 'A snapshot of the shower study, saved separately from your pool.'
          : 'A little world, saved for later.',
    );
  }
  async function importSnapshot(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const token = sessionRef.current.importToken();
    if (token === null) {
      setNotice('Return to your pool before opening a snapshot.');
      return;
    }
    if (file.size > 2_000_000) {
      setNotice('That file is too large to be a tidepool snapshot.');
      return;
    }
    try {
      const result = sessionRef.current.importSnapshot(await file.text(), token);
      if (result === 'stale') {
        setNotice('The visit changed while that file opened. No world was replaced.');
        return;
      }
      if (result === 'invalid') {
        setNotice('That snapshot could not be read. Your tidepool is still here.');
        return;
      }
      const restored = sessionRef.current.world;
      worldRef.current = restored;
      heldRef.current = false;
      cancelCarry();
      setHintVisible(false);
      setSelectedId(null);
      rememberTraces([], []);
      rememberWorldStats(restored);
      saveWorld();
      setNotice('A remembered tidepool has returned.');
    } catch {
      setNotice('That file could not be opened. Your tidepool is still here.');
    }
  }
  function requestEra(id: string, trigger: HTMLElement): void {
    if (visit !== 'live') {
      setNotice('Return to your pool before opening an earlier world.');
      return;
    }
    eraTriggerRef.current = trigger;
    setPendingEraId(id);
  }
  function eraFromShelf(id: string): NamedEra | null {
    return eraById(id) ?? keptShelf.eras.find((item) => item.id === id) ?? null;
  }
  function openKeptEra(era: NamedEra): void {
    const result = sessionRef.current.enterEra(
      era.snapshot,
      { paused, tool, selectedId, hintVisible, cursor: cursorRef.current, keyboard: keyboardRef.current },
      localSaveStorage(),
    );
    if (result === 'preview') {
      eraRef.current?.close();
      setNotice('Return to your pool before opening an earlier world.');
      return;
    }
    if (result === 'invalid') {
      eraRef.current?.close();
      setNotice('That remembered world could not be read. Your tidepool is still here.');
      return;
    }
    setStorageAvailable(result === 'saved');
    worldRef.current = sessionRef.current.world;
    heldRef.current = false;
    cancelCarry();
    cursorRef.current = null;
    keyboardRef.current = false;
    controlsRef.current = { paused: true, tool: 'observe', selectedId: null, reducedMotion };
    setPaused(true);
    chooseTool('observe');
    setSelectedId(null);
    setHintVisible(false);
    setVisit('era');
    rememberTraces([], []);
    rememberWorldStats();
    rendererRef.current?.resetView();
    panelReturnFocusRef.current = hostRef.current;
    eraTriggerRef.current = hostRef.current;
    eraRef.current?.close();
    setPanel(null);
    hostRef.current?.focus({ preventScroll: true });
    setNotice(`${era.name} has returned. That frozen moment is on the shelf; your live pool is held aside.`);
  }
  function loadPendingEra(): void {
    if (!pendingEraId) return;
    const era = eraFromShelf(pendingEraId);
    if (!era) {
      eraRef.current?.close();
      setNotice('That remembered world could not be read. Your tidepool is still here.');
      return;
    }
    if (!isReviewedEraId(era.id)) {
      openKeptEra(era);
      return;
    }
    const token = sessionRef.current.importToken();
    if (token === null) {
      eraRef.current?.close();
      setNotice('Return to your pool before opening an earlier world.');
      return;
    }
    const result = sessionRef.current.importSnapshot(era.snapshot, token);
    if (result === 'stale') {
      eraRef.current?.close();
      setNotice('The visit changed while that world opened. No world was replaced.');
      return;
    }
    if (result === 'invalid') {
      eraRef.current?.close();
      setNotice('That remembered world could not be read. Your tidepool is still here.');
      return;
    }
    const restored = sessionRef.current.world;
    worldRef.current = restored;
    heldRef.current = false;
    cancelCarry();
    setHintVisible(false);
    setSelectedId(null);
    rememberTraces([], []);
    rememberWorldStats(restored);
    saveWorld();
    rendererRef.current?.resetView();
    panelReturnFocusRef.current = hostRef.current;
    eraTriggerRef.current = hostRef.current;
    eraRef.current?.close();
    setPanel(null);
    hostRef.current?.focus({ preventScroll: true });
    setNotice(`${era.name} has returned. That frozen moment is the pool now.`);
  }
  function requestKeep(trigger: HTMLElement): void {
    if (visit !== 'live' || catchingUpRef.current) {
      setNotice('Return to your pool before keeping this shore.');
      return;
    }
    const room = shelfRoom(keptShelf.files);
    if (room !== 'ok') {
      setNotice(shelfFullNotice(room));
      return;
    }
    keepTriggerRef.current = trigger;
    setPendingKeep(true);
  }
  function keepPendingShore(): void {
    const room = shelfRoom(keptShelf.files);
    if (room !== 'ok') {
      keepRef.current?.close();
      setNotice(shelfFullNotice(room));
      return;
    }
    const captured = keepLiveEra(worldRef.current, nextKeptEraId([...namedEras(), ...keptShelf.eras]));
    if (!captured) {
      keepRef.current?.close();
      setNotice('This shore could not be kept in the named-era format. The live pool is unchanged.');
      return;
    }
    const encoded = JSON.stringify(captured.file);
    const added = addKeptEra(keptShelf, captured.era, encoded);
    if (added.room !== 'ok') {
      keepRef.current?.close();
      setNotice(shelfFullNotice(added.room));
      return;
    }
    let stored: 'saved' | 'unavailable';
    try {
      stored = writeKeptEras(localStorage, added.shelf.files);
    } catch {
      stored = 'unavailable';
    }
    setKeptShelf(added.shelf);
    keepRef.current?.close();
    setNotice(
      stored === 'saved'
        ? `${captured.era.name} is on the shelf. The live pool continues unchanged.`
        : `${captured.era.name} is on the shelf for this visit only. This device could not remember it.`,
    );
  }
  function requestRemove(id: string, trigger: HTMLElement): void {
    if (isReviewedEraId(id)) {
      setNotice('Reviewed worlds stay on the shelf.');
      return;
    }
    removeTriggerRef.current = trigger;
    setPendingRemoveId(id);
  }
  function removePendingEra(): void {
    if (!pendingRemoveId) return;
    const removed = removeKeptEra(keptShelf, pendingRemoveId);
    if (!removed) {
      removeRef.current?.close();
      setNotice('Reviewed worlds stay on the shelf.');
      return;
    }
    let stored: 'saved' | 'unavailable';
    try {
      stored = writeKeptEras(localStorage, removed.files);
    } catch {
      stored = 'unavailable';
    }
    setKeptShelf(removed);
    removeRef.current?.close();
    setNotice(
      stored === 'saved'
        ? 'That kept era has left the shelf. The live pool is unchanged.'
        : 'That kept era has left this visit. This device could not remember the change.',
    );
  }
  function resetWorld() {
    sessionRef.current.reset();
    worldRef.current = sessionRef.current.world;
    if (sessionRef.current.preview) {
      setPaused(true);
      controlsRef.current.paused = true;
    }
    heldRef.current = false;
    cancelCarry();
    setSelectedId(null);
    rememberTraces([], []);
    rememberWorldStats();
    saveWorld();
    setNotice(
      sessionRef.current.previewKind === 'era'
        ? 'That frozen moment is back on the water. Your live pool is still held aside.'
        : sessionRef.current.preview
          ? 'The shower study is back at its paused first moment. Your pool is untouched.'
          : 'A new beginning, along the same shore.',
    );
    resetRef.current?.close();
    resetTriggerRef.current?.focus();
  }
  function previewStudy() {
    try {
      let storage: { setItem(key: string, value: string): void };
      try {
        storage = localStorage;
      } catch {
        storage = {
          setItem() {
            throw new Error('Storage unavailable');
          },
        };
      }
      const result = sessionRef.current.enterStudy(
        { paused, tool, selectedId, hintVisible, cursor: cursorRef.current, keyboard: keyboardRef.current },
        storage,
      );
      if (result === 'preview') return;
      setStorageAvailable(result === 'saved');
      worldRef.current = sessionRef.current.world;
      heldRef.current = false;
      cancelCarry();
      cursorRef.current = null;
      keyboardRef.current = false;
      controlsRef.current = { paused: true, tool: 'observe', selectedId: null, reducedMotion };
      setPaused(true);
      chooseTool('observe');
      setSelectedId(null);
      setHintVisible(false);
      setVisit('study');
      rememberTraces([], []);
      rememberWorldStats();
      panelReturnFocusRef.current = hostRef.current;
      setPanel(null);
      setNotice(
        result === 'saved'
          ? 'During a shower: a paused study. Your pool is checkpointed; this visit never autosaves.'
          : 'During a shower: your pool is held in memory only. Storage failed; return before closing or reloading to keep it.',
      );
    } catch {
      setNotice('The study could not open. Your pool is still here.');
    }
  }
  function returnToPool() {
    const kind = sessionRef.current.previewKind;
    const controls = sessionRef.current.returnToPool();
    if (!controls) return;
    worldRef.current = sessionRef.current.world;
    heldRef.current = false;
    cancelCarry();
    cursorRef.current = controls.cursor;
    keyboardRef.current = controls.keyboard;
    controlsRef.current = {
      paused: controls.paused,
      tool: controls.tool,
      selectedId: controls.selectedId,
      reducedMotion,
    };
    setPaused(controls.paused);
    setTool(controls.tool);
    setSelectedId(controls.selectedId);
    setHintVisible(controls.hintVisible);
    setVisit('live');
    rememberTraces(worldRef.current.awayTraces, worldRef.current.shoreMemory);
    rememberWorldStats();
    if (kind === 'era') {
      worldRef.current.lastSeenAt = Date.now();
      saveWorld();
    }
    resetRef.current?.close();
    panelReturnFocusRef.current = hostRef.current;
    setPanel(null);
    hostRef.current?.focus({ preventScroll: true });
    setNotice(
      kind === 'era'
        ? 'Your pool returns exactly where you left it.'
        : 'Your pool returns exactly where you left it. No time passed during the study.',
    );
  }
  const selected = [
    ...worldRef.current.organisms,
    ...worldRef.current.grazers,
    ...worldRef.current.skimmers,
    ...worldRef.current.reedwells,
    ...worldRef.current.rainbells,
    ...worldRef.current.siltstitchers,
    ...worldRef.current.glassLimpets,
    ...worldRef.current.cargoMites,
    ...worldRef.current.marlgrubs,
  ].find((organism) => organism.id === selectedId);
  const selectedRemain = worldRef.current.remains.find((remain) => remain.id === selectedId) ?? null;
  const selectedFossil = worldRef.current.fossils.find((fossil) => fossil.id === selectedId) ?? null;
  const selectedNest =
    selected?.species === 'grazer' ? worldRef.current.nests.find((nest) => nest.id === selected.nestId) : null;
  const pendingEra = pendingEraId ? eraFromShelf(pendingEraId) : null;
  const pendingKept = pendingEra !== null && !isReviewedEraId(pendingEra.id);
  const pendingRemove = pendingRemoveId ? keptShelf.eras.find((era) => era.id === pendingRemoveId) : null;
  const keepRoom = shelfRoom(keptShelf.files);
  const shelfEras = [...namedEras(), ...keptShelf.eras];
  const openPanel = (next: Panel) => setPanel((current) => (current === next ? null : next));
  const weather = effectiveWeather(worldRef.current);
  const season = getSeason(worldRef.current.elapsed);
  const tide = tideNote(worldRef.current.elapsed);
  const shoreMemoryNote = describeShoreMemory(shoreMemory);

  return (
    <main
      className={`elsewhere season-${season.name}`}
      style={{ '--season-mid': season.mid, '--season-edge': season.edge } as CSSProperties}
    >
      <div
        ref={hostRef}
        className={`habitat tool-${tool}`}
        role="group"
        tabIndex={0}
        aria-label="Interactive luminous tidepool"
        aria-describedby="habitat-instructions"
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={(event) => {
          if (!event.isPrimary || (pointerOwnerRef.current !== null && pointerOwnerRef.current !== event.pointerId))
            return;
          heldRef.current = false;
          if (lookingRef.current) {
            lookingRef.current = null;
            pointerOwnerRef.current = null;
            return;
          }
          if (stirRef.current.state?.input === 'pointer')
            finishStir(rendererRef.current!.screenToWorld(event.clientX, event.clientY));
          if (carryRef.current.state?.input === 'pointer')
            finishCarry(rendererRef.current!.screenToWorld(event.clientX, event.clientY));
        }}
        onPointerCancel={(event) => {
          if (lookingRef.current && pointerOwnerRef.current === event.pointerId) {
            lookingRef.current = null;
            pointerOwnerRef.current = null;
            heldRef.current = false;
            return;
          }
          if (tool !== 'carry' && tool !== 'stir') heldRef.current = false;
          else if (pointerOwnerRef.current === event.pointerId) {
            heldRef.current = false;
            cancelCarry(true);
          }
        }}
        onLostPointerCapture={(event) => {
          if (lookingRef.current && pointerOwnerRef.current === event.pointerId) {
            lookingRef.current = null;
            pointerOwnerRef.current = null;
            heldRef.current = false;
            return;
          }
          if (tool !== 'carry' && tool !== 'stir') heldRef.current = false;
          else if (pointerOwnerRef.current === event.pointerId) {
            heldRef.current = false;
            cancelCarry(true);
          }
        }}
        onPointerLeave={() => {
          if (!heldRef.current && !keyboardRef.current && !carryRef.current.state && !stirRef.current.state)
            cursorRef.current = null;
        }}
        onFocus={() => {
          if (!cursorRef.current) cursorRef.current = { x: OPENING_POOL.x, y: OPENING_POOL.y };
        }}
        onBlur={() => {
          heldRef.current = false;
          cancelCarry();
          if (keyboardRef.current) cursorRef.current = null;
        }}
        onKeyDown={habitatKey}
      />

      {visit !== 'live' && (
        <section
          className="study-banner"
          aria-label={visit === 'era' ? 'Temporary era visit' : 'Temporary study visit'}
        >
          <span>
            {visit === 'era' ? (
              <>
                <strong>A kept era</strong> · Frozen moment · Your pool is held aside
              </>
            ) : (
              <>
                <strong>During a shower</strong> · Study · Your pool is held aside
              </>
            )}
          </span>
          <button className="secondary-button" onClick={returnToPool}>
            Return to your pool <Icon name="arrow" />
          </button>
        </section>
      )}
      <header className="masthead">
        <a className="wordmark" href="./" aria-label="Elsewhere home">
          <Icon name="spark" size={25} />
          <span>
            elsewhere<span className="wordmark-dot">.</span>
          </span>
        </a>
        <div className="masthead-right">
          <span className="edition">AN UNFINISHED WORLD</span>
          <button
            className="guide-toggle"
            onClick={() => openPanel('guide')}
            aria-expanded={panel === 'guide'}
            aria-controls="field-panel"
          >
            <Icon name="book" />
            <span>Field guide</span>
          </button>
        </div>
      </header>

      <section className="habitat-heading" aria-label="Current habitat">
        <p className="eyebrow">
          <span className="tiny-line" /> HABITAT 001 <span className="eyebrow-divider">/</span> THE FIRST SHORE
        </p>
        <h1>
          The luminous
          <br />
          <em>tidepool.</em>
        </h1>
        <p className="habitat-description">
          Some things grow where
          <br />a little light is left behind.
        </p>
      </section>
      <div className="habitat-coordinate" aria-hidden="true">
        <span>01 — 001</span>
        <span>SHALLOW WATER / LOW TIDE</span>
      </div>

      {!ready && (
        <div className="loading-state" role="status">
          {error ? (
            <>
              <Icon name="spark" size={32} />
              <h2>The shore is out of reach.</h2>
              <p>{error}</p>
              <p>Try a browser with WebGL enabled, then reload.</p>
              <button className="text-button" onClick={() => location.reload()}>
                Try again <Icon name="arrow" />
              </button>
            </>
          ) : (
            <>
              <span className="loading-ring" />
              <p>Finding the shoreline…</p>
            </>
          )}
        </div>
      )}

      {ready && hintVisible && (
        <div className="first-hint">
          <span className="hint-star">✧</span>
          <span>Touch the water to leave light</span>
        </div>
      )}

      <aside className="pool-readout" aria-label="Tidepool observations">
        <span className={`live-dot ${paused ? 'is-paused' : ''}`} />
        <span>{paused ? 'STILL, FOR A MOMENT' : 'A SMALL WORLD, ALIVE'}</span>
        <div className="readout-values">
          <span>
            <strong>{stats.population}</strong> lucents
          </span>
          <span className="readout-separator">·</span>
          <span>
            <strong>{Math.round(stats.pigment)}</strong> pigment
          </span>
          <span className="readout-separator">·</span>
          <time>{timeLabel(stats.elapsed)}</time>
        </div>
        <div className="grazer-readout">
          <span>{stats.grazers} grazers</span>
          <span>·</span>
          <span>{stats.nestPigment.toFixed(1)} color nested</span>
        </div>
        {stats.skimmers > 0 && (
          <div className="skimmer-readout">
            ◇ {stats.skimmers} prism skimmer{stats.skimmers === 1 ? '' : 's'}
          </div>
        )}
        {(stats.remains > 0 || stats.marlgrubs > 0 || stats.fossils > 0) && (
          <div className="skimmer-readout">
            {stats.remains > 0 ? `${stats.remains} remain${stats.remains === 1 ? '' : 's'}` : null}
            {stats.remains > 0 && stats.marlgrubs > 0 ? ' · ' : null}
            {stats.marlgrubs > 0 ? `${stats.marlgrubs} marlgrub${stats.marlgrubs === 1 ? '' : 's'}` : null}
            {(stats.remains > 0 || stats.marlgrubs > 0) && stats.fossils > 0 ? ' · ' : null}
            {stats.fossils > 0 ? `${stats.fossils} fossil${stats.fossils === 1 ? '' : 's'}` : null}
          </div>
        )}
        <div className={`season-readout season-${season.name}`} aria-live="polite">
          The year is in {season.label.toLowerCase()}. {season.note}
        </div>
        <div className="seam-readout" aria-live="polite">
          {stats.seamRemaining <= 0
            ? 'The mineral seam is spent. Its ochre streak still marks the floor.'
            : `A mineral seam is leaching into the western floor. ${stats.seamRemaining.toFixed(1)} of ${MINERAL_SEAM.capacity} remains.`}
        </div>
        <div className="deep-readout" aria-live="polite">
          {stats.deepPigment >= 0.05
            ? `A deeper basin lies in the northeastern water. ${stats.deepPigment.toFixed(1)} pigment has settled there.`
            : 'A deeper basin lies in the northeastern water. Light thins there; color settles.'}
        </div>
        <div className="tide-readout" aria-live="polite">
          {tide}
          {stats.tideConnected
            ? ` ${stats.seaBodies} ${stats.seaBodies === 1 ? 'body' : 'bodies'} offshore; ${stats.seaPigment.toFixed(1)} pigment in the sea.`
            : ` The sea holds ${stats.seaBodies} ${stats.seaBodies === 1 ? 'body' : 'bodies'} and ${stats.seaPigment.toFixed(1)} pigment.`}
        </div>
        <div className="strandline-readout" aria-live="polite">
          {strandlineNote(worldRef.current)}
        </div>
        {unusedNestsSlumping(worldRef.current) ? (
          <div className="slump-readout" aria-live="polite">
            Unused nests are slumping their color toward fuller homes.
          </div>
        ) : null}
        {unusedRemainsSlumping(worldRef.current) ? (
          <div className="remain-slump-readout" aria-live="polite">
            Unused remain stains are slumping toward a fuller stain.
          </div>
        ) : null}
        {lockedColorReturning(worldRef.current) ? (
          <div className="locked-return-readout" aria-live="polite">
            Shell catch is returning to the shore.
          </div>
        ) : null}
        {looseColorSettling(worldRef.current) ? (
          <div className="precipitate-readout" aria-live="polite">
            Loose color is settling into grains.
          </div>
        ) : null}
        {visibleAwayTraces(awayTraces, stats.elapsed).length > 0 ? (
          <div className="trace-readout" aria-live="polite">
            Faint marks remain from time away.
          </div>
        ) : shoreMemoryNote ? (
          <div className="trace-readout" aria-live="polite">
            {shoreMemoryNote}
          </div>
        ) : null}
        {chronicleLines.length > 0 ? (
          <section className="chronicle-readout" aria-label="Lineage chronicle" aria-live="polite">
            <p className="eyebrow">THE SHORE&apos;S CHRONICLE</p>
            <ul tabIndex={0}>
              {chronicleLines.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ul>
          </section>
        ) : null}
        <div className={`weather-readout ${weather.raining ? 'is-raining' : ''}`} aria-label="Pool weather">
          <span aria-hidden="true">◌</span>
          <span>
            {weather.called
              ? 'Called shower · sorting the shore'
              : weather.raining
                ? 'Rain · wider light · sorting the shore'
                : 'Rain in'}{' '}
            <time>{timeLabel(Math.ceil(weather.secondsUntilChange))}</time>
          </span>
        </div>
        {worldRef.current.currents.length > 0 && (
          <div className="current-readout">
            ↝ {worldRef.current.currents.length} current{worldRef.current.currents.length === 1 ? '' : 's'} ·{' '}
            {paused ? 'waiting' : 'carrying life & color'}
          </div>
        )}
        <button
          className={`rain-button ${weather.called ? 'is-called' : ''}`}
          onClick={inviteRain}
          aria-label="Call a passing shower"
          aria-describedby="rain-help"
          aria-disabled={weather.callCooldown > 0}
          aria-pressed={weather.called}
          title="Call rain (R)"
        >
          <span aria-hidden="true">☂</span>
          <span>{weather.called ? 'Shower called' : weather.callCooldown > 0 ? 'Water resting' : 'Call rain'}</span>
          <kbd>R</kbd>
        </button>
        <span id="rain-help" className="sr-only">
          A passing shower widens existing feeding light for thirty world seconds. Rest sixty world seconds between
          calls. Pause holds rain and rest.
        </span>
      </aside>

      <div className="toolbar-area">
        <div className="tool-hint" id="habitat-instructions">
          {tool === 'light'
            ? 'Touch or hold to leave light'
            : tool === 'carry'
              ? carrying
                ? 'Set down inside the shore · Escape cancels'
                : 'Drag an existing light to a new place'
              : tool === 'stir'
                ? stirring
                  ? 'Draw a short path · Release or Enter to stir · Escape cancels'
                  : 'Draw a short stroke to carry life and color'
                : 'Touch a creature to observe'}
          <span className="keyboard-hint">
            {' '}
            · Arrows + Enter when the pool is focused · Drag the stone or Shift+arrows to look south
          </span>
        </div>
        <nav className="tool-dock" aria-label="Tidepool tools">
          <button
            className={`tool-button ${tool === 'light' ? 'active' : ''}`}
            onClick={() => chooseTool('light')}
            aria-pressed={tool === 'light'}
            title="Leave light (L)"
          >
            <Icon name="spark" />
            <span>Leave light</span>
            <kbd>L</kbd>
          </button>
          <button
            className={`tool-button ${tool === 'observe' ? 'active' : ''}`}
            onClick={() => {
              chooseTool('observe');
              setHintVisible(false);
            }}
            aria-pressed={tool === 'observe'}
            title="Observe (O)"
          >
            <Icon name="eye" />
            <span>Observe</span>
            <kbd>O</kbd>
          </button>
          <button
            className={`tool-button ${tool === 'carry' ? 'active' : ''}`}
            onClick={() => chooseTool('carry')}
            aria-pressed={tool === 'carry'}
            title="Carry light (M)"
          >
            <Icon name="arrow" />
            <span>Carry light</span>
            <kbd>M</kbd>
          </button>
          <button
            className={`tool-button ${tool === 'stir' ? 'active' : ''}`}
            onClick={() => chooseTool('stir')}
            aria-pressed={tool === 'stir'}
            title="Stir water (S)"
          >
            <Icon name="current" />
            <span>Stir water</span>
            <kbd>S</kbd>
          </button>
          <span className="dock-divider" />
          <button
            className="icon-button"
            onClick={() => setPaused((value) => !value)}
            aria-label={paused ? 'Resume the tidepool' : 'Pause the tidepool'}
            aria-pressed={paused}
            title={paused ? 'Resume (Space)' : 'Pause (Space)'}
          >
            <Icon name={paused ? 'play' : 'pause'} />
          </button>
          <button
            className="icon-button"
            onClick={(event) => {
              resetTriggerRef.current = event.currentTarget;
              resetRef.current?.showModal();
            }}
            aria-label="Reset tidepool"
            title="Begin again"
          >
            <Icon name="reset" />
          </button>
        </nav>
      </div>
      <footer className="site-footer">
        <span className="site-motto">A WORLD WE DISCOVER BY BUILDING IT</span>
        <div className="footer-actions">
          <button
            className="pocket-button"
            onClick={() => openPanel('eras')}
            aria-expanded={panel === 'eras'}
            aria-controls="field-panel"
          >
            <Icon name="era" size={15} />
            <span>Earlier worlds</span>
          </button>
          <button
            className="pocket-button"
            onClick={() => openPanel('pocket')}
            aria-expanded={panel === 'pocket'}
            aria-controls="field-panel"
          >
            <Icon name="download" size={15} />
            <span>Pocket this world</span>
          </button>
        </div>
      </footer>

      {panel && (
        <>
          <div className="panel-scrim" onClick={() => setPanel(null)} aria-hidden="true" />
          <aside
            ref={panelRef}
            className="field-panel"
            id="field-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="panel-title"
            onKeyDown={(event) => {
              if (event.key !== 'Tab') return;
              const nodes = panelRef.current?.querySelectorAll<HTMLElement>(
                'button:not(:disabled),input:not(:disabled),a,[tabindex="0"]',
              );
              if (!nodes?.length) return;
              const first = nodes[0],
                last = nodes[nodes.length - 1];
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
              }
            }}
          >
            <div className="panel-top">
              <span className="eyebrow">NOTES FROM ELSEWHERE</span>
              <button className="icon-button" aria-label="Close panel" onClick={() => setPanel(null)}>
                <Icon name="close" />
              </button>
            </div>
            {panel === 'guide' && (
              <>
                <h2 id="panel-title">
                  A field guide
                  <br />
                  <em>to small wonders.</em>
                </h2>
                <p className="panel-intro">
                  The first place in an unfinished world. Stay a while. Leave something behind.
                </p>
                <div className="specimen-art" aria-hidden="true">
                  <svg viewBox="0 0 280 130">
                    <defs>
                      <radialGradient id="body-glow">
                        <stop stopColor="#d8ecc1" stopOpacity=".7" />
                        <stop offset="1" stopColor="#99d1bb" stopOpacity="0" />
                      </radialGradient>
                    </defs>
                    <ellipse cx="140" cy="62" rx="72" ry="58" fill="url(#body-glow)" />
                    <path
                      d="M145 63q-30 8-52 32t-25 13M144 69q-8 25-37 31t-20 16M149 73q10 30-8 42M155 64q30 20 37 39"
                      fill="none"
                      stroke="#b7d5ae"
                      strokeWidth=".7"
                    />
                    <ellipse
                      cx="150"
                      cy="61"
                      rx="22"
                      ry="15"
                      fill="#b0d8b6"
                      fillOpacity=".2"
                      stroke="#c1ddba"
                      strokeWidth=".8"
                      transform="rotate(-22 150 61)"
                    />
                    <circle cx="157" cy="56" r="3" fill="#e3f3c8" />
                    <path d="M184 45h45m-16-4 16 4-16 4" fill="none" stroke="#66897c" strokeWidth=".6" />
                    <text x="215" y="32" fill="#a6b8a6" fontSize="9" fontFamily="monospace">
                      FIG. 001
                    </text>
                  </svg>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">01</span>
                  <div>
                    <h3>The lucent</h3>
                    <p>
                      A little wanderer drawn to light. As it feeds, it grows brighter and leaves a trace of colored
                      sediment.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">02</span>
                  <div>
                    <h3>A gift of light</h3>
                    <p>
                      Touch or hold inside the shoreline. Your light slowly fades, and nearby lucents come to feed. A
                      full pool needs a moment to catch up.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">03</span>
                  <div>
                    <h3>What remains</h3>
                    <p>
                      Pigment settles on the pool floor. A meal becomes a trace, and a trace becomes something another
                      creature can use.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">04</span>
                  <div>
                    <h3>The pigment grazer</h3>
                    <p>
                      Look for the small amber shells. They gather colored sediment, then carry it home. Their empty
                      woven nests slowly fill with borrowed colors. When no carrier is working a nest, that stored color
                      slumps toward a fuller unused home. Leave light near a nest to keep the story going.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">05</span>
                  <div>
                    <h3>A passing rain</h3>
                    <p>
                      Watch for ringlets on the water. During rain, golden patches of light widen over six seconds.
                      Lucents can feed across that larger patch and leave color across a wider floor. Leave a fresh
                      light during the shower to see it; rain cannot bring back a spent light. Grazers follow the traces
                      home. Rain also sorts settled color back toward the shore, packing nearby grains and remains so a
                      later founder can pay from them. A shower still returns every three minutes; winter holds the rain
                      longer, summer lets it pass sooner. Pause holds the weather, too.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">06</span>
                  <div>
                    <h3>Borrowed color</h3>
                    <p>
                      A nest can give its color back. Observe a grazer, then choose Return color to the water. Up to
                      three stored color becomes six grains near its home, ready to be gathered again. Unused homes also
                      slump stored color toward a fuller unused nest in the same pool. Catch locked in a living shell
                      slowly returns to the shore. No color is created; a nearly empty nest or a crowded floor needs
                      time.
                    </p>
                  </div>
                </div>
                {worldRef.current.grazers.length > 0 && (
                  <button
                    className="secondary-button"
                    onClick={() => {
                      setSelectedId(worldRef.current.grazers[0].id);
                      setPanel('specimen');
                      chooseTool('observe');
                      setHintVisible(false);
                      setNotice('A keeper of borrowed colors.');
                    }}
                  >
                    Follow a grazer <Icon name="eye" />
                  </button>
                )}
                <div className="guide-entry">
                  <span className="entry-number">07</span>
                  <div>
                    <h3>Carry a living light</h3>
                    <p>
                      Choose Carry light and drag an existing light to a new feeding ground. Its glow waits at the
                      source until you release inside the shore. No energy is added. With the pool focused, press M,
                      move the cursor to a light, Enter to pick it up, arrows to carry it, and Enter to set it down.
                      Escape cancels. You can carry while paused; resume to watch lucents change course.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">08</span>
                  <div>
                    <h3>A gentle invitation</h3>
                    <p>
                      Choose Call rain or press R to invite a thirty-second shower. It widens existing feeding light
                      over six seconds; it cannot revive a spent light or create energy. The water rests for sixty world
                      seconds between calls. Pause holds both the shower and its rest, and a snapshot remembers them.
                      Natural showers still pass on their own.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">09</span>
                  <div>
                    <h3>A passing current</h3>
                    <p>
                      Choose Stir water, then draw a short stroke. Lucents, grazers and loose color drift along it for
                      eight world seconds. Light and nests stay anchored. Up to three currents can overlap. With the
                      keyboard: S, Enter, arrows, Enter. Escape cancels. Pause holds the flow.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">10</span>
                  <div>
                    <h3>The prism skimmer</h3>
                    <p>
                      A well-fed nest can give rise to a translucent diamond. Its small body and first meal come from
                      stored color. A grown skimmer can pay from its own reserve for a young one, whose appetite and
                      frame may drift a little from its parent. It competes with grazers for loose pigment, then spends
                      its reserve to release a little light that lucents can eat. A charged skimmer holds its color when
                      the pool is full of light. None may appear if nests are empty or six already swim here. Each lives
                      for at most eight world minutes; a minute without any reserve ends its life sooner, returning what
                      remains to the pool. Pause holds its life, too.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">11</span>
                  <div>
                    <h3>The reedwell</h3>
                    <p>
                      Rain can help a pocket of loose pigment take root. Five leaves open around its paid root, catching
                      daylight and slowly storing it as feeding light. A pale ring marks a release; lucents can eat that
                      light. Night stops the gathering, and a pool full of light makes the plant hold its store. Each
                      root lasts fifteen world minutes, then returns its pigment; unused light disperses. Reeds need not
                      appear in every pool. Observe a crown to see its store. No planting is needed.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">12</span>
                  <div>
                    <h3>The rainbell</h3>
                    <p>
                      A wet pocket of loose pigment can fund an anchored polyp. In rain, its translucent mantle
                      contracts and pays for a current that draws nearby color toward its mouth. Watch grains move into
                      reach before its reserve can rise. The same current can carry passing creatures, but the polyp
                      stays rooted. Each contraction and every moment of life spend pigment; full currents or distant
                      food make it wait. A minute with no reserve, or ten world minutes of age, ends its life and
                      returns what remains. It may never appear in a dry or food-poor pool.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">13</span>
                  <div>
                    <h3>The siltstitcher</h3>
                    <p>
                      When a nest has surplus color, a small carrier can form from that stored pigment. Unused homes can
                      slump their remaining color together until one holds enough. The carrier refills its own reserve
                      and loads a separate bundle only from color the nest can spare, then walks toward a poorer edge of
                      the feeding grounds. A grown carrier can pay from its own reserve for a young one, whose appetite
                      and frame may drift a little from its parent. It places the bundle as ordinary loose pigment for
                      grazers to gather again. If that patch is full, it brings the bundle home and tries later. A
                      missing home, exhausted reserve or eight world minutes can end the journey; its remaining color
                      returns. Some nests never support one.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">14</span>
                  <div>
                    <h3>The glass limpet</h3>
                    <p>
                      In a suitable shoreline pocket, loose pigment can pay for a clear, anchored shell. A current or
                      rain may carry grains past it, and a parent stocking for a child can bank leftover grains already
                      at its seat. Moving food that actually reaches the shell can fill its catch basin; that catch
                      slowly weathers back onto the floor so later shells can pay from it. Grazers have less to gather
                      downstream while it holds that color. A grown shell can pay from its own reserve for a young one,
                      whose appetite and frame may drift a little from its parent. Dry still water does not fill the
                      catch, but upkeep still costs a little reserve. It may be absent from a pool. After eight world
                      minutes or a minute without reserve, the shell and all stored color return as loose pigment for
                      grazers to find.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">15</span>
                  <div>
                    <h3>What a body leaves</h3>
                    <p>
                      When a short life ends, most of its paid color returns at once as ordinary pigment. The rest
                      settles as a dark stain on the floor. That remnant is a real resource: it slowly leaches back into
                      ordinary pigment, or a marlgrub can feed on it. Unused stains slump toward a fuller unused stain
                      in the same pool, so scattered fragments can gather into a payment. Nothing accumulates without
                      bound. Observe a stain to see how much color it still holds.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">16</span>
                  <div>
                    <h3>The marlgrub</h3>
                    <p>
                      A remnant large enough to pay for a small body can give rise to a marlgrub. Unused stains can
                      slump their remaining color together until one holds enough. It crawls to settled remains and
                      feeds only from those stains. A remnant a hungry grub can already reach is left alone. It may
                      never appear, and an old save receives none. After six world minutes or a minute without reserve,
                      its body becomes remains again.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">17</span>
                  <div>
                    <h3>Fossils in the sediment</h3>
                    <p>
                      When a lineage ends, its remaining paid color can settle as a durable impression in the old
                      sediment. Fossils are not a new population and they invent no pigment; they keep a trace of what
                      lived here. Observe an impression to name the lineage it remembers. Old saves start with none.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">18</span>
                  <div>
                    <h3>A second shore</h3>
                    <p>
                      South of the opening tidepool, a narrower inlet waits beyond a slow channel. Drag the surrounding
                      stone, hold Shift with the arrows, or use + and − to look around; Home returns to the first shore.
                      A current in the neck carries loose color and drifting bodies without teleporting them. The inlet
                      begins empty: nothing is granted there. What lives in it arrives by water, or not at all.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">19</span>
                  <div>
                    <h3>While you were gone</h3>
                    <p>
                      Closing the page lets the pool live on its own, up to eight hours of remembered time. Brief
                      absences catch up quietly. After about ten minutes, or if a lineage ended while you were away, a
                      short field journal tells what happened. A real catch-up can leave a few faint marks on the shore
                      from that time: where a lineage ended, where color settled, or a faded path along the channel.
                      They grant nothing and fade while you watch. Opening a saved snapshot, a named era, or beginning
                      again leaves none; only returning after time away writes them. A progress note appears only when
                      catching up would take a visible moment. Longer absences are named honestly: the rest of the time,
                      the world slept. Old saves receive no free life.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">20</span>
                  <div>
                    <h3>Earlier worlds</h3>
                    <p>
                      Named eras keep reviewed snapshots of earlier experiments, and you can keep a snapshot of your own
                      live shore beside them. Each has a short field note. Opening a reviewed era still becomes the
                      pool; opening one you kept holds your live shore aside so you can return to it. Nothing is
                      granted. The camera is not stored; the field journal is still written only after time away.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">21</span>
                  <div>
                    <h3>The turning year</h3>
                    <p>
                      A slow year of six world days shifts the pool&apos;s conditions. Daylight is longest and brightest
                      at the start of summer, shortest and dimmest at the start of winter; spring lengthens toward that
                      peak and autumn shortens toward that floor. Passing rain stays longer in winter than in summer,
                      and the channel current runs a little harder near winter&apos;s start. Seasons come from elapsed
                      world time, so a returning visitor, a named era, and the headless harness all see the same year.
                      The water takes a quiet tint; the observations list names the season for everyone, including a
                      screen reader. Nothing is granted when the year turns.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">22</span>
                  <div>
                    <h3>A mineral seam</h3>
                    <p>
                      An ochre vein lies in the opening pool&apos;s western sediment. Water dissolves it slowly; rain
                      leaches a little faster. The color that leaves the rock is ordinary pigment, already counted, and
                      it appears near the streak rather than everywhere at once. Grazers and later feeders may gather
                      there. The vein is finite. Opening worlds and old saves receive the geology, not a pile of loose
                      color. Catch-up, named eras, and the headless harness dissolve the same rock.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">23</span>
                  <div>
                    <h3>A deeper basin</h3>
                    <p>
                      Northeastern water in the opening pool falls away into a small deep basin. Light harvest thins
                      with depth, rain barely widens feeding reach there, and currents go still, so sediment and remains
                      settle into the floor. Nothing is granted: the basin is habitat, not a species. Opening worlds and
                      old saves receive the depth, not extra life or color. Observe a body or stain in that water to
                      name it; the observations list keeps the line for everyone, including a screen reader.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">24</span>
                  <div>
                    <h3>The tide and the sea</h3>
                    <p>
                      The pool is a pocket of a larger sea. Once each world day the water rises, opens a northern mouth,
                      and color can wash both ways. A body that crosses carries its own reserves; nothing is granted. At
                      low tide the mouth closes and the pool keeps whatever assortment it holds. The sea is real water
                      with its own pigment and a few coarse lives. Opening worlds pay for that sea from conserved color.
                      An old save receives the empty basin, not a gifted population. The observations list names the
                      tide for everyone, including a screen reader. Reduced motion keeps the indicator still.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">25</span>
                  <div>
                    <h3>A strandline beyond the mouth</h3>
                    <p>
                      Pigment, grains, and remains that leave the pool on the ebb settle on a small wrack line on the
                      sea side of the mouth instead of dispersing. That color is already paid; nothing is granted. The
                      band is bounded and slowly leaches back into the sea&apos;s ordinary pigment. Visitor bodies
                      already offshore can feed or found there by the same paid rules they use in the pool, and the next
                      flood can carry them back. Opening worlds and old saves receive the empty strandline, not a gifted
                      population. The observations list names it; reduced motion keeps the stain still; portrait keeps
                      the same world coordinates.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">26</span>
                  <div>
                    <h3>Loose color settles into grains</h3>
                    <p>
                      In still, calm water a small fraction of loose pigment slowly precipitates onto the nearest
                      underfilled coarse grain in the same basin, or forms a new grain only within the existing grain
                      cap. The pool does this while cut off at low tide; the sea does it away from the north mouth; the
                      deep basin stays still even when the mouth is open. Grain color comes out of loose pigment;
                      nothing is granted. The observations list names the settling while it happens.
                    </p>
                  </div>
                </div>
                <div className="guide-entry">
                  <span className="entry-number">27</span>
                  <div>
                    <h3>A lineage chronicle</h3>
                    <p>
                      The shore keeps a short, bounded record of lineages that actually emptied a basin, returned on the
                      tide or by a paid founding, or ended everywhere. Sentences are written from those recorded times,
                      seasons, and places, not from authored lore. The observations list and field journal read the same
                      chronicle; old saves start empty and invent nothing about the past. Nothing is granted.
                    </p>
                  </div>
                </div>
                <button className="secondary-button" onClick={() => setPanel('eras')}>
                  Browse earlier worlds <Icon name="era" />
                </button>
                <div className="guide-controls">
                  <p className="eyebrow">WAYS TO VISIT</p>
                  <p>
                    <kbd>L</kbd> Leave light <kbd>O</kbd> Observe <kbd>M</kbd> Carry light <kbd>S</kbd> Stir water{' '}
                    <kbd>R</kbd> Call rain <kbd>Space</kbd> Pause
                  </p>
                  <p>
                    Tab to the pool, move with arrow keys, then press Enter. <kbd>Shift</kbd>+arrows look around.{' '}
                    <kbd>+</kbd> <kbd>-</kbd> zoom. <kbd>Home</kbd> returns to the first shore. <kbd>Esc</kbd> closes
                    these notes.
                  </p>
                </div>
              </>
            )}
            {panel === 'specimen' && (
              <>
                <h2 id="panel-title">
                  {selectedFossil && !selected ? (
                    <>
                      A fossil,
                      <br />
                      <em>kept in the sediment.</em>
                    </>
                  ) : selectedRemain && !selected ? (
                    <>
                      A remnant,
                      <br />
                      <em>settling into the floor.</em>
                    </>
                  ) : selected?.species === 'grazer' ? (
                    <>
                      A keeper
                      <br />
                      <em>of borrowed colors.</em>
                    </>
                  ) : selected?.species === 'skimmer' ? (
                    <>
                      A prism,
                      <br />
                      <em>briefly alight.</em>
                    </>
                  ) : selected?.species === 'reedwell' ? (
                    <>
                      A root,
                      <br />
                      <em>holding daylight.</em>
                    </>
                  ) : selected?.species === 'rainbell' ? (
                    <>
                      A bell,
                      <br />
                      <em>drawing water.</em>
                    </>
                  ) : selected?.species === 'siltstitcher' ? (
                    <>
                      A carrier,
                      <br />
                      <em>threading the silt.</em>
                    </>
                  ) : selected?.species === 'glassLimpet' ? (
                    <>
                      A shell,
                      <br />
                      <em>holding the current.</em>
                    </>
                  ) : selected?.species === 'cargoMite' ? (
                    <>
                      A mite,
                      <br />
                      <em>living on borrowed color.</em>
                    </>
                  ) : selected?.species === 'marlgrub' ? (
                    <>
                      A grub,
                      <br />
                      <em>feeding on remains.</em>
                    </>
                  ) : (
                    <>
                      A lucent,
                      <br />
                      <em>briefly known.</em>
                    </>
                  )}
                </h2>
                <p className="panel-intro">Every life is part of the same small story.</p>
                {selectedFossil && !selected ? (
                  <>
                    <div className="specimen-orb fossil-orb" aria-hidden="true" />
                    <p className="eyebrow">FOSSIL / {String(selectedFossil.id).padStart(3, '0')}</p>
                    <dl className="specimen-details">
                      <div>
                        <dt>Lineage</dt>
                        <dd>{FOSSIL_LABEL[selectedFossil.source].singular}</dd>
                      </div>
                      <div>
                        <dt>Settled</dt>
                        <dd>{timeLabel(selectedFossil.formedAt)}</dd>
                      </div>
                      <div>
                        <dt>Color held</dt>
                        <dd>{selectedFossil.pigment.toFixed(3)}</dd>
                      </div>
                      {waterPlace(selectedFossil.x, selectedFossil.y) && (
                        <div>
                          <dt>Place</dt>
                          <dd>{waterPlace(selectedFossil.x, selectedFossil.y)}</dd>
                        </div>
                      )}
                    </dl>
                    <p className="guide-caption">
                      This is paid color from a {FOSSIL_LABEL[selectedFossil.source].singular} lineage that ended. It
                      stays in the old sediment instead of fading back into ordinary pigment.
                    </p>
                  </>
                ) : selectedRemain && !selected ? (
                  <>
                    <div className="specimen-orb remain-orb" aria-hidden="true" />
                    <p className="eyebrow">REMAINS / {String(selectedRemain.id).padStart(3, '0')}</p>
                    <dl className="specimen-details">
                      <div>
                        <dt>Time on the floor</dt>
                        <dd>{timeLabel(selectedRemain.age)}</dd>
                      </div>
                      <div>
                        <dt>Color held</dt>
                        <dd>{selectedRemain.pigment.toFixed(3)}</dd>
                      </div>
                      <div>
                        <dt>Disposition</dt>
                        <dd>Settling · leaching back into pigment</dd>
                      </div>
                      {waterPlace(selectedRemain.x, selectedRemain.y) && (
                        <div>
                          <dt>Place</dt>
                          <dd>{waterPlace(selectedRemain.x, selectedRemain.y)}</dd>
                        </div>
                      )}
                    </dl>
                    <p className="guide-caption">
                      A short life ended here. The body and remaining color sit as a stain until a marlgrub feeds or the
                      remnant slowly returns to ordinary pigment.
                    </p>
                  </>
                ) : selected ? (
                  <>
                    <div
                      className={`specimen-orb ${selected.species === 'grazer' ? 'grazer-orb' : selected.species === 'skimmer' ? 'skimmer-orb' : selected.species === 'reedwell' ? 'reedwell-orb' : selected.species === 'rainbell' ? 'rainbell-orb' : selected.species === 'siltstitcher' ? 'siltstitcher-orb' : selected.species === 'glassLimpet' ? 'glass-limpet-orb' : selected.species === 'cargoMite' ? 'cargo-mite-orb' : selected.species === 'marlgrub' ? 'marlgrub-orb' : ''}`}
                      aria-hidden="true"
                    />
                    <p className="eyebrow">
                      {selected.species === 'grazer'
                        ? 'PIGMENT GRAZER'
                        : selected.species === 'skimmer'
                          ? 'PRISM SKIMMER'
                          : selected.species === 'reedwell'
                            ? 'REEDWELL'
                            : selected.species === 'rainbell'
                              ? 'RAINBELL POLYP'
                              : selected.species === 'siltstitcher'
                                ? 'SILTSTITCHER'
                                : selected.species === 'glassLimpet'
                                  ? 'GLASS LIMPET'
                                  : selected.species === 'cargoMite'
                                    ? 'CARGO MITE'
                                    : selected.species === 'marlgrub'
                                      ? 'MARLGRUB'
                                      : 'LUCENT'}{' '}
                      / {String(selected.id).padStart(3, '0')}
                    </p>
                    <dl className="specimen-details">
                      <div>
                        <dt>Time in the pool</dt>
                        <dd>{timeLabel(selected.age)}</dd>
                      </div>
                      {waterPlace(selected.x, selected.y) && (
                        <div>
                          <dt>Place</dt>
                          <dd>{waterPlace(selected.x, selected.y)}</dd>
                        </div>
                      )}
                      <div>
                        <dt>Appetite</dt>
                        <dd>{describeDrive(selected.traits.drive)}</dd>
                      </div>
                      <div>
                        <dt>Frame</dt>
                        <dd>{describeBulk(selected.traits.bulk)}</dd>
                      </div>
                      {selected.species === 'grazer' ? (
                        <>
                          <div>
                            <dt>Carrying color</dt>
                            <dd>{selected.cargo.toFixed(1)}</dd>
                          </div>
                          <div>
                            <dt>Color in its nest</dt>
                            <dd>{(selectedNest?.pigment ?? 0).toFixed(1)}</dd>
                          </div>
                          <div>
                            <dt>Disposition</dt>
                            <dd>{selected.returning ? 'Returning home' : 'Gathering pigment'}</dd>
                          </div>
                        </>
                      ) : selected.species === 'skimmer' ? (
                        <>
                          <div>
                            <dt>Color in reserve</dt>
                            <dd>{selected.reserve.toFixed(2)}</dd>
                          </div>
                          <div>
                            <dt>Color in its body</dt>
                            <dd>{selected.body.toFixed(1)}</dd>
                          </div>
                          <div>
                            <dt>Disposition</dt>
                            <dd>
                              {selected.reserve >= 0.9 && worldRef.current.lights.length >= LIMITS.lights
                                ? 'Holding color · light is full'
                                : selected.reserve >= 0.9
                                  ? 'Charged with color'
                                  : selected.reserve <= 0
                                    ? 'Hungry for pigment'
                                    : 'Gathering pigment'}
                            </dd>
                          </div>
                        </>
                      ) : selected.species === 'rainbell' ? (
                        <>
                          <div>
                            <dt>Color in reserve</dt>
                            <dd>{selected.reserve.toFixed(3)}</dd>
                          </div>
                          <div>
                            <dt>Color in its body</dt>
                            <dd>{selected.body.toFixed(1)}</dd>
                          </div>
                          <div>
                            <dt>Disposition</dt>
                            <dd>
                              {selected.reserve <= 0
                                ? 'Hungry for pigment'
                                : effectiveWeather(worldRef.current).intensity < 0.5
                                  ? 'Mantle open · calm water'
                                  : worldRef.current.currents.length >= MAX_CURRENTS
                                    ? 'Holding reserve · currents are full'
                                    : worldRef.current.elapsed < selected.pulseNextAllowedAt
                                      ? 'Resting between contractions'
                                      : 'Mantle open · waiting for food'}
                            </dd>
                          </div>
                        </>
                      ) : selected.species === 'siltstitcher' ? (
                        <>
                          <div>
                            <dt>Color in reserve</dt>
                            <dd>{selected.reserve.toFixed(3)}</dd>
                          </div>
                          <div>
                            <dt>Color in its bundle</dt>
                            <dd>{selected.cargo.toFixed(3)}</dd>
                          </div>
                          <div>
                            <dt>Color in its body</dt>
                            <dd>{selected.body.toFixed(1)}</dd>
                          </div>
                          <div>
                            <dt>Journey</dt>
                            <dd>
                              {selected.mode === 'home'
                                ? 'Gathering nest surplus'
                                : selected.mode === 'outbound'
                                  ? 'Walking to a poorer patch'
                                  : selected.mode === 'blocked'
                                    ? 'Waiting for space to set down color'
                                    : 'Returning to its nest'}
                            </dd>
                          </div>
                        </>
                      ) : selected.species === 'glassLimpet' ? (
                        <>
                          <div>
                            <dt>Color in reserve</dt>
                            <dd>{selected.reserve.toFixed(3)}</dd>
                          </div>
                          <div>
                            <dt>Color caught</dt>
                            <dd>{selected.cargo.toFixed(3)}</dd>
                          </div>
                          <div>
                            <dt>Color in its shell</dt>
                            <dd>{selected.body.toFixed(1)}</dd>
                          </div>
                          <div>
                            <dt>Disposition</dt>
                            <dd>
                              {selected.reserve <= 0
                                ? 'Waiting for moving food'
                                : selected.cargo >= 0.8 - 1e-6
                                  ? 'Catch basin full'
                                  : selected.cargo > 0
                                    ? 'Holding intercepted color'
                                    : 'Waiting for moving food'}
                            </dd>
                          </div>
                        </>
                      ) : selected.species === 'cargoMite' ? (
                        <>
                          <div>
                            <dt>Color in reserve</dt>
                            <dd>{selected.reserve.toFixed(3)}</dd>
                          </div>
                          <div>
                            <dt>Color in its body</dt>
                            <dd>{selected.body.toFixed(1)}</dd>
                          </div>
                          <div>
                            <dt>Life stage</dt>
                            <dd>{selected.age < 30 ? 'Young mite' : 'Adult mite'}</dd>
                          </div>
                          <div>
                            <dt>Disposition</dt>
                            <dd>
                              {selected.mode === 'attached'
                                ? `On grazer ${selected.hostId}`
                                : 'Seeking a loaded grazer'}
                            </dd>
                          </div>
                        </>
                      ) : selected.species === 'marlgrub' ? (
                        <>
                          <div>
                            <dt>Color in reserve</dt>
                            <dd>{selected.reserve.toFixed(3)}</dd>
                          </div>
                          <div>
                            <dt>Color in its body</dt>
                            <dd>{selected.body.toFixed(1)}</dd>
                          </div>
                          <div>
                            <dt>Disposition</dt>
                            <dd>
                              {selected.reserve <= 0
                                ? 'Hungry for remains'
                                : selected.targetRemainId !== null
                                  ? 'Crawling toward remains'
                                  : 'Searching the floor'}
                            </dd>
                          </div>
                        </>
                      ) : selected.species === 'reedwell' ? (
                        <>
                          <div>
                            <dt>Stored daylight</dt>
                            <dd>{selected.lightStore.toFixed(2)} / 3</dd>
                          </div>
                          <div>
                            <dt>Color in its root</dt>
                            <dd>{selected.body.toFixed(1)}</dd>
                          </div>
                          <div>
                            <dt>Disposition</dt>
                            <dd>
                              {selected.lightStore >= 1.5 && worldRef.current.lights.length >= LIMITS.lights
                                ? 'Holding light · pool is full'
                                : getDaylight(worldRef.current).intensity > 0
                                  ? 'Gathering daylight'
                                  : 'Resting through night'}
                            </dd>
                          </div>
                        </>
                      ) : (
                        <>
                          <div>
                            <dt>Energy</dt>
                            <dd>{Math.round(selected.energy * 50)}%</dd>
                          </div>
                          <div>
                            <dt>Disposition</dt>
                            <dd>
                              {selected.energy > 1 ? 'Radiant' : selected.energy > 0.4 ? 'Wandering' : 'Seeking light'}
                            </dd>
                          </div>
                        </>
                      )}
                    </dl>
                    <p className="guide-caption">
                      {selected.species === 'grazer'
                        ? 'Its shell carries the color of its last finds. Watch the woven nest fill as it returns.'
                        : selected.species === 'skimmer'
                          ? 'Its steady glow shows stored color. A bright diamond outline marks a gift of light. A grown parent pays color from its own reserve for a young skimmer, whose appetite and frame may drift a little from its parent. A stouter frame holds more of that color but does not reach as far. Both return remaining color when their short lives end.'
                          : selected.species === 'reedwell'
                            ? 'Daylight is an external source of energy. Its leaves brighten as they store it; a pale ring marks ordinary feeding light released into the water. Its root returns to pigment after fifteen world minutes.'
                            : selected.species === 'rainbell'
                              ? 'Rain lets this anchored animal spend stored pigment to pull water toward its mantle. It can only eat grains that reach it. Pumping and staying alive both cost pigment; its body and reserve return when this finite life ends.'
                              : selected.species === 'siltstitcher'
                                ? 'It turns actual nest surplus into a movable bundle and sets that color down where ordinary grazers can find it. Its body, reserve and any undelivered bundle return when this finite life ends.'
                                : selected.species === 'glassLimpet'
                                  ? 'Only real current-borne coarse food that reaches this shell fills its reserve and basin. Its body and catch return to the pool at the end of its finite life.'
                                  : selected.species === 'cargoMite'
                                    ? 'A grazer’s carried color feeds this mite instead of reaching the nest. A grown parent pays color from its own reserve for a young mite, whose appetite and frame may drift a little from its parent. A stouter frame holds more of that color but does not travel as far. Both return remaining color when their short lives end.'
                                    : selected.species === 'marlgrub'
                                      ? 'It pays for its body from settled remains and feeds only on those stains. Unused remnants slowly leach back into ordinary pigment. When this short life ends, its body becomes remains again.'
                                      : "Leave light nearby and watch this one's path change."}
                    </p>
                  </>
                ) : (
                  <p className="panel-intro">
                    {selectedId !== null
                      ? 'This has left the pool. Choose Observe to meet another.'
                      : 'Choose Observe and touch a creature, a remnant, or a fossil on the floor.'}
                  </p>
                )}
                {selected?.species === 'grazer' && selectedNest && (
                  <>
                    <button className="primary-button" onClick={() => returnNestColor(selectedNest.id)}>
                      Return color to the water <Icon name="arrow" />
                    </button>
                    <p className="guide-caption">
                      Release up to 3 color from this nest into six nearby grains. The grazers can gather them again.
                    </p>
                    <p className="snapshot-feedback" role="status">
                      {notice}
                    </p>
                  </>
                )}
              </>
            )}
            {panel === 'pocket' && (
              <>
                <h2 id="panel-title">
                  A world
                  <br />
                  <em>in your pocket.</em>
                </h2>
                <p className="panel-intro">
                  {visit === 'study'
                    ? 'You are visiting During a shower. This study never autosaves over your pool. A saved snapshot contains the study.'
                    : visit === 'era'
                      ? 'You are visiting a kept era. This frozen moment never autosaves over your pool. A saved snapshot contains the era.'
                      : `Your tidepool is ${storageAvailable ? 'remembered automatically on this device' : 'running without automatic saves'}. Take a snapshot to carry it somewhere else.`}
                </p>
                <div className="snapshot-stamp">
                  <Icon name="spark" size={38} />
                  <span>THE FIRST SHORE · {season.label.toUpperCase()}</span>
                  <strong>{timeLabel(stats.elapsed)}</strong>
                  <span>
                    {stats.population} LUCENTS · {stats.grazers} GRAZERS
                    {stats.skimmers > 0 ? ` · ${stats.skimmers} SKIMMERS` : ''}
                    {stats.marlgrubs > 0 ? ` · ${stats.marlgrubs} MARLGRUBS` : ''}
                    {stats.remains > 0 ? ` · ${stats.remains} REMAINS` : ''}
                    {stats.fossils > 0 ? ` · ${stats.fossils} FOSSILS` : ''}
                  </span>
                  <span>SEED {worldRef.current.seed}</span>
                </div>
                <button className="primary-button" onClick={exportSnapshot}>
                  <Icon name="download" />
                  Save a snapshot <Icon name="arrow" />
                </button>
                <button
                  className="secondary-button"
                  disabled={visit !== 'live'}
                  onClick={() => importRef.current?.click()}
                >
                  <Icon name="upload" />
                  Open a snapshot
                </button>
                <p className="snapshot-feedback" role="status">
                  {notice}
                </p>
                <p className="guide-caption">
                  {visit === 'study'
                    ? 'Return to your pool before opening a snapshot. Reset only restarts this study.'
                    : visit === 'era'
                      ? 'Return to your pool before opening a snapshot. Reset only restores this frozen moment.'
                      : "Opening a snapshot replaces the current pool. Save this one first if you'd like to keep both. A snapshot captures this version of the world."}
                </p>
                {visit !== 'live' ? (
                  <button className="secondary-button" onClick={returnToPool}>
                    Return to your pool <Icon name="arrow" />
                  </button>
                ) : (
                  <>
                    <h3>During a shower</h3>
                    <p className="guide-caption">
                      Visit a paused rain study with color ready to return from its nests. Your pool and controls stay
                      held aside. The study never overwrites its autosave.
                    </p>
                    <button className="secondary-button" onClick={previewStudy}>
                      Preview During a shower <Icon name="eye" />
                    </button>
                  </>
                )}
                <p className="guide-caption">
                  Study provenance: seed {SHOWER_STUDY.seed}, {SHOWER_STUDY.steps} fixed steps, 00:40. Generated from
                  the first shore without visitor actions.
                </p>
                <h3>Earlier worlds</h3>
                <p className="guide-caption">
                  A small shelf of reviewed snapshots, and any shores you have kept on this device. Each has a field
                  note about how it was made. Opening a reviewed era replaces this pool; opening one you kept holds your
                  live shore aside.
                </p>
                <button className="secondary-button" onClick={() => setPanel('eras')}>
                  Browse earlier worlds <Icon name="era" />
                </button>
              </>
            )}
            {panel === 'eras' && (
              <>
                <h2 id="panel-title">
                  Earlier
                  <br />
                  <em>worlds.</em>
                </h2>
                <p className="panel-intro">
                  Reviewed experiments sit here, and you can keep a snapshot of this live shore beside them. Opening a
                  kept era holds your pool aside. It is not treated as time away, and nothing is granted.
                </p>
                <div className="era-keep">
                  <button
                    className="primary-button"
                    disabled={visit !== 'live' || keepRoom !== 'ok'}
                    onClick={(event) => requestKeep(event.currentTarget)}
                  >
                    Keep this shore <Icon name="era" />
                  </button>
                  <p className="guide-caption" role="status">
                    {visit !== 'live'
                      ? 'Return to your pool before keeping a shore.'
                      : keepRoom === 'full-count'
                        ? `The shelf is full (${MAX_NAMED_ERAS} eras). Remove one of your kept worlds to make room. Reviewed worlds stay.`
                        : keepRoom === 'full-bytes'
                          ? `The shelf is full (${(MAX_ERA_CATALOG_BYTES / 1_000_000).toFixed(0)} MB). Remove one of your kept worlds to make room. Reviewed worlds stay.`
                          : `This shelf can hold ${MAX_NAMED_ERAS} eras and ${(MAX_ERA_CATALOG_BYTES / 1_000_000).toFixed(0)} MB. ${shelfEras.length} ${shelfEras.length === 1 ? 'era sits' : 'eras sit'} here.`}
                  </p>
                </div>
                {shelfEras.map((era, index) => {
                  const kept = !isReviewedEraId(era.id);
                  return (
                    <article className={`era-card${kept ? ' is-kept' : ''}`} key={era.id}>
                      <p className="eyebrow">
                        {kept ? 'KEPT' : `ERA ${String(index + 1).padStart(2, '0')}`} / SEED {era.provenance.seed}
                      </p>
                      <h3>{era.name}</h3>
                      <p className="era-meta">
                        {timeLabel(era.world.elapsed)} · {era.world.fossils.length} FOSSIL
                        {era.world.fossils.length === 1 ? '' : 'S'} · {worldDaysMeta(era.provenance.worldDays)}
                      </p>
                      <p className="era-note">{era.note}</p>
                      <div className="era-card-actions">
                        <button
                          className="secondary-button"
                          disabled={visit !== 'live'}
                          onClick={(event) => requestEra(era.id, event.currentTarget)}
                        >
                          Open this era <Icon name="arrow" />
                        </button>
                        {kept ? (
                          <button
                            className="secondary-button"
                            onClick={(event) => requestRemove(era.id, event.currentTarget)}
                          >
                            Remove from the shelf
                          </button>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
                <p className="snapshot-feedback" role="status">
                  {notice}
                </p>
                <p className="guide-caption">
                  {visit !== 'live'
                    ? 'Return to your pool before opening an earlier world. This visit never overwrites its autosave.'
                    : 'Opening a reviewed era replaces the current pool. Opening one you kept holds this shore aside so you can return to it.'}
                </p>
              </>
            )}
            <div className="panel-foot">
              ELSEWHERE <span>CHAPTER 01</span>
            </div>
          </aside>
        </>
      )}
      <input
        ref={importRef}
        type="file"
        accept=".json,application/json"
        hidden
        aria-label="Open tidepool snapshot"
        onChange={importSnapshot}
      />
      <dialog
        ref={journalRef}
        className="reset-dialog journal-dialog"
        aria-labelledby="journal-title"
        aria-describedby="journal-copy"
        onCancel={(event) => {
          if (catchingUpRef.current || catchUpProgress) event.preventDefault();
        }}
        onClose={() => {
          if (!catchingUpRef.current) setJournal(null);
        }}
      >
        <p className="eyebrow">{catchUpProgress ? 'THE POOL HAS BEEN WAITING' : 'WHILE YOU WERE GONE'}</p>
        <h2 id="journal-title">{catchUpProgress ? 'Recalling the hours' : 'A few notes from the pool'}</h2>
        {catchUpProgress ? (
          <div id="journal-copy">
            <p>The water kept living. This may take a quiet moment.</p>
            <div
              className="catchup-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={
                catchUpProgress.total === 0 ? 0 : Math.round((100 * catchUpProgress.done) / catchUpProgress.total)
              }
              aria-label="Catching up on time spent away"
            >
              <div
                style={{
                  width: `${catchUpProgress.total === 0 ? 0 : (100 * catchUpProgress.done) / catchUpProgress.total}%`,
                }}
              />
            </div>
          </div>
        ) : (
          <div id="journal-copy">
            <ul className="journal-lines">
              {(journal?.lines ?? []).map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
            {chronicleLines.length > 0 ? (
              <section className="journal-chronicle" aria-label="Lineage chronicle">
                <p className="eyebrow">THE SHORE&apos;S CHRONICLE</p>
                <ul className="journal-lines">
                  {chronicleLines.map((line, index) => (
                    <li key={`chronicle-${index}`}>{line}</li>
                  ))}
                </ul>
              </section>
            ) : null}
            <div className="dialog-actions">
              <button
                className="primary-button"
                autoFocus
                onClick={() => {
                  setJournal(null);
                  journalRef.current?.close();
                }}
              >
                Continue
              </button>
            </div>
          </div>
        )}
      </dialog>
      <dialog
        ref={resetRef}
        className="reset-dialog"
        aria-labelledby="reset-title"
        onClose={() => resetTriggerRef.current?.focus()}
      >
        <p className="eyebrow">THE TIDE TURNS</p>
        <h2 id="reset-title">Begin again?</h2>
        <p>
          {visit === 'study'
            ? 'Only the study will return to its paused first moment. Your personal pool stays held aside.'
            : visit === 'era'
              ? 'Only this frozen moment will return to the shelf snapshot. Your personal pool stays held aside.'
              : "The pool will return to its first moment. Save a snapshot first to keep what you've made."}
        </p>
        <div className="dialog-actions">
          <button className="secondary-button" autoFocus onClick={() => resetRef.current?.close()}>
            Stay here
          </button>
          <button className="primary-button" onClick={resetWorld}>
            Begin again <Icon name="reset" />
          </button>
        </div>
      </dialog>
      <dialog
        ref={eraRef}
        className="reset-dialog"
        aria-labelledby="era-title"
        onClose={() => {
          setPendingEraId(null);
          eraTriggerRef.current?.focus();
        }}
      >
        <p className="eyebrow">AN EARLIER WORLD</p>
        <h2 id="era-title">Open {pendingEra?.name ?? 'this era'}?</h2>
        <p>
          {visit !== 'live'
            ? 'Return to your pool before opening an earlier world. This visit stays aside.'
            : pendingKept
              ? 'You will visit this frozen moment. Your live pool is held aside and continues unchanged when you return. Opening it is not treated as time away, and nothing is granted.'
              : 'The pool will become this remembered moment. Save a snapshot first if you would like to keep what is here. Opening it is not treated as time away, and nothing is granted.'}
        </p>
        <div className="dialog-actions">
          <button className="secondary-button" autoFocus onClick={() => eraRef.current?.close()}>
            Stay here
          </button>
          <button className="primary-button" disabled={visit !== 'live'} onClick={loadPendingEra}>
            Open this era <Icon name="era" />
          </button>
        </div>
      </dialog>
      <dialog
        ref={keepRef}
        className="reset-dialog"
        aria-labelledby="keep-title"
        onClose={() => {
          setPendingKeep(false);
          keepTriggerRef.current?.focus();
        }}
      >
        <p className="eyebrow">THIS SHORE</p>
        <h2 id="keep-title">Keep this moment?</h2>
        <p>
          A snapshot of this live shore will sit on the shelf in the same named-era format. The pool continues
          unchanged. The note is written from what the world has actually recorded.
        </p>
        <div className="dialog-actions">
          <button className="secondary-button" autoFocus onClick={() => keepRef.current?.close()}>
            Stay here
          </button>
          <button className="primary-button" onClick={keepPendingShore}>
            Keep this shore <Icon name="era" />
          </button>
        </div>
      </dialog>
      <dialog
        ref={removeRef}
        className="reset-dialog"
        aria-labelledby="remove-title"
        onClose={() => {
          setPendingRemoveId(null);
          removeTriggerRef.current?.focus();
        }}
      >
        <p className="eyebrow">A KEPT ERA</p>
        <h2 id="remove-title">Remove {pendingRemove?.name ?? 'this era'}?</h2>
        <p>This takes your kept snapshot off the shelf. Reviewed worlds stay. The live pool is unchanged.</p>
        <div className="dialog-actions">
          <button className="secondary-button" autoFocus onClick={() => removeRef.current?.close()}>
            Stay here
          </button>
          <button className="primary-button" onClick={removePendingEra}>
            Remove from the shelf
          </button>
        </div>
      </dialog>
      <p className="sr-only" role="status" aria-live="polite">
        {notice}
      </p>
      {feedback && !panel && (
        <div className="action-notice" aria-hidden="true">
          {feedback}
        </div>
      )}
      {!storageAvailable && (
        <div className="storage-notice">
          {visit !== 'live'
            ? 'Your personal pool is held in memory only. Return before closing or reloading; this visit does not contain your pool.'
            : 'Automatic saving is unavailable. Use “Pocket this world” to keep a snapshot.'}
        </div>
      )}
      {reducedMotion && paused && (
        <div className="motion-notice">Opened quietly for your motion preference. Press Play to bring it to life.</div>
      )}
    </main>
  );
}
