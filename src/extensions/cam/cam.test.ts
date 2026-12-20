import { describe, expect, it } from 'vitest';
import { createWindowFrameAssembly } from '../assembly/windowFrameSample';
import {
  CAM_SAFETY_WARNING,
  MACHINE_PROFILE_TEMPLATES,
  buildAggregatedCuttingList,
  coreCam2DPlugin,
  exportCuttingListToCsv,
  generateContourToolpath,
  generateDrillToolpath,
  generatePocketToolpath,
  postProcessToGcode,
  toViewportToolpathSegments,
  type UserCuttingParams,
} from './index';

const USER_PARAMS: UserCuttingParams = {
  toolDiameterMm: 6,
  spindleRpm: 12000,
  cutFeedMmMin: 600,
  plungeFeedMmMin: 150,
  safeZMm: 10,
  topZMm: 0,
  targetDepthMm: 4,
  stepDownMm: 2,
};

describe('extensions/cam', () => {
  it('vytvoří agregovaný cutting list z vazeb sestavy (délky, úhly 45°/90°, počty kusů) a export CSV', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const summary = buildAggregatedCuttingList(asm);

    expect(summary.totalPieces).toBe(asm.components.length);
    expect(summary.containsApproximate).toBe(true);
    // Dva svislé profily se stejnou délkou a 45°/45° řezy se spojí do jednoho řádku s quantity >= 2
    expect(summary.rows.some((r) => r.quantity >= 2 && r.startCutAngleDeg === 45 && r.endCutAngleDeg === 45)).toBe(true);
    // Příčník T-spoj má 90°/90°
    expect(summary.rows.some((r) => r.startCutAngleDeg === 90 && r.endCutAngleDeg === 90)).toBe(true);

    const csv = exportCuttingListToCsv(summary);
    expect(csv).toContain('Kód profilu;Délka (mm);Úhel začátku (°);Úhel konce (°);Počet kusů');
    expect(csv).toContain('CELKEM');
    expect(csv).toContain('OBSAHUJE NÁHRADNÍ PRŮŘEZY');
  });

  it('vypočítá přesnou délku konturové dráhy s vnější kompenzací poloměru nástroje', () => {
    // Obdélník 100×50 mm, nástroj Ø6 mm (r = 3 mm) => vnější dráha má obdélník 106×56 mm
    // Obvod jedné vrstvy = 2 * (106 + 56) = 324 mm; 2 průchody (stepDown 2, hloubka 4) => 648 mm řezu!
    const rect: readonly (readonly [number, number])[] = [
      [0, 0],
      [100, 0],
      [100, 50],
      [0, 50],
    ];

    const plan = generateContourToolpath({
      name: 'Vnější obrys',
      contour: rect,
      compensation: 'outside',
      params: USER_PARAMS,
    });

    expect(plan.parametersVerified).toBe(false);
    expect(plan.warnings).toContain(CAM_SAFETY_WARNING);
    expect(plan.stats.cutLengthMm).toBeCloseTo(648, 4);
    // Přísuv: z Z=10 na Z=-2 (12 mm) + z Z=-2 na Z=-4 (2 mm) = 14 mm
    expect(plan.stats.plungeLengthMm).toBeCloseTo(14, 4);
    // Odjezd: z Z=-4 na Z=10 (14 mm)
    expect(plan.stats.retractLengthMm).toBeCloseTo(14, 4);
    // Ověření vnější kompenzace: hranice dráhy musí sahat od [-3, -3] do [103, 53]
    expect(plan.stats.bounds.min[0]).toBeCloseTo(-3, 4);
    expect(plan.stats.bounds.min[1]).toBeCloseTo(-3, 4);
    expect(plan.stats.bounds.max[0]).toBeCloseTo(103, 4);
    expect(plan.stats.bounds.max[1]).toBeCloseTo(53, 4);
    expect(plan.stats.bounds.min[2]).toBeCloseTo(-4, 4);
    expect(plan.stats.bounds.max[2]).toBeCloseTo(10, 4);
  });

  it('kapsování přesně dodrží vnitřní hranice (střed nástroje >= r od stěny) a odmítne příliš velký nástroj', () => {
    const pocket: readonly (readonly [number, number])[] = [
      [0, 0],
      [40, 0],
      [40, 30],
      [0, 30],
    ];
    const r = USER_PARAMS.toolDiameterMm / 2; // 3 mm

    const plan = generatePocketToolpath({
      name: 'Kapsa pro kování',
      boundary: pocket,
      stepOverRatio: 0.5,
      params: USER_PARAMS,
    });

    expect(plan.parametersVerified).toBe(false);
    expect(plan.moves.length).toBeGreaterThan(0);

    // Každý pracovní bod musí zůstat přísně uvnitř [r, 40-r] × [r, 30-r]
    for (const move of plan.moves) {
      expect(move.to[0]).toBeGreaterThanOrEqual(r - 1e-6);
      expect(move.to[0]).toBeLessThanOrEqual(40 - r + 1e-6);
      expect(move.to[1]).toBeGreaterThanOrEqual(r - 1e-6);
      expect(move.to[1]).toBeLessThanOrEqual(30 - r + 1e-6);
      expect(move.to[2]).toBeGreaterThanOrEqual(-USER_PARAMS.targetDepthMm - 1e-6);
      expect(move.to[2]).toBeLessThanOrEqual(USER_PARAMS.safeZMm + 1e-6);
    }

    // Příliš velký nástroj Ø40 mm se do kapsy 40×30 nevejde
    expect(() =>
      generatePocketToolpath({
        boundary: pocket,
        stepOverRatio: 0.5,
        params: { ...USER_PARAMS, toolDiameterMm: 40 },
      }),
    ).toThrow(/příliš velký/);
  });

  it('vygeneruje vrtání s děleným přísuvem (peck drilling) a bezpečnými přejezdy', () => {
    const plan = generateDrillToolpath({
      holes: [
        [10, 10],
        [30, 10],
      ],
      peckDepthMm: 2,
      params: USER_PARAMS, // targetDepth 4 mm => 2 záběry na každý otvor
    });

    const plunges = plan.moves.filter((m) => m.kind === 'plunge');
    const retracts = plan.moves.filter((m) => m.kind === 'retract');
    expect(plunges).toHaveLength(4);
    expect(retracts).toHaveLength(4);
    for (const ret of retracts) {
      expect(ret.to[2]).toBeCloseTo(USER_PARAMS.safeZMm, 6);
    }
    const preview = toViewportToolpathSegments(plan);
    expect(preview).toHaveLength(plan.moves.length);
  });

  it('vygeneruje validní G-kód pro GRBL (mm), Fanuc ISO (čísla řádků, %) i palce (G20) s varováním', async () => {
    const rect: readonly (readonly [number, number])[] = [
      [0, 0],
      [25.4, 0],
      [25.4, 25.4],
      [0, 25.4],
    ];
    const plan = generateContourToolpath({
      name: 'Test čtverec',
      contour: rect,
      compensation: 'center',
      params: { ...USER_PARAMS, targetDepthMm: 2, stepDownMm: 2 },
    });

    const grbl = postProcessToGcode(plan, MACHINE_PROFILE_TEMPLATES.grblMm!);
    expect(grbl.gcode).toContain('G21');
    expect(grbl.gcode).toContain('G90');
    expect(grbl.gcode).toContain('S12000 M3');
    expect(grbl.gcode).toContain('G0 ');
    expect(grbl.gcode).toContain('G1 ');
    expect(grbl.gcode).toContain('M5');
    expect(grbl.gcode).toContain('M30');
    expect(grbl.gcode).toContain('NEOVĚŘENÉ PARAMETRY');

    const fanuc = postProcessToGcode(plan, MACHINE_PROFILE_TEMPLATES.fanucMm!);
    expect(fanuc.gcode.startsWith('%')).toBe(true);
    expect(fanuc.gcode.endsWith('%')).toBe(true);
    expect(fanuc.gcode).toContain('O0001');
    expect(fanuc.gcode).toContain('N10 G21');

    // Převod jednotek na palce (25.4 mm === 1.000 inch)
    const inchResult = postProcessToGcode(plan, {
      ...MACHINE_PROFILE_TEMPLATES.grblMm!,
      units: 'inch',
      name: 'GRBL inch',
    });
    expect(inchResult.gcode).toContain('G20');
    expect(inchResult.gcode).toContain('X1.000 Y0.000');

    // Ověření pluginového rozhraní ICamPostProcessorPlugin
    const pluginRes = await coreCam2DPlugin.generateToolpath({
      documentId: 'doc-1',
      stockMarginMm: 0,
      toolDiameterMm: 6,
      spindleRpm: 12000,
      brepHandle: null,
      contour: rect,
      userCuttingParams: USER_PARAMS,
    } as never);
    expect(pluginRes.gcode).toContain('S12000 M3');
    expect(pluginRes.segments?.length).toBeGreaterThan(0);

    // Chybějící / neplatná bezpečná výška musí selhat
    expect(() =>
      generateContourToolpath({
        contour: rect,
        compensation: 'center',
        params: { ...USER_PARAMS, safeZMm: 0, topZMm: 0 },
      }),
    ).toThrow(/safeZMm/);
  });
});
