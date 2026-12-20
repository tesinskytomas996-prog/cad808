import type { ResolvedCadDocument, ResolvedCadFeature } from '../data/schema';
import type { ICadKernel, KernelBuildOptions, KernelCapabilities } from './kernelInterface';
import type { AxisAlignedBounds, PartMeshPacket, SceneMeshPacket } from './meshTypes';

/**
 * ZÁSTUPNÝ REFERENČNÍ TESSELLÁTOR (bez OpenCascade.js).
 * Slouží výhradně v Kroku 1 k ověření toku dat JSON -> loader -> Web Worker -> mesh -> render.
 * Podporuje jen primitiva box a cylinder; neobsahuje B-Rep topologii ani booleovské operace.
 */

interface RawMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

function rotatePointAndNormal(
  x: number,
  y: number,
  z: number,
  rxDeg: number,
  ryDeg: number,
  rzDeg: number,
): [number, number, number] {
  const deg = Math.PI / 180;
  const rx = rxDeg * deg;
  const ry = ryDeg * deg;
  const rz = rzDeg * deg;

  // Euler XYZ
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const y1 = y * cx - z * sx;
  const z1 = y * sx + z * cx;
  const x1 = x;

  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const x2 = x1 * cy + z1 * sy;
  const z2 = -x1 * sy + z1 * cy;
  const y2 = y1;

  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  return [x2 * cz - y2 * sz, x2 * sz + y2 * cz, z2];
}

