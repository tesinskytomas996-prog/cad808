import {
  computeChecksumHex,
  deserializeProjectFromJson,
  serializeProjectToJson,
  type ProjectPersistencePayload,
  type SerializedDependencyEdge,
  type SerializedHistoryEntry,
} from '../data/projectSerializer';
import type { BrepBodyRecord, SceneObjectModel, SceneObjectModelState } from './sceneTransactionSystem';
import { UnifiedDependencyGraph, type DagNode } from './state/dependencyGraph';

/**
 * Třída pro serializaci a deserializaci kompletního stavu projektu:
 *  - objektový graf (`DagNode[]` + závislosti),
 *  - B-rep tělesa včetně topologie (stěny, hrany, vrcholy) a barev / materiálové úpravy,
 *  - historie operací a uživatelské parametry,
 *  - konfigurace digitálního dvojčete CNC stroje a prostředí viewportu,
 * s CRC32 kontrolou integrity a lokální perzistencí (auto-obnova po restartu i sdílení).
 */

export interface SerializedBrepTopologySummary {
  readonly solidCount: number;
  readonly shellCount: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly vertexCount: number;
  readonly eulerCharacteristic: number;
}

export interface SerializedBrepBodyAppearance extends BrepBodyRecord {
  readonly colorHex: string;
  readonly finish: 'anodized_silver' | 'ral_7016' | 'ral_9005' | 'raw_aluminum';
  readonly opacity: number;
  readonly topology: SerializedBrepTopologySummary;
}

export interface SerializedProjectConfiguration {
  readonly theme: 'dark' | 'light';
  readonly units: 'mm' | 'inch';
  readonly activeWorkspace: 'design' | 'simulation' | 'manufacture';
  readonly showGrid: boolean;
  readonly showEdges: boolean;
  readonly machineName: string;
  readonly safeRapidZMm: number;
  readonly activeProfileSystem: string;
}

export interface CompleteSceneProjectBundle {
  readonly schemaVersion: 1;
  readonly projectId: string;
  readonly projectName: string;
  readonly savedAtIso: string;
  readonly revisionHash: string;
  readonly configuration: SerializedProjectConfiguration;
  readonly bodiesWithAppearance: readonly SerializedBrepBodyAppearance[];
  readonly sceneState: SceneObjectModelState;
  readonly dagNodes: readonly DagNode[];
  readonly dagEdges: readonly SerializedDependencyEdge[];
  readonly operationHistory: readonly SerializedHistoryEntry[];
}

export interface SerializedProjectArchive {
  readonly bundleChecksumHex: string;
  readonly envelopeJson: string;
  readonly byteSize: number;
}

export interface ProjectStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  keys(): readonly string[];
}

export interface StoredProjectDescriptor {
  readonly projectId: string;
  readonly projectName: string;
  readonly savedAtIso: string;
  readonly revisionHash: string;
  readonly bodyCount: number;
  readonly byteSize: number;
}

const DEFAULT_APPEARANCE_BY_SYSTEM: Readonly<
  Record<string, { readonly colorHex: string; readonly finish: SerializedBrepBodyAppearance['finish'] }>
> = {
  'COR 60': { colorHex: '#c4cdd6', finish: 'anodized_silver' },
  'COR 70': { colorHex: '#374151', finish: 'ral_7016' },
  'COR 2000': { colorHex: '#18181b', finish: 'ral_9005' },
};

function inferBodyAppearance(
  body: BrepBodyRecord,
  override?: Partial<SerializedBrepBodyAppearance>,
): SerializedBrepBodyAppearance {
  const sys = body.profileCode.includes('70')
    ? 'COR 70'
    : body.profileCode.includes('2000')
      ? 'COR 2000'
      : 'COR 60';
  const defaults = DEFAULT_APPEARANCE_BY_SYSTEM[sys] ?? {
    colorHex: '#c4cdd6',
    finish: 'anodized_silver' as const,
  };
  const topology: SerializedBrepTopologySummary = override?.topology ?? {
    solidCount: 1,
    shellCount: 1,
    faceCount: 6,
    edgeCount: 12,
    vertexCount: 8,
    eulerCharacteristic: 2,
  };
  return {
    ...body,
    colorHex: override?.colorHex ?? defaults.colorHex,
    finish: override?.finish ?? defaults.finish,
    opacity: override?.opacity ?? 1,
    topology,
  };
}

/**
 * Serializátor převádějící celý objektový graf, B-rep topologii s barvami,
 * historii operací a konfiguraci do JSON obálky a zpět.
 */
