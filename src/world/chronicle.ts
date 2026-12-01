import { inSea } from './habitat';
import { inStrandline } from './environment/strandline';
import { seasonName, WORLD_DAY_SECONDS, YEAR_DAYS } from './environment/seasons';
import type {
  ChronicleBasin,
  ChronicleCause,
  ChronicleEntry,
  ChronicleKind,
  ChronicleSpecies,
  ChronicleSummary,
  LineageChronicle,
  Point,
  World,
} from './types';
import { CHRONICLE_BASINS, CHRONICLE_CAUSES, CHRONICLE_ENTRY_CAP, CHRONICLE_KINDS, CHRONICLE_SPECIES } from './types';

const SMALL_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

const SPECIES_LABEL: Record<ChronicleSpecies, { singular: string; plural: string }> = {
  lucent: { singular: 'lucent', plural: 'lucents' },
  grazer: { singular: 'pigment grazer', plural: 'pigment grazers' },
  skimmer: { singular: 'skimmer', plural: 'skimmers' },
  reedwell: { singular: 'reedwell', plural: 'reedwells' },
  rainbell: { singular: 'rainbell', plural: 'rainbells' },
  siltstitcher: { singular: 'siltstitcher', plural: 'siltstitchers' },
  glassLimpet: { singular: 'glass limpet', plural: 'glass limpets' },
  cargoMite: { singular: 'cargo mite', plural: 'cargo mites' },
  marlgrub: { singular: 'marlgrub', plural: 'marlgrubs' },
};

const BASIN_LABEL: Record<ChronicleBasin, string> = {
  pool: 'in the pool',
  sea: 'in the sea',
  strandline: 'on the strandline',
};

const RETURN_BASIN_LABEL: Record<ChronicleBasin, string> = {
  pool: 'to the pool',
  sea: 'to the sea',
  strandline: 'on the strandline',
};

interface BasinCounts {
  pool: number;
  sea: number;
  strandline: number;
}

interface LineageWatch {
  basins: Record<ChronicleSpecies, BasinCounts>;
  totals: Record<ChronicleSpecies, number>;
  startTotals: Record<ChronicleSpecies, number>;
  seen: Record<ChronicleSpecies, Record<ChronicleBasin, boolean>>;
}

const WATCH = new WeakMap<World, LineageWatch>();

const SPECIES_BODIES: ReadonlyArray<{ species: ChronicleSpecies; bodies: (world: World) => readonly Point[] }> = [
  { species: 'lucent', bodies: (world) => world.organisms },
  { species: 'grazer', bodies: (world) => world.grazers },
  { species: 'skimmer', bodies: (world) => world.skimmers },
  { species: 'reedwell', bodies: (world) => world.reedwells },
  { species: 'rainbell', bodies: (world) => world.rainbells },
  { species: 'siltstitcher', bodies: (world) => world.siltstitchers },
  { species: 'glassLimpet', bodies: (world) => world.glassLimpets },
  { species: 'cargoMite', bodies: (world) => world.cargoMites },
  { species: 'marlgrub', bodies: (world) => world.marlgrubs },
];

export function emptyChronicle(): LineageChronicle {
  return { entries: [], summary: null };
}

export function isChronicleSpecies(value: unknown): value is ChronicleSpecies {
  return typeof value === 'string' && (CHRONICLE_SPECIES as readonly string[]).includes(value);
}

export function isChronicleBasin(value: unknown): value is ChronicleBasin {
  return typeof value === 'string' && (CHRONICLE_BASINS as readonly string[]).includes(value);
}

export function isChronicleCause(value: unknown): value is ChronicleCause {
  return typeof value === 'string' && (CHRONICLE_CAUSES as readonly string[]).includes(value);
}

export function isChronicleKind(value: unknown): value is ChronicleKind {
  return typeof value === 'string' && (CHRONICLE_KINDS as readonly string[]).includes(value);
}

export function chronicleBasinAt(x: number, y: number): ChronicleBasin {
  if (inStrandline(x, y)) return 'strandline';
  if (inSea(x, y)) return 'sea';
  return 'pool';
}

function emptyBasins(): Record<ChronicleSpecies, BasinCounts> {
  const basins = {} as Record<ChronicleSpecies, BasinCounts>;
  for (const species of CHRONICLE_SPECIES) {
    basins[species] = { pool: 0, sea: 0, strandline: 0 };
  }
  return basins;
}

function emptyTotals(): Record<ChronicleSpecies, number> {
  const totals = {} as Record<ChronicleSpecies, number>;
  for (const species of CHRONICLE_SPECIES) totals[species] = 0;
  return totals;
}

