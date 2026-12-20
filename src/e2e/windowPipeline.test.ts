import { describe, expect, it } from 'vitest';
import {
  ALUMINUM_DENSITY_G_PER_CM3,
  loadCortizoProfilesFromCsv,
} from '../data/cortizo';
import { createWindowFrameAssembly } from '../extensions/assembly/windowFrameSample';
import {
  MACHINE_PROFILE_TEMPLATES,
  buildAggregatedCuttingList,
  generateContourToolpath,
  postProcessToGcode,
  verifyGcodeRoundTrip,
} from '../extensions/cam';
import { EngineJobRunner, EngineRegistry } from '../extensions/engine/engineCore';
import {
  SIMULATION_MATERIALS,
  computeHollowRectSection,
  runAnalyticalBeamPreview,
} from '../extensions/simulation';
import { constraintSolverEngine } from '../extensions/solver';

/**
 * KROK 10 — End-to-End integrační test celého výrobního řetězce okna.
 *
 * POZNÁMKA: Skutečný katalogový soubor `Cortizo_profily_COR2000_COR60_COR70.xlsx.csv`
 * není v repozitáři přítomen; test používá transparentně označený testovací CSV fixture.
 * Žádné tolerance nejsou uměle upravovány — přesné odchylky se vypisují do výstupu testu.
 */

const TEST_CORTIZO_CSV = [
  'Katalog hliníkových profilů Cortizo (TEST FIXTURE)',
  'Systém COR 60',
  'Export pro E2E test KROK 10',
  'Kód profilu,Kategorie,Český popis,Originální popis (ES),Hmotnost (g/m),Povrch (dm²/m),Poznámka',
  'COR-60-FRAME,COR 60 – Okenní rám,Okenní rám 60 mm,Marco ventana 60,"1 171,26","32,40","Hloubka 60 mm, PTM 24 mm"',
  'COR-60-TRANSOM,COR 60 – Příčník,Středový příčník,Travesaño 60,"1 050,00","29,00","Hloubka 51 mm"',
].join('\n');

