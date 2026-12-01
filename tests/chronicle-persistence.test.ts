import { describe, expect, it } from 'vitest';
import { emptyChronicle } from '../src/world/chronicle';
import { restoreWorld, serializeWorld } from '../src/world/persistence';
import { createWorld, stepWorld } from '../src/world/simulation';
import { SCHEMA_REVISION, type World } from '../src/world/types';

function previousRevision(world: World): Record<string, unknown> {
  const previous = structuredClone(world) as unknown as Record<string, unknown>;
  previous.schemaRevision = 22;
  delete previous.lineageChronicle;
  return previous;
}

describe('lineage chronicle snapshot revision', () => {
  it('migrates revision 22 with an empty chronicle and no invented past', () => {
    const before = createWorld(51);
    before.elapsed = 80;
    before.tick = 2400;
    const old = previousRevision(before);
    const source = JSON.stringify(old);
    const migrated = restoreWorld(source)!;
    expect(migrated).not.toBeNull();
    expect(migrated).toMatchObject({
      schemaRevision: SCHEMA_REVISION,
      lastSeenAt: null,
      nextId: old.nextId,
      tick: old.tick,
      elapsed: old.elapsed,
      randomState: old.randomState,
      sediment: old.sediment,
      organisms: old.organisms,
      grazers: old.grazers,
      nests: old.nests,
    });
    expect(migrated.lineageChronicle).toEqual(emptyChronicle());
    expect(JSON.stringify(old)).toBe(source);
    expect(restoreWorld(serializeWorld(migrated))).toEqual(migrated);
  });

  it('round-trips a shore that already wrote chronicle entries and continues identically', () => {
    const world = createWorld(42);
    for (let step = 0; step < 5400; step++) stepWorld(world);
    world.lineageChronicle.entries.push({
      kind: 'ended',
      species: 'siltstitcher',
      basin: 'pool',
      at: world.elapsed,
      count: 1,
    });
    const resumed = restoreWorld(serializeWorld(world))!;
    expect(resumed).toEqual(world);
    for (let step = 0; step < 180; step++) {
      stepWorld(world);
      stepWorld(resumed);
    }
    expect(resumed).toEqual(world);
  });

  it('rejects hybrids, future revisions, and missing chronicles', () => {
    const edits: ((world: Record<string, unknown>) => void)[] = [
      (w) => {
        delete w.lineageChronicle;
      },
      (w) => {
        w.schemaRevision = 22;
      },
      (w) => {
        w.schemaRevision = 24;
      },
      (w) => {
        w.lineageChronicle = { entries: [{ kind: 'ended' }], summary: null };
      },
    ];
    for (const edit of edits) {
      const world = structuredClone(createWorld(4)) as unknown as Record<string, unknown>;
      edit(world);
      expect(restoreWorld(JSON.stringify(world))).toBeNull();
    }
    const old = previousRevision(createWorld(4));
    old.lineageChronicle = emptyChronicle();
    expect(restoreWorld(JSON.stringify(old))).toBeNull();
  });

  it('keeps a saved chronicle on import and bounds snapshot size', () => {
    const world = createWorld(7);
    world.lineageChronicle.entries.push({
      kind: 'ended',
      species: 'reedwell',
      basin: 'pool',
      at: 0,
      count: 1,
    });
    world.lineageChronicle.entries.push({
      kind: 'returned',
      species: 'reedwell',
      basin: 'pool',
      cause: 'tide',
      at: 0,
      count: 1,
    });
    const snapshot = serializeWorld(world);
    expect(snapshot.length).toBeLessThan(1_000_000);
    const imported = restoreWorld(snapshot)!;
    expect(imported.lineageChronicle).toEqual(world.lineageChronicle);
    expect(imported.randomState).toBe(world.randomState);
    expect(imported.organisms).toEqual(world.organisms);
  });
});
