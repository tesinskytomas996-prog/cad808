import {
  exportMeshToObj,
  exportMeshToStlAscii,
  exportProjectionToDxf,
  exportProjectionToSvg,
  importMeshFromObj,
  importMeshFromStl,
  jsonV1Adapter,
  validateStepHeader,
  type MeshExportScene,
} from '../data/adapters';
import {
  loadCortizoProfilesFromCsv,
  toProfileGeometryInput,
  type ProfileGeometryInput,
} from '../data/cortizo';
import { buildDependencyGraph, resolveParameters } from '../data/dependencyGraph';
import { createBlockWithHoleDocument } from '../data/examples/blockWithHole';
import { createBlockWithHoleFilletedDocument } from '../data/examples/blockWithHoleFilleted';
import { canMoveFeature, isFeatureEnabled } from '../data/featureHistory';
import { serializeModelToJson, updateParameterValue, type ValidationIssue } from '../data/loader';
import { createDefaultBearingBracketDocument } from '../data/sampleModel';
import { resolveCadDocument, type CadDocument } from '../data/schema';
import {
  createDefaultPluginManager,
  createEmptyExtensionRegistry,
  solveSketch2D,
  type ConstraintSolveResult,
  type ExtensionRegistry,
  type PluginRunResult,
} from '../extensions';
import { CadKernelClient } from '../kernel/kernelClient';
import type { KernelCapabilities, ProfileMetadata } from '../kernel/kernelInterface';
import type { CacheStats, SceneMeshPacket } from '../kernel/meshTypes';
import type { PickResult, SelectionMode } from '../render/types';
import {
  ReorderFeatureCommand,
  ReplaceDocumentCommand,
  ToggleFeatureCommand,
} from './cadCommands';
import { CommandHistory, type HistoryMeta } from './commands';

export type SamplePresetId =
  | 'block-with-hole-filleted'
  | 'block-with-hole'
  | 'bearing-bracket';

export type ExportFormatId = 'stl' | 'obj' | 'step' | 'iges' | 'dxf' | 'svg';

export interface ProfileCatalogItem {
  readonly code: string;
  readonly label: string;
  readonly input: ProfileGeometryInput;
  readonly isSyntheticDemo: boolean;
}

/**
 * Výchozí syntetické ukázky profilů (pro vyzkoušení enginu bez přiloženého souboru CSV).
 * Skutečné profily z Cortizo_profily_COR2000_COR60_COR70.xlsx.csv lze načíst tlačítkem „Načíst CSV“.
 */
const DEFAULT_PROFILE_DEMO_ITEMS: readonly ProfileCatalogItem[] = [
  {
    code: 'DEMO-EQUIV-60',
    label: 'Ukázkový náhradní profil (60×40 mm, equivalent)',
    isSyntheticDemo: true,
    input: {
      code: 'DEMO-EQUIV-60',
      system: 'DEMO',
      type: 'Ukázkový dutý rám',
      weightGPerM: 1036.8,
      surfaceDm2PerM: 38.4,
      depthMm: 60,
      note: 'Syntetická ukázka — nejedná se o záznam z Cortizo CSV.',
    },
  },
  {
    code: 'DEMO-CONTOUR-L',
    label: 'Ukázkový L-profil (přesná kontura, contour)',
    isSyntheticDemo: true,
    input: {
      code: 'DEMO-CONTOUR-L',
      system: 'DEMO',
      type: 'L-profil s konturou',
      weightGPerM: 1890,
      surfaceDm2PerM: 16,
      note: 'Ručně zadaná uzavřená kontura v mm.',
      crossSection: {
        source: 'contour',
        outerLoop: [
          { kind: 'line', start: [-20, -20], end: [20, -20] },
          { kind: 'line', start: [20, -20], end: [20, -10] },
          { kind: 'line', start: [20, -10], end: [-10, -10] },
          { kind: 'line', start: [-10, -10], end: [-10, 20] },
          { kind: 'line', start: [-10, 20], end: [-20, 20] },
          { kind: 'line', start: [-20, 20], end: [-20, -20] },
        ],
        holes: [],
      },
    },
  },
];

