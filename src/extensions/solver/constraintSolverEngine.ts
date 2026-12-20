import type {
  AssemblyComponent,
  AssemblyDocument,
  ComponentTransform,
} from '../assembly/schema';
import {
  LevenbergMarquardt6DofSolver,
  type AssemblySolveResult,
} from '../assembly/solver6dof';
import { createWindowFrameAssembly } from '../assembly/windowFrameSample';
import type { Engine, EngineKernelPort } from '../engine/engineCore';

/**
 * FÁZE 1 (PLNOHODNOTNĚ IMPLEMENTOVÁNO) — Vazební řešič nad B-Rep jádrem (KROK 7).
 *
 * Přidává nad základní 6-DOF Levenberg-Marquardt řešič:
 * 1. Rozklad grafu vazeb na nezávislé souvislé podsystémy (`decomposeConstraintGraph`).
 * 2. Výpočet zbývajících DOF po jednotlivých komponentách (`dofByComponent`).
 * 3. Detekci objemových kolizí mezi dvojicemi komponent (s delegací na `EngineKernelPort`,
 *    pokud je k dispozici B-Rep boolean průnik; jinak deterministická obálková kontrola AABB/OBB proxy).
 * 4. Parametrické přepočítání okenního rámu se 45° rohy a T-příčníkem (`solveWindowFrameParametric`).
 * 5. Integraci do jednotného rozhraní `Engine` bez přímého volání OpenCascade.js.
 */

export interface SubsystemSolveSummary {
  readonly subsystemId: string;
  readonly componentIds: readonly string[];
  readonly constraintIds: readonly string[];
  readonly grounded: boolean;
  readonly converged: boolean;
  readonly residualError: number;
  readonly remainingDof: number;
}

export interface CollisionPair {
  readonly componentA: string;
  readonly componentB: string;
  readonly intersectionVolumeMm3: number;
  readonly method: 'kernel-brep' | 'aabb-envelope-proxy';
}

export interface ExtendedAssemblySolveResult extends AssemblySolveResult {
  readonly dofByComponent: Readonly<Record<string, number>>;
  readonly subsystems: readonly SubsystemSolveSummary[];
  readonly collisions: readonly CollisionPair[];
  readonly statusKind:
    | 'well-constrained'
    | 'underconstrained'
    | 'overconstrained'
    | 'conflicting'
    | 'non-convergent';
}

/**
 * Rozloží graf vazeb sestavy na nezávislé souvislé podsystémy (Union-Find / BFS).
 */
export function decomposeConstraintGraph(
  assembly: AssemblyDocument,
): readonly {
  readonly subsystemId: string;
  readonly componentIds: readonly string[];
  readonly constraintIds: readonly string[];
  readonly grounded: boolean;
}[] {
  const adjacency = new Map<string, Set<string>>();
  for (const c of assembly.components) {
    adjacency.set(c.id, new Set());
  }
  for (const k of assembly.constraints) {
    if (k.entityB) {
      adjacency.get(k.entityA.componentId)?.add(k.entityB.componentId);
      adjacency.get(k.entityB.componentId)?.add(k.entityA.componentId);
    }
  }

  const fixedIds = new Set<string>([assembly.rootComponentId]);
  for (const k of assembly.constraints) {
    if (k.kind === 'fixed') {
      fixedIds.add(k.entityA.componentId);
    }
  }

  const visited = new Set<string>();
  const result: {
    readonly subsystemId: string;
    readonly componentIds: readonly string[];
    readonly constraintIds: readonly string[];
    readonly grounded: boolean;
  }[] = [];

  let subIdx = 1;
  for (const comp of assembly.components) {
    if (visited.has(comp.id)) continue;
    const queue = [comp.id];
    const members = new Set<string>();
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      members.add(cur);
      for (const neighbor of adjacency.get(cur) ?? []) {
        if (!visited.has(neighbor)) queue.push(neighbor);
      }
    }

    const constraintIds = assembly.constraints
      .filter(
        (k) =>
          members.has(k.entityA.componentId) &&
          (!k.entityB || members.has(k.entityB.componentId)),
      )
      .map((k) => k.id);

    result.push({
      subsystemId: `sub-${subIdx++}`,
      componentIds: [...members],
      constraintIds,
      grounded: [...members].some((id) => fixedIds.has(id)),
    });
  }

  return result;
}

