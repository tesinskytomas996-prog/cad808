import type {
  CortizoCuttingItem,
  CortizoEnergyClass,
  CortizoGlassCutSpec,
  CortizoHardwareKitItem,
  CortizoKernelParameters,
  CortizoKernelSnapshot,
  CortizoSashLayout,
} from './cortizoCadKernelEngine';

export const CORTIZO_ORDERS_STORAGE_KEY = 'cortizo:order-quote-v1';
export const CORTIZO_ORDERS_ARCHIVE_KEY = 'cortizo:orders-archive-v2';
export const DEFAULT_ALU_PRICE_PER_KG_CZK = 185;

export type CortizoOrderStatus =
  | 'draft'
  | 'sent'
  | 'approved'
  | 'production'
  | 'mounted'
  | 'archived';

export const CORTIZO_ORDER_STATUS_META: ReadonlyArray<{
  readonly id: CortizoOrderStatus;
  readonly labelCs: string;
  readonly badgeClass: string;
}> = [
  { id: 'draft', labelCs: 'Koncept', badgeClass: 'bg-slate-600 text-white' },
  { id: 'sent', labelCs: 'Odesláno', badgeClass: 'bg-sky-600 text-white' },
  { id: 'approved', labelCs: 'Schváleno', badgeClass: 'bg-emerald-600 text-white' },
  { id: 'production', labelCs: 'Ve výrobě', badgeClass: 'bg-amber-500 text-slate-950' },
  { id: 'mounted', labelCs: 'Namontováno', badgeClass: 'bg-violet-600 text-white' },
  { id: 'archived', labelCs: 'Archiv', badgeClass: 'bg-slate-800 text-slate-300' },
];

export interface CortizoOrderPosition {
  readonly id: string;
  readonly code: string;
  readonly label: string;
  readonly roomNote: string;
  readonly quantity: number;
  readonly params: CortizoKernelParameters;
  readonly systemName: string;
  readonly profileId: string;
  readonly sashLayout: CortizoSashLayout;
  readonly includeFanlight: boolean;
  readonly fanlightHeightMm: number;
  readonly includeThreshold: boolean;
  readonly includeDripCap: boolean;
  readonly showVenetianBlind: boolean;
  readonly includeInsectScreen?: boolean;
  readonly muntinBarsGrid?: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly depthMm: number;
  readonly glazingThicknessMm: number;
  readonly finishCode: string;
  readonly finishLabel: string;
  readonly finishHex: string;
  readonly finishInteriorCode?: string;
  readonly finishInteriorHex?: string;
  readonly glassLabel: string;
  readonly glassHex: string;
  readonly glassOpacity: number;
  readonly uwWPerM2K: number;
  readonly energyClass: CortizoEnergyClass;
  readonly acousticRwDb: number;
  readonly areaM2: number;
  readonly massKg: number;
  readonly unitPriceExVatCzk: number;
  readonly profilesBaseCzk?: number;
  readonly glazingBaseCzk?: number;
  readonly hardwareKit: readonly CortizoHardwareKitItem[];
  readonly glassCuts: readonly CortizoGlassCutSpec[];
  readonly cuttingItems: readonly CortizoCuttingItem[];
  readonly createdAtIso: string;
}

export interface CortizoQuoteSettings {
  readonly quoteNumber: string;
  readonly companyName: string;
  readonly companyIco: string;
  readonly companyDic: string;
  readonly companyPhone: string;
  readonly companyAddress: string;
  readonly customerName: string;
  readonly customerEmail: string;
  readonly customerAddress: string;
  readonly projectTitle: string;
  readonly marginPct: number;
  readonly aluPricePerKgCzk: number;
  readonly glazingMultiplierPct: number;
  readonly installationCzk: number;
  readonly deliveryCzk: number;
  readonly discountPct: number;
  readonly vatRatePct: 12 | 21;
  readonly validDays: number;
  readonly depositPct: number;
  readonly depositDueDate: string;
  readonly productionDate: string;
  readonly mountDate: string;
  readonly bankAccount: string;
  readonly notes: string;
}

