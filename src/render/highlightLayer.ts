import * as THREE from 'three';
import type { BuiltRenderPart } from './meshFactory';
import type { HighlightState } from './types';

function createOverlayGeometryForFace(
  part: BuiltRenderPart,
  faceId: string,
): THREE.BufferGeometry | null {
  const range = part.faceRanges.find((r) => r.faceId === faceId);
  if (!range) {
    return null;
  }

  const indexAttr = part.geometry.getIndex();
  const posAttr = part.geometry.getAttribute('position');
  const normAttr = part.geometry.getAttribute('normal');
  if (!indexAttr || !posAttr || !normAttr) {
    return null;
  }

  const slice = new Uint32Array(range.indexCount);
  for (let i = 0; i < range.indexCount; i += 1) {
    slice[i] = indexAttr.getX(range.indexOffset + i);
  }

  const overlay = new THREE.BufferGeometry();
  overlay.setAttribute('position', posAttr);
  overlay.setAttribute('normal', normAttr);
  overlay.setIndex(new THREE.BufferAttribute(slice, 1));
  return overlay;
}

/**
 * Zvýraznění vybrané/najeté plochy (modrý polygonOffset překryv)
 * i vybrané/najeté B-Rep hrany (výrazná oranžová křivka) bez mutace sdílených materiálů.
 */
export class HighlightLayer {
  readonly group = new THREE.Group();
  private readonly selectedFaceMaterial: THREE.MeshBasicMaterial;
  private readonly hoveredFaceMaterial: THREE.MeshBasicMaterial;
  private readonly selectedEdgeMaterial: THREE.LineBasicMaterial;
  private readonly hoveredEdgeMaterial: THREE.LineBasicMaterial;
  private readonly selectedBodyEdgeMaterial: THREE.LineBasicMaterial;
  private partsById = new Map<string, BuiltRenderPart>();

  constructor() {
    this.selectedFaceMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#2563eb'),
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    this.hoveredFaceMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#0284c7'),
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    this.selectedEdgeMaterial = new THREE.LineBasicMaterial({
      color: new THREE.Color('#ea580c'),
      depthTest: false,
    });

    this.hoveredEdgeMaterial = new THREE.LineBasicMaterial({
      color: new THREE.Color('#f59e0b'),
      depthTest: false,
    });

    this.selectedBodyEdgeMaterial = new THREE.LineBasicMaterial({
      color: new THREE.Color('#1d4ed8'),
      transparent: true,
      opacity: 0.72,
    });
  }

  setParts(parts: readonly BuiltRenderPart[]): void {
    this.partsById.clear();
    for (const part of parts) {
      this.partsById.set(part.partId, part);
    }
    this.clear();
  }

  apply(state: HighlightState): void {
    this.clear();

    if (state.selectedPartId) {
      const part = this.partsById.get(state.selectedPartId);
      if (part) {
        const edgeOutline = new THREE.LineSegments(
          part.edgeLines.geometry,
          this.selectedBodyEdgeMaterial,
        );
        edgeOutline.renderOrder = 2;
        this.group.add(edgeOutline);

        if (state.selectedFaceId) {
          const faceGeo = createOverlayGeometryForFace(part, state.selectedFaceId);
          if (faceGeo) {
            const overlay = new THREE.Mesh(faceGeo, this.selectedFaceMaterial);
            overlay.renderOrder = 3;
            this.group.add(overlay);
          }
        }

        if (state.selectedEdgeId) {
          const edgeObj = part.pickableEdges.find((e) => e.edgeId === state.selectedEdgeId);
          if (edgeObj) {
            const line = new THREE.Line(edgeObj.geometry, this.selectedEdgeMaterial);
            line.renderOrder = 5;
            this.group.add(line);
          }
        }
      }
    }

    if (state.hoveredPartId) {
      const part = this.partsById.get(state.hoveredPartId);
      if (part) {
        if (state.hoveredEdgeId && state.hoveredEdgeId !== state.selectedEdgeId) {
          const edgeObj = part.pickableEdges.find((e) => e.edgeId === state.hoveredEdgeId);
          if (edgeObj) {
            const line = new THREE.Line(edgeObj.geometry, this.hoveredEdgeMaterial);
            line.renderOrder = 4;
            this.group.add(line);
          }
        } else if (state.hoveredFaceId && state.hoveredFaceId !== state.selectedFaceId) {
          const faceGeo = createOverlayGeometryForFace(part, state.hoveredFaceId);
          if (faceGeo) {
            const overlay = new THREE.Mesh(faceGeo, this.hoveredFaceMaterial);
            overlay.renderOrder = 2;
            this.group.add(overlay);
          }
        }
      }
    }
  }

  clear(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      if (!child) break;
      this.group.remove(child);
      if (child instanceof THREE.Mesh) {
        // Sdílené position/normal atributy patří tělesu, uvolníme jen geometrii překryvu plochy
        child.geometry.dispose();
      }
    }
  }

  dispose(): void {
    this.clear();
    this.selectedFaceMaterial.dispose();
    this.hoveredFaceMaterial.dispose();
    this.selectedEdgeMaterial.dispose();
    this.hoveredEdgeMaterial.dispose();
    this.selectedBodyEdgeMaterial.dispose();
  }
}
