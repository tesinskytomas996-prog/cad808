import type { OpenCascadeInstance, TopoDS_Shape } from 'opencascade.js';
import type { ProfileGeometryInput } from '../../../data/cortizo';
import {
  computeDirtyStartIndex,
  computeFeatureSignature,
} from '../../../data/featureHistory';
import type { ResolvedCadDocument, ResolvedCadFeature } from '../../../data/schema';
import type {
  ICadKernel,
  KernelBuildOptions,
  KernelCapabilities,
  ProfileBuildParams,
  ProfileSceneResult,
} from '../../kernelInterface';
import type {
  AxisAlignedBounds,
  CacheStats,
  MeshMaterialKey,
  PartMeshPacket,
  SceneMeshPacket,
} from '../../meshTypes';
import { exportShapesToIges, exportShapesToStep, importStepToMesh } from './ioBridge';
import { loadOpenCascade } from './occtLoader';
import { OcctScope } from './occtScope';
import { OcctOperationRegistry } from './operationRegistry';
import { booleanOperation } from './ops/booleanOp';
import { boxOperation } from './ops/boxOp';
import { chamferOperation } from './ops/chamferOp';
import { cylinderOperation } from './ops/cylinderOp';
import { extrudeOperation } from './ops/extrudeOp';
import { filletOperation } from './ops/filletOp';
import { revolveOperation } from './ops/revolveOp';
import { shellOperation } from './ops/shellOp';
import { sphereOperation } from './ops/sphereOp';
import { buildAndTessellateProfile } from './profileBuilder';
import { computeShapeMassProperties, tessellateOcctShape } from './tessellator';

export interface RebuiltBody {
  readonly id: string;
  readonly name: string;
  readonly materialKey: MeshMaterialKey;
  readonly shape: TopoDS_Shape;
  readonly volumeMm3: number;
  readonly surfaceAreaMm2: number;
}

export interface RebuildResult {
  readonly bodies: readonly RebuiltBody[];
  readonly scope: OcctScope;
  readonly cacheStats: CacheStats;
}

interface CachedFeatureEntry {
  readonly featureId: string;
  readonly signature: string;
  readonly enabled: boolean;
  readonly shape: TopoDS_Shape | null;
  readonly materialKey: MeshMaterialKey;
  readonly scope: OcctScope | null;
}

function createDefaultOperationRegistry(): OcctOperationRegistry {
  return new OcctOperationRegistry()
    .register(boxOperation)
    .register(cylinderOperation)
    .register(sphereOperation)
    .register(extrudeOperation)
    .register(revolveOperation)
    .register(booleanOperation)
    .register(filletOperation)
    .register(chamferOperation)
    .register(shellOperation);
}

function computeSceneBounds(parts: readonly PartMeshPacket[]): AxisAlignedBounds {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const part of parts) {
    for (let i = 0; i < part.positions.length; i += 3) {
      const x = part.positions[i] ?? 0;
      const y = part.positions[i + 1] ?? 0;
      const z = part.positions[i + 2] ?? 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }

  if (!Number.isFinite(minX)) {
    return { min: [0, 0, 0], max: [0, 0, 0] };
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  };
}

function resolveFeatureMaterial(
  feature: ResolvedCadFeature,
  materialById: ReadonlyMap<string, MeshMaterialKey>,
): MeshMaterialKey {
  if (feature.material) {
    return feature.material;
  }
  if (
    feature.kind === 'boolean' ||
    feature.kind === 'fillet' ||
    feature.kind === 'chamfer' ||
    feature.kind === 'shell'
  ) {
    return materialById.get(feature.targetId) ?? 'aluminum-brushed';
  }
  return 'aluminum-brushed';
}

/**
 * Skutečné B-Rep geometrické jádro postavené na OpenCascade.js (WASM).
 * Podporuje:
 * - Registr operací (box, cylinder, sphere, extrude, revolve, boolean, fillet, chamfer, shell)
 * - Inkrementální přepočet s cache mezivýsledků (Krok 8)
 * - Persistentní pojmenování ploch a hran (Krok 9)
 * - STEP import/export a IGES export (Krok 10)
 * - Extruzi Cortizo profilů contour/equivalent (Krok 3 Cortizo)
 *
 * Všechny cachované OCCT objekty jsou deterministicky uvolněny při invalidaci i v dispose().
 */
export class OcctKernel implements ICadKernel {
  readonly capabilities: KernelCapabilities = {
    backend: 'opencascade-wasm',
    supportsBooleanOps: true,
    supportsBRepExport: true,
    description:
      'OpenCascade.js (WASM B-Rep) — registr 9 operací, inkrementální cache, persistentní topologie, STEP/IGES.',
  };

  private readonly registry: OcctOperationRegistry;
  private oc: OpenCascadeInstance | null = null;
  private cacheEntries: CachedFeatureEntry[] = [];
  private lastCacheStats: CacheStats = {
    reusedFeatures: 0,
    rebuiltFeatures: 0,
    totalFeatures: 0,
    dirtyFromIndex: 0,
  };

