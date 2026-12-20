/**
 * Topologie B-Rep těles s polohovou strukturou Half-Edge (Doubly Connected Edge List - DCEL).
 * Zajišťuje konstantní časovou složitost O(1) pro procházení sousedních hran, ploch a vrcholů,
 * výpočet Eulerovy charakteristiky (χ = V - E + F), validaci 2-varietních povrchů a konverzi do sítí.
 */

export interface HalfEdgeVertex {
  readonly id: string;
  readonly position: readonly [number, number, number];
  /** Index jedné odchozí polohrány začínající v tomto vrcholu (-1 pokud neexistuje). */
  halfEdgeIndex: number;
  readonly uv?: readonly [number, number];
  readonly normal?: readonly [number, number, number];
}

export interface HalfEdge {
  readonly index: number;
  /** Index výchozího vrcholu (origin). */
  readonly originVertexIndex: number;
  /** Index opačné polohrány na sousední ploše (-1 pro hraniční hranu). */
  twinIndex: number;
  /** Index následující polohrány podél smyčky stěny (proti směru hodinových ručiček). */
  nextIndex: number;
  /** Index předchozí polohrány podél smyčky stěny. */
  prevIndex: number;
  /** Index stěny, k níž polohrána náleží (-1 pro vnější hraniční polohránu). */
  faceIndex: number;
  /** Index neorientované hrany. */
  edgeIndex: number;
  /** Volitelný identifikátor podkladové parametrické křivky (NURBS / úsečka). */
  readonly curveId?: string;
}

export interface HalfEdgeEdge {
  readonly index: number;
  /** Index jedné z polohran tvořících tuto hranu. */
  readonly halfEdgeIndex: number;
  /** Příznak, zda hrana leží na vnější hranici (nemá twin nebo twin je hraniční). */
  readonly isBoundary: boolean;
}

export interface HalfEdgeFace {
  readonly index: number;
  readonly id: string;
  /** Index jedné polohrány na vnější smyčce stěny. */
  halfEdgeIndex: number;
  /** Volitelné indexy polohran vnitřních smyček (otvorů / dutin). */
  readonly innerHalfEdgeIndices?: readonly number[];
  readonly normal: readonly [number, number, number];
  /** Volitelný identifikátor podkladové plochy (NURBS plocha / rovina). */
  readonly surfaceId?: string;
  readonly area: number;
}

export interface HalfEdgeMesh {
  readonly vertices: readonly HalfEdgeVertex[];
  readonly halfEdges: readonly HalfEdge[];
  readonly edges: readonly HalfEdgeEdge[];
  readonly faces: readonly HalfEdgeFace[];
  readonly isClosedManifold: boolean;
  readonly eulerCharacteristic: number;
  readonly genus: number;
}

/**
 * Vypočítá normálu a plochu 3D polygonu definovaného posloupností vrcholů (Newellova metoda).
 */
export function computePolygonNormalAndArea(
  pts: ReadonlyArray<readonly [number, number, number]>,
): { readonly normal: [number, number, number]; readonly area: number } {
  const n = pts.length;
  if (n < 3) {
    return { normal: [0, 0, 1], area: 0 };
  }

  let nx = 0;
  let ny = 0;
  let nz = 0;

  for (let i = 0; i < n; i += 1) {
    const cur = pts[i]!;
    const next = pts[(i + 1) % n]!;
    nx += (cur[1] - next[1]) * (cur[2] + next[2]);
    ny += (cur[2] - next[2]) * (cur[0] + next[0]);
    nz += (cur[0] - next[0]) * (cur[1] + next[1]);
  }

  const length = Math.hypot(nx, ny, nz);
  const area = length * 0.5;
  const normal: [number, number, number] =
    length > 1e-12 ? [nx / length, ny / length, nz / length] : [0, 0, 1];

  return { normal, area };
}

/**
 * Získá všechny polohrány vycházející z daného vrcholu v čase O(valency).
 */