export interface CadAppState {
  readonly document: CadDocument;
  readonly activePreset: SamplePresetId;
  readonly viewMode: 'model' | 'profile';
  readonly resolvedParameters: Readonly<Record<string, number>>;
  readonly dependencyNodeCount: number;
  readonly jsonDraft: string;
  readonly validationErrors: readonly ValidationIssue[];
  readonly migrationNotice: string | null;
  readonly exchangeNotice: string | null;
  readonly kernelCapabilities: KernelCapabilities | null;
  readonly buildError: string | null;
  readonly isBuilding: boolean;
  readonly selection: PickResult | null;
  readonly selectionMode: SelectionMode;
  readonly meshStats: {
    readonly revision: number;
    readonly partCount: number;
    readonly vertexCount: number;
    readonly triangleCount: number;
    readonly totalVolumeMm3: number;
    readonly buildTimeMs: number;
    readonly sizeMm: readonly [number, number, number];
    readonly cacheStats?: CacheStats;
  } | null;
  readonly history: HistoryMeta;
  readonly extensions: ExtensionRegistry;
  readonly pluginNames: readonly string[];
  readonly pluginResult: PluginRunResult | null;
  readonly solverResult: ConstraintSolveResult | null;
  readonly profileCatalog: readonly ProfileCatalogItem[];
  readonly selectedProfileCode: string;
  readonly profileLengthMm: number;
  readonly profileDepthOverrideMm: string;
  readonly activeProfileMeta: ProfileMetadata | null;
}

type StateListener = (state: CadAppState) => void;
type MeshListener = (scene: SceneMeshPacket) => void;
type SelectionListener = (selection: PickResult | null) => void;

function scenePacketToExportScene(name: string, scene: SceneMeshPacket): MeshExportScene {
  const edgeSegments: Array<{
    readonly edgeId: string;
    readonly points: readonly (readonly [number, number, number])[];
  }> = [];

  for (const part of scene.parts) {
    for (const edge of part.edges) {
      const pts: Array<readonly [number, number, number]> = [];
      for (let i = 0; i + 2 < edge.points.length; i += 3) {
        pts.push([edge.points[i] ?? 0, edge.points[i + 1] ?? 0, edge.points[i + 2] ?? 0]);
      }
      edgeSegments.push({ edgeId: edge.edgeId, points: pts });
    }
  }

  return {
    name,
    parts: scene.parts.map((part) => ({
      partId: part.partId,
      name: part.name,
      positions: part.positions,
      normals: part.normals,
      indices: part.indices,
    })),
    edgeSegments,
  };
}

function triggerBrowserDownload(filename: string, content: string | ArrayBuffer, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildSceneFromImportedMesh(
  name: string,
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  triangleCount: number,
  revision: number,
): SceneMeshPacket {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i] ?? 0;
    const y = positions[i + 1] ?? 0;
    const z = positions[i + 2] ?? 0;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  if (!Number.isFinite(minX)) {
    minX = minY = minZ = maxX = maxY = maxZ = 0;
  }

  return {
    documentId: `imported-${name}-${revision}`,
    revision,
    backend: 'opencascade-wasm',
    parts: [
      {
        partId: 'imported-mesh',
        name,
        materialKey: 'steel-machined',
        positions,
        normals,
        indices,
        vertexCount: Math.floor(positions.length / 3),
        triangleCount,
        faceRanges: [
          {
            faceId: 'imported-mesh:face:0',
            indexOffset: 0,
            indexCount: indices.length,
          },
        ],
        edges: [],
        volumeMm3: 0,
        surfaceAreaMm2: 0,
      },
    ],
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    totalVertices: Math.floor(positions.length / 3),
    totalTriangles: triangleCount,
    totalVolumeMm3: 0,
    buildTimeMs: 0,
  };
}

/**
 * Řídicí vrstva aplikace (bez Reactu).
 * Koordinuje jednosměrný tok: JSON -> src/data -> src/kernel (OpenCascade.js Worker) -> SceneMeshPacket -> src/render.
 */
export class CadController {
  private readonly kernelClient = new CadKernelClient();
  private readonly history = new CommandHistory<CadDocument>();
  private readonly extensions = createEmptyExtensionRegistry();
  private readonly pluginManager = createDefaultPluginManager();
  private readonly stateListeners = new Set<StateListener>();
  private readonly meshListeners = new Set<MeshListener>();
  private readonly selectionListeners = new Set<SelectionListener>();

  private revision = 0;
  private activeBuildToken = 0;
  private lastScene: SceneMeshPacket | null = null;
  private state: CadAppState;

