import { describe, expect, it } from 'vitest';
import { extractProfileBRepWithNodes } from '../../data/cortizo/profileBRepExtractor';
import { coupleHardwareToProfile } from './dynamicHardwareCoupling';
import { DynamicBvhSpatialIndex, intersectRayAabb } from './bvhSpatialIndex';
import {
  AssemblyTransactionalStateManager,
  type AssemblyStateSnapshot,
} from './transactionalStateManager';
import { generateDynamicProfileExtrusion } from '../../render/dynamicExtrusionPipeline';
import { createWindowFrameAssembly } from './windowFrameSample';
import type { HardwareItem } from '../../data/hardware/generatedSchemas';

describe('extensions/assembly - Integrated Cortizo Pipeline', () => {
  const sampleHardware: HardwareItem = {
    schemaVersion: 1,
    id: 'hw_tilt_turn_std',
    name_cs: 'Standardní okenní kování výklopně-otvíravé',
    name_en: 'Standard tilt-turn window gear',
    kind: 'tilt_turn_gear',
    compatibleFamilies: ['window_turn_tilt'],
    weightLimit_kg: 130,
    dimensions_mm: {
      width: 18,
      depth: 38,
      length: 1200,
    },
    machiningOps: [
      {
        operation: 'drill_handle_hole',
        diameter_mm: 12,
        depth_mm: 45,
        position_from_bottom_mm: 1050,
      },
      {
        operation: 'milling_gear_housing',
        width_mm: 18,
        length_mm: 220,
        depth_mm: 8,
      },
    ],
    source: {
      document: 'Cortizo Catalog',
      pages: [14],
      hash: null,
    },
  };

  it('1. Extracts Cortizo profile B-Rep with eurogroove, thermal break and BIM nodes', () => {
    const brep = extractProfileBRepWithNodes('COR-70-EVO-STILE');
    expect(brep.profileCode).toBe('COR-70-EVO-STILE');
    expect(brep.nodePointsById.node_eurogroove).toBeDefined();
    expect(brep.nodePointsById.node_thermal_break).toBeDefined();
    expect(brep.nodePointsById.node_glazing).toBeDefined();

    expect(brep.bimMetadata.thermalBreak.stripWidthMm).toBe(34);
    expect(brep.bimMetadata.thermalBreak.ufValueWPerM2K).toBe(1.2);
    expect(brep.bimMetadata.material.alloy).toBe('EN-AW-6063');
  });

  it('2. Dynamically couples hardware to eurogroove and derives profile machining ops', () => {
    const brep = extractProfileBRepWithNodes('COR-70-EVO-STILE');
    const coupled = coupleHardwareToProfile(
      sampleHardware,
      'stile-left',
      brep,
      { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      1500,
      { positionFromBottomMm: 1050 },
    );

    expect(coupled.anchorNodeId).toBe('node_eurogroove');
    expect(coupled.positionFromBottomMm).toBe(1050);
    expect(coupled.worldTransform.position[1]).toBeCloseTo(1050, 1);
    expect(coupled.derivedMachiningOps).toHaveLength(2);
    expect(coupled.derivedMachiningOps[0]?.operation).toBe('drill_handle_hole');
    expect(coupled.derivedMachiningOps[0]?.diameterMm).toBe(12);
    expect(coupled.derivedMachiningOps[1]?.operation).toBe('milling_gear_housing');
  });

  it('3. Dynamic BVH spatial index raycasts AABB slabs and prunes queries', () => {
    const index = new DynamicBvhSpatialIndex();
    index.updateItem('frame_left', { min: [0, 0, 0], max: [60, 1500, 45] });
    index.updateItem('frame_right', { min: [1140, 0, 0], max: [1200, 1500, 45] });

    // Test přímého paprsku zepředu na frame_left
    const rayHit = intersectRayAabb([30, 750, 100], [0, 0, -1], { min: [0, 0, 0], max: [60, 1500, 45] });
    expect(rayHit.hit).toBe(true);
    expect(rayHit.distance).toBeCloseTo(55, 1);

    // Raycast do BVH stromu
    const hits = index.raycast([30, 750, 100], [0, 0, -1]);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.entityId).toBe('frame_left');

    // Raycast mimo
    const misses = index.raycast([500, 750, 100], [0, 0, -1]);
    expect(misses).toHaveLength(0);
  });

  it('4. Transactional state manager applies updates, tracks dirty bits, and rolls back on cycle', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const initSnapshot: AssemblyStateSnapshot = {
      assembly: asm,
      chain: { id: 'chain_test', rootComponentId: 'rail-bottom', joints: [], gripPointsByComponent: {} },
      parameters: { widthMm: 1200, heightMm: 1500 },
      attachedHardware: [],
    };

    const manager = new AssemblyTransactionalStateManager(initSnapshot);

    // Úspěšná transakce se změnou rozměru
    const res = manager.commitTransaction('Změna šířky na 1400 mm', (cur) => ({
      ...cur,
      parameters: { ...cur.parameters, widthMm: 1400 },
      assembly: {
        ...cur.assembly,
        components: cur.assembly.components.map((c) =>
          c.id === 'rail-bottom' ? { ...c, lengthMm: 1400 } : c,
        ),
      },
    }));

    expect(res.success).toBe(true);
    expect(res.dirtyComponentIds).toContain('rail-bottom');
    expect(manager.getSnapshot().assembly.components.find((c) => c.id === 'rail-bottom')?.lengthMm).toBe(1400);

    // Rollback transakce s neplatným rozměrem
    const badRes = manager.commitTransaction('Neplatný záporný rozměr', (cur) => ({
      ...cur,
      parameters: { ...cur.parameters, widthMm: -50 },
    }));

    expect(badRes.success).toBe(false);
    expect(badRes.rolledBack).toBe(true);
    expect(manager.getSnapshot().parameters.widthMm).toBe(1400); // Předchozí platný stav zachován

    // Undo / Redo
    expect(manager.undo()).toBe(true);
    expect(manager.getSnapshot().assembly.components.find((c) => c.id === 'rail-bottom')?.lengthMm).toBe(1200);
    expect(manager.redo()).toBe(true);
    expect(manager.getSnapshot().assembly.components.find((c) => c.id === 'rail-bottom')?.lengthMm).toBe(1400);
  });

  it('5. Dynamic profile extrusion generates vertex buffers, normals, and indices', () => {
    const contour: [number, number][] = [
      [0, 0],
      [60, 0],
      [60, 45],
      [0, 45],
    ];

    const mesh = generateDynamicProfileExtrusion(contour, 1200, 45, 45);
    expect(mesh.vertexCount).toBeGreaterThan(0);
    expect(mesh.triangleCount).toBeGreaterThan(0);
    expect(mesh.positions.length).toBe(mesh.vertexCount * 3);
    expect(mesh.normals.length).toBe(mesh.vertexCount * 3);
    expect(mesh.indices.length).toBe(mesh.triangleCount * 3);
  });

  it('6. State manager reset clears incomplete transactions, dirty bits, and restores topology from last valid baseline', async () => {
    const { AssemblySceneGraph } = await import('./sceneGraphManager');
    const { mat4Translation } = await import('./kinematics');

    const sg = new AssemblySceneGraph();
    sg.setRoot('frame', 'Rám');
    sg.addNode('rail-bottom', 'Spodní rám', 'frame', mat4Translation(0, 0, 0));
    sg.addNode('stile-left', 'Levá stojka', 'frame', mat4Translation(-600, 0, 0));
    sg.rebuildTopologyFromRoot();

    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const initSnapshot: AssemblyStateSnapshot = {
      assembly: asm,
      chain: { id: 'chain_reset', rootComponentId: 'rail-bottom', joints: [], gripPointsByComponent: {} },
      parameters: { widthMm: 1200, heightMm: 1500 },
      attachedHardware: [],
    };

    const manager = new AssemblyTransactionalStateManager(initSnapshot, 50, sg);

    // 1. Potvrzená transakce vytvoří nový poslední validní základ a nastaví dirty bity
    const committed = manager.commitTransaction('Zvětšit šířku na 1350 mm', (cur) => ({
      ...cur,
      parameters: { ...cur.parameters, widthMm: 1350 },
      assembly: {
        ...cur.assembly,
        components: cur.assembly.components.map((c) =>
          c.id === 'rail-bottom' ? { ...c, lengthMm: 1350 } : c,
        ),
      },
    }));
    expect(committed.success).toBe(true);
    expect(manager.getDirtyComponents().has('rail-bottom')).toBe(true);

    // 2. Zahájíme dvě neúplné/otevřené transakce a zařadíme úlohu do fronty
    manager.beginTransaction('Neúplná transakce A');
    manager.beginTransaction('Neúplná transakce B');
    expect(manager.getPendingTransactionCount()).toBe(2);

    // Přidáme sirotčí položku do BVH a zašpiníme uzel v grafu scény
    manager.getBvhIndex().updateItem('orphan-ghost', { min: [0, 0, 0], max: [10, 10, 10] });
    sg.setLocalMatrix('stile-left', mat4Translation(-675, 0, 0));
    expect(sg.getDirtyCount()).toBeGreaterThan(0);

    let ghostRan = false;
    manager.getAsyncJobQueue().enqueue({
      id: 'pending_job_1',
      description: 'Neukončený přepočet',
      execute: () => {
        ghostRan = true;
      },
    });
    manager.getAsyncJobQueue().enqueue({
      id: 'pending_job_2',
      description: 'Čekající úloha',
      execute: () => {
        ghostRan = true;
      },
    });

    // 3. Spustíme plný reset stavového manažeru
    const resetResult = manager.resetStateManager();

    expect(resetResult.success).toBe(true);
    expect(resetResult.baselineSource).toBe('last-valid-baseline');
    expect(resetResult.clearedTransactionCount).toBe(2);
    expect(resetResult.clearedJobCount).toBeGreaterThanOrEqual(1);
    expect(resetResult.clearedDirtyComponentIds).toContain('rail-bottom');
    expect(resetResult.clearedSceneGraphDirtyCount).toBeGreaterThan(0);
    expect(resetResult.bvhDirtyAfterReset).toBe(false);
    expect(resetResult.restoredComponentCount).toBe(asm.components.length);
    expect(resetResult.topologicalOrder.length).toBeGreaterThan(0);

    // Ověříme čistý stav po resetu
    expect(manager.getPendingTransactionCount()).toBe(0);
    expect(manager.getDirtyComponents().size).toBe(0);
    expect(manager.getBvhIndex().getItemCount()).toBe(asm.components.length);
    expect(manager.getBvhIndex().getIsDirty()).toBe(false);
    expect(sg.getDirtyCount()).toBe(0);
    expect(sg.getNode('stile-left')?.worldMatrix[3]).toBe(-675);
    expect(manager.getSnapshot().parameters.widthMm).toBe(1350);

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(ghostRan).toBe(true); // první spuštěná úloha již začala synchronně, druhá čekající nesmí doběhnout
    expect(manager.getAsyncJobQueue().getPendingCount()).toBe(0);
  });
});
