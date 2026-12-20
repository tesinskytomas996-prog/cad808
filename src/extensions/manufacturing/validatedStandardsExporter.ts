import type { MeshExportScene } from '../../data/adapters';
import {
  exportManufacturingDocumentation,
  type ManufacturingDocExportBundle,
  type ManufacturingDocExportRequest,
} from './manufacturingDocExporter';

type MeshExportPart = MeshExportScene['parts'][number];

/**
 * Validátor geometrické integrity těles (uzavřenost / manifold, degenerované trojúhelníky,
 * NaN souřadnice, znaménkový objem) a zabezpečený exportér do STEP, IGES a DXF před
 * odesláním do výroby.
 */

export type GeometricIntegrityIssueCode =
  | 'OPEN_EDGE'
  | 'NON_MANIFOLD_EDGE'
  | 'DEGENERATE_TRIANGLE'
  | 'INVALID_COORDINATE'
  | 'ZERO_OR_INVERTED_VOLUME'
  | 'EMPTY_MESH';

export interface GeometricIntegrityIssue {
  readonly partId: string;
  readonly code: GeometricIntegrityIssueCode;
  readonly severity: 'error' | 'warning';
  readonly message_cs: string;
  readonly count: number;
}

export interface PartIntegrityReport {
  readonly partId: string;
  readonly name: string;
  readonly triangleCount: number;
  readonly openEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly degenerateTriangleCount: number;
  readonly signedVolumeMm3: number;
  readonly isWatertight: boolean;
  readonly isManifold: boolean;
}

export interface SceneGeometricIntegrityReport {
  readonly valid: boolean;
  readonly allWatertight: boolean;
  readonly parts: readonly PartIntegrityReport[];
  readonly issues: readonly GeometricIntegrityIssue[];
}

export interface ValidatedStandardsExportRequest extends ManufacturingDocExportRequest {
  /** Při true zablokuje export, pokud některé těleso není uzavřené nebo má chyby integrity. */
  readonly blockOnIntegrityFailure?: boolean;
  /** Minimální objem (mm³) pro uznání uzavřeného tělesa za neprázdné. */
  readonly minVolumeMm3?: number;
}

export interface ValidatedStandardsExportResult extends ManufacturingDocExportBundle {
  readonly integrityReport?: SceneGeometricIntegrityReport;
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

function readVec3(positions: Float32Array, index: number): readonly [number, number, number] {
  const o = index * 3;
  return [positions[o] ?? 0, positions[o + 1] ?? 0, positions[o + 2] ?? 0];
}

function validatePartMesh(
  part: MeshExportPart,
  minVolumeMm3: number,
): { readonly report: PartIntegrityReport; readonly issues: GeometricIntegrityIssue[] } {
  const issues: GeometricIntegrityIssue[] = [];
  const { positions, indices } = part;
  const vertexCount = Math.floor(positions.length / 3);
  const triangleCount = Math.floor(indices.length / 3);

  if (vertexCount === 0 || triangleCount === 0) {
    issues.push({
      partId: part.partId,
      code: 'EMPTY_MESH',
      severity: 'error',
      message_cs: `Těleso "${part.name}" neobsahuje žádnou síť trojúhelníků.`,
      count: 1,
    });
    return {
      report: {
        partId: part.partId,
        name: part.name,
        triangleCount: 0,
        openEdgeCount: 0,
        nonManifoldEdgeCount: 0,
        degenerateTriangleCount: 0,
        signedVolumeMm3: 0,
        isWatertight: false,
        isManifold: false,
      },
      issues,
    };
  }

  let invalidCoordCount = 0;
  for (let i = 0; i < positions.length; i += 1) {
    if (!Number.isFinite(positions[i])) invalidCoordCount += 1;
  }
  if (invalidCoordCount > 0) {
    issues.push({
      partId: part.partId,
      code: 'INVALID_COORDINATE',
      severity: 'error',
      message_cs: `Těleso "${part.name}" obsahuje ${invalidCoordCount} neplatných (NaN/Infinity) souřadnic.`,
      count: invalidCoordCount,
    });
  }

  const edgeCounts = new Map<string, number>();
  let degenerateTriangleCount = 0;
  let signedVolume6 = 0;

  for (let t = 0; t < triangleCount; t += 1) {
    const i0 = indices[t * 3]!;
    const i1 = indices[t * 3 + 1]!;
    const i2 = indices[t * 3 + 2]!;

    const p0 = readVec3(positions, i0);
    const p1 = readVec3(positions, i1);
    const p2 = readVec3(positions, i2);

    // Dvojnásobná plocha trojúhelníku přes vektorový součin
    const e1x = p1[0] - p0[0];
    const e1y = p1[1] - p0[1];
    const e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0];
    const e2y = p2[1] - p0[1];
    const e2z = p2[2] - p0[2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const area2 = Math.hypot(cx, cy, cz);

    if (area2 < 1e-8) {
      degenerateTriangleCount += 1;
    }

    // Znaménkový objem čtyřstěnu (p0, p1, p2, origin) * 6
    signedVolume6 +=
      p0[0] * (p1[1] * p2[2] - p1[2] * p2[1]) +
      p0[1] * (p1[2] * p2[0] - p1[0] * p2[2]) +
      p0[2] * (p1[0] * p2[1] - p1[1] * p2[0]);

    const edges: ReadonlyArray<string> = [
      edgeKey(i0, i1),
      edgeKey(i1, i2),
      edgeKey(i2, i0),
    ];
    for (const k of edges) {
      edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
    }
  }

  let openEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) openEdgeCount += 1;
    else if (count > 2) nonManifoldEdgeCount += 1;
  }

  const signedVolumeMm3 = Math.round((signedVolume6 / 6) * 1000) / 1000;
  const isWatertight = openEdgeCount === 0 && nonManifoldEdgeCount === 0 && invalidCoordCount === 0;
  const isManifold = nonManifoldEdgeCount === 0;

  if (openEdgeCount > 0) {
    issues.push({
      partId: part.partId,
      code: 'OPEN_EDGE',
      severity: 'error',
      message_cs: `Těleso "${part.name}" není uzavřené: nalezeno ${openEdgeCount} otevřených hran.`,
      count: openEdgeCount,
    });
  }
  if (nonManifoldEdgeCount > 0) {
    issues.push({
      partId: part.partId,
      code: 'NON_MANIFOLD_EDGE',
      severity: 'error',
      message_cs: `Těleso "${part.name}" obsahuje ${nonManifoldEdgeCount} ne-manifold hran sdílených více než 2 stěnami.`,
      count: nonManifoldEdgeCount,
    });
  }
  if (degenerateTriangleCount > 0) {
    issues.push({
      partId: part.partId,
      code: 'DEGENERATE_TRIANGLE',
      severity: 'warning',
      message_cs: `Těleso "${part.name}" obsahuje ${degenerateTriangleCount} degenerovaných trojúhelníků s nulovou plochou.`,
      count: degenerateTriangleCount,
    });
  }
  if (isWatertight && Math.abs(signedVolumeMm3) < minVolumeMm3) {
    issues.push({
      partId: part.partId,
      code: 'ZERO_OR_INVERTED_VOLUME',
      severity: 'error',
      message_cs: `Těleso "${part.name}" má nulový nebo neplatný objem (${signedVolumeMm3} mm³).`,
      count: 1,
    });
  } else if (isWatertight && signedVolumeMm3 < 0) {
    issues.push({
      partId: part.partId,
      code: 'ZERO_OR_INVERTED_VOLUME',
      severity: 'warning',
      message_cs: `Těleso "${part.name}" má převrácenou orientaci normál (záporný objem ${signedVolumeMm3} mm³).`,
      count: 1,
    });
  }

  return {
    report: {
      partId: part.partId,
      name: part.name,
      triangleCount,
      openEdgeCount,
      nonManifoldEdgeCount,
      degenerateTriangleCount,
      signedVolumeMm3,
      isWatertight,
      isManifold,
    },
    issues,
  };
}