export function getIncidentHalfEdges(mesh: HalfEdgeMesh, vertexIndex: number): readonly HalfEdge[] {
  const vert = mesh.vertices[vertexIndex];
  if (!vert || vert.halfEdgeIndex < 0) return [];

  const result: HalfEdge[] = [];
  let curIndex = vert.halfEdgeIndex;
  const visited = new Set<number>();

  while (curIndex >= 0 && !visited.has(curIndex)) {
    visited.add(curIndex);
    const he = mesh.halfEdges[curIndex];
    if (!he) break;
    result.push(he);

    if (he.prevIndex < 0) break;
    const prevHe = mesh.halfEdges[he.prevIndex];
    if (!prevHe || prevHe.twinIndex < 0) break;

    curIndex = prevHe.twinIndex;
  }

  return result;
}

/**
 * Získá všechny sousední stěny sdílející hrany s danou stěnou v čase O(sides).
 */
export function getAdjacentFaces(mesh: HalfEdgeMesh, faceIndex: number): readonly HalfEdgeFace[] {
  const face = mesh.faces[faceIndex];
  if (!face) return [];

  const result: HalfEdgeFace[] = [];
  const faceHalfEdges = getFaceHalfEdges(mesh, faceIndex);

  for (const he of faceHalfEdges) {
    if (he.twinIndex >= 0) {
      const twin = mesh.halfEdges[he.twinIndex];
      if (twin && twin.faceIndex >= 0 && twin.faceIndex !== faceIndex) {
        const adjFace = mesh.faces[twin.faceIndex];
        if (adjFace && !result.includes(adjFace)) {
          result.push(adjFace);
        }
      }
    }
  }

  return result;
}

/**
 * Získá uspořádanou sekvenci polohran ohraničujících danou stěnu.
 */
export function getFaceHalfEdges(mesh: HalfEdgeMesh, faceIndex: number): readonly HalfEdge[] {
  const face = mesh.faces[faceIndex];
  if (!face || face.halfEdgeIndex < 0) return [];

  const list: HalfEdge[] = [];
  let curIndex = face.halfEdgeIndex;
  const visited = new Set<number>();

  while (curIndex >= 0 && !visited.has(curIndex)) {
    visited.add(curIndex);
    const he = mesh.halfEdges[curIndex];
    if (!he) break;
    list.push(he);
    curIndex = he.nextIndex;
  }

  return list;
}

/**
 * Získá uspořádanou sekvenci vrcholů tvořících obvod stěny.
 */
export function getFaceVertices(mesh: HalfEdgeMesh, faceIndex: number): readonly HalfEdgeVertex[] {
  const halfEdges = getFaceHalfEdges(mesh, faceIndex);
  return halfEdges.map((he) => mesh.vertices[he.originVertexIndex]!).filter(Boolean);
}

/**
 * Sestaví Half-Edge strukturu ze sítě trojúhelníků v čase O(V + F).
 */
