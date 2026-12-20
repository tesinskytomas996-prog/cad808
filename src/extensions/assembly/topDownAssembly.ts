import {
  calculateSashAndGlassDeductions,
  type CortizoMiterCutResult,
  evaluateCortizoCut,
} from '../../data/cortizo';
import type {
  AssemblyComponent,
  AssemblyConstraint,
  AssemblyDocument,
  ComponentTransform,
} from './schema';

/**
 * Top-Down správa sestav, externích odkazů a mezinásobné parametrické asociativity.
 * Zajišťuje automatický přenos parametrů hlavního rámu do vnořených podsestav (křídel,
 * zasklení a kování), detekci cyklických referencí mezi soubory a verzování stavu.
 */

export interface ExternalReference {
  readonly refId: string;
  readonly sourceUri: string;
  readonly subAssemblyId: string;
  readonly version: number;
  readonly hash: string;
  readonly isLoaded: boolean;
}

export interface NestedComponentRef {
  readonly path: string; // Např. "frame-main/sash-active/espagnolette-1200"
  readonly subAssemblyId: string;
  readonly componentId: string;
  readonly localTransform: ComponentTransform;
  readonly worldTransform: ComponentTransform;
}

export interface TopDownParameterRule {
  readonly ruleId: string;
  readonly sourceParam: string;
  readonly targetSubAssemblyId: string;
  readonly targetParam: string;
  readonly expression?: string;
  readonly formula?: (val: number, ctx: Readonly<Record<string, number>>) => number;
}

export interface SubAssemblySnapshot {
  readonly version: number;
  readonly timestamp: number;
  readonly label: string;
  readonly parameters: Readonly<Record<string, number>>;
  readonly components: readonly AssemblyComponent[];
  readonly subAssemblies: readonly SubAssemblySnapshot[];
}

export interface SubAssemblyDefinition {
  readonly id: string;
  readonly name: string;
  version: number;
  readonly externalRef?: ExternalReference;
  parameters: Record<string, number>;
  components: AssemblyComponent[];
  constraints: AssemblyConstraint[];
  childSubAssemblies: SubAssemblyDefinition[];
}

export interface TopDownPropagationResult {
  readonly success: boolean;
  readonly version: number;
  readonly updatedParameters: Readonly<Record<string, number>>;
  readonly affectedSubAssemblies: readonly string[];
  readonly hardwareSummary: {
    readonly espagnoletteLengthMm: number;
    readonly hingeCount: number;
    readonly keeperPositionsMm: readonly number[];
  };
  readonly cutList: readonly CortizoMiterCutResult[];
  readonly diagnostics: readonly string[];
  readonly error?: string;
}

/**
 * Vyhodnotí parametrický výraz s kontextem hodnot.
 */
function evaluateExpression(
  expr: string | undefined,
  val: number,
  ctx: Readonly<Record<string, number>>,
): number {
  if (!expr) return val;
  const trimmed = expr.trim();
  const direct = Number(trimmed);
  if (!Number.isNaN(direct)) return direct;

  // Podpora jednoduchých výrazů typu: "val - 120", "val * 0.5", "W - 2 * 60"
  const minusMatch = /^([a-zA-Z0-9_]+)\s*-\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (minusMatch) {
    const pName = minusMatch[1]!;
    const diff = Number(minusMatch[2]);
    const base = pName === 'val' ? val : (ctx[pName] ?? val);
    return base - diff;
  }

  const mulMatch = /^([a-zA-Z0-9_]+)\s*\*\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (mulMatch) {
    const pName = mulMatch[1]!;
    const factor = Number(mulMatch[2]);
    const base = pName === 'val' ? val : (ctx[pName] ?? val);
    return base * factor;
  }

  return val;
}

/**
 * Manažer asociativních vazeb a hierarchického modelování sestav shora-dolů (Top-Down).
 */
export class TopDownAssemblyManager {
  private readonly subAssemblies = new Map<string, SubAssemblyDefinition>();
  private readonly externalRefs = new Map<string, ExternalReference>();
  private readonly rules: TopDownParameterRule[] = [];
  private readonly snapshots: SubAssemblySnapshot[] = [];
  private currentVersion = 1;

  constructor(initialSubAssemblies: readonly SubAssemblyDefinition[] = []) {
    for (const sub of initialSubAssemblies) {
      this.registerSubAssembly(sub);
    }
  }