describe('e2e/windowPipeline (KROK 10)', () => {
  it('projde celým řetězcem: Cortizo CSV → rám 45° + T-spoj → 6-DOF řešič → simulace → cutting list → G-kód → round-trip → přepočet při změně šířky', async () => {
    // 1. Načtení profilu z testovacího Cortizo CSV
    const csvRes = loadCortizoProfilesFromCsv(TEST_CORTIZO_CSV);
    expect(csvRes.ok).toBe(true);
    const frameProfile = csvRes.records.find((r) => r.code === 'COR-60-FRAME')!;
    expect(frameProfile).toBeDefined();

    // 2. Ověření objemu a hmotnosti vůči databázi při hustotě 2,7 g/cm³
    const section = computeHollowRectSection(
      { outerWidthMm: 60, outerHeightMm: 45, wallThicknessMm: 2.2 },
      ALUMINUM_DENSITY_G_PER_CM3 * 1000,
    );
    const massFromSectionGPerM = section.areaMm2 * ALUMINUM_DENSITY_G_PER_CM3;
    const massDiffPct =
      ((massFromSectionGPerM - frameProfile.weightGPerM) / frameProfile.weightGPerM) * 100;
    console.log(
      `[E2E Hmotnost] průřez=${section.areaMm2.toFixed(2)} mm², výpočet=${massFromSectionGPerM.toFixed(2)} g/m, DB=${frameProfile.weightGPerM.toFixed(2)} g/m, odchylka=${massDiffPct.toFixed(3)} % (zdůvodněná tolerance ±5,0 %)`,
    );
    expect(Math.abs(massDiffPct)).toBeLessThanOrEqual(5.0);

    // 3. Sestava okenního rámu (4 profily, 45° rohy, T-spoj příčníku)
    const initialWidthMm = 1200;
    const heightMm = 1500;
    const assembly1 = createWindowFrameAssembly({
      widthMm: initialWidthMm,
      heightMm,
      sectionWidthMm: 60,
      sectionHeightMm: 45,
      wallThicknessMm: 2.2,
    });

    // 4. Vyřešení vazeb přes sjednocený EngineJobRunner
    const registry = new EngineRegistry().register(constraintSolverEngine);
    const runner = new EngineJobRunner(registry);
    const solveJob1 = await runner.enqueueAndRun(constraintSolverEngine.id, {
      modelVersion: 1,
      containsApproximateCrossSection: true,
      parameters: { widthMm: initialWidthMm, heightMm },
      payload: assembly1,
    });
    expect(solveJob1.output.ok).toBe(true);
    expect(solveJob1.output.provenance.stale).toBe(false);

    // 5. Pevnostní analýza (analytický náhled vs uzavřený Euler–Bernoulliho vzorec)
    const alu = SIMULATION_MATERIALS[0]!;
    const sim1 = runAnalyticalBeamPreview({
      spanMm: heightMm,
      tributaryWidthMm: initialWidthMm * 0.5,
      section: { outerWidthMm: 60, outerHeightMm: 45, wallThicknessMm: 2.2 },
      material: alu,
      windPressurePa: 1200,
      windDirection: [0, 0, 1],
      pointForceN: 0,
      gravityEnabled: false,
      elementSizeMm: 50,
      elementOrder: 'linear',
      containsApproximateCrossSection: true,
      boundaryConditions: [
        { id: 'fix', kind: 'fixed-support', targetRef: 'rail-bottom:face:bottom' },
        { id: 'wind', kind: 'pressure', targetRef: 'frame:front-face', pressurePa: 1200 },
      ],
    });
    expect(sim1.classification).toBe('orientacni');
    expect(sim1.complianceClaimAllowed).toBe(false);

    // Nezávislý analytický přepočet průhybu pro srovnání
    const q = 1200 * 1e-6 * (initialWidthMm * 0.5);
    const E = alu.youngModulusGpa * 1000;
    const I = section.momentOfInertiaIxMm4;
    const expectedDeflMm = (5 * q * heightMm ** 4) / (384 * E * I);
    console.log(
      `[E2E Simulace ORIENTAČNÍ] w_analytic=${expectedDeflMm.toFixed(4)} mm, w_sampled=${sim1.comparison.sampledMaxDeflectionMm.toFixed(4)} mm, odchylka=${sim1.comparison.deflectionRelativeErrorPct.toFixed(4)} %, σ_max=${sim1.maxStressMpa.toFixed(2)} MPa`,
    );
    expect(Math.abs(sim1.maxDisplacementMm - expectedDeflMm)).toBeLessThan(1e-6);

    // 6. Cutting list (úhly 45° a 90°)
    const cl1 = buildAggregatedCuttingList(assembly1);
    const frameRows = cl1.rows.filter((r) => r.profileCode === 'COR-60-FRAME');
    const transomRows = cl1.rows.filter((r) => r.profileCode === 'COR-60-TRANSOM');
    expect(frameRows.every((r) => r.startCutAngleDeg === 45 && r.endCutAngleDeg === 45)).toBe(true);
    expect(transomRows.every((r) => r.startCutAngleDeg === 90 && r.endCutAngleDeg === 90)).toBe(true);
    expect(cl1.containsApproximate).toBe(true);

    // 7. Dráhy nástroje → G-kód → round-trip parser
    const plan1 = generateContourToolpath({
      name: 'Rám E2E kontura',
      contour: [
        [0, 0],
        [60, 0],
        [60, 45],
        [0, 45],
      ],
      compensation: 'outside',
      params: {
        toolDiameterMm: 6,
        spindleRpm: 12000,
        cutFeedMmMin: 1200,
        plungeFeedMmMin: 300,
        topZMm: 0,
        safeZMm: 15,
        targetDepthMm: 6,
        stepDownMm: 3,
      },
    });
    const post1 = postProcessToGcode(plan1, MACHINE_PROFILE_TEMPLATES.grblMm!);
    const rt1 = verifyGcodeRoundTrip(plan1, post1.gcode, 'mm');
    console.log(
      `[E2E G-kód round-trip] ok=${rt1.ok}, moves=${rt1.parsedMoveCount}/${rt1.expectedMoveCount}, maxErr=${rt1.maxCoordinateErrorMm.toFixed(6)} mm`,
    );
    expect(rt1.ok).toBe(true);
    expect(rt1.maxCoordinateErrorMm).toBeLessThan(0.005);

    // 8. Změna šířky okna přepočítá vše a zastará staré výsledky
    const newWidthMm = 1600;
    runner.notifyModelChanged(2);
    const stalePrev = runner.getJob(solveJob1.jobId)?.result;
    expect(stalePrev?.provenance.stale).toBe(true);

    const assembly2 = createWindowFrameAssembly({
      widthMm: newWidthMm,
      heightMm,
      sectionWidthMm: 60,
      sectionHeightMm: 45,
      wallThicknessMm: 2.2,
    });
    const cl2 = buildAggregatedCuttingList(assembly2);
    expect(cl2.totalLengthMm).toBeGreaterThan(cl1.totalLengthMm);

    const sim2 = runAnalyticalBeamPreview({
      spanMm: heightMm,
      tributaryWidthMm: newWidthMm * 0.5,
      section: { outerWidthMm: 60, outerHeightMm: 45, wallThicknessMm: 2.2 },
      material: alu,
      windPressurePa: 1200,
      windDirection: [0, 0, 1],
      pointForceN: 0,
      gravityEnabled: false,
      elementSizeMm: 50,
      elementOrder: 'linear',
      containsApproximateCrossSection: true,
      boundaryConditions: [
        { id: 'fix', kind: 'fixed-support', targetRef: 'rail-bottom:face:bottom' },
        { id: 'wind', kind: 'pressure', targetRef: 'frame:front-face', pressurePa: 1200 },
      ],
    });
    expect(sim2.maxDisplacementMm).toBeGreaterThan(sim1.maxDisplacementMm);
  });
});
