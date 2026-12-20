import {
  buildBvhTree,
  testAabbOverlap,
  type BvhAabb,
  type BvhNode,
} from '../assembly/bvh';
import type {
  FiveAxisCncOperationContract,
  FiveAxisMiterTrajectoryPoint,
} from './fiveAxisNcContract';

/**
 * Exportní modul a postprocesor pro 5-osé CNC obráběcí stroje.
 * Převádí dráhy nástroje ověřené proti BVH stromu překážek/obálek
 * na dialektově specifický G-kód pro vybraný řídicí systém
 * včetně kompenzace rádiusu frézy, opotřebení a tloušťky laku.
 */

export type CncControllerDialect =
  | 'fanuc_31i'
  | 'siemens_840d'
  | 'heidenhain_tnc640'
  | 'iso_generic';

export type CutterRadiusCompMode =
  | 'controller_g41'
  | 'controller_g42'
  | 'geometric_preoffset';

export interface PostProcessorToolSpec {
  readonly toolNumber: number;
  readonly lengthOffsetRegister: number; // H
  readonly radiusOffsetRegister: number; // D
  readonly toolRadiusMm: number;
  readonly toolWearMm?: number;
  readonly spindleRpm: number;
  readonly compMode: CutterRadiusCompMode;
}

export interface BvhProtectedZone {
  readonly id: string;
  readonly kind: 'clamp' | 'fixture' | 'adjacent_profile';
  readonly aabb: BvhAabb;
}

export interface FiveAxisPostProcessInput {
  readonly programNumber?: number;
  readonly dialect: CncControllerDialect;
  readonly operation: FiveAxisCncOperationContract;
  readonly tool: PostProcessorToolSpec;
  /** BVH překážky / chráněné zóny (upínky, přípravky, sousední profily). */
  readonly bvhObstacles?: readonly BvhProtectedZone[];
  /** Volitelný existující BVH strom sestavy pro zrychlený dotaz. */
  readonly existingBvhRoot?: BvhNode | null;
  readonly safetyClearanceMm?: number;
}

export interface PostProcessedWaypoint {
  readonly stepIndex: number;
  readonly phase: FiveAxisMiterTrajectoryPoint['phase'];
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
  readonly aDeg: number;
  readonly cDeg: number;
  readonly feedMmMin: number;
  readonly adjustedForBvhClearance: boolean;
}

export interface BvhPostCheckViolation {
  readonly stepIndex: number;
  readonly obstacleId: string;
  readonly obstacleKind: BvhProtectedZone['kind'];
  readonly message_cs: string;
}

