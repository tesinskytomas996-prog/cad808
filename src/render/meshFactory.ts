import * as THREE from 'three';
import type { EdgeMeshPolyline, FaceMeshRange, MeshMaterialKey, PartMeshPacket } from '../kernel/meshTypes';
import type { MaterialLibrary } from './materials';

export interface BuiltEdgeObject {
  readonly edgeId: string;
  readonly semanticId?: string;
  readonly curveType?: string;
  readonly geometry: THREE.BufferGeometry;
  readonly line: THREE.Line;
}

export interface BuiltRenderPart {
  readonly partId: string;
  readonly partName: string;
  readonly materialKey: MeshMaterialKey;
  readonly geometry: THREE.BufferGeometry;
  readonly mesh: THREE.Mesh;
  readonly edgeLines: THREE.LineSegments;
  readonly pickableEdges: readonly BuiltEdgeObject[];
  readonly faceRanges: readonly FaceMeshRange[];
  readonly edgePolylines: readonly EdgeMeshPolyline[];
}

/**
 * Převede přenosový paket z kernelu (typovaná pole + B-Rep hrany) na Three.js BufferGeometry.
 */
export function buildRenderPart(
  packet: PartMeshPacket,
  materials: MaterialLibrary,
  castShadows: boolean,
): BuiltRenderPart {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(packet.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(packet.normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(packet.indices, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();

  const isGlass = packet.materialKey === 'glass-clear';
  const mesh = new THREE.Mesh(geometry, materials.byKey[packet.materialKey]);
  mesh.name = packet.name;
  mesh.userData.partId = packet.partId;
  mesh.userData.partName = packet.name;
  mesh.userData.materialKey = packet.materialKey;
  mesh.castShadow = castShadows && !isGlass;
  mesh.receiveShadow = castShadows && !isGlass;
  if (isGlass) {
    mesh.renderOrder = 2;
  }

  const edgeGeo = new THREE.EdgesGeometry(geometry, 26);
  const edgeLines = new THREE.LineSegments(edgeGeo, materials.edgeMaterial);
  edgeLines.name = `${packet.name}-edges`;
  edgeLines.userData.partId = packet.partId;

  const pickableEdges: BuiltEdgeObject[] = packet.edges.map((edge) => {
    const eGeo = new THREE.BufferGeometry();
    eGeo.setAttribute('position', new THREE.BufferAttribute(edge.points, 3));
    const line = new THREE.Line(eGeo, materials.edgeMaterial);
    line.userData.partId = packet.partId;
    line.userData.edgeId = edge.edgeId;
    line.userData.semanticId = edge.semanticId;
    return {
      edgeId: edge.edgeId,
      semanticId: edge.semanticId,
      curveType: edge.curveType,
      geometry: eGeo,
      line,
    };
  });

  return {
    partId: packet.partId,
    partName: packet.name,
    materialKey: packet.materialKey,
    geometry,
    mesh,
    edgeLines,
    pickableEdges,
    faceRanges: packet.faceRanges,
    edgePolylines: packet.edges,
  };
}

export function disposeRenderPart(part: BuiltRenderPart): void {
  part.geometry.dispose();
  part.edgeLines.geometry.dispose();
  for (const edge of part.pickableEdges) {
    edge.geometry.dispose();
  }
}
