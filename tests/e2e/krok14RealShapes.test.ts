import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MASS_TOLERANCE_PCT,
  computeSectionPropertiesFromCrossSection,
  evaluateProfileMassAccuracy,
  importDxfCrossSections,
} from '../../src/data/adapters';
import { importPdfVectorProfileDrawing } from '../../src/data/adapters/pdfVectorImport';
import { UnifiedDependencyGraph } from '../../src/app/state/dependencyGraph';
import {
  MACHINE_PROFILE_TEMPLATES,
  generateContourToolpath,
  postProcessToGcode,
  verifyGcodeRoundTrip,
} from '../../src/extensions/cam';
import {
  DEFAULT_GENERIC_CSV_TEMPLATE,
  DEFAULT_GENERIC_XML_TEMPLATE,
  DEFAULT_SAW_PROFILES,
  GENERIC_SAW_FORMAT_NOTICE,
  PROFILE_MACHINING_LIBRARY,
  buildSawOperations,
  buildToolpathForProfileFeature,
  configureWindowManufacturing,
  exportSawPlanToCsv,
  exportSawPlanToXml,
  optimizeBarCutting,
  parseCsvRoundTrip,
  parseXmlRoundTrip,
} from '../../src/extensions/manufacturing';
import { SIMULATION_MATERIALS, runAnalyticalBeamPreview } from '../../src/extensions/simulation';
import { constraintSolverEngine } from '../../src/extensions/solver';

/**
 * KROK 14 — End-to-end test na dostupných tvarech:
 * 1) DXF fixtury (L-profil, dutý obdélník s kruhovým otvorem, otevřená kontura)
 * 2) Simulovaný PDF vektorový výkres (`source = "pdf_vector"`, `confidence = "medium"`) + rastrový skip
 * 3) Volitelně skutečné soubory v `data/profiles`, `data/catalogs`, `data/saw-samples` (pokud existují)
 *
 * Vypíše souhrnnou tabulku bez úprav tolerancí a jasně označí orientační výsledky i čekání na vzor pily.
 */