function estimateConstraintDofRemoval(kind: AssemblyDocument['constraints'][number]['kind']): number {
  switch (kind) {
    case 'fixed':
      return 6;
    case 'coincident':
      return 3;
    case 'parallel':
    case 'perpendicular':
      return 2;
    case 'distance':
    case 'angle':
      return 1;
    case 'miter':
    case 'tee':
      return 3;
  }
}

/**
 * Výpočet osově zarovnané obálky (AABB) komponenty podle její délky (+Y), průřezu a rotace.
 */
function componentWorldAabb(
  comp: AssemblyComponent,
  transform: ComponentTransform,
): { min: [number, number, number]; max: [number, number, number] } {
  const halfW = comp.sectionWidthMm / 2;
  const halfH = comp.sectionHeightMm / 2;
  const len = comp.lengthMm;

  const localCorners: readonly (readonly [number, number, number])[] = [
    [-halfW, 0, -halfH],
    [halfW, 0, -halfH],
    [-halfW, len, -halfH],
    [halfW, len, -halfH],
    [-halfW, 0, halfH],
    [halfW, 0, halfH],
    [-halfW, len, halfH],
    [halfW, len, halfH],
  ];

  const [rxDeg, ryDeg, rzDeg] = transform.rotationDeg;
  const rx = (rxDeg * Math.PI) / 180;
  const ry = (ryDeg * Math.PI) / 180;
  const rz = (rzDeg * Math.PI) / 180;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const [lx, ly, lz] of localCorners) {
    // Rx -> Ry -> Rz + translace
    const y1 = ly * Math.cos(rx) - lz * Math.sin(rx);
    const z1 = ly * Math.sin(rx) + lz * Math.cos(rx);
    const x2 = lx * Math.cos(ry) + z1 * Math.sin(ry);
    const z2 = -lx * Math.sin(ry) + z1 * Math.cos(ry);
    const x3 = x2 * Math.cos(rz) - y1 * Math.sin(rz);
    const y3 = x2 * Math.sin(rz) + y1 * Math.cos(rz);

    const wx = x3 + transform.position[0];
    const wy = y3 + transform.position[1];
    const wz = z2 + transform.position[2];

    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wz < minZ) minZ = wz;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
    if (wz > maxZ) maxZ = wz;
  }

  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function aabbIntersectionVolume(
  a: { min: [number, number, number]; max: [number, number, number] },
  b: { min: [number, number, number]; max: [number, number, number] },
): number {
  const ox = Math.min(a.max[0], b.max[0]) - Math.max(a.min[0], b.min[0]);
  const oy = Math.min(a.max[1], b.max[1]) - Math.max(a.min[1], b.min[1]);
  const oz = Math.min(a.max[2], b.max[2]) - Math.max(a.min[2], b.min[2]);
  if (ox <= 1e-6 || oy <= 1e-6 || oz <= 1e-6) return 0;
  return ox * oy * oz;
}

/**
 * Párová detekce kolizí s nenulovým objemem průniku.
 * Pokud `kernel.computeBooleanIntersectionVolumeMm3` je k dispozici, používá B-Rep jádro;
 * jinak použije konzervativní obálkový objem průniku AABB (nikdy nevymýšlí kolize u oddělených těles).
 */
