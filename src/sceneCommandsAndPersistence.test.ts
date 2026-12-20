import { describe, expect, it } from 'vitest';
import { buildFiveAxisMiterOperationFromBoundary } from './extensions/manufacturing/fiveAxisNcContract';
import {
  LocalProjectPersistenceManager,
  SceneObjectGraphSerializer,
  type ProjectStorageAdapter,
} from './app/scenePersistenceSerializer';
import { CommandDispatcher, SceneObjectModel } from './app/sceneTransactionSystem';
import { UnifiedDependencyGraph } from './app/state/dependencyGraph';
import {
  executeViewportContextAction,
  resolveViewportContextMenu,
} from './app/viewportContextMenu';

function createMemoryStorage(): ProjectStorageAdapter {
  const store = new Map<string, string>();
  return {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
    keys: () => [...store.keys()],
  };
}

function createSampleSceneModel() {
  const graph = new UnifiedDependencyGraph(
    [
      {
        id: 'params:window',
        kind: 'parameter',
        label: 'Parametry rámu',
        dependsOn: [],
        payload: { widthMm: 1200, heightMm: 1500, systemCode: 'COR 60' },
        approximate: false,
        provenance: {},
      },
      {
        id: 'geometry:frame',
        kind: 'feature',
        label: 'B-Rep rám Cortizo',
        dependsOn: ['params:window'],
        payload: {},
        approximate: false,
        provenance: { engineVersion: 'occt-1.0' },
      },
      {
        id: 'cam:ops',
        kind: 'result',
        label: '5-osé CAM dráhy',
        dependsOn: ['geometry:frame', 'params:window'],
        payload: {},
        approximate: false,
        provenance: {},
      },
    ],
    'Inicializace',
  );

  const model = new SceneObjectModel(graph, {
    brepBodies: [
      {
        bodyId: 'body-frame-left',
        profileCode: 'COR60-4400',
        label: 'Levý stoják COR 60',
        dimensionsMm: [60, 45, 1500],
        volumeMm3: 1850000,
        aabb: { min: [0, 0, 0], max: [60, 45, 1500] },
        approximate: false,
      },
    ],
    userParameters: { widthMm: 1200, heightMm: 1500, systemCode: 'COR 60' },
  });

  return { graph, model };
}

