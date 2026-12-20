import { describe, expect, it } from 'vitest';
import type { ProfileRecord } from './data/cortizo/schema';
import {
  DagGraphBinarySerializer,
  NonLinearRevisionHistoryManager,
} from './app/binaryEngineeringSerializer';
import {
  CortizoMesConnector,
  CortizoRealtimeParametricPropagator,
  MesManufacturingExchangeParser,
  exportAutomatedCortizoBomFrom3dModel,
  generateAutomatedShopDrawings,
  type RealtimePropagationSnapshot,
} from './app/cortizoBomDrawingsAndMes';
import {
  generateCmakeAssociativeBuildScript,
  inspectWasmAndNativeTargetBridge,
  runReactiveGraphToCodeFinalIntegration,
} from './app/finalDeploymentIntegration';
import { ProjectContext } from './app/projectContext';
import { CommandDispatcher, SceneObjectModel } from './app/sceneTransactionSystem';
import { UnifiedDependencyGraph } from './app/state/dependencyGraph';
import {
  AtomicTopologyTransactionQueue,
  buildAssociativePatternCommand,
  type ITopologyCommand,
} from './app/topologyTransactionQueue';
import {
  AsyncCortizoDispatcher,
  CortizoInputMapper,
  registerSceneInputListeners,
} from './app/viewportEventCoordinator';

function makeFusionTestProfile(code: string): ProfileRecord {
  return {
    schemaVersion: 1,
    code,
    category: 'frame',
    system: 'COR 70 Evolution',
    type: 'outer_frame',
    descriptionCs: `Profil ${code}`,
    descriptionEs: '',
    weightGPerM: 1680,
    surfaceDm2PerM: 4.8,
    depthMm: 70,
    ptmMm: 32,
    note: '',
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [70, 0] },
        { kind: 'line', start: [70, 0], end: [70, 48] },
        { kind: 'line', start: [70, 48], end: [0, 48] },
        { kind: 'line', start: [0, 48], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  };
}

