import { describe, expect, it } from 'vitest';
import {
  createCortizoAssociativeDagSession,
  applyLaserSurveyToDagSession,
} from './app/cortizoSlidingDagIntegration';
import { processAndFilterLaserSurvey } from './extensions/assembly';

describe('Laser Survey Integration & Noise Filtering in DAG Graph', () => {
  it('filtruje šum z terénního měření, ověřuje tolerance a audituje odchylky', () => {
    const audit = processAndFilterLaserSurvey({
      surveyBatchId: 'SURVEY-PLZEN-01',
      noiseFilterThresholdMm: 0.3,
      maxAllowableDeviationMm: 10.0,
      rawRecords: [
        { pointId: 'p-1', measuredDeltaXmm: 1.2, measuredDeltaYmm: 0.8, measuredDeltaZmm: 0.1 },
        { pointId: 'p-2', measuredDeltaXmm: 0.15, measuredDeltaYmm: -0.1, measuredDeltaZmm: 0.05 }, // šum pod 0.3 mm
        { pointId: 'p-3', measuredDeltaXmm: 1.4, measuredDeltaYmm: 1.0, measuredDeltaZmm: 0.2 },
      ],
    });

    expect(audit.auditPassed).toBe(true);
    expect(audit.noiseFilteredCount).toBe(1);
    expect(audit.corrections[1]!.noiseFilteredOut).toBe(true);
    expect(audit.corrections[0]!.filteredDeltaXmm).toBe(1.2);
    expect(audit.suggestedWidthDeltaMm).toBeGreaterThan(0);
  });

  it('automaticky synchronizuje laserové odchylky se sjednoceným DAG grafem a aktualizuje kusovník', async () => {
    const sessionInit = await createCortizoAssociativeDagSession({
      systemKey: 'COR-2000-CORREDERA',
      widthMm: 2000,
      heightMm: 2200,
    });

    const syncResult = await applyLaserSurveyToDagSession(sessionInit.session, {
      surveyBatchId: 'SURVEY-BRNO-02',
      noiseFilterThresholdMm: 0.25,
      rawRecords: [
        { pointId: 'corn-tl', measuredDeltaXmm: 2.0, measuredDeltaYmm: 1.5, measuredDeltaZmm: 0 },
        { pointId: 'corn-tr', measuredDeltaXmm: 2.0, measuredDeltaYmm: 1.5, measuredDeltaZmm: 0 },
      ],
    });

    expect(syncResult.auditResult.auditPassed).toBe(true);
    expect(syncResult.updatedWidthMm).toBeGreaterThan(2000);
    expect(syncResult.updatedHeightMm).toBeGreaterThan(2200);
    expect(syncResult.bomAudited).toBe(true);
    expect(syncResult.revisionHash).toBeTruthy();
  });
});
