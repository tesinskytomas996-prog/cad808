import { describe, expect, it } from 'vitest';
import { assemblyDocumentSchema, type AssemblyDocument } from '../assembly/schema';
import {
  deriveContractCuttingList,
  exportContractCuttingListCsv,
} from '../cam/contracts';
import {
  EngineJobRunner,
  EngineRegistry,
  type EngineCommand,
} from '../engine';
import {
  constraintSolverEngine,
  decomposeConstraintGraph,
  detectComponentCollisions,
  rebuildWindowFrameAssembly,
  type ExtendedAssemblySolveResult,
} from './index';

function makeBasicAssembly(): AssemblyDocument {
  return assemblyDocumentSchema.parse({
    schemaVersion: 1,
    id: 'basic-asm',
    name: 'Základní test',
    rootComponentId: 'a',
    components: [
      {
        id: 'a',
        name: 'Profil A',
        profileCode: 'P1',
        lengthMm: 100,
        sectionWidthMm: 40,
        sectionHeightMm: 40,
        transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      },
      {
        id: 'b',
        name: 'Profil B',
        profileCode: 'P1',
        lengthMm: 100,
        sectionWidthMm: 40,
        sectionHeightMm: 40,
        transform: { position: [30, 0, 0], rotationDeg: [0, 0, 0] },
      },
      // Nezávislá neukotvená komponenta C (vlastní podsystém se 6 DOF)
      {
        id: 'c',
        name: 'Volný profil C',
        profileCode: 'P2',
        lengthMm: 80,
        sectionWidthMm: 20,
        sectionHeightMm: 20,
        transform: { position: [500, 0, 0], rotationDeg: [0, 0, 0] },
      },
    ],
    constraints: [
      {
        id: 'dist-ab',
        kind: 'distance',
        distanceMm: 120,
        entityA: { componentId: 'a', geometryRef: { entityId: 'a:face:0', expectedKind: 'face' } },
        entityB: { componentId: 'b', geometryRef: { entityId: 'b:face:0', expectedKind: 'face' } },
      },
    ],
  });
}