  constructor() {
    const initialDoc = createBlockWithHoleFilletedDocument();
    const resolved = resolveParameters(initialDoc.parameters);
    const graph = buildDependencyGraph(initialDoc);
    this.state = {
      document: initialDoc,
      activePreset: 'block-with-hole-filleted',
      viewMode: 'model',
      resolvedParameters: resolved.ok ? resolved.values : {},
      dependencyNodeCount: Object.keys(graph.nodes).length,
      jsonDraft: serializeModelToJson(initialDoc),
      validationErrors: [],
      migrationNotice: null,
      exchangeNotice: null,
      kernelCapabilities: null,
      buildError: null,
      isBuilding: false,
      selection: null,
      selectionMode: 'auto',
      meshStats: null,
      history: this.history.getMeta(),
      extensions: this.extensions,
      pluginNames: this.pluginManager.list().map((p) => p.name),
      pluginResult: null,
      solverResult: null,
      profileCatalog: DEFAULT_PROFILE_DEMO_ITEMS,
      selectedProfileCode: DEFAULT_PROFILE_DEMO_ITEMS[0]!.code,
      profileLengthMm: 450,
      profileDepthOverrideMm: '',
      activeProfileMeta: null,
    };
  }

  getState(): CadAppState {
    return this.state;
  }

  subscribeState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribeMesh(listener: MeshListener): () => void {
    this.meshListeners.add(listener);
    return () => {
      this.meshListeners.delete(listener);
    };
  }

  subscribeSelection(listener: SelectionListener): () => void {
    this.selectionListeners.add(listener);
    listener(this.state.selection);
    return () => {
      this.selectionListeners.delete(listener);
    };
  }

  setSelection(selection: PickResult | null): void {
    this.patchState({ selection });
    this.selectionListeners.forEach((listener) => listener(selection));
  }

  setSelectionMode(mode: SelectionMode): void {
    this.patchState({ selectionMode: mode });
  }

  async start(): Promise<void> {
    try {
      const capabilities = await this.kernelClient.init();
      this.patchState({ kernelCapabilities: capabilities, buildError: null });
      await this.rebuildCurrentDocument();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Chyba inicializace OpenCascade.js jádra';
      this.patchState({ buildError: message, isBuilding: false });
    }
  }

  setJsonDraft(nextDraft: string): void {
    this.patchState({ jsonDraft: nextDraft, validationErrors: [], migrationNotice: null });
  }

  applyJsonDraft(): boolean {
    const parsed = jsonV1Adapter.parse(this.state.jsonDraft);
    if (!parsed.ok) {
      this.patchState({ validationErrors: parsed.errors, migrationNotice: null });
      return false;
    }

    const migrationNotice = parsed.migrated
      ? `Dokument byl automaticky migrován z v${parsed.originalVersion} na v${parsed.data.schemaVersion}.`
      : null;

    const command = new ReplaceDocumentCommand(
      this.state.document,
      parsed.data,
      `Načíst JSON (${parsed.data.name})`,
    );
    this.commitCommand(command, migrationNotice);
    return true;
  }

  updateParameter(paramName: string, value: number): boolean {
    const result = updateParameterValue(this.state.document, paramName, value);
    if (!result.ok) {
      this.patchState({ validationErrors: result.errors });
      return false;
    }

    const label = this.state.document.parameters[paramName]?.label ?? paramName;
    const command = new ReplaceDocumentCommand(
      this.state.document,
      result.data,
      `Změna: ${label} (${value} mm)`,
    );
    this.commitCommand(command);
    return true;
  }

  toggleFeature(featureId: string): void {
    const target = this.state.document.features.find((f) => f.id === featureId);
    if (!target) return;
    const prev = isFeatureEnabled(target);
    const cmd = new ToggleFeatureCommand(featureId, target.name, prev, !prev);
    const nextDoc = this.history.execute(cmd, this.state.document);
    this.applyDocumentState(nextDoc);
  }

  moveFeature(featureId: string, direction: 'up' | 'down'): boolean {
    const target = this.state.document.features.find((f) => f.id === featureId);
    if (!target || !canMoveFeature(this.state.document, featureId, direction)) {
      return false;
    }
    const cmd = new ReorderFeatureCommand(featureId, target.name, direction);
    const nextDoc = this.history.execute(cmd, this.state.document);
    this.applyDocumentState(nextDoc);
    return true;
  }

