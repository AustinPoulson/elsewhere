import { containingPool } from '../habitat';
import { SPECIES_CATALOG } from '../species/catalog';
import { blendHue, MIN_SEDIMENT_GRAIN } from '../species/resources';
import { type HabitatPool, type Nest, type Point, type Sediment, type World } from '../types';
import { nestHasCarrier } from './nest-slump';
import { inStillWater } from './precipitation';

export const NEST_ACCRETION = {
  amount: 0.002,
  reach: 160,
  coarse: SPECIES_CATALOG.glassLimpet.coarseThreshold,
  stake: SPECIES_CATALOG.siltstitcher.admissionThreshold,
} as const;

function basinOf(point: Point): HabitatPool | null {
  return containingPool(point.x, point.y);
}

function sameBasin(a: Point, b: Point): boolean {
  const left = basinOf(a);
  const right = basinOf(b);
  return !!left && !!right && left.id === right.id;
}

function isCoarse(grain: Sediment): boolean {
  return grain.strength >= NEST_ACCRETION.coarse;
}

function underStake(nest: Nest): boolean {
  return nest.pigment < NEST_ACCRETION.stake;
}

function fuller(a: Nest, b: Nest): boolean {
  return a.pigment > b.pigment || (a.pigment === b.pigment && a.id < b.id);
}

function inReach(grain: Point, nest: Point): boolean {
  return Math.hypot(grain.x - nest.x, grain.y - nest.y) <= NEST_ACCRETION.reach;
}

export function receivingNest(world: World, grain: Sediment): Nest | undefined {
  let dest: Nest | undefined;
  for (const nest of world.nests) {
    if (nestHasCarrier(world, nest) || !underStake(nest) || !sameBasin(grain, nest) || !inReach(grain, nest)) continue;
    if (!dest || fuller(nest, dest)) dest = nest;
  }
  return dest;
}

function pourIntoNest(nest: Nest, grain: Sediment, amount: number): number {
  const moved = Math.min(amount, grain.strength, Math.max(0, NEST_ACCRETION.stake - nest.pigment));
  if (!(moved > 0)) return 0;
  nest.hue = blendHue(nest.hue, grain.hue, nest.pigment, moved);
  nest.pigment += moved;
  grain.strength -= moved;
  if (grain.strength > 0 && grain.strength < MIN_SEDIMENT_GRAIN && nest.pigment < NEST_ACCRETION.stake) {
    const rest = Math.min(grain.strength, NEST_ACCRETION.stake - nest.pigment);
    nest.hue = blendHue(nest.hue, grain.hue, nest.pigment, rest);
    nest.pigment += rest;
    grain.strength -= rest;
    return moved + rest;
  }
  return moved;
}

function discardEmptyGrains(world: World): void {
  let write = 0;
  for (const grain of world.sediment) {
    if (grain.strength > 0) world.sediment[write++] = grain;
  }
  world.sediment.length = write;
}

export function settledColorAccreting(world: World): boolean {
  for (const grain of world.sediment) {
    if (!isCoarse(grain) || !inStillWater(world, grain.x, grain.y)) continue;
    if (receivingNest(world, grain)) return true;
  }
  return false;
}

export function describeAccretionChange(before: number, after: number): string | null {
  if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
  if (after - before >= 0.2) return 'Settled color gathered into nests.';
  return null;
}

export function accreteSettledColor(world: World): void {
  if (world.tick % 6 !== 1) return;
  const sources: Sediment[] = [];
  for (const grain of world.sediment) {
    if (isCoarse(grain) && inStillWater(world, grain.x, grain.y) && receivingNest(world, grain)) sources.push(grain);
  }
  if (sources.length === 0) return;
  const source = sources[Math.floor(world.tick / 6) % sources.length];
  const dest = receivingNest(world, source);
  if (!dest) return;
  const moved = pourIntoNest(dest, source, NEST_ACCRETION.amount);
  if (!(moved > 0)) return;
  world.ecologyLedger.accreted += moved;
  discardEmptyGrains(world);
}
