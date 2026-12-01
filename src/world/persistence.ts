import {
  FOSSIL_CAPACITY,
  GRAZER_CAPACITY,
  LIMITS,
  NEST_CAPACITY,
  REMAIN_CAPACITY,
  isInPool,
  type Current,
  type Grazer,
  type LightSource,
  type Nest,
  type Organism,
  type Sediment,
  type Skimmer,
  type Reedwell,
  type Rainbell,
  type Siltstitcher,
  type GlassLimpet,
  type CargoMite,
  type Marlgrub,
  type Remain,
  type Fossil,
  type EcologyLedger,
  type Traits,
  type World,
  type AwayTrace,
  type ShoreMemory,
  type ChronicleEntry,
  type ChronicleSummary,
  type LineageChronicle,
  CHRONICLE_ENTRY_CAP,
} from './types';
import { TRACE_MARK_CAP, TRACE_MEMORY_CAP, isAwayTraceKind, placeAwayTrace, settleAwayTraces } from './traces';
import { emptyChronicle, isChronicleBasin, isChronicleCause, isChronicleKind, isChronicleSpecies } from './chronicle';
import { MINERAL_SEAM } from './environment/mineral-seam';
import { containingPool, inMouth, isAuthoredHabitat, linkedHabitat, shoreRho, syncTide } from './habitat';
import { initializeGrazers } from './simulation';
import { cargoMiteReserveCapacity } from './species/cargo-mite';
import { glassLimpetReserveCapacity } from './species/glass-limpet';
import { marlgrubReserveCapacity } from './species/marlgrub';
import { siltstitcherReserveCapacity } from './species/siltstitcher';
import { skimmerReserveCapacity } from './species/skimmer';
import { isFossilSource, isRemainSource } from './species/fossils';
import { baselineTraits, traitMobility, TRAIT_MAX, TRAIT_MIN } from './traits';
import { RAIN_CALL_COOLDOWN } from './weather';
import { CURRENT_DURATION, CURRENT_RADIUS, MAX_CURRENTS, currentStrength } from './actions/current';
import {
  CARGO_MITE_CAP,
  MARLGRUB_CAP,
  GLASS_LIMPET_CAP,
  NEW_TYPE_POPULATION_CAP,
  RAINBELL_CAP,
  REEDWELL_CAP,
  SILTSTITCHER_CAP,
  SKIMMER_CAP,
  SPECIES_CATALOG,
} from './species/catalog';

const MAX_SAVE_LENGTH = 1_000_000;
const MAX_NUMBER = Number.MAX_SAFE_INTEGER;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function range(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function integer(value: unknown, min = 0, max = MAX_NUMBER): value is number {
  return range(value, min, max) && Number.isSafeInteger(value);
}

function point(value: unknown, margin = 0): value is Record<string, unknown> & { x: number; y: number } {
  return (
    record(value) &&
    range(value.x, -10000, 10000) &&
    range(value.y, -10000, 10000) &&
    (isInPool(value.x, value.y, margin) || inMouth(value.x, value.y, margin))
  );
}

function traits(value: unknown): value is Traits {
  return record(value) && range(value.drive, TRAIT_MIN, TRAIT_MAX) && range(value.bulk, TRAIT_MIN, TRAIT_MAX);
}

function organism(value: unknown, withTraits = false): boolean {
  if (!record(value) || !range(value.size, 1, 24) || !point(value, value.size + 3)) return false;
  return (
    integer(value.id, 1) &&
    value.species === 'lucent' &&
    range(value.vx, -200, 200) &&
    range(value.vy, -200, 200) &&
    range(value.energy, 0.12, 2) &&
    range(value.age, 0, MAX_NUMBER) &&
    range(value.hue, 0, 360) &&
    value.hue < 360 &&
    range(value.phase, 0, Math.PI * 2) &&
    Array.isArray(value.trail) &&
    value.trail.length <= LIMITS.trail &&
    value.trail.every((entry: unknown) => point(entry)) &&
    (withTraits ? traits(value.traits) : true)
  );
}

function light(value: unknown): boolean {
  return (
    point(value) &&
    integer(value.id, 1) &&
    range(value.initialEnergy, 0.001, 300) &&
    range(value.energy, 0, value.initialEnergy) &&
    range(value.age, 0, MAX_NUMBER)
  );
}

function sediment(value: unknown): boolean {
  return (
    point(value) &&
    integer(value.id, 1) &&
    range(value.radius, 0.1, 32) &&
    range(value.hue, 0, 360) &&
    value.hue < 360 &&
    range(value.strength, 0.001, 1) &&
    range(value.age, 0, MAX_NUMBER)
  );
}

function grazer(value: unknown, withTraits = false): boolean {
  if (!record(value) || !range(value.size, 1, 24) || !point(value, value.size + 3)) return false;
  return (
    integer(value.id, 1) &&
    value.species === 'grazer' &&
    range(value.vx, -80, 80) &&
    range(value.vy, -80, 80) &&
    range(value.age, 0, MAX_NUMBER) &&
    range(value.phase, 0, Math.PI * 2) &&
    range(value.hue, 0, 360) &&
    value.hue < 360 &&
    range(value.cargo, 0, GRAZER_CAPACITY) &&
    integer(value.nestId, 1) &&
    typeof value.returning === 'boolean' &&
    (!value.returning || value.cargo > 0) &&
    (value.cargo < GRAZER_CAPACITY || value.returning) &&
    (withTraits ? traits(value.traits) : true)
  );
}

function nest(value: unknown): boolean {
  return (
    point(value, 18) &&
    integer(value.id, 1) &&
    range(value.hue, 0, 360) &&
    value.hue < 360 &&
    range(value.pigment, 0, NEST_CAPACITY) &&
    range(value.age, 0, MAX_NUMBER)
  );
}

function weatherCall(value: unknown, elapsed: number): value is World['weatherCall'] {
  if (!record(value) || !range(value.nextAllowedAt, 0, MAX_NUMBER)) return false;
  if (value.startedAt === null) return value.nextAllowedAt === 0;
  return (
    range(value.startedAt, 0, Math.min(elapsed, MAX_NUMBER - RAIN_CALL_COOLDOWN)) &&
    value.nextAllowedAt === value.startedAt + RAIN_CALL_COOLDOWN
  );
}

function current(value: unknown, elapsed: number): boolean {
  return (
    point(value) &&
    integer(value.id, 1) &&
    range(value.dx, -1, 1) &&
    range(value.dy, -1, 1) &&
    Math.abs(Math.hypot(value.dx, value.dy) - 1) < 1e-9 &&
    value.radius === CURRENT_RADIUS &&
    value.duration === CURRENT_DURATION &&
    range(value.startedAt, 0, Math.min(elapsed, MAX_NUMBER - CURRENT_DURATION))
  );
}

function skimmer(value: unknown, elapsed: number, nextId: number, withTraits = false, withLineage = false): boolean {
  if (withTraits && !traits(record(value) ? value.traits : undefined)) return false;
  const policy = SPECIES_CATALOG.skimmer;
  const reserveCap = withTraits ? skimmerReserveCapacity((value as { traits: Traits }).traits) : policy.reserveCapacity;
  const birthAt = elapsed - (record(value) && typeof value.age === 'number' ? value.age : 0);
  if (withLineage) {
    if (
      !record(value) ||
      (value.parentId !== null && !integer(value.parentId, 1, (value.id as number) - 1)) ||
      !range(value.nextBirthAt, 0, Math.min(MAX_NUMBER, elapsed + policy.breedingRest)) ||
      (value.nextBirthAt as number) < birthAt + policy.maturityAge - 1e-6 ||
      (typeof value.age === 'number' &&
        value.age < policy.maturityAge - 1e-6 &&
        Math.abs((value.nextBirthAt as number) - (birthAt + policy.maturityAge)) > 1e-6)
    )
      return false;
  } else if (record(value) && ('parentId' in value || 'nextBirthAt' in value)) return false;
  return (
    point(value, 11) &&
    integer(value.id, 1) &&
    value.species === 'skimmer' &&
    value.size === 8 &&
    value.body === 0.2 &&
    range(value.vx, -80, 80) &&
    range(value.vy, -80, 80) &&
    range(value.hue, 0, 360) &&
    value.hue < 360 &&
    range(value.reserve, 0, reserveCap) &&
    range(value.age, 0, MAX_NUMBER) &&
    range(value.phase, 0, Math.PI * 2) &&
    integer(value.homeNestId, 1) &&
    (value.targetSedimentId === null || integer(value.targetSedimentId, 1, nextId - 1)) &&
    range(value.starvedFor, 0, 60) &&
    range(value.emissionNextAllowedAt, 0, Math.min(MAX_NUMBER, elapsed + 15)) &&
    (value.lastEmissionAt === null
      ? (value.emissionNextAllowedAt as number) <= elapsed
      : range(value.lastEmissionAt, 0, elapsed) && value.emissionNextAllowedAt === value.lastEmissionAt + 15) &&
    (withTraits ? traits(value.traits) : true)
  );
}

const PRISM_LEDGER_KEYS = [
  'mineralizedPigment',
  'maintenancePigment',
  'emittedLight',
  'pigmentConverted',
  'feedingCreditLost',
] as const;
const REEDWELL_LEDGER_KEYS = [
  'daylightHarvested',
  'daylightUnharvested',
  'reedwellEmittedLight',
  'reedwellDissipatedLight',
] as const;
const RAINBELL_LEDGER_KEYS = ['rainbellIntake', 'rainbellPumpingPigment', 'rainbellMaintenancePigment'] as const;
const SILTSTITCHER_LEDGER_KEYS = [
  'siltstitcherNestReserve',
  'siltstitcherNestCargo',
  'siltstitcherOutwardPigment',
  'siltstitcherMaintenancePigment',
] as const;
const GLASS_LIMPET_LEDGER_KEYS = ['glassLimpetIntake', 'glassLimpetMaintenancePigment'] as const;
const CARGO_MITE_LEDGER_KEYS = ['cargoMiteIntake', 'cargoMiteMaintenancePigment'] as const;
const AMBIENT_LEDGER_KEYS = ['ambientHarvested'] as const;
const REMAINS_LEDGER_KEYS = [
  'remainsCreated',
  'remainsConsumed',
  'remainsDecayed',
  'marlgrubIntake',
  'marlgrubMaintenancePigment',
] as const;
const FOSSIL_LEDGER_KEYS = ['fossilsFormed'] as const;
const SEAM_LEDGER_KEYS = ['seamDissolved'] as const;
const TIDE_LEDGER_KEYS = ['tidePigmentIn', 'tidePigmentOut', 'tideArrivals', 'tideDepartures'] as const;
const STRANDLINE_LEDGER_KEYS = ['strandlineSettled', 'strandlineLeached'] as const;
const PRECIPITATION_LEDGER_KEYS = ['precipitated'] as const;

function ledger(
  value: unknown,
  reedwells: boolean,
  rainbells: boolean,
  siltstitchers: boolean,
  glassLimpets: boolean,
  cargoMites: boolean,
  ambient: boolean,
  remains: boolean,
  fossils: boolean,
  seam: boolean,
  tide: boolean,
  strandline: boolean,
  precipitation: boolean,
): boolean {
  return (
    record(value) &&
    PRISM_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER)) &&
    (reedwells
      ? REEDWELL_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : REEDWELL_LEDGER_KEYS.every((key) => !(key in value))) &&
    (rainbells
      ? RAINBELL_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : RAINBELL_LEDGER_KEYS.every((key) => !(key in value))) &&
    (siltstitchers
      ? SILTSTITCHER_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : SILTSTITCHER_LEDGER_KEYS.every((key) => !(key in value))) &&
    (glassLimpets
      ? GLASS_LIMPET_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : GLASS_LIMPET_LEDGER_KEYS.every((key) => !(key in value))) &&
    (cargoMites
      ? CARGO_MITE_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : CARGO_MITE_LEDGER_KEYS.every((key) => !(key in value))) &&
    (ambient
      ? AMBIENT_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : AMBIENT_LEDGER_KEYS.every((key) => !(key in value))) &&
    (remains
      ? REMAINS_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : REMAINS_LEDGER_KEYS.every((key) => !(key in value))) &&
    (fossils
      ? FOSSIL_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : FOSSIL_LEDGER_KEYS.every((key) => !(key in value))) &&
    (seam
      ? SEAM_LEDGER_KEYS.every((key) => range(value[key], 0, MINERAL_SEAM.capacity))
      : SEAM_LEDGER_KEYS.every((key) => !(key in value))) &&
    (tide
      ? TIDE_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : TIDE_LEDGER_KEYS.every((key) => !(key in value))) &&
    (strandline
      ? STRANDLINE_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : STRANDLINE_LEDGER_KEYS.every((key) => !(key in value))) &&
    (precipitation
      ? PRECIPITATION_LEDGER_KEYS.every((key) => range(value[key], 0, MAX_NUMBER))
      : PRECIPITATION_LEDGER_KEYS.every((key) => !(key in value)))
  );
}

