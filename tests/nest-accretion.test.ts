import { describe, expect, it } from 'vitest';
import { runHarness } from '../scripts/harness';
import {
  NEST_ACCRETION,
  accreteSettledColor,
  describeAccretionChange,
  settledColorAccreting,
} from '../src/world/environment/nest-accretion';
import { OPENING_POOL, SEA_POOL, syncTide, tideConnectedAt } from '../src/world/habitat';
import { restoreWorld, serializeWorld } from '../src/world/persistence';
import { createWorld, stepWorld } from '../src/world/simulation';
import { baselineTraits } from '../src/world/traits';
import { SCHEMA_REVISION, type Siltstitcher, type World } from '../src/world/types';

function pigment(world: World): number {
  let total = 0;
  for (const grain of world.sediment) total += grain.strength;
  for (const nest of world.nests) total += nest.pigment;
  total += world.ecologyLedger.mineralizedPigment;
  return total;
}

function occupant(world: World, nestId: number): Siltstitcher {
  return {
    id: world.nextId++,
    species: 'siltstitcher',
    x: 720,
    y: 500,
    vx: 0,
    vy: 0,
    body: 0.2,
    reserve: 0.1,
    cargo: 0,
    age: 10,
    hue: 40,
    homeNestId: nestId,
    starvedFor: 0,
    mode: 'home',
    destination: null,
    blockedFor: 0,
    parentId: null,
    nextBirthAt: 100,
    traits: baselineTraits(),
  };
}

function stillShore(world: World): void {
  world.elapsed = 270;
  world.tick = 1;
  world.weatherCall = { startedAt: null, nextAllowedAt: 0 };
  syncTide(world.elapsed);
}