function tessellateBox(width: number, height: number, depth: number): RawMesh {
  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = depth * 0.5;

  // 6 stěn s oddělenými vrcholy kvůli ostrým CAD hranám a korektním normálám
  const faces: ReadonlyArray<{
    normal: readonly [number, number, number];
    corners: ReadonlyArray<readonly [number, number, number]>;
  }> = [
    { normal: [1, 0, 0], corners: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { normal: [-1, 0, 0], corners: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { normal: [0, 1, 0], corners: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { normal: [0, -1, 0], corners: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
    { normal: [0, 0, 1], corners: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { normal: [0, 0, -1], corners: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
  ];

  const positions = new Float32Array(24 * 3);
  const normals = new Float32Array(24 * 3);
  const indices = new Uint32Array(12 * 3);

  faces.forEach((face, faceIndex) => {
    const baseVertex = faceIndex * 4;
    face.corners.forEach((corner, cornerIndex) => {
      const pIdx = (baseVertex + cornerIndex) * 3;
      positions[pIdx] = corner[0];
      positions[pIdx + 1] = corner[1];
      positions[pIdx + 2] = corner[2];
      normals[pIdx] = face.normal[0];
      normals[pIdx + 1] = face.normal[1];
      normals[pIdx + 2] = face.normal[2];
    });

    const iIdx = faceIndex * 6;
    indices[iIdx] = baseVertex;
    indices[iIdx + 1] = baseVertex + 1;
    indices[iIdx + 2] = baseVertex + 2;
    indices[iIdx + 3] = baseVertex;
    indices[iIdx + 4] = baseVertex + 2;
    indices[iIdx + 5] = baseVertex + 3;
  });

  return { positions, normals, indices };
}

function tessellateCylinder(radius: number, height: number, radialSegments: number): RawMesh {
  const segs = Math.max(6, Math.round(radialSegments));
  const hy = height * 0.5;

  const sideVerts = (segs + 1) * 2;
  const capVerts = (segs + 1) * 2;
  const totalVerts = sideVerts + capVerts;

  const sideTris = segs * 2;
  const capTris = segs * 2;
  const totalIndices = (sideTris + capTris) * 3;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIndices);

  let vCursor = 0;
  let iCursor = 0;

  // Plášť válce (spodní a horní prstenec)
  const sideStart = vCursor;
  for (let i = 0; i <= segs; i += 1) {
    const theta = (i / segs) * Math.PI * 2;
    const nx = Math.cos(theta);
    const nz = Math.sin(theta);
    const px = nx * radius;
    const pz = nz * radius;

    // Horní vrchol
    positions[vCursor * 3] = px;
    positions[vCursor * 3 + 1] = hy;
    positions[vCursor * 3 + 2] = pz;
    normals[vCursor * 3] = nx;
    normals[vCursor * 3 + 1] = 0;
    normals[vCursor * 3 + 2] = nz;
    vCursor += 1;

    // Spodní vrchol
    positions[vCursor * 3] = px;
    positions[vCursor * 3 + 1] = -hy;
    positions[vCursor * 3 + 2] = pz;
    normals[vCursor * 3] = nx;
    normals[vCursor * 3 + 1] = 0;
    normals[vCursor * 3 + 2] = nz;
    vCursor += 1;
  }

  for (let i = 0; i < segs; i += 1) {
    const a = sideStart + i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices[iCursor++] = a;
    indices[iCursor++] = c;
    indices[iCursor++] = b;
    indices[iCursor++] = b;
    indices[iCursor++] = c;
    indices[iCursor++] = d;
  }

  // Horní podstava (+Y)
  const topCenter = vCursor;
  positions[vCursor * 3] = 0;
  positions[vCursor * 3 + 1] = hy;
  positions[vCursor * 3 + 2] = 0;
  normals[vCursor * 3] = 0;
  normals[vCursor * 3 + 1] = 1;
  normals[vCursor * 3 + 2] = 0;
  vCursor += 1;

  for (let i = 0; i < segs; i += 1) {
    const theta = (i / segs) * Math.PI * 2;
    positions[vCursor * 3] = Math.cos(theta) * radius;
    positions[vCursor * 3 + 1] = hy;
    positions[vCursor * 3 + 2] = Math.sin(theta) * radius;
    normals[vCursor * 3] = 0;
    normals[vCursor * 3 + 1] = 1;
    normals[vCursor * 3 + 2] = 0;
    vCursor += 1;
  }

  for (let i = 0; i < segs; i += 1) {
    const curr = topCenter + 1 + i;
    const next = topCenter + 1 + ((i + 1) % segs);
    indices[iCursor++] = topCenter;
    indices[iCursor++] = next;
    indices[iCursor++] = curr;
  }

  // Spodní podstava (-Y)
  const botCenter = vCursor;
  positions[vCursor * 3] = 0;
  positions[vCursor * 3 + 1] = -hy;
  positions[vCursor * 3 + 2] = 0;
  normals[vCursor * 3] = 0;
  normals[vCursor * 3 + 1] = -1;
  normals[vCursor * 3 + 2] = 0;
  vCursor += 1;

  for (let i = 0; i < segs; i += 1) {
    const theta = (i / segs) * Math.PI * 2;
    positions[vCursor * 3] = Math.cos(theta) * radius;
    positions[vCursor * 3 + 1] = -hy;
    positions[vCursor * 3 + 2] = Math.sin(theta) * radius;
    normals[vCursor * 3] = 0;
    normals[vCursor * 3 + 1] = -1;
    normals[vCursor * 3 + 2] = 0;
    vCursor += 1;
  }

  for (let i = 0; i < segs; i += 1) {
    const curr = botCenter + 1 + i;
    const next = botCenter + 1 + ((i + 1) % segs);
    indices[iCursor++] = botCenter;
    indices[iCursor++] = curr;
    indices[iCursor++] = next;
  }

  return { positions, normals, indices };
}

function buildPartMesh(feature: ResolvedCadFeature): PartMeshPacket {
  if (feature.kind !== 'box' && feature.kind !== 'cylinder') {
    throw new Error(
      `Operace "${feature.kind}" (${feature.id}) zatím není v zástupném tessellátoru implementována — vyžaduje B-Rep kernel (OpenCascade.js).`,
    );
  }

  const raw =
    feature.kind === 'box'
      ? tessellateBox(feature.width, feature.height, feature.depth)
      : tessellateCylinder(feature.radius, feature.height, feature.radialSegments);

  const [tx, ty, tz] = feature.position;
  const [rx, ry, rz] = feature.rotationDeg;

  const vertexCount = raw.positions.length / 3;
  for (let i = 0; i < vertexCount; i += 1) {
    const offset = i * 3;
    const px = raw.positions[offset] ?? 0;
    const py = raw.positions[offset + 1] ?? 0;
    const pz = raw.positions[offset + 2] ?? 0;
    const [wx, wy, wz] = rotatePointAndNormal(px, py, pz, rx, ry, rz);
    raw.positions[offset] = wx + tx;
    raw.positions[offset + 1] = wy + ty;
    raw.positions[offset + 2] = wz + tz;

    const nx = raw.normals[offset] ?? 0;
    const ny = raw.normals[offset + 1] ?? 0;
    const nz = raw.normals[offset + 2] ?? 0;
    const [wnx, wny, wnz] = rotatePointAndNormal(nx, ny, nz, rx, ry, rz);
    const len = Math.hypot(wnx, wny, wnz) || 1;
    raw.normals[offset] = wnx / len;
    raw.normals[offset + 1] = wny / len;
    raw.normals[offset + 2] = wnz / len;
  }

  const triangleCount = raw.indices.length / 3;
  const approxVolume =
    feature.kind === 'box'
      ? feature.width * feature.height * feature.depth
      : Math.PI * feature.radius * feature.radius * feature.height;

  return {
    partId: feature.id,
    name: feature.name,
    materialKey: feature.material,
    positions: raw.positions,
    normals: raw.normals,
    indices: raw.indices,
    vertexCount,
    triangleCount,
    faceRanges: [
      {
        faceId: `${feature.id}:face:0`,
        indexOffset: 0,
        indexCount: raw.indices.length,
      },
    ],
    edges: [],
    volumeMm3: approxVolume,
    surfaceAreaMm2: 0,
  };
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

export class ReferenceTessellatorKernel implements ICadKernel {
  readonly capabilities: KernelCapabilities = {
    backend: 'reference-tessellator',
    supportsBooleanOps: false,
    supportsBRepExport: false,
    description:
      'Zástupný deterministický tessellátor (box, cylinder) bez OpenCascade.js — pouze pro ověření toku dat.',
  };

  async init(): Promise<void> {
    return Promise.resolve();
  }

  async buildScene(
    document: ResolvedCadDocument,
    _options?: KernelBuildOptions,
  ): Promise<SceneMeshPacket> {
    const start = performance.now();
    const parts = document.features.map(buildPartMesh);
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
    };
  }

  dispose(): void {
    // Žádné nativní WASM prostředky k uvolnění.
  }
}