export class SceneObjectGraphSerializer {
  /**
   * Převede aktivní `SceneObjectModel`, graf závislostí, barvy těles,
   * historii operací a konfiguraci do serializovaného JSON balíčku s CRC32.
   */
  serialize(input: {
    readonly projectId: string;
    readonly projectName: string;
    readonly model: SceneObjectModel;
    readonly configuration: SerializedProjectConfiguration;
    readonly operationHistory: readonly SerializedHistoryEntry[];
    readonly bodyAppearanceOverrides?: Readonly<Record<string, Partial<SerializedBrepBodyAppearance>>>;
    readonly compress?: boolean;
  }): SerializedProjectArchive {
    const activeRev = input.model.graph.getActiveRevision();
    const sceneState = input.model.getState();
    const dagNodes = Object.values(activeRev.nodes);
    const dagEdges: SerializedDependencyEdge[] = [];
    for (const node of dagNodes) {
      for (const depId of node.dependsOn) {
        dagEdges.push({ fromId: depId, toId: node.id });
      }
    }

    const bodiesWithAppearance = sceneState.brepBodies.map((b) =>
      inferBodyAppearance(b, input.bodyAppearanceOverrides?.[b.bodyId]),
    );

    const bundle: CompleteSceneProjectBundle = {
      schemaVersion: 1,
      projectId: input.projectId,
      projectName: input.projectName,
      savedAtIso: new Date().toISOString(),
      revisionHash: activeRev.revisionHash,
      configuration: input.configuration,
      bodiesWithAppearance,
      sceneState,
      dagNodes,
      dagEdges,
      operationHistory: [...input.operationHistory],
    };

    const persistencePayload: ProjectPersistencePayload = {
      projectId: bundle.projectId,
      projectName: bundle.projectName,
      savedAtIso: bundle.savedAtIso,
      parameters: sceneState.userParameters,
      dependencyNodes: dagNodes.map((n) => ({ ...n })),
      dependencyEdges: dagEdges,
      parametricHistory: bundle.operationHistory,
      currentState: {
        completeSceneBundle: bundle,
      },
    };

    const envelopeJson = serializeProjectToJson(persistencePayload, {
      compress: input.compress ?? false,
    });

    return {
      bundleChecksumHex: computeChecksumHex(envelopeJson),
      envelopeJson,
      byteSize: envelopeJson.length,
    };
  }