  constructor(registry: OcctOperationRegistry = createDefaultOperationRegistry()) {
    this.registry = registry;
  }

  getLastCacheStats(): CacheStats {
    return this.lastCacheStats;
  }

  async init(): Promise<void> {
    if (!this.oc) {
      this.oc = await loadOpenCascade();
    }
  }

  /**
   * Inkrementálně vyhodnotí strom prvků: znovupoužije nezměněný prefix v cache
   * a přepočítá jen prvky od prvního změněného indexu dál.
   * Pozn.: Cachované tvary vlastní interní cache a uvolní je při další změně nebo v dispose().
   */
  rebuild(model: ResolvedCadDocument): RebuildResult {
    if (!this.oc) {
      throw new Error('OpenCascade.js jádro není inicializováno. Zavolejte nejdříve init().');
    }

    const oc = this.oc;
    const prevSigs = this.cacheEntries.map((entry) => entry.signature);
    const nextSigs = model.features.map(computeFeatureSignature);
    const dirtyFromIndex = computeDirtyStartIndex(prevSigs, nextSigs);

    // Uvolníme jen invalidovaný ocas cache; platný prefix zůstává v paměti
    for (let i = dirtyFromIndex; i < this.cacheEntries.length; i += 1) {
      this.cacheEntries[i]?.scope?.dispose();
    }
    const nextCache: CachedFeatureEntry[] = this.cacheEntries.slice(0, dirtyFromIndex);

    const shapes = new Map<string, TopoDS_Shape>();
    const materialById = new Map<string, MeshMaterialKey>();
    const consumedIds = new Set<string>();
    const activeIds = new Set<string>();

    // Obnova stavu ze znovupoužitého prefixu
    for (let i = 0; i < nextCache.length; i += 1) {
      const cached = nextCache[i];
      const feature = model.features[i];
      if (!cached || !feature || !cached.enabled || !cached.shape) {
        continue;
      }
      shapes.set(feature.id, cached.shape);
      materialById.set(feature.id, cached.materialKey);
      activeIds.add(feature.id);

      if (feature.kind === 'boolean') {
        if (shapes.has(feature.targetId) && shapes.has(feature.toolId)) {
          consumedIds.add(feature.targetId);
          if (!feature.keepTool) {
            consumedIds.add(feature.toolId);
          }
        }
      } else if (
        feature.kind === 'fillet' ||
        feature.kind === 'chamfer' ||
        feature.kind === 'shell'
      ) {
        if (shapes.has(feature.targetId)) {
          consumedIds.add(feature.targetId);
        }
      }
    }

    let rebuiltFeatures = 0;

    // Přepočet jen od dirtyFromIndex dál
    for (let i = dirtyFromIndex; i < model.features.length; i += 1) {
      const feature = model.features[i];
      if (!feature) continue;
      const signature = nextSigs[i] ?? '';

      if (!feature.enabled) {
        nextCache.push({
          featureId: feature.id,
          signature,
          enabled: false,
          shape: null,
          materialKey: resolveFeatureMaterial(feature, materialById),
          scope: null,
        });
        rebuiltFeatures += 1;
        continue;
      }

      // Pokud závislost (targetId / toolId) nebyla aktivní (byla vypnutá), tento odvozený prvek přeskočíme
      if (feature.kind === 'boolean') {
        if (!shapes.has(feature.targetId) || !shapes.has(feature.toolId)) {
          nextCache.push({
            featureId: feature.id,
            signature,
            enabled: false,
            shape: null,
            materialKey: resolveFeatureMaterial(feature, materialById),
            scope: null,
          });
          rebuiltFeatures += 1;
          continue;
        }
      } else if (
        feature.kind === 'fillet' ||
        feature.kind === 'chamfer' ||
        feature.kind === 'shell'
      ) {
        if (!shapes.has(feature.targetId)) {
          nextCache.push({
            featureId: feature.id,
            signature,
            enabled: false,
            shape: null,
            materialKey: resolveFeatureMaterial(feature, materialById),
            scope: null,
          });
          rebuiltFeatures += 1;
          continue;
        }
      }

      const featureScope = new OcctScope();
      try {
        const shape = this.registry.execute(feature, { oc, scope: featureScope, shapes });
        const matKey = resolveFeatureMaterial(feature, materialById);
        shapes.set(feature.id, shape);
        materialById.set(feature.id, matKey);
        activeIds.add(feature.id);

        if (feature.kind === 'boolean') {
          consumedIds.add(feature.targetId);
          if (!feature.keepTool) {
            consumedIds.add(feature.toolId);
          }
        } else if (
          feature.kind === 'fillet' ||
          feature.kind === 'chamfer' ||
          feature.kind === 'shell'
        ) {
          consumedIds.add(feature.targetId);
        }

        nextCache.push({
          featureId: feature.id,
          signature,
          enabled: true,
          shape,
          materialKey: matKey,
          scope: featureScope,
        });
        rebuiltFeatures += 1;
      } catch (err) {
        featureScope.dispose();
        // Uložíme jen platný prefix, aby další volání začalo čistě
        this.cacheEntries = nextCache;
        throw err;
      }
    }

    this.cacheEntries = nextCache;
    const cacheStats: CacheStats = {
      reusedFeatures: Math.min(dirtyFromIndex, model.features.length),
      rebuiltFeatures,
      totalFeatures: model.features.length,
      dirtyFromIndex,
    };
    this.lastCacheStats = cacheStats;

    const bodies: RebuiltBody[] = [];
    for (const feature of model.features) {
      if (!activeIds.has(feature.id) || consumedIds.has(feature.id)) {
        continue;
      }
      const shape = shapes.get(feature.id);
      if (!shape) continue;

      const mass = computeShapeMassProperties(oc, shape);
      bodies.push({
        id: feature.id,
        name: feature.name,
        materialKey: materialById.get(feature.id) ?? 'aluminum-brushed',
        shape,
        volumeMm3: mass.volumeMm3,
        surfaceAreaMm2: mass.surfaceAreaMm2,
      });
    }

    // Prázdný scope pro kompatibilitu s volajícími; životnost tvarů řídí cache a dispose().
    return { bodies, scope: new OcctScope(), cacheStats };
  }

