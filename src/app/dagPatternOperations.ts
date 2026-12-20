import type { DagNode } from './state/dependencyGraph';

/**
 * Asociativní geometrické operace nad uzly DAG grafu:
 * - Zrcadlení (`mirrorGraphNodes`) pro symetrické rámy a 5-osé CAM operace
 *   se zachováním vazby na zdrojový uzel a převráceným úhlem pokosu.
 * - Lineární a radiální pole (`patternGraphNodes`) pro hromadné parametrické kopírování.
 */

export type MirrorPlane = 'YZ' | 'XZ' | 'XY';

export interface LinearPatternSpec {
  readonly kind: 'linear';
  readonly count: number;
  readonly direction: readonly [number, number, number];
  readonly spacingMm: number;
}

export interface RadialPatternSpec {
  readonly kind: 'radial';
  readonly count: number;
  readonly centerMm: readonly [number, number, number];
  readonly axis: 'X' | 'Y' | 'Z';
  readonly totalAngleDeg: number;
}

export type PatternSpec = LinearPatternSpec | RadialPatternSpec;

function readVec3(payload: Readonly<Record<string, unknown>>, key: string): [number, number, number] {
  const raw = payload[key];
  if (Array.isArray(raw) && raw.length >= 3) {
    return [
      Number(raw[0]) || 0,
      Number(raw[1]) || 0,
      Number(raw[2]) || 0,
    ];
  }
  return [0, 0, 0];
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function normalizeVec3(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-9) return [1, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Vytvoří zrcadlené kopie vybraných uzlů s přímou asociativní vazbou (`dependsOn`)
 * na původní uzel. Automaticky převrací souřadnici kolmou na rovinu zrcadlení
 * i znaménko úhlu pokosu (`miterAngleDeg`) pro symetrické 5-osé frézování.
 */
export function mirrorGraphNodes(
  allNodes: readonly DagNode[],
  sourceIds: readonly string[],
  plane: MirrorPlane,
  suffix = 'mirror',
): readonly DagNode[] {
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  const mirrored: DagNode[] = [];

  for (const srcId of sourceIds) {
    const src = nodeMap.get(srcId);
    if (!src) continue;

    const pos = readVec3(src.payload, 'position');
    const mirroredPos: [number, number, number] =
      plane === 'YZ'
        ? [r3(-pos[0]), pos[1], pos[2]]
        : plane === 'XZ'
          ? [pos[0], r3(-pos[1]), pos[2]]
          : [pos[0], pos[1], r3(-pos[2])];

    const rot = readVec3(src.payload, 'rotationDeg');
    const mirroredRot: [number, number, number] =
      plane === 'YZ'
        ? [rot[0], -rot[1], -rot[2]]
        : plane === 'XZ'
          ? [-rot[0], rot[1], -rot[2]]
          : [-rot[0], -rot[1], rot[2]];

    const miterAngle = typeof src.payload['miterAngleDeg'] === 'number'
      ? -src.payload['miterAngleDeg']
      : undefined;

    const nextPayload: Record<string, unknown> = {
      ...src.payload,
      position: mirroredPos,
      rotationDeg: mirroredRot,
      mirrorOf: src.id,
      mirrorPlane: plane,
      ...(miterAngle !== undefined ? { miterAngleDeg: miterAngle } : {}),
    };

    mirrored.push({
      id: `${src.id}:${suffix}:${plane}`,
      kind: src.kind,
      label: `${src.label} (zrcadlo ${plane})`,
      dependsOn: [...new Set([...src.dependsOn, src.id])],
      payload: nextPayload,
      approximate: src.approximate,
      provenance: {
        ...src.provenance,
        sourceName: `mirror:${src.id}:${plane}`,
      },
    });
  }

  return mirrored;
}

/**
 * Vytvoří lineární nebo radiální pole kopií vybraných uzlů při zachování
 * asociativní vazby `dependsOn` na zdrojový uzel (pro hromadné parametrické úpravy).
 */
export function patternGraphNodes(
  allNodes: readonly DagNode[],
  sourceIds: readonly string[],
  spec: PatternSpec,
): readonly DagNode[] {
  const count = Math.max(2, Math.floor(spec.count));
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  const copies: DagNode[] = [];

  for (const srcId of sourceIds) {
    const src = nodeMap.get(srcId);
    if (!src) continue;
    const basePos = readVec3(src.payload, 'position');

    for (let idx = 1; idx < count; idx += 1) {
      let nextPos: [number, number, number];
      let angleOffsetDeg = 0;

      if (spec.kind === 'linear') {
        const dir = normalizeVec3(spec.direction);
        nextPos = [
          r3(basePos[0] + dir[0] * spec.spacingMm * idx),
          r3(basePos[1] + dir[1] * spec.spacingMm * idx),
          r3(basePos[2] + dir[2] * spec.spacingMm * idx),
        ];
      } else {
        const stepDeg = spec.totalAngleDeg / count;
        angleOffsetDeg = r3(stepDeg * idx);
        const rad = (angleOffsetDeg * Math.PI) / 180;
        const dx = basePos[0] - spec.centerMm[0];
        const dy = basePos[1] - spec.centerMm[1];
        const dz = basePos[2] - spec.centerMm[2];
        const c = Math.cos(rad);
        const s = Math.sin(rad);

        if (spec.axis === 'Z') {
          nextPos = [
            r3(spec.centerMm[0] + dx * c - dy * s),
            r3(spec.centerMm[1] + dx * s + dy * c),
            basePos[2],
          ];
        } else if (spec.axis === 'Y') {
          nextPos = [
            r3(spec.centerMm[0] + dx * c + dz * s),
            basePos[1],
            r3(spec.centerMm[2] - dx * s + dz * c),
          ];
        } else {
          nextPos = [
            basePos[0],
            r3(spec.centerMm[1] + dy * c - dz * s),
            r3(spec.centerMm[2] + dy * s + dz * c),
          ];
        }
      }

      copies.push({
        id: `${src.id}:pattern:${spec.kind}:${idx}`,
        kind: src.kind,
        label: `${src.label} (pole ${idx + 1}/${count})`,
        dependsOn: [...new Set([...src.dependsOn, src.id])],
        payload: {
          ...src.payload,
          position: nextPos,
          patternOf: src.id,
          patternKind: spec.kind,
          patternIndex: idx,
          ...(spec.kind === 'radial' ? { radialAngleDeg: angleOffsetDeg } : {}),
        },
        approximate: src.approximate,
        provenance: {
          ...src.provenance,
          sourceName: `pattern:${src.id}:${spec.kind}:${idx}`,
        },
      });
    }
  }

  return copies;
}

export type PatternValidationIssueKind =
  | 'broken_reference'
  | 'cycle_detected'
  | 'instance_overlap'
  | 'stale_propagation'
  | 'invalid_parameter';

export interface PatternValidationIssue {
  readonly kind: PatternValidationIssueKind;
  readonly nodeIds: readonly string[];
  readonly severity: 'error' | 'warning';
  readonly message_cs: string;
}

export interface PatternSimulationValidationReport {
  readonly valid: boolean;
  readonly masterNodeId: string;
  readonly patternInstanceCount: number;
  readonly checkedPairs: number;
  readonly minClearanceMm: number;
  readonly issues: readonly PatternValidationIssue[];
}

/**
 * Znovu přepočítá všechny prvky lineárního nebo radiálního pole podle
 * aktuálního stavu zdrojového uzlu (`masterNodeId`), čímž zajistí jednotnou
 * aktualizaci parametrů i poloh celého pole.
 */
export function recomputeAssociativePattern(
  allNodes: readonly DagNode[],
  masterNodeId: string,
  spec: PatternSpec,
): readonly DagNode[] {
  const master = allNodes.find((n) => n.id === masterNodeId);
  if (!master) {
    throw new Error(`Zdrojový uzel pole "${masterNodeId}" nebyl nalezen.`);
  }
  const rebuilt = patternGraphNodes(allNodes, [masterNodeId], spec);
  const rebuiltById = new Map(rebuilt.map((n) => [n.id, n]));

  // Zachová ostatní uzly grafu, nahradí zastaralé kopie a připojí případné nové
  const next: DagNode[] = [];
  for (const node of allNodes) {
    if (node.payload['patternOf'] === masterNodeId) {
      const updated = rebuiltById.get(node.id);
      if (updated) {
        next.push(updated);
        rebuiltById.delete(node.id);
      }
      continue;
    }
    next.push(node);
  }
  for (const extra of rebuiltById.values()) {
    next.push(extra);
  }
  return next;
}

/**
 * Provede simulační validační průchod nad polem prvků: odhalí přerušené vazby,
 * cykly, neplatné parametry, zastaralé propagace i vzájemné kolize/překryvy.
 */
export function validatePatternSimulationPass(
  allNodes: readonly DagNode[],
  masterNodeId: string,
  spec: PatternSpec,
  minAllowedClearanceMm = 10,
): PatternSimulationValidationReport {
  const issues: PatternValidationIssue[] = [];
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  const master = nodeMap.get(masterNodeId);

  if (spec.count < 2 || !Number.isFinite(spec.count)) {
    issues.push({
      kind: 'invalid_parameter',
      nodeIds: [masterNodeId],
      severity: 'error',
      message_cs: `Počet prvků pole (${spec.count}) musí být alespoň 2.`,
    });
  }
  if (spec.kind === 'linear' && (!Number.isFinite(spec.spacingMm) || spec.spacingMm <= 0)) {
    issues.push({
      kind: 'invalid_parameter',
      nodeIds: [masterNodeId],
      severity: 'error',
      message_cs: `Rozteč lineárního pole (${spec.spacingMm} mm) musí být kladné konečné číslo.`,
    });
  }
  if (!master) {
    issues.push({
      kind: 'broken_reference',
      nodeIds: [masterNodeId],
      severity: 'error',
      message_cs: `Chybí zdrojový uzel pole "${masterNodeId}".`,
    });
    return {
      valid: false,
      masterNodeId,
      patternInstanceCount: 0,
      checkedPairs: 0,
      minClearanceMm: 0,
      issues,
    };
  }

  const instances = allNodes.filter((n) => n.payload['patternOf'] === masterNodeId);
  const groupNodes: DagNode[] = [master, ...instances];

  // 1. Kontrola porušených odkazů a zastaralé propagace ze zdrojového uzlu
  const propagatedKeys = ['profileCode', 'lengthMm', 'miterAngleDeg'] as const;
  for (const inst of instances) {
    for (const depId of inst.dependsOn) {
      if (!nodeMap.has(depId)) {
        issues.push({
          kind: 'broken_reference',
          nodeIds: [inst.id, depId],
          severity: 'error',
          message_cs: `Prvek pole "${inst.id}" odkazuje na chybějící uzel "${depId}".`,
        });
      }
    }
    const pos = readVec3(inst.payload, 'position');
    if (!pos.every(Number.isFinite)) {
      issues.push({
        kind: 'invalid_parameter',
        nodeIds: [inst.id],
        severity: 'error',
        message_cs: `Prvek pole "${inst.id}" obsahuje nekonečnou souřadnici.`,
      });
    }
    for (const key of propagatedKeys) {
      if (master.payload[key] !== undefined && inst.payload[key] !== master.payload[key]) {
        issues.push({
          kind: 'stale_propagation',
          nodeIds: [master.id, inst.id],
          severity: 'warning',
          message_cs: `Parametr "${key}" u prvku "${inst.id}" není synchronizován se zdrojovým uzlem "${master.id}".`,
        });
      }
    }
  }

  // 2. Detekce cyklů (3-barevné DFS nad skupinou pole)
  const visited = new Map<string, 0 | 1 | 2>();
  const hasCycleFrom = (id: string): boolean => {
    visited.set(id, 1);
    const node = nodeMap.get(id);
    if (node) {
      for (const depId of node.dependsOn) {
        if (!nodeMap.has(depId)) continue;
        const st = visited.get(depId) ?? 0;
        if (st === 1) return true;
        if (st === 0 && hasCycleFrom(depId)) return true;
      }
    }
    visited.set(id, 2);
    return false;
  };
  for (const n of groupNodes) {
    if ((visited.get(n.id) ?? 0) === 0 && hasCycleFrom(n.id)) {
      issues.push({
        kind: 'cycle_detected',
        nodeIds: [n.id],
        severity: 'error',
        message_cs: `V asociativním poli kolem uzlu "${n.id}" byl detekován cyklus závislostí.`,
      });
      break;
    }
  }

  // 3. Pár-po-páru kontrola minimální vzdálenosti / překryvů mezi prvky pole
  let checkedPairs = 0;
  let minClearanceMm = Number.POSITIVE_INFINITY;
  for (let i = 0; i < groupNodes.length; i += 1) {
    const a = groupNodes[i]!;
    const pa = readVec3(a.payload, 'position');
    for (let j = i + 1; j < groupNodes.length; j += 1) {
      const b = groupNodes[j]!;
      const pb = readVec3(b.payload, 'position');
      const dist = r3(Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]));
      checkedPairs += 1;
      if (dist < minClearanceMm) minClearanceMm = dist;
      if (dist < minAllowedClearanceMm) {
        issues.push({
          kind: 'instance_overlap',
          nodeIds: [a.id, b.id],
          severity: 'error',
          message_cs: `Kolize/překryv mezi "${a.id}" a "${b.id}": vzdálenost ${dist} mm < limit ${minAllowedClearanceMm} mm.`,
        });
      }
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return {
    valid: !hasError,
    masterNodeId,
    patternInstanceCount: instances.length,
    checkedPairs,
    minClearanceMm: Number.isFinite(minClearanceMm) ? minClearanceMm : 0,
    issues,
  };
}

