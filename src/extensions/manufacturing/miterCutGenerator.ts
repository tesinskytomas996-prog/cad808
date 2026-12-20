import { calculateMiterOffset } from '../../data/cortizo/miterCutOffsets';
import type { AssemblyDocument } from '../assembly/schema';

/**
 * Automatický generátor pokosových řezů a spojů s výpočtem úhlu průniku podle
 * normálových vektorů v uzlu, geometrickými odpočty délky podle typu kování
 * a přípravou dat pro 5-osé NC obrábění.
 */

export const FIVE_AXIS_NC_FORMAT_NOTICE = 'obecný 5-osý NC formát, ověřit pro konkrétní stroj';

export type JointHardwareKind =
  | 'none'
  | 'tilt_turn_gear'
  | 'door_lock'
  | 'roller_carriage'
  | 'hinge'
  | 'corner_cleat'
  | 'tee_connector';

export interface HardwareLengthDeductionRule {
  readonly kind: JointHardwareKind;
  readonly label_cs: string;
  readonly startDeductionMm: number;
  readonly endDeductionMm: number;
  readonly additionalAllowanceMm: number;
}

/**
 * Výchozí orientační odpočty délky podle typu kování (mm).
 * Skutečné hodnoty pro konkrétní sérii profilů je nutné převzít z katalogu dodavatele.
 */
export const DEFAULT_HARDWARE_DEDUCTIONS: Readonly<Record<JointHardwareKind, HardwareLengthDeductionRule>> = {
  none: {
    kind: 'none',
    label_cs: 'Bez kování',
    startDeductionMm: 0,
    endDeductionMm: 0,
    additionalAllowanceMm: 0,
  },
  corner_cleat: {
    kind: 'corner_cleat',
    label_cs: 'Rohový spojovník',
    startDeductionMm: 0,
    endDeductionMm: 0,
    additionalAllowanceMm: 0.5,
  },
  tee_connector: {
    kind: 'tee_connector',
    label_cs: 'T-spojka příčníku',
    startDeductionMm: 2,
    endDeductionMm: 2,
    additionalAllowanceMm: 1,
  },
  tilt_turn_gear: {
    kind: 'tilt_turn_gear',
    label_cs: 'Okenní výklopně-otvíravé kování',
    startDeductionMm: 4,
    endDeductionMm: 4,
    additionalAllowanceMm: 0,
  },
  door_lock: {
    kind: 'door_lock',
    label_cs: 'Dveřní zámek',
    startDeductionMm: 3,
    endDeductionMm: 5,
    additionalAllowanceMm: 0,
  },
  roller_carriage: {
    kind: 'roller_carriage',
    label_cs: 'Pojezdový vozík',
    startDeductionMm: 6,
    endDeductionMm: 6,
    additionalAllowanceMm: 2,
  },
  hinge: {
    kind: 'hinge',
    label_cs: 'Závěs / pant',
    startDeductionMm: 2,
    endDeductionMm: 2,
    additionalAllowanceMm: 0,
  },
};

export interface MiterJointNodeInput {
  readonly nodeId: string;
  readonly componentAId: string;
  readonly componentBId: string;
  /** Jednotkový nebo nenulový normálový vektor řezu/osy prvku A v uzlu. */
  readonly normalA: readonly [number, number, number];
  /** Jednotkový nebo nenulový normálový vektor řezu/osy prvku B v uzlu. */
  readonly normalB: readonly [number, number, number];
  readonly nodePositionMm: readonly [number, number, number];
  readonly hardwareKind?: JointHardwareKind;
  readonly endA?: 'start' | 'end';
  readonly endB?: 'start' | 'end';
  readonly bladeKerfMm?: number;
}

export interface MiterIntersectionGeometry {
  readonly intersectionAngleDeg: number;
  readonly miterAngleDeg: number;
  readonly bevelAngleDeg: number;
  readonly unitNormalA: readonly [number, number, number];
  readonly unitNormalB: readonly [number, number, number];
  readonly bisectorUnit: readonly [number, number, number];
  readonly cutPlaneNormal: readonly [number, number, number];
  readonly valid: boolean;
  readonly error?: string;
}