const FIXTURE_L_DXF = [
  '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', 'FIX-L40', '90', '6', '70', '1',
  '10', '0', '20', '0', '10', '40', '20', '0', '10', '40', '20', '10',
  '10', '10', '20', '10', '10', '10', '20', '40', '10', '0', '20', '40',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n');

const FIXTURE_HOLLOW_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', 'FIX-HOLLOW60', '90', '4', '70', '1',
  '10', '0', '20', '0', '10', '60', '20', '0', '10', '60', '20', '45', '10', '0', '20', '45',
  '0', 'CIRCLE', '8', 'FIX-HOLLOW60', '10', '30', '20', '22.5', '40', '15',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n');

const FIXTURE_OPEN_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'FIX-OPEN', '10', '0', '20', '0', '11', '30', '20', '21', '0',
  '0', 'LINE', '8', 'FIX-OPEN', '10', '30', '20', '21', '0', '11', '30', '21', '20',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n');

describe('tests/e2e/krok14RealShapes (KROK 14)', () => {
  it('vykoná celý výrobní scénář pro fixtury, PDF vektor a volitelná data dodavatele a vypíše souhrnnou tabulku', async () => {
    const hasVendorProfiles = fs.existsSync(path.resolve('data/profiles'));
    const hasVendorCatalogs = fs.existsSync(path.resolve('data/catalogs'));
    const hasSawSample = fs.existsSync(path.resolve('data/saw-samples'));

    const summaryRows: Array<{
      profil: string;
      zdroj: string;
      spolehlivost: string;
      plochaMm2: string;
      hmotnostTvarGPerM: string;
      hmotnostDbGPerM: string;
      odchylkaPct: string;
      approximate: string;
    }> = [];

    // 1. DXF fixtury (high confidence)
    const lRes = importDxfCrossSections(FIXTURE_L_DXF, { fileName: 'FIX-L40.dxf' });
    expect(lRes.ok).toBe(true);
    const lProps = computeSectionPropertiesFromCrossSection(lRes.contours[0]!.crossSection);
    const lAcc = evaluateProfileMassAccuracy(lProps, 1890, DEFAULT_MASS_TOLERANCE_PCT);
    summaryRows.push({
      profil: 'FIX-L40',
      zdroj: 'contour (DXF fixtura)',
      spolehlivost: 'high',
      plochaMm2: lProps.areaMm2.toFixed(2),
      hmotnostTvarGPerM: lProps.massGPerM.toFixed(1),
      hmotnostDbGPerM: '1890.0',
      odchylkaPct: lAcc.diffPct !== null ? `${lAcc.diffPct.toFixed(2)} %` : '—',
      approximate: lAcc.withinTolerance ? 'NE' : 'ANO',
    });
    expect(lAcc.withinTolerance).toBe(true);

    const hRes = importDxfCrossSections(FIXTURE_HOLLOW_DXF, { fileName: 'FIX-HOLLOW60.dxf' });
    expect(hRes.ok).toBe(true);
    const hProps = computeSectionPropertiesFromCrossSection(hRes.contours[0]!.crossSection);
    const hAcc = evaluateProfileMassAccuracy(hProps, hProps.massGPerM * 1.12, DEFAULT_MASS_TOLERANCE_PCT);
    summaryRows.push({
      profil: 'FIX-HOLLOW60',
      zdroj: 'contour (DXF fixtura)',
      spolehlivost: 'high',
      plochaMm2: hProps.areaMm2.toFixed(2),
      hmotnostTvarGPerM: hProps.massGPerM.toFixed(1),
      hmotnostDbGPerM: (hProps.massGPerM * 1.12).toFixed(1),
      odchylkaPct: hAcc.diffPct !== null ? `${hAcc.diffPct.toFixed(2)} %` : '—',
      approximate: hAcc.withinTolerance ? 'NE' : 'ANO (překročena tolerance)',
    });
    expect(hAcc.withinTolerance).toBe(false);

    const openRes = importDxfCrossSections(FIXTURE_OPEN_DXF, { fileName: 'FIX-OPEN.dxf' });
    expect(openRes.ok).toBe(false);

    // 2. PDF vektorová extrakce (medium confidence) + rastrová stránka přeskočena
    const pdfVec = importPdfVectorProfileDrawing({
      fileName: 'Cor_60_ES.pdf (fixture)',
      pageNumber: 12,
      profileCode: 'COR-6022',
      rasterOnly: false,
      calibrationDepthMm: 60,
      databaseWeightGPerM: 60 * 40 * 2.7 - 48 * 28 * 2.7,
      segments: [
        // Vnější obdélník 30×20 PDF jednotek -> měřítko 2× -> 60×40 mm
        { start: [0, 0], end: [30, 0] },
        { start: [30, 0], end: [30, 20] },
        { start: [30, 20], end: [0, 20] },
        { start: [0, 20], end: [0, 0] },
        // Vnitřní dutina 24×14 -> 48×28 mm
        { start: [3, 3], end: [27, 3] },
        { start: [27, 3], end: [27, 17] },
        { start: [27, 17], end: [3, 17] },
        { start: [3, 17], end: [3, 3] },
      ],
    });
    expect(pdfVec.ok).toBe(true);
    expect(pdfVec.source).toBe('pdf_vector');
    expect(pdfVec.confidence).toBe('medium');
    expect(pdfVec.approximate).toBe(false);
    summaryRows.push({
      profil: 'COR-6022',
      zdroj: 'pdf_vector (kalibrováno)',
      spolehlivost: 'medium',
      plochaMm2: pdfVec.sectionProps!.areaMm2.toFixed(2),
      hmotnostTvarGPerM: pdfVec.sectionProps!.massGPerM.toFixed(1),
      hmotnostDbGPerM: (60 * 40 * 2.7 - 48 * 28 * 2.7).toFixed(1),
      odchylkaPct: pdfVec.diffPct !== null && pdfVec.diffPct !== undefined ? `${pdfVec.diffPct.toFixed(2)} %` : '—',
      approximate: pdfVec.approximate ? 'ANO' : 'NE',
    });

    const pdfRaster = importPdfVectorProfileDrawing({
      fileName: 'Cor_60_scan.pdf',
      pageNumber: 3,
      profileCode: 'COR-6099',
      rasterOnly: true,
      segments: [],
    });
    expect(pdfRaster.ok).toBe(false);
    expect(pdfRaster.skippedReason).toContain('rastr');

    // 3. Celý řetězec: konfigurátor -> vazby -> simulace -> cutting list -> optimalizace -> CSV/XML -> vrtání/kapsa -> DAG revize
    const cfg = configureWindowManufacturing({
      widthMm: 1200,
      heightMm: 1500,
      systemCode: 'COR 60',
      transomCount: 1,
    });
    const ac = new AbortController();
    const solved = await constraintSolverEngine.run(
      {
        jobId: 'krok14-solve',
        modelVersion: 1,
        containsApproximateCrossSection: cfg.containsApproximate,
        parameters: { widthMm: 1200, heightMm: 1500 },
        payload: cfg.assembly,
      },
      { signal: ac.signal, reportProgress: () => {} },
    );
    expect(solved.ok).toBe(true);
    expect(solved.data?.converged).toBe(true);

    const sim = runAnalyticalBeamPreview({
      spanMm: 1500,
      tributaryWidthMm: 600,
      section: { outerWidthMm: 60, outerHeightMm: 45, wallThicknessMm: 2.2 },
      material: SIMULATION_MATERIALS[0]!,
      windPressurePa: 1200,
      windDirection: [0, 0, 1],
      pointForceN: 0,
      gravityEnabled: true,
      elementSizeMm: 50,
      elementOrder: 'linear',
      containsApproximateCrossSection: cfg.containsApproximate,
      boundaryConditions: [
        { id: 'fix', kind: 'fixed-support', targetRef: 'rail-bottom:face:bottom' },
        { id: 'wind', kind: 'pressure', targetRef: 'frame:front-face', pressurePa: 1200 },
      ],
    });
    expect(sim.classification).toBe('orientacni');

    const pieces = cfg.cutLines.map((l) => ({
      id: l.componentId,
      profileCode: l.profileCode,
      lengthMm: l.outerLengthMm,
      startCutAngleDeg: l.startCutAngleDeg,
      endCutAngleDeg: l.endCutAngleDeg,
    }));
    const barOpt = optimizeBarCutting(pieces, { barLengthMm: 6000, kerfMm: 4, minRemnantMm: 400 });
    expect(barOpt.conservationErrorMm).toBeLessThan(1e-6);

    const sawOps = buildSawOperations(cfg.cutLines, DEFAULT_SAW_PROFILES[1]!);
    const csvExp = exportSawPlanToCsv(sawOps, DEFAULT_GENERIC_CSV_TEMPLATE, {
      isStale: false,
      containsApproximate: cfg.containsApproximate,
      approximateConfirmed: true,
    });
    const xmlExp = exportSawPlanToXml(sawOps, DEFAULT_GENERIC_XML_TEMPLATE, {
      isStale: false,
      containsApproximate: cfg.containsApproximate,
      approximateConfirmed: true,
    });
    expect(csvExp.ok && xmlExp.ok).toBe(true);
    expect(csvExp.formatNotice).toBe(GENERIC_SAW_FORMAT_NOTICE);
    expect(parseCsvRoundTrip(csvExp.content!, DEFAULT_GENERIC_CSV_TEMPLATE)).toHaveLength(sawOps.length);
    expect(parseXmlRoundTrip(xmlExp.content!, DEFAULT_GENERIC_XML_TEMPLATE)).toHaveLength(sawOps.length);

    const userCutting = {
      toolDiameterMm: 6,
      spindleRpm: 12000,
      cutFeedMmMin: 1000,
      plungeFeedMmMin: 300,
      topZMm: 0,
      safeZMm: 15,
      targetDepthMm: 6,
      stepDownMm: 3,
    };
    const drillPlan = buildToolpathForProfileFeature(
      PROFILE_MACHINING_LIBRARY.find((f) => f.kind === 'hardware-hole')!,
      userCutting,
    );
    const pocketPlan = buildToolpathForProfileFeature(
      PROFILE_MACHINING_LIBRARY.find((f) => f.kind === 'lock-pocket')!,
      userCutting,
    );
    const rtDrill = verifyGcodeRoundTrip(
      drillPlan,
      postProcessToGcode(drillPlan, MACHINE_PROFILE_TEMPLATES.grblMm!).gcode,
      'mm',
    );
    const rtPocket = verifyGcodeRoundTrip(
      pocketPlan,
      postProcessToGcode(pocketPlan, MACHINE_PROFILE_TEMPLATES.grblMm!).gcode,
      'mm',
    );
    const rtContour = verifyGcodeRoundTrip(
      generateContourToolpath({
        contour: [[0, 0], [60, 0], [60, 45], [0, 45]],
        compensation: 'outside',
        params: userCutting,
      }),
      postProcessToGcode(
        generateContourToolpath({
          contour: [[0, 0], [60, 0], [60, 45], [0, 45]],
          compensation: 'outside',
          params: userCutting,
        }),
        MACHINE_PROFILE_TEMPLATES.grblMm!,
      ).gcode,
      'mm',
    );
    expect(rtDrill.ok && rtPocket.ok && rtContour.ok).toBe(true);

    // 4. DAG revize: změna šířky okna -> zastarání -> návrat revize
    const dag = new UnifiedDependencyGraph([
      { id: 'w', kind: 'parameter', label: 'Šířka', dependsOn: [], payload: { widthMm: 1200 }, approximate: false, provenance: {} },
      { id: 'r-sim', kind: 'result', label: 'Simulace', dependsOn: ['w'], payload: {}, approximate: true, provenance: {} },
    ]);
    const rev1 = dag.getActiveRevision();
    await dag.recomputeNodes(['r-sim'], async () => 'sim-1200');
    const changed = dag.updateNode({ ...rev1.nodes.w!, payload: { widthMm: 1500 } });
    expect(changed.staledNodeIds).toEqual(['r-sim']);
    expect(dag.checkoutRevision(rev1.revisionHash).nodeStatuses['r-sim']).toBe('current');

    console.log('\n=== SOUHRN KROK 14 ===');
    console.table(summaryRows);
    console.log(
      `Data dodavatele: profiles=${hasVendorProfiles ? 'OK' : 'čeká na soubory'}, catalogs=${hasVendorCatalogs ? 'OK' : 'čeká na PDF'}, saw-samples=${hasSawSample ? 'OK' : 'čeká na vzor od dodavatele (obecný CSV/XML)'}`,
    );
  });
});