describe('cortizo-fusion360/topology-queue-patterns-binary-bom-mes', () => {
  it('validates and commits topology commands atomically via queue with Memento undo/redo and recursive associative patterns', () => {
    const graph = new UnifiedDependencyGraph(
      [
        {
          id: 'root_frame',
          kind: 'setup',
          label: 'Cortizo Rám',
          dependsOn: [],
          payload: { widthMm: 1200 },
          approximate: false,
          provenance: { engineVersion: '1.0' },
        },
      ],
      'Test scéna',
    );
    const model = new SceneObjectModel(graph);
    const queue = new AtomicTopologyTransactionQueue(model);

    // 1. Neplatný povel na neexistující uzel musí být zamítnut bez mutace grafu
    const badCmd: ITopologyCommand = {
      commandId: 'bad-missing-node',
      kind: 'topology_edit',
      label_cs: 'Neplatná editace',
      targetNodeIds: ['nonexistent'],
      validate: () => ({ valid: false, reason_cs: 'Cílový uzel neexistuje.' }),
      execute: () => undefined,
    };
    const rejected = queue.executeAtomic(badCmd);
    expect(rejected.status).toBe('rejected_validation');
    expect(model.getState().brepBodies).toHaveLength(0);

    // 2. Rekurzivní 2D asociativní pole s vnořeným pod-polem zachová lokální offsety a DAG vazby
    const nestedPatternCmd = buildAssociativePatternCommand(
      {
        patternId: 'mullions_2d',
        parentNodeId: 'root_frame',
        baseProfileBody: {
          bodyId: 'base_mullion',
          profileCode: 'CORT-7022',
          label: 'Sloupek COR 70',
          dimensionsMm: [70, 48, 1200],
          volumeMm3: 70 * 48 * 1200,
          aabb: { min: [0, 0, 0], max: [70, 48, 1200] },
          approximate: false,
        },
        mode: 'linear_2d',
        countX: 2,
        countY: 2,
        stepXMm: 600,
        stepYMm: 500,
        localOffsetMm: [15, 10, 0],
        localRotationDeg: [0, 0, 0],
        nestedChildPattern: {
          patternId: 'clip_subarray',
          parentNodeId: 'root_frame',
          baseProfileBody: {
            bodyId: 'clip_body',
            profileCode: 'CORT-CLIP',
            label: 'Kotvicí klip',
            dimensionsMm: [24, 18, 40],
            volumeMm3: 24 * 18 * 40,
            aabb: { min: [0, 0, 0], max: [24, 18, 40] },
            approximate: false,
          },
          mode: 'linear_1d',
          countX: 2,
          stepXMm: 100,
          localOffsetMm: [5, 0, 0],
          localRotationDeg: [0, 0, 0],
        },
      },
      { position: [100, 50, 0], rotationDeg: [0, 0, 0] },
    );

    const committed = queue.executeAtomic(nestedPatternCmd);
    expect(committed.status).toBe('committed');
    // 4 hlavní prvky (2x2) + 8 vnořených klipů (4 * 2) = 12 těles
    expect(model.getState().brepBodies).toHaveLength(12);

    const nodes = model.graph.getActiveRevision().nodes;
    expect(nodes['pattern:mullions_2d[1,1]@d0']?.dependsOn).toContain('root_frame');
    expect(
      nodes['pattern:mullions_2d[0,0]@d0/clip_subarray[1,0]@d1']?.dependsOn[0],
    ).toContain('pattern:mullions_2d');

    // Undo / Redo návrat topologie
    queue.undo();
    expect(model.getState().brepBodies).toHaveLength(0);
    queue.redo();
    expect(model.getState().brepBodies).toHaveLength(12);
  });

  it('archives entire DAG graph + parameters to CRDG binary format and supports non-linear revision tree branching', () => {
    const graph = new UnifiedDependencyGraph(
      [
        {
          id: 'param_width',
          kind: 'parameter',
          label: 'Šířka sestavy',
          dependsOn: [],
          payload: { widthMm: 1200 },
          approximate: false,
          provenance: { engineVersion: '1.0' },
        },
      ],
      'Revizní test',
    );
    const model = new SceneObjectModel(graph);
    const tree = new NonLinearRevisionHistoryManager(
      model.graph,
      { widthMm: 1200, thermalTargetW: 1.1 },
      'Základní návrh',
    );
    const cpMain = tree.createCheckpoint(
      'Zvětšený rám 1450 mm',
      { widthMm: 1450, thermalTargetW: 1.05 },
      {
        id: 'param_width',
        kind: 'parameter',
        label: 'Šířka sestavy',
        dependsOn: [],
        payload: { widthMm: 1450 },
        approximate: false,
        provenance: { engineVersion: '1.0' },
      },
    );

    const branchCp = tree.branchFromCheckpoint(cpMain.checkpointId, 'variant-acoustic');
    expect(branchCp.branchName).toBe('variant-acoustic');
    const variantCp = tree.createCheckpoint(
      'Akustická příčka',
      { widthMm: 1450, acousticDb: 42 },
      {
        id: 'acoustic_infill',
        kind: 'feature',
        label: 'Akustické zasklení 42 dB',
        dependsOn: ['param_width'],
        payload: { db: 42 },
        approximate: false,
        provenance: { engineVersion: '1.0' },
      },
    );
    expect(tree.getBranchTreeEdges().length).toBeGreaterThanOrEqual(4);

    // Checkout zpět na main checkpoint odstraní větvový uzel ze současné aktivní revize
    const checkedOut = tree.checkoutCheckpoint(cpMain.checkpointId);
    expect(checkedOut.revision.nodes['acoustic_infill']).toBeUndefined();

    // Přepnutí zpět na větev + binární archivace CRDG s CRC32 verifikací
    tree.checkoutCheckpoint(variantCp.checkpointId);
    const serializer = new DagGraphBinarySerializer();
    const encoded = serializer.serializeFromGraph({
      projectName: 'Cortizo COR 70 Twin Branch',
      graph: model.graph,
      parameters: { widthMm: 1450, acousticDb: 42, thermalPass: true },
    });
    const decoded = serializer.deserialize(encoded.bytes);
    expect(decoded.verifiedChecksum).toBe(true);
    expect(decoded.magicHex).toBe('0x47445243');
    expect(decoded.payload.parameters['widthMm']).toBe(1450);
    expect(decoded.payload.parameters['thermalPass']).toBe(true);
    expect(decoded.payload.revisions.length).toBeGreaterThanOrEqual(3);
  });

  it('generates 3D BoM, SVG shop drawings, MES CSV/XML/JSON round-trip exchange, and real-time parametric propagation', () => {
    const profiles = [makeFusionTestProfile('CORT-7011'), makeFusionTestProfile('CORT-7022')];
    const ctx = new ProjectContext({
      profiles,
      initialParams: {
        widthMm: 1200,
        heightMm: 1400,
        ambientTempC: 24,
        designWindForceN: 110,
        coatingThicknessUm: 80,
      },
      initialWorkspace: 'manufacture',
    });

    const initialSnap = ctx.getSnapshot();
    const initialBom = exportAutomatedCortizoBomFrom3dModel(initialSnap);
    expect(initialBom.items.length).toBeGreaterThanOrEqual(4);
    expect(initialBom.totalThermalBreakWeightKg).toBeGreaterThan(0);
    expect(initialBom.csvText).toContain('rezna_delka_mm');

    const initialDrawings = generateAutomatedShopDrawings(initialSnap, initialBom);
    expect(initialDrawings[0]?.svgContent).toContain('<svg');
    expect(initialDrawings[0]?.svgContent).toContain('ŘEZNÝ KUSOVNÍK');

    const mes = new CortizoMesConnector({
      mesEndpointId: 'MES-01',
      facilityCode: 'CZ-BRNO-02',
      sawStationId: 'SAW-01',
      fiveAxisCncCenterId: 'CNC-5AX-01',
    });
    const propagator = new CortizoRealtimeParametricPropagator(mes);
    const events: RealtimePropagationSnapshot[] = [];
    propagator.subscribe((snap) => events.push(snap));

    const firstOut = propagator.propagateFromProjectSnapshot(initialSnap);

    // Změna rozměru profilu se v reálném čase promítne do BoM, CNC drah, výkresů i MES zakázky
    const resizedSnap = ctx.updateParameterTransaction(
      'widthMm',
      1650,
      'design',
      'Rozšíření okna na 1650 mm',
    );
    const secondOut = propagator.propagateFromProjectSnapshot(resizedSnap);
    expect(events).toHaveLength(2);
    expect(secondOut.bom.totalGrossCuttingLengthMm).toBeGreaterThan(
      firstOut.bom.totalGrossCuttingLengthMm,
    );
    expect(secondOut.totalGrossCutLengthMm).toBeGreaterThan(firstOut.totalGrossCutLengthMm);

    // Round-trip parserů CSV / XML / JSON
    const parser = new MesManufacturingExchangeParser();
    const fromCsv = parser.parseWorkOrderFromCsv(parser.exportWorkOrderToCsv(secondOut.mesOrder));
    const fromXml = parser.parseWorkOrderFromXml(parser.exportWorkOrderToXml(secondOut.mesOrder));
    const fromJson = parser.parseWorkOrderFromJson(parser.exportWorkOrderToJson(secondOut.mesOrder));

    expect(fromCsv.items).toHaveLength(secondOut.mesOrder.cuttingOperations.length);
    expect(fromXml.items).toHaveLength(secondOut.mesOrder.cuttingOperations.length);
    expect(fromJson.items).toHaveLength(secondOut.mesOrder.cuttingOperations.length);
    expect(fromXml.workOrderId).toBe(secondOut.mesOrder.workOrderId);
  });

  it('executes final reactive-graph-to-generated-code deployment procedure, WASM/native bridge, and signed CI/CD release manifest', async () => {
    const profiles = [makeFusionTestProfile('CORT-7011'), makeFusionTestProfile('CORT-7022')];
    const bridge = inspectWasmAndNativeTargetBridge();
    expect(bridge.productionTargetReady).toBe(true);
    expect(bridge.linkedChunkCount).toBe(3);

    const report = await runReactiveGraphToCodeFinalIntegration(profiles);
    expect(report.deploymentReady).toBe(true);
    expect(report.stages.every((s) => s.passed)).toBe(true);
    expect(report.stabilityMetrics.dagCycleFree).toBe(true);
    expect(report.stabilityMetrics.newtonRaphsonConverged).toBe(true);
    expect(report.stabilityMetrics.criticalYieldViolations).toBe(0);
    expect(report.stabilityMetrics.generatedGcodeLineCount).toBeGreaterThan(5);
    expect(report.stabilityMetrics.patternInstancesCreated).toBe(4);
    expect(report.stabilityMetrics.dagArchiveChecksumHex).toMatch(/^[0-9a-f]{8}$/);
    expect(report.stabilityMetrics.engArchiveChecksumHex).toMatch(/^[0-9a-f]{8}$/);
    expect(report.releaseManifest.deploymentGatePassed).toBe(true);
    expect(report.releaseManifest.releaseTag).toContain('cor-70-evolution-v1');
    expect(report.releaseManifest.artifacts).toHaveLength(4);
    expect(report.releaseManifest.artifacts.every((a) => a.signed)).toBe(true);

    const cmake = generateCmakeAssociativeBuildScript('CortizoFusion360Kernel');
    expect(cmake).toContain('CORTIZO_BUILD_WASM');
    expect(cmake).toContain('cortizo_cad_kernel');
  });

  it('closes full interactive UI -> AsyncCortizoDispatcher -> CortizoInputMapper -> DAG/WebGPU loop', async () => {
    const graph = new UnifiedDependencyGraph(
      [
        {
          id: 'params:window',
          kind: 'parameter',
          label: 'Parametry okna',
          dependsOn: [],
          payload: { widthMm: 1200, systemCode: 'COR 70' },
          approximate: false,
          provenance: { engineVersion: '1.0' },
        },
      ],
      'UI test',
    );
    const model = new SceneObjectModel(graph);
    const dispatcher = new CommandDispatcher(model);
    const asyncDisp = new AsyncCortizoDispatcher(dispatcher);
    const mapper = new CortizoInputMapper(dispatcher);

    const insertReport = await asyncDisp.dispatchAsync({
      type: 'insert_cortizo_profile',
      profileCode: 'COR 80',
      lengthMm: 1550,
      label: 'Cortizo COR 80 Industrial',
    });
    expect(insertReport.statusCode).toBe('SYNCED_SOLVED');
    expect(insertReport.webGpuUniformDirty).toBe(true);
    expect(model.getState().brepBodies).toHaveLength(1);

    const measureReport = await asyncDisp.dispatchAsync({
      type: 'measure_profile',
      partId: 'frame-bottom',
      profileSystemCode: 'COR 80',
      widthMm: 1550,
      ambientTempC: 40,
    });
    expect(measureReport.statusCode).toBe('SYNCED_SOLVED');
    expect(measureReport.solverEvaluated).toBe(true);

    const captured: string[] = [];
    const listeners = new Map<string, (e: Event) => void>();
    const unregister = registerSceneInputListeners(
      mapper,
      {
        onQuickCommand: (cmdId) => captured.push(cmdId),
      },
      {
        addEventListener: (t, fn) => listeners.set(t, fn),
        removeEventListener: (t) => listeners.delete(t),
      },
    );
    listeners.get('keydown')?.({ key: 'm' } as unknown as Event);
    expect(captured).toEqual(['solid-measure']);
    unregister();
    expect(listeners.size).toBe(0);
  });
});