  async buildScene(
    document: ResolvedCadDocument,
    options?: KernelBuildOptions,
  ): Promise<SceneMeshPacket> {
    await this.init();
    if (!this.oc) {
      throw new Error('OpenCascade.js se nepodařilo načíst.');
    }

    const start = performance.now();
    const linearDeflection = options?.linearDeflection ?? 0.28;
    const angularDeflectionRad = ((options?.angularDeflectionDeg ?? 20) * Math.PI) / 180;

    const { bodies, cacheStats } = this.rebuild(document);
    const parts = bodies.map((body) =>
      tessellateOcctShape(
        this.oc!,
        body.shape,
        body.id,
        body.name,
        body.materialKey,
        linearDeflection,
        angularDeflectionRad,
      ),
    );

    const totalVertices = parts.reduce((sum, part) => sum + part.vertexCount, 0);
    const totalTriangles = parts.reduce((sum, part) => sum + part.triangleCount, 0);
    const totalVolumeMm3 = parts.reduce((sum, part) => sum + part.volumeMm3, 0);

    return {
      documentId: document.id,
      revision: document.revision,
      backend: this.capabilities.backend,
      parts,
      bounds: computeSceneBounds(parts),
      totalVertices,
      totalTriangles,
      totalVolumeMm3,
      buildTimeMs: Math.round((performance.now() - start) * 100) / 100,
      cacheStats,
    };
  }

  async exportStep(document: ResolvedCadDocument): Promise<string> {
    await this.init();
    const { bodies } = this.rebuild(document);
    return exportShapesToStep(
      this.oc!,
      bodies.map((b) => b.shape),
      document.id,
    );
  }

  async importStep(stepContent: string, name = 'Importovaný STEP'): Promise<SceneMeshPacket> {
    await this.init();
    const start = performance.now();
    const { parts, volumeMm3 } = importStepToMesh(this.oc!, stepContent, 'imported-step', name);
    return {
      documentId: `imported-${Date.now()}`,
      revision: 1,
      backend: this.capabilities.backend,
      parts,
      bounds: computeSceneBounds(parts),
      totalVertices: parts.reduce((s, p) => s + p.vertexCount, 0),
      totalTriangles: parts.reduce((s, p) => s + p.triangleCount, 0),
      totalVolumeMm3: volumeMm3,
      buildTimeMs: Math.round((performance.now() - start) * 100) / 100,
    };
  }

  async exportIges(document: ResolvedCadDocument): Promise<string> {
    await this.init();
    const { bodies } = this.rebuild(document);
    return exportShapesToIges(
      this.oc!,
      bodies.map((b) => b.shape),
      document.id,
    );
  }

  async buildProfileScene(
    input: ProfileGeometryInput,
    params: ProfileBuildParams,
  ): Promise<ProfileSceneResult> {
    await this.init();
    const start = performance.now();
    const { part, metadata } = buildAndTessellateProfile(this.oc!, input, params);
    const scene: SceneMeshPacket = {
      documentId: `profile-${input.code}`,
      revision: 1,
      backend: this.capabilities.backend,
      parts: [part],
      bounds: computeSceneBounds([part]),
      totalVertices: part.vertexCount,
      totalTriangles: part.triangleCount,
      totalVolumeMm3: part.volumeMm3,
      buildTimeMs: Math.round((performance.now() - start) * 100) / 100,
    };
    return { scene, metadata };
  }

  dispose(): void {
    for (const entry of this.cacheEntries) {
      entry.scope?.dispose();
    }
    this.cacheEntries = [];
  }
}
