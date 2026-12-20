import { describe, expect, it, vi } from 'vitest';
import { CortizoProfileBoundaryParser } from './data/cortizo/profileBoundaryParser';
import type { ProfileRecord } from './data/cortizo/schema';
import { createWindowFrameAssembly } from './extensions/assembly/windowFrameSample';
import {
  buildIsothermAndFiveAxisGraph,
  verifyAssociativeAssemblyInWebGpu,
} from './app/cortizoWebGpuVerification';

function makeProfile(
  code: string,
  source: 'contour' | 'equivalent',
  ptmMm = 24,
): ProfileRecord {
  const base: ProfileRecord = {
    schemaVersion: 1,
    code,
    category: 'frame',
    system: ptmMm > 0 ? 'COR 60' : 'COR 2000',
    type: 'outer_frame',
    descriptionCs: `Profil ${code}`,
    descriptionEs: '',
    weightGPerM: 1520,
    surfaceDm2PerM: 4.3,
    depthMm: 60,
    ptmMm: ptmMm > 0 ? ptmMm : undefined,
    note: '',
  };

  if (source === 'equivalent') return base;
  return {
    ...base,
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [64, 0] },
        { kind: 'line', start: [64, 0], end: [64, 44] },
        { kind: 'line', start: [64, 44], end: [0, 44] },
        { kind: 'line', start: [0, 44], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  };
}

describe('CortizoProfileBoundaryParser, isotherm DAG, 5-axis contracts & WebGPU pipeline', () => {
  it('loads geometric sections and projects isotherm points across PA66 thermal break', () => {
    const parser = new CortizoProfileBoundaryParser();

    const verified = parser.loadGeometricSection(makeProfile('COR-60-FRAME', 'contour', 24));
    expect(verified.boundary.widthMm).toBe(64);
    expect(verified.boundary.heightMm).toBe(44);
    expect(verified.boundary.hasThermalBreak).toBe(true);
    expect(verified.boundary.verifiedFromCatalog).toBe(true);
    expect(verified.warnings_cs.length).toBe(0);

    const payload = parser.mapToBoundaryPayload(verified, -10, 21);
    expect(payload.isotherms.length).toBe(9);
    expect(payload.isotherms[0]!.zone).toBe('exterior_alu');
    expect(payload.isotherms[payload.isotherms.length - 1]!.zone).toBe('interior_alu');
    expect(payload.isotherms.some((p) => p.zone === 'thermal_break_pa66')).toBe(true);
    expect(payload.isothermMinTempC).toBeLessThan(-5);
    expect(payload.isothermMaxTempC).toBeGreaterThan(18);
    expect(payload.thermalBridgeRisk).toBe(false);

    // Equivalent profile emits honest fallback warning
    const fallback = parser.loadGeometricSection(makeProfile('COR-60-TRANSOM', 'equivalent', 0));
    expect(fallback.boundary.verifiedFromCatalog).toBe(false);
    expect(fallback.warnings_cs.length).toBeGreaterThan(0);

    // Uninsulated profile flags thermal bridge risk
    const coldNoBreak = parser.mapToBoundaryPayload(
      parser.loadGeometricSection(makeProfile('COR-2000-ALU', 'contour', 0)),
      -10,
      21,
    );
    expect(coldNoBreak.thermalBridgeRisk).toBe(true);
  });

  it('links profile boundaries, isotherm DAG nodes, and 5-axis miter NC operations', () => {
    const assembly = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1400 });
    const result = buildIsothermAndFiveAxisGraph({
      profiles: [
        makeProfile('COR-60-FRAME', 'contour', 24),
        makeProfile('COR-60-TRANSOM', 'contour', 20),
      ],
      assembly,
      exteriorTempC: -5,
      interiorTempC: 21,
      coatingThicknessUm: 100,
    });

    const nodes = result.graph.getActiveRevision().nodes;
    expect(nodes['profile:COR-60-FRAME']).toBeDefined();
    expect(nodes['boundary:COR-60-FRAME']).toBeDefined();
    expect(nodes['isotherm:COR-60-FRAME']).toBeDefined();
    expect(nodes['isotherm:COR-60-FRAME']!.dependsOn).toContain('boundary:COR-60-FRAME');

    const miterOp = result.ncOperations.find((op) => op.jointId === 'miter-bl');
    expect(miterOp).toBeDefined();
    expect(miterOp!.boundaryWidthMm).toBe(64);
    expect(miterOp!.boundaryHeightMm).toBe(44);
    expect(miterOp!.thermalBreakCenterMm).toBe(32);
    expect(miterOp!.trajectory.length).toBe(4);
    expect(miterOp!.gcode).toContain('COATING_COMP=0.2mm');
    expect(nodes['nc5axis:miter-bl']!.dependsOn).toEqual([
      'boundary:COR-60-FRAME',
      'isotherm:COR-60-FRAME',
    ]);
  });

  it('verifies assembly instance buffers in headless fallback and native WebGPU WGSL path', async () => {
    const assembly = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1400 });

    // 1. Default Node.js headless buffer verification
    const headlessReport = await verifyAssociativeAssemblyInWebGpu({ assembly });
    expect(headlessReport.backendMode).toBe('headless-buffer-only');
    expect(headlessReport.buffersValid).toBe(true);
    expect(headlessReport.bufferValidationErrors).toEqual([]);
    expect(headlessReport.renderedComponentCount).toBe(assembly.components.length);
    expect(headlessReport.profileBatchCount).toBe(2);
    expect(headlessReport.totalFloatsVerified).toBe(assembly.components.length * 20);

    // 2. Native WebGPU shader & storage buffer upload path (stubbed navigator.gpu)
    const createShaderModule = vi.fn(() => ({ label: 'wgsl-profile-shader' }));
    const writeBuffer = vi.fn();
    const createBuffer = vi.fn(() => ({ destroy: vi.fn() }));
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
      const gpuReport = await verifyAssociativeAssemblyInWebGpu({ assembly });
      expect(gpuReport.backendMode).toBe('webgpu');
      expect(gpuReport.buffersValid).toBe(true);
      expect(createShaderModule).toHaveBeenCalledTimes(1);
      expect(writeBuffer).toHaveBeenCalledTimes(2);
      expect(destroy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: originalGpu,
      });
    }
  });
});