/**
 * Zkontroluje geometrickou integritu a uzavřenost všech těles exportované scény.
 */
export function validateMeshSceneIntegrity(
  scene: MeshExportScene,
  options?: { readonly minVolumeMm3?: number },
): SceneGeometricIntegrityReport {
  const minVolumeMm3 = options?.minVolumeMm3 ?? 1e-3;
  const parts: PartIntegrityReport[] = [];
  const issues: GeometricIntegrityIssue[] = [];

  for (const part of scene.parts) {
    const res = validatePartMesh(part, minVolumeMm3);
    parts.push(res.report);
    issues.push(...res.issues);
  }

  const allWatertight = parts.length > 0 && parts.every((p) => p.isWatertight);
  const hasErrors = issues.some((i) => i.severity === 'error');

  return {
    valid: !hasErrors && parts.length > 0,
    allWatertight,
    parts,
    issues,
  };
}

/**
 * Exportuje výrobní dokumentaci (STEP, IGES, DXF) po předchozí kontrole
 * geometrické integrity a uzavřenosti těles.
 */
export async function exportValidatedManufacturingStandards(
  request: ValidatedStandardsExportRequest,
): Promise<ValidatedStandardsExportResult> {
  const sceneToValidate =
    request.meshScene ??
    (request.kernelPort?.exportMeshScene
      ? await request.kernelPort.exportMeshScene()
      : undefined);

  let integrityReport: SceneGeometricIntegrityReport | undefined;
  if (sceneToValidate) {
    integrityReport = validateMeshSceneIntegrity(sceneToValidate, {
      minVolumeMm3: request.minVolumeMm3,
    });

    if (request.blockOnIntegrityFailure !== false && !integrityReport.valid) {
      return {
        ok: false,
        assemblyId: request.assembly.id,
        exportedAtIso: new Date().toISOString(),
        artifacts: [],
        integrityReport,
        errors: integrityReport.issues
          .filter((i) => i.severity === 'error')
          .map((i) => i.message_cs),
        warnings: integrityReport.issues
          .filter((i) => i.severity === 'warning')
          .map((i) => i.message_cs),
      };
    }
  }

  const bundle = await exportManufacturingDocumentation({
    ...request,
    meshScene: sceneToValidate,
  });

  return {
    ...bundle,
    integrityReport,
    warnings: integrityReport
      ? [
          ...bundle.warnings,
          ...integrityReport.issues
            .filter((i) => i.severity === 'warning')
            .map((i) => i.message_cs),
        ]
      : bundle.warnings,
  };
}