  /**
   * Zaregistruje novou podsestavu do hierarchie.
   */
  registerSubAssembly(def: SubAssemblyDefinition): void {
    this.subAssemblies.set(def.id, def);
    if (def.externalRef) {
      this.externalRefs.set(def.externalRef.refId, def.externalRef);
    }
    for (const child of def.childSubAssemblies) {
      this.registerSubAssembly(child);
    }
  }

  /**
   * Přidá pravidlo pro přenos parametru z nadřazené sestavy do vnořené.
   */
  addParameterRule(rule: TopDownParameterRule): void {
    this.rules.push(rule);
  }

  /**
   * Zkontroluje acykličnost grafu externích referencí a podsestav (DFS).
   */
  validateGraph(): { readonly valid: boolean; readonly cyclePath?: readonly string[] } {
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const stack: string[] = [];

    const dfs = (id: string): string[] | null => {
      visiting.add(id);
      stack.push(id);

      const sub = this.subAssemblies.get(id);
      if (sub) {
        // Zkontrolujeme závislosti na dětských podsestavách
        for (const child of sub.childSubAssemblies) {
          if (visiting.has(child.id)) {
            const idx = stack.indexOf(child.id);
            return [...stack.slice(idx), child.id];
          }
          if (!visited.has(child.id)) {
            const res = dfs(child.id);
            if (res) return res;
          }
        }
      }

      // Zkontrolujeme závislosti přes pravidla parametrů
      const targets = this.rules
        .filter((r) => r.sourceParam.includes(id) || r.targetSubAssemblyId === id)
        .map((r) => r.targetSubAssemblyId);

      for (const target of targets) {
        if (target === id) continue;
        if (visiting.has(target)) {
          const idx = stack.indexOf(target);
          return [...stack.slice(idx), target];
        }
        if (!visited.has(target)) {
          const res = dfs(target);
          if (res) return res;
        }
      }

      visiting.delete(id);
      stack.pop();
      visited.add(id);
      return null;
    };

    for (const id of this.subAssemblies.keys()) {
      if (!visited.has(id)) {
        const cycle = dfs(id);
        if (cycle) {
          return { valid: false, cyclePath: cycle };
        }
      }
    }

    return { valid: true };
  }

