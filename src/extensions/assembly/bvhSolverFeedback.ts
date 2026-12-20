import { DynamicBvhSpatialIndex } from './bvhSpatialIndex';
import type { BvhAabb } from './bvh';
import {
  buildOrientedBox,
  checkObbIntersection,
  type OrientedBoundingBox,
} from './collision';
import type { AssemblyComponent, AssemblyDocument } from './schema';

/**
 * Real-time vrstva detekce kolizí na bázi BVH stromu s přímým zápisem
 * anti-penetračních vazeb a separačních korekcí do vazebního solveru / sestavy.
 */

export interface AntiPenetrationConstraint {
  readonly id: string;
  readonly entityAId: string;
  readonly entityBId: string;
  readonly penetrationDepthMm: number;
  readonly contactNormal: readonly [number, number, number];
  /** Korekční posun aplikovaný na pohyblivou entitu proti průniku. */
  readonly correctionVectorMm: readonly [number, number, number];
  readonly lockedAxis: 'x' | 'y' | 'z';
  readonly message_cs: string;
}

export interface BvhSolverFeedbackReport {
  readonly hasCollisions: boolean;
  readonly broadPhaseCandidates: number;
  readonly antiPenetrationConstraints: readonly AntiPenetrationConstraint[];
  readonly maxPenetrationMm: number;
  readonly resolvedAssembly: AssemblyDocument;
}

function componentToBvhAabb(comp: AssemblyComponent, paddingMm: number): BvhAabb {
  const [cx, cy, cz] = comp.transform.position;
  const hx = comp.sectionWidthMm * 0.5 + paddingMm;
  const hy = comp.sectionHeightMm * 0.5 + paddingMm;
  const hz = comp.lengthMm * 0.5 + paddingMm;
  return {
    min: [cx - hx, cy - hy, cz - hz],
    max: [cx + hx, cy + hy, cz + hz],
  };
}

function makePairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function dominantAxis(normal: readonly [number, number, number]): 'x' | 'y' | 'z' {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (ax >= ay && ax >= az) return 'x';
  if (ay >= ax && ay >= az) return 'y';
  return 'z';
}

/**
 * Porovná obálky všech těles sestavy přes BVH strom (broad-phase) + OBB SAT (narrow-phase)
 * a výsledky propíše jako anti-penetrační omezení i opravené polohy komponent.
 */
export function runBvhCollisionFeedback(
  assembly: AssemblyDocument,
  options?: {
    readonly safetyMarginMm?: number;
    readonly fixedComponentIds?: ReadonlySet<string>;
    readonly allowedPairKeys?: ReadonlySet<string>;
    readonly applyCorrections?: boolean;
  },
): BvhSolverFeedbackReport {
  const margin = Math.max(0, options?.safetyMarginMm ?? 0);
  const fixedIds = options?.fixedComponentIds ?? new Set([assembly.rootComponentId]);
  const allowedPairs = options?.allowedPairKeys ?? new Set<string>();
  const applyCorrections = options?.applyCorrections ?? true;

  const bvh = new DynamicBvhSpatialIndex();
  const boxMap = new Map<string, OrientedBoundingBox>();

  for (const comp of assembly.components) {
    bvh.updateItem(comp.id, componentToBvhAabb(comp, margin));
    boxMap.set(
      comp.id,
      buildOrientedBox(comp.id, 'profile', comp.transform, {
        width: comp.sectionWidthMm + margin * 2,
        height: comp.sectionHeightMm + margin * 2,
        length: comp.lengthMm + margin * 2,
      }),
    );
  }
  bvh.rebuildIfDirty();

  const seenPairs = new Set<string>();
  const constraints: AntiPenetrationConstraint[] = [];
  const positionDeltas = new Map<string, [number, number, number]>();
  let broadPhaseCandidates = 0;
  let maxPenetrationMm = 0;

  for (const compA of assembly.components) {
    const aabbA = componentToBvhAabb(compA, margin);
    const hits = bvh.queryIntersections(aabbA, compA.id);

    for (const hit of hits) {
      const key = makePairKey(compA.id, hit.id);
      if (seenPairs.has(key) || allowedPairs.has(key)) continue;
      seenPairs.add(key);
      broadPhaseCandidates += 1;

      const boxA = boxMap.get(compA.id);
      const boxB = boxMap.get(hit.id);
      if (!boxA || !boxB) continue;

      const res = checkObbIntersection(boxA, boxB);
      if (!res.intersecting || res.depth <= 0.05) continue;

      maxPenetrationMm = Math.max(maxPenetrationMm, res.depth);
      const aFixed = fixedIds.has(compA.id);
      const bFixed = fixedIds.has(hit.id);
      const pushDepth = Math.round(res.depth * 100) / 100;
      const correctionVec: readonly [number, number, number] = [
        Math.round(res.normal[0] * pushDepth * 100) / 100,
        Math.round(res.normal[1] * pushDepth * 100) / 100,
        Math.round(res.normal[2] * pushDepth * 100) / 100,
      ];

      constraints.push({
        id: `antipen_${compA.id}_${hit.id}`,
        entityAId: compA.id,
        entityBId: hit.id,
        penetrationDepthMm: pushDepth,
        contactNormal: res.normal,
        correctionVectorMm: correctionVec,
        lockedAxis: dominantAxis(res.normal),
        message_cs: `BVH kolize "${compA.id}" ↔ "${hit.id}": průnik ${pushDepth.toFixed(2)} mm (propisováno do vazebního solveru).`,
      });

      if (applyCorrections && (!aFixed || !bFixed)) {
        const targetId = bFixed ? compA.id : hit.id;
        const sign = bFixed ? -1 : 1;
        const cur = positionDeltas.get(targetId) ?? [0, 0, 0];
        positionDeltas.set(targetId, [
          cur[0] + correctionVec[0] * sign,
          cur[1] + correctionVec[1] * sign,
          cur[2] + correctionVec[2] * sign,
        ]);
      }
    }
  }

  const resolvedAssembly: AssemblyDocument =
    applyCorrections && positionDeltas.size > 0
      ? {
          ...assembly,
          components: assembly.components.map((comp) => {
            const delta = positionDeltas.get(comp.id);
            if (!delta) return comp;
            return {
              ...comp,
              transform: {
                ...comp.transform,
                position: [
                  comp.transform.position[0] + delta[0],
                  comp.transform.position[1] + delta[1],
                  comp.transform.position[2] + delta[2],
                ],
              },
            };
          }),
        }
      : assembly;

  return {
    hasCollisions: constraints.length > 0,
    broadPhaseCandidates,
    antiPenetrationConstraints: constraints,
    maxPenetrationMm: Math.round(maxPenetrationMm * 100) / 100,
    resolvedAssembly,
  };
}