function reedwell(value: unknown, elapsed: number, withTraits = false): boolean {
  const policy = SPECIES_CATALOG.reedwell;
  return (
    point(value, policy.margin) &&
    integer(value.id, 1) &&
    value.species === 'reedwell' &&
    value.body === policy.bodyPigment &&
    range(value.age, 0, policy.lifespan) &&
    range(value.hue, 0, 360) &&
    value.hue < 360 &&
    range(value.lightStore, 0, policy.lightCapacity) &&
    range(value.emissionNextAllowedAt, 0, Math.min(MAX_NUMBER, elapsed + policy.emissionRest)) &&
    (value.lastEmissionAt === null
      ? (value.emissionNextAllowedAt as number) <= elapsed
      : range(value.lastEmissionAt, 0, elapsed) &&
        value.emissionNextAllowedAt === value.lastEmissionAt + policy.emissionRest) &&
    (withTraits ? traits(value.traits) : true)
  );
}

function rainbell(value: unknown, elapsed: number, nextId: number, withTraits = false): boolean {
  const policy = SPECIES_CATALOG.rainbell;
  return (
    point(value, policy.margin) &&
    integer(value.id, 1) &&
    value.species === 'rainbell' &&
    value.body === policy.bodyPigment &&
    range(value.age, 0, policy.lifespan) &&
    range(value.hue, 0, 360) &&
    value.hue < 360 &&
    range(value.reserve, 0, policy.reserveCapacity) &&
    range(value.starvedFor, 0, policy.starvationLimit) &&
    (value.feedTargetSedimentId === null || integer(value.feedTargetSedimentId, 1, nextId - 1)) &&
    (value.pumpTargetSedimentId === null || integer(value.pumpTargetSedimentId, 1, nextId - 1)) &&
    range(value.pulseNextAllowedAt, 0, Math.min(MAX_NUMBER, elapsed + policy.pulseRest)) &&
    (value.lastPulseAt === null
      ? (value.pulseNextAllowedAt as number) <= elapsed
      : range(value.lastPulseAt, 0, elapsed) && value.pulseNextAllowedAt === value.lastPulseAt + policy.pulseRest) &&
    (withTraits ? traits(value.traits) : true)
  );
}

function siltstitcher(
  value: unknown,
  elapsed: number,
  nextId: number,
  withTraits = false,
  withLineage = false,
): boolean {
  const policy = SPECIES_CATALOG.siltstitcher;
  if (withTraits && !traits(record(value) ? value.traits : undefined)) return false;
  const reserveCap = withTraits
    ? siltstitcherReserveCapacity((value as { traits: Traits }).traits)
    : policy.reserveCapacity;
  const walkSpeed = withTraits ? policy.speed * traitMobility((value as { traits: Traits }).traits) : policy.speed;
  const birthAt = elapsed - (record(value) && typeof value.age === 'number' ? value.age : 0);
  if (withLineage) {
    if (
      !record(value) ||
      (value.parentId !== null && !integer(value.parentId, 1, (value.id as number) - 1)) ||
      !range(value.nextBirthAt, 0, Math.min(MAX_NUMBER, elapsed + policy.breedingRest)) ||
      (value.nextBirthAt as number) < birthAt + policy.maturityAge - 1e-6 ||
      (typeof value.age === 'number' &&
        value.age < policy.maturityAge - 1e-6 &&
        Math.abs((value.nextBirthAt as number) - (birthAt + policy.maturityAge)) > 1e-6)
    )
      return false;
  } else if (record(value) && ('parentId' in value || 'nextBirthAt' in value)) return false;
  if (
    !point(value, policy.margin) ||
    !integer(value.id, 1) ||
    value.species !== 'siltstitcher' ||
    value.body !== policy.bodyPigment ||
    !range(value.age, 0, policy.lifespan) ||
    !range(value.vx, -80, 80) ||
    !range(value.vy, -80, 80) ||
    Math.hypot(value.vx as number, value.vy as number) > walkSpeed + 1e-9 ||
    !range(value.hue, 0, 360) ||
    value.hue >= 360 ||
    !range(value.reserve, 0, reserveCap) ||
    !range(value.cargo, 0, policy.cargoCapacity) ||
    !range(value.starvedFor, 0, policy.starvationLimit) ||
    !range(value.blockedFor, 0, policy.blockedLimit) ||
    !integer(value.homeNestId, 1, nextId - 1) ||
    (withTraits && !traits(value.traits))
  )
    return false;
  if (value.mode === 'home' || value.mode === 'returning') return value.destination === null && value.blockedFor === 0;
  return (
    ((value.mode === 'outbound' && value.blockedFor === 0) || value.mode === 'blocked') &&
    value.cargo >= policy.minimumPartialCargo &&
    point(value.destination, policy.margin)
  );
}

