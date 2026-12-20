import { describe, expect, it } from 'vitest';
import { createWindowFrameAssembly } from './windowFrameSample';
import { buildOrientedBox } from './collision';
import { predictAndFilterTrajectoryCollisions } from './collisionPredictor';
import { AsyncInputValidator } from './asyncInputValidator';
import {
  resolveExternalAssemblyRefs,
  type ExternalAssemblyRefNode,
} from './externalRefs';
import {
  createInitialWindowKinematicsState,
  stepWindowKinematics,
} from './windowKinematics';
import { AssemblySceneGraph } from './sceneGraphManager';
import { mat4Translation } from './kinematics';
import { TransactionalCommandEngine } from '../../app/transactionalCommandEngine';
import { AsyncEventBus } from '../../app/asyncEventBus';
import { WebGpuInstancedProfilePipeline } from '../../render/webgpuInstancedProfiles';
import { syncSceneGraphToWebGpuPipeline } from '../../app/sceneGraphWebGpuBridge';

describe('assembly & app runtime - collision prediction, async validation, XRef, window kinematics, rollback, event bus, WebGPU instancing', () => {
  it('predikce kolizí odfiltruje kolidující segmenty trajektorie a propustí bezpečné', () => {
    const obstacle = buildOrientedBox(
      'stile-left',
      'profile',
      { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      { width: 60, height: 1500, length: 45 },
    );

    const report = predictAndFilterTrajectoryCollisions(
      [
        {
          id: 'seg_blocked',
          movingEntityId: 'tool_head',
          startPosition: [-120, 0, 0],
          endPosition: [120, 0, 0],
          halfExtents: [15, 15, 15],
        },
        {
          id: 'seg_safe',
          movingEntityId: 'tool_head',
          startPosition: [200, 0, 0],
          endPosition: [350, 0, 0],
          halfExtents: [15, 15, 15],
        },
      ],
      [obstacle],
      { safetyClearanceMm: 2 },
    );

    expect(report.allowedSegments.map((s) => s.id)).toEqual(['seg_safe']);
    expect(report.blockedSegments.map((s) => s.id)).toEqual(['seg_blocked']);
    expect(report.predictedContacts).toHaveLength(1);
    expect(report.predictedContacts[0]?.obstacleId).toBe('stile-left');
  });

  it('asynchronní validátor zachytí nekonzistentní vstupy a zruší zastaralý běh', async () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const validator = new AsyncInputValidator();

    const first = validator.validate({
      assembly: asm,
      parameters: { widthMm: -100 },
      kerfMm: -1,
    });
    const second = validator.validate({
      assembly: asm,
      parameters: { widthMm: 1200 },
      stockBarLengthMm: 1000,
    });

    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.stale || r1.cancelled).toBe(true);
    expect(r2.valid).toBe(false);
    expect(r2.issues.some((i) => i.code === 'E_OVERSIZED_FOR_STOCK_BAR')).toBe(true);
  });

  it('externí reference (XRef) spočítají světové matice, pořadí načítání a odhalí cyklus i nesoulad revizí', () => {
    const validCatalog: Record<string, ExternalAssemblyRefNode> = {
      root: {
        refId: 'r1',
        assemblyId: 'root',
        label: 'Hlavní fasáda',
        sourceUri: 'xref://root',
        revisionHash: 'aaa111',
        localTransform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        children: [
          {
            edgeId: 'win_1',
            targetAssemblyId: 'window_unit',
            pinnedRevisionHash: 'outdated',
            instanceTransform: { position: [1000, 0, 0], rotationDeg: [0, 0, 0] },
          },
        ],
      },
      window_unit: {
        refId: 'r2',
        assemblyId: 'window_unit',
        label: 'Okenní modul',
        sourceUri: 'xref://window',
        revisionHash: 'bbb222',
        localTransform: { position: [50, 0, 0], rotationDeg: [0, 0, 0] },
        children: [],
      },
    };

    const okRes = resolveExternalAssemblyRefs('root', validCatalog);
    expect(okRes.ok).toBe(true);
    expect(okRes.loadOrder).toEqual(['window_unit', 'root']);
    expect(okRes.instances[1]?.worldMatrix[3]).toBeCloseTo(1050, 1);
    expect(okRes.issues.some((i) => i.code === 'W_XREF_REVISION_MISMATCH')).toBe(true);

    const cyclicCatalog: Record<string, ExternalAssemblyRefNode> = {
      a: {
        refId: 'a',
        assemblyId: 'a',
        label: 'A',
        sourceUri: 'xref://a',
        revisionHash: '1',
        localTransform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        children: [
          {
            edgeId: 'to_b',
            targetAssemblyId: 'b',
            instanceTransform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
          },
        ],
      },
      b: {
        refId: 'b',
        assemblyId: 'b',
        label: 'B',
        sourceUri: 'xref://b',
        revisionHash: '2',
        localTransform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        children: [
          {
            edgeId: 'to_a',
            targetAssemblyId: 'a',
            instanceTransform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
          },
        ],
      },
    };

    const cyclicRes = resolveExternalAssemblyRefs('a', cyclicCatalog);
    expect(cyclicRes.ok).toBe(false);
    expect(cyclicRes.hasCycle).toBe(true);
    expect(cyclicRes.cyclePath).toEqual(['a', 'b', 'a']);
  });

  it('kinematika okenních pantů a zámků vynucuje pojistku chybné manipulace', () => {
    const cfg = { sashWidthMm: 900, sashHeightMm: 1400 };
    let state = createInitialWindowKinematicsState();

    // Zavřená klika blokuje otevření
    state = stepWindowKinematics(state, { turnAngleDeg: 45 }, cfg);
    expect(state.turnAngleDeg).toBe(0);
    expect(state.lockEngaged).toBe(true);
    expect(state.interlockMessage_cs).toContain('Zámek je aktivní');

    // Přepnutí na otvíravou polohu (90°) uvolní boční pant
    state = stepWindowKinematics(state, { handlePosition: 'turn', turnAngleDeg: 60 }, cfg);
    expect(state.lockEngaged).toBe(false);
    expect(state.sideHingeActive).toBe(true);
    expect(state.turnAngleDeg).toBe(60);

    // Nelze otáčet klikou při otevřeném křídle
    state = stepWindowKinematics(state, { handlePosition: 'tilt' }, cfg);
    expect(state.handlePosition).toBe('turn');
    expect(state.interlockMessage_cs).toContain('Pojistka kování');

    // Zavření křídla -> přepnutí na výklopnou polohu (180°) -> vyklopení
    state = stepWindowKinematics(state, { turnAngleDeg: 0 }, cfg);
    state = stepWindowKinematics(state, { handlePosition: 'tilt', tiltAngleDeg: 12 }, cfg);
    expect(state.tiltScissorsActive).toBe(true);
    expect(state.tiltAngleDeg).toBe(12);
    expect(state.turnAngleDeg).toBe(0);
  });

  it('transakční rollback engine vrátí celou vícestupňovou transakci při chybě i při neúspěšné validaci', () => {
    const engine = new TransactionalCommandEngine({ count: 10 });
    const addCmd = (delta: number) => ({
      label: `+${delta}`,
      execute: (s: { count: number }) => ({ count: s.count + delta }),
      undo: (s: { count: number }) => ({ count: s.count - delta }),
    });

    const okTx = engine.runTransaction('Navýšení o 5', (e) => {
      e.execute(addCmd(2));
      e.execute(addCmd(3));
    });
    expect(okTx.ok).toBe(true);
    expect(engine.getState().count).toBe(15);

    const badTx = engine.runTransaction(
      'Překročení limitu',
      (e) => {
        e.execute(addCmd(50));
        e.execute(addCmd(50));
      },
      (s) => ({ valid: s.count <= 30, error: 'Překročen limit' }),
    );
    expect(badTx.ok).toBe(false);
    expect(badTx.rolledBack).toBe(true);
    expect(engine.getState().count).toBe(15);

    engine.undo();
    expect(engine.getState().count).toBe(10);
    engine.redo();
    expect(engine.getState().count).toBe(15);
  });

  it('asynchronní sběrnice událostí oddělí UI od jádra, izoluje chyby a podporuje request/response', async () => {
    const caughtErrors: string[] = [];
    const bus = new AsyncEventBus({
      scheduleMode: 'microtask',
      onError: (topic) => caughtErrors.push(topic),
    });

    const log: string[] = [];
    bus.on<string>('kernel:progress', () => {
      throw new Error('chybný listener');
    });
    bus.on<string>('kernel:progress', (msg) => {
      log.push(msg);
    });

    bus.emit('kernel:progress', '50%');
    // Událost nesmí být doručena synchronně uvnitř volání emit
    expect(log).toHaveLength(0);

    await bus.flush();
    expect(log).toEqual(['50%']);
    expect(caughtErrors).toEqual(['kernel:progress']);

    bus.on<{ value: number }>('kernel:ping', (req) => {
      bus.emit('kernel:pong', { result: req.value * 2 });
    });
    const res = await bus.request<{ value: number }, { result: number }>(
      'kernel:ping',
      { value: 21 },
      'kernel:pong',
      500,
    );
    expect(res.result).toBe(42);
    bus.dispose();
  });

  it('napojení scénového grafu na WebGPU instanční pipeline správně seskupí profily a zabalí buffery', async () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const sg = new AssemblySceneGraph();
    sg.setRoot('frame', 'Rám');
    for (const comp of asm.components) {
      sg.addNode(
        comp.id,
        comp.name,
        'frame',
        mat4Translation(comp.transform.position[0], comp.transform.position[1], comp.transform.position[2]),
      );
    }

    const pipeline = new WebGpuInstancedProfilePipeline();
    await pipeline.initialize();
    const stats = syncSceneGraphToWebGpuPipeline(
      sg,
      asm,
      pipeline,
      new Set(['rail-bottom']),
    );

    expect(pipeline.getWgslSource()).toContain('vs_main');
    expect(pipeline.getWgslSource()).toContain('fs_main');
    expect(stats.totalInstances).toBe(asm.components.length);
    expect(stats.drawCalls).toBe(stats.totalBatches);
    expect(stats.bufferBytes).toBe(asm.components.length * 20 * 4);
    pipeline.dispose();
  });
});