  /**
   * Provede top-down propagaci parametrů z hlavního rámu do vnořeného kování a profilů.
   */
  propagateTopDown(masterParams: Readonly<Record<string, number>>): TopDownPropagationResult {
    const diagnostics: string[] = [];

    // 1. Validace integrity a detekce cyklů
    const cycleCheck = this.validateGraph();
    if (!cycleCheck.valid) {
      const cycleStr = cycleCheck.cyclePath?.join(' → ') ?? 'neznámý cyklus';
      return {
        success: false,
        version: this.currentVersion,
        updatedParameters: masterParams,
        affectedSubAssemblies: [],
        hardwareSummary: { espagnoletteLengthMm: 0, hingeCount: 0, keeperPositionsMm: [] },
        cutList: [],
        diagnostics: [`Propagace zastavena: detekována cyklická reference [${cycleStr}]`],
        error: `Cyklická závislost podsestav: ${cycleStr}`,
      };
    }

    const frameWidth = masterParams.widthMm ?? masterParams.W ?? 1200;
    const frameHeight = masterParams.heightMm ?? masterParams.H ?? 1500;
    const profileDepth = masterParams.profileDepthMm ?? 70;
    const sightWidth = masterParams.sightWidthMm ?? 60;

    // 2. Výpočet rozměrů křídla a skla přes Cortizo pravidla
    const deductions = calculateSashAndGlassDeductions({
      frameOuterWidthMm: frameWidth,
      frameOuterHeightMm: frameHeight,
      frameSightWidthMm: sightWidth,
      sashOverlapMm: 8,
      gasketAirGapMm: 4,
      glassClearanceMm: 5,
      glassRebateHeightMm: 20,
    });
    diagnostics.push(...deductions.diagnostics);

    const sashW = deductions.sashOuterWidthMm;
    const sashH = deductions.sashOuterHeightMm;

    // 3. Výpočet parametrů kování (převodovka, počet závěsů, uzávěry)
    // Převodovka se dimenzuje na výšku křídla - 150 mm
    const espagnoletteLength = Math.max(200, sashH - 150);
    // Počet závěsů: pro výšku > 1400 mm nebo hmotnost > 80 kg se přidává 3. závěs
    const hingeCount = sashH > 1400 ? 3 : 2;
    // Pozice uzávěrů (keepry) podél výšky
    const keeperPositions =
      hingeCount === 3
        ? [Math.round(sashH * 0.15), Math.round(sashH * 0.5), Math.round(sashH * 0.85)]
        : [Math.round(sashH * 0.2), Math.round(sashH * 0.8)];

    diagnostics.push(
      `Kování Cortizo: délka převodovky = ${espagnoletteLength} mm, závěsy = ${hingeCount} ks, uzávěry = [${keeperPositions.join(', ')} mm].`,
    );

    // 4. Aplikace pravidel do vnořených podsestav
    const affectedSubs: string[] = [];
    for (const rule of this.rules) {
      const sub = this.subAssemblies.get(rule.targetSubAssemblyId);
      if (!sub) continue;

      const srcVal = masterParams[rule.sourceParam] ?? 0;
      const targetVal = rule.formula
        ? rule.formula(srcVal, masterParams)
        : evaluateExpression(rule.expression, srcVal, masterParams);

      sub.parameters[rule.targetParam] = targetVal;
      if (!affectedSubs.includes(sub.id)) {
        affectedSubs.push(sub.id);
      }
    }

    // 5. Výpočet řezného plánu pro rám a křídlo
    const cutList: CortizoMiterCutResult[] = [
      evaluateCortizoCut({
        profileCode: 'COR-70-FRAME-HORIZ',
        systemSeries: 'COR 70 Evolution',
        overallDimensionMm: frameWidth,
        profileDepthMm: profileDepth,
        sightWidthMm: sightWidth,
        startCutAngleDeg: 45,
        endCutAngleDeg: 45,
      }),
      evaluateCortizoCut({
        profileCode: 'COR-70-FRAME-VERT',
        systemSeries: 'COR 70 Evolution',
        overallDimensionMm: frameHeight,
        profileDepthMm: profileDepth,
        sightWidthMm: sightWidth,
        startCutAngleDeg: 45,
        endCutAngleDeg: 45,
      }),
      evaluateCortizoCut({
        profileCode: 'COR-70-SASH-HORIZ',
        systemSeries: 'COR 70 Evolution',
        overallDimensionMm: sashW,
        profileDepthMm: profileDepth,
        sightWidthMm: sightWidth,
        startCutAngleDeg: 45,
        endCutAngleDeg: 45,
      }),
      evaluateCortizoCut({
        profileCode: 'COR-70-SASH-VERT',
        systemSeries: 'COR 70 Evolution',
        overallDimensionMm: sashH,
        profileDepthMm: profileDepth,
        sightWidthMm: sightWidth,
        startCutAngleDeg: 45,
        endCutAngleDeg: 45,
      }),
    ];

    // Inkrementace verze a vytvoření snapshotu
    this.currentVersion += 1;
    this.createSnapshot(`Top-Down update v${this.currentVersion}: W=${frameWidth}, H=${frameHeight}`);

    return {
      success: true,
      version: this.currentVersion,
      updatedParameters: {
        ...masterParams,
        sashWidthMm: sashW,
        sashHeightMm: sashH,
        glassWidthMm: deductions.glassWidthMm,
        glassHeightMm: deductions.glassHeightMm,
        espagnoletteLengthMm: espagnoletteLength,
        hingeCount,
      },
      affectedSubAssemblies: affectedSubs,
      hardwareSummary: {
        espagnoletteLengthMm: espagnoletteLength,
        hingeCount,
        keeperPositionsMm: keeperPositions,
      },
      cutList,
      diagnostics,
    };
  }

  /**
   * Vytvoří snapshot stavu sestavy pro verzování a rollback.
   */
  createSnapshot(label: string): SubAssemblySnapshot {
    const snap: SubAssemblySnapshot = {
      version: this.currentVersion,
      timestamp: Date.now(),
      label,
      parameters: Object.fromEntries(
        Array.from(this.subAssemblies.entries()).flatMap(([_, sub]) =>
          Object.entries(sub.parameters),
        ),
      ),
      components: Array.from(this.subAssemblies.values()).flatMap((s) => s.components),
      subAssemblies: [],
    };
    this.snapshots.push(snap);
    return snap;
  }

  /**
   * Vrátí historii snapshotů sestavy.
   */
  getVersionHistory(): readonly SubAssemblySnapshot[] {
    return this.snapshots;
  }

  /**
   * Provede návrat k předchozí verzi (Rollback).
   */
  rollbackToVersion(targetVersion: number): boolean {
    const snap = this.snapshots.find((s) => s.version === targetVersion);
    if (!snap) return false;

    for (const [key, val] of Object.entries(snap.parameters)) {
      for (const sub of this.subAssemblies.values()) {
        if (key in sub.parameters) {
          sub.parameters[key] = val;
        }
      }
    }

    this.currentVersion = targetVersion;
    return true;
  }
}

