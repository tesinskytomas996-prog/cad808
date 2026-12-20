import * as THREE from 'three';
import type { FaceMeshRange } from '../kernel/meshTypes';
import type { BuiltRenderPart } from './meshFactory';
import type { PickResult, SelectionMode } from './types';

const _ndc = new THREE.Vector2();

function findFaceForTriangle(
  faceRanges: readonly FaceMeshRange[],
  triangleIndex: number,
): FaceMeshRange | null {
  const targetIndexOffset = triangleIndex * 3;
  let low = 0;
  let high = faceRanges.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = faceRanges[mid];
    if (!range) break;

    if (targetIndexOffset < range.indexOffset) {
      high = mid - 1;
    } else if (targetIndexOffset >= range.indexOffset + range.indexCount) {
      low = mid + 1;
    } else {
      return range;
    }
  }
  return null;
}

/**
 * Raycasting nad vykreslenými tělesy podporující výběr B-Rep ploch i hran.
 */
export class ScenePicker {
  private readonly raycaster = new THREE.Raycaster();
  private readonly partsById = new Map<string, BuiltRenderPart>();
  private meshes: THREE.Mesh[] = [];
  private edgeLines: THREE.Line[] = [];

  setParts(parts: readonly BuiltRenderPart[]): void {
    this.partsById.clear();
    this.meshes = [];
    this.edgeLines = [];
    for (const part of parts) {
      this.partsById.set(part.partId, part);
      this.meshes.push(part.mesh);
      for (const edge of part.pickableEdges) {
        this.edgeLines.push(edge.line);
      }
    }
  }

  pickAtClientPoint(
    clientX: number,
    clientY: number,
    domElement: HTMLElement,
    camera: THREE.Camera,
    mode: SelectionMode = 'auto',
  ): PickResult | null {
    if (this.meshes.length === 0) {
      return null;
    }

    const rect = domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }

    _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(_ndc, camera);
    this.raycaster.params.Line.threshold = mode === 'edge' ? 2.4 : 1.4;

    if (mode === 'edge' || mode === 'auto') {
      const edgeHits = this.edgeLines.length > 0
        ? this.raycaster.intersectObjects(this.edgeLines, false)
        : [];
      const firstEdge = edgeHits[0];

      if (firstEdge) {
        const partId = String(firstEdge.object.userData.partId ?? '');
        const edgeId = String(firstEdge.object.userData.edgeId ?? '');
        const semanticId = firstEdge.object.userData.semanticId as string | undefined;
        const part = this.partsById.get(partId);
        if (part) {
          // V režimu 'auto' zkontrolujeme, zda hrana není skrytá daleko za přední plochou
          const faceHits = this.raycaster.intersectObjects(this.meshes, false);
          const firstFace = faceHits[0];
          const edgeVisible = !firstFace || firstEdge.distance <= firstFace.distance + 2.2;
          if (mode === 'edge' || edgeVisible) {
            return {
              kind: 'edge',
              partId: part.partId,
              partName: part.partName,
              faceId: null,
              edgeId,
              semanticId,
              worldPoint: [firstEdge.point.x, firstEdge.point.y, firstEdge.point.z],
            };
          }
        }
      }

      if (mode === 'edge') {
        return null;
      }
    }

    const hits = this.raycaster.intersectObjects(this.meshes, false);
    const first = hits[0];
    if (!first) {
      return null;
    }

    const partId = String(first.object.userData.partId ?? '');
    const part = this.partsById.get(partId);
    if (!part) {
      return null;
    }

    const triangleIndex = first.faceIndex ?? 0;
    const faceRange = findFaceForTriangle(part.faceRanges, triangleIndex);
    const faceId = faceRange?.faceId ?? `${partId}:face:0`;

    return {
      kind: 'face',
      partId: part.partId,
      partName: part.partName,
      faceId,
      edgeId: null,
      semanticId: faceRange?.semanticId,
      triangleIndex,
      worldPoint: [first.point.x, first.point.y, first.point.z],
    };
  }
}
