import { describe, expect, it } from 'vitest';
import { profileRecordSchema } from './data/cortizo/schema';
import { buildCortizoFiveAxisCutSpec } from './extensions/manufacturing';
import { GeometryBufferArena } from './kernel/geometryBufferArena';
import { DagToNcSyncQueue } from './app/dagToNcSyncQueue';

describe('DAG→NC sync queue, GC-free geometry arena & Cortizo 5-axis binding', () => {
  it('deterministicky synchronizuje DAG s NC frontou a zruší zastaralé revize (bez race condition)', async () => {
    const queue = new DagToNcSyncQueue<{ width: number }, string>(
      async (snap, revHash, signal) => {
        await new Promise<void>((r) => setTimeout(r, 8));
        if (signal.aborted) {
          throw new Error('aborted');
        }
        return `NC:${revHash}:W=${snap.width}`;
      },
    );

    const p1 = queue.enqueue({ revisionHash: 'rev1', snapshot: { width: 1000 } });
    const p2 = queue.enqueue({ revisionHash: 'rev2', snapshot: { width: 1100 } });
    const p3 = queue.enqueue({ revisionHash: 'rev3', snapshot: { width: 1200 } });

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.status).toBe('superseded');
    expect(r2.status).toBe('superseded');
    expect(r3.status).toBe('completed');
    expect(r3.result).toBe('NC:rev3:W=1200');
    expect(queue.getStats().lastCompletedRevisionHash).toBe('rev3');
    expect(queue.getStats().supersededCount).toBe(2);
  });

  it('GC-free aréna přiděluje přímo zarovnané buffery geometrie a v O(1) resetuje cyklus', () => {
    const arena = new GeometryBufferArena(2048);
    const verts = arena.writeFloat32([0, 0, 0, 100, 0, 0, 100, 50, 0]);
    const indices = arena.allocateUint32(3);
    indices[0] = 0;
    indices[1] = 1;
    indices[2] = 2;

    expect(verts[3]).toBe(100);
    expect(arena.getStats().usedBytes).toBe(48);
    expect(arena.getStats().allocationCount).toBe(2);
    expect(arena.getStats().overflowFallbackCount).toBe(0);

    arena.resetCycle();
    expect(arena.getStats().usedBytes).toBe(0);
    expect(arena.getStats().peakUsedBytes).toBe(48);
    expect(arena.getStats().resetCount).toBe(1);

    // Přetečení bezpečně spadne do samostatné alokace místo havárie
    const big = arena.allocateFloat32(1024);
    expect(big.length).toBe(1024);
    expect(arena.getStats().overflowFallbackCount).toBe(1);
  });

  it('přímo mapuje Cortizo profil na 5-osou řeznou specifikaci včetně pokosů a poctivého původu dat', () => {
    const rectLoop = [
      { kind: 'line' as const, start: [0, 0] as [number, number], end: [60, 0] as [number, number] },
      { kind: 'line' as const, start: [60, 0] as [number, number], end: [60, 45] as [number, number] },
      { kind: 'line' as const, start: [60, 45] as [number, number], end: [0, 45] as [number, number] },
      { kind: 'line' as const, start: [0, 45] as [number, number], end: [0, 0] as [number, number] },
    ];

    const equivalentProfile = profileRecordSchema.parse({
      code: 'C4600',
      category: 'Rám',
      system: 'COR 60',
      type: 'Rám',
      descriptionCs: 'Rám COR 60',
      weightGPerM: 1450,
      surfaceDm2PerM: 4.1,
      crossSection: { source: 'equivalent', outerLoop: rectLoop },
    });

    const specApprox = buildCortizoFiveAxisCutSpec({
      profile: equivalentProfile,
      nominalLengthMm: 1200,
      startMiterAngleDeg: 45,
      endMiterAngleDeg: 45,
      bladeKerfMm: 4,
      machiningAllowanceMm: 0.5,
    });
    expect(specApprox.crossSectionWidthMm).toBe(60);
    expect(specApprox.crossSectionHeightMm).toBe(45);
    expect(specApprox.startMiterOffsetMm).toBeCloseTo(45, 2);
    expect(specApprox.endMiterOffsetMm).toBeCloseTo(45, 2);
    expect(specApprox.grossCutLengthMm).toBeCloseTo(1294.5, 2);
    expect(specApprox.verifiedFromCatalog).toBe(false);
    expect(specApprox.notice_cs).toMatch(/DXF/);

    const contourProfile = {
      ...equivalentProfile,
      crossSection: { source: 'contour' as const, outerLoop: rectLoop, holes: [] },
    };
    const specContour = buildCortizoFiveAxisCutSpec({
      profile: contourProfile,
      nominalLengthMm: 1000,
      startMiterAngleDeg: 90,
      endMiterAngleDeg: 90,
    });
    expect(specContour.verifiedFromCatalog).toBe(true);
    expect(specContour.startMiterOffsetMm).toBe(0);
  });
});
