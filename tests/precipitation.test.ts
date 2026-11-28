import { describe, expect, it } from 'vitest';
import { runHarness } from '../scripts/harness';
import { DEEP_BASIN } from '../src/world/environment/depth';
import {
  PRECIPITATION,
  canNucleate,
  describePrecipitationChange,
  heldSedimentPigment,
  inStillWater,
  looseColorSettling,
  precipitateLooseColor,
  precipitationConserved,
  precipitationEventCount,
  seaSedimentCount,
} from '../src/world/environment/precipitation';
import { strandlineAnchor } from '../src/world/environment/strandline';
import { OPENING_POOL, SEA_POOL, inSea, mouthSegment, syncTide, tideConnectedAt } from '../src/world/habitat';
import { restoreWorld, serializeWorld } from '../src/world/persistence';
import { createWorld, stepWorld } from '../src/world/simulation';
import { MIN_SEDIMENT_GRAIN } from '../src/world/species/resources';
import { LIMITS, SCHEMA_REVISION, SEA_SEDIMENT_CAP, type World } from '../src/world/types';

function pigment(world: World): number {
  return heldSedimentPigment(world) + world.ecologyLedger.mineralizedPigment;
}

function stillShore(world: World): void {
  world.elapsed = 270;
  world.tick = 5;
  world.weatherCall = { startedAt: null, nextAllowedAt: 0 };
  syncTide(world.elapsed);
}