export function buildHalfEdgeFromTriangles(
  positions: Float32Array | ReadonlyArray<readonly [number, number, number]>,
  indices: Uint32Array | ReadonlyArray<number>,
): HalfEdgeMesh {
  const vertices: HalfEdgeVertex[] = [];
  const halfEdges: HalfEdge[] = [];
  const edges: HalfEdgeEdge[] = [];
  const faces: HalfEdgeFace[] = [];

  // 1. Vytvoření vrcholů
  const vCount =
    positions instanceof Float32Array ? positions.length / 3 : positions.length;
  for (let i = 0; i < vCount; i += 1) {
    const pos: [number, number, number] =
      positions instanceof Float32Array
        ? [positions[i * 3] ?? 0, positions[i * 3 + 1] ?? 0, positions[i * 3 + 2] ?? 0]
        : [positions[i]![0], positions[i]![1], positions[i]![2]];
    vertices.push({
      id: `v_${i}`,
      position: pos,
      halfEdgeIndex: -1,
    });
  }

  // Mapa pro párování hran podle dvojice vrcholů (v0 -> v1)
  const edgePairMap = new Map<string, number>();
  const undirectedEdges = new Map<string, number>();

  const makeKey = (a: number, b: number) => `${a}_${b}`;
  const makeUndirectedKey = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);

  const triCount = Math.floor(indices.length / 3);

  // 2. Vytvoření polohran a stěn pro každý trojúhelník
  for (let fIdx = 0; fIdx < triCount; fIdx += 1) {
    const i0 = indices[fIdx * 3] ?? 0;
    const i1 = indices[fIdx * 3 + 1] ?? 0;
    const i2 = indices[fIdx * 3 + 2] ?? 0;

    const baseHeIdx = halfEdges.length;

    const p0 = vertices[i0]!.position;
    const p1 = vertices[i1]!.position;
    const p2 = vertices[i2]!.position;
    const { normal, area } = computePolygonNormalAndArea([p0, p1, p2]);

    const face: HalfEdgeFace = {
      index: fIdx,
      id: `f_${fIdx}`,
      halfEdgeIndex: baseHeIdx,
      normal,
      area,
    };
    faces.push(face);

    const triVerts = [i0, i1, i2];

    for (let e = 0; e < 3; e += 1) {
      const vFrom = triVerts[e]!;
      const vTo = triVerts[(e + 1) % 3]!;
      const heIndex = baseHeIdx + e;

      // Unikátní neorientovaná hrana
      const uKey = makeUndirectedKey(vFrom, vTo);
      let edgeIdx = undirectedEdges.get(uKey);
      if (edgeIdx === undefined) {
        edgeIdx = edges.length;
        undirectedEdges.set(uKey, edgeIdx);
        edges.push({
          index: edgeIdx,
          halfEdgeIndex: heIndex,
          isBoundary: false,
        });
      }

      const he: HalfEdge = {
        index: heIndex,
        originVertexIndex: vFrom,
        twinIndex: -1,
        nextIndex: baseHeIdx + ((e + 1) % 3),
        prevIndex: baseHeIdx + ((e + 2) % 3),
        faceIndex: fIdx,
        edgeIndex: edgeIdx,
      };
      halfEdges.push(he);

      vertices[vFrom]!.halfEdgeIndex = heIndex;

      // Zaregistrujeme orientovanou polohránu pro párování twinů
      const dirKey = makeKey(vFrom, vTo);
      edgePairMap.set(dirKey, heIndex);

      // Zkontrolujeme, zda již existuje protisměrná polohrána (vTo -> vFrom)
      const oppositeKey = makeKey(vTo, vFrom);
      const twinIdx = edgePairMap.get(oppositeKey);
      if (twinIdx !== undefined) {
        he.twinIndex = twinIdx;
        halfEdges[twinIdx]!.twinIndex = heIndex;
      }
    }
  }

  // 3. Kontrola hranic a uzavřenosti
  let boundaryEdgesCount = 0;
  for (let i = 0; i < edges.length; i += 1) {
    const he = halfEdges[edges[i]!.halfEdgeIndex]!;
    if (he.twinIndex < 0) {
      boundaryEdgesCount += 1;
      (edges[i] as { isBoundary: boolean }).isBoundary = true;
    }
  }

  const isClosedManifold = boundaryEdgesCount === 0 && faces.length > 0;
  // Eulerova charakteristika χ = V - E + F
  const eulerCharacteristic = vertices.length - edges.length + faces.length;
  // Genus g = (2 - χ) / 2 pro uzavřené 2-variety
  const genus = isClosedManifold ? Math.max(0, Math.round((2 - eulerCharacteristic) / 2)) : 0;

  return {
    vertices,
    halfEdges,
    edges,
    faces,
    isClosedManifold,
    eulerCharacteristic,
    genus,
  };
}