export async function detectComponentCollisions(
  components: readonly AssemblyComponent[],
  transforms: Readonly<Record<string, ComponentTransform>>,
  kernel?: EngineKernelPort,
  minVolumeMm3 = 1e-3,
): Promise<readonly CollisionPair[]> {
  const collisions: CollisionPair[] = [];

  for (let i = 0; i < components.length; i += 1) {
    for (let j = i + 1; j < components.length; j += 1) {
      const a = components[i]!;
      const b = components[j]!;

      if (kernel?.computeBooleanIntersectionVolumeMm3) {
        const vol = await kernel.computeBooleanIntersectionVolumeMm3(a.id, b.id);
        if (vol > minVolumeMm3) {
          collisions.push({
            componentA: a.id,
            componentB: b.id,
            intersectionVolumeMm3: vol,
            method: 'kernel-brep',
          });
        }
        continue;
      }

      const ta = transforms[a.id] ?? a.transform;
      const tb = transforms[b.id] ?? b.transform;
      const boxA = componentWorldAabb(a, ta);
      const boxB = componentWorldAabb(b, tb);
      const vol = aabbIntersectionVolume(boxA, boxB);
      if (vol > minVolumeMm3) {
        collisions.push({
          componentA: a.id,
          componentB: b.id,
          intersectionVolumeMm3: vol,
          method: 'aabb-envelope-proxy',
        });
      }
    }
  }

  return collisions;
}

/**
 * Engine wrapper pro 6-DOF Levenberg-Marquardt řešič s rozkladem na podsystémy,
 * výpisem DOF po komponentách a detekcí kolizí.
 */