function glassLimpet(
  value: unknown,
  elapsed: number,
  nextId: number,
  withTraits = false,
  withLineage = false,
): boolean {
  const policy = SPECIES_CATALOG.glassLimpet;
  if (withTraits && !traits(record(value) ? value.traits : undefined)) return false;
  const reserveCap = withTraits
    ? glassLimpetReserveCapacity((value as { traits: Traits }).traits)
    : policy.reserveCapacity;
  const birthAt = elapsed - (record(value) && typeof value.age === 'number' ? value.age : 0);
  if (withLineage) {
    if (
      !record(value) ||
      (value.parentId !== null && !integer(value.parentId, 1, (value.id as number) - 1)) ||
      !range(value.nextBirthAt, 0, Math.min(MAX_NUMBER, elapsed + policy.breedingRest)) ||
      (value.nextBirthAt as number) < birthAt + policy.maturityAge - 1e-6 ||
      (typeof value.age === 'number' &&
        value.age < policy.maturityAge - 1e-6 &&
        Math.abs((value.nextBirthAt as number) - (birthAt + policy.maturityAge)) > 1e-6)
    )
      return false;
  } else if (record(value) && ('parentId' in value || 'nextBirthAt' in value)) return false;
  if (
    !point(value, policy.margin) ||
    !integer(value.id, 1) ||
    value.species !== 'glassLimpet' ||
    value.body !== policy.bodyPigment ||
    !range(value.age, 0, policy.lifespan) ||
    !range(value.hue, 0, 360) ||
    value.hue >= 360 ||
    !range(value.reserve, 0, reserveCap) ||
    !range(value.cargo, 0, policy.cargoCapacity) ||
    !range(value.starvedFor, 0, policy.starvationLimit) ||
    (value.targetSedimentId !== null && !integer(value.targetSedimentId, 1, nextId - 1)) ||
    (withTraits && !traits(value.traits))
  )
    return false;
  const pool = containingPool(value.x, value.y, 0);
  if (!pool) return false;
  const rho = shoreRho(value.x, value.y, pool);
  return range(rho, policy.shoreMin, policy.shoreMax);
}

function cargoMite(value: unknown, elapsed: number, nextId: number, withTraits = false): boolean {
  const policy = SPECIES_CATALOG.cargoMite;
  if (withTraits && !traits(record(value) ? value.traits : undefined)) return false;
  const reserveCap = withTraits
    ? cargoMiteReserveCapacity((value as { traits: Traits }).traits)
    : policy.reserveCapacity;
  const seekSpeed = withTraits ? policy.speed * traitMobility((value as { traits: Traits }).traits) : policy.speed;
  const birthAt = elapsed - (record(value) && typeof value.age === 'number' ? value.age : 0);
  if (
    !point(value, 0) ||
    !integer(value.id, 1) ||
    value.species !== 'cargoMite' ||
    value.body !== policy.bodyPigment ||
    !range(value.age, 0, policy.lifespan) ||
    value.age > elapsed + 1e-6 ||
    !range(value.vx, -80, 80) ||
    !range(value.vy, -80, 80) ||
    !range(value.hue, 0, 360) ||
    value.hue >= 360 ||
    !range(value.reserve, 0, reserveCap) ||
    !range(value.starvedFor, 0, policy.starvationLimit) ||
    (value.parentId !== null && !integer(value.parentId, 1, (value.id as number) - 1)) ||
    !range(value.nextBirthAt, 0, Math.min(MAX_NUMBER, elapsed + policy.breedingRest)) ||
    value.nextBirthAt < birthAt + policy.maturityAge - 1e-6 ||
    (value.age < policy.maturityAge - 1e-6 && Math.abs(value.nextBirthAt - (birthAt + policy.maturityAge)) > 1e-6)
  )
    return false;
  if (value.mode === 'attached') return integer(value.hostId, 1, nextId - 1) && value.targetHostId === null;
  return (
    value.mode === 'seeking' &&
    point(value, policy.margin) &&
    value.hostId === null &&
    Math.hypot(value.vx, value.vy) <= seekSpeed + 1e-9 &&
    (value.targetHostId === null || integer(value.targetHostId, 1, nextId - 1))
  );
}

function remain(value: unknown, withSource = false): boolean {
  if (
    !point(value) ||
    !integer(value.id, 1) ||
    value.species !== 'remain' ||
    !range(value.pigment, 0.001, REMAIN_CAPACITY) ||
    !range(value.hue, 0, 360) ||
    value.hue >= 360 ||
    !range(value.age, 0, MAX_NUMBER) ||
    !range(value.radius, 0.1, 32)
  )
    return false;
  if (withSource) return isRemainSource(value.source);
  return !('source' in value);
}

function fossil(value: unknown): boolean {
  return (
    point(value) &&
    integer(value.id, 1) &&
    value.species === 'fossil' &&
    isFossilSource(value.source) &&
    range(value.pigment, 0.001, FOSSIL_CAPACITY) &&
    range(value.hue, 0, 360) &&
    value.hue < 360 &&
    range(value.age, 0, MAX_NUMBER) &&
    range(value.radius, 0.1, 32) &&
    range(value.formedAt, 0, MAX_NUMBER)
  );
}

function awayTrace(value: unknown, elapsed: number): value is AwayTrace {
  if (
    !record(value) ||
    !isAwayTraceKind(value.kind) ||
    !range(value.x, -10000, 10000) ||
    !range(value.y, -10000, 10000) ||
    !range(value.hue, 0, 360) ||
    (value.hue as number) >= 360 ||
    !range(value.strength, 0, 1) ||
    !range(value.formedAt, 0, elapsed + 1e-6)
  )
    return false;
  if (value.kind === 'channel' || value.kind === 'seam') {
    return range(value.x2, -10000, 10000) && range(value.y2, -10000, 10000);
  }
  return !('x2' in value) && !('y2' in value);
}

function shoreMemory(value: unknown, elapsed: number): value is ShoreMemory {
  if (!record(value) || !range(value.formedAt, 0, elapsed + 1e-6) || !Array.isArray(value.kinds)) return false;
  if (value.kinds.length < 1 || value.kinds.length > TRACE_MARK_CAP) return false;
  if (!value.kinds.every((kind: unknown) => isAwayTraceKind(kind))) return false;
  return new Set(value.kinds).size === value.kinds.length;
}

function chronicleSummary(value: unknown, elapsed: number): value is ChronicleSummary {
  return (
    record(value) &&
    range(value.until, 0, elapsed + 1e-6) &&
    integer(value.ended) &&
    integer(value.returnedTide) &&
    integer(value.returnedFounding) &&
    integer(value.extinct) &&
    (value.ended as number) +
      (value.returnedTide as number) +
      (value.returnedFounding as number) +
      (value.extinct as number) >=
      1
  );
}

function chronicleEntry(value: unknown, elapsed: number): value is ChronicleEntry {
  if (
    !record(value) ||
    !isChronicleKind(value.kind) ||
    !isChronicleSpecies(value.species) ||
    !range(value.at, 0, elapsed + 1e-6) ||
    !integer(value.count, 1)
  )
    return false;
  if (value.kind === 'ended') {
    return isChronicleBasin(value.basin) && !('cause' in value);
  }
  if (value.kind === 'returned') {
    return isChronicleBasin(value.basin) && isChronicleCause(value.cause);
  }
  return !('basin' in value) && !('cause' in value);
}

function lineageChronicle(value: unknown, elapsed: number): value is LineageChronicle {
  if (!record(value)) return false;
  if (value.summary !== null && !chronicleSummary(value.summary, elapsed)) return false;
  if (!Array.isArray(value.entries) || value.entries.length > CHRONICLE_ENTRY_CAP) return false;
  return value.entries.every((entry: unknown) => chronicleEntry(entry, elapsed));
}

function marlgrub(value: unknown, elapsed: number, nextId: number, withTraits = false, withLineage = false): boolean {
  const policy = SPECIES_CATALOG.marlgrub;
  if (withTraits && !traits(record(value) ? value.traits : undefined)) return false;
  const reserveCap = withTraits
    ? marlgrubReserveCapacity((value as { traits: Traits }).traits)
    : policy.reserveCapacity;
  const seekSpeed = withTraits ? policy.speed * traitMobility((value as { traits: Traits }).traits) : policy.speed;
  const birthAt = elapsed - (record(value) && typeof value.age === 'number' ? value.age : 0);
  if (withLineage) {
    if (
      !record(value) ||
      (value.parentId !== null && !integer(value.parentId, 1, (value.id as number) - 1)) ||
      !range(value.nextBirthAt, 0, Math.min(MAX_NUMBER, elapsed + policy.breedingRest)) ||
      (value.nextBirthAt as number) < birthAt + policy.maturityAge - 1e-6 ||
      (typeof value.age === 'number' &&
        value.age < policy.maturityAge - 1e-6 &&
        Math.abs((value.nextBirthAt as number) - (birthAt + policy.maturityAge)) > 1e-6)
    )
      return false;
  } else if (record(value) && ('parentId' in value || 'nextBirthAt' in value)) return false;
  return (
    point(value, policy.margin) &&
    integer(value.id, 1) &&
    value.species === 'marlgrub' &&
    value.body === policy.bodyPigment &&
    range(value.age, 0, policy.lifespan) &&
    range(value.vx, -80, 80) &&
    range(value.vy, -80, 80) &&
    Math.hypot(value.vx as number, value.vy as number) <= seekSpeed + 1e-9 &&
    range(value.hue, 0, 360) &&
    (value.hue as number) < 360 &&
    range(value.reserve, 0, reserveCap) &&
    range(value.starvedFor, 0, policy.starvationLimit) &&
    (value.targetRemainId === null || integer(value.targetRemainId, 1, nextId - 1)) &&
    (withTraits ? traits(value.traits) : true)
  );
}