describe('extensions/solver (KROK 7 Fáze 1)', () => {
  it('rozloží graf vazeb na nezávislé podsystémy, vyřeší distance/coincident a spočítá DOF po komponentách', async () => {
    const asm = makeBasicAssembly();
    const subsystems = decomposeConstraintGraph(asm);
    expect(subsystems).toHaveLength(2);
    expect(subsystems[0]?.grounded).toBe(true);
    expect(subsystems[1]?.grounded).toBe(false);

    const commands: EngineCommand[] = [];
    const registry = new EngineRegistry().register(constraintSolverEngine);
    const runner = new EngineJobRunner(registry, {
      commandBus: { dispatch: (cmd) => commands.push(cmd) },
    });

    const run = await runner.enqueueAndRun<AssemblyDocument, ExtendedAssemblySolveResult>(
      constraintSolverEngine.id,
      {
        modelVersion: 1,
        containsApproximateCrossSection: true,
        parameters: { test: 'dist' },
        payload: asm,
      },
    );

    expect(run.output.ok).toBe(true);
    const res = run.output.data!;
    expect(res.converged).toBe(true);
    expect(res.subsystems).toHaveLength(2);
    expect(res.dofByComponent.a).toBe(0); // ukotvený kořen
    expect(res.dofByComponent.b).toBe(5); // 6 - 1 (distance)
    expect(res.dofByComponent.c).toBe(6); // úplně volný podsystém
    expect(res.statusKind).toBe('underconstrained');
    const pb = res.transforms.b!.position;
    expect(Math.hypot(pb[0], pb[1], pb[2])).toBeCloseTo(120, 1);
    expect(res.collisions).toEqual([]); // žádná kolize mezi oddělenými tělesy
    expect(commands).toHaveLength(1);
    expect(commands[0]?.type).toBe('ASSEMBLY_APPLY_TRANSFORMS');
  });

  it('při rozporu a nekonvergenci vrátí chybu (ok: false), nikdy tichý odhad', async () => {
    const conflictAsm = assemblyDocumentSchema.parse({
      schemaVersion: 1,
      id: 'conflict-asm',
      name: 'Rozporná sestava',
      rootComponentId: 'a',
      components: [
        {
          id: 'a',
          name: 'A',
          profileCode: 'P1',
          lengthMm: 100,
          transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        },
        {
          id: 'b',
          name: 'B',
          profileCode: 'P1',
          lengthMm: 100,
          transform: { position: [10, 0, 0], rotationDeg: [0, 0, 0] },
        },
      ],
      constraints: [
        {
          id: 'c-coinc',
          kind: 'coincident',
          entityA: { componentId: 'a', geometryRef: { entityId: 'a:face:0', expectedKind: 'face' } },
          entityB: { componentId: 'b', geometryRef: { entityId: 'b:face:0', expectedKind: 'face' } },
        },
        {
          id: 'c-dist',
          kind: 'distance',
          distanceMm: 90,
          entityA: { componentId: 'a', geometryRef: { entityId: 'a:face:0', expectedKind: 'face' } },
          entityB: { componentId: 'b', geometryRef: { entityId: 'b:face:0', expectedKind: 'face' } },
        },
      ],
    });

    const registry = new EngineRegistry().register(constraintSolverEngine);
    const runner = new EngineJobRunner(registry);
    const run = await runner.enqueueAndRun<AssemblyDocument, ExtendedAssemblySolveResult>(
      constraintSolverEngine.id,
      {
        modelVersion: 1,
        containsApproximateCrossSection: false,
        parameters: {},
        payload: conflictAsm,
      },
    );

    expect(run.output.ok).toBe(false);
    expect(run.output.data).toBeUndefined();
    expect(run.output.error).toContain('konflikty');
  });

  it('najde kolize jen tam, kde existuje průnik s nenulovým objemem', async () => {
    const asm = assemblyDocumentSchema.parse({
      schemaVersion: 1,
      id: 'col-asm',
      name: 'Kolize',
      rootComponentId: 'p1',
      components: [
        {
          id: 'p1',
          name: 'P1',
          profileCode: 'X',
          lengthMm: 100,
          sectionWidthMm: 40,
          sectionHeightMm: 40,
          transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        },
        {
          id: 'p2',
          name: 'P2 (koliduje s P1)',
          profileCode: 'X',
          lengthMm: 100,
          sectionWidthMm: 40,
          sectionHeightMm: 40,
          transform: { position: [20, 10, 0], rotationDeg: [0, 0, 0] }, // překryv 20×90×40 = 72 000 mm³
        },
        {
          id: 'p3',
          name: 'P3 (čistý odstup)',
          profileCode: 'X',
          lengthMm: 100,
          sectionWidthMm: 40,
          sectionHeightMm: 40,
          transform: { position: [200, 0, 0], rotationDeg: [0, 0, 0] },
        },
      ],
    });

    const transforms = Object.fromEntries(asm.components.map((c) => [c.id, c.transform]));
    const cols = await detectComponentCollisions(asm.components, transforms);
    expect(cols).toHaveLength(1);
    expect(cols[0]?.componentA).toBe('p1');
    expect(cols[0]?.componentB).toBe('p2');
    expect(cols[0]?.intersectionVolumeMm3).toBeCloseTo(72000, 1);
  });

  it('parametrická změna šířky a výšky rámu okna přepočítá řezy přes kernel port a vygeneruje cutting list CSV', async () => {
    const cutCalls: string[] = [];
    const frame = await rebuildWindowFrameAssembly(
      { widthMm: 1400, heightMm: 1800 },
      {
        async recomputeJointCut(compId, angleDeg, end) {
          cutCalls.push(`${compId}:${end}:${angleDeg}`);
          return { lengthMm: 1400 };
        },
      },
    );

    expect(cutCalls.length).toBeGreaterThan(0);
    const list = deriveContractCuttingList(frame);
    expect(list.totalPieces).toBe(5);
    expect(list.rows.some((r) => r.lengthMm === 1400 && r.startCutAngleDeg === 45)).toBe(true);
    expect(list.rows.some((r) => r.lengthMm === 1800 && r.startCutAngleDeg === 45)).toBe(true);
    const csv = exportContractCuttingListCsv(list);
    expect(csv).toContain('Kód profilu');
    expect(csv).toContain('1400,00');
  });
});