function emptySeen(): Record<ChronicleSpecies, Record<ChronicleBasin, boolean>> {
  const seen = {} as Record<ChronicleSpecies, Record<ChronicleBasin, boolean>>;
  for (const species of CHRONICLE_SPECIES) {
    seen[species] = { pool: false, sea: false, strandline: false };
  }
  return seen;
}

function occupancyOf(world: World): {
  basins: Record<ChronicleSpecies, BasinCounts>;
  totals: Record<ChronicleSpecies, number>;
} {
  const basins = emptyBasins();
  const totals = emptyTotals();
  for (const { species, bodies } of SPECIES_BODIES) {
    for (const body of bodies(world)) {
      const basin = chronicleBasinAt(body.x, body.y);
      basins[species][basin] += 1;
      totals[species] += 1;
    }
  }
  return { basins, totals };
}

function snapshot(world: World): LineageWatch {
  const { basins, totals } = occupancyOf(world);
  const seen = emptySeen();
  for (const species of CHRONICLE_SPECIES) {
    for (const basin of CHRONICLE_BASINS) {
      if (basins[species][basin] > 0) seen[species][basin] = true;
    }
  }
  for (const entry of world.lineageChronicle.entries) {
    if (entry.basin) seen[entry.species][entry.basin] = true;
  }
  return { basins, totals, startTotals: { ...totals }, seen };
}

function watchOf(world: World): LineageWatch {
  let watch = WATCH.get(world);
  if (!watch) {
    watch = snapshot(world);
    WATCH.set(world, watch);
  }
  return watch;
}

function adoptOccupancy(
  watch: LineageWatch,
  next: { basins: Record<ChronicleSpecies, BasinCounts>; totals: Record<ChronicleSpecies, number> },
): void {
  watch.basins = next.basins;
  watch.totals = next.totals;
  for (const species of CHRONICLE_SPECIES) {
    for (const basin of CHRONICLE_BASINS) {
      if (next.basins[species][basin] > 0) watch.seen[species][basin] = true;
    }
  }
}

export function beginLineageTick(world: World): void {
  const existing = WATCH.get(world);
  if (existing) {
    existing.startTotals = { ...existing.totals };
    return;
  }
  WATCH.set(world, snapshot(world));
}

