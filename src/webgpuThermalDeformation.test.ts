import { describe, expect, it, vi } from 'vitest';
import type { ProfileRecord } from './data/cortizo/schema';
import { createAssociativeCortizoEngine } from './app/cortizoAssociativeGraph';
import { runDagToWebGpuDeformationFrame } from './app/cortizoGpuDeformationBridge';
import {
  FLOATS_PER_UNIFIED_INSTANCE,
  THERMAL_BREAK_ADAPTIVE_WGSL,
  THERMAL_DEFORMATION_COMPUTE_WGSL,
  WebGpuThermalDeformationPipeline,
  computeThermalBreakSubdivisionLevel,
} from './render/webgpuThermalDeformationPipeline';

function makeProfile(code: string): ProfileRecord {
  return {
    schemaVersion: 1,
    code,
    category: 'frame',
    system: 'COR 60',
    type: 'outer_frame',
    descriptionCs: `Profil ${code}`,
    descriptionEs: '',
    weightGPerM: 1520,
    surfaceDm2PerM: 4.3,
    depthMm: 60,
    ptmMm: 24,
    note: '',
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [60, 0] },
        { kind: 'line', start: [60, 0], end: [60, 42] },
        { kind: 'line', start: [60, 42], end: [0, 42] },
        { kind: 'line', start: [0, 42], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  };
}

describe('WebGPU 1-draw-call instancing, depth test, thermal-break tessellation & compute deformation', () => {
  it('computes adaptive thermal-break subdivision levels based on camera distance', () => {
    const nearTb = computeThermalBreakSubdivisionLevel(250, true);
    const farTb = computeThermalBreakSubdivisionLevel(5500, true);
    const nearNoTb = computeThermalBreakSubdivisionLevel(250, false);

    expect(nearTb).toBeGreaterThan(farTb);
    expect(nearTb).toBeGreaterThan(nearNoTb);
  });

  it('packs DAG binary transforms into a single draw call with depth test and deforms vertices thermally', async () => {
    const engine = createAssociativeCortizoEngine({
      profiles: [makeProfile('COR-60-FRAME'), makeProfile('COR-60-TRANSOM')],
      initialParams: {
        widthMm: 1200,
        heightMm: 1400,
        ambientTempC: 20,
        designWindForceN: 120,
        coatingThicknessUm: 80,
      },
    });

    const refSnap = engine.getSnapshot();
    const refFrame = await runDagToWebGpuDeformationFrame({
      snapshot: refSnap,
      cameraDistanceMm: 800,
      segments: 32,
    });

    expect(refFrame.report.drawCalls).toBe(1);
    expect(refFrame.report.depthTestEnabled).toBe(true);
    expect(refFrame.report.depthFormat).toBe('depth24plus');
    expect(refFrame.report.instanceCount).toBe(refSnap.assembly.components.length);
    expect(refFrame.report.instanceBufferBytes).toBe(
      refSnap.assembly.components.length * FLOATS_PER_UNIFIED_INSTANCE * 4,
    );
    expect(refFrame.report.workgroupsDispatched).toBe(Math.ceil((33 * 2) / 64));
    expect(refFrame.packedInstances.every(Number.isFinite)).toBe(true);

    // Raise ambient temperature -> compute deformation displacement increases noticeably
    const hotSnap = engine.updateParameter('ambientTempC', 60);
    const hotFrame = await runDagToWebGpuDeformationFrame({
      snapshot: hotSnap,
      cameraDistanceMm: 800,
      segments: 32,
    });

    expect(hotFrame.report.maxVertexDisplacementMm).toBeGreaterThan(
      refFrame.report.maxVertexDisplacementMm,
    );
    expect(hotFrame.report.drawCalls).toBe(1);
    expect(hotFrame.deformedVertices.every(Number.isFinite)).toBe(true);
  });

  it('compiles WGSL render & compute shaders and uploads storage buffers when WebGPU is available', async () => {
    const createShaderModule = vi.fn(({ code }: { code: string }) => ({ codeLength: code.length }));
    const createBuffer = vi.fn(() => ({ destroy: vi.fn() }));
    const writeBuffer = vi.fn();
    const destroy = vi.fn();
    const originalGpu = (navigator as Navigator & { gpu?: unknown }).gpu;

    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: async () => ({
          requestDevice: async () => ({
            createShaderModule,
            createBuffer,
            queue: { writeBuffer },
            destroy,
          }),
        }),
      },
    });

    try {
      const pipeline = new WebGpuThermalDeformationPipeline();
      const mode = await pipeline.initialize();
      expect(mode).toBe('webgpu');
      expect(pipeline.getRenderWgsl()).toBe(THERMAL_BREAK_ADAPTIVE_WGSL);
      expect(pipeline.getComputeWgsl()).toBe(THERMAL_DEFORMATION_COMPUTE_WGSL);
      expect(pipeline.getDepthStencilConfig()).toEqual({
        format: 'depth24plus',
        depthWriteEnabled: true,
        depthCompare: 'less',
      });

      const engine = createAssociativeCortizoEngine({
        profiles: [makeProfile('COR-60-FRAME'), makeProfile('COR-60-TRANSOM')],
        initialParams: {
          widthMm: 1200,
          heightMm: 1400,
          ambientTempC: 45,
          designWindForceN: 150,
          coatingThicknessUm: 80,
        },
      });
      const frame = await runDagToWebGpuDeformationFrame({
        snapshot: engine.getSnapshot(),
        cameraDistanceMm: 600,
      });
      expect(frame.report.backendMode).toBe('webgpu');
      expect(frame.report.shaderModuleCreated).toBe(true);
      expect(frame.report.computeModuleCreated).toBe(true);
      expect(createShaderModule).toHaveBeenCalledTimes(4); // 2 init calls across pipeline instances
      expect(writeBuffer).toHaveBeenCalledTimes(5); // instances + baseVertices + deformedVertices + deformStorage + deformUniform
      pipeline.dispose();
      expect(destroy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: originalGpu,
      });
    }
  });
});
