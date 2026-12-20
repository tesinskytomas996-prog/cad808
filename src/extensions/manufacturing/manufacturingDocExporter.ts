import {
  exportProjectionToDxf,
  igesFormatCapabilities,
  stepFormatCapabilities,
  validateIgesOutput,
  validateStepHeader,
  type MeshExportScene,
  type ProjectionPlane,
} from '../../data/adapters';
import type { AssemblyDocument } from '../assembly/schema';
import type { CortizoToleranceReport } from './cortizoToleranceValidator';

/**
 * Exportní modul pro výrobní dokumentaci — převádí B-Rep / sestavový model do
 * standardizovaných formátů STEP (ISO 10303-21), IGES 5.3 a DXF (2D průmět).
 *
 * Architektonická izolace: `src/extensions` nesmí přímo importovat OpenCascade.js,
 * proto přijímá volitelný port `BRepExportKernelPort` (napojený na worker v `src/app`).
 * Při běhu bez WASM kernelu vytvoří validované obálkové reprezentace s jasným
 * označením zdroje (`kernel-brep` vs. `assembly-proxy`).
 */

export type ManufacturingDocFormat = 'step' | 'iges' | 'dxf';

export interface BRepExportKernelPort {
  exportStep(): Promise<string>;
  exportIges(): Promise<string>;
  exportMeshScene?(): Promise<MeshExportScene>;
}

export interface ManufacturingDocArtifact {
  readonly format: ManufacturingDocFormat;
  readonly filename: string;
  readonly mimeType: string;
  readonly content: string;
  readonly byteLength: number;
  readonly sourceKind: 'kernel-brep' | 'assembly-proxy';
  readonly validated: boolean;
  readonly warnings: readonly string[];
}

export interface ManufacturingDocExportRequest {
  readonly assembly: AssemblyDocument;
  readonly formats: readonly ManufacturingDocFormat[];
  readonly projectionPlane?: ProjectionPlane;
  readonly kernelPort?: BRepExportKernelPort;
  readonly toleranceReport?: CortizoToleranceReport;
  readonly blockOnToleranceFailure?: boolean;
  readonly meshScene?: MeshExportScene;
}