describe('scene/memento-dispatcher-context-and-persistence', () => {
  it('supports Memento createCheckpoint / restoreState and atomic Undo/Redo via CommandDispatcher', () => {
    const { graph, model } = createSampleSceneModel();
    const dispatcher = new CommandDispatcher(model);

    const initialCheckpoint = dispatcher.transactions.createCheckpoint('Výchozí stav');
    const initialRev = graph.getActiveRevision().revisionHash;

    const r1 = dispatcher.updateSceneParameter('params:window', 'widthMm', 1450, 'Šířka 1450 mm');
    expect(r1.ok).toBe(true);
    expect(model.getState().userParameters['widthMm']).toBe(1450);
    expect(graph.getActiveRevision().nodes['params:window']?.payload['widthMm']).toBe(1450);

    // Atomický rollback při chybě (neexistující uzel) ponechá stav beze změny
    const rFail = dispatcher.updateSceneParameter('nonexistent:node', 'widthMm', 9999);
    expect(rFail.ok).toBe(false);
    expect(model.getState().userParameters['widthMm']).toBe(1450);

    // Undo a Redo přes Memento TransactionManager
    const undoRes = dispatcher.undo();
    expect(undoRes?.ok).toBe(true);
    expect(model.getState().userParameters['widthMm']).toBe(1200);
    expect(graph.getActiveRevision().revisionHash).toBe(initialRev);

    const redoRes = dispatcher.redo();
    expect(redoRes?.ok).toBe(true);
    expect(model.getState().userParameters['widthMm']).toBe(1450);

    // Přímé obnovení konkrétního Mementa
    dispatcher.transactions.restoreState(initialCheckpoint);
    expect(model.getState().userParameters['widthMm']).toBe(1200);
    expect(graph.getActiveRevision().revisionHash).toBe(initialRev);
  });

  it('serializes and restores complete project with colors, B-rep topology, history, and shared export', () => {
    const { model } = createSampleSceneModel();
    const op = buildFiveAxisMiterOperationFromBoundary({
      operationId: 'OP-SHARE-1',
      jointId: 'J1',
      kind: 'miter_45',
      boundary: {
        profileCode: 'COR60-4400',
        system: 'COR 60',
        widthMm: 60,
        heightMm: 45,
        depthMm: 60,
        ptmMm: 24,
        hasThermalBreak: true,
        thermalBreakStartMm: 21,
        thermalBreakEndMm: 39,
        thermalBreakMaterial: 'PA66 GF25',
        conductivityWPerMK: 0.3,
        outerVertices: [[0, 0], [60, 0], [60, 45], [0, 45]],
        sourceKind: 'contour',
        verifiedFromCatalog: true,
        approximate: false,
      },
      isotherms: [],
      miterAngleDeg: 45,
      originMm: [250, 0, 0],
    });
    model.upsertCamOperation(op);

    const serializer = new SceneObjectGraphSerializer();
    const archive = serializer.serialize({
      projectId: 'proj-cor60',
      projectName: 'Okno COR 60 Miter',
      model,
      configuration: {
        theme: 'dark',
        units: 'mm',
        activeWorkspace: 'manufacture',
        showGrid: true,
        showEdges: true,
        machineName: model.getState().digitalTwin.machine.machineName,
        safeRapidZMm: 40,
        activeProfileSystem: 'COR 60',
      },
      operationHistory: [
        { label: 'Vytvoření rámu 1200×1500', timestampIso: '2026-12-19T18:00:00Z' },
      ],
      bodyAppearanceOverrides: {
        'body-frame-left': { colorHex: '#2f3a48', finish: 'ral_7016' },
      },
    });

    const decoded = serializer.deserialize(archive.envelopeJson);
    expect(decoded.ok).toBe(true);
    expect(decoded.checksumVerified).toBe(true);
    expect(decoded.bundle?.bodiesWithAppearance[0]?.colorHex).toBe('#2f3a48');
    expect(decoded.bundle?.bodiesWithAppearance[0]?.topology.eulerCharacteristic).toBe(2);
    expect(decoded.bundle?.operationHistory.length).toBe(1);
    expect(decoded.restoredGraph?.getRevision(model.graph.getActiveRevision().revisionHash)).toBeDefined();

    // Lokální perzistence + obnova po restartu + sdílení projektu
    const storage = createMemoryStorage();
    const persistence = new LocalProjectPersistenceManager(storage);
    persistence.saveProject({
      projectId: 'proj-cor60',
      projectName: 'Okno COR 60 Miter',
      model,
      configuration: decoded.bundle!.configuration,
      operationHistory: decoded.bundle!.operationHistory,
    });

    const restarted = persistence.restoreLastActiveProject();
    expect(restarted?.ok).toBe(true);
    expect(restarted?.bundle?.sceneState.camOperations[0]?.operationId).toBe('OP-SHARE-1');

    const sharedJson = persistence.exportShareableJson('proj-cor60');
    const importedClone = persistence.importSharedProject(sharedJson, 'proj-cor60-shared');
    expect(importedClone.ok).toBe(true);
    expect(persistence.listStoredProjects().length).toBe(2);
  });

  it('resolves state-dependent right-click menus and executes parametric, CAM, and digital-twin checks', () => {
    const { model } = createSampleSceneModel();
    const dispatcher = new CommandDispatcher(model);

    const designMenu = resolveViewportContextMenu({
      workspaceMode: 'design',
      selectedIds: ['body-frame-left'],
      windowDims: { widthMm: 1200, heightMm: 1500, systemCode: 'COR 60', transomCount: 1 },
      canUndo: false,
      canRedo: false,
      hasToolpath: false,
      hasSimulationResult: false,
    });
    expect(designMenu.headerTitle).toContain('body-frame-left');
    expect(designMenu.groups[0]?.id).toBe('grp-param');

    const camMenu = resolveViewportContextMenu({
      workspaceMode: 'manufacture',
      selectedIds: [],
      windowDims: { widthMm: 1200, heightMm: 1500, systemCode: 'COR 60', transomCount: 1 },
      canUndo: true,
      canRedo: false,
      hasToolpath: true,
      hasSimulationResult: false,
    });
    expect(camMenu.groups[0]?.id).toBe('grp-collision');

    let latestDims = { widthMm: 1200, heightMm: 1500, systemCode: 'COR 60' as const, transomCount: 1 };
    let workspace = 'design';
    let lastStatus = '';
    let lastCollisionSafe: boolean | undefined;

    const paramOutcome = executeViewportContextAction('param-widen-100', {
      dispatcher,
      targetParamNodeId: 'params:window',
      windowDims: latestDims,
      onUpdateWindowDims: (patch) => {
        latestDims = { ...latestDims, ...patch } as typeof latestDims;
      },
      onSwitchWorkspace: (m) => {
        workspace = m;
      },
      onGenerateCam: () => true,
      onRunSimulation: () => {},
      onUndo: () => {},
      onRedo: () => {},
      onClearSelection: () => {},
      currentVerificationSteps: [],
      onNotifyStatus: (m) => {
        lastStatus = m;
      },
    });
    expect(paramOutcome.ok).toBe(true);
    expect(latestDims.widthMm).toBe(1300);
    expect(model.getState().userParameters['widthMm']).toBe(1300);

    const collisionOutcome = executeViewportContextAction('collision-run-twin', {
      dispatcher,
      windowDims: latestDims,
      onUpdateWindowDims: () => {},
      onSwitchWorkspace: (m) => {
        workspace = m;
      },
      onGenerateCam: () => true,
      onRunSimulation: () => {},
      onUndo: () => {},
      onRedo: () => {},
      onClearSelection: () => {},
      currentVerificationSteps: [],
      onReportCollision: (rep) => {
        lastCollisionSafe = rep.safeToRun;
      },
      onNotifyStatus: (m) => {
        lastStatus = m;
      },
    });
    expect(collisionOutcome.ok).toBe(true);
    expect(lastCollisionSafe).toBe(true);
    expect(lastStatus.length).toBeGreaterThan(5);
    expect(workspace).toBe('design');
  });
});