type PrePrismOrganism = Omit<Organism, 'pigmentCredit'>;
type Revision21Ledger = Omit<EcologyLedger, (typeof PRECIPITATION_LEDGER_KEYS)[number]>;
type Revision20Ledger = Omit<Revision21Ledger, (typeof STRANDLINE_LEDGER_KEYS)[number]>;
type Revision19Ledger = Omit<Revision20Ledger, (typeof TIDE_LEDGER_KEYS)[number]>;
type Revision13Ledger = Omit<Revision19Ledger, (typeof SEAM_LEDGER_KEYS)[number]>;
type Revision11Ledger = Omit<Revision13Ledger, (typeof FOSSIL_LEDGER_KEYS)[number]>;
type Revision11Remain = Omit<Remain, 'source'>;
type Revision9Ledger = Omit<Revision11Ledger, (typeof REMAINS_LEDGER_KEYS)[number]>;
type Revision8Ledger = Omit<Revision9Ledger, (typeof AMBIENT_LEDGER_KEYS)[number]>;
type Revision7Ledger = Omit<Revision8Ledger, (typeof CARGO_MITE_LEDGER_KEYS)[number]>;
type Revision6Ledger = Omit<Revision7Ledger, (typeof GLASS_LIMPET_LEDGER_KEYS)[number]>;
type RainbellLedger = Omit<Revision6Ledger, (typeof SILTSTITCHER_LEDGER_KEYS)[number]>;
type ReedwellLedger = Omit<RainbellLedger, (typeof RAINBELL_LEDGER_KEYS)[number]>;
type PrismLedger = Omit<ReedwellLedger, (typeof REEDWELL_LEDGER_KEYS)[number]>;
type Revision18GlassLimpet = Omit<GlassLimpet, 'parentId' | 'nextBirthAt'>;
type Revision22World = Omit<World, 'schemaRevision' | 'lineageChronicle'> & { schemaRevision: 22 };
type Revision21World = Omit<Revision22World, 'schemaRevision' | 'ecologyLedger'> & {
  schemaRevision: 21;
  ecologyLedger: Revision21Ledger;
};
type Revision20World = Omit<Revision21World, 'schemaRevision' | 'ecologyLedger'> & {
  schemaRevision: 20;
  ecologyLedger: Revision20Ledger;
};
type Revision19World = Omit<Revision20World, 'schemaRevision' | 'ecologyLedger'> & {
  schemaRevision: 19;
  ecologyLedger: Revision19Ledger;
};
type Revision18World = Omit<Revision19World, 'schemaRevision' | 'glassLimpets'> & {
  schemaRevision: 18;
  glassLimpets: Revision18GlassLimpet[];
};
type Revision17Marlgrub = Omit<Marlgrub, 'parentId' | 'nextBirthAt'>;
type Revision17World = Omit<Revision18World, 'schemaRevision' | 'marlgrubs'> & {
  schemaRevision: 17;
  marlgrubs: Revision17Marlgrub[];
};
type Revision16Siltstitcher = Omit<Siltstitcher, 'parentId' | 'nextBirthAt'>;
type Revision16World = Omit<Revision17World, 'schemaRevision' | 'siltstitchers'> & {
  schemaRevision: 16;
  siltstitchers: Revision16Siltstitcher[];
};
type Revision15Skimmer = Omit<Skimmer, 'parentId' | 'nextBirthAt'>;
type Revision15World = Omit<Revision16World, 'schemaRevision' | 'skimmers'> & {
  schemaRevision: 15;
  skimmers: Revision15Skimmer[];
};
type Revision14World = Omit<Revision15World, 'schemaRevision' | 'awayTraces' | 'shoreMemory'> & {
  schemaRevision: 14;
};
type Revision13World = Omit<Revision14World, 'schemaRevision' | 'seamAccrued' | 'ecologyLedger'> & {
  schemaRevision: 13;
  ecologyLedger: Revision13Ledger;
};
type Revision12World = Omit<Revision13World, 'schemaRevision' | 'pools' | 'channel'> & { schemaRevision: 12 };
type Revision11World = Omit<Revision12World, 'schemaRevision' | 'fossils' | 'remains' | 'ecologyLedger'> & {
  schemaRevision: 11;
  remains: Revision11Remain[];
  ecologyLedger: Revision11Ledger;
};
type Revision10World = Omit<Revision11World, 'schemaRevision' | 'lastSeenAt'> & { schemaRevision: 10 };
type Revision9World = Omit<
  Revision10World,
  'schemaRevision' | 'remains' | 'marlgrubs' | 'marlgrubAdmissionAt' | 'marlgrubCandidateAfterId' | 'ecologyLedger'
> & { schemaRevision: 9; ecologyLedger: Revision9Ledger };
type Revision7World = Omit<
  Revision9World,
  'schemaRevision' | 'cargoMites' | 'cargoMiteAdmissionAt' | 'cargoMiteCandidateAfterId' | 'ecologyLedger'
> & { schemaRevision: 7; ecologyLedger: Revision7Ledger };
type Revision6World = Omit<
  Revision7World,
  | 'schemaRevision'
  | 'glassLimpets'
  | 'glassLimpetAdmissionAt'
  | 'glassLimpetCandidateAfterId'
  | 'skimmerCandidateAfterId'
  | 'nextFoundingTick'
  | 'foundingTypeCursor'
  | 'ecologyLedger'
> & { schemaRevision: 6; ecologyLedger: Revision6Ledger };
type Revision5World = Omit<
  Revision6World,
  'schemaRevision' | 'siltstitchers' | 'siltstitcherAdmissionAt' | 'siltstitcherCandidateAfterId' | 'ecologyLedger'
> & { schemaRevision: 5; ecologyLedger: RainbellLedger };
type Revision4World = Omit<
  Revision5World,
  'schemaRevision' | 'rainbells' | 'rainbellAdmissionAt' | 'rainbellCandidateAfterId' | 'ecologyLedger'
> & { schemaRevision: 4; ecologyLedger: ReedwellLedger };
type Revision3World = Omit<
  Revision4World,
  'schemaRevision' | 'reedwells' | 'reedwellAdmissionAt' | 'reedwellCandidateAfterId' | 'ecologyLedger'
> & { schemaRevision: 3; ecologyLedger: PrismLedger };
type Revision2World = Omit<
  Revision3World,
  'schemaRevision' | 'skimmers' | 'skimmerAdmissionAt' | 'ecologyLedger' | 'organisms'
> & { schemaRevision: 2; organisms: PrePrismOrganism[] };
type LegacyWorld = Omit<Revision2World, 'version' | 'schemaRevision' | 'weatherCall' | 'currents'> & { version: 1 | 2 };
type Revision1World = Omit<Revision2World, 'schemaRevision' | 'currents'> & { schemaRevision: 1 };
type Revision8World = Omit<Revision9World, 'schemaRevision' | 'ecologyLedger'> & {
  schemaRevision: 8;
  ecologyLedger: Revision8Ledger;
};

function withBaselineTraits<T extends object>(entry: T): T & { traits: Traits } {
  return { ...entry, traits: baselineTraits() };
}

// Ordered, pure migrations operate on validated data, without touching old ecology.
function migrateV1ToV2(previous: LegacyWorld): LegacyWorld {
  const next = { ...previous, version: 2 as const, grazers: [], nests: [] };
  initializeGrazers(next as unknown as World);
  return next;
}

function migrateV2ToV3(previous: LegacyWorld): Revision1World {
  return { ...previous, version: 3, schemaRevision: 1, weatherCall: { startedAt: null, nextAllowedAt: 0 } };
}

function migrateRevision1To2(previous: Revision1World): Revision2World {
  return { ...previous, schemaRevision: 2, currents: [] };
}

function migrateRevision2To3(previous: Revision2World): Revision3World {
  return {
    ...previous,
    schemaRevision: 3,
    skimmers: [],
    skimmerAdmissionAt: previous.elapsed,
    organisms: previous.organisms.map((entry) => ({ ...entry, pigmentCredit: 0 })),
    ecologyLedger: {
      mineralizedPigment: 0,
      maintenancePigment: 0,
      emittedLight: 0,
      pigmentConverted: 0,
      feedingCreditLost: 0,
    },
  };
}

function migrateRevision3To4(previous: Revision3World): Revision4World {
  return {
    ...previous,
    schemaRevision: 4,
    reedwells: [],
    reedwellAdmissionAt: previous.elapsed,
    reedwellCandidateAfterId: 0,
    ecologyLedger: {
      ...previous.ecologyLedger,
      daylightHarvested: 0,
      daylightUnharvested: 0,
      reedwellEmittedLight: 0,
      reedwellDissipatedLight: 0,
    },
  };
}

function migrateRevision4To5(previous: Revision4World): Revision5World {
  return {
    ...previous,
    schemaRevision: 5,
    rainbells: [],
    rainbellAdmissionAt: previous.elapsed,
    rainbellCandidateAfterId: 0,
    ecologyLedger: {
      ...previous.ecologyLedger,
      rainbellIntake: 0,
      rainbellPumpingPigment: 0,
      rainbellMaintenancePigment: 0,
    },
  };
}

function migrateRevision5To6(previous: Revision5World): Revision6World {
  return {
    ...previous,
    schemaRevision: 6,
    siltstitchers: [],
    siltstitcherAdmissionAt: previous.elapsed,
    siltstitcherCandidateAfterId: 0,
    ecologyLedger: {
      ...previous.ecologyLedger,
      siltstitcherNestReserve: 0,
      siltstitcherNestCargo: 0,
      siltstitcherOutwardPigment: 0,
      siltstitcherMaintenancePigment: 0,
    },
  };
}

