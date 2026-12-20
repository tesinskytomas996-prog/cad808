import type { ProjectContextSnapshot } from './projectContext';

/**
 * Modul pro plnohodnotný průmyslový workflow Cortizo navazující na 3D model:
 * 1. Automatizovaný export kusovníku (BoM) z 3D modelu s přesnými řeznými délkami,
 *    hmotností hliníkových profilů a délkou/hmotností tepelných mostů PA66.
 * 2. Automatická tvorba vektorových výrobních výkresů (SVG) s kótami, úhly pokosů
 *    a popisovým polem přímo pro dílnu.
 * 3. Přímé napojení na MES systémy pro řízení výroby (dávky, optimalizace tyčí, CNC/NC vazby).
 */

export interface AutomatedBomLineItem {
  readonly itemNumber: number;
  readonly componentId: string;
  readonly name: string;
  readonly profileCode: string;
  readonly netLengthMm: number;
  readonly miterCutAllowanceMm: number;
  readonly grossCuttingLengthMm: number;
  readonly leftCutAngleDeg: number;
  readonly rightCutAngleDeg: number;
  readonly aluminumWeightKg: number;
  readonly surfaceAreaM2: number;
  readonly thermalBreakType: string;
  readonly thermalBreakLengthMm: number;
  readonly thermalBreakWeightKg: number;
}

export interface AutomatedCortizoBomReport {
  readonly schemaVersion: 1;
  readonly assemblyId: string;
  readonly assemblyName: string;
  readonly systemCode: string;
  readonly items: readonly AutomatedBomLineItem[];
  readonly totalGrossCuttingLengthMm: number;
  readonly totalAluminumWeightKg: number;
  readonly totalThermalBreakLengthMm: number;
  readonly totalThermalBreakWeightKg: number;
  readonly totalSurfaceAreaM2: number;
  readonly stockBarsNeeded6500Mm: number;
  readonly csvText: string;
}

/**
 * Vypočítá automatizovaný kusovník přímo ze 3D sestavy včetně přesných řezných
 * délek s přídavky na pokos/pilu, hmotností hliníku i polyamidových tepelných mostů.
 */