export interface FiveAxisNcCoordinates {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Sklon vřetene / kotouče (osa A, °). */
  readonly aDeg: number;
  /** Natočení hlavy kolem osy Z (osa C, °). */
  readonly cDeg: number;
  readonly toolAxisUnit: readonly [number, number, number];
}

export interface FiveAxisNcCutOperation {
  readonly opId: string;
  readonly nodeId: string;
  readonly componentId: string;
  readonly profileCode: string;
  readonly end: 'start' | 'end';
  readonly operationKind: 'miter_cut' | 'bevel_cut' | 'straight_cut';
  readonly startPosition: FiveAxisNcCoordinates;
  readonly approachPosition: FiveAxisNcCoordinates;
  readonly retractPosition: FiveAxisNcCoordinates;
  readonly cutPlaneNormal: readonly [number, number, number];
  readonly bladeKerfCompensationMm: number;
  readonly clampingSide: 'exterior' | 'interior';
  readonly feedRateMmMin: number;
  readonly ncBlock: string;
}

export interface GeneratedMiterCutMember {
  readonly componentId: string;
  readonly profileCode: string;
  readonly nominalLengthMm: number;
  readonly netCutLengthMm: number;
  readonly grossCutLengthMm: number;
  readonly startCutAngleDeg: number;
  readonly endCutAngleDeg: number;
  readonly startOffsetMm: number;
  readonly endOffsetMm: number;
  readonly hardwareDeductionMm: number;
  readonly machiningAllowanceMm: number;
  readonly appliedHardwareKinds: readonly JointHardwareKind[];
  readonly warnings: readonly string[];
}

export interface MiterJointCutRecord {
  readonly nodeId: string;
  readonly componentAId: string;
  readonly componentBId: string;
  readonly hardwareKind: JointHardwareKind;
  readonly geometry: MiterIntersectionGeometry;
  readonly deductionPerEndMm: number;
  readonly ncOperations: readonly FiveAxisNcCutOperation[];
}