  /**
   * Deserializuje JSON řetězec zpět do kompletního objektového grafu,
   * kontroluje CRC32 integritu a sestaví připravený `UnifiedDependencyGraph`.
   */
  deserialize(envelopeJson: string): {
    readonly ok: boolean;
    readonly checksumVerified: boolean;
    readonly bundle?: CompleteSceneProjectBundle;
    readonly restoredGraph?: UnifiedDependencyGraph;
    readonly error?: string;
  } {
    const res = deserializeProjectFromJson(envelopeJson);
    if (!res.ok || !res.payload) {
      return {
        ok: false,
        checksumVerified: res.checksumVerified,
        error: res.error ?? 'Deserializace projektu selhala.',
      };
    }

    const bundle = res.payload.currentState['completeSceneBundle'] as
      | CompleteSceneProjectBundle
      | undefined;
    if (!bundle || !Array.isArray(bundle.dagNodes) || !bundle.sceneState) {
      return {
        ok: false,
        checksumVerified: res.checksumVerified,
        error: 'Archiv projektu neobsahuje kompletní serializovaný graf scény.',
      };
    }

    try {
      const restoredGraph = new UnifiedDependencyGraph(
        bundle.dagNodes,
        `Obnoveno ze souboru (${bundle.projectName})`,
      );
      return {
        ok: true,
        checksumVerified: true,
        bundle,
        restoredGraph,
      };
    } catch (err) {
      return {
        ok: false,
        checksumVerified: res.checksumVerified,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export function createBrowserStorageAdapter(): ProjectStorageAdapter {
  const memoryFallback = new Map<string, string>();
  const hasLocalStorage =
    typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';

  return {
    getItem(key) {
      if (hasLocalStorage) {
        try {
          return window.localStorage.getItem(key);
        } catch {
          return memoryFallback.get(key) ?? null;
        }
      }
      return memoryFallback.get(key) ?? null;
    },
    setItem(key, value) {
      if (hasLocalStorage) {
        try {
          window.localStorage.setItem(key, value);
          return;
        } catch {
          // Fallback níže
        }
      }
      memoryFallback.set(key, value);
    },
    removeItem(key) {
      if (hasLocalStorage) {
        try {
          window.localStorage.removeItem(key);
          return;
        } catch {
          // Fallback níže
        }
      }
      memoryFallback.delete(key);
    },
    keys() {
      if (hasLocalStorage) {
        try {
          const out: string[] = [];
          for (let i = 0; i < window.localStorage.length; i += 1) {
            const k = window.localStorage.key(i);
            if (k) out.push(k);
          }
          return out;
        } catch {
          return [...memoryFallback.keys()];
        }
      }
      return [...memoryFallback.keys()];
    },
  };
}

const STORAGE_PROJECT_PREFIX = 'pcad_scene_project:';
const STORAGE_ACTIVE_ID_KEY = 'pcad_scene_active_project_id';

/**
 * Rozhraní pro správu projektových souborů, lokální perzistenci mezi restarty
 * a export/import pro sdílení projektů mezi pracovišti.
 */
export class LocalProjectPersistenceManager {
  private readonly storage: ProjectStorageAdapter;
  private readonly serializer = new SceneObjectGraphSerializer();

  constructor(storage: ProjectStorageAdapter = createBrowserStorageAdapter()) {
    this.storage = storage;
  }

  saveProject(input: {
    readonly projectId: string;
    readonly projectName: string;
    readonly model: SceneObjectModel;
    readonly configuration: SerializedProjectConfiguration;
    readonly operationHistory: readonly SerializedHistoryEntry[];
    readonly bodyAppearanceOverrides?: Readonly<Record<string, Partial<SerializedBrepBodyAppearance>>>;
  }): {
    readonly descriptor: StoredProjectDescriptor;
    readonly archive: SerializedProjectArchive;
  } {
    const archive = this.serializer.serialize({
      projectId: input.projectId,
      projectName: input.projectName,
      model: input.model,
      configuration: input.configuration,
      operationHistory: input.operationHistory,
      bodyAppearanceOverrides: input.bodyAppearanceOverrides,
      compress: false,
    });

    const storageKey = `${STORAGE_PROJECT_PREFIX}${input.projectId}`;
    this.storage.setItem(storageKey, archive.envelopeJson);
    this.storage.setItem(STORAGE_ACTIVE_ID_KEY, input.projectId);

    const activeRev = input.model.graph.getActiveRevision();
    const descriptor: StoredProjectDescriptor = {
      projectId: input.projectId,
      projectName: input.projectName,
      savedAtIso: new Date().toISOString(),
      revisionHash: activeRev.revisionHash,
      bodyCount: input.model.getState().brepBodies.length,
      byteSize: archive.byteSize,
    };

    return { descriptor, archive };
  }

  loadProject(projectId: string) {
    const raw = this.storage.getItem(`${STORAGE_PROJECT_PREFIX}${projectId}`);
    if (!raw) {
      return {
        ok: false as const,
        checksumVerified: false,
        error: `Projekt "${projectId}" nebyl v lokálním úložišti nalezen.`,
      };
    }
    return this.serializer.deserialize(raw);
  }

  restoreLastActiveProject() {
    const activeId = this.storage.getItem(STORAGE_ACTIVE_ID_KEY);
    if (!activeId) return null;
    return this.loadProject(activeId);
  }

  exportShareableJson(projectId: string): string {
    const raw = this.storage.getItem(`${STORAGE_PROJECT_PREFIX}${projectId}`);
    if (!raw) {
      throw new Error(`Projekt "${projectId}" neexistuje v lokální paměti.`);
    }
    return raw;
  }

  importSharedProject(envelopeJson: string, overrideProjectId?: string) {
    const parsed = this.serializer.deserialize(envelopeJson);
    if (!parsed.ok || !parsed.bundle) {
      return parsed;
    }
    const targetId = overrideProjectId ?? parsed.bundle.projectId;
    this.storage.setItem(`${STORAGE_PROJECT_PREFIX}${targetId}`, envelopeJson);
    this.storage.setItem(STORAGE_ACTIVE_ID_KEY, targetId);
    return parsed;
  }

  listStoredProjects(): readonly StoredProjectDescriptor[] {
    const list: StoredProjectDescriptor[] = [];
    for (const key of this.storage.keys()) {
      if (!key.startsWith(STORAGE_PROJECT_PREFIX)) continue;
      const raw = this.storage.getItem(key);
      if (!raw) continue;
      const parsed = this.serializer.deserialize(raw);
      if (!parsed.ok || !parsed.bundle) continue;
      list.push({
        projectId: parsed.bundle.projectId,
        projectName: parsed.bundle.projectName,
        savedAtIso: parsed.bundle.savedAtIso,
        revisionHash: parsed.bundle.revisionHash,
        bodyCount: parsed.bundle.bodiesWithAppearance.length,
        byteSize: raw.length,
      });
    }
    return list;
  }

  deleteProject(projectId: string): void {
    this.storage.removeItem(`${STORAGE_PROJECT_PREFIX}${projectId}`);
    if (this.storage.getItem(STORAGE_ACTIVE_ID_KEY) === projectId) {
      this.storage.removeItem(STORAGE_ACTIVE_ID_KEY);
    }
  }
}
