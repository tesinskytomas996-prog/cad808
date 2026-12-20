import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GENERIC_CSV_TEMPLATE,
  DEFAULT_GENERIC_XML_TEMPLATE,
  DEFAULT_SAW_PROFILES,
  PROFILE_MACHINING_LIBRARY,
  buildSawOperations,
  buildToolpathForProfileFeature,
  computeInnerLengthForCutAngles,
  configureWindowManufacturing,
  deriveCsvTemplateFromSample,
  exportSawPlanToCsv,
  exportSawPlanToXml,
  optimizeBarCutting,
  parseCsvRoundTrip,
  parseXmlRoundTrip,
  validateToolpathAgainstMachineLimits,
} from './index';

describe('extensions/manufacturing (KROK 12)', () => {
  it('generuje sestavu a délky řezů pro 45° rám podle pravidel COR 2000, COR 60 a COR 70', () => {
    const cfg60 = configureWindowManufacturing({
      widthMm: 1200,
      heightMm: 1500,
      systemCode: 'COR 60',
      transomCount: 1,
    });
    expect(cfg60.containsApproximate).toBe(true);
    const rail = cfg60.cutLines.find((l) => l.componentId === 'rail-bottom')!;
    expect(rail.outerLengthMm).toBe(1202); // W + allowance (2 mm)
    expect(rail.innerLengthEstimateMm).toBeCloseTo(
      computeInnerLengthForCutAngles(1202, 60, 45, 45),
      4,
    );
    const transom = cfg60.cutLines.find((l) => l.componentId === 'transom-mid')!;
    expect(transom.outerLengthMm).toBe(1080); // 1200 - 2*60
    expect(transom.startCutAngleDeg).toBe(90);

    const cfg70 = configureWindowManufacturing({
      widthMm: 1200,
      heightMm: 1500,
      systemCode: 'COR 70',
      transomCount: 0,
    });
    expect(cfg70.cutLines.some((l) => l.componentId === 'transom-mid')).toBe(false);
    expect(cfg70.cutLines[0]!.outerLengthMm).toBe(1203);
  });

  it('optimalizuje dělení tyčí a přesně splňuje zákon zachování délky (kusy + kerf + zbytky = tyče)', () => {
    const pieces = [
      { id: 'p1', profileCode: 'COR-6022', lengthMm: 2200, startCutAngleDeg: 45, endCutAngleDeg: 45 },
      { id: 'p2', profileCode: 'COR-6022', lengthMm: 2200, startCutAngleDeg: 45, endCutAngleDeg: 45 },
      { id: 'p3', profileCode: 'COR-6022', lengthMm: 1500, startCutAngleDeg: 45, endCutAngleDeg: 45 },
      { id: 'p4', profileCode: 'COR-6022', lengthMm: 1400, startCutAngleDeg: 45, endCutAngleDeg: 45 },
      { id: 'p5', profileCode: 'COR-6022', lengthMm: 1200, startCutAngleDeg: 45, endCutAngleDeg: 45 },
    ];
    const opt = optimizeBarCutting(pieces, {
      barLengthMm: 6000,
      kerfMm: 4,
      minRemnantMm: 500,
    });
    expect(opt.bars.length).toBe(2);
    expect(opt.conservationErrorMm).toBeLessThan(1e-6);
    expect(opt.totalPiecesLengthMm + opt.totalKerfLossMm + opt.totalRemnantMm).toBeCloseTo(
      opt.totalBarLengthMm,
      6,
    );
    expect(opt.utilizationPct).toBeGreaterThan(70);
  });

  it('rozlišuje jednohlavou a dvouhlavou pilu a zajišťuje CSV/XML round-trip + blokaci u zastaralých/nepotvrzených dat', () => {
    const cfg = configureWindowManufacturing({
      widthMm: 1000,
      heightMm: 1200,
      systemCode: 'COR 2000',
      transomCount: 1,
    });
    const singleOps = buildSawOperations(cfg.cutLines, DEFAULT_SAW_PROFILES[0]!);
    const doubleOps = buildSawOperations(cfg.cutLines, DEFAULT_SAW_PROFILES[1]!);

    expect(singleOps[0]!.flipProfileBetweenCuts).toBe(true);
    expect(singleOps[0]!.measurementMode).toBe('single-stop');
    expect(doubleOps[0]!.flipProfileBetweenCuts).toBe(false);
    expect(doubleOps[0]!.measurementMode).toBe('between-heads');

    // Blokace u zastaralých dat
    const blockedStale = exportSawPlanToCsv(doubleOps, DEFAULT_GENERIC_CSV_TEMPLATE, {
      isStale: true,
      containsApproximate: false,
      approximateConfirmed: true,
    });
    expect(blockedStale.ok).toBe(false);
    expect(blockedStale.error).toContain('zastaralé');

    // Blokace bez potvrzení approximate
    const blockedApprox = exportSawPlanToXml(doubleOps, DEFAULT_GENERIC_XML_TEMPLATE, {
      isStale: false,
      containsApproximate: true,
      approximateConfirmed: false,
    });
    expect(blockedApprox.ok).toBe(false);
    expect(blockedApprox.error).toContain('potvrzení');

    // Round-trip CSV i XML + odvozená šablona ze vzoru
    const derived = deriveCsvTemplateFromSample('KOD;LEN;A1;A2', {
      KOD: 'profileCode',
      LEN: 'lengthMm',
      A1: 'head1AngleDeg',
      A2: 'head2AngleDeg',
    });
    const csvOut = exportSawPlanToCsv(doubleOps, derived, {
      isStale: false,
      containsApproximate: true,
      approximateConfirmed: true,
    });
    expect(csvOut.ok).toBe(true);
    expect(csvOut.formatNotice).toContain('obecný formát');
    const parsedCsv = parseCsvRoundTrip(csvOut.content!, derived);
    expect(parsedCsv).toHaveLength(doubleOps.length);
    expect(Number(parsedCsv[0]!.LEN)).toBeCloseTo(1000, 1);

    const xmlOut = exportSawPlanToXml(doubleOps, DEFAULT_GENERIC_XML_TEMPLATE, {
      isStale: false,
      containsApproximate: true,
      approximateConfirmed: true,
    });
    expect(xmlOut.ok).toBe(true);
    const parsedXml = parseXmlRoundTrip(xmlOut.content!, DEFAULT_GENERIC_XML_TEMPLATE);
    expect(parsedXml).toHaveLength(doubleOps.length);
    expect(Number(parsedXml[0]!.Head1Angle)).toBe(45);
  });

  it('generuje dráhy pro vrtací cyklus i kapsu z knihovny prvků a ověřuje limity stroje', () => {
    const hole = PROFILE_MACHINING_LIBRARY.find((f) => f.kind === 'hardware-hole')!;
    const pocket = PROFILE_MACHINING_LIBRARY.find((f) => f.kind === 'lock-pocket')!;
    const userParams = {
      toolDiameterMm: 6,
      spindleRpm: 12000,
      cutFeedMmMin: 1000,
      plungeFeedMmMin: 300,
      topZMm: 0,
      safeZMm: 15,
      targetDepthMm: 8,
      stepDownMm: 4,
    };

    const drillPlan = buildToolpathForProfileFeature(hole, userParams);
    expect(drillPlan.moves.filter((m) => m.kind === 'plunge').length).toBeGreaterThanOrEqual(2);

    const pocketPlan = buildToolpathForProfileFeature(pocket, userParams, 0.45);
    expect(pocketPlan.stats.cutLengthMm).toBeGreaterThan(0);
    expect(pocketPlan.stats.bounds.min[2]).toBeCloseTo(-pocket.depthMm, 3);

    const limitOk = validateToolpathAgainstMachineLimits(pocketPlan, {
      maxXMm: 500,
      maxYMm: 500,
      maxZMm: 200,
      maxRpm: 24000,
      maxFeedMmMin: 5000,
    });
    expect(limitOk.ok).toBe(true);
  });
});
