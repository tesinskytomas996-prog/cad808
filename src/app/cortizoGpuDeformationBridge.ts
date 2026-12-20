import type { AssemblyDocument } from '../extensions/assembly/schema';
import {
  WebGpuThermalDeformationPipeline,
  type UnifiedGraphInstanceRecord,
  type UnifiedWebGpuDispatchReport,
} from '../render/webgpuThermalDeformationPipeline';
import type { AssociativeCortizoSnapshot } from './cortizoAssociativeGraph';

/**
 * Most propojující binární transformační matice a tepelné namáhání z asociativního
 * DAG grafu přímo do jednotné WebGPU pipeline (1 draw call + hloubkový test +
 * adaptivní teselace tepelného mostu + compute shader deformace vrcholů).
 */

const ALUMINUM_CTE_PER_K = 23.4e-6;

function buildComponentWorldMatrix(
  position: readonly [number, number, number],
  rotationDeg: readonly [number, number, number],
): readonly number[] {
  const rz = (rotationDeg[2] * Math.PI) / 180;
  const c = Math.cos(rz);
  const s = Math.sin(rz);
  return [
    c, -s, 0, position[0],
    s,  c, 0, position[1],
    0,  0, 1, position[2],
    0,  0, 0, 1,
  ];
}

/**
 * Vygeneruje základní vrcholovou síť profilu s váhou tepelného mostu (`w = 0..1`).
 */
export function buildProfileBaseVertices(
  lengthMm: number,
  segments = 16,
  sectionHeightMm = 40,
): Float32Array {
  const count = Math.max(4, segments);
  // 2 vrcholy na řez (exteriér / interiér) × (count + 1) řezů
  const totalVertices = (count + 1) * 2;
  const buffer = new Float32Array(totalVertices * 4);

  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    const z = t * lengthMm;
    const thermalWeight = 0.2 + 0.8 * Math.sin(t * Math.PI);

    const extOffset = i * 2 * 4;
    buffer[extOffset + 0] = -sectionHeightMm * 0.5;
    buffer[extOffset + 1] = 0;
    buffer[extOffset + 2] = z;
    buffer[extOffset + 3] = thermalWeight;

    const intOffset = (i * 2 + 1) * 4;
    buffer[intOffset + 0] = sectionHeightMm * 0.5;
    buffer[intOffset + 1] = 0;
    buffer[intOffset + 2] = z;
    buffer[intOffset + 3] = thermalWeight * 0.45;
  }

  return buffer;
}

/**
 * Převádí uzly a komponenty asociativního DAG snímku na jednotný seznam instancí
 * s tepelným přetvořením pro jediný WebGPU draw call.
 */
export function extractUnifiedInstancesFromSnapshot(
  snapshot: AssociativeCortizoSnapshot,
  selectedIds: ReadonlySet<string> = new Set(),
): readonly UnifiedGraphInstanceRecord[] {
  const deltaT = snapshot.thermalStiffness.ambientTempC - snapshot.thermalStiffness.referenceTempC;
  const tempNorm = Math.max(
    0,
    Math.min(1, (snapshot.thermalStiffness.ambientTempC + 20) / 80),
  );
  const asm: AssemblyDocument = snapshot.assembly;

  return asm.components.map((comp) => {
    const bimItem = snapshot.bimBundle.items.find((i) => i.componentId === comp.id);
    const hasThermalBreak =
      bimItem !== undefined && !bimItem.thermalBreakLabel.toLowerCase().includes('bez');
    const axialStrain = ALUMINUM_CTE_PER_K * deltaT;

    return {
      nodeId: comp.id,
      worldMatrix: buildComponentWorldMatrix(comp.transform.position, comp.transform.rotationDeg),
      sectionWidthMm: comp.sectionWidthMm,
      sectionHeightMm: comp.sectionHeightMm,
      lengthMm: comp.lengthMm,
      axialThermalStrain: axialStrain,
      temperatureNorm: tempNorm,
      hasThermalBreak,
      highlight: selectedIds.has(comp.id) ? 1 : 0,
    };
  });
}

/**
 * Inicializuje WebGPU pipeline, nahraje binární transformační matice z DAG grafu
 * do jediného instančního bufferu (1 draw call), spustí compute shader tepelné
 * deformace a vrátí report i deformované vrcholy.
 */
export async function runDagToWebGpuDeformationFrame(input: {
  readonly snapshot: AssociativeCortizoSnapshot;
  readonly cameraDistanceMm?: number;
  readonly selectedIds?: ReadonlySet<string>;
  readonly segments?: number;
}): Promise<{
  readonly report: UnifiedWebGpuDispatchReport;
  readonly packedInstances: Float32Array;
  readonly deformedVertices: Float32Array;
  readonly deformUniformBuffer: Float32Array;
}> {
  const pipeline = new WebGpuThermalDeformationPipeline();
  await pipeline.initialize();

  try {
    const instances = extractUnifiedInstancesFromSnapshot(
      input.snapshot,
      input.selectedIds ?? new Set(),
    );
    const maxLen = Math.max(
      200,
      ...input.snapshot.assembly.components.map((c) => c.lengthMm),
    );
    const deltaT =
      input.snapshot.thermalStiffness.ambientTempC -
      input.snapshot.thermalStiffness.referenceTempC;
    const baseVertices = buildProfileBaseVertices(maxLen, input.segments ?? 32, 40);

    return pipeline.dispatch({
      instances,
      baseVertices,
      deformation: {
        axialStrain: Math.abs(input.snapshot.bimBundle.nonlinearMaxStressMPa) / 69_000,
        bendingScaleMm: Math.min(8, Math.abs(deltaT) * 0.045),
        ctePerK: ALUMINUM_CTE_PER_K,
        deltaT,
        referenceLengthMm: maxLen,
      },
      cameraDistanceMm: input.cameraDistanceMm ?? 1200,
    });
  } finally {
    pipeline.dispose();
  }
}