describe('loose color precipitation', () => {
  it('pours still-water fines onto the nearest underfilled coarse grain without granting pigment', () => {
    const world = createWorld(1);
    stillShore(world);
    expect(tideConnectedAt(world.elapsed)).toBe(false);
    world.sediment = [
      { id: 1, x: OPENING_POOL.x - 20, y: OPENING_POOL.y, radius: 6, hue: 40, strength: 0.08, age: 0 },
      { id: 2, x: OPENING_POOL.x + 20, y: OPENING_POOL.y, radius: 6, hue: 80, strength: 0.2, age: 0 },
    ];
    const before = pigment(world);
    const rng = world.randomState;
    precipitateLooseColor(world);
    expect(world.randomState).toBe(rng);
    expect(pigment(world)).toBeCloseTo(before, 12);
    expect(world.sediment[0].strength).toBeCloseTo(0.08 - PRECIPITATION.amount, 12);
    expect(world.sediment[1].strength).toBeCloseTo(0.2 + PRECIPITATION.amount, 12);
    expect(world.ecologyLedger.precipitated).toBeCloseTo(PRECIPITATION.amount, 12);
  });

  it('forms a new grain only within the existing grain cap', () => {
    const world = createWorld(1);
    stillShore(world);
    world.sediment = [{ id: 1, x: OPENING_POOL.x, y: OPENING_POOL.y, radius: 6, hue: 40, strength: 0.08, age: 0 }];
    const before = pigment(world);
    const nextId = world.nextId;
    precipitateLooseColor(world);
    expect(pigment(world)).toBeCloseTo(before, 12);
    expect(world.sediment.length).toBe(2);
    expect(world.nextId).toBe(nextId + 1);
    expect(world.ecologyLedger.precipitated).toBeGreaterThanOrEqual(MIN_SEDIMENT_GRAIN);
    world.sediment = Array.from({ length: LIMITS.sediment }, (_, index) => ({
      id: index + 1,
      x: OPENING_POOL.x,
      y: OPENING_POOL.y,
      radius: 6,
      hue: 40,
      strength: index === 0 ? 0.08 : 1,
      age: 0,
    }));
    world.tick = 5;
    world.ecologyLedger.precipitated = 0;
    world.nextId = LIMITS.sediment + 2;
    precipitateLooseColor(world);
    expect(world.sediment).toHaveLength(LIMITS.sediment);
    expect(world.ecologyLedger.precipitated).toBe(0);
  });

  it('stays still in the deep basin and in the sea away from the mouth, not in rain or an open mouth', () => {
    const world = createWorld(1);
    world.weatherCall = { startedAt: null, nextAllowedAt: 0 };
    world.elapsed = 270;
    syncTide(world.elapsed);
    expect(inStillWater(world, OPENING_POOL.x, OPENING_POOL.y)).toBe(true);
    expect(inStillWater(world, DEEP_BASIN.x, DEEP_BASIN.y)).toBe(true);
    expect(inStillWater(world, SEA_POOL.x, SEA_POOL.y)).toBe(true);
    const link = mouthSegment();
    expect(inStillWater(world, (link.ax + link.bx) / 2, (link.ay + link.by) / 2)).toBe(false);
    world.elapsed = 90;
    syncTide(world.elapsed);
    expect(tideConnectedAt(world.elapsed)).toBe(true);
    expect(inStillWater(world, OPENING_POOL.x, OPENING_POOL.y)).toBe(false);
    expect(inStillWater(world, DEEP_BASIN.x, DEEP_BASIN.y)).toBe(true);
    expect(inStillWater(world, SEA_POOL.x, SEA_POOL.y)).toBe(true);
    world.elapsed = 220;
    syncTide(world.elapsed);
    expect(inStillWater(world, OPENING_POOL.x, OPENING_POOL.y)).toBe(false);
    expect(inStillWater(world, DEEP_BASIN.x, DEEP_BASIN.y)).toBe(true);
    expect(inStillWater(world, SEA_POOL.x, SEA_POOL.y)).toBe(false);
  });

  it('does not draw the PRNG during a live step', () => {
    const world = createWorld(1);
    stillShore(world);
    world.sediment = [
      { id: 1, x: OPENING_POOL.x - 12, y: OPENING_POOL.y, radius: 6, hue: 24, strength: 0.07, age: 0 },
      { id: 2, x: OPENING_POOL.x + 12, y: OPENING_POOL.y, radius: 6, hue: 48, strength: 0.18, age: 0 },
    ];
    world.tick = 4;
    const rng = world.randomState;
    stepWorld(world);
    expect(world.tick % 6).toBe(5);
    expect(world.randomState).toBe(rng);
  });

  it('names settling while loose color can actually precipitate', () => {
    const world = createWorld(1);
    stillShore(world);
    world.sediment = [
      { id: 1, x: OPENING_POOL.x - 10, y: OPENING_POOL.y, radius: 6, hue: 40, strength: 0.06, age: 0 },
      { id: 2, x: OPENING_POOL.x + 10, y: OPENING_POOL.y, radius: 6, hue: 80, strength: 0.22, age: 0 },
    ];
    expect(looseColorSettling(world)).toBe(true);
    expect(describePrecipitationChange(0, 0.25)).toBe('Loose color settled into grains.');
    expect(describePrecipitationChange(0.1, 0.11)).toBeNull();
    world.sediment = [];
    expect(looseColorSettling(world)).toBe(false);
  });

  it('does not nucleate in the sea once the sea grain cap is full', () => {
    const world = createWorld(1);
    stillShore(world);
    world.sediment = Array.from({ length: SEA_SEDIMENT_CAP }, (_, index) => ({
      id: index + 1,
      x: SEA_POOL.x,
      y: SEA_POOL.y,
      radius: 6,
      hue: 40,
      strength: 1,
      age: 0,
    }));
    world.sediment.push({
      id: SEA_SEDIMENT_CAP + 1,
      x: SEA_POOL.x + 12,
      y: SEA_POOL.y,
      radius: 6,
      hue: 50,
      strength: 0.08,
      age: 0,
    });
    world.nextId = SEA_SEDIMENT_CAP + 2;
    expect(seaSedimentCount(world)).toBe(SEA_SEDIMENT_CAP + 1);
    expect(canNucleate(world, { x: SEA_POOL.x, y: SEA_POOL.y })).toBe(false);
    expect(canNucleate(world, { x: OPENING_POOL.x, y: OPENING_POOL.y })).toBe(true);
    const before = pigment(world);
    precipitateLooseColor(world);
    expect(pigment(world)).toBeCloseTo(before, 12);
    expect(world.sediment).toHaveLength(SEA_SEDIMENT_CAP + 1);
    expect(world.ecologyLedger.precipitated).toBe(0);
  });

  it('leaves strandline wrack intact instead of coarsening or nucleating on it', () => {
    const world = createWorld(1);
    stillShore(world);
    const wrack = strandlineAnchor();
    expect(inSea(wrack.x, wrack.y)).toBe(true);
    expect(inStillWater(world, wrack.x, wrack.y)).toBe(false);
    world.sediment = [
      { id: 1, x: wrack.x, y: wrack.y, radius: 6, hue: 40, strength: 0.08, age: 0 },
      { id: 2, x: wrack.x + 6, y: wrack.y, radius: 6, hue: 80, strength: 0.2, age: 0 },
      { id: 3, x: SEA_POOL.x, y: SEA_POOL.y, radius: 6, hue: 90, strength: 0.2, age: 0 },
    ];
    const wrackFine = world.sediment[0].strength;
    const wrackCoarse = world.sediment[1].strength;
    const seaCoarse = world.sediment[2].strength;
    precipitateLooseColor(world);
    expect(world.sediment[0].strength).toBeCloseTo(wrackFine, 12);
    expect(world.sediment[1].strength).toBeCloseTo(wrackCoarse, 12);
    expect(world.sediment[2].strength).toBeCloseTo(seaCoarse, 12);
    expect(world.ecologyLedger.precipitated).toBe(0);
    world.sediment = [
      { id: 1, x: SEA_POOL.x, y: SEA_POOL.y, radius: 6, hue: 40, strength: 0.08, age: 0 },
      { id: 2, x: wrack.x, y: wrack.y, radius: 6, hue: 80, strength: 0.2, age: 0 },
      { id: 3, x: SEA_POOL.x + 28, y: SEA_POOL.y, radius: 6, hue: 90, strength: 0.2, age: 0 },
    ];
    const before = pigment(world);
    precipitateLooseColor(world);
    expect(pigment(world)).toBeCloseTo(before, 12);
    expect(world.sediment[1].strength).toBeCloseTo(0.2, 12);
    expect(world.sediment[0].strength).toBeCloseTo(0.08 - PRECIPITATION.amount, 12);
    expect(world.sediment[2].strength).toBeCloseTo(0.2 + PRECIPITATION.amount, 12);
    expect(world.ecologyLedger.precipitated).toBeCloseTo(PRECIPITATION.amount, 12);
  });

  it('keeps precipitation within the tick-phase pour budget', () => {
    const world = createWorld(1);
    stillShore(world);
    expect(precipitationEventCount(5)).toBe(1);
    expect(precipitationEventCount(4)).toBe(0);
    expect(precipitationConserved(world)).toBe(true);
    world.ecologyLedger.precipitated =
      precipitationEventCount(world.tick) * (PRECIPITATION.amount + MIN_SEDIMENT_GRAIN) + 1;
    expect(precipitationConserved(world)).toBe(false);
  });

  it('keeps ledgers balanced on a short harness run', () => {
    const report = runHarness({ days: 2, seed: 1, visitorLight: false });
    expect(report.conservationCheck.remainsBalanced).toBe(true);
    expect(report.conservationCheck.fossilsBalanced).toBe(true);
    expect(report.conservationCheck.seamBalanced).toBe(true);
    expect(report.conservationCheck.tidePartitioned).toBe(true);
    expect(report.conservationCheck.precipitationBalanced).toBe(true);
    expect(report.ledger.precipitated).toBeGreaterThan(0);
    expect(report.ledger.precipitated).toBeLessThanOrEqual(
      precipitationEventCount(report.totalSteps) * (PRECIPITATION.amount + MIN_SEDIMENT_GRAIN) + 1e-9,
    );
  });
});

describe('precipitation determinism', () => {
  it('replays the same pour after serialize', () => {
    const world = createWorld(1);
    stillShore(world);
    world.sediment = [
      { id: world.nextId++, x: OPENING_POOL.x - 16, y: OPENING_POOL.y, radius: 6, hue: 30, strength: 0.09, age: 0 },
      { id: world.nextId++, x: OPENING_POOL.x + 16, y: OPENING_POOL.y, radius: 6, hue: 70, strength: 0.16, age: 0 },
    ];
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