  loadPreset(preset: SamplePresetId): void {
    const nextDoc =
      preset === 'block-with-hole-filleted'
        ? createBlockWithHoleFilletedDocument()
        : preset === 'block-with-hole'
          ? createBlockWithHoleDocument()
          : createDefaultBearingBracketDocument();

    this.setSelection(null);
    this.patchState({ viewMode: 'model', activeProfileMeta: null, exchangeNotice: null });
    const command = new ReplaceDocumentCommand(
      this.state.document,
      nextDoc,
      `Načíst ukázku (${nextDoc.name})`,
    );
    this.commitCommand(command, null, preset);
  }

  resetDefaultModel(): void {
    this.loadPreset(this.state.activePreset);
  }

  undo(): void {
    const prev = this.history.undo(this.state.document);
    if (!prev) return;
    this.applyDocumentState(prev);
  }

  redo(): void {
    const next = this.history.redo(this.state.document);
    if (!next) return;
    this.applyDocumentState(next);
  }

  async exportFormat(format: ExportFormatId): Promise<void> {
    if (!this.lastScene) {
      this.patchState({ exchangeNotice: 'Není k dispozici žádná vygenerovaná síť pro export.' });
      return;
    }

    try {
      const safeName = this.state.document.id.replace(/[^\w-]+/g, '_') || 'cad-model';
      if (format === 'stl') {
        const stl = exportMeshToStlAscii(scenePacketToExportScene(this.state.document.name, this.lastScene));
        triggerBrowserDownload(`${safeName}.stl`, stl, 'model/stl');
        this.patchState({
          exchangeNotice: `Exportováno STL (${this.lastScene.totalTriangles} trojúhelníků).`,
        });
        return;
      }
      if (format === 'obj') {
        const obj = exportMeshToObj(scenePacketToExportScene(this.state.document.name, this.lastScene));
        triggerBrowserDownload(`${safeName}.obj`, obj, 'text/plain');
        this.patchState({
          exchangeNotice: `Exportováno OBJ (${this.lastScene.totalTriangles} trojúhelníků).`,
        });
        return;
      }
      if (format === 'dxf') {
        const dxf = exportProjectionToDxf(
          scenePacketToExportScene(this.state.document.name, this.lastScene),
          'top',
        );
        triggerBrowserDownload(`${safeName}_top.dxf`, dxf, 'application/dxf');
        this.patchState({ exchangeNotice: 'Exportován 2D průmět DXF (půdorys).' });
        return;
      }
      if (format === 'svg') {
        const svg = exportProjectionToSvg(
          scenePacketToExportScene(this.state.document.name, this.lastScene),
          'top',
        );
        triggerBrowserDownload(`${safeName}_top.svg`, svg, 'image/svg+xml');
        this.patchState({ exchangeNotice: 'Exportován 2D vektorový průmět SVG (půdorys).' });
        return;
      }
      if (format === 'step') {
        const resolved = resolveCadDocument(this.state.document, this.revision + 1);
        const step = await this.kernelClient.exportStep(resolved);
        triggerBrowserDownload(`${safeName}.step`, step, 'application/step');
        this.patchState({
          exchangeNotice: `Exportováno B-Rep STEP (${(step.length / 1024).toFixed(1)} kB).`,
        });
        return;
      }
      if (format === 'iges') {
        const resolved = resolveCadDocument(this.state.document, this.revision + 1);
        const iges = await this.kernelClient.exportIges(resolved);
        triggerBrowserDownload(`${safeName}.iges`, iges, 'model/iges');
        this.patchState({
          exchangeNotice: `Exportováno B-Rep IGES (${(iges.length / 1024).toFixed(1)} kB).`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chyba exportu';
      this.patchState({ exchangeNotice: `Chyba exportu: ${msg}` });
    }
  }

  async importFile(fileName: string, content: string | ArrayBuffer): Promise<void> {
    const lower = fileName.toLowerCase();
    try {
      if (lower.endsWith('.json')) {
        const text =
          typeof content === 'string' ? content : new TextDecoder('utf-8').decode(content);
        this.setJsonDraft(text);
        const ok = this.applyJsonDraft();
        this.patchState({
          exchangeNotice: ok ? `Načten CAD JSON: ${fileName}` : 'Neplatný CAD JSON soubor.',
        });
        return;
      }

      if (lower.endsWith('.stl')) {
        const mesh = importMeshFromStl(content, fileName);
        const scene = buildSceneFromImportedMesh(
          fileName,
          mesh.positions,
          mesh.normals,
          mesh.indices,
          mesh.triangleCount,
          ++this.revision,
        );
        this.publishScene(scene, `Importováno STL: ${fileName} (${mesh.triangleCount} trojúhelníků).`);
        return;
      }

      if (lower.endsWith('.obj')) {
        const mesh = importMeshFromObj(content, fileName);
        const scene = buildSceneFromImportedMesh(
          fileName,
          mesh.positions,
          mesh.normals,
          mesh.indices,
          mesh.triangleCount,
          ++this.revision,
        );
        this.publishScene(scene, `Importováno OBJ: ${fileName} (${mesh.triangleCount} trojúhelníků).`);
        return;
      }

      if (lower.endsWith('.step') || lower.endsWith('.stp')) {
        const text =
          typeof content === 'string' ? content : new TextDecoder('utf-8').decode(content);
        const check = validateStepHeader(text);
        if (!check.ok) {
          this.patchState({ exchangeNotice: check.message ?? 'Neplatný STEP soubor.' });
          return;
        }
        this.patchState({ isBuilding: true, buildError: null });
        const scene = await this.kernelClient.importStep(text, fileName);
        this.publishScene(
          scene,
          `Importováno STEP: ${fileName} (${scene.totalVolumeMm3.toFixed(1)} mm³).`,
        );
        return;
      }

      this.patchState({
        exchangeNotice: `Formát souboru "${fileName}" není podporován pro import.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chyba importu';
      this.patchState({ isBuilding: false, exchangeNotice: `Chyba importu: ${msg}` });
    }
  }

  importCortizoCsv(csvText: string): void {
    const res = loadCortizoProfilesFromCsv(csvText);
    if (res.records.length === 0) {
      this.patchState({
        exchangeNotice: `Cortizo CSV neobsahuje žádné validní profily (${res.ok ? 0 : res.errors.length} chyb).`,
      });
      return;
    }

    const items: ProfileCatalogItem[] = res.records.map((r) => ({
      code: r.code,
      label: `${r.code} — ${r.system} (${r.type})`,
      input: toProfileGeometryInput(r),
      isSyntheticDemo: false,
    }));

    this.patchState({
      profileCatalog: items,
      selectedProfileCode: items[0]!.code,
      exchangeNotice: `Načteno ${items.length} profilů z CSV (${res.ok ? 0 : res.errors.length} chyb).`,
    });
    void this.buildSelectedProfile();
  }

  setProfileSelection(code: string, lengthMm: number, depthOverrideRaw: string): void {
    this.patchState({
      selectedProfileCode: code,
      profileLengthMm: lengthMm,
      profileDepthOverrideMm: depthOverrideRaw,
    });
  }

  async buildSelectedProfile(): Promise<void> {
    const item = this.state.profileCatalog.find((p) => p.code === this.state.selectedProfileCode);
    if (!item) return;

    const depthVal = Number(this.state.profileDepthOverrideMm);
    const params = {
      lengthMm: this.state.profileLengthMm,
      ...(Number.isFinite(depthVal) && depthVal > 0 ? { depthMm: depthVal } : {}),
    };

    const token = ++this.activeBuildToken;
    this.patchState({ isBuilding: true, buildError: null, viewMode: 'profile' });
    try {
      const { scene, metadata } = await this.kernelClient.buildProfileScene(item.input, params);
      if (token !== this.activeBuildToken) return;
      this.patchState({ activeProfileMeta: metadata });
      this.publishScene(scene);
    } catch (err) {
      if (token !== this.activeBuildToken) return;
      const msg = err instanceof Error ? err.message : 'Chyba sestavení profilu';
      this.patchState({ isBuilding: false, buildError: msg, activeProfileMeta: null });
    }
  }

  returnToModelView(): void {
    this.patchState({ viewMode: 'model', activeProfileMeta: null, buildError: null });
    void this.rebuildCurrentDocument();
  }

  async runSamplePlugin(): Promise<void> {
    const result = await this.pluginManager.invoke('sample-model-diagnostics', {
      getSnapshot: () => ({
        document: this.state.document,
        resolvedParameters: this.state.resolvedParameters,
        partCount: this.state.meshStats?.partCount ?? 0,
        triangleCount: this.state.meshStats?.triangleCount ?? 0,
        totalVolumeMm3: this.state.meshStats?.totalVolumeMm3 ?? 0,
        boundsSizeMm: this.state.meshStats?.sizeMm ?? [0, 0, 0],
      }),
      kernel: {
        getCapabilitiesSummary: () =>
          this.state.kernelCapabilities?.description ?? 'Inicializace',
        getLastBuildTimeMs: () => this.state.meshStats?.buildTimeMs ?? 0,
      },
      requestParameterUpdate: (param, value) => this.updateParameter(param, value),
    });
    this.patchState({ pluginResult: result });
  }

  runDemoConstraintSolver(targetDistance: number): void {
    const result = solveSketch2D({
      points: [
        { id: 'a1', x: 0, y: 0, fixed: true },
        { id: 'a2', x: 40, y: 0, fixed: true },
        { id: 'b1', x: 0, y: 20, fixed: true },
        { id: 'b2', x: 18, y: 36 },
      ],
      lines: [
        { id: 'la', p1: 'a1', p2: 'a2' },
        { id: 'lb', p1: 'b1', p2: 'b2' },
      ],
      constraints: [
        { id: 'par1', kind: 'parallel', lineA: 'la', lineB: 'lb' },
        { id: 'dist1', kind: 'distance', p1: 'b1', p2: 'b2', targetDistance },
      ],
    });
    this.patchState({ solverResult: result });
  }

  dispose(): void {
    this.activeBuildToken += 1;
    this.kernelClient.dispose();
    this.stateListeners.clear();
    this.meshListeners.clear();
    this.selectionListeners.clear();
  }

  private publishScene(scene: SceneMeshPacket, exchangeNotice?: string): void {
    this.lastScene = scene;
    const [minX, minY, minZ] = scene.bounds.min;
    const [maxX, maxY, maxZ] = scene.bounds.max;
    this.patchState({
      isBuilding: false,
      buildError: null,
      ...(exchangeNotice !== undefined ? { exchangeNotice } : {}),
      meshStats: {
        revision: scene.revision,
        partCount: scene.parts.length,
        vertexCount: scene.totalVertices,
        triangleCount: scene.totalTriangles,
        totalVolumeMm3: Math.round(scene.totalVolumeMm3 * 10) / 10,
        buildTimeMs: scene.buildTimeMs,
        sizeMm: [
          Math.round((maxX - minX) * 10) / 10,
          Math.round((maxY - minY) * 10) / 10,
          Math.round((maxZ - minZ) * 10) / 10,
        ],
        cacheStats: scene.cacheStats,
      },
    });
    this.meshListeners.forEach((listener) => listener(scene));
  }

  private commitCommand(
    command: ReplaceDocumentCommand,
    migrationNotice: string | null = null,
    preset?: SamplePresetId,
  ): void {
    const nextDoc = this.history.execute(command, this.state.document);
    this.applyDocumentState(nextDoc, migrationNotice, preset);
  }

  private applyDocumentState(
    nextDoc: CadDocument,
    migrationNotice: string | null = null,
    preset?: SamplePresetId,
  ): void {
    const resolved = resolveParameters(nextDoc.parameters);
    const graph = buildDependencyGraph(nextDoc);

    this.patchState({
      document: nextDoc,
      viewMode: 'model',
      activeProfileMeta: null,
      activePreset: preset ?? this.state.activePreset,
      resolvedParameters: resolved.ok ? resolved.values : {},
      dependencyNodeCount: Object.keys(graph.nodes).length,
      jsonDraft: serializeModelToJson(nextDoc),
      validationErrors: [],
      migrationNotice,
      buildError: null,
      history: this.history.getMeta(),
    });
    void this.rebuildCurrentDocument();
  }

  private async rebuildCurrentDocument(): Promise<void> {
    const token = ++this.activeBuildToken;
    const nextRevision = ++this.revision;
    this.patchState({ isBuilding: true, buildError: null });

    try {
      const resolved = resolveCadDocument(this.state.document, nextRevision);
      const scene = await this.kernelClient.buildScene(resolved);
      if (token !== this.activeBuildToken) return;
      this.publishScene(scene);
    } catch (err) {
      if (token !== this.activeBuildToken) return;
      const message = err instanceof Error ? err.message : 'Chyba sestavení 3D sítě';
      this.patchState({ isBuilding: false, buildError: message });
    }
  }

  private patchState(partial: Partial<CadAppState>): void {
    this.state = { ...this.state, ...partial };
    this.stateListeners.forEach((listener) => listener(this.state));
  }
}