export interface PostProcessedNcOutput {
  readonly dialect: CncControllerDialect;
  readonly compMode: CutterRadiusCompMode;
  readonly operationId: string;
  readonly profileCode: string;
  readonly effectiveRadiusCompMm: number;
  readonly safe: boolean;
  readonly bvhCheckedObstacles: number;
  readonly autoLiftedStepCount: number;
  readonly violations: readonly BvhPostCheckViolation[];
  readonly waypoints: readonly PostProcessedWaypoint[];
  readonly ncProgram: string;
  readonly lineCount: number;
  readonly fileExtension: '.nc' | '.mpf' | '.h';
  readonly notice_cs: string;
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function queryBvhNode(node: BvhNode | null, query: BvhAabb, hits: string[]): void {
  if (!node || !testAabbOverlap(node.aabb, query)) {
    return;
  }
  if (node.isLeaf && node.item) {
    hits.push(node.item.id);
    return;
  }
  queryBvhNode(node.left, query, hits);
  queryBvhNode(node.right, query, hits);
}

function pointSweepBox(
  pt: readonly [number, number, number],
  inflateMm: number,
): BvhAabb {
  return {
    min: [pt[0] - inflateMm, pt[1] - inflateMm, pt[2] - inflateMm],
    max: [pt[0] + inflateMm, pt[1] + inflateMm, pt[2] + inflateMm],
  };
}

/**
 * Spočítá kolmý posun XY pro geometrickou předkompenzaci rádiusu frézy + opotřebení.
 */
function computeGeometricRadiusOffset(
  waypoints: readonly FiveAxisMiterTrajectoryPoint[],
  index: number,
  offsetMm: number,
): { readonly dx: number; readonly dy: number } {
  if (Math.abs(offsetMm) < 1e-9 || waypoints.length < 2) {
    return { dx: 0, dy: 0 };
  }
  const curr = waypoints[index]!;
  const prev = waypoints[Math.max(0, index - 1)]!;
  const next = waypoints[Math.min(waypoints.length - 1, index + 1)]!;
  let tx = next.xMm - prev.xMm;
  let ty = next.yMm - prev.yMm;
  if (Math.hypot(tx, ty) < 1e-6) {
    tx = curr.xMm - prev.xMm;
    ty = curr.yMm - prev.yMm;
  }
  const len = Math.hypot(tx, ty);
  if (len < 1e-6) {
    return { dx: 0, dy: offsetMm };
  }
  // Normála vlevo od směru pohybu (konvence G41)
  const nx = -ty / len;
  const ny = tx / len;
  return { dx: r3(nx * offsetMm), dy: r3(ny * offsetMm) };
}

/**
 * Postprocesor pro 5-osé CNC stroje:
 * 1. Ověří dráhu proti BVH stromu překážek (přípravky/upínky zvedne na safeZ,
 *    kolizi řezného segmentu se sousedním tělesem zablokuje).
 * 2. Aplikuje kompenzaci rádiusu frézy (`G41`/`G42` nebo `geometric_preoffset`).
 * 3. Vygeneruje NC kód pro konkrétní kontrolér (`fanuc_31i`, `siemens_840d`,
 *    `heidenhain_tnc640`, `iso_generic`).
 */
export function postProcessFiveAxisOperationFromBvh(
  input: FiveAxisPostProcessInput,
): PostProcessedNcOutput {
  const { operation, tool, dialect } = input;
  const clearance = Math.max(0, input.safetyClearanceMm ?? 2);
  const effectiveRadiusCompMm = r3(
    Math.max(0, tool.toolRadiusMm) + Math.max(0, tool.toolWearMm ?? 0),
  );
  const inflate = effectiveRadiusCompMm + clearance;

  const obstacles = input.bvhObstacles ?? [];
  const obstacleMap = new Map(obstacles.map((o) => [o.id, o]));
  const bvhRoot =
    input.existingBvhRoot !== undefined
      ? input.existingBvhRoot
      : buildBvhTree(obstacles.map((o) => ({ id: o.id, aabb: o.aabb })));

  const violations: BvhPostCheckViolation[] = [];
  const processed: PostProcessedWaypoint[] = [];
  let autoLiftedStepCount = 0;

  for (let i = 0; i < operation.trajectory.length; i += 1) {
    const step = operation.trajectory[i]!;
    const offset =
      tool.compMode === 'geometric_preoffset'
        ? computeGeometricRadiusOffset(operation.trajectory, i, effectiveRadiusCompMm)
        : { dx: 0, dy: 0 };

    const wx = r3(step.xMm + offset.dx);
    const wy = r3(step.yMm + offset.dy);
    let wz = r3(step.zMm);
    let adjustedForBvhClearance = false;

    const hitIds: string[] = [];
    queryBvhNode(bvhRoot, pointSweepBox([wx, wy, wz], inflate), hitIds);

    for (const hitId of hitIds) {
      const obs = obstacleMap.get(hitId);
      const kind = obs?.kind ?? 'adjacent_profile';

      // Rychloposuv nad upínkou/přípravkem automaticky zvedneme nad horní obálku BVH + bezpečnou vůli
      if ((step.phase === 'approach' || step.phase === 'retract') && obs && kind !== 'adjacent_profile') {
        const safeHeight = r3(obs.aabb.max[2] + inflate + 5);
        if (safeHeight > wz) {
          wz = safeHeight;
          adjustedForBvhClearance = true;
          autoLiftedStepCount += 1;
          continue;
        }
      }

      violations.push({
        stepIndex: step.stepIndex,
        obstacleId: hitId,
        obstacleKind: kind,
        message_cs: `Krok #${step.stepIndex} (${step.phase}) koliduje v BVH stromu s prvkem "${hitId}" (${kind}) při kompenzaci R=${effectiveRadiusCompMm} mm.`,
      });
    }

    processed.push({
      stepIndex: step.stepIndex,
      phase: step.phase,
      xMm: wx,
      yMm: wy,
      zMm: wz,
      aDeg: step.aDeg,
      cDeg: step.cDeg,
      feedMmMin: step.feedMmMin,
      adjustedForBvhClearance,
    });
  }

  const ncLines = formatControllerDialect({
    dialect,
    programNumber: input.programNumber ?? 1001,
    operation,
    tool,
    effectiveRadiusCompMm,
    waypoints: processed,
  });

  const fileExtension: PostProcessedNcOutput['fileExtension'] =
    dialect === 'siemens_840d'
      ? '.mpf'
      : dialect === 'heidenhain_tnc640'
        ? '.h'
        : '.nc';

  const notice_cs = `Výstup pro kontrolér "${dialect}" vygenerován podle konvencí řídicího systému (kompenzace ${tool.compMode}, R=${effectiveRadiusCompMm} mm); před spuštěním ověřte kinematiku konkrétního 5-osého stroje.`;

  return {
    dialect,
    compMode: tool.compMode,
    operationId: operation.operationId,
    profileCode: operation.profileCode,
    effectiveRadiusCompMm,
    safe: violations.length === 0,
    bvhCheckedObstacles: obstacles.length,
    autoLiftedStepCount,
    violations,
    waypoints: processed,
    ncProgram: ncLines.join('\n'),
    lineCount: ncLines.length,
    fileExtension,
    notice_cs,
  };
}

function formatControllerDialect(ctx: {
  readonly dialect: CncControllerDialect;
  readonly programNumber: number;
  readonly operation: FiveAxisCncOperationContract;
  readonly tool: PostProcessorToolSpec;
  readonly effectiveRadiusCompMm: number;
  readonly waypoints: readonly PostProcessedWaypoint[];
}): string[] {
  const { dialect, programNumber, operation, tool, effectiveRadiusCompMm, waypoints } = ctx;
  const gComp =
    tool.compMode === 'controller_g41'
      ? `G41 D${tool.radiusOffsetRegister}`
      : tool.compMode === 'controller_g42'
        ? `G42 D${tool.radiusOffsetRegister}`
        : `G40`;

  if (dialect === 'heidenhain_tnc640') {
    const hComp =
      tool.compMode === 'controller_g41'
        ? 'RL'
        : tool.compMode === 'controller_g42'
          ? 'RR'
          : 'R0';
    const lines = [
      `0  BEGIN PGM ${operation.profileCode} MM`,
      `1  ; OP ${operation.operationId} | JOINT ${operation.jointId} | R_COMP=${effectiveRadiusCompMm}mm`,
      `2  TOOL CALL ${tool.toolNumber} Z S${tool.spindleRpm}`,
      `3  M128 ; TCPM 5-AXIS ON`,
    ];
    let ln = 4;
    for (const wp of waypoints) {
      const rapid = wp.phase === 'approach' || wp.phase === 'retract';
      const compToken = wp.phase === 'miter_cut' ? ` ${hComp}` : '';
      const fToken = rapid ? ' FMAX' : ` F${wp.feedMmMin}`;
      lines.push(
        `${ln}  L X${wp.xMm.toFixed(3)} Y${wp.yMm.toFixed(3)} Z${wp.zMm.toFixed(3)} A${wp.aDeg.toFixed(2)} C${wp.cDeg.toFixed(2)}${compToken}${fToken}`,
      );
      ln += 1;
    }
    lines.push(`${ln}  M129 ; TCPM OFF`);
    lines.push(`${ln + 1}  M30`);
    lines.push(`${ln + 2}  END PGM ${operation.profileCode} MM`);
    return lines;
  }

  if (dialect === 'siemens_840d') {
    const lines = [
      `; %_N_${operation.profileCode}_MPF`,
      `; OP ${operation.operationId} | JOINT ${operation.jointId} | R_COMP=${effectiveRadiusCompMm}mm`,
      `G90 G71 G17`,
      `T${tool.toolNumber} D${tool.lengthOffsetRegister} M6`,
      `S${tool.spindleRpm} M3`,
      `TRAORI(1)`,
    ];
    for (const wp of waypoints) {
      const motion = wp.phase === 'approach' || wp.phase === 'retract' ? 'G0' : 'G1';
      const feed = motion === 'G1' ? ` F${wp.feedMmMin}` : '';
      const comp = wp.phase === 'miter_cut' && gComp !== 'G40' ? ` ${gComp}` : '';
      lines.push(
        `${motion}${comp} X${wp.xMm.toFixed(3)} Y${wp.yMm.toFixed(3)} Z${wp.zMm.toFixed(3)} A3=${wp.aDeg.toFixed(2)} C3=${wp.cDeg.toFixed(2)}${feed}`,
      );
    }
    lines.push('G40');
    lines.push('TRAFOOF');
    lines.push('M5');
    lines.push('M30');
    return lines;
  }

  if (dialect === 'fanuc_31i') {
    const lines = [
      `%`,
      `O${String(programNumber).padStart(4, '0')} (${operation.profileCode} ${operation.jointId})`,
      `(OP ${operation.operationId} | R_COMP=${effectiveRadiusCompMm}MM | MODE=${tool.compMode})`,
      `G90 G21 G17 G40 G49 G80`,
      `T${tool.toolNumber} M6`,
      `S${tool.spindleRpm} M3`,
      `G43.4 H${tool.lengthOffsetRegister}`,
    ];
    for (const wp of waypoints) {
      const motion = wp.phase === 'approach' || wp.phase === 'retract' ? 'G0' : 'G1';
      const feed = motion === 'G1' ? ` F${wp.feedMmMin}` : '';
      const comp = wp.phase === 'miter_cut' && gComp !== 'G40' ? ` ${gComp}` : '';
      lines.push(
        `${motion}${comp} X${wp.xMm.toFixed(3)} Y${wp.yMm.toFixed(3)} Z${wp.zMm.toFixed(3)} A${wp.aDeg.toFixed(2)} C${wp.cDeg.toFixed(2)}${feed}`,
      );
    }
    lines.push('G40 G49');
    lines.push('M5');
    lines.push('M30');
    lines.push('%');
    return lines;
  }

  // iso_generic
  const lines = [
    `(ISO 5-AXIS | ${operation.profileCode} | ${operation.operationId})`,
    `G90 G21 G17`,
    `T${tool.toolNumber} M6`,
    `S${tool.spindleRpm} M3`,
  ];
  for (const wp of waypoints) {
    const motion = wp.phase === 'approach' || wp.phase === 'retract' ? 'G0' : 'G1';
    const feed = motion === 'G1' ? ` F${wp.feedMmMin}` : '';
    const comp = wp.phase === 'miter_cut' && gComp !== 'G40' ? ` ${gComp}` : '';
    lines.push(
      `${motion}${comp} X${wp.xMm.toFixed(3)} Y${wp.yMm.toFixed(3)} Z${wp.zMm.toFixed(3)} A${wp.aDeg.toFixed(2)} C${wp.cDeg.toFixed(2)}${feed}`,
    );
  }
  lines.push('G40');
  lines.push('M5');
  lines.push('M30');
  return lines;
}