function migrateRevision6To7(previous: Revision6World): Revision7World {
  return {
    ...previous,
    schemaRevision: 7,
    glassLimpets: [],
    skimmerCandidateAfterId: 0,
    glassLimpetAdmissionAt: previous.elapsed,
    glassLimpetCandidateAfterId: 0,
    nextFoundingTick: previous.tick,
    foundingTypeCursor: 0,
    ecologyLedger: { ...previous.ecologyLedger, glassLimpetIntake: 0, glassLimpetMaintenancePigment: 0 },
  };
}

function migrateRevision7To8(previous: Revision7World): Revision8World {
  return {
    ...previous,
    schemaRevision: 8,
    cargoMites: [],
    cargoMiteAdmissionAt: previous.elapsed,
    cargoMiteCandidateAfterId: 0,
    ecologyLedger: { ...previous.ecologyLedger, cargoMiteIntake: 0, cargoMiteMaintenancePigment: 0 },
  };
}

function migrateRevision8To9(previous: Revision8World): Revision9World {
  return {
    ...previous,
    schemaRevision: 9,
    organisms: previous.organisms.map(withBaselineTraits),
    grazers: previous.grazers.map(withBaselineTraits),
    skimmers: previous.skimmers.map(withBaselineTraits),
    reedwells: previous.reedwells.map(withBaselineTraits),
    rainbells: previous.rainbells.map(withBaselineTraits),
    siltstitchers: previous.siltstitchers.map(withBaselineTraits),
    glassLimpets: previous.glassLimpets.map(withBaselineTraits),
    cargoMites: previous.cargoMites.map(withBaselineTraits),
    ecologyLedger: { ...previous.ecologyLedger, ambientHarvested: 0 },
  };
}

function migrateRevision9To10(previous: Revision9World): Revision10World {
  return {
    ...previous,
    schemaRevision: 10,
    remains: [],
    marlgrubs: [],
    marlgrubAdmissionAt: previous.elapsed,
    marlgrubCandidateAfterId: 0,
    ecologyLedger: {
      ...previous.ecologyLedger,
      remainsCreated: 0,
      remainsConsumed: 0,
      remainsDecayed: 0,
      marlgrubIntake: 0,
      marlgrubMaintenancePigment: 0,
    },
  };
}

function migrateRevision10To11(previous: Revision10World): Revision11World {
  return { ...previous, schemaRevision: 11, lastSeenAt: null };
}

function migrateRevision11To12(previous: Revision11World): Revision12World {
  return {
    ...previous,
    schemaRevision: 12,
    fossils: [],
    remains: previous.remains.map((entry) => ({ ...entry, source: 'unknown' as const })),
    ecologyLedger: { ...previous.ecologyLedger, fossilsFormed: 0 },
  };
}

function migrateRevision12To13(previous: Revision12World): Revision13World {
  const habitat = linkedHabitat();
  return {
    ...previous,
    schemaRevision: 13,
    pools: habitat.pools,
    channel: habitat.channel,
  };
}

function migrateRevision13To14(previous: Revision13World): Revision14World {
  return {
    ...previous,
    schemaRevision: 14,
    seamAccrued: 0,
    ecologyLedger: { ...previous.ecologyLedger, seamDissolved: 0 },
  };
}

function migrateRevision14To15(previous: Revision14World): Revision15World {
  return {
    ...previous,
    schemaRevision: 15,
    awayTraces: [],
    shoreMemory: [],
  };
}

function withSkimmerLineage(skimmer: Revision15Skimmer, elapsed: number): Skimmer {
  return {
    ...skimmer,
    parentId: null,
    nextBirthAt: elapsed - skimmer.age + SPECIES_CATALOG.skimmer.maturityAge,
  };
}

function migrateRevision15To16(previous: Revision15World): Revision16World {
  return {
    ...previous,
    schemaRevision: 16,
    skimmers: previous.skimmers.map((skimmer) => withSkimmerLineage(skimmer, previous.elapsed)),
  };
}

function withSiltstitcherLineage(body: Revision16Siltstitcher, elapsed: number): Siltstitcher {
  return {
    ...body,
    parentId: null,
    nextBirthAt: elapsed - body.age + SPECIES_CATALOG.siltstitcher.maturityAge,
  };
}

function migrateRevision16To17(previous: Revision16World): Revision17World {
  return {
    ...previous,
    schemaRevision: 17,
    siltstitchers: previous.siltstitchers.map((body) => withSiltstitcherLineage(body, previous.elapsed)),
  };
}

function withMarlgrubLineage(grub: Revision17Marlgrub, elapsed: number): Marlgrub {
  return {
    ...grub,
    parentId: null,
    nextBirthAt: elapsed - grub.age + SPECIES_CATALOG.marlgrub.maturityAge,
  };
}

function migrateRevision17To18(previous: Revision17World): Revision18World {
  return {
    ...previous,
    schemaRevision: 18,
    marlgrubs: previous.marlgrubs.map((grub) => withMarlgrubLineage(grub, previous.elapsed)),
  };
}

function withGlassLimpetLineage(limpet: Revision18GlassLimpet, elapsed: number): GlassLimpet {
  return {
    ...limpet,
    parentId: null,
    nextBirthAt: elapsed - limpet.age + SPECIES_CATALOG.glassLimpet.maturityAge,
  };
}

function migrateRevision18To19(previous: Revision18World): Revision19World {
  return {
    ...previous,
    schemaRevision: 19,
    glassLimpets: previous.glassLimpets.map((limpet) => withGlassLimpetLineage(limpet, previous.elapsed)),
  };
}

function migrateRevision19To20(previous: Revision19World): Revision20World {
  return {
    ...previous,
    schemaRevision: 20,
    ecologyLedger: {
      ...previous.ecologyLedger,
      tidePigmentIn: 0,
      tidePigmentOut: 0,
      tideArrivals: 0,
      tideDepartures: 0,
    },
  };
}

function migrateRevision20To21(previous: Revision20World): Revision21World {
  return {
    ...previous,
    schemaRevision: 21,
    ecologyLedger: {
      ...previous.ecologyLedger,
      strandlineSettled: 0,
      strandlineLeached: 0,
    },
  };
}

function migrateRevision21To22(previous: Revision21World): Revision22World {
  return {
    ...previous,
    schemaRevision: 22,
    ecologyLedger: {
      ...previous.ecologyLedger,
      precipitated: 0,
    },
  };
}

function migrateRevision22To23(previous: Revision22World): World {
  return {
    ...previous,
    schemaRevision: 23,
    lineageChronicle: emptyChronicle(),
  };
}

export function serializeWorld(world: World): string {
  return JSON.stringify(world);
}