/**
 * Tovární funkce pro vytvoření standardní okenní sestavy Cortizo s vnořeným křídlem a kováním.
 */
export function createCortizoStandardWindowAssembly(
  widthMm = 1200,
  heightMm = 1500,
): { readonly manager: TopDownAssemblyManager; readonly document: AssemblyDocument } {
  const sashSub: SubAssemblyDefinition = {
    id: 'sub_sash_active',
    name: 'Aktivní křídlo COR 70',
    version: 1,
    externalRef: {
      refId: 'ref_sash_cor70',
      sourceUri: 'cortizo://subassemblies/sash_cor70.json',
      subAssemblyId: 'sub_sash_active',
      version: 1,
      hash: 'a1b2c3d4',
      isLoaded: true,
    },
    parameters: {
      sashWidthMm: widthMm - 104,
      sashHeightMm: heightMm - 104,
      glazingThicknessMm: 24,
    },
    components: [
      {
        id: 'sash-bottom',
        name: 'Spodní profil křídla',
        profileCode: 'COR-70-SASH',
        lengthMm: widthMm - 104,
        sectionWidthMm: 60,
        sectionHeightMm: 70,
        wallThicknessMm: 2,
        transform: { position: [0, 52, 0], rotationDeg: [0, 0, 0] },
        crossSectionSource: 'equivalent',
        approximate: false,
        materialId: 'EN-AW-6063-T5',
      },
      {
        id: 'sash-top',
        name: 'Horní profil křídla',
        profileCode: 'COR-70-SASH',
        lengthMm: widthMm - 104,
        sectionWidthMm: 60,
        sectionHeightMm: 70,
        wallThicknessMm: 2,
        transform: { position: [0, heightMm - 52, 0], rotationDeg: [0, 0, 0] },
        crossSectionSource: 'equivalent',
        approximate: false,
        materialId: 'EN-AW-6063-T5',
      },
    ],
    constraints: [],
    childSubAssemblies: [],
  };

  const manager = new TopDownAssemblyManager([sashSub]);

  // Přidáme pravidla asociativity
  manager.addParameterRule({
    ruleId: 'rule_sash_w',
    sourceParam: 'widthMm',
    targetSubAssemblyId: 'sub_sash_active',
    targetParam: 'sashWidthMm',
    expression: 'val - 104',
  });
  manager.addParameterRule({
    ruleId: 'rule_sash_h',
    sourceParam: 'heightMm',
    targetSubAssemblyId: 'sub_sash_active',
    targetParam: 'sashHeightMm',
    expression: 'val - 104',
  });

  const document: AssemblyDocument = {
    schemaVersion: 1,
    id: 'asm_cortizo_window_01',
    name: 'Okno Cortizo COR 70 Evolution',
    rootComponentId: 'frame-bottom',
    components: [
      {
        id: 'frame-bottom',
        name: 'Spodní rámový profil',
        profileCode: 'COR-70-FRAME',
        lengthMm: widthMm,
        sectionWidthMm: 60,
        sectionHeightMm: 70,
        wallThicknessMm: 2,
        transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        crossSectionSource: 'equivalent',
        approximate: false,
        materialId: 'EN-AW-6063-T5',
      },
      {
        id: 'frame-top',
        name: 'Horní rámový profil',
        profileCode: 'COR-70-FRAME',
        lengthMm: widthMm,
        sectionWidthMm: 60,
        sectionHeightMm: 70,
        wallThicknessMm: 2,
        transform: { position: [0, heightMm, 0], rotationDeg: [0, 0, 0] },
        crossSectionSource: 'equivalent',
        approximate: false,
        materialId: 'EN-AW-6063-T5',
      },
    ],
    constraints: [
      {
        id: 'c_frame_fixed',
        kind: 'fixed',
        entityA: { componentId: 'frame-bottom', geometryRef: { entityId: 'base', expectedKind: 'face' } },
        status: 'satisfied',
      },
      {
        id: 'c_frame_parallel',
        kind: 'parallel',
        entityA: { componentId: 'frame-bottom', geometryRef: { entityId: 'axis-x', expectedKind: 'edge' } },
        entityB: { componentId: 'frame-top', geometryRef: { entityId: 'axis-x', expectedKind: 'edge' } },
        status: 'satisfied',
      },
    ],
    subAssemblies: [
      {
        id: 'sub_sash_active',
        name: 'Aktivní křídlo',
        componentIds: ['sash-bottom', 'sash-top'],
        subAssemblyIds: [],
      },
    ],
  };

  return { manager, document };
}
