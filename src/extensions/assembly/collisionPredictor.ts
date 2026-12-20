import {
  checkObbIntersection,
  type OrientedBoundingBox,
} from './collision';
import { DynamicBvhSpatialIndex } from './bvhSpatialIndex';
import type { BvhAabb } from './bvh';

/**
 * Predikce kolizních stavů před výpočtem trajektorií (Swept Broad-Phase BVH + OBB SAT).
 * Odfiltruje nedovolené průniky dříve, než se segmenty pohybu předají do generátoru drah/CNC.
 */

export interface TrajectoryCandidateSegment {
  readonly id: string;
  readonly movingEntityId: string;
  readonly startPosition: readonly [number, number, number];
  readonly endPosition: readonly [number, number, number];
  readonly halfExtents: readonly [number, number, number];
  readonly rotationDeg?: readonly [number, number, number];
  /** Počet vzorků podél segmentu pro detekci průniku (výchozí: 5). */
  readonly sweepSamples?: number;
}

export interface PredictedCollisionContact {
  readonly segmentId: string;
  readonly movingEntityId: string;
  readonly obstacleId: string;
  readonly sampleT: number;
  readonly penetrationDepthMm: number;
  readonly contactNormal: readonly [number, number, number];
  readonly reason_cs: string;
}

export interface CollisionPredictionOptions {
  /** Bezpečnostní vůle přidaná k obalovým tělesům (mm). */
  readonly safetyClearanceMm?: number;
  /** Dvojice ID, jejichž kontakt je úmyslný a ignoruje se (např. rohový spoj). */
  readonly allowedContactPairs?: ReadonlyArray<readonly [string, string]>;
}

export interface CollisionPredictionReport {
  readonly allowedSegments: readonly TrajectoryCandidateSegment[];
  readonly blockedSegments: readonly TrajectoryCandidateSegment[];
  readonly predictedContacts: readonly PredictedCollisionContact[];
  readonly filteredCount: number;
  readonly hasBlockedSegments: boolean;
  readonly diagnostics: readonly string[];
}

function makePairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function computeSweptAabb(
  start: readonly [number, number, number],
  end: readonly [number, number, number],
  halfExtents: readonly [number, number, number],
  clearanceMm: number,
): BvhAabb {
  const padX = Math.max(halfExtents[0], halfExtents[1], halfExtents[2]) + clearanceMm;
  return {
    min: [
      Math.min(start[0], end[0]) - padX,
      Math.min(start[1], end[1]) - padX,
      Math.min(start[2], end[2]) - padX,
    ],
    max: [
      Math.max(start[0], end[0]) + padX,
      Math.max(start[1], end[1]) + padX,
      Math.max(start[2], end[2]) + padX,
    ],
  };
}

function obstacleToAabb(obs: OrientedBoundingBox, clearanceMm: number): BvhAabb {
  const pad = Math.max(obs.halfExtents[0], obs.halfExtents[1], obs.halfExtents[2]) + clearanceMm;
  return {
    min: [obs.center[0] - pad, obs.center[1] - pad, obs.center[2] - pad],
    max: [obs.center[0] + pad, obs.center[1] + pad, obs.center[2] + pad],
  };
}

/**
 * Predikuje kolize pro navržené segmenty trajektorie a odfiltruje ty,
 * které by vedly k nedovolenému průniku s překážkami ve scéně.
 */
export function predictAndFilterTrajectoryCollisions(
  candidateSegments: readonly TrajectoryCandidateSegment[],
  obstacles: readonly OrientedBoundingBox[],
  options: CollisionPredictionOptions = {},
): CollisionPredictionReport {
  const clearance = Math.max(0, options.safetyClearanceMm ?? 1.5);
  const allowedKeys = new Set(
    (options.allowedContactPairs ?? []).map(([a, b]) => makePairKey(a, b)),
  );

  const bvh = new DynamicBvhSpatialIndex();
  const obstacleMap = new Map<string, OrientedBoundingBox>();
  for (const obs of obstacles) {
    obstacleMap.set(obs.id, obs);
    bvh.updateItem(obs.id, obstacleToAabb(obs, clearance));
  }
  bvh.rebuildIfDirty();

  const allowedSegments: TrajectoryCandidateSegment[] = [];
  const blockedSegments: TrajectoryCandidateSegment[] = [];
  const predictedContacts: PredictedCollisionContact[] = [];
  const diagnostics: string[] = [];

  for (const seg of candidateSegments) {
    const sweptAabb = computeSweptAabb(
      seg.startPosition,
      seg.endPosition,
      seg.halfExtents,
      clearance,
    );
    const broadPhaseHits = bvh.queryIntersections(sweptAabb, seg.movingEntityId);

    const samples = Math.max(2, seg.sweepSamples ?? 5);
    const rot: readonly [number, number, number] = seg.rotationDeg ?? [0, 0, 0];
    let segmentBlocked = false;

    for (const hit of broadPhaseHits) {
      if (allowedKeys.has(makePairKey(seg.movingEntityId, hit.id))) {
        continue;
      }
      const obstacle = obstacleMap.get(hit.id);
      if (!obstacle) continue;

      const paddedObstacle: OrientedBoundingBox = {
        ...obstacle,
        halfExtents: [
          obstacle.halfExtents[0] + clearance,
          obstacle.halfExtents[1] + clearance,
          obstacle.halfExtents[2] + clearance,
        ],
      };

      for (let i = 0; i < samples; i += 1) {
        const t = samples === 1 ? 0 : i / (samples - 1);
        const pos: readonly [number, number, number] = [
          seg.startPosition[0] + (seg.endPosition[0] - seg.startPosition[0]) * t,
          seg.startPosition[1] + (seg.endPosition[1] - seg.startPosition[1]) * t,
          seg.startPosition[2] + (seg.endPosition[2] - seg.startPosition[2]) * t,
        ];
        const movingBox: OrientedBoundingBox = {
          id: seg.movingEntityId,
          entityType: 'hardware',
          center: pos,
          halfExtents: seg.halfExtents,
          rotationDeg: rot,
        };

        const test = checkObbIntersection(movingBox, paddedObstacle);
        if (test.intersecting && test.depth > 0.01) {
          segmentBlocked = true;
          const contact: PredictedCollisionContact = {
            segmentId: seg.id,
            movingEntityId: seg.movingEntityId,
            obstacleId: obstacle.id,
            sampleT: Math.round(t * 1000) / 1000,
            penetrationDepthMm: Math.round(test.depth * 100) / 100,
            contactNormal: test.normal,
            reason_cs: `Segment "${seg.id}" odfiltrován: predikovaný průnik ${test.depth.toFixed(2)} mm s "${obstacle.id}" v kroku t=${t.toFixed(2)}.`,
          };
          predictedContacts.push(contact);
          diagnostics.push(contact.reason_cs);
          break;
        }
      }
    }

    if (segmentBlocked) {
      blockedSegments.push(seg);
    } else {
      allowedSegments.push(seg);
    }
  }

  diagnostics.unshift(
    `Predikce kolizí: povoleno ${allowedSegments.length}/${candidateSegments.length} segmentů, odfiltrováno ${blockedSegments.length}.`,
  );

  return {
    allowedSegments,
    blockedSegments,
    predictedContacts,
    filteredCount: blockedSegments.length,
    hasBlockedSegments: blockedSegments.length > 0,
    diagnostics,
  };
}
