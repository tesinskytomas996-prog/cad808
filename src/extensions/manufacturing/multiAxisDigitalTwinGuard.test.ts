import { describe, expect, it } from 'vitest';
import {
  computeFiveAxisSpindleVector,
  createCortizoTwinObstaclesPreset,
  runMultiAxisDigitalTwinCheck,
} from './multiAxisDigitalTwinGuard';
import type { NcVerificationStep } from './ncDigitalTwinVerifier';

describe('manufacturing/multi-axis-digital-twin-guard', () => {
  it('verifies a collision-free 5-axis toolpath cleanly with positive clamp clearances', () => {
    const scene = createCortizoTwinObstaclesPreset(1200);
    const steps: NcVerificationStep[] = [
      { lineOrOpId: 'OP#0', kind: 'rapid', x: 350, y: 0, z: 75, aDeg: 35, cDeg: 20, feedMmMin: 2400 },
      { lineOrOpId: 'OP#1', kind: 'plunge', x: 350, y: 0, z: 5, aDeg: 35, cDeg: 20, feedMmMin: 600 },
      { lineOrOpId: 'OP#2', kind: 'cut', x: 460, y: 30, z: -12, aDeg: 35, cDeg: 20, feedMmMin: 1100 },
      { lineOrOpId: 'OP#3', kind: 'retract', x: 460, y: 30, z: 75, aDeg: 35, cDeg: 20, feedMmMin: 2400 },
    ];

    const report = runMultiAxisDigitalTwinCheck(steps, scene);
    expect(report.safeToRun).toBe(true);
    expect(report.hasCollisions).toBe(false);
    expect(report.hasSingularities).toBe(false);
    expect(report.hazards.length).toBe(0);
    expect(report.minObservedClearanceMm).toBeGreaterThan(5);
  });

  it('detects tilted spindle head/holder collisions against pneumatic clamp fixtures and worktable', () => {
    const scene = createCortizoTwinObstaclesPreset(1200);
    const steps: NcVerificationStep[] = [
      { lineOrOpId: 'HIT#0', kind: 'rapid', x: 150, y: 0, z: 65, aDeg: 25, cDeg: 0, feedMmMin: 2400 },
      // Nářadí / hlava se zasune přímo nad levý svěrák (x=110..195, z=-18..58)
      { lineOrOpId: 'HIT#1', kind: 'cut', x: 155, y: 0, z: 12, aDeg: 30, cDeg: 0, feedMmMin: 900 },
      // Průnik pod pracovní stůl (Z = -42)
      { lineOrOpId: 'HIT#2', kind: 'cut', x: 420, y: 0, z: -55, aDeg: 0, cDeg: 0, feedMmMin: 900 },
    ];

    const vec = computeFiveAxisSpindleVector(30, 0);
    expect(vec[2]).toBeGreaterThan(0.8);

    const report = runMultiAxisDigitalTwinCheck(steps, scene);
    expect(report.safeToRun).toBe(false);
    expect(report.hasCollisions).toBe(true);
    expect(report.hazards.some((h) => h.obstacleId === 'clamp-left-pneumatic')).toBe(true);
    expect(report.hazards.some((h) => h.code === 'TABLE_COLLISION')).toBe(true);
  });

  it('detects gimbal-lock pole singularity near A ≈ 0° and unsafe rapid-traverse G0 motions', () => {
    const scene = createCortizoTwinObstaclesPreset(1200);
    const steps: NcVerificationStep[] = [
      { lineOrOpId: 'S#0', kind: 'rapid', x: 350, y: 0, z: 65, aDeg: 1.5, cDeg: 0, feedMmMin: 2400 },
      // Otočení C o 95° v pólovém kuželu A = 1.0° -> singularita
      { lineOrOpId: 'S#1', kind: 'cut', x: 352, y: 0, z: 25, aDeg: 1.0, cDeg: 95, feedMmMin: 900 },
      // Nebezpečný vertikální rychloposuv dolů pod Z=15 mm + rotační švih v G0
      { lineOrOpId: 'R#2', kind: 'rapid', x: 352.5, y: 0, z: 6, aDeg: 40, cDeg: 95, feedMmMin: 4000 },
    ];

    const report = runMultiAxisDigitalTwinCheck(steps, scene);
    expect(report.safeToRun).toBe(false);
    expect(report.hasSingularities).toBe(true);
    expect(report.hasRapidWarnings).toBe(true);
    expect(report.hazards.some((h) => h.code === 'SINGULARITY_GIMBAL_LOCK')).toBe(true);
    expect(report.hazards.some((h) => h.code === 'RAPID_LOW_CLEARANCE')).toBe(true);
    expect(report.hazards.some((h) => h.code === 'RAPID_UNSAFE_PLUNGE')).toBe(true);
    expect(report.hazards.some((h) => h.code === 'RAPID_ROTARY_SWING')).toBe(true);
  });
});
