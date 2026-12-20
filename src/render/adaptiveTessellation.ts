/**
 * Modul pro adaptivní teselaci B-Rep/analytické geometrie s řízením odchylky tětivy
 * podle vzdálenosti kamery a sdíleným poolováním renderovacích bufferů pro opakované prvky.
 *
 * Architektonická izolace: patří do `src/render`, neimportuje žádné vyšší vrstvy.
 */

export type TessellationLodLevel = 'ultra' | 'high' | 'medium' | 'low' | 'proxy';

export interface AdaptiveTessellationParams {
  /** Vzdálenost kamery od těžiště tělesa (mm). */
  readonly cameraDistanceMm: number;
  /** Minimální povolená odchylka tětivy při maximálním přiblížení (mm). */
  readonly minChordalDeflectionMm?: number;
  /** Maximální povolená odchylka tětivy při velké vzdálenosti (mm). */
  readonly maxChordalDeflectionMm?: number;
  /** Úhlová tolerance pro normály (°). */
  readonly baseAngularToleranceDeg?: number;
  /** Měřítko kvality podle obrazovky / DPR (výchozí: 1). */
  readonly qualityScale?: number;
}

export interface AdaptiveTessellationProfile {
  readonly lodLevel: TessellationLodLevel;
  readonly chordalDeflectionMm: number;
  readonly angularToleranceDeg: number;
  readonly recommendedRadialSegments: number;
}

export interface TessellatedSurfaceMesh {
  readonly geometryKey: string;
  readonly lodLevel: TessellationLodLevel;
  readonly chordalDeflectionMm: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
}

/**
 * Vypočítá cílovou odchylku tětivy (chordal deflection) podle vzdálenosti kamery.
 */
export function computeAdaptiveTessellationParams(
  params: AdaptiveTessellationParams,
): AdaptiveTessellationProfile {
  const minDef = Math.max(0.01, params.minChordalDeflectionMm ?? 0.05);
  const maxDef = Math.max(minDef, params.maxChordalDeflectionMm ?? 4.0);
  const quality = Math.max(0.25, Math.min(4, params.qualityScale ?? 1));
  const dist = Math.max(10, params.cameraDistanceMm);

  // Odchylka roste lineárně se vzdáleností kamery (cca 0.05 mm na 250 mm, až do maxDef)
  const rawDef = (dist * 0.0002) / quality;
  const chordalDeflectionMm = Math.round(Math.max(minDef, Math.min(maxDef, rawDef)) * 1000) / 1000;

  let lodLevel: TessellationLodLevel;
  let recommendedRadialSegments: number;
  if (dist < 400) {
    lodLevel = 'ultra';
    recommendedRadialSegments = 48;
  } else if (dist < 1200) {
    lodLevel = 'high';
    recommendedRadialSegments = 32;
  } else if (dist < 3000) {
    lodLevel = 'medium';
    recommendedRadialSegments = 20;
  } else if (dist < 8000) {
    lodLevel = 'low';
    recommendedRadialSegments = 12;
  } else {
    lodLevel = 'proxy';
    recommendedRadialSegments = 8;
  }

  const baseAngle = params.baseAngularToleranceDeg ?? 12;
  const angularToleranceDeg =
    Math.round(Math.min(45, baseAngle * (1 + Math.log10(dist / 250 + 1))) * 100) / 100;

  return {
    lodLevel,
    chordalDeflectionMm,
    angularToleranceDeg,
    recommendedRadialSegments,
  };
}

/**
 * Spočítá potřebný počet segmentů kruhového oblouku pro poloměr R a povolenou odchylku tětivy d:
 *   sagitta d = R * (1 - cos(θ/2)) => θ = 2 * acos(1 - d/R)
 */
export function computeArcSegmentCount(
  radiusMm: number,
  chordalDeflectionMm: number,
  arcAngleRad = Math.PI * 2,
  minSegments = 6,
  maxSegments = 96,
): number {
  const r = Math.max(0.1, radiusMm);
  const d = Math.max(0.005, Math.min(r * 0.9, chordalDeflectionMm));
  const cosHalf = Math.max(-1, Math.min(1, 1 - d / r));
  const stepAngle = Math.max(0.04, 2 * Math.acos(cosHalf));
  const count = Math.ceil(Math.abs(arcAngleRad) / stepAngle);
  return Math.max(minSegments, Math.min(maxSegments, count));
}