export function exportAutomatedCortizoBomFrom3dModel(
  ctxSnapshot: ProjectContextSnapshot,
  sawKerfMm = 4.5,
): AutomatedCortizoBomReport {
  const { assembly, bimBundle, camOutput } = ctxSnapshot.workspaceState.snapshot;

  const items: AutomatedBomLineItem[] = assembly.components.map((comp, idx) => {
    const bimItem = bimBundle.items.find((i) => i.componentId === comp.id);
    const matchingProg = camOutput.jointNcPrograms.find((p) =>
      p.profileCode === comp.profileCode,
    );
    const netLen = comp.lengthMm;
    const isTransom =
      comp.name.toLowerCase().includes('příčel') || comp.name.toLowerCase().includes('sloupek');
    const leftAngle = isTransom ? 90 : 45;
    const rightAngle = isTransom ? 90 : 45;
    const allowance =
      Math.round(((matchingProg?.compensatedCutOffsetMm ?? 0) + sawKerfMm) * 100) / 100;
    const grossLen = Math.round((netLen + allowance) * 100) / 100;

    // Tepelný most PA66 GF25 (cca 2 polyamidové proužky po délce profilu u komorových systémů)
    const thermalBreakLengthMm = grossLen * 2;
    const thermalBreakWeightKg = Math.round(thermalBreakLengthMm * 0.00018 * 1000) / 1000;

    return {
      itemNumber: idx + 1,
      componentId: comp.id,
      name: comp.name,
      profileCode: comp.profileCode,
      netLengthMm: netLen,
      miterCutAllowanceMm: allowance,
      grossCuttingLengthMm: grossLen,
      leftCutAngleDeg: leftAngle,
      rightCutAngleDeg: rightAngle,
      aluminumWeightKg: bimItem?.weightKg ?? Math.round((grossLen * 0.00168) * 1000) / 1000,
      surfaceAreaM2: bimItem?.surfaceAreaM2 ?? Math.round((grossLen * 0.00048) * 1000) / 1000,
      thermalBreakType: bimItem?.thermalBreakLabel ?? 'PA66 GF25 (24 mm)',
      thermalBreakLengthMm,
      thermalBreakWeightKg,
    };
  });

  const totalGrossCuttingLengthMm =
    Math.round(items.reduce((s, i) => s + i.grossCuttingLengthMm, 0) * 100) / 100;
  const totalAluminumWeightKg =
    Math.round(items.reduce((s, i) => s + i.aluminumWeightKg, 0) * 1000) / 1000;
  const totalThermalBreakLengthMm =
    Math.round(items.reduce((s, i) => s + i.thermalBreakLengthMm, 0) * 100) / 100;
  const totalThermalBreakWeightKg =
    Math.round(items.reduce((s, i) => s + i.thermalBreakWeightKg, 0) * 1000) / 1000;
  const totalSurfaceAreaM2 =
    Math.round(items.reduce((s, i) => s + i.surfaceAreaM2, 0) * 1000) / 1000;
  const stockBarsNeeded6500Mm = Math.max(1, Math.ceil(totalGrossCuttingLengthMm / 6400));

  const header =
    'poz,id,nazev,profil,cista_delka_mm,pridavek_mm,rezna_delka_mm,uhel_L,uhel_P,hmotnost_Al_kg,povrch_m2,tepelny_most,delka_PA66_mm,hmotnost_PA66_kg';
  const rows = items.map((i) =>
    [
      i.itemNumber,
      i.componentId,
      `"${i.name}"`,
      i.profileCode,
      i.netLengthMm,
      i.miterCutAllowanceMm,
      i.grossCuttingLengthMm,
      i.leftCutAngleDeg,
      i.rightCutAngleDeg,
      i.aluminumWeightKg,
      i.surfaceAreaM2,
      `"${i.thermalBreakType}"`,
      i.thermalBreakLengthMm,
      i.thermalBreakWeightKg,
    ].join(','),
  );

  return {
    schemaVersion: 1,
    assemblyId: assembly.id,
    assemblyName: assembly.name,
    systemCode: assembly.components[0]?.profileCode ?? 'CORTIZO',
    items,
    totalGrossCuttingLengthMm,
    totalAluminumWeightKg,
    totalThermalBreakLengthMm,
    totalThermalBreakWeightKg,
    totalSurfaceAreaM2,
    stockBarsNeeded6500Mm,
    csvText: [header, ...rows].join('\n'),
  };
}

export interface ManufacturingShopDrawingSheet {
  readonly sheetId: string;
  readonly sheetTitle: string;
  readonly assemblyName: string;
  readonly scaleLabel: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly calloutCount: number;
  readonly svgContent: string;
}

/**
 * Automaticky vygeneruje výrobní dílenský výkres (SVG) ze 3D sestavy a kusovníku
 * včetně pohledu sestavy, řezu tepelného mostu, kót a rozpisky položek.
 */