export interface CortizoOrderRecord {
  readonly id: string;
  readonly status: CortizoOrderStatus;
  readonly positions: readonly CortizoOrderPosition[];
  readonly settings: CortizoQuoteSettings;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export interface CortizoOrdersWorkspaceState {
  readonly version: 2;
  readonly activeOrderId: string;
  readonly orders: readonly CortizoOrderRecord[];
}

export interface CortizoOrderTotals {
  readonly positionCount: number;
  readonly totalQuantity: number;
  readonly totalAreaM2: number;
  readonly totalMassKg: number;
  readonly avgUwWPerM2K: number;
  readonly baseMaterialsExVatCzk: number;
  readonly pricingAdjustmentCzk: number;
  readonly marginCzk: number;
  readonly materialsExVatCzk: number;
  readonly discountCzk: number;
  readonly afterDiscountExVatCzk: number;
  readonly installationCzk: number;
  readonly deliveryCzk: number;
  readonly subtotalExVatCzk: number;
  readonly vatCzk: number;
  readonly grandTotalIncVatCzk: number;
  readonly depositIncVatCzk: number;
  readonly balanceIncVatCzk: number;
}

export interface GlobalCuttingCut {
  readonly originCode: string;
  readonly originLabel: string;
  readonly partCode: string;
  readonly labelCs: string;
  readonly lengthMm: number;
  readonly leftAngleDeg: 45 | 90;
  readonly rightAngleDeg: 45 | 90;
}

export interface GlobalCuttingBar {
  readonly barNumber: number;
  readonly stockLengthMm: number;
  readonly usedMm: number;
  readonly wasteMm: number;
  readonly fillPct: number;
  readonly cuts: readonly GlobalCuttingCut[];
}

export interface GlobalCuttingGroup {
  readonly groupKey: string;
  readonly profileId: string;
  readonly finishCode: string;
  readonly finishLabel: string;
  readonly finishHex: string;
  readonly stockLengthMm: number;
  readonly sawKerfMm: number;
  readonly totalCuts: number;
  readonly totalBars: number;
  readonly totalUsedMm: number;
  readonly totalWasteMm: number;
  readonly wastePct: number;
  readonly bars: readonly GlobalCuttingBar[];
}

export interface GlobalCuttingPlan {
  readonly stockLengthMm: number;
  readonly sawKerfMm: number;
  readonly totalBars: number;
  readonly totalCuts: number;
  readonly totalUsedMm: number;
  readonly totalWasteMm: number;
  readonly wastePct: number;
  readonly groups: readonly GlobalCuttingGroup[];
}

export interface ConsolidatedGlassRow {
  readonly key: string;
  readonly glassLabel: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly thicknessMm: number;
  readonly quantity: number;
  readonly unitAreaM2: number;
  readonly totalAreaM2: number;
  readonly origins: readonly string[];
}

export interface ConsolidatedHardwareRow {
  readonly code: string;
  readonly labelCs: string;
  readonly unit: 'ks' | 'sada' | 'm';
  readonly quantity: number;
  readonly origins: readonly string[];
}

export interface PersistedOrderState {
  readonly version: 1;
  readonly positions: readonly CortizoOrderPosition[];
  readonly settings: CortizoQuoteSettings;
}

export function createDefaultQuoteSettings(seq = 1): CortizoQuoteSettings {
  const year = new Date().getFullYear();
  const plusDays = (d: number) => {
    const dt = new Date();
    dt.setDate(dt.getDate() + d);
    return dt.toISOString().slice(0, 10);
  };
  return {
    quoteNumber: `CN-${year}-${String(seq).padStart(3, '0')}`,
    companyName: 'AluStudio s.r.o.',
    companyIco: '12345678',
    companyDic: 'CZ12345678',
    companyPhone: '+420 777 123 456',
    companyAddress: 'Průmyslová 42, 198 00 Praha 9',
    customerName: '',
    customerEmail: '',
    customerAddress: '',
    projectTitle: seq === 1 ? 'Nová zakázka Cortizo' : `Zakázka Cortizo #${seq}`,
    marginPct: 0,
    aluPricePerKgCzk: DEFAULT_ALU_PRICE_PER_KG_CZK,
    glazingMultiplierPct: 100,
    installationCzk: 0,
    deliveryCzk: 0,
    discountPct: 0,
    vatRatePct: 21,
    validDays: 30,
    depositPct: 40,
    depositDueDate: plusDays(14),
    productionDate: plusDays(35),
    mountDate: plusDays(49),
    bankAccount: '123456789/0100',
    notes: 'Dodací lhůta 5–7 týdnů od zaměření a schválení výkresů. Záruka 5 let na profily a povrchovou úpravu.',
  };
}

export function createNewOrderRecord(seq = 1): CortizoOrderRecord {
  const now = new Date().toISOString();
  return {
    id: `ord-${Date.now()}-${seq}-${Math.floor(Math.random() * 10000)}`,
    status: 'draft',
    positions: [],
    settings: createDefaultQuoteSettings(seq),
    createdAtIso: now,
    updatedAtIso: now,
  };
}

export function buildOrderPositionFromSnapshot(
  snapshot: CortizoKernelSnapshot,
  params: CortizoKernelParameters,
  existingCount: number,
  labelOverride?: string,
  roomNote = '',
): CortizoOrderPosition {
  const f = snapshot.hierarchy.hlavniRam;
  const idx = existingCount + 1;
  const code = `P-${String(idx).padStart(2, '0')}`;
  const defaultLabel = `${f.name} ${f.sirkaMm}×${f.delkaMm} mm`;
  return {
    id: `pos-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    code,
    label: (labelOverride?.trim() || defaultLabel).slice(0, 80),
    roomNote: roomNote.trim(),
    quantity: 1,
    params: { ...params },
    systemName: f.name,
    profileId: f.profileId,
    sashLayout: f.sashLayout,
    includeFanlight: f.includeFanlight,
    fanlightHeightMm: f.fanlightHeightMm,
    includeThreshold: f.includeThreshold,
    includeDripCap: f.includeDripCap,
    showVenetianBlind: f.showVenetianBlind,
    includeInsectScreen: f.includeInsectScreen,
    muntinBarsGrid: f.muntinBarsGrid,
    widthMm: f.sirkaMm,
    heightMm: f.delkaMm,
    depthMm: f.hloubkaMm,
    glazingThicknessMm: f.glazingThicknessMm,
    finishCode: snapshot.profileFinish.code,
    finishLabel: snapshot.profileFinish.labelCs,
    finishHex: snapshot.profileFinish.colorHex,
    finishInteriorCode: snapshot.profileFinishInterior.code,
    finishInteriorHex: snapshot.profileFinishInterior.colorHex,
    glassLabel: snapshot.glassType.labelCs,
    glassHex: snapshot.glassType.colorHex,
    glassOpacity: snapshot.glassType.opacity,
    uwWPerM2K: snapshot.thermalPhysics.uwWPerM2K,
    energyClass: snapshot.thermalPhysics.energyClass,
    acousticRwDb: snapshot.thermalPhysics.acousticRwDb,
    areaM2: Math.round(((f.sirkaMm * f.delkaMm) / 1_000_000) * 100) / 100,
    massKg: snapshot.totalMassKg,
    unitPriceExVatCzk: snapshot.priceBreakdown.subtotalExVatCzk,
    profilesBaseCzk: snapshot.priceBreakdown.profilesCzk,
    glazingBaseCzk: snapshot.priceBreakdown.glazingCzk,
    hardwareKit: snapshot.hardwareKit,
    glassCuts: snapshot.glassCuts,
    cuttingItems: snapshot.cuttingPlan.items,
    createdAtIso: new Date().toISOString(),
  };
}

export function computeAdjustedUnitPriceExVat(
  pos: CortizoOrderPosition,
  settings: CortizoQuoteSettings,
): number {
  const aluRatio = Math.max(0.4, (settings.aluPricePerKgCzk || DEFAULT_ALU_PRICE_PER_KG_CZK) / DEFAULT_ALU_PRICE_PER_KG_CZK);
  const glazingRatio = Math.max(0.4, (settings.glazingMultiplierPct || 100) / 100);
  const marginPct = Math.max(0, Math.min(80, settings.marginPct || 0));

  const profilesBase = pos.profilesBaseCzk ?? pos.unitPriceExVatCzk * 0.36;
  const glazingBase = pos.glazingBaseCzk ?? pos.unitPriceExVatCzk * 0.24;
  const adjusted =
    pos.unitPriceExVatCzk +
    profilesBase * (aluRatio - 1) +
    glazingBase * (glazingRatio - 1);

  return Math.max(0, Math.round(adjusted * (1 + marginPct / 100)));
}

export function computeOrderTotals(
  positions: readonly CortizoOrderPosition[],
  settings: CortizoQuoteSettings,
): CortizoOrderTotals {
  let totalQuantity = 0;
  let totalAreaM2 = 0;
  let totalMassKg = 0;
  let weightedUwSum = 0;
  let baseMaterialsExVatCzk = 0;
  let adjustedBeforeMarginCzk = 0;

  const aluRatio = Math.max(0.4, (settings.aluPricePerKgCzk || DEFAULT_ALU_PRICE_PER_KG_CZK) / DEFAULT_ALU_PRICE_PER_KG_CZK);
  const glazingRatio = Math.max(0.4, (settings.glazingMultiplierPct || 100) / 100);
  const marginPct = Math.max(0, Math.min(80, settings.marginPct || 0));

  for (const pos of positions) {
    const qty = Math.max(1, Math.round(pos.quantity));
    totalQuantity += qty;
    totalAreaM2 += pos.areaM2 * qty;
    totalMassKg += pos.massKg * qty;
    weightedUwSum += pos.uwWPerM2K * pos.areaM2 * qty;
    baseMaterialsExVatCzk += pos.unitPriceExVatCzk * qty;

    const profilesBase = pos.profilesBaseCzk ?? pos.unitPriceExVatCzk * 0.36;
    const glazingBase = pos.glazingBaseCzk ?? pos.unitPriceExVatCzk * 0.24;
    const unitAdjusted =
      pos.unitPriceExVatCzk +
      profilesBase * (aluRatio - 1) +
      glazingBase * (glazingRatio - 1);
    adjustedBeforeMarginCzk += Math.max(0, unitAdjusted) * qty;
  }

  const pricingAdjustmentCzk = Math.round(adjustedBeforeMarginCzk - baseMaterialsExVatCzk);
  const marginCzk = Math.round((adjustedBeforeMarginCzk * marginPct) / 100);
  const materialsExVatCzk = Math.round(adjustedBeforeMarginCzk + marginCzk);

  const discountPct = Math.max(0, Math.min(40, settings.discountPct || 0));
  const discountCzk = Math.round((materialsExVatCzk * discountPct) / 100);
  const afterDiscountExVatCzk = Math.max(0, materialsExVatCzk - discountCzk);
  const installationCzk = Math.max(0, Math.round(settings.installationCzk || 0));
  const deliveryCzk = Math.max(0, Math.round(settings.deliveryCzk || 0));
  const subtotalExVatCzk = afterDiscountExVatCzk + installationCzk + deliveryCzk;
  const vatCzk = Math.round((subtotalExVatCzk * settings.vatRatePct) / 100);
  const grandTotalIncVatCzk = subtotalExVatCzk + vatCzk;
  const depositPct = Math.max(0, Math.min(100, settings.depositPct ?? 40));
  const depositIncVatCzk = Math.round((grandTotalIncVatCzk * depositPct) / 100);
  const balanceIncVatCzk = Math.max(0, grandTotalIncVatCzk - depositIncVatCzk);

  return {
    positionCount: positions.length,
    totalQuantity,
    totalAreaM2: Math.round(totalAreaM2 * 100) / 100,
    totalMassKg: Math.round(totalMassKg * 10) / 10,
    avgUwWPerM2K: totalAreaM2 > 0 ? Math.round((weightedUwSum / totalAreaM2) * 100) / 100 : 0,
    baseMaterialsExVatCzk: Math.round(baseMaterialsExVatCzk),
    pricingAdjustmentCzk,
    marginCzk,
    materialsExVatCzk,
    discountCzk,
    afterDiscountExVatCzk,
    installationCzk,
    deliveryCzk,
    subtotalExVatCzk,
    vatCzk,
    grandTotalIncVatCzk,
    depositIncVatCzk,
    balanceIncVatCzk,
  };
}

export function buildGlobalCuttingPlan(
  positions: readonly CortizoOrderPosition[],
  stockLengthMm = 6000,
  sawKerfMm = 4,
): GlobalCuttingPlan {
  const buckets = new Map<
    string,
    {
      profileId: string;
      finishCode: string;
      finishLabel: string;
      finishHex: string;
      cuts: GlobalCuttingCut[];
    }
  >();

  for (const pos of positions) {
    const qty = Math.max(1, Math.round(pos.quantity));
    const key = `${pos.profileId}|${pos.finishCode}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        profileId: pos.profileId,
        finishCode: pos.finishCode,
        finishLabel: pos.finishLabel,
        finishHex: pos.finishHex,
        cuts: [],
      };
      buckets.set(key, bucket);
    }
    for (let i = 0; i < qty; i += 1) {
      for (const item of pos.cuttingItems) {
        if (item.lengthMm <= 0) continue;
        bucket.cuts.push({
          originCode: pos.code,
          originLabel: pos.label,
          partCode: item.code,
          labelCs: item.labelCs,
          lengthMm: Math.round(item.lengthMm),
          leftAngleDeg: item.leftAngleDeg,
          rightAngleDeg: item.rightAngleDeg,
        });
      }
    }
  }

  const groups: GlobalCuttingGroup[] = [];
  let grandBars = 0;
  let grandCuts = 0;
  let grandUsedMm = 0;
  let grandWasteMm = 0;

  for (const [groupKey, bucket] of buckets.entries()) {
    const sorted = [...bucket.cuts].sort((a, b) => b.lengthMm - a.lengthMm);
    const mutableBars: Array<{ usedMm: number; cuts: GlobalCuttingCut[] }> = [];

    for (const cut of sorted) {
      const clampedLen = Math.min(stockLengthMm, Math.max(1, cut.lengthMm));
      let placed = false;
      for (const bar of mutableBars) {
        const needed = bar.cuts.length > 0 ? clampedLen + sawKerfMm : clampedLen;
        if (bar.usedMm + needed <= stockLengthMm) {
          bar.usedMm += needed;
          bar.cuts.push(cut);
          placed = true;
          break;
        }
      }
      if (!placed) {
        mutableBars.push({
          usedMm: clampedLen,
          cuts: [cut],
        });
      }
    }

    const bars: GlobalCuttingBar[] = mutableBars.map((bar, idx) => {
      const wasteMm = Math.max(0, stockLengthMm - bar.usedMm);
      return {
        barNumber: idx + 1,
        stockLengthMm,
        usedMm: bar.usedMm,
        wasteMm,
        fillPct: Math.round((bar.usedMm / stockLengthMm) * 1000) / 10,
        cuts: bar.cuts,
      };
    });

    const totalUsedMm = bars.reduce((acc, b) => acc + b.usedMm, 0);
    const totalWasteMm = bars.reduce((acc, b) => acc + b.wasteMm, 0);
    const totalStockMm = bars.length * stockLengthMm;
    const wastePct = totalStockMm > 0 ? Math.round((totalWasteMm / totalStockMm) * 1000) / 10 : 0;

    grandBars += bars.length;
    grandCuts += sorted.length;
    grandUsedMm += totalUsedMm;
    grandWasteMm += totalWasteMm;

    groups.push({
      groupKey,
      profileId: bucket.profileId,
      finishCode: bucket.finishCode,
      finishLabel: bucket.finishLabel,
      finishHex: bucket.finishHex,
      stockLengthMm,
      sawKerfMm,
      totalCuts: sorted.length,
      totalBars: bars.length,
      totalUsedMm,
      totalWasteMm,
      wastePct,
      bars,
    });
  }

  const grandStockMm = grandBars * stockLengthMm;
  return {
    stockLengthMm,
    sawKerfMm,
    totalBars: grandBars,
    totalCuts: grandCuts,
    totalUsedMm: grandUsedMm,
    totalWasteMm: grandWasteMm,
    wastePct: grandStockMm > 0 ? Math.round((grandWasteMm / grandStockMm) * 1000) / 10 : 0,
    groups,
  };
}

