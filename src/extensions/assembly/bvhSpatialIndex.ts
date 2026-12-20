import {
  buildBvhTree,
  queryBvhCollisions,
  type BvhAabb,
  type BvhItem,
  type BvhNode,
} from './bvh';

/**
 * Dynamický prostorový index BVH s podporou průběžné aktualizace při pohybu komponent
 * a akcelerace paprskových dotazů (raycasting) pro interaktivní 3D gizma.
 */

export interface RaycastHit {
  readonly entityId: string;
  readonly distance: number;
  readonly point: readonly [number, number, number];
}

/**
 * Průsečík paprsku s AABB pomocí algoritmu slabů (Kay-Kajiya).
 */
export function intersectRayAabb(
  rayOrigin: readonly [number, number, number],
  rayDir: readonly [number, number, number],
  aabb: BvhAabb,
  maxDist = 1e6,
): { readonly hit: boolean; readonly distance: number } {
  let tmin = 0;
  let tmax = maxDist;

  for (let i = 0; i < 3; i += 1) {
    const o = rayOrigin[i]!;
    const d = rayDir[i]!;
    const min = aabb.min[i]!;
    const max = aabb.max[i]!;

    if (Math.abs(d) < 1e-8) {
      if (o < min || o > max) return { hit: false, distance: -1 };
    } else {
      const invD = 1 / d;
      let t1 = (min - o) * invD;
      let t2 = (max - o) * invD;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return { hit: false, distance: -1 };
    }
  }

  return { hit: true, distance: tmin >= 0 ? tmin : tmax };
}

/**
 * Rekurzivní raycasting do BVH stromu.
 */
export function raycastBvhTree(
  node: BvhNode | null,
  rayOrigin: readonly [number, number, number],
  rayDir: readonly [number, number, number],
  maxDist = 1e6,
): readonly RaycastHit[] {
  if (!node) return [];

  const test = intersectRayAabb(rayOrigin, rayDir, node.aabb, maxDist);
  if (!test.hit || test.distance > maxDist) {
    return [];
  }

  if (node.isLeaf && node.item) {
    const hitPoint: [number, number, number] = [
      rayOrigin[0] + rayDir[0] * test.distance,
      rayOrigin[1] + rayDir[1] * test.distance,
      rayOrigin[2] + rayDir[2] * test.distance,
    ];
    return [
      {
        entityId: node.item.id,
        distance: test.distance,
        point: hitPoint,
      },
    ];
  }

  const hits: RaycastHit[] = [];
  if (node.left) hits.push(...raycastBvhTree(node.left, rayOrigin, rayDir, maxDist));
  if (node.right) hits.push(...raycastBvhTree(node.right, rayOrigin, rayDir, maxDist));

  return hits.sort((a, b) => a.distance - b.distance);
}

/**
 * Dynamický manažer prostorového indexu BVH pro celou sestavu.
 * Průběžně udržuje a inkrementálně aktualizuje prostorový strom při každém pohybu komponent.
 */
export class DynamicBvhSpatialIndex {
  private itemsMap = new Map<string, BvhItem>();
  private rootNode: BvhNode | null = null;
  private isDirty = true;

  updateItem(id: string, aabb: BvhAabb): void {
    const existing = this.itemsMap.get(id);
    if (
      !existing ||
      existing.aabb.min[0] !== aabb.min[0] ||
      existing.aabb.min[1] !== aabb.min[1] ||
      existing.aabb.min[2] !== aabb.min[2] ||
      existing.aabb.max[0] !== aabb.max[0] ||
      existing.aabb.max[1] !== aabb.max[1] ||
      existing.aabb.max[2] !== aabb.max[2]
    ) {
      this.itemsMap.set(id, { id, aabb });
      this.isDirty = true;
    }
  }

  removeItem(id: string): void {
    if (this.itemsMap.delete(id)) {
      this.isDirty = true;
    }
  }

  /**
   * Nahradí veškeré položky v BVH novou sadou (odstraní osirotělé uzly) a ihned přestaví strom.
   */
  replaceAll(items: readonly BvhItem[]): void {
    this.itemsMap.clear();
    for (const item of items) {
      this.itemsMap.set(item.id, item);
    }
    this.rootNode = buildBvhTree(Array.from(this.itemsMap.values()));
    this.isDirty = false;
  }

  getIsDirty(): boolean {
    return this.isDirty;
  }

  getItemCount(): number {
    return this.itemsMap.size;
  }

  clearDirty(): void {
    this.isDirty = false;
  }

  rebuildIfDirty(): void {
    if (!this.isDirty) return;
    this.rootNode = buildBvhTree(Array.from(this.itemsMap.values()));
    this.isDirty = false;
  }

  queryIntersections(targetAabb: BvhAabb, excludeId?: string): readonly BvhItem[] {
    this.rebuildIfDirty();
    return queryBvhCollisions(this.rootNode, targetAabb, excludeId);
  }

  raycast(
    rayOrigin: readonly [number, number, number],
    rayDir: readonly [number, number, number],
    maxDist = 1e6,
  ): readonly RaycastHit[] {
    this.rebuildIfDirty();
    return raycastBvhTree(this.rootNode, rayOrigin, rayDir, maxDist);
  }

  getRootNode(): BvhNode | null {
    this.rebuildIfDirty();
    return this.rootNode;
  }
}