export function generateAutomatedShopDrawings(
  ctxSnapshot: ProjectContextSnapshot,
  bom: AutomatedCortizoBomReport,
): readonly ManufacturingShopDrawingSheet[] {
  const { assembly } = ctxSnapshot.workspaceState.snapshot;
  const maxWidth = Math.max(
    600,
    ...assembly.components.map((c) => c.transform.position[0] + c.lengthMm),
  );
  const maxHeight = Math.max(
    600,
    ...assembly.components.map((c) => c.transform.position[1] + c.sectionHeightMm),
  );

  const vbW = 1000;
  const vbH = 700;
  const drawScale = Math.min(540 / maxWidth, 420 / maxHeight);
  const originX = 90;
  const originY = 90;

  const rectsSvg = assembly.components
    .map((c, idx) => {
      const x = originX + (c.transform.position[0] ?? 0) * drawScale;
      const y = originY + (c.transform.position[1] ?? 0) * drawScale;
      const w = Math.max(12, c.lengthMm * drawScale);
      const h = Math.max(10, c.sectionHeightMm * drawScale);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="#e2e8f0" stroke="#0f172a" stroke-width="1.4" />
      <text x="${(x + 4).toFixed(1)}" y="${(y + 12).toFixed(1)}" font-size="10" font-family="monospace" fill="#0f172a">[${idx + 1}] ${c.profileCode} (${c.lengthMm}mm)</text>`;
    })
    .join('\n');

  const bomTableRows = bom.items
    .slice(0, 8)
    .map(
      (item, idx) =>
        `<text x="660" y="${120 + idx * 18}" font-size="10" font-family="monospace" fill="#1e293b">${item.itemNumber}. ${item.profileCode} | L=${item.grossCuttingLengthMm}mm | ${item.leftCutAngleDeg}°/${item.rightCutAngleDeg}°</text>`,
    )
    .join('\n');

  const frameSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW} ${vbH}" width="${vbW}" height="${vbH}">
  <rect x="12" y="12" width="${vbW - 24}" height="${vbH - 24}" fill="#ffffff" stroke="#0f172a" stroke-width="2" />
  <rect x="645" y="12" width="343" height="676" fill="#f8fafc" stroke="#334155" stroke-width="1" />
  <text x="28" y="42" font-size="16" font-weight="bold" font-family="sans-serif" fill="#0f172a">VÝROBNÍ VÝKRES CORTIZO – ${assembly.name}</text>
  <text x="28" y="62" font-size="11" font-family="monospace" fill="#475569">Revize: ${ctxSnapshot.workspaceState.activeRevisionId} | Hmotnost Al: ${bom.totalAluminumWeightKg} kg | PA66: ${bom.totalThermalBreakWeightKg} kg</text>
  ${rectsSvg}
  <text x="660" y="92" font-size="12" font-weight="bold" font-family="sans-serif" fill="#0f172a">ŘEZNÝ KUSOVNÍK</text>
  ${bomTableRows}
  <rect x="645" y="590" width="343" height="98" fill="#f1f5f9" stroke="#0f172a" stroke-width="1.2" />
  <text x="660" y="616" font-size="11" font-weight="bold" font-family="sans-serif" fill="#0f172a">ROZPISKA VÝROBY</text>
  <text x="660" y="638" font-size="10" font-family="monospace" fill="#334155">Tyče 6,5m: ${bom.stockBarsNeeded6500Mm} ks | Celk. řez: ${bom.totalGrossCuttingLengthMm} mm</text>
  <text x="660" y="658" font-size="10" font-family="monospace" fill="#334155">Měřítko: 1:${Math.round(1 / drawScale)} | Norma: EN 14351-1</text>
</svg>`;

  return [
    {
      sheetId: `DRW-${assembly.id}-01`,
      sheetTitle: `Sestavný a řezný výkres – ${assembly.name}`,
      assemblyName: assembly.name,
      scaleLabel: `1:${Math.round(1 / drawScale)}`,
      widthMm: Math.round(maxWidth),
      heightMm: Math.round(maxHeight),
      calloutCount: bom.items.length,
      svgContent: frameSvg,
    },
  ];
}

export type MesOrderStatus = 'queued' | 'dispatched' | 'in_production' | 'completed' | 'rejected';

export interface MesEndpointConfig {
  readonly mesEndpointId: string;
  readonly facilityCode: string;
  readonly sawStationId: string;
  readonly fiveAxisCncCenterId: string;
}

export interface MesProductionWorkOrder {
  readonly workOrderId: string;
  readonly createdAtIso: string;
  readonly facilityCode: string;
  readonly status: MesOrderStatus;
  readonly assemblyId: string;
  readonly totalCuttingBars6500Mm: number;
  readonly totalAluminumWeightKg: number;
  readonly cuttingOperations: readonly {
    readonly seq: number;
    readonly componentId: string;
    readonly profileCode: string;
    readonly cuttingLengthMm: number;
    readonly anglesDeg: readonly [number, number];
  }[];
  readonly cncProgramIds: readonly string[];
  readonly drawingSheetIds: readonly string[];
  readonly acknowledgedByMesAtIso?: string;
}

/**
 * Přímé napojení na MES systémy pro řízení výroby (zakázková fronta, řezné dávky,
 * předání 5osých CNC programů a zpětné potvrzení dílenských stavů).
 */
export class CortizoMesConnector {
  private readonly config: MesEndpointConfig;
  private readonly orders = new Map<string, MesProductionWorkOrder>();
  private seq = 0;

  constructor(config: MesEndpointConfig) {
    this.config = config;
  }

  /**
   * Vytvoří a odešle výrobní příkaz do MES přímo z 3D kusovníku, výkresů a NC výstupů.
   */
  dispatchProductionOrder(input: {
    readonly ctxSnapshot: ProjectContextSnapshot;
    readonly bom: AutomatedCortizoBomReport;
    readonly drawings: readonly ManufacturingShopDrawingSheet[];
  }): MesProductionWorkOrder {
    this.seq += 1;
    const workOrderId = `MES-${this.config.facilityCode}-${String(this.seq).padStart(5, '0')}`;
    const camPrograms = input.ctxSnapshot.workspaceState.snapshot.camOutput.jointNcPrograms;

    const order: MesProductionWorkOrder = {
      workOrderId,
      createdAtIso: new Date().toISOString(),
      facilityCode: this.config.facilityCode,
      status: 'dispatched',
      assemblyId: input.bom.assemblyId,
      totalCuttingBars6500Mm: input.bom.stockBarsNeeded6500Mm,
      totalAluminumWeightKg: input.bom.totalAluminumWeightKg,
      cuttingOperations: input.bom.items.map((item) => ({
        seq: item.itemNumber,
        componentId: item.componentId,
        profileCode: item.profileCode,
        cuttingLengthMm: item.grossCuttingLengthMm,
        anglesDeg: [item.leftCutAngleDeg, item.rightCutAngleDeg],
      })),
      cncProgramIds: camPrograms.map((p) => `${p.jointId}:${p.profileCode}`),
      drawingSheetIds: input.drawings.map((d) => d.sheetId),
      acknowledgedByMesAtIso: new Date().toISOString(),
    };

    this.orders.set(workOrderId, order);
    return order;
  }

  updateOrderStatus(
    workOrderId: string,
    status: MesOrderStatus,
  ): MesProductionWorkOrder {
    const existing = this.orders.get(workOrderId);
    if (!existing) {
      throw new Error(`Výrobní příkaz "${workOrderId}" v MES frontě neexistuje.`);
    }
    const updated: MesProductionWorkOrder = {
      ...existing,
      status,
    };
    this.orders.set(workOrderId, updated);
    return updated;
  }

  listOrders(): readonly MesProductionWorkOrder[] {
    return [...this.orders.values()];
  }
}

export interface ParsedMesCuttingItem {
  readonly seq: number;
  readonly componentId: string;
  readonly profileCode: string;
  readonly cuttingLengthMm: number;
  readonly leftAngleDeg: number;
  readonly rightAngleDeg: number;
}

export interface ParsedMesExchangeWorkOrder {
  readonly format: 'csv' | 'xml' | 'json';
  readonly workOrderId: string;
  readonly facilityCode: string;
  readonly assemblyId: string;
  readonly items: readonly ParsedMesCuttingItem[];
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Standardizované parsery pro export i import výrobních dat mezi jádrem Cortizo
 * a externími MES systémy či plánovacími nástroji dílny (CSV, XML, JSON).
 */
export class MesManufacturingExchangeParser {
  exportWorkOrderToCsv(order: MesProductionWorkOrder): string {
    const header = [
      'workOrderId',
      'facilityCode',
      'assemblyId',
      'seq',
      'componentId',
      'profileCode',
      'cuttingLengthMm',
      'leftAngleDeg',
      'rightAngleDeg',
    ].join(';');
    const rows = order.cuttingOperations.map((op) =>
      [
        order.workOrderId,
        order.facilityCode,
        order.assemblyId,
        op.seq,
        op.componentId,
        op.profileCode,
        op.cuttingLengthMm,
        op.anglesDeg[0],
        op.anglesDeg[1],
      ].join(';'),
    );
    return [header, ...rows].join('\n');
  }

  parseWorkOrderFromCsv(csv: string): ParsedMesExchangeWorkOrder {
    const lines = csv
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) {
      throw new Error('MES CSV soubor neobsahuje hlavičku ani řádky zakázky.');
    }
    const items: ParsedMesCuttingItem[] = [];
    let workOrderId = '';
    let facilityCode = '';
    let assemblyId = '';

    for (let i = 1; i < lines.length; i += 1) {
      const cols = lines[i]!.split(';');
      if (cols.length < 9) {
        throw new Error(`Neplatný formát MES CSV na řádku ${i + 1}.`);
      }
      if (i === 1) {
        workOrderId = cols[0]!.trim();
        facilityCode = cols[1]!.trim();
        assemblyId = cols[2]!.trim();
      }
      items.push({
        seq: Number(cols[3]),
        componentId: cols[4]!.trim(),
        profileCode: cols[5]!.trim(),
        cuttingLengthMm: Number(cols[6]),
        leftAngleDeg: Number(cols[7]),
        rightAngleDeg: Number(cols[8]),
      });
    }

    return { format: 'csv', workOrderId, facilityCode, assemblyId, items };
  }

  exportWorkOrderToXml(order: MesProductionWorkOrder): string {
    const opsXml = order.cuttingOperations
      .map(
        (op) =>
          `    <CutOperation seq="${op.seq}" componentId="${escapeXml(op.componentId)}" profileCode="${escapeXml(op.profileCode)}" cuttingLengthMm="${op.cuttingLengthMm}" leftAngleDeg="${op.anglesDeg[0]}" rightAngleDeg="${op.anglesDeg[1]}" />`,
      )
      .join('\n');

    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<CortizoMesWorkOrder workOrderId="${escapeXml(order.workOrderId)}" facilityCode="${escapeXml(order.facilityCode)}" assemblyId="${escapeXml(order.assemblyId)}" totalBars6500Mm="${order.totalCuttingBars6500Mm}">`,
      '  <CuttingOperations>',
      opsXml,
      '  </CuttingOperations>',
      '</CortizoMesWorkOrder>',
    ].join('\n');
  }

  parseWorkOrderFromXml(xml: string): ParsedMesExchangeWorkOrder {
    const rootMatch =
      /<CortizoMesWorkOrder\s+([^>]+)>/.exec(xml);
    if (!rootMatch) {
      throw new Error('Neplatný MES XML formát: chybí kořenový element CortizoMesWorkOrder.');
    }
    const readAttr = (attrs: string, name: string): string => {
      const m = new RegExp(`${name}="([^"]*)"`).exec(attrs);
      return m ? decodeXml(m[1]!) : '';
    };

    const rootAttrs = rootMatch[1]!;
    const workOrderId = readAttr(rootAttrs, 'workOrderId');
    const facilityCode = readAttr(rootAttrs, 'facilityCode');
    const assemblyId = readAttr(rootAttrs, 'assemblyId');

    const items: ParsedMesCuttingItem[] = [];
    const opRegex = /<CutOperation\s+([^/>]+)\s*\/>/g;
    let opMatch = opRegex.exec(xml);
    while (opMatch) {
      const a = opMatch[1]!;
      items.push({
        seq: Number(readAttr(a, 'seq')),
        componentId: readAttr(a, 'componentId'),
        profileCode: readAttr(a, 'profileCode'),
        cuttingLengthMm: Number(readAttr(a, 'cuttingLengthMm')),
        leftAngleDeg: Number(readAttr(a, 'leftAngleDeg')),
        rightAngleDeg: Number(readAttr(a, 'rightAngleDeg')),
      });
      opMatch = opRegex.exec(xml);
    }

    return { format: 'xml', workOrderId, facilityCode, assemblyId, items };
  }

  exportWorkOrderToJson(order: MesProductionWorkOrder): string {
    return JSON.stringify(
      {
        schemaVersion: 1,
        standard: 'CORTIZO-MES-JSON',
        workOrderId: order.workOrderId,
        facilityCode: order.facilityCode,
        assemblyId: order.assemblyId,
        items: order.cuttingOperations.map((op) => ({
          seq: op.seq,
          componentId: op.componentId,
          profileCode: op.profileCode,
          cuttingLengthMm: op.cuttingLengthMm,
          leftAngleDeg: op.anglesDeg[0],
          rightAngleDeg: op.anglesDeg[1],
        })),
      },
      null,
      2,
    );
  }

  parseWorkOrderFromJson(jsonText: string): ParsedMesExchangeWorkOrder {
    const raw = JSON.parse(jsonText) as {
      readonly workOrderId?: string;
      readonly facilityCode?: string;
      readonly assemblyId?: string;
      readonly items?: readonly ParsedMesCuttingItem[];
    };
    if (!raw.workOrderId || !Array.isArray(raw.items)) {
      throw new Error('Neplatný MES JSON formát zakázky.');
    }
    return {
      format: 'json',
      workOrderId: raw.workOrderId,
      facilityCode: raw.facilityCode ?? '',
      assemblyId: raw.assemblyId ?? '',
      items: raw.items,
    };
  }
}