export function buildConsolidatedGlassOrder(
  positions: readonly CortizoOrderPosition[],
): readonly ConsolidatedGlassRow[] {
  const map = new Map<
    string,
    {
      glassLabel: string;
      widthMm: number;
      heightMm: number;
      thicknessMm: number;
      quantity: number;
      origins: Set<string>;
    }
  >();

  for (const pos of positions) {
    const posQty = Math.max(1, Math.round(pos.quantity));
    for (const cut of pos.glassCuts) {
      const key = `${pos.glassLabel}|${cut.widthMm}x${cut.heightMm}x${cut.thicknessMm}`;
      let entry = map.get(key);
      if (!entry) {
        entry = {
          glassLabel: pos.glassLabel,
          widthMm: cut.widthMm,
          heightMm: cut.heightMm,
          thicknessMm: cut.thicknessMm,
          quantity: 0,
          origins: new Set<string>(),
        };
        map.set(key, entry);
      }
      entry.quantity += cut.quantity * posQty;
      entry.origins.add(pos.code);
    }
  }

  return Array.from(map.entries())
    .map(([key, e]) => {
      const unitAreaM2 = Math.round(((e.widthMm * e.heightMm) / 1_000_000) * 1000) / 1000;
      return {
        key,
        glassLabel: e.glassLabel,
        widthMm: e.widthMm,
        heightMm: e.heightMm,
        thicknessMm: e.thicknessMm,
        quantity: e.quantity,
        unitAreaM2,
        totalAreaM2: Math.round(unitAreaM2 * e.quantity * 100) / 100,
        origins: Array.from(e.origins).sort(),
      };
    })
    .sort((a, b) => b.totalAreaM2 - a.totalAreaM2);
}