export interface ManufacturingDocExportBundle {
  readonly ok: boolean;
  readonly assemblyId: string;
  readonly exportedAtIso: string;
  readonly artifacts: readonly ManufacturingDocArtifact[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

function buildAssemblyBoxMeshScene(assembly: AssemblyDocument): MeshExportScene {
  const edgeSegments: Array<{
    readonly edgeId: string;
    readonly points: readonly (readonly [number, number, number])[];
  }> = [];

  const parts = assembly.components.map((comp) => {
    const [cx, cy, cz] = comp.transform.position;
    const hw = comp.sectionWidthMm * 0.5;
    const hh = comp.sectionHeightMm * 0.5;
    const hl = comp.lengthMm * 0.5;

    const minX = cx - hw;
    const maxX = cx + hw;
    const minY = cy - hh;
    const maxY = cy + hh;
    const minZ = cz - hl;
    const maxZ = cz + hl;

    const c000: readonly [number, number, number] = [minX, minY, minZ];
    const c100: readonly [number, number, number] = [maxX, minY, minZ];
    const c110: readonly [number, number, number] = [maxX, maxY, minZ];
    const c010: readonly [number, number, number] = [minX, maxY, minZ];
    const c001: readonly [number, number, number] = [minX, minY, maxZ];
    const c101: readonly [number, number, number] = [maxX, minY, maxZ];
    const c111: readonly [number, number, number] = [maxX, maxY, maxZ];
    const c011: readonly [number, number, number] = [minX, maxY, maxZ];

    const edges: ReadonlyArray<readonly [readonly [number, number, number], readonly [number, number, number]]> = [
      [c000, c100], [c100, c110], [c110, c010], [c010, c000],
      [c001, c101], [c101, c111], [c111, c011], [c011, c001],
      [c000, c001], [c100, c101], [c110, c111], [c010, c011],
    ];
    edges.forEach((pts, idx) => {
      edgeSegments.push({ edgeId: `${comp.id}:edge:${idx}`, points: pts });
    });

    const positions = new Float32Array([
      ...c000, ...c100, ...c110, ...c010,
      ...c001, ...c101, ...c111, ...c011,
    ]);
    const normals = new Float32Array(positions.length);
    const indices = new Uint32Array([
      0, 1, 2, 0, 2, 3,
      4, 6, 5, 4, 7, 6,
    ]);
    return {
      partId: comp.id,
      name: comp.name,
      positions,
      normals,
      indices,
    };
  });

  return {
    name: assembly.name,
    parts,
    edgeSegments,
  };
}

function buildAssemblyStepProxy(assembly: AssemblyDocument): string {
  const ts = new Date().toISOString();
  const componentLines = assembly.components.map(
    (c, idx) =>
      `#${10 + idx}=PRODUCT('${c.id}','${c.profileCode}','Length=${c.lengthMm}mm;Section=${c.sectionWidthMm}x${c.sectionHeightMm}mm',(#1));`,
  );
  return [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('Parametric CAD Assembly Proxy (${assembly.id}) - bez B-Rep kernelu'),'2;1');`,
    `FILE_NAME('${assembly.id}.step','${ts}',('CAD'),(''),'ParametricCAD','','');`,
    "FILE_SCHEMA(('AP203_CONFIG_CONTROLLED_DESIGN'));",
    'ENDSEC;',
    'DATA;',
    "#1=APPLICATION_CONTEXT('configuration controlled 3d designs of mechanical parts and assemblies');",
    ...componentLines,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

function buildAssemblyIgesProxy(assembly: AssemblyDocument): string {
  const pad72 = (text: string) => text.slice(0, 72).padEnd(72, ' ');
  const lines: string[] = [];
  lines.push(`${pad72(`Parametric CAD IGES proxy: ${assembly.id} (${assembly.components.length} components)`)}S      1`);
  lines.push(`${pad72('1H,,1H;,6HExport,4Hnone,2HMM;')}G      1`);
  assembly.components.forEach((comp, idx) => {
    const lineNo = String(idx + 1).padStart(7, ' ');
    lines.push(`${pad72(`110,${comp.id},${comp.profileCode},L=${comp.lengthMm.toFixed(2)}mm;`)}D${lineNo}`);
  });
  lines.push(`${pad72('S      1G      1D      1P      0')}T      1`);
  return lines.join('\n');
}

function byteLengthUtf8(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Vyexportuje výrobní dokumentaci v požadovaných formátech (STEP, IGES, DXF)
 * s validací hlaviček a volitelným zablokováním při porušení tolerancí Cortizo.
 */
export async function exportManufacturingDocumentation(
  request: ManufacturingDocExportRequest,
): Promise<ManufacturingDocExportBundle> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const artifacts: ManufacturingDocArtifact[] = [];
  const safeId = request.assembly.id.replace(/[^\w-]+/g, '_') || 'assembly';

  if (request.blockOnToleranceFailure && request.toleranceReport && !request.toleranceReport.valid) {
    return {
      ok: false,
      assemblyId: request.assembly.id,
      exportedAtIso: new Date().toISOString(),
      artifacts: [],
      errors: [
        `Export výrobní dokumentace zablokován validátorem tolerancí Cortizo (${request.toleranceReport.systemCode}): nalezeny kritické odchylky spojů.`,
      ],
      warnings: request.toleranceReport.violations.map((v) => v.message_cs),
    };
  }

  const plane: ProjectionPlane = request.projectionPlane ?? 'front';

  for (const format of request.formats) {
    if (format === 'step') {
      const fromKernel = Boolean(request.kernelPort);
      const content = request.kernelPort
        ? await request.kernelPort.exportStep()
        : buildAssemblyStepProxy(request.assembly);
      const check = validateStepHeader(content);
      const itemWarnings: string[] = [];
      if (!fromKernel) {
        const msg = 'STEP vygenerován jako sestavová proxy hlavička — pro plný B-Rep připojte OpenCascade.js port.';
        itemWarnings.push(msg);
        warnings.push(msg);
      }
      if (!check.ok) {
        errors.push(check.message ?? 'Neplatná STEP struktura.');
      }
      artifacts.push({
        format: 'step',
        filename: `${safeId}.step`,
        mimeType: stepFormatCapabilities.mimeType,
        content,
        byteLength: byteLengthUtf8(content),
        sourceKind: fromKernel ? 'kernel-brep' : 'assembly-proxy',
        validated: check.ok,
        warnings: itemWarnings,
      });
      continue;
    }

    if (format === 'iges') {
      const fromKernel = Boolean(request.kernelPort);
      const content = request.kernelPort
        ? await request.kernelPort.exportIges()
        : buildAssemblyIgesProxy(request.assembly);
      const valid = validateIgesOutput(content);
      const itemWarnings: string[] = [];
      if (!fromKernel) {
        const msg = 'IGES vygenerován jako sestavová proxy hlavička — pro plný B-Rep připojte OpenCascade.js port.';
        itemWarnings.push(msg);
        warnings.push(msg);
      }
      if (!valid) {
        errors.push('Neplatný výstup IGES 5.3.');
      }
      artifacts.push({
        format: 'iges',
        filename: `${safeId}.iges`,
        mimeType: igesFormatCapabilities.mimeType,
        content,
        byteLength: byteLengthUtf8(content),
        sourceKind: fromKernel ? 'kernel-brep' : 'assembly-proxy',
        validated: valid,
        warnings: itemWarnings,
      });
      continue;
    }

    if (format === 'dxf') {
      const scene =
        request.meshScene ??
        (request.kernelPort?.exportMeshScene
          ? await request.kernelPort.exportMeshScene()
          : buildAssemblyBoxMeshScene(request.assembly));
      const fromKernel = Boolean(request.meshScene || request.kernelPort?.exportMeshScene);
      const content = exportProjectionToDxf(scene, plane);
      const valid = content.includes('SECTION') && content.includes('ENTITIES') && content.includes('EOF');
      const itemWarnings: string[] = [];
      if (!fromKernel) {
        const msg = `DXF průmět (${plane}) vygenerován z obálkových hran sestavy.`;
        itemWarnings.push(msg);
        warnings.push(msg);
      }
      if (!valid) {
        errors.push('Neplatný výstup DXF.');
      }
      artifacts.push({
        format: 'dxf',
        filename: `${safeId}_${plane}.dxf`,
        mimeType: 'application/dxf',
        content,
        byteLength: byteLengthUtf8(content),
        sourceKind: fromKernel ? 'kernel-brep' : 'assembly-proxy',
        validated: valid,
        warnings: itemWarnings,
      });
    }
  }

  return {
    ok: errors.length === 0,
    assemblyId: request.assembly.id,
    exportedAtIso: new Date().toISOString(),
    artifacts,
    errors,
    warnings,
  };
}