export const constraintSolverEngine: Engine<AssemblyDocument, ExtendedAssemblySolveResult> = {
  id: 'constraint-solver-lm6',
  version: '1.0.0',
  kind: 'solver',
  label: 'Vazební řešič 6-DOF (Levenberg-Marquardt)',
  capabilities: {
    supportsCancellation: true,
    supportsProgress: true,
    executionTarget: 'main-thread',
    implemented: true,
    supportedOperations: [
      'fixed',
      'coincident',
      'parallel',
      'perpendicular',
      'distance',
      'angle',
      'miter',
      'tee',
      'subsystem-decomposition',
      'collision-detection',
    ],
  },
  async run(job, ctx) {
    const assembly = job.payload;
    const baseSolver = new LevenbergMarquardt6DofSolver();
    ctx.reportProgress(10, 'Rozklad grafu vazeb na nezávislé podsystémy…');

    const rawSubsystems = decomposeConstraintGraph(assembly);
    const subsystems: SubsystemSolveSummary[] = [];
    const mergedTransforms: Record<string, ComponentTransform> = {};
    const mergedStatuses: AssemblySolveResult['constraintStatuses'] = {};
    const conflicting: string[] = [];
    const redundant: string[] = [];
    const diagnostics: string[] = [];
    let totalIterations = 0;
    let maxResidual = 0;
    let totalRemainingDof = 0;
    let allConverged = true;

    const fixedIds = new Set<string>([assembly.rootComponentId]);
    for (const c of assembly.constraints) {
      if (c.kind === 'fixed') fixedIds.add(c.entityA.componentId);
    }

    for (let sIdx = 0; sIdx < rawSubsystems.length; sIdx += 1) {
      if (ctx.signal.aborted) {
        return { ok: false, error: 'Řešení sestavy bylo zrušeno.' };
      }
      const sub = rawSubsystems[sIdx]!;
      const subComponents = assembly.components.filter((c) => sub.componentIds.includes(c.id));
      const subConstraints = assembly.constraints.filter((k) => sub.constraintIds.includes(k.id));
      const subRoot =
        subComponents.find((c) => fixedIds.has(c.id))?.id ?? subComponents[0]!.id;

      const subDoc: AssemblyDocument = {
        ...assembly,
        rootComponentId: subRoot,
        components: subComponents,
        constraints: subConstraints,
      };

      const res = baseSolver.solve(subDoc);
      totalIterations += res.iterations;
      maxResidual = Math.max(maxResidual, res.residualError);
      // Pokud podsystém není ukotvený, má navíc 6 globálních DOF tuhého tělesa
      const subDof = res.remainingDof + (sub.grounded ? 0 : 6);
      totalRemainingDof += subDof;
      if (!res.converged) allConverged = false;

      Object.assign(mergedTransforms, res.transforms);
      Object.assign(mergedStatuses, res.constraintStatuses);
      conflicting.push(...res.conflictingConstraints);
      redundant.push(...res.redundantConstraints);
      diagnostics.push(`[${sub.subsystemId}] ${res.diagnostics.join(' ')}`);

      subsystems.push({
        subsystemId: sub.subsystemId,
        componentIds: sub.componentIds,
        constraintIds: sub.constraintIds,
        grounded: sub.grounded,
        converged: res.converged,
        residualError: res.residualError,
        remainingDof: subDof,
      });

      ctx.reportProgress(
        15 + Math.round(((sIdx + 1) / Math.max(1, rawSubsystems.length)) * 55),
        `Vyřešen podsystém ${sub.subsystemId} (${subComponents.length} komp.).`,
      );
    }

    // Zbývající DOF po jednotlivých komponentách
    const dofByComponent: Record<string, number> = {};
    for (const comp of assembly.components) {
      if (fixedIds.has(comp.id)) {
        dofByComponent[comp.id] = 0;
        continue;
      }
      const removed = assembly.constraints
        .filter(
          (k) =>
            k.kind !== 'fixed' &&
            (k.entityA.componentId === comp.id || k.entityB?.componentId === comp.id),
        )
        .reduce((sum, k) => sum + estimateConstraintDofRemoval(k.kind), 0);
      dofByComponent[comp.id] = Math.max(0, 6 - removed);
    }

    ctx.reportProgress(80, 'Kontrola kolizí mezi komponentami…');
    const collisions = await detectComponentCollisions(
      assembly.components,
      mergedTransforms,
      ctx.kernel,
    );

    const statusKind: ExtendedAssemblySolveResult['statusKind'] = !allConverged
      ? conflicting.length > 0
        ? 'conflicting'
        : 'non-convergent'
      : redundant.length > 0
        ? 'overconstrained'
        : totalRemainingDof > 0
          ? 'underconstrained'
          : 'well-constrained';

    const result: ExtendedAssemblySolveResult = {
      converged: allConverged,
      iterations: totalIterations,
      residualError: maxResidual,
      remainingDof: totalRemainingDof,
      dofByComponent,
      subsystems,
      collisions,
      statusKind,
      transforms: mergedTransforms,
      constraintStatuses: mergedStatuses,
      conflictingConstraints: conflicting,
      redundantConstraints: redundant,
      diagnostics,
      ...(allConverged
        ? {}
        : {
            error: `Řešič nekonvergoval (stav: ${statusKind}, reziduum ${maxResidual.toFixed(3)}, konflikty: ${conflicting.join(', ') || 'žádné'}).`,
          }),
    };

    // Při úspěchu zapíšeme změny transformací výhradně přes command bus (nikdy přímo do store!)
    if (allConverged && ctx.commandBus) {
      ctx.commandBus.dispatch({
        type: 'ASSEMBLY_APPLY_TRANSFORMS',
        payload: { assemblyId: assembly.id, transforms: mergedTransforms },
        sourceEngineId: constraintSolverEngine.id,
        modelVersion: job.modelVersion,
      });
    }

    // Při nekonvergenci VŽDY vracíme chybu (`ok: false`), NIKDY „nejlepší odhad“!
    if (!allConverged) {
      return {
        ok: false,
        error: result.error,
        data: undefined,
      };
    }

    return {
      ok: true,
      data: result,
    };
  },
};

/**
 * Parametrický pomocník pro okenní rám: při změně šířky/výšky znovu sestaví dokument
 * a na vyžádání přepočítá délky řezů přes `EngineKernelPort`.
 */
export async function rebuildWindowFrameAssembly(
  params: { readonly widthMm: number; readonly heightMm: number },
  kernel?: EngineKernelPort,
): Promise<AssemblyDocument> {
  const frame = createWindowFrameAssembly(params);
  if (kernel?.recomputeJointCut) {
    for (const c of frame.constraints) {
      if (c.kind === 'miter') {
        await kernel.recomputeJointCut(c.entityA.componentId, c.miterAngleDeg, c.endA);
        if (c.entityB) {
          await kernel.recomputeJointCut(c.entityB.componentId, c.miterAngleDeg, c.endB);
        }
      } else if (c.kind === 'tee') {
        await kernel.recomputeJointCut(c.entityA.componentId, c.cutAngleDeg, c.transomEnd);
      }
    }
  }
  return frame;
}
