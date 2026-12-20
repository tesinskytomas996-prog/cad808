import { describe, expect, it, vi } from 'vitest';
import { assertCortizoProfileForDag } from './data/cortizo/dagProfileGuards';
import type { ProfileRecord } from './data/cortizo/schema';
import {
  CortizoThermalBridgeCalculator,
  DEFAULT_CORTIZO_THERMAL_CONFIG,
} from './data/cortizo/thermalBridgeCalculator';
import {
  DEFORM_UNIFORM_LAYOUT,
  WebGpuThermalDeformationPipeline,
} from './render/webgpuThermalDeformationPipeline';

function makeValidatedProfile(code: string, system: string, ptmMm?: number) {
  const raw: ProfileRecord = {
    schemaVersion: 1,
    code,
    category: 'frame',
    system,
    type: 'outer_frame',
    descriptionCs: `Profil ${code}`,
    descriptionEs: '',
    weightGPerM: 1620,
    surfaceDm2PerM: 4.5,
    depthMm: ptmMm ? 70 : 45,
    ptmMm,
    note: '',
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [ptmMm ? 70 : 45, 0] },
        { kind: 'line', start: [ptmMm ? 70 : 45, 0], end: [ptmMm ? 70 : 45, 48] },
        { kind: 'line', start: [ptmMm ? 70 : 45, 48], end: [0, 48] },
        { kind: 'line', start: [0, 48], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  };
  return assertCortizoProfileForDag(raw);
}