export function restoreWorld(input: string): World | null {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_SAVE_LENGTH) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (
    !record(parsed) ||
    (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3) ||
    !integer(parsed.seed, 0, 0xffffffff) ||
    !integer(parsed.randomState, 0, 0xffffffff) ||
    !range(parsed.elapsed, 0, MAX_NUMBER) ||
    !integer(parsed.tick) ||
    !integer(parsed.nextId, 1) ||
    !range(parsed.consumed, 0, MAX_NUMBER)
  )
    return null;

  if (
    (parsed.version === 3 &&
      (!integer(parsed.schemaRevision, 1, 23) || !weatherCall(parsed.weatherCall, parsed.elapsed))) ||
    (parsed.version !== 3 && ('schemaRevision' in parsed || 'weatherCall' in parsed || 'currents' in parsed))
  )
    return null;
  syncTide(parsed.elapsed as number);
  let currents: Current[] = [];
  if (parsed.version === 3 && integer(parsed.schemaRevision, 2, 23)) {
    if (
      !Array.isArray(parsed.currents) ||
      parsed.currents.length > MAX_CURRENTS ||
      !parsed.currents.every((entry: unknown) => current(entry, parsed.elapsed as number))
    )
      return null;
    currents = parsed.currents as Current[];
  } else if ('currents' in parsed) return null;

  const chronicleRevision = parsed.version === 3 && parsed.schemaRevision === 23;
  const precipitationRevision = parsed.version === 3 && (parsed.schemaRevision === 22 || chronicleRevision);
  const strandlineRevision = parsed.version === 3 && (parsed.schemaRevision === 21 || precipitationRevision);
  const tideRevision = parsed.version === 3 && (parsed.schemaRevision === 20 || strandlineRevision);
  const limpetLineageRevision = parsed.version === 3 && (parsed.schemaRevision === 19 || tideRevision);
  const grubLineageRevision = parsed.version === 3 && (parsed.schemaRevision === 18 || limpetLineageRevision);
  const stitcherLineageRevision = parsed.version === 3 && (parsed.schemaRevision === 17 || grubLineageRevision);
  const lineageRevision = parsed.version === 3 && (parsed.schemaRevision === 16 || stitcherLineageRevision);
  const tracesRevision = parsed.version === 3 && (parsed.schemaRevision === 15 || lineageRevision);
  const seamRevision = parsed.version === 3 && (parsed.schemaRevision === 14 || tracesRevision);
  const linkedRevision = parsed.version === 3 && (parsed.schemaRevision === 13 || seamRevision);
  const fossilsRevision = parsed.version === 3 && (parsed.schemaRevision === 12 || linkedRevision);
  const catchUpRevision = parsed.version === 3 && (parsed.schemaRevision === 11 || fossilsRevision);
  const remainsRevision = parsed.version === 3 && (parsed.schemaRevision === 10 || catchUpRevision);
  const traitRevision = parsed.version === 3 && (parsed.schemaRevision === 9 || remainsRevision);
  const { organisms, lights, sediment: deposits } = parsed;
  if (
    !Array.isArray(organisms) ||
    organisms.length < 1 ||
    organisms.length > LIMITS.organisms ||
    !Array.isArray(lights) ||
    lights.length > LIMITS.lights ||
    !Array.isArray(deposits) ||
    deposits.length > LIMITS.sediment
  )
    return null;
  if (!organisms.every((entry) => organism(entry, traitRevision)) || !lights.every(light) || !deposits.every(sediment))
    return null;
  const miteRevision = parsed.version === 3 && (parsed.schemaRevision === 8 || traitRevision);
  const limpetRevision = parsed.version === 3 && (parsed.schemaRevision === 7 || miteRevision);
  const stitching = parsed.version === 3 && (parsed.schemaRevision === 6 || limpetRevision);
  const pumping = parsed.version === 3 && (parsed.schemaRevision === 5 || stitching);
  const planted = parsed.version === 3 && (parsed.schemaRevision === 4 || pumping);
  const prism = parsed.version === 3 && (parsed.schemaRevision === 3 || planted);
  let skimmers: Skimmer[] = [];
  if (prism) {
    if (
      !organisms.every((entry) => record(entry) && range(entry.pigmentCredit, 0, 1)) ||
      !Array.isArray(parsed.skimmers) ||
      parsed.skimmers.length > SKIMMER_CAP ||
      parsed.skimmers.length > NEW_TYPE_POPULATION_CAP ||
      !parsed.skimmers.every((entry) =>
        skimmer(entry, parsed.elapsed as number, parsed.nextId as number, traitRevision, lineageRevision),
      ) ||
      !range(parsed.skimmerAdmissionAt, 0, Math.min(MAX_NUMBER, parsed.elapsed + 60)) ||
      !ledger(
        parsed.ecologyLedger,
        planted,
        pumping,
        stitching,
        limpetRevision,
        miteRevision,
        traitRevision,
        remainsRevision,
        fossilsRevision,
        seamRevision,
        tideRevision,
        strandlineRevision,
        precipitationRevision,
      )
    )
      return null;
    if (
      limpetRevision
        ? !integer(parsed.skimmerCandidateAfterId, 0, parsed.nextId - 1)
        : 'skimmerCandidateAfterId' in parsed
    )
      return null;
    skimmers = parsed.skimmers as Skimmer[];
  } else if (
    'skimmers' in parsed ||
    'skimmerAdmissionAt' in parsed ||
    'skimmerCandidateAfterId' in parsed ||
    'ecologyLedger' in parsed ||
    organisms.some((entry) => record(entry) && 'pigmentCredit' in entry)
  )
    return null;

  let reedwells: Reedwell[] = [];
  if (planted) {
    if (
      !Array.isArray(parsed.reedwells) ||
      parsed.reedwells.length > REEDWELL_CAP ||
      parsed.reedwells.length + skimmers.length > NEW_TYPE_POPULATION_CAP ||
      !parsed.reedwells.every((entry) => reedwell(entry, parsed.elapsed as number, traitRevision)) ||
      !integer(parsed.reedwellCandidateAfterId, 0, parsed.nextId - 1) ||
      !range(
        parsed.reedwellAdmissionAt,
        0,
        Math.min(MAX_NUMBER, parsed.elapsed + SPECIES_CATALOG.reedwell.admissionRest),
      )
    )
      return null;
    reedwells = parsed.reedwells as Reedwell[];
  } else if ('reedwells' in parsed || 'reedwellAdmissionAt' in parsed || 'reedwellCandidateAfterId' in parsed)
    return null;

  let rainbells: Rainbell[] = [];
  if (pumping) {
    if (
      !Array.isArray(parsed.rainbells) ||
      parsed.rainbells.length > RAINBELL_CAP ||
      skimmers.length + reedwells.length + parsed.rainbells.length > NEW_TYPE_POPULATION_CAP ||
      !parsed.rainbells.every((entry) =>
        rainbell(entry, parsed.elapsed as number, parsed.nextId as number, traitRevision),
      ) ||
      !integer(parsed.rainbellCandidateAfterId, 0, parsed.nextId - 1) ||
      !range(
        parsed.rainbellAdmissionAt,
        0,
        Math.min(MAX_NUMBER, parsed.elapsed + SPECIES_CATALOG.rainbell.admissionRest),
      )
    )
      return null;
    rainbells = parsed.rainbells as Rainbell[];
  } else if ('rainbells' in parsed || 'rainbellAdmissionAt' in parsed || 'rainbellCandidateAfterId' in parsed)
    return null;

  let siltstitchers: Siltstitcher[] = [];
  if (stitching) {
    if (
      !Array.isArray(parsed.siltstitchers) ||
      parsed.siltstitchers.length > SILTSTITCHER_CAP ||
      skimmers.length + reedwells.length + rainbells.length + parsed.siltstitchers.length > NEW_TYPE_POPULATION_CAP ||
      !parsed.siltstitchers.every((entry) =>
        siltstitcher(entry, parsed.elapsed as number, parsed.nextId as number, traitRevision, stitcherLineageRevision),
      ) ||
      !integer(parsed.siltstitcherCandidateAfterId, 0, parsed.nextId - 1) ||
      !range(
        parsed.siltstitcherAdmissionAt,
        0,
        Math.min(MAX_NUMBER, parsed.elapsed + SPECIES_CATALOG.siltstitcher.admissionRest),
      )
    )
      return null;
    siltstitchers = parsed.siltstitchers as Siltstitcher[];
  } else if (
    'siltstitchers' in parsed ||
    'siltstitcherAdmissionAt' in parsed ||
    'siltstitcherCandidateAfterId' in parsed
  )
    return null;

  let glassLimpets: GlassLimpet[] = [];
  if (limpetRevision) {
    if (
      !Array.isArray(parsed.glassLimpets) ||
      parsed.glassLimpets.length > GLASS_LIMPET_CAP ||
      skimmers.length + reedwells.length + rainbells.length + siltstitchers.length + parsed.glassLimpets.length >
        NEW_TYPE_POPULATION_CAP ||
      !parsed.glassLimpets.every((entry) =>
        glassLimpet(entry, parsed.elapsed as number, parsed.nextId as number, traitRevision, limpetLineageRevision),
      ) ||
      !integer(parsed.glassLimpetCandidateAfterId, 0, parsed.nextId - 1) ||
      !range(
        parsed.glassLimpetAdmissionAt,
        0,
        Math.min(MAX_NUMBER, parsed.elapsed + SPECIES_CATALOG.glassLimpet.admissionRest),
      ) ||
      !integer(parsed.nextFoundingTick, 0, Math.min(MAX_NUMBER, (parsed.tick as number) + 6)) ||
      !integer(parsed.foundingTypeCursor, 0, miteRevision ? 5 : 4)
    )
      return null;
    glassLimpets = parsed.glassLimpets as GlassLimpet[];
    if (
      glassLimpets.some(
        (entry, index) =>
          entry.parentId == null &&
          glassLimpets
            .slice(index + 1)
            .some(
              (other) =>
                other.parentId == null &&
                Math.hypot(entry.x - other.x, entry.y - other.y) < SPECIES_CATALOG.glassLimpet.spacing,
            ),
      )
    )
      return null;
  } else if (
    'glassLimpets' in parsed ||
    'glassLimpetAdmissionAt' in parsed ||
    'glassLimpetCandidateAfterId' in parsed ||
    'nextFoundingTick' in parsed ||
    'foundingTypeCursor' in parsed
  )
    return null;

  let cargoMites: CargoMite[] = [];
  if (miteRevision) {
    if (
      !Array.isArray(parsed.cargoMites) ||
      parsed.cargoMites.length > CARGO_MITE_CAP ||
      skimmers.length +
        reedwells.length +
        rainbells.length +
        siltstitchers.length +
        glassLimpets.length +
        parsed.cargoMites.length >
        NEW_TYPE_POPULATION_CAP ||
      !parsed.cargoMites.every((entry: unknown) =>
        cargoMite(entry, parsed.elapsed as number, parsed.nextId as number, traitRevision),
      ) ||
      !integer(parsed.cargoMiteCandidateAfterId, 0, (parsed.nextId as number) - 1) ||
      !range(
        parsed.cargoMiteAdmissionAt,
        0,
        Math.min(MAX_NUMBER, (parsed.elapsed as number) + SPECIES_CATALOG.cargoMite.admissionRest),
      )
    )
      return null;
    cargoMites = parsed.cargoMites as CargoMite[];
  } else if ('cargoMites' in parsed || 'cargoMiteAdmissionAt' in parsed || 'cargoMiteCandidateAfterId' in parsed)
    return null;

  let remains: Remain[] = [];
  let marlgrubs: Marlgrub[] = [];
  if (remainsRevision) {
    if (
      !Array.isArray(parsed.remains) ||
      parsed.remains.length > LIMITS.remains ||
      !parsed.remains.every((entry: unknown) => remain(entry, fossilsRevision)) ||
      !Array.isArray(parsed.marlgrubs) ||
      parsed.marlgrubs.length > MARLGRUB_CAP ||
      skimmers.length +
        reedwells.length +
        rainbells.length +
        siltstitchers.length +
        glassLimpets.length +
        cargoMites.length +
        parsed.marlgrubs.length >
        NEW_TYPE_POPULATION_CAP ||
      !parsed.marlgrubs.every((entry: unknown) =>
        marlgrub(entry, parsed.elapsed as number, parsed.nextId as number, true, grubLineageRevision),
      ) ||
      !integer(parsed.marlgrubCandidateAfterId, 0, (parsed.nextId as number) - 1) ||
      !range(
        parsed.marlgrubAdmissionAt,
        0,
        Math.min(MAX_NUMBER, (parsed.elapsed as number) + SPECIES_CATALOG.marlgrub.admissionRest),
      )
    )
      return null;
    remains = parsed.remains as Remain[];
    marlgrubs = parsed.marlgrubs as Marlgrub[];
  } else if (
    'remains' in parsed ||
    'marlgrubs' in parsed ||
    'marlgrubAdmissionAt' in parsed ||
    'marlgrubCandidateAfterId' in parsed
  )
    return null;

  let fossils: Fossil[] = [];
  if (fossilsRevision) {
    if (
      !Array.isArray(parsed.fossils) ||
      parsed.fossils.length > LIMITS.fossils ||
      !parsed.fossils.every(fossil) ||
      parsed.fossils.some(
        (entry: Fossil) => typeof entry.formedAt !== 'number' || entry.formedAt > (parsed.elapsed as number) + 1e-6,
      )
    )
      return null;
    fossils = parsed.fossils as Fossil[];
  } else if ('fossils' in parsed) return null;

  if (linkedRevision) {
    if (!isAuthoredHabitat(parsed.pools, parsed.channel)) return null;
  } else if ('pools' in parsed || 'channel' in parsed) return null;

  if (seamRevision) {
    if (
      !range(parsed.seamAccrued, 0, 1) ||
      !range(
        MINERAL_SEAM.capacity -
          (parsed.seamAccrued as number) -
          ((parsed.ecologyLedger as EcologyLedger).seamDissolved ?? 0),
        0,
        MINERAL_SEAM.capacity,
      )
    )
      return null;
  } else if ('seamAccrued' in parsed) return null;

  let awayTraces: AwayTrace[] = [];
  let shoreMemoryEntries: ShoreMemory[] = [];
  if (tracesRevision) {
    if (
      !Array.isArray(parsed.awayTraces) ||
      parsed.awayTraces.length > TRACE_MARK_CAP ||
      !parsed.awayTraces.every((entry: unknown) => awayTrace(entry, parsed.elapsed as number)) ||
      !Array.isArray(parsed.shoreMemory) ||
      parsed.shoreMemory.length > TRACE_MEMORY_CAP ||
      !parsed.shoreMemory.every((entry: unknown) => shoreMemory(entry, parsed.elapsed as number))
    )
      return null;
    const placed: AwayTrace[] = [];
    for (const entry of parsed.awayTraces as AwayTrace[]) {
      const next = placeAwayTrace(entry);
      if (next) placed.push(next);
    }
    const settled = settleAwayTraces(placed, parsed.shoreMemory as ShoreMemory[], parsed.elapsed as number);
    awayTraces = settled.traces;
    shoreMemoryEntries = settled.memory;
  } else if ('awayTraces' in parsed || 'shoreMemory' in parsed) return null;

  let savedChronicle: LineageChronicle = emptyChronicle();
  if (chronicleRevision) {
    if (!lineageChronicle(parsed.lineageChronicle, parsed.elapsed as number)) return null;
    savedChronicle = parsed.lineageChronicle as LineageChronicle;
  } else if ('lineageChronicle' in parsed) return null;

  if (catchUpRevision) {
    if (!(parsed.lastSeenAt === null || integer(parsed.lastSeenAt, 0))) return null;
  } else if ('lastSeenAt' in parsed) return null;

  let grazers: Grazer[] = [];
  let nests: Nest[] = [];
  if (parsed.version >= 2) {
    if (
      !Array.isArray(parsed.grazers) ||
      parsed.grazers.length > LIMITS.grazers ||
      !Array.isArray(parsed.nests) ||
      parsed.nests.length > LIMITS.nests ||
      !parsed.grazers.every((entry) => grazer(entry, traitRevision)) ||
      !parsed.nests.every(nest)
    )
      return null;
    grazers = parsed.grazers as Grazer[];
    nests = parsed.nests as Nest[];
    const nestIds = new Set(nests.map((entry) => entry.id));
    if (grazers.some((entry) => !nestIds.has(entry.nestId))) return null;
  } else if (parsed.nextId > MAX_NUMBER - 8) return null;

  const nestIds = new Set(nests.map((entry) => entry.id));
  if (skimmers.some((entry) => !nestIds.has(entry.homeNestId))) return null;
  const ids = new Set<number>();
  let largestId = 0;
  for (const entry of [
    ...organisms,
    ...lights,
    ...deposits,
    ...grazers,
    ...nests,
    ...currents,
    ...skimmers,
    ...reedwells,
    ...rainbells,
    ...siltstitchers,
    ...glassLimpets,
    ...cargoMites,
    ...marlgrubs,
    ...remains,
    ...fossils,
  ]) {
    const id = (entry as Record<string, unknown>).id as number;
    if (ids.has(id)) return null;
    ids.add(id);
    largestId = Math.max(largestId, id);
  }
  if (parsed.nextId <= largestId) return null;
  const sedimentIds = new Set(deposits.map((entry) => (entry as Sediment).id));
  if (
    skimmers.some(
      (entry) =>
        entry.targetSedimentId !== null && ids.has(entry.targetSedimentId) && !sedimentIds.has(entry.targetSedimentId),
    )
  )
    return null;
  if (
    rainbells.some((entry) =>
      [entry.feedTargetSedimentId, entry.pumpTargetSedimentId].some(
        (id) => id !== null && ids.has(id) && !sedimentIds.has(id),
      ),
    )
  )
    return null;
  if (
    glassLimpets.some(
      (entry) =>
        entry.targetSedimentId !== null && ids.has(entry.targetSedimentId) && !sedimentIds.has(entry.targetSedimentId),
    )
  )
    return null;
  const grazerIds = new Set(grazers.map((entry) => entry.id));
  const miteIds = new Set(cargoMites.map((entry) => entry.id));
  const skimmerIds = new Set(skimmers.map((entry) => entry.id));
  if (
    cargoMites.some(
      (entry) =>
        (entry.hostId !== null && !grazerIds.has(entry.hostId)) ||
        (entry.targetHostId !== null && ids.has(entry.targetHostId) && !grazerIds.has(entry.targetHostId)) ||
        (entry.parentId !== null && ids.has(entry.parentId) && !miteIds.has(entry.parentId)),
    )
  )
    return null;
  if (
    lineageRevision &&
    skimmers.some((entry) => entry.parentId !== null && ids.has(entry.parentId) && !skimmerIds.has(entry.parentId))
  )
    return null;
  const siltstitcherIds = new Set(siltstitchers.map((entry) => entry.id));
  if (
    stitcherLineageRevision &&
    siltstitchers.some(
      (entry) => entry.parentId !== null && ids.has(entry.parentId) && !siltstitcherIds.has(entry.parentId),
    )
  )
    return null;
  const miteHostCounts = new Map<number, number>();
  for (const entry of cargoMites)
    if (entry.hostId !== null) {
      const count = (miteHostCounts.get(entry.hostId) ?? 0) + 1;
      if (count > SPECIES_CATALOG.cargoMite.hostCap) return null;
      miteHostCounts.set(entry.hostId, count);
    }
  if (
    cargoMites.some(
      (entry) =>
        entry.hostId !== null &&
        !grazers.some(
          (host) =>
            host.id === entry.hostId &&
            Math.hypot(entry.x - host.x, entry.y - host.y) <= 1e-6 &&
            Math.hypot(entry.vx - host.vx, entry.vy - host.vy) <= 1e-6,
        ),
    )
  )
    return null;
  const remainIds = new Set(remains.map((entry) => entry.id));
  if (
    marlgrubs.some(
      (entry) => entry.targetRemainId !== null && ids.has(entry.targetRemainId) && !remainIds.has(entry.targetRemainId),
    )
  )
    return null;
  const marlgrubIds = new Set(marlgrubs.map((entry) => entry.id));
  if (
    grubLineageRevision &&
    marlgrubs.some((entry) => entry.parentId !== null && ids.has(entry.parentId) && !marlgrubIds.has(entry.parentId))
  )
    return null;
  const glassLimpetIds = new Set(glassLimpets.map((entry) => entry.id));
  if (
    limpetLineageRevision &&
    glassLimpets.some(
      (entry) => entry.parentId !== null && ids.has(entry.parentId) && !glassLimpetIds.has(entry.parentId),
    )
  )
    return null;
  if (siltstitchers.some((entry) => ids.has(entry.homeNestId) && !nestIds.has(entry.homeNestId))) return null;
  if (!stitcherLineageRevision && new Set(siltstitchers.map((entry) => entry.homeNestId)).size !== siltstitchers.length)
    return null;
  const homes = new Map(nests.map((entry) => [entry.id, entry]));
  const stitcherPolicy = SPECIES_CATALOG.siltstitcher;
  if (
    siltstitchers.some((entry) => {
      const home = homes.get(entry.homeNestId);
      if (!home || entry.destination === null) return false;
      const reach = Math.hypot(entry.destination.x - home.x, entry.destination.y - home.y);
      return reach < stitcherPolicy.destinationMinReach - 1e-9 || reach > stitcherPolicy.destinationMaxReach + 1e-9;
    })
  )
    return null;

  // Only the versioned contract enters the simulation; storage is a UI concern.
  const ecology = {
    seed: parsed.seed,
    randomState: parsed.randomState,
    elapsed: parsed.elapsed,
    tick: parsed.tick,
    nextId: parsed.nextId,
    organisms: organisms as Organism[],
    lights: lights as LightSource[],
    sediment: deposits as Sediment[],
    grazers,
    nests,
    consumed: parsed.consumed,
  };
  if (parsed.version === 3) {
    const revision1: Revision1World = {
      ...ecology,
      version: 3,
      schemaRevision: 1,
      weatherCall: { ...(parsed.weatherCall as World['weatherCall']) },
    };
    const revision2: Revision2World =
      parsed.schemaRevision === 1
        ? migrateRevision1To2(revision1)
        : {
            ...revision1,
            schemaRevision: 2,
            currents: currents.filter((entry) => currentStrength(entry, parsed.elapsed as number) > 0),
          };
    const revision3: Revision3World = prism
      ? {
          ...revision2,
          schemaRevision: 3,
          organisms: organisms as Organism[],
          skimmers,
          skimmerAdmissionAt: parsed.skimmerAdmissionAt as number,
          ecologyLedger: { ...(parsed.ecologyLedger as PrismLedger) },
        }
      : migrateRevision2To3(revision2);
    const revision4: Revision4World = planted
      ? {
          ...revision3,
          schemaRevision: 4,
          reedwells,
          reedwellAdmissionAt: parsed.reedwellAdmissionAt as number,
          reedwellCandidateAfterId: parsed.reedwellCandidateAfterId as number,
          ecologyLedger: { ...(parsed.ecologyLedger as ReedwellLedger) },
        }
      : migrateRevision3To4(revision3);
    const revision5: Revision5World = pumping
      ? {
          ...revision4,
          schemaRevision: 5,
          rainbells,
          rainbellAdmissionAt: parsed.rainbellAdmissionAt as number,
          rainbellCandidateAfterId: parsed.rainbellCandidateAfterId as number,
          ecologyLedger: { ...(parsed.ecologyLedger as RainbellLedger) },
        }
      : migrateRevision4To5(revision4);
    const revision6: Revision6World = stitching
      ? {
          ...revision5,
          schemaRevision: 6,
          siltstitchers,
          siltstitcherAdmissionAt: parsed.siltstitcherAdmissionAt as number,
          siltstitcherCandidateAfterId: parsed.siltstitcherCandidateAfterId as number,
          ecologyLedger: { ...(parsed.ecologyLedger as Revision6Ledger) },
        }
      : migrateRevision5To6(revision5);
    const revision7: Revision7World = limpetRevision
      ? {
          ...revision6,
          schemaRevision: 7,
          glassLimpets,
          skimmerCandidateAfterId: parsed.skimmerCandidateAfterId as number,
          glassLimpetAdmissionAt: parsed.glassLimpetAdmissionAt as number,
          glassLimpetCandidateAfterId: parsed.glassLimpetCandidateAfterId as number,
          nextFoundingTick: parsed.nextFoundingTick as number,
          foundingTypeCursor: parsed.foundingTypeCursor as number,
          ecologyLedger: { ...(parsed.ecologyLedger as Revision7Ledger) },
        }
      : migrateRevision6To7(revision6);
    const revision8: Revision8World = miteRevision
      ? {
          ...revision7,
          schemaRevision: 8,
          cargoMites,
          cargoMiteAdmissionAt: parsed.cargoMiteAdmissionAt as number,
          cargoMiteCandidateAfterId: parsed.cargoMiteCandidateAfterId as number,
          ecologyLedger: { ...(parsed.ecologyLedger as Revision8Ledger) },
        }
      : migrateRevision7To8(revision7);
    const revision9: Revision9World =
      parsed.schemaRevision === 9 || remainsRevision
        ? {
            ...revision8,
            schemaRevision: 9,
            organisms: organisms as Organism[],
            grazers,
            skimmers,
            reedwells,
            rainbells,
            siltstitchers,
            glassLimpets,
            cargoMites,
            ecologyLedger: { ...(parsed.ecologyLedger as Revision9Ledger) },
          }
        : migrateRevision8To9(revision8);
    const revision10: Revision10World = remainsRevision
      ? {
          ...revision9,
          schemaRevision: 10,
          remains,
          marlgrubs,
          marlgrubAdmissionAt: parsed.marlgrubAdmissionAt as number,
          marlgrubCandidateAfterId: parsed.marlgrubCandidateAfterId as number,
          ecologyLedger: { ...(parsed.ecologyLedger as Revision11Ledger) },
        }
      : migrateRevision9To10(revision9);
    const revision11: Revision11World = catchUpRevision
      ? { ...revision10, schemaRevision: 11, lastSeenAt: parsed.lastSeenAt as number | null }
      : migrateRevision10To11(revision10);
    const revision12: Revision12World = fossilsRevision
      ? {
          ...revision11,
          schemaRevision: 12,
          fossils,
          remains,
          ecologyLedger: { ...(parsed.ecologyLedger as Revision13Ledger) },
        }
      : migrateRevision11To12(revision11);
    const revision13: Revision13World = linkedRevision
      ? {
          ...revision12,
          schemaRevision: 13,
          pools: parsed.pools as World['pools'],
          channel: parsed.channel as World['channel'],
        }
      : migrateRevision12To13(revision12);
    const revision14: Revision14World = seamRevision
      ? {
          ...revision13,
          schemaRevision: 14,
          seamAccrued: parsed.seamAccrued as number,
          ecologyLedger: { ...(parsed.ecologyLedger as EcologyLedger) },
        }
      : migrateRevision13To14(revision13);
    const revision15: Revision15World = tracesRevision
      ? {
          ...revision14,
          schemaRevision: 15,
          awayTraces,
          shoreMemory: shoreMemoryEntries,
        }
      : migrateRevision14To15(revision14);
    const revision16: Revision16World =
      parsed.schemaRevision === 16 || stitcherLineageRevision
        ? {
            ...revision15,
            schemaRevision: 16,
            skimmers,
          }
        : migrateRevision15To16(revision15);
    const revision17: Revision17World =
      parsed.schemaRevision === 17 || grubLineageRevision
        ? {
            ...revision16,
            schemaRevision: 17,
            siltstitchers,
          }
        : migrateRevision16To17(revision16);
    const revision18: Revision18World =
      parsed.schemaRevision === 18 || limpetLineageRevision
        ? {
            ...revision17,
            schemaRevision: 18,
            marlgrubs,
          }
        : migrateRevision17To18(revision17);
    const revision19: Revision19World = tideRevision
      ? {
          ...revision18,
          schemaRevision: 19,
          glassLimpets,
          ecologyLedger: { ...(parsed.ecologyLedger as Revision19Ledger) },
        }
      : parsed.schemaRevision === 19 || limpetLineageRevision
        ? {
            ...revision18,
            schemaRevision: 19,
            glassLimpets,
          }
        : migrateRevision18To19(revision18);
    const revision20: Revision20World = strandlineRevision
      ? {
          ...revision19,
          schemaRevision: 20,
          ecologyLedger: { ...(parsed.ecologyLedger as Revision20Ledger) },
        }
      : parsed.schemaRevision === 20
        ? {
            ...revision19,
            schemaRevision: 20,
            ecologyLedger: { ...(parsed.ecologyLedger as Revision20Ledger) },
          }
        : migrateRevision19To20(revision19);
    const revision21: Revision21World = precipitationRevision
      ? {
          ...revision20,
          schemaRevision: 21,
          ecologyLedger: { ...(parsed.ecologyLedger as Revision21Ledger) },
        }
      : parsed.schemaRevision === 21
        ? {
            ...revision20,
            schemaRevision: 21,
            ecologyLedger: { ...(parsed.ecologyLedger as Revision21Ledger) },
          }
        : migrateRevision20To21(revision20);
    const revision22: Revision22World = precipitationRevision
      ? {
          ...revision21,
          schemaRevision: 22,
          ecologyLedger: { ...(parsed.ecologyLedger as EcologyLedger) },
        }
      : migrateRevision21To22(revision21);
    return chronicleRevision
      ? {
          ...revision22,
          schemaRevision: 23,
          lineageChronicle: savedChronicle,
        }
      : migrateRevision22To23(revision22);
  }
  let legacy: LegacyWorld = { ...ecology, version: parsed.version };
  if (legacy.version === 1) legacy = migrateV1ToV2(legacy);
  return migrateRevision22To23(
    migrateRevision21To22(
      migrateRevision20To21(
        migrateRevision19To20(
          migrateRevision18To19(
            migrateRevision17To18(
              migrateRevision16To17(
                migrateRevision15To16(
                  migrateRevision14To15(
                    migrateRevision13To14(
                      migrateRevision12To13(
                        migrateRevision11To12(
                          migrateRevision10To11(
                            migrateRevision9To10(
                              migrateRevision8To9(
                                migrateRevision7To8(
                                  migrateRevision6To7(
                                    migrateRevision5To6(
                                      migrateRevision4To5(
                                        migrateRevision3To4(
                                          migrateRevision2To3(migrateRevision1To2(migrateV2ToV3(legacy))),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
