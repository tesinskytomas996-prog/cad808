import { describe, expect, it } from 'vitest';
import {
  buildHalfEdgeFromTriangles,
  computePolygonNormalAndArea,
  extrudeHalfEdgeProfile,
  getAdjacentFaces,
  getFaceHalfEdges,
  getFaceVertices,
  getIncidentHalfEdges,
  halfEdgeMeshToBuffers,
} from './halfEdge';

describe('kernel/halfEdge (Half-Edge DCEL B-Rep topology)', () => {
  it('computes correct polygon normal and area for planar quad', () => {
    const pts: Array<[number, number, number]> = [
      [0, 0, 0],
      [100, 0, 0],
      [100, 50, 0],
      [0, 50, 0],
    ];
    const { normal, area } = computePolygonNormalAndArea(pts);
    expect(normal[2]).toBeCloseTo(1.0, 3);
    expect(area).toBeCloseTo(5000, 1);
  });

  it('builds closed manifold half-edge mesh for a simple tetrahedron and validates Euler characteristic', () => {
    // 4 vrcholy tetraedru
    const positions = new Float32Array([
      0, 0, 0,     // v0
      100, 0, 0,   // v1
      50, 100, 0,  // v2
      50, 50, 100, // v3
    ]);
    // 4 trojúhelníkové stěny
    const indices = new Uint32Array([
      0, 2, 1, // spodní podstava (dolů)
      0, 1, 3, // přední
      1, 2, 3, // pravá
      2, 0, 3, // levá
    ]);

    const mesh = buildHalfEdgeFromTriangles(positions, indices);

    expect(mesh.vertices.length).toBe(4);
    expect(mesh.faces.length).toBe(4);
    expect(mesh.edges.length).toBe(6);
    expect(mesh.halfEdges.length).toBe(12);

    // Eulerova charakteristika pro kouli / tetraedr: V - E + F = 4 - 6 + 4 = 2
    expect(mesh.eulerCharacteristic).toBe(2);
    expect(mesh.genus).toBe(0);
    expect(mesh.isClosedManifold).toBe(true);

    // Všechny polohrány musí mít validní twin
    for (const he of mesh.halfEdges) {
      expect(he.twinIndex).toBeGreaterThanOrEqual(0);
      const twin = mesh.halfEdges[he.twinIndex]!;
      expect(twin.twinIndex).toBe(he.index);
    }
  });

  it('performs O(1) circular adjacency queries for incident edges and adjacent faces', () => {
    const positions = new Float32Array([
      0, 0, 0,
      100, 0, 0,
      50, 100, 0,
      50, 50, 100,
    ]);
    const indices = new Uint32Array([
      0, 2, 1,
      0, 1, 3,
      1, 2, 3,
      2, 0, 3,
    ]);

    const mesh = buildHalfEdgeFromTriangles(positions, indices);

    // Vrchol 0 má 3 odchozí polohrány v tetraedru
    const incident = getIncidentHalfEdges(mesh, 0);
    expect(incident.length).toBe(3);
    for (const he of incident) {
      expect(he.originVertexIndex).toBe(0);
    }

    // Stěna 0 má 3 sousední stěny
    const adjFaces = getAdjacentFaces(mesh, 0);
    expect(adjFaces.length).toBe(3);

    // Vrcholy stěny 0
    const faceVerts = getFaceVertices(mesh, 0);
    expect(faceVerts.length).toBe(3);

    const faceHalfEdges = getFaceHalfEdges(mesh, 0);
    expect(faceHalfEdges.length).toBe(3);
  });

  it('extrudes 2D closed polygon into 3D half-edge solid profile and converts to buffers', () => {
    // Profil tvaru L (40 x 40 x 10 mm)
    const lProfileContour: Array<[number, number]> = [
      [0, 0],
      [40, 0],
      [40, 10],
      [10, 10],
      [10, 40],
      [0, 40],
    ];

    const lengthMm = 500;
    const mesh = extrudeHalfEdgeProfile(lProfileContour, lengthMm, 'y');

    expect(mesh.vertices.length).toBe(12); // 6 dole + 6 nahoře
    expect(mesh.faces.length).toBeGreaterThan(10);
    expect(mesh.isClosedManifold).toBe(true);

    const buffers = halfEdgeMeshToBuffers(mesh);
    expect(buffers.positions.length).toBeGreaterThan(0);
    expect(buffers.normals.length).toBe(buffers.positions.length);
    expect(buffers.indices.length).toBe(mesh.faces.length * 3);
  });
});
