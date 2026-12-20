/**
 * Pipeline pro dynamickou extruzi profilů Cortizo oddělená od samotného stínování.
 * Generuje indexovaná trojúhelníková data (positions, normals, uvs, indices)
 * pro plynulý náhled v reálném čase (60 FPS) při manipulaci gizmem či změnách parametrů.
 */

export interface ExtrusionMeshData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
}

/**
 * Vygeneruje 3D extruzi 2D polygonového obrysu podél osy Y o zadanou délku.
 */
export function generateDynamicProfileExtrusion(
  contour2D: readonly (readonly [number, number])[],
  lengthMm: number,
  miterStartAngleDeg = 90,
  miterEndAngleDeg = 90,
): ExtrusionMeshData {
  const n = contour2D.length;
  if (n < 3 || lengthMm <= 0) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      uvs: new Float32Array(0),
      indices: new Uint32Array(0),
      vertexCount: 0,
      triangleCount: 0,
    };
  }

  // Spočítáme zkosení konců (miter úhly 45° nebo 90°)
  const tanStart = Math.tan(((90 - miterStartAngleDeg) * Math.PI) / 180);
  const tanEnd = Math.tan(((90 - miterEndAngleDeg) * Math.PI) / 180);

  // Každá boční stěna (quad = 2 trojúhelníky) potřebuje 4 vrcholy s vlastními normálami
  const sideVertexCount = n * 4;
  // Čelní stěny (vějíř / triangulace)
  const capVertexCount = n * 2;
  const totalVertices = sideVertexCount + capVertexCount;

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const uvs = new Float32Array(totalVertices * 2);

  const totalTriangles = n * 2 + (n - 2) * 2;
  const indices = new Uint32Array(totalTriangles * 3);

  let vPtr = 0;
  let uvPtr = 0;
  let iPtr = 0;

  // 1. Boční stěny
  for (let i = 0; i < n; i += 1) {
    const nextI = (i + 1) % n;
    const p1 = contour2D[i]!;
    const p2 = contour2D[nextI]!;

    const dx = p2[0] - p1[0];
    const dz = p2[1] - p1[1];
    const segLen = Math.hypot(dx, dz) || 1;
    // Normála směřující ven z hrany
    const nx = dz / segLen;
    const nz = -dx / segLen;

    const yStart1 = p1[0] * tanStart;
    const yStart2 = p2[0] * tanStart;
    const yEnd1 = lengthMm - p1[0] * tanEnd;
    const yEnd2 = lengthMm - p2[0] * tanEnd;

    const baseIdx = vPtr / 3;

    // V0: start p1
    positions[vPtr] = p1[0]; positions[vPtr + 1] = yStart1; positions[vPtr + 2] = p1[1];
    normals[vPtr] = nx; normals[vPtr + 1] = 0; normals[vPtr + 2] = nz;
    uvs[uvPtr] = 0; uvs[uvPtr + 1] = 0;
    vPtr += 3; uvPtr += 2;

    // V1: start p2
    positions[vPtr] = p2[0]; positions[vPtr + 1] = yStart2; positions[vPtr + 2] = p2[1];
    normals[vPtr] = nx; normals[vPtr + 1] = 0; normals[vPtr + 2] = nz;
    uvs[uvPtr] = 1; uvs[uvPtr + 1] = 0;
    vPtr += 3; uvPtr += 2;

    // V2: end p2
    positions[vPtr] = p2[0]; positions[vPtr + 1] = yEnd2; positions[vPtr + 2] = p2[1];
    normals[vPtr] = nx; normals[vPtr + 1] = 0; normals[vPtr + 2] = nz;
    uvs[uvPtr] = 1; uvs[uvPtr + 1] = 1;
    vPtr += 3; uvPtr += 2;

    // V3: end p1
    positions[vPtr] = p1[0]; positions[vPtr + 1] = yEnd1; positions[vPtr + 2] = p1[1];
    normals[vPtr] = nx; normals[vPtr + 1] = 0; normals[vPtr + 2] = nz;
    uvs[uvPtr] = 0; uvs[uvPtr + 1] = 1;
    vPtr += 3; uvPtr += 2;

    // Dva trojúhelníky pro quad
    indices[iPtr] = baseIdx; indices[iPtr + 1] = baseIdx + 1; indices[iPtr + 2] = baseIdx + 2;
    indices[iPtr + 3] = baseIdx; indices[iPtr + 4] = baseIdx + 2; indices[iPtr + 5] = baseIdx + 3;
    iPtr += 6;
  }

  // 2. Čela (start cap a end cap)
  const startCapBase = vPtr / 3;
  for (let i = 0; i < n; i += 1) {
    const p = contour2D[i]!;
    positions[vPtr] = p[0]; positions[vPtr + 1] = p[0] * tanStart; positions[vPtr + 2] = p[1];
    normals[vPtr] = 0; normals[vPtr + 1] = -1; normals[vPtr + 2] = 0;
    uvs[uvPtr] = p[0] / 100; uvs[uvPtr + 1] = p[1] / 100;
    vPtr += 3; uvPtr += 2;
  }

  // Triangulace vějířem pro spodní čelo
  for (let i = 1; i < n - 1; i += 1) {
    indices[iPtr] = startCapBase;
    indices[iPtr + 1] = startCapBase + i + 1;
    indices[iPtr + 2] = startCapBase + i;
    iPtr += 3;
  }

  const endCapBase = vPtr / 3;
  for (let i = 0; i < n; i += 1) {
    const p = contour2D[i]!;
    positions[vPtr] = p[0]; positions[vPtr + 1] = lengthMm - p[0] * tanEnd; positions[vPtr + 2] = p[1];
    normals[vPtr] = 0; normals[vPtr + 1] = 1; normals[vPtr + 2] = 0;
    uvs[uvPtr] = p[0] / 100; uvs[uvPtr + 1] = p[1] / 100;
    vPtr += 3; uvPtr += 2;
  }

  // Triangulace vějířem pro horní čelo
  for (let i = 1; i < n - 1; i += 1) {
    indices[iPtr] = endCapBase;
    indices[iPtr + 1] = endCapBase + i;
    indices[iPtr + 2] = endCapBase + i + 1;
    iPtr += 3;
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    vertexCount: totalVertices,
    triangleCount: totalTriangles,
  };
}