export function buildConsolidatedHardwareOrder(
  positions: readonly CortizoOrderPosition[],
): readonly ConsolidatedHardwareRow[] {
  const map = new Map<
    string,
    {
      code: string;
      labelCs: string;
      unit: 'ks' | 'sada' | 'm';
      quantity: number;
      origins: Set<string>;
    }
  >();

  for (const pos of positions) {
    const posQty = Math.max(1, Math.round(pos.quantity));
    for (const item of pos.hardwareKit) {
      let entry = map.get(item.code);
      if (!entry) {
        entry = {
          code: item.code,
          labelCs: item.labelCs,
          unit: item.unit,
          quantity: 0,
          origins: new Set<string>(),
        };
        map.set(item.code, entry);
      }
      entry.quantity += item.quantity * posQty;
      entry.origins.add(pos.code);
    }
  }

  return Array.from(map.values())
    .map((e) => ({
      code: e.code,
      labelCs: e.labelCs,
      unit: e.unit,
      quantity: Math.round(e.quantity * 100) / 100,
      origins: Array.from(e.origins).sort(),
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

export function exportOrderToJson(
  positions: readonly CortizoOrderPosition[],
  settings: CortizoQuoteSettings,
): string {
  const payload: PersistedOrderState = {
    version: 1,
    positions,
    settings,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseImportedOrderJson(
  rawJson: string,
): { ok: true; state: PersistedOrderState } | { ok: false; errorCs: string } {
  try {
    const parsed = JSON.parse(rawJson) as Partial<PersistedOrderState>;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.positions)) {
      return { ok: false, errorCs: 'Soubor neobsahuje platný seznam pozic zakázky.' };
    }
    const validPositions = parsed.positions.filter(
      (p): p is CortizoOrderPosition =>
        Boolean(p) &&
        typeof p === 'object' &&
        typeof p.id === 'string' &&
        typeof p.code === 'string' &&
        typeof p.widthMm === 'number' &&
        typeof p.heightMm === 'number',
    );
    return {
      ok: true,
      state: {
        version: 1,
        positions: validPositions,
        settings: {
          ...createDefaultQuoteSettings(),
          ...(parsed.settings ?? {}),
        },
      },
    };
  } catch {
    return { ok: false, errorCs: 'Neplatný JSON formát souboru.' };
  }
}

export function exportGlobalCuttingCsv(
  positions: readonly CortizoOrderPosition[],
  settings: CortizoQuoteSettings,
): string {
  const plan = buildGlobalCuttingPlan(positions);
  const glassRows = buildConsolidatedGlassOrder(positions);
  const hwRows = buildConsolidatedHardwareOrder(positions);

  const lines: string[] = [
    `Zakázka;${settings.quoteNumber};${settings.projectTitle}`,
    `Firma;${settings.companyName};IČO ${settings.companyIco};DIČ ${settings.companyDic}`,
    '',
    'GLOBÁLNÍ NÁŘEZOVÝ PLÁN (6000 mm)',
    'Systém;Povrch;Tyč č.;Využito (mm);Odpad (mm);Využití (%);Řezy (pozice: díl délka úhly)',
  ];

  for (const g of plan.groups) {
    for (const bar of g.bars) {
      const cutsDesc = bar.cuts
        .map((c) => `${c.originCode}: ${c.labelCs} ${c.lengthMm}mm (${c.leftAngleDeg}/${c.rightAngleDeg}°)`)
        .join(' | ');
      lines.push(
        `${g.profileId};${g.finishCode};${bar.barNumber};${bar.usedMm};${bar.wasteMm};${bar.fillPct};"${cutsDesc}"`,
      );
    }
  }

  lines.push('');
  lines.push('SOUHRNNÁ OBJEDNÁVKA SKEL');
  lines.push('Typ skla;Šířka (mm);Výška (mm);Tloušťka (mm);Kusy;Plocha/ks (m²);Celkem (m²);Pozice');
  for (const r of glassRows) {
    lines.push(
      `${r.glassLabel};${r.widthMm};${r.heightMm};${r.thicknessMm};${r.quantity};${r.unitAreaM2};${r.totalAreaM2};"${r.origins.join(', ')}"`,
    );
  }

  lines.push('');
  lines.push('SOUHRNNÁ OBJEDNÁVKA KOVÁNÍ A DOPLŇKŮ');
  lines.push('Kód;Položka;Množství;Jednotka;Pozice');
  for (const h of hwRows) {
    lines.push(`${h.code};"${h.labelCs}";${h.quantity};${h.unit};"${h.origins.join(', ')}"`);
  }

  return lines.join('\n');
}

export function loadOrdersWorkspace(): CortizoOrdersWorkspaceState {
  const initialOrder = createNewOrderRecord(1);
  const fallback: CortizoOrdersWorkspaceState = {
    version: 2,
    activeOrderId: initialOrder.id,
    orders: [initialOrder],
  };
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return fallback;
    }
    const rawV2 = window.localStorage.getItem(CORTIZO_ORDERS_ARCHIVE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<CortizoOrdersWorkspaceState>;
      if (parsed.version === 2 && Array.isArray(parsed.orders) && parsed.orders.length > 0) {
        const normalized = parsed.orders.map((ord) => ({
          ...ord,
          settings: {
            ...createDefaultQuoteSettings(),
            ...(ord.settings ?? {}),
          },
        }));
        const activeOrderId = normalized.some((o) => o.id === parsed.activeOrderId)
          ? (parsed.activeOrderId as string)
          : normalized[0]!.id;
        return { version: 2, activeOrderId, orders: normalized };
      }
    }
    // Migrace ze staršího jednozakázkového klíče v1
    const legacy = loadOrderState();
    const migrated: CortizoOrderRecord = {
      ...initialOrder,
      positions: legacy.positions,
      settings: legacy.settings,
    };
    return { version: 2, activeOrderId: migrated.id, orders: [migrated] };
  } catch {
    return fallback;
  }
}

export function saveOrdersWorkspace(state: CortizoOrdersWorkspaceState): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(CORTIZO_ORDERS_ARCHIVE_KEY, JSON.stringify(state));
    const active = state.orders.find((o) => o.id === state.activeOrderId) ?? state.orders[0];
    if (active) {
      saveOrderState(active.positions, active.settings);
    }
  } catch {
    // Bezpečný fallback při nedostupném localStorage
  }
}

export function loadOrderState(): PersistedOrderState {
  const fallback: PersistedOrderState = {
    version: 1,
    positions: [],
    settings: createDefaultQuoteSettings(),
  };
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return fallback;
    }
    const raw = window.localStorage.getItem(CORTIZO_ORDERS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedOrderState>;
    if (parsed.version !== 1 || !Array.isArray(parsed.positions)) {
      return fallback;
    }
    return {
      version: 1,
      positions: parsed.positions,
      settings: {
        ...createDefaultQuoteSettings(),
        ...(parsed.settings ?? {}),
      },
    };
  } catch {
    return fallback;
  }
}

export function saveOrderState(
  positions: readonly CortizoOrderPosition[],
  settings: CortizoQuoteSettings,
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    const payload: PersistedOrderState = {
      version: 1,
      positions,
      settings,
    };
    window.localStorage.setItem(CORTIZO_ORDERS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Bezpečný fallback při nedostupném localStorage
  }
}