function quantityWord(value: number): string {
  const n = Math.round(value);
  if (n >= 0 && n < SMALL_WORDS.length) return SMALL_WORDS[n];
  return String(n);
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function chronicleDate(elapsed: number): string {
  const dayIndex = Math.max(0, Math.floor(elapsed / WORLD_DAY_SECONDS));
  const year = Math.floor(dayIndex / YEAR_DAYS) + 1;
  const day = (dayIndex % YEAR_DAYS) + 1;
  return `day ${day} of year ${year}, in ${seasonName(elapsed)}`;
}

export function chronicleWhen(elapsed: number): string {
  return `on ${chronicleDate(elapsed)}`;
}

function sameShape(left: ChronicleEntry, right: ChronicleEntry): boolean {
  return (
    left.kind === right.kind &&
    left.species === right.species &&
    left.basin === right.basin &&
    left.cause === right.cause
  );
}

function foldSummary(summary: ChronicleSummary | null, entry: ChronicleEntry): ChronicleSummary {
  const next = summary ?? { until: entry.at, ended: 0, returnedTide: 0, returnedFounding: 0, extinct: 0 };
  next.until = Math.max(next.until, entry.at);
  if (entry.kind === 'ended') next.ended += entry.count;
  else if (entry.kind === 'extinct') next.extinct += entry.count;
  else if (entry.cause === 'tide') next.returnedTide += entry.count;
  else next.returnedFounding += entry.count;
  return next;
}

export function appendChronicleEntry(chronicle: LineageChronicle, entry: ChronicleEntry): void {
  const last = chronicle.entries[chronicle.entries.length - 1];
  if (last && sameShape(last, entry)) {
    last.count += entry.count;
    last.at = entry.at;
    return;
  }
  chronicle.entries.push({ ...entry });
  while (chronicle.entries.length > CHRONICLE_ENTRY_CAP) {
    const oldest = chronicle.entries.shift();
    if (oldest) chronicle.summary = foldSummary(chronicle.summary, oldest);
  }
}

function record(world: World, entry: ChronicleEntry): void {
  appendChronicleEntry(world.lineageChronicle, entry);
}

export function recordLineageEndings(world: World): void {
  const watch = watchOf(world);
  const next = occupancyOf(world);
  for (const species of CHRONICLE_SPECIES) {
    for (const basin of CHRONICLE_BASINS) {
      if (
        watch.basins[species][basin] > 0 &&
        next.basins[species][basin] === 0 &&
        next.totals[species] < watch.totals[species]
      ) {
        record(world, {
          kind: 'ended',
          species,
          basin,
          at: world.elapsed,
          count: 1,
        });
      }
    }
  }
  adoptOccupancy(watch, next);
}

export function recordLineageReturns(world: World, cause: ChronicleCause): void {
  const watch = watchOf(world);
  const next = occupancyOf(world);
  for (const species of CHRONICLE_SPECIES) {
    for (const basin of CHRONICLE_BASINS) {
      if (watch.basins[species][basin] === 0 && next.basins[species][basin] > 0 && watch.seen[species][basin]) {
        record(world, {
          kind: 'returned',
          species,
          basin,
          cause,
          at: world.elapsed,
          count: 1,
        });
      }
    }
  }
  adoptOccupancy(watch, next);
}

export function recordLineageExtinctions(world: World): void {
  const watch = watchOf(world);
  for (const species of CHRONICLE_SPECIES) {
    if (watch.startTotals[species] > 0 && watch.totals[species] === 0) {
      record(world, {
        kind: 'extinct',
        species,
        at: world.elapsed,
        count: 1,
      });
    }
  }
}

function describeEntry(entry: ChronicleEntry): string {
  const label = SPECIES_LABEL[entry.species];
  const when = chronicleWhen(entry.at);
  if (entry.kind === 'ended' && entry.basin) {
    const where = BASIN_LABEL[entry.basin];
    if (entry.count > 1) {
      return `${capitalize(label.plural)} emptied ${where} ${quantityWord(entry.count)} times, last ${when}.`;
    }
    return `The last ${label.singular} died ${where} ${when}.`;
  }
  if (entry.kind === 'returned' && entry.basin && entry.cause) {
    const where = entry.cause === 'tide' ? RETURN_BASIN_LABEL[entry.basin] : BASIN_LABEL[entry.basin];
    if (entry.cause === 'tide') {
      if (entry.count > 1) {
        return `${capitalize(label.plural)} returned ${where} on the tide ${quantityWord(entry.count)} times, last ${when}.`;
      }
      return `${capitalize(label.plural)} returned ${where} on the tide ${when}.`;
    }
    if (entry.count > 1) {
      return `${capitalize(label.plural)} founded ${where} ${quantityWord(entry.count)} times, last ${when}.`;
    }
    return `A ${label.singular} founded ${where} ${when}.`;
  }
  if (entry.count > 1) {
    return `${capitalize(label.plural)} ended everywhere ${quantityWord(entry.count)} times, last ${when}.`;
  }
  return `${capitalize(label.plural)} ended everywhere ${when}.`;
}

function joinCounts(parts: string[]): string {
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

export function describeChronicleSummary(summary: ChronicleSummary | null): string | null {
  if (!summary) return null;
  const parts: string[] = [];
  if (summary.ended > 0) {
    parts.push(`${quantityWord(summary.ended)} lineage ${summary.ended === 1 ? 'ending' : 'endings'}`);
  }
  if (summary.returnedTide > 0) {
    parts.push(
      `${quantityWord(summary.returnedTide)} ${summary.returnedTide === 1 ? 'return' : 'returns'} on the tide`,
    );
  }
  if (summary.returnedFounding > 0) {
    parts.push(
      `${quantityWord(summary.returnedFounding)} paid ${summary.returnedFounding === 1 ? 'founding' : 'foundings'}`,
    );
  }
  if (summary.extinct > 0) {
    parts.push(`${quantityWord(summary.extinct)} ${summary.extinct === 1 ? 'extinction' : 'extinctions'}`);
  }
  if (parts.length === 0) return null;
  return `Earlier: ${joinCounts(parts)}, through ${chronicleDate(summary.until)}.`;
}

export function describeChronicle(chronicle: LineageChronicle | null | undefined): string[] {
  if (!chronicle) return [];
  const lines: string[] = [];
  const summary = describeChronicleSummary(chronicle.summary);
  if (summary) lines.push(summary);
  for (const entry of chronicle.entries) lines.push(describeEntry(entry));
  return lines;
}

export function describeChronicleSince(
  chronicle: LineageChronicle | null | undefined,
  startedAt: number,
  endedAt: number,
): string[] {
  if (!chronicle || endedAt <= startedAt) return [];
  return chronicle.entries
    .filter((entry) => entry.at > startedAt && entry.at <= endedAt)
    .map((entry) => describeEntry(entry));
}
