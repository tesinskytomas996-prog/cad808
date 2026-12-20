import { describe, expect, it } from 'vitest';
import {
  exportCncToIsoGCode,
  exportElevationToDxf,
  exportElevationToSvg,
} from './app/cortizoCadExport';
import { CortizoCadKernelEngine } from './app/cortizoCadKernelEngine';
import {
  buildSpaydString,
  computeNzuSubsidyAndSavings,
  convertCzechAccountToIban,
} from './app/cortizoNzuAndSpayd';
import {
  applyRemnantsToCuttingPlan,
  createRemnantRecord,
} from './app/cortizoRemnantWarehouse';
import {
  buildConsolidatedGlassOrder,
  buildConsolidatedHardwareOrder,
  buildGlobalCuttingPlan,
  buildOrderPositionFromSnapshot,
  computeOrderTotals,
  createDefaultQuoteSettings,
  createNewOrderRecord,
  exportGlobalCuttingCsv,
  exportOrderToJson,
  parseImportedOrderJson,
} from './app/cortizoOrderManager';

describe('cortizoOrderManager a stavebni fyzika Uw', () => {
  it('spocita energeticky stitek EN ISO 10077-1, zaskleni, kovani i detaily 3D', () => {
    const engine = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 1400,
      delkaMm: 1600,
      glazingThicknessMm: 40,
      showWallOpening: true,
      includeDripCap: true,
      showVenetianBlind: true,
      blindLoweringPct: 60,
      handleStyle: 'security-key',
      sashAction: 'tilt',
    });

    const snap = engine.getSnapshot();
    expect(snap.thermalPhysics.tripleGlazing).toBe(true);
    expect(snap.thermalPhysics.uwWPerM2K).toBeGreaterThan(0.5);
    expect(snap.thermalPhysics.uwWPerM2K).toBeLessThan(2.0);
    expect(snap.hardwareKit.some((i) => i.code === 'BLIND-MOTOR-EXT')).toBe(true);
    expect(snap.hardwareKit.some((i) => i.code === 'DRIP-CAP-ALU')).toBe(true);
    expect(snap.glassCuts.length).toBeGreaterThan(0);
    expect(snap.priceBreakdown.accessoriesCzk).toBeGreaterThan(0);
    expect(snap.proxyMesh.parts.some((p) => p.partId === 'wall-left')).toBe(true);
    expect(snap.proxyMesh.parts.some((p) => p.partId === 'sill-exterior')).toBe(true);
    expect(snap.proxyMesh.parts.some((p) => p.partId === 'drip-cap-bottom')).toBe(true);
    expect(snap.proxyMesh.parts.some((p) => p.partId === 'blind-box')).toBe(true);
    expect(snap.proxyMesh.parts.some((p) => p.partId === 'sash-handle-cyl')).toBe(true);
  });

  it('spocita souhrn zakazky z vice pozic se slevou, marzi, montazi a DPH 12 %', () => {
    const engine = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 1200,
      delkaMm: 1500,
    });
    const pos1 = buildOrderPositionFromSnapshot(engine.getSnapshot(), engine.getParameters(), 0, 'Obyvak jih');
    const pos2 = {
      ...buildOrderPositionFromSnapshot(engine.getSnapshot(), engine.getParameters(), 1, 'Loznice zapad'),
      quantity: 2,
    };
    const settings = {
      ...createDefaultQuoteSettings(),
      marginPct: 15,
      discountPct: 10,
      installationCzk: 8000,
      deliveryCzk: 2000,
      vatRatePct: 12 as const,
    };

    const totals = computeOrderTotals([pos1, pos2], settings);
    expect(totals.positionCount).toBe(2);
    expect(totals.totalQuantity).toBe(3);
    expect(totals.marginCzk).toBeGreaterThan(0);
    expect(totals.materialsExVatCzk).toBe(totals.baseMaterialsExVatCzk + totals.marginCzk);
    expect(totals.discountCzk).toBe(Math.round(totals.materialsExVatCzk * 0.1));
    expect(totals.subtotalExVatCzk).toBe(totals.afterDiscountExVatCzk + 10000);
    expect(totals.vatCzk).toBe(Math.round(totals.subtotalExVatCzk * 0.12));
    expect(totals.grandTotalIncVatCzk).toBe(totals.subtotalExVatCzk + totals.vatCzk);
  });

  it('podporuje balkonove dvere, sit proti hmyzu a meziskelni pricky', () => {
    const engine = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 950,
      delkaMm: 2200,
    });
    const snap = engine.applyPreset('balcony-door');
    expect(snap.hierarchy.hlavniRam.includeThreshold).toBe(true);
    expect(snap.hierarchy.hlavniRam.handleStyle).toBe('long-bar');

    const withDetails = engine.updateParameters({
      includeInsectScreen: true,
      muntinBarsGrid: '2x2',
    });
    expect(withDetails.hardwareKit.some((i) => i.code === 'SCREEN-FRAME-ALU')).toBe(true);
    expect(withDetails.hardwareKit.some((i) => i.code.startsWith('MUNTIN-'))).toBe(true);
    expect(withDetails.proxyMesh.parts.some((p) => p.materialKey === 'insect-screen')).toBe(true);
  });

  it('slouci narez 6000 mm, skla, kovani a umi export/import cele zakazky JSON i CSV', () => {
    const eng1 = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 1200,
      delkaMm: 1500,
      profileFinishId: 'ral-7016',
    });
    const eng2 = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 1200,
      delkaMm: 1500,
      profileFinishId: 'ral-9016',
    });
    const p1 = {
      ...buildOrderPositionFromSnapshot(eng1.getSnapshot(), eng1.getParameters(), 0, 'Obyvak', '1. NP'),
      quantity: 2,
    };
    const p2 = buildOrderPositionFromSnapshot(eng2.getSnapshot(), eng2.getParameters(), 1, 'Kuchyne', '1. NP');
    const settings = { ...createDefaultQuoteSettings(), companyName: 'Test Alu s.r.o.' };

    const plan = buildGlobalCuttingPlan([p1, p2]);
    // Dve ruzne barvy RAL nesmi byt smichany na jedne tyci
    expect(plan.groups.length).toBe(2);
    expect(plan.totalBars).toBeGreaterThanOrEqual(2);
    expect(plan.totalCuts).toBeGreaterThan(p1.cuttingItems.length * 2);

    const glassOrder = buildConsolidatedGlassOrder([p1, p2]);
    expect(glassOrder.length).toBeGreaterThan(0);
    expect(glassOrder.reduce((a, r) => a + r.quantity, 0)).toBe(3);

    const hwOrder = buildConsolidatedHardwareOrder([p1, p2]);
    expect(hwOrder.length).toBeGreaterThan(0);

    const json = exportOrderToJson([p1, p2], settings);
    const parsed = parseImportedOrderJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.state.positions.length).toBe(2);
      expect(parsed.state.settings.companyName).toBe('Test Alu s.r.o.');
    }

    const csv = exportGlobalCuttingCsv([p1, p2], settings);
    expect(csv).toContain('GLOBÁLNÍ NÁŘEZOVÝ PLÁN (6000 mm)');
    expect(csv).toContain('SOUHRNNÁ OBJEDNÁVKA SKEL');
    expect(csv).toContain('SOUHRNNÁ OBJEDNÁVKA KOVÁNÍ');
  });

  it('podporuje bicolor drevodekory, statiku pantu, CNC otvory, DXF/SVG export a zalohovou fakturu', () => {
    const monoEngine = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 1200,
      delkaMm: 1500,
      profileFinishId: 'ral-7016',
      profileFinishInteriorId: 'ral-7016',
    });
    const monoSnap = monoEngine.getSnapshot();
    expect(monoSnap.isBicolor).toBe(false);

    const bicolorEngine = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 1200,
      delkaMm: 1500,
      profileFinishId: 'ral-7016',
      profileFinishInteriorId: 'wood-golden-oak',
    });
    const biSnap = bicolorEngine.getSnapshot();
    expect(biSnap.isBicolor).toBe(true);
    expect(biSnap.profileFinishInterior.isWoodgrain).toBe(true);
    expect(biSnap.proxyMesh.parts.some((p) => p.materialKey === 'aluminum-interior')).toBe(true);
    expect(biSnap.priceBreakdown.finishSurchargeCzk).toBeGreaterThan(
      monoSnap.priceBreakdown.finishSurchargeCzk,
    );

    // Statika kridla a pantu + CNC otvory
    expect(biSnap.structuralCheck.recommendedHinges).toBeGreaterThanOrEqual(2);
    expect(biSnap.cncOperations.some((op) => op.code === 'KL-01')).toBe(true);
    expect(biSnap.cncOperations.some((op) => op.kind === 'drainage')).toBe(true);
    expect(biSnap.cncOperations.some((op) => op.kind === 'hinge')).toBe(true);

    // Export 2D DXF a SVG
    const dxf = exportElevationToDxf(biSnap);
    expect(dxf).toContain('AC1009');
    expect(dxf).toContain('CNC_HOLES');
    expect(dxf).toContain('FRAME');
    const svg = exportElevationToSvg(biSnap);
    expect(svg).toContain('<svg');
    expect(svg).toContain('1200 mm');

    // Vice zakazek a zalohova faktura
    const ord = createNewOrderRecord(2);
    expect(ord.status).toBe('draft');
    const pos = buildOrderPositionFromSnapshot(biSnap, bicolorEngine.getParameters(), 0, 'Obyvak');
    const settings = { ...ord.settings, depositPct: 40 };
    const totals = computeOrderTotals([pos], settings);
    expect(totals.depositIncVatCzk).toBe(Math.round(totals.grandTotalIncVatCzk * 0.4));
    expect(totals.depositIncVatCzk + totals.balanceIncVatCzk).toBe(totals.grandTotalIncVatCzk);
  });

  it('podporuje tripolove okno, HS-portal (300 kg), roh 90°, sklad odrezku, SPAYD QR, NZU a ISO G-kod', () => {
    const engine = new CortizoCadKernelEngine({ profileQuery: 'COR 70', sirkaMm: 1200, delkaMm: 1500 });

    const triple = engine.applyPreset('triple-bay-window');
    expect(triple.sashLayout).toBe('triple-bay');
    expect(triple.proxyMesh.parts.some((p) => p.partId.includes('mullion-left'))).toBe(true);

    const hs = engine.applyPreset('hs-portal');
    expect(hs.sashLayout).toBe('hs-portal');
    expect(hs.structuralCheck.maxHingeLoadKg).toBe(300);
    expect(hs.proxyMesh.parts.some((p) => p.partId.startsWith('sash-front-'))).toBe(true);

    const corner = engine.applyPreset('corner-window');
    expect(corner.sashLayout).toBe('corner-90');
    expect(corner.proxyMesh.parts.some((p) => p.partId === 'corner-post-90')).toBe(true);

    // Export CNC ISO G-kod
    const gcode = exportCncToIsoGCode(corner);
    expect(gcode).toContain('G21');
    expect(gcode).toContain('G90');
    expect(gcode).toContain('T01 M06');
    expect(gcode).toContain('M30');

    // Sklad odrezku - znovupouziti tyce
    const pos = buildOrderPositionFromSnapshot(triple, engine.getParameters(), 0, 'Obyvak');
    const basePlan = buildGlobalCuttingPlan([pos]);
    const group0 = basePlan.groups[0]!;
    const stockRemnants = [
      createRemnantRecord({
        profileId: group0.profileId,
        finishCode: group0.finishCode,
        finishHex: group0.finishHex,
        lengthMm: 5800,
      }),
      createRemnantRecord({
        profileId: group0.profileId,
        finishCode: group0.finishCode,
        finishHex: group0.finishHex,
        lengthMm: 5800,
      }),
    ];
    const opt = applyRemnantsToCuttingPlan(basePlan, stockRemnants);
    expect(opt.savedBars).toBeGreaterThanOrEqual(1);
    expect(opt.reusedRemnants.length).toBeGreaterThanOrEqual(1);

    // SPAYD QR platba a prevod na CZ IBAN (MOD-97)
    const ibanRes = convertCzechAccountToIban('19-2000145399/0800');
    expect(ibanRes.ok).toBe(true);
    if (ibanRes.ok) {
      expect(ibanRes.iban).toBe('CZ6508000000192000145399');
    }
    const spayd = buildSpaydString({
      bankAccount: '19-2000145399/0800',
      amountCzk: 12500.5,
      variableSymbol: '2025001',
      messageCs: 'Záloha okna',
    });
    expect(spayd.ok).toBe(true);
    if (spayd.ok) {
      expect(spayd.spayd).toContain('SPD*1.0');
      expect(spayd.spayd).toContain('AM:12500.50');
      expect(spayd.spayd).toContain('X-VS:2025001');
    }

    // NZU pravidla a strop 250 000 Kc pro NZU Light
    const failNzu = computeNzuSubsidyAndSavings({
      areaM2: 12,
      uwWPerM2K: 1.15,
      program: 'light',
    });
    expect(failNzu.eligible).toBe(false);
    expect(failNzu.supportCzk).toBe(0);

    const cappedNzu = computeNzuSubsidyAndSavings({
      areaM2: 50,
      uwWPerM2K: 0.85,
      program: 'light',
    });
    expect(cappedNzu.eligible).toBe(true);
    expect(cappedNzu.capped).toBe(true);
    expect(cappedNzu.supportCzk).toBe(250000);
    expect(cappedNzu.annualSavingsKwh).toBeGreaterThan(0);
  });
});