/**
 * Dynamicky teseluje válcový / zaoblený profil B-Rep plochy podle požadované odchylky tětivy.
 */
export function tessellateCylinderAdaptive(
  radiusMm: number,
  lengthMm: number,
  profile: AdaptiveTessellationProfile,
  geometryKey = `cyl_${radiusMm}_${lengthMm}`,
): TessellatedSurfaceMesh {
  const segs = computeArcSegmentCount(radiusMm, profile.chordalDeflectionMm);
  const halfLen = lengthMm * 0.5;

  // Boční plášť (2 kruhy × (segs + 1) vrcholů)
  const vertexCount = (segs + 1) * 2;
  const triangleCount = segs * 2;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(triangleCount * 3);

  for (let i = 0; i <= segs; i += 1) {
    const theta = (i / segs) * Math.PI * 2;
    const nx = Math.cos(theta);
    const nz = Math.sin(theta);
    const x = nx * radiusMm;
    const z = nz * radiusMm;

    const topIdx = i * 2;
    const botIdx = topIdx + 1;

    positions[topIdx * 3] = x;
    positions[topIdx * 3 + 1] = halfLen;
    positions[topIdx * 3 + 2] = z;
    normals[topIdx * 3] = nx;
    normals[topIdx * 3 + 1] = 0;
    normals[topIdx * 3 + 2] = nz;

    positions[botIdx * 3] = x;
    positions[botIdx * 3 + 1] = -halfLen;
    positions[botIdx * 3 + 2] = z;
    normals[botIdx * 3] = nx;
    normals[botIdx * 3 + 1] = 0;
    normals[botIdx * 3 + 2] = nz;
  }

  let iPtr = 0;
  for (let i = 0; i < segs; i += 1) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices[iPtr++] = a;
    indices[iPtr++] = b;
    indices[iPtr++] = c;
    indices[iPtr++] = b;
    indices[iPtr++] = d;
    indices[iPtr++] = c;
  }

  return {
    geometryKey: `${geometryKey}@${profile.lodLevel}`,
    lodLevel: profile.lodLevel,
    chordalDeflectionMm: profile.chordalDeflectionMm,
    positions,
    normals,
    indices,
    vertexCount,
    triangleCount,
  };
}

/**
 * Oddělený pool sdílených renderovacích bufferů pro opakované prvky (instancing).
 * Každá unikátní dvojice `geometryKey + lodLevel` je uložena v paměti pouze jednou.
 */
export interface SharedInstancedBufferRecord {
  readonly key: string;
  readonly mesh: TessellatedSurfaceMesh;
  readonly refCount: number;
  readonly byteLength: number;
}

export class SharedInstancedBufferPool {
  private readonly buffers = new Map<
    string,
    { mesh: TessellatedSurfaceMesh; refCount: number; byteLength: number }
  >();

  acquire(
    baseKey: string,
    lodLevel: TessellationLodLevel,
    buildFn: () => TessellatedSurfaceMesh,
  ): SharedInstancedBufferRecord {
    const key = `${baseKey}@${lodLevel}`;
    const existing = this.buffers.get(key);
    if (existing) {
      existing.refCount += 1;
      return { key, ...existing };
    }

    const mesh = buildFn();
    const byteLength =
      mesh.positions.byteLength + mesh.normals.byteLength + mesh.indices.byteLength;
    const entry = { mesh, refCount: 1, byteLength };
    this.buffers.set(key, entry);
    return { key, ...entry };
  }

  release(key: string): boolean {
    const entry = this.buffers.get(key);
    if (!entry) return false;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
      this.buffers.delete(key);
    }
    return true;
  }

  getStats(): {
    readonly uniqueBuffers: number;
    readonly totalReferences: number;
    readonly totalBytes: number;
  } {
    let totalReferences = 0;
    let totalBytes = 0;
    for (const entry of this.buffers.values()) {
      totalReferences += entry.refCount;
      totalBytes += entry.byteLength;
    }
    return {
      uniqueBuffers: this.buffers.size,
      totalReferences,
      totalBytes,
    };
  }

  clear(): void {
    this.buffers.clear();
  }
}
