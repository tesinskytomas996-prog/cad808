/**
 * Čistý přenosový kontrakt trojúhelníkových sítí a B-Rep hran mezi src/kernel a src/render.
 * Nezávisí na Three.js, OpenCascade.js ani na vstupním schématu z src/data.
 */

export type MeshMaterialKey =
  | 'aluminum-brushed'
  | 'steel-anodized'
  | 'steel-machined'
  | 'brass'
  | 'polymer-slate'
  | 'glass-clear'
  | 'gasket-epdm'
  | 'handle-steel'
  | 'alert-collision'
  | 'wall-plaster'
  | 'sill-aluminum'
  | 'blind-slat'
  | 'anchor-steel'
  | 'insect-screen'
  | 'aluminum-interior';

export interface AxisAlignedBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface FaceMeshRange {
  readonly faceId: string;
  readonly semanticId?: string;
  readonly surfaceType?: string;
  readonly indexOffset: number;
  readonly indexCount: number;
}

export interface EdgeMeshPolyline {
  readonly edgeId: string;
  readonly semanticId?: string;
  readonly curveType?: string;
  /** Ploché pole souřadnic [x0, y0, z0, x1, y1, z1, ...]. */
  readonly points: Float32Array;
}

export interface PartMeshPacket {
  readonly partId: string;
  readonly name: string;
  readonly materialKey: MeshMaterialKey;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly faceRanges: readonly FaceMeshRange[];
  readonly edges: readonly EdgeMeshPolyline[];
  readonly volumeMm3: number;
  readonly surfaceAreaMm2: number;
}

export type KernelBackendKind = 'reference-tessellator' | 'opencascade-wasm';

export interface CacheStats {
  readonly reusedFeatures: number;
  readonly rebuiltFeatures: number;
  readonly totalFeatures: number;
  readonly dirtyFromIndex: number;
}

export interface SceneMeshPacket {
  readonly documentId: string;
  readonly revision: number;
  readonly backend: KernelBackendKind;
  readonly parts: readonly PartMeshPacket[];
  readonly bounds: AxisAlignedBounds;
  readonly totalVertices: number;
  readonly totalTriangles: number;
  readonly totalVolumeMm3: number;
  readonly buildTimeMs: number;
  readonly cacheStats?: CacheStats;
}
