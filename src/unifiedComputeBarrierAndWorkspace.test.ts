import { describe, expect, it, vi } from 'vitest';
import type { ProfileRecord } from './data/cortizo/schema';
import { runDagToWebGpuDeformationFrame } from './app/cortizoGpuDeformationBridge';
import { UnifiedWorkspaceDataStore } from './app/unifiedWorkspaceDataStore';
import { WorkspaceShortcutsAndHelpManager } from './app/workspaceShortcutsAndHelp';
import {
  FLOATS_PER_DEFORM_UNIFORM,
  THERMAL_BREAK_ADAPTIVE_WGSL,
  THERMAL_DEFORMATION_COMPUTE_WGSL,
  WebGpuThermalDeformationPipeline,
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

describe('Compute barrier -> deform uniform buffer, unified workspace store & contextual shortcuts', () => {
  it('enforces compute-before-render barrier ordering and binds deformation uniform matrix to vertex shader', async () => {
    expect(THERMAL_BREAK_ADAPTIVE_WGSL).toContain('@group(1) @binding(0) var<uniform> deformUniforms');
    expect(THERMAL_DEFORMATION_COMPUTE_WGSL).toContain('deformMatrixOut');

    const trace: string[] = [];
    const originalGpu = (navigator as Navigator & { gpu?: unknown }).gpu;

    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: async () => ({
          requestDevice: async () => ({
            createShaderModule: () => ({}),
            createBuffer: () => ({ destroy: vi.fn() }),
            createCommandEncoder: () => ({
              beginComputePass: () => {
                trace.push('beginComputePass');
                return { end: () => trace.push('endComputePass') };
              },
              copyBufferToBuffer: () => {
                trace.push('copyBufferToBuffer');
              },
              beginRenderPass: () => {
                trace.push('beginRenderPass');
                return { end: () => trace.push('endRenderPass') };
              },
              finish: () => {
                trace.push('finish');
                return {};
              },
            }),
            queue: {
              writeBuffer: vi.fn(),
              submit: () => trace.push('submit'),
            },
            destroy: vi.fn(),
          }),
        }),
      },
    });

    try {
      const pipeline = new WebGpuThermalDeformationPipeline();
      await pipeline.initialize();
      const baseVertices = new Float32Array([
        0, 0, 0, 1,
        0, 0, 500, 1,
        0, 0, 1000, 1,
      ]);
      const result = pipeline.dispatch({
        instances: [
          {
            nodeId: 'rail-bottom',
            worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            sectionWidthMm: 60,
            sectionHeightMm: 42,
            lengthMm: 1200,
            axialThermalStrain: 0.0008,
            temperatureNorm: 0.85,
            hasThermalBreak: true,
          },
        ],
        baseVertices,
        deformation: {
          axialStrain: 0.0003,
          bendingScaleMm: 2.5,
          ctePerK: 23.4e-6,
          deltaT: 35,
          referenceLengthMm: 1000,
        },
        cameraDistanceMm: 900,
      });

      expect(result.report.computePassEndedBeforeRenderPass).toBe(true);
      expect(result.report.memoryBarrierApplied).toBe(true);
      expect(result.report.uniformBufferBytes).toBe(FLOATS_PER_DEFORM_UNIFORM * 4);
      expect(result.deformUniformBuffer.length).toBe(FLOATS_PER_DEFORM_UNIFORM);
      // z-scale entry in column-major mat4x4<f32> reflects thermal + axial strain
      expect(result.deformUniformBuffer[10]).toBeGreaterThan(1);
      // bending translation in y
      expect(result.deformUniformBuffer[13]).toBe(2.5);

      expect(trace).toEqual([
        'beginComputePass',
        'endComputePass',
        'copyBufferToBuffer',
        'beginRenderPass',
        'endRenderPass',
        'finish',
        'submit',
      ]);

      pipeline.dispose();
    } finally {
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: originalGpu,
      });
    }
  });

  it('shares a single data store across design, simulation, and manufacture with BOM sync and revision rollback', async () => {
    const store = new UnifiedWorkspaceDataStore({
      profiles: [makeProfile('COR-60-FRAME'), makeProfile('COR-60-TRANSOM')],
      initialParams: {
        widthMm: 1200,
        heightMm: 1400,
        ambientTempC: 20,
        designWindForceN: 120,
        coatingThicknessUm: 80,
      },
    });

    const initial = store.getState();
    expect(initial.activeWorkspace).toBe('design');
    expect(initial.availableTools.every((t) => t.availableWithoutExport)).toBe(true);
    expect(initial.revisions.length).toBe(1);
    const rev1 = initial.activeRevisionId;

    // Switch to simulation workspace without exporting data
    const simState = store.switchWorkspace('simulation');
    expect(simState.availableTools.some((t) => t.id === 'tool-thermal-breaks')).toBe(true);

    // Update ambient temp & width -> updates BOM, drawings, revisions, and WebGPU deform buffer
    store.updateSharedParameter('ambientTempC', 55, 'Letní tepelné zatížení');
    const updated = store.updateSharedParameter('widthMm', 1700, 'Rozšíření okna');
    expect(updated.revisions.length).toBe(3);
    expect(updated.drawingDocs[0]!.weightKg).toBeGreaterThan(initial.drawingDocs[0]!.weightKg);
    expect(updated.drawingDocs[0]!.updatedByParamChange).toBe(true);

    const gpuFrame = await runDagToWebGpuDeformationFrame({
      snapshot: updated.snapshot,
      cameraDistanceMm: 1100,
    });
    expect(gpuFrame.report.computePassEndedBeforeRenderPass).toBe(true);
    expect(gpuFrame.report.memoryBarrierApplied).toBe(true);
    expect(gpuFrame.deformUniformBuffer[18]).toBe(35); // deltaT = 55 - 20

    // Switch to manufacture workspace -> immediately sees same revised data
    const mfgState = store.switchWorkspace('manufacture');
    expect(mfgState.availableTools.some((t) => t.id === 'tool-cam-5axis')).toBe(true);
    expect(mfgState.snapshot.camOutput.jointNcPrograms.length).toBeGreaterThan(0);

    // Roll back cleanly to revision 1
    const rolledBack = store.checkoutRevision(rev1);
    expect(rolledBack.activeParams.widthMm).toBe(1200);
    expect(rolledBack.activeParams.ambientTempC).toBe(20);
    expect(rolledBack.drawingDocs[0]!.weightKg).toBe(initial.drawingDocs[0]!.weightKg);
  });

  it('resolves workspace-scoped keyboard shortcuts and contextual help without conflicts', () => {
    const manager = new WorkspaceShortcutsAndHelpManager();

    expect(manager.resolveKeyBinding({ key: 'm' }, 'design')?.commandId).toBe('design.miterJoint');
    expect(manager.resolveKeyBinding({ key: 'm' }, 'manufacture')).toBeNull();
    expect(manager.resolveKeyBinding({ key: 'g' }, 'manufacture')?.commandId).toBe(
      'manufacture.generateNc',
    );
    expect(manager.resolveKeyBinding({ key: 't' }, 'simulation')?.commandId).toBe(
      'simulation.runThermal',
    );
    // Global shortcut works across all workspaces
    expect(manager.resolveKeyBinding({ key: 's', ctrlKey: true }, 'simulation')?.commandId).toBe(
      'project.save',
    );

    const simHelp = manager.getContextualHelp('simulation');
    expect(simHelp.topic?.scope).toBe('simulation');
    expect(simHelp.shortcuts.some((s) => s.commandId === 'simulation.runThermal')).toBe(true);

    // Reject duplicate conflicting key binding in same scope
    expect(() =>
      manager.registerShortcut({
        id: 'sc-conflict',
        commandId: 'design.duplicate',
        scope: 'design',
        keyCombo: 'm',
        label_cs: 'Konfliktní příkaz',
        helpSummary_cs: 'Test konfliktu',
      }),
    ).toThrow(/Konflikt klávesové zkratky/);
  });
});
