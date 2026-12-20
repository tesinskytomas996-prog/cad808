/**
 * Bounding Volume Hierarchy (BVH) pro kontinuální a zrychlenou detekci kolizí O(log N).
 * Umožňuje rychlé prořezávání (pruning) prostoru a kontrolu průniků ještě před aplikací na model.
 */

export interface BvhAabb {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface BvhItem {
  readonly id: string;
  readonly aabb: BvhAabb;
}

export interface BvhNode {
  readonly aabb: BvhAabb;
  readonly left: BvhNode | null;
  readonly right: BvhNode | null;
  readonly item: BvhItem | null;
  readonly isLeaf: boolean;
}

function mergeAabbs(a: BvhAabb, b: BvhAabb): BvhAabb {
  return {
    min: [
      Math.min(a.min[0], b.min[0]),
      Math.min(a.min[1], b.min[1]),
      Math.min(a.min[2], b.min[2]),
    ],
    max: [
      Math.max(a.max[0], b.max[0]),
      Math.max(a.max[1], b.max[1]),
      Math.max(a.max[2], b.max[2]),
    ],
  };
}

export function testAabbOverlap(a: BvhAabb, b: BvhAabb): boolean {
  return (
    a.min[0] <= b.max[0] &&
    a.max[0] >= b.min[0] &&
    a.min[1] <= b.max[1] &&
    a.max[1] >= b.min[1] &&
    a.min[2] <= b.max[2] &&
    a.max[2] >= b.min[2]
  );
}

/**
 * Rekurzivní stavba BVH stromu dělením podél nejdelší osy.
 */
export function buildBvhTree(items: readonly BvhItem[]): BvhNode | null {
  if (items.length === 0) return null;

  if (items.length === 1) {
    const it = items[0]!;
    return {
      aabb: it.aabb,
      left: null,
      right: null,
      item: it,
      isLeaf: true,
    };
  }

  // Spočítáme společnou obálku pro výběr dělící osy
  let overall = items[0]!.aabb;
  for (let i = 1; i < items.length; i += 1) {
    overall = mergeAabbs(overall, items[i]!.aabb);
  }

  const dx = overall.max[0] - overall.min[0];
  const dy = overall.max[1] - overall.min[1];
  const dz = overall.max[2] - overall.min[2];

  let axis = 0;
  if (dy > dx && dy > dz) axis = 1;
  else if (dz > dx && dz > dy) axis = 2;

  // Seřazení podle středu na vybrané ose
  const sorted = [...items].sort((a, b) => {
    const centerA = (a.aabb.min[axis]! + a.aabb.max[axis]!) * 0.5;
    const centerB = (b.aabb.min[axis]! + b.aabb.max[axis]!) * 0.5;
    return centerA - centerB;
  });

  const mid = Math.floor(sorted.length / 2);
  const leftItems = sorted.slice(0, mid);
  const rightItems = sorted.slice(mid);

  const leftNode = buildBvhTree(leftItems);
  const rightNode = buildBvhTree(rightItems);

  const combinedAabb = leftNode && rightNode ? mergeAabbs(leftNode.aabb, rightNode.aabb) : overall;

  return {
    aabb: combinedAabb,
    left: leftNode,
    right: rightNode,
    item: null,
    isLeaf: false,
  };
}

/**
 * Rychlý dotaz do BVH stromu: nalezne všechny položky, které se překrývají se zadanou obálkou.
 */
export function queryBvhCollisions(
  node: BvhNode | null,
  targetAabb: BvhAabb,
  excludeId?: string,
): readonly BvhItem[] {
  if (!node) return [];
  if (!testAabbOverlap(node.aabb, targetAabb)) {
    return []; // Strom oříznut v O(1)
  }

  if (node.isLeaf && node.item) {
    if (excludeId && node.item.id === excludeId) return [];
    return [node.item];
  }

  const results: BvhItem[] = [];
  if (node.left) results.push(...queryBvhCollisions(node.left, targetAabb, excludeId));
  if (node.right) results.push(...queryBvhCollisions(node.right, targetAabb, excludeId));
  return results;
}

/**
 * Kontinuální detekce kolize (Swept AABB):
 * Spočítá rozšířenou obálku pohybu od startu do cíle a zkontroluje potenciální kolize v BVH.
 */
export function checkContinuousBvhCollision(
  tree: BvhNode | null,
  movingId: string,
  startAabb: BvhAabb,
  endAabb: BvhAabb,
): { readonly potentialCollisions: readonly BvhItem[]; readonly sweptAabb: BvhAabb } {
  const sweptAabb = mergeAabbs(startAabb, endAabb);
  const hits = queryBvhCollisions(tree, sweptAabb, movingId);
  return {
    potentialCollisions: hits,
    sweptAabb,
  };
}