export interface MiterJointPlanResult {
  readonly assemblyId: string;
  readonly formatNotice: string;
  readonly joints: readonly MiterJointCutRecord[];
  readonly members: readonly GeneratedMiterCutMember[];
  readonly ncOperations: readonly FiveAxisNcCutOperation[];
  readonly valid: boolean;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function normalizeVec3(v: readonly [number, number, number]): readonly [number, number, number] | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len < 1e-6) {
    return null;
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): readonly [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/**
 * Vypočítá úhel průniku, pokosový úhel, zkosení (bevel) a normálu řezné roviny
 * ze dvou normálových vektorů v uzlu.
 */
export function computeIntersectionFromNormals(
  normalA: readonly [number, number, number],
  normalB: readonly [number, number, number],
): MiterIntersectionGeometry {
  const uA = normalizeVec3(normalA);
  const uB = normalizeVec3(normalB);

  if (!uA || !uB) {
    return {
      intersectionAngleDeg: 0,
      miterAngleDeg: 0,
      bevelAngleDeg: 0,
      unitNormalA: [1, 0, 0],
      unitNormalB: [0, 1, 0],
      bisectorUnit: [Math.SQRT1_2, Math.SQRT1_2, 0],
      cutPlaneNormal: [Math.SQRT1_2, -Math.SQRT1_2, 0],
      valid: false,
      error: 'Normálový vektor v uzlu má nulovou nebo neplatnou délku.',
    };
  }

  const d = Math.max(-1, Math.min(1, dot3(uA, uB)));
  const c = cross3(uA, uB);
  const crossLen = Math.hypot(c[0], c[1], c[2]);

  const intersectionRad = Math.atan2(crossLen, d);
  const intersectionAngleDeg = (intersectionRad * 180) / Math.PI;

  if (intersectionAngleDeg < 1 || intersectionAngleDeg > 179) {
    return {
      intersectionAngleDeg: round2(intersectionAngleDeg),
      miterAngleDeg: round2(intersectionAngleDeg * 0.5),
      bevelAngleDeg: 0,
      unitNormalA: uA,
      unitNormalB: uB,
      bisectorUnit: uA,
      cutPlaneNormal: uA,
      valid: false,
      error: `Degenerovaný úhel průniku (${round2(intersectionAngleDeg)}°) — vektory jsou téměř kolineární.`,
    };
  }

  // Osa souměrnosti (bisector) a normála roviny pokosu
  const sumVec: readonly [number, number, number] = [uA[0] + uB[0], uA[1] + uB[1], uA[2] + uB[2]];
  const diffVec: readonly [number, number, number] = [uA[0] - uB[0], uA[1] - uB[1], uA[2] - uB[2]];

  const bisectorUnit = normalizeVec3(sumVec) ?? uA;
  const cutPlaneNormal = normalizeVec3(diffVec) ?? bisectorUnit;

  const miterAngleDeg = intersectionAngleDeg * 0.5;
  // Úhel naklopení kotouče (bevel) z roviny XY
  const bevelRad = Math.asin(Math.max(-1, Math.min(1, Math.abs(cutPlaneNormal[2]))));
  const bevelAngleDeg = (bevelRad * 180) / Math.PI;

  return {
    intersectionAngleDeg: round2(intersectionAngleDeg),
    miterAngleDeg: round2(miterAngleDeg),
    bevelAngleDeg: round2(bevelAngleDeg),
    unitNormalA: uA,
    unitNormalB: uB,
    bisectorUnit,
    cutPlaneNormal,
    valid: true,
  };
}

function buildFiveAxisCoords(
  positionMm: readonly [number, number, number],
  toolAxis: readonly [number, number, number],
): FiveAxisNcCoordinates {
  const unit = normalizeVec3(toolAxis) ?? [0, 0, 1];
  const aRad = Math.acos(Math.max(-1, Math.min(1, unit[2])));
  const cRad = Math.atan2(unit[1], unit[0]);
  return {
    x: round2(positionMm[0]),
    y: round2(positionMm[1]),
    z: round2(positionMm[2]),
    aDeg: round2((aRad * 180) / Math.PI),
    cDeg: round2((cRad * 180) / Math.PI),
    toolAxisUnit: [round4(unit[0]), round4(unit[1]), round4(unit[2])],
  };
}

function createNcOperation(
  opId: string,
  nodeId: string,
  componentId: string,
  profileCode: string,
  end: 'start' | 'end',
  nodePos: readonly [number, number, number],
  cutPlaneNormal: readonly [number, number, number],
  miterAngleDeg: number,
  bevelAngleDeg: number,
  kerfMm: number,
  feedRateMmMin: number,
): FiveAxisNcCutOperation {
  const operationKind: FiveAxisNcCutOperation['operationKind'] =
    bevelAngleDeg > 0.5
      ? 'bevel_cut'
      : Math.abs(miterAngleDeg - 90) > 0.5
        ? 'miter_cut'
        : 'straight_cut';

  const unitNormal = normalizeVec3(cutPlaneNormal) ?? [1, 0, 0];
  const kerfHalf = kerfMm * 0.5;
  const cutOrigin: readonly [number, number, number] = [
    nodePos[0] + unitNormal[0] * kerfHalf,
    nodePos[1] + unitNormal[1] * kerfHalf,
    nodePos[2] + unitNormal[2] * kerfHalf,
  ];
  const clearance = 45;
  const approachPos: readonly [number, number, number] = [
    cutOrigin[0] + unitNormal[0] * clearance,
    cutOrigin[1] + unitNormal[1] * clearance,
    cutOrigin[2] + unitNormal[2] * clearance,
  ];
  const retractPos: readonly [number, number, number] = [
    cutOrigin[0] + unitNormal[0] * (clearance + 15),
    cutOrigin[1] + unitNormal[1] * (clearance + 15),
    cutOrigin[2] + unitNormal[2] * (clearance + 15),
  ];

  const startPosition = buildFiveAxisCoords(cutOrigin, unitNormal);
  const approachPosition = buildFiveAxisCoords(approachPos, unitNormal);
  const retractPosition = buildFiveAxisCoords(retractPos, unitNormal);

  const ncBlock = [
    `(${opId} | ${profileCode} | ${operationKind} | ${FIVE_AXIS_NC_FORMAT_NOTICE})`,
    `G00 X${approachPosition.x.toFixed(2)} Y${approachPosition.y.toFixed(2)} Z${approachPosition.z.toFixed(2)} A${approachPosition.aDeg.toFixed(2)} C${approachPosition.cDeg.toFixed(2)}`,
    `G01 X${startPosition.x.toFixed(2)} Y${startPosition.y.toFixed(2)} Z${startPosition.z.toFixed(2)} F${feedRateMmMin}`,
    `G00 X${retractPosition.x.toFixed(2)} Y${retractPosition.y.toFixed(2)} Z${retractPosition.z.toFixed(2)}`,
  ].join('\n');

  return {
    opId,
    nodeId,
    componentId,
    profileCode,
    end,
    operationKind,
    startPosition,
    approachPosition,
    retractPosition,
    cutPlaneNormal: [round4(unitNormal[0]), round4(unitNormal[1]), round4(unitNormal[2])],
    bladeKerfCompensationMm: round2(kerfHalf),
    clampingSide: 'exterior',
    feedRateMmMin,
    ncBlock,
  };
}

export interface MiterJointGeneratorOptions {
  readonly defaultKerfMm?: number;
  readonly defaultFeedRateMmMin?: number;
  readonly minClampLengthMm?: number;
  readonly hardwareDeductions?: Readonly<Record<JointHardwareKind, HardwareLengthDeductionRule>>;
}

/**
 * Automaticky vygeneruje pokosové řezy, geometrické odpočty délky podle typu kování
 * a připravené 5-osé NC operace pro všechny uzly sestavy.
 */
export function generateMiterJointPlan(
  assembly: AssemblyDocument,
  nodes: readonly MiterJointNodeInput[],
  options: MiterJointGeneratorOptions = {},
): MiterJointPlanResult {
  const kerfDefault = options.defaultKerfMm ?? 3.2;
  const feedRate = options.defaultFeedRateMmMin ?? 1400;
  const minClampLen = options.minClampLengthMm ?? 220;
  const rules = options.hardwareDeductions ?? DEFAULT_HARDWARE_DEDUCTIONS;

  const warnings: string[] = [];
  const errors: string[] = [];
  const joints: MiterJointCutRecord[] = [];
  const allNcOps: FiveAxisNcCutOperation[] = [];

  const compMap = new Map(assembly.components.map((c) => [c.id, c]));

  // Akumulace úhlů a odpočtů po komponentách
  const memberStats = new Map<
    string,
    {
      startAngleDeg: number;
      endAngleDeg: number;
      deductionMm: number;
      allowanceMm: number;
      hardwareKinds: Set<JointHardwareKind>;
    }
  >();

  for (const comp of assembly.components) {
    memberStats.set(comp.id, {
      startAngleDeg: 90,
      endAngleDeg: 90,
      deductionMm: 0,
      allowanceMm: 0,
      hardwareKinds: new Set<JointHardwareKind>(),
    });
  }

  for (const node of nodes) {
    const compA = compMap.get(node.componentAId);
    const compB = compMap.get(node.componentBId);
    if (!compA || !compB) {
      errors.push(
        `Uzel "${node.nodeId}" odkazuje na neexistující komponentu (${node.componentAId}, ${node.componentBId}).`,
      );
      continue;
    }

    const hwKind: JointHardwareKind = node.hardwareKind ?? 'corner_cleat';
    const rule = rules[hwKind];
    const geometry = computeIntersectionFromNormals(node.normalA, node.normalB);
    if (!geometry.valid) {
      errors.push(`Uzel "${node.nodeId}": ${geometry.error ?? 'Neplatná geometrie průniku.'}`);
    }

    const endA = node.endA ?? 'end';
    const endB = node.endB ?? 'start';
    const kerfMm = node.bladeKerfMm ?? kerfDefault;

    const statA = memberStats.get(compA.id)!;
    const statB = memberStats.get(compB.id)!;

    if (endA === 'start') statA.startAngleDeg = geometry.miterAngleDeg;
    else statA.endAngleDeg = geometry.miterAngleDeg;
    statA.deductionMm += rule.startDeductionMm;
    statA.allowanceMm += rule.additionalAllowanceMm;
    statA.hardwareKinds.add(hwKind);

    if (endB === 'start') statB.startAngleDeg = geometry.miterAngleDeg;
    else statB.endAngleDeg = geometry.miterAngleDeg;
    statB.deductionMm += rule.endDeductionMm;
    statB.allowanceMm += rule.additionalAllowanceMm;
    statB.hardwareKinds.add(hwKind);

    const opA = createNcOperation(
      `${node.nodeId}_${compA.id}_${endA}`,
      node.nodeId,
      compA.id,
      compA.profileCode,
      endA,
      node.nodePositionMm,
      geometry.cutPlaneNormal,
      geometry.miterAngleDeg,
      geometry.bevelAngleDeg,
      kerfMm,
      feedRate,
    );
    const invertedNormal: readonly [number, number, number] = [
      -geometry.cutPlaneNormal[0],
      -geometry.cutPlaneNormal[1],
      -geometry.cutPlaneNormal[2],
    ];
    const opB = createNcOperation(
      `${node.nodeId}_${compB.id}_${endB}`,
      node.nodeId,
      compB.id,
      compB.profileCode,
      endB,
      node.nodePositionMm,
      invertedNormal,
      geometry.miterAngleDeg,
      geometry.bevelAngleDeg,
      kerfMm,
      feedRate,
    );

    const nodeOps = [opA, opB];
    allNcOps.push(...nodeOps);

    joints.push({
      nodeId: node.nodeId,
      componentAId: compA.id,
      componentBId: compB.id,
      hardwareKind: hwKind,
      geometry,
      deductionPerEndMm: round2((rule.startDeductionMm + rule.endDeductionMm) * 0.5),
      ncOperations: nodeOps,
    });
  }

  const members: GeneratedMiterCutMember[] = assembly.components.map((comp) => {
    const stat = memberStats.get(comp.id)!;
    const memberWarnings: string[] = [];
    const startOffsetMm = Math.abs(calculateMiterOffset(comp.sectionWidthMm, stat.startAngleDeg));
    const endOffsetMm = Math.abs(calculateMiterOffset(comp.sectionWidthMm, stat.endAngleDeg));
    const netCutLengthMm = Math.max(0, round2(comp.lengthMm - stat.deductionMm));
    const grossCutLengthMm = round2(netCutLengthMm + stat.allowanceMm + kerfDefault);

    if (netCutLengthMm < minClampLen) {
      const msg = `Profil "${comp.id}" má po odpočtech kování délku ${netCutLengthMm} mm (pod minimem ${minClampLen} mm pro upnutí).`;
      memberWarnings.push(msg);
      warnings.push(msg);
    }

    return {
      componentId: comp.id,
      profileCode: comp.profileCode,
      nominalLengthMm: round2(comp.lengthMm),
      netCutLengthMm,
      grossCutLengthMm,
      startCutAngleDeg: round2(stat.startAngleDeg),
      endCutAngleDeg: round2(stat.endAngleDeg),
      startOffsetMm: round2(startOffsetMm),
      endOffsetMm: round2(endOffsetMm),
      hardwareDeductionMm: round2(stat.deductionMm),
      machiningAllowanceMm: round2(stat.allowanceMm),
      appliedHardwareKinds: Array.from(stat.hardwareKinds),
      warnings: memberWarnings,
    };
  });

  return {
    assemblyId: assembly.id,
    formatNotice: FIVE_AXIS_NC_FORMAT_NOTICE,
    joints,
    members,
    ncOperations: allNcOps,
    valid: errors.length === 0,
    warnings,
    errors,
  };
}