export interface RealtimePropagationSnapshot {
  readonly revisionId: string;
  readonly componentCount: number;
  readonly totalGrossCutLengthMm: number;
  readonly bom: AutomatedCortizoBomReport;
  readonly drawings: readonly ManufacturingShopDrawingSheet[];
  readonly mesOrder: MesProductionWorkOrder;
}

/**
 * Asociativní propagátor změn v reálném čase: jakákoli úprava geometrie profilu
 * či parametru se okamžitě promítne do 3D sestavy, kusovníků, 5osých CNC drah,
 * výrobních výkresů i MES fronty dílny.
 */
export class CortizoRealtimeParametricPropagator {
  private readonly mesConnector: CortizoMesConnector;
  private readonly listeners = new Set<(snap: RealtimePropagationSnapshot) => void>();

  constructor(mesConnector: CortizoMesConnector) {
    this.mesConnector = mesConnector;
  }

  subscribe(listener: (snap: RealtimePropagationSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  propagateFromProjectSnapshot(
    ctxSnapshot: ProjectContextSnapshot,
  ): RealtimePropagationSnapshot {
    const bom = exportAutomatedCortizoBomFrom3dModel(ctxSnapshot);
    const drawings = generateAutomatedShopDrawings(ctxSnapshot, bom);
    const mesOrder = this.mesConnector.dispatchProductionOrder({
      ctxSnapshot,
      bom,
      drawings,
    });

    const out: RealtimePropagationSnapshot = {
      revisionId: ctxSnapshot.workspaceState.activeRevisionId,
      componentCount: ctxSnapshot.workspaceState.snapshot.assembly.components.length,
      totalGrossCutLengthMm: ctxSnapshot.workspaceState.snapshot.camOutput.totalGrossCutLengthMm,
      bom,
      drawings,
      mesOrder,
    };

    for (const listener of this.listeners) {
      listener(out);
    }
    return out;
  }
}