describe('nest accretion', () => {
  it('pours still-water coarse grains onto the fullest unused nest in reach without granting pigment', () => {
    const world = createWorld(1);
    stillShore(world);
    expect(tideConnectedAt(world.elapsed)).toBe(false);
    world.nests = [{ id: 1, x: OPENING_POOL.x, y: OPENING_POOL.y, hue: 40, pigment: 0.4, age: 1 }];
    world.sediment = [
      {
        id: 2,
        x: OPENING_POOL.x + 40,
        y: OPENING_POOL.y,
        radius: 6,
        hue: 80,
        strength: 0.2,
        age: 0,
      },
    ];
    const before = pigment(world);
    const rng = world.randomState;
    accreteSettledColor(world);
    expect(world.randomState).toBe(rng);
    expect(pigment(world)).toBeCloseTo(before, 12);
    expect(world.nests[0].pigment).toBeCloseTo(0.4 + NEST_ACCRETION.amount, 12);
    expect(world.sediment[0].strength).toBeCloseTo(0.2 - NEST_ACCRETION.amount, 12);
    expect(world.ecologyLedger.accreted).toBeCloseTo(NEST_ACCRETION.amount, 12);
  });

  it('concentrates onto the fullest unused nest in reach and stops at a payable stake', () => {
    const world = createWorld(1);
    stillShore(world);
    world.nests = [
      { id: 1, x: OPENING_POOL.x - 20, y: OPENING_POOL.y, hue: 30, pigment: 0.6, age: 1 },
      { id: 2, x: OPENING_POOL.x + 20, y: OPENING_POOL.y, hue: 50, pigment: 1.2, age: 1 },
    ];
    world.sediment = [{ id: 3, x: OPENING_POOL.x, y: OPENING_POOL.y, radius: 6, hue: 70, strength: 0.3, age: 0 }];
    accreteSettledColor(world);
    expect(world.nests[0].pigment).toBeCloseTo(0.6, 12);
    expect(world.nests[1].pigment).toBeCloseTo(1.2 + NEST_ACCRETION.amount, 12);
    world.nests[1].pigment = NEST_ACCRETION.stake - 0.002;
    world.tick = 7;
    world.ecologyLedger.accreted = 0;
    accreteSettledColor(world);
    expect(world.nests[1].pigment).toBeCloseTo(NEST_ACCRETION.stake, 12);
    expect(world.sediment[0].strength).toBeGreaterThan(0);
  });

  it('leaves occupied nests and nests already holding a payable stake', () => {
    const world = createWorld(1);
    stillShore(world);
    world.nests = [
      { id: 1, x: OPENING_POOL.x - 20, y: OPENING_POOL.y, hue: 30, pigment: 1.3, age: 1 },
      { id: 2, x: OPENING_POOL.x + 20, y: OPENING_POOL.y, hue: 50, pigment: NEST_ACCRETION.stake, age: 1 },
    ];
    world.siltstitchers = [occupant(world, 1)];
    world.sediment = [{ id: 3, x: OPENING_POOL.x, y: OPENING_POOL.y, radius: 6, hue: 70, strength: 0.3, age: 0 }];
    const before = pigment(world);
    accreteSettledColor(world);
    expect(world.nests[0].pigment).toBeCloseTo(1.3, 12);
    expect(world.nests[1].pigment).toBeCloseTo(NEST_ACCRETION.stake, 12);
    expect(world.ecologyLedger.accreted).toBe(0);
    expect(pigment(world)).toBeCloseTo(before, 12);
  });

  it('leaves grains beyond reach and does not draw the PRNG during a live step', () => {
    const world = createWorld(1);
    stillShore(world);
    const nest = world.nests[0];
    const before = nest.pigment;
    world.sediment = [
      {
        id: world.nextId++,
        x: SEA_POOL.x,
        y: SEA_POOL.y,
        radius: 6,
        hue: 80,
        strength: 0.25,
        age: 0,
      },
    ];
    accreteSettledColor(world);
    expect(nest.pigment).toBe(before);
    expect(world.ecologyLedger.accreted).toBe(0);
    world.sediment[0].x = nest.x + 30;
    world.sediment[0].y = nest.y;
    world.tick = 0;
    const rng = world.randomState;
    stepWorld(world);
    expect(world.tick % 6).toBe(1);
    expect(world.randomState).toBe(rng);
  });

  it('names gathering while coarse color can actually accrete', () => {
    const world = createWorld(1);
    stillShore(world);
    world.nests = [{ id: 1, x: OPENING_POOL.x, y: OPENING_POOL.y, hue: 40, pigment: 0.5, age: 1 }];
    world.sediment = [{ id: 2, x: OPENING_POOL.x + 12, y: OPENING_POOL.y, radius: 6, hue: 80, strength: 0.2, age: 0 }];
    expect(settledColorAccreting(world)).toBe(true);
    expect(describeAccretionChange(0, 0.25)).toBe('Settled color gathered into nests.');
    expect(describeAccretionChange(0.1, 0.11)).toBeNull();
    world.sediment = [];
    expect(settledColorAccreting(world)).toBe(false);
  });

  it('keeps a remaining coarse grain after a partial pour', () => {
    const world = createWorld(1);
    stillShore(world);
    world.nests = [{ id: 1, x: OPENING_POOL.x, y: OPENING_POOL.y, hue: 40, pigment: 0.4, age: 1 }];
    world.sediment = [
      {
        id: 2,
        x: OPENING_POOL.x + 10,
        y: OPENING_POOL.y,
        radius: 6,
        hue: 80,
        strength: NEST_ACCRETION.coarse,
        age: 0,
      },
    ];
    const before = pigment(world);
    accreteSettledColor(world);
    expect(pigment(world)).toBeCloseTo(before, 12);
    expect(world.sediment).toHaveLength(1);
    expect(world.sediment[0].strength).toBeCloseTo(NEST_ACCRETION.coarse - NEST_ACCRETION.amount, 12);
  });

  it('keeps ledgers balanced on a short harness run', () => {
    const report = runHarness({ days: 2, seed: 1, visitorLight: false });
    expect(report.conservationCheck.remainsBalanced).toBe(true);
    expect(report.conservationCheck.fossilsBalanced).toBe(true);
    expect(report.conservationCheck.seamBalanced).toBe(true);
    expect(report.conservationCheck.tidePartitioned).toBe(true);
    expect(report.conservationCheck.precipitationBalanced).toBe(true);
    expect(report.conservationCheck.accretionBalanced).toBe(true);
    expect(report.ledger.accreted).toBeGreaterThan(0);
  });
});

describe('nest accretion determinism', () => {
  it('replays the same pour after serialize', () => {
    const world = createWorld(1);
    stillShore(world);
    const nest = world.nests[0];
    nest.pigment = 0.55;
    world.sediment.push({
      id: world.nextId++,
      x: nest.x + 18,
      y: nest.y,
      radius: 6,
      hue: 70,
      strength: 0.22,
      age: 0,
    });
    const restored = restoreWorld(serializeWorld(world));
    expect(restored).not.toBeNull();
    for (let i = 0; i < 90; i++) {
      stepWorld(world);
      stepWorld(restored!);
    }
    expect(restored).toEqual(world);
    expect(world.schemaRevision).toBe(SCHEMA_REVISION);
  });
});