describe('ThermalConfig conductivity mapping, gradient deformation matrix & reactive bind group', () => {
  it('maps series-specific Cortizo thermal conductivities directly onto profile DAG nodes', () => {
    const calc = new CortizoThermalBridgeCalculator();
    const profiles = [
      makeValidatedProfile('COR-70-FRAME', 'COR 70 Evolution', 32),
      makeValidatedProfile('COR-2000-ALU', 'COR 2000'),
    ];

    const mappings = calc.mapThermalConductivity(profiles, DEFAULT_CORTIZO_THERMAL_CONFIG);
    expect(mappings.length).toBe(2);

    const cor70 = mappings[0]!;
    const cor2000 = mappings[1]!;

    expect(cor70.nodeId).toBe('profile:COR-70-FRAME');
    expect(cor70.thermalBreakLambdaWPerMK).toBe(0.28);
    expect(cor70.sourceOverrideApplied).toBe(true);
    expect(cor70.thermalResistanceM2KPerW).toBeGreaterThan(cor2000.thermalResistanceM2KPerW);

    expect(cor2000.thermalBreakLambdaWPerMK).toBe(160);
    expect(cor2000.hasThermalBreak).toBe(false);
  });

  it('computes gradient-aware 4x4 thermal deformation matrix reflecting axial strain and bending', () => {
    const calc = new CortizoThermalBridgeCalculator();

    const neutral = calc.computeThermalDeformationMatrix({
      lengthMm: 1400,
      sectionHeightMm: 48,
      ctePerK: 23.4e-6,
      exteriorTempC: 20,
      interiorTempC: 20,
      referenceTempC: 20,
    });
    expect(neutral.matrixColMajor[10]).toBe(1);
    expect(neutral.matrixColMajor[13]).toBe(0);
    expect(neutral.thermalBowMm).toBe(0);

    const gradient = calc.computeThermalDeformationMatrix({
      lengthMm: 1400,
      sectionHeightMm: 48,
      ctePerK: 23.4e-6,
      exteriorTempC: -15,
      interiorTempC: 21,
      referenceTempC: 20,
    });
    expect(gradient.gradientDeltaT).toBe(36);
    expect(gradient.thermalBowMm).toBeGreaterThan(0);
    expect(gradient.matrixColMajor[13]).toBeCloseTo(gradient.thermalBowMm, 4);
    expect(gradient.matrixColMajor[6]).toBeCloseTo(gradient.endSlopeRad, 6);
    expect(gradient.matrixColMajor[10]).toBeLessThan(1); // chladnější průměrná teplota -> mírné smrštění
  });

  it('reactively invalidates deform uniform buffer and refreshes @group(1) bind group before render pass', async () => {
    expect(DEFORM_UNIFORM_LAYOUT.group).toBe(1);
    expect(DEFORM_UNIFORM_LAYOUT.binding).toBe(0);
    expect(DEFORM_UNIFORM_LAYOUT.byteLength).toBe(80);

    const trace: string[] = [];
    const createBindGroup = vi.fn(() => {
      trace.push('createBindGroup');
      return { id: `bg-${trace.length}` };
    });
    const setBindGroup = vi.fn((group: number) => {
      trace.push(`setBindGroup:${group}`);
    });
    const originalGpu = (navigator as Navigator & { gpu?: unknown }).gpu;

    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: async () => ({
          requestDevice: async () => ({
            createShaderModule: () => ({}),
            createBuffer: () => ({ destroy: vi.fn() }),
            createBindGroup,
            createCommandEncoder: () => ({
              beginComputePass: () => {
                trace.push('beginComputePass');
                return { end: () => trace.push('endComputePass') };
              },
              copyBufferToBuffer: () => trace.push('copyBufferToBuffer'),
              beginRenderPass: () => {
                trace.push('beginRenderPass');
                return {
                  setBindGroup,
                  end: () => trace.push('endRenderPass'),
                };
              },
              finish: () => ({}),
            }),
            queue: { writeBuffer: vi.fn(), submit: vi.fn() },
            destroy: vi.fn(),
          }),
        }),
      },
    });

    try {
      const calc = new CortizoThermalBridgeCalculator();
      const pipeline = new WebGpuThermalDeformationPipeline();
      await pipeline.initialize();

      const baseVertices = new Float32Array([0, 0, 0, 1, 0, 0, 1200, 1]);
      const instances = [
        {
          nodeId: 'rail-top',
          worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          sectionWidthMm: 70,
          sectionHeightMm: 48,
          lengthMm: 1200,
          axialThermalStrain: 0.0005,
          temperatureNorm: 0.5,
          hasThermalBreak: true,
        },
      ];

      const mat1 = calc.computeThermalDeformationMatrix({
        lengthMm: 1200,
        sectionHeightMm: 48,
        ctePerK: 23.4e-6,
        exteriorTempC: -5,
        interiorTempC: 21,
      });

      // Frame 1: initial upload refreshes @group(1) before render pass
      const f1 = pipeline.dispatch({
        instances,
        baseVertices,
        deformation: {
          axialStrain: 0.0002,
          bendingScaleMm: mat1.thermalBowMm,
          ctePerK: 23.4e-6,
          deltaT: -12,
          referenceLengthMm: 1200,
        },
        cameraDistanceMm: 900,
        deformMatrixOverride: mat1.matrixColMajor,
      });
      expect(f1.report.uniformInvalidated).toBe(true);
      expect(f1.report.bindGroupRefreshed).toBe(true);
      expect(f1.report.bindGroupVersion).toBe(1);
      expect(f1.deformUniformBuffer[13]).toBeCloseTo(mat1.thermalBowMm, 4);
      expect(trace.indexOf('createBindGroup')).toBeLessThan(trace.indexOf('beginRenderPass'));
      expect(setBindGroup).toHaveBeenCalledWith(1, expect.anything());

      // Frame 2: identical matrix -> no unnecessary bind-group rebuild
      const f2 = pipeline.dispatch({
        instances,
        baseVertices,
        deformation: {
          axialStrain: 0.0002,
          bendingScaleMm: mat1.thermalBowMm,
          ctePerK: 23.4e-6,
          deltaT: -12,
          referenceLengthMm: 1200,
        },
        cameraDistanceMm: 900,
        deformMatrixOverride: mat1.matrixColMajor,
      });
      expect(f2.report.uniformInvalidated).toBe(false);
      expect(f2.report.bindGroupRefreshed).toBe(false);
      expect(f2.report.bindGroupVersion).toBe(1);

      // Frame 3: gradient shifts -> automatically invalidates and refreshes @group(1)
      const mat2 = calc.computeThermalDeformationMatrix({
        lengthMm: 1200,
        sectionHeightMm: 48,
        ctePerK: 23.4e-6,
        exteriorTempC: 48,
        interiorTempC: 21,
      });
      const f3 = pipeline.dispatch({
        instances,
        baseVertices,
        deformation: {
          axialStrain: 0.0004,
          bendingScaleMm: mat2.thermalBowMm,
          ctePerK: 23.4e-6,
          deltaT: 28,
          referenceLengthMm: 1200,
        },
        cameraDistanceMm: 900,
        deformMatrixOverride: mat2.matrixColMajor,
      });
      expect(f3.report.uniformInvalidated).toBe(true);
      expect(f3.report.bindGroupRefreshed).toBe(true);
      expect(f3.report.bindGroupVersion).toBe(2);
      expect(createBindGroup).toHaveBeenCalledTimes(2);
      pipeline.dispose();
    } finally {
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: originalGpu,
      });
    }
  });
});
