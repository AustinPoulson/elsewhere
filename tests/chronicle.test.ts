import { describe, expect, it } from 'vitest';
import {
  appendChronicleEntry,
  beginLineageTick,
  chronicleWhen,
  describeChronicle,
  describeChronicleSince,
  emptyChronicle,
  recordLineageEndings,
  recordLineageExtinctions,
  recordLineageReturns,
} from '../src/world/chronicle';
import { catchUpWorld, planCatchUp } from '../src/world/catchup';
import { serializeWorld } from '../src/world/persistence';
import { createWorld, stepWorld } from '../src/world/simulation';
import { withoutAwayMemory } from '../src/world/traces';
import { CHRONICLE_ENTRY_CAP, SCHEMA_REVISION, type ChronicleEntry, type World } from '../src/world/types';
import { FIXED_STEP } from '../src/world/types';

function stitcherAt(world: World, x: number, y: number): void {
  world.siltstitchers.push({
    id: world.nextId++,
    species: 'siltstitcher',
    x,
    y,
    vx: 0,
    vy: 0,
    body: 0.2,
    reserve: 0.1,
    cargo: 0,
    age: 0,
    hue: 40,
    homeNestId: world.nests[0]?.id ?? 1,
    starvedFor: 0,
    mode: 'home',
    destination: null,
    blockedFor: 0,
    parentId: null,
    nextBirthAt: world.elapsed + 30,
    traits: { drive: 1, bulk: 1 },
  });
}

function ended(species: ChronicleEntry['species'], basin: ChronicleEntry['basin'], at: number): ChronicleEntry {
  return { kind: 'ended', species, basin, at, count: 1 };
}

describe('lineage chronicle', () => {
  it('starts empty on an opening world', () => {
    const world = createWorld(1);
    expect(world.schemaRevision).toBe(SCHEMA_REVISION);
    expect(world.lineageChronicle).toEqual(emptyChronicle());
    expect(describeChronicle(world.lineageChronicle)).toEqual([]);
  });

  it('records a basin ending and a whole-world extinction from a real last body', () => {
    const world = createWorld(1);
    stitcherAt(world, 720, 500);
    beginLineageTick(world);
    world.siltstitchers = [];
    recordLineageEndings(world);
    recordLineageExtinctions(world);
    expect(world.lineageChronicle.entries).toEqual([
      { kind: 'ended', species: 'siltstitcher', basin: 'pool', at: 0, count: 1 },
      { kind: 'extinct', species: 'siltstitcher', at: 0, count: 1 },
    ]);
    expect(describeChronicle(world.lineageChronicle)).toEqual([
      'The last siltstitcher died in the pool on day 1 of year 1, in spring.',
      'Siltstitchers ended everywhere on day 1 of year 1, in spring.',
    ]);
  });

  it('names a paid founding and a tide return only after that basin has emptied', () => {
    const world = createWorld(1);
    stitcherAt(world, 720, 500);
    beginLineageTick(world);
    recordLineageReturns(world, 'founding');
    expect(world.lineageChronicle.entries).toEqual([]);
    world.siltstitchers = [];
    recordLineageEndings(world);
    stitcherAt(world, 720, 500);
    recordLineageReturns(world, 'founding');
    expect(describeChronicle(world.lineageChronicle)).toContain(
      'A siltstitcher founded in the pool on day 1 of year 1, in spring.',
    );
    const sea = createWorld(1);
    stitcherAt(sea, 720, -120);
    beginLineageTick(sea);
    sea.siltstitchers = [];
    recordLineageEndings(sea);
    stitcherAt(sea, 720, -120);
    recordLineageReturns(sea, 'tide');
    expect(describeChronicle(sea.lineageChronicle).some((line) => /returned to the sea on the tide/.test(line))).toBe(
      true,
    );
  });

  it('does not treat a swim between basins as a death', () => {
    const world = createWorld(1);
    stitcherAt(world, 720, 500);
    beginLineageTick(world);
    world.siltstitchers[0].x = 720;
    world.siltstitchers[0].y = -120;
    recordLineageEndings(world);
    expect(world.lineageChronicle.entries).toEqual([]);
  });

  it('merges repeats and compacts the oldest into a one-line summary', () => {
    const chronicle = emptyChronicle();
    for (let i = 0; i < CHRONICLE_ENTRY_CAP + 3; i++) {
      const species = i % 2 === 0 ? 'siltstitcher' : 'marlgrub';
      appendChronicleEntry(chronicle, ended(species, 'pool', 10 + i));
    }
    expect(chronicle.entries).toHaveLength(CHRONICLE_ENTRY_CAP);
    expect(chronicle.summary).not.toBeNull();
    expect(chronicle.summary!.ended).toBeGreaterThan(0);
    const lines = describeChronicle(chronicle);
    expect(lines[0]).toMatch(/^Earlier: .+ through day /);
    expect(lines[0]).not.toMatch(/through on day/);
    expect(lines.length).toBe(CHRONICLE_ENTRY_CAP + 1);
  });

  it('writes sentences from stored time rather than invented copy', () => {
    expect(chronicleWhen(0)).toBe('on day 1 of year 1, in spring');
    expect(chronicleWhen(1080)).toBe('on day 4 of year 1, in autumn');
    const chronicle = emptyChronicle();
    appendChronicleEntry(chronicle, ended('glassLimpet', 'strandline', 1080));
    expect(describeChronicle(chronicle)).toEqual([
      'The last glass limpet died on the strandline on day 4 of year 1, in autumn.',
    ]);
  });

  it('does not grant life, pigment, or a PRNG draw while recording', () => {
    const world = createWorld(11);
    const randomState = world.randomState;
    const pigment = world.sediment.reduce((total, grain) => total + grain.strength, 0);
    const bodies = world.organisms.length + world.grazers.length;
    stitcherAt(world, 720, 500);
    beginLineageTick(world);
    world.siltstitchers = [];
    recordLineageEndings(world);
    recordLineageExtinctions(world);
    expect(world.randomState).toBe(randomState);
    expect(world.sediment.reduce((total, grain) => total + grain.strength, 0)).toBe(pigment);
    expect(world.organisms.length + world.grazers.length).toBe(bodies);
    expect(world.siltstitchers).toEqual([]);
  });

  it('lets catch-up write the same chronicle stepWorld would', () => {
    const plan = planCatchUp(0, 180_000);
    const caught = createWorld(42);
    const live = createWorld(42);
    catchUpWorld(caught, plan);
    const steps = Math.ceil(180 / FIXED_STEP);
    for (let i = 0; i < steps; i++) stepWorld(live);
    expect(serializeWorld(withoutAwayMemory(caught))).toBe(serializeWorld(withoutAwayMemory(live)));
    expect(caught.lineageChronicle).toEqual(live.lineageChronicle);
  }, 20_000);

  it('keeps derived sentences in the away-window helper', () => {
    const chronicle = emptyChronicle();
    appendChronicleEntry(chronicle, ended('glassLimpet', 'pool', 100));
    expect(describeChronicleSince(chronicle, 0, 7300)).toEqual([
      'The last glass limpet died in the pool on day 1 of year 1, in spring.',
    ]);
  });
});