/**
 * Vytvoří 3D Half-Edge těleso prismatickou extruzí uzavřeného 2D obrysu podél vektoru.
 * Vhodné pro Cortizo profily s ostrými hranami a vnitřními komorami.
 */
export function extrudeHalfEdgeProfile(
  contourPoints: ReadonlyArray<readonly [number, number]>,
  lengthMm: number,
  extrusionAxis: 'y' | 'z' = 'y',
): HalfEdgeMesh {
  const n = contourPoints.length;
  if (n < 3) {
    throw new Error('Obrys profilu pro extruzi musí mít alespoň 3 body.');
  }

  const positions: Array<[number, number, number]> = [];
  const indices: number[] = [];

  // Vytvoříme spodní (start) podstavu a horní (end) podstavu
  for (let i = 0; i < n; i += 1) {
    const [x, yz] = contourPoints[i]!;
    if (extrusionAxis === 'y') {
      positions.push([x, 0, yz]);
    } else {
      positions.push([x, yz, 0]);
    }
  }
  for (let i = 0; i < n; i += 1) {
    const [x, yz] = contourPoints[i]!;
    if (extrusionAxis === 'y') {
      positions.push([x, lengthMm, yz]);
    } else {
      positions.push([x, yz, lengthMm]);
    }
  }

  // Triangulace spodní podstavy (vejíře z bodu 0)
  for (let i = 1; i < n - 1; i += 1) {
    indices.push(0, i + 1, i); // Orientace dolů
  }

  // Triangulace horní podstavy (vejíře z bodu n)
  for (let i = 1; i < n - 1; i += 1) {
    indices.push(n, n + i, n + i + 1); // Orientace nahoru
  }

  // Triangulace bočních stěn (quadů)
  for (let i = 0; i < n; i += 1) {
    const iNext = (i + 1) % n;
    const b0 = i;
    const b1 = iNext;
    const t0 = n + i;
    const t1 = n + iNext;

    indices.push(b0, b1, t1);
    indices.push(b0, t1, t0);
  }

  const flatPositions = new Float32Array(positions.length * 3);
  for (let i = 0; i < positions.length; i += 1) {
    flatPositions[i * 3] = positions[i]![0];
    flatPositions[i * 3 + 1] = positions[i]![1];
    flatPositions[i * 3 + 2] = positions[i]![2];
  }

  return buildHalfEdgeFromTriangles(flatPositions, new Uint32Array(indices));
}

/**
 * Převede HalfEdgeMesh na ploché buffery pro Three.js nebo Tessellator.
 */
export function halfEdgeMeshToBuffers(mesh: HalfEdgeMesh): {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
} {
  const triCount = mesh.faces.length;
  const positions = new Float32Array(triCount * 3 * 3);
  const normals = new Float32Array(triCount * 3 * 3);
  const indices = new Uint32Array(triCount * 3);

  let vCursor = 0;
  let iCursor = 0;

  for (let f = 0; f < mesh.faces.length; f += 1) {
    const face = mesh.faces[f]!;
    const verts = getFaceVertices(mesh, f);
    if (verts.length < 3) continue;

    const baseV = vCursor;
    for (const v of verts) {
      const pIdx = vCursor * 3;
      positions[pIdx] = v.position[0];
      positions[pIdx + 1] = v.position[1];
      positions[pIdx + 2] = v.position[2];

      normals[pIdx] = face.normal[0];
      normals[pIdx + 1] = face.normal[1];
      normals[pIdx + 2] = face.normal[2];
      vCursor += 1;
    }

    // Triangulace polygonu (vějířem)
    for (let i = 1; i < verts.length - 1; i += 1) {
      indices[iCursor++] = baseV;
      indices[iCursor++] = baseV + i;
      indices[iCursor++] = baseV + i + 1;
    }
  }

  return {
    positions: positions.subarray(0, vCursor * 3),
    normals: normals.subarray(0, vCursor * 3),
    indices: indices.subarray(0, iCursor),
  };
}
