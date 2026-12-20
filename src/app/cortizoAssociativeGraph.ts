import {
  assertCortizoProfileForDag,
  isValidatedCortizoDagProfile,
  type ValidatedCortizoDagProfile,
} from '../data/cortizo/dagProfileGuards';
import type { ProfileRecord } from '../data/cortizo/schema';
import {
  DEFAULT_EPDM_GASKET,
  DEFAULT_PA66_THERMAL_BREAK,
  solveCoupledStiffnessWithTolerances,
  type CoupledStiffnessResult,
} from '../extensions/assembly/stiffnessThermalCoupler';
import type { AssemblyDocument } from '../extensions/assembly/schema';
import { createWindowFrameAssembly } from '../extensions/assembly/windowFrameSample';
import {
  buildCortizoBimAssociativeBundle,
  type BimAssociativeBundle,
} from '../extensions/manufacturing/cortizoBimAssociativeEngine';
import {
  buildCortizoFiveAxisCutSpec,
  type CortizoFiveAxisCutSpec,
} from '../extensions/manufacturing/cortizoFiveAxisBinding';
import {
  generateFiveAxisJointNcProgram,
  type GeneratedJointNcProgram,
  type ToleranceClass,
} from '../extensions/manufacturing/jointNcGenerator';
import { ReactiveStateBridge, type RecomputeDiffReport } from './reactiveStateBridge';
import type { DagNode } from './state/dependencyGraph';

/**
 * Sjednocená asociativní struktura spojující validované profily Cortizo,
 * parametrickou geometrii sestavy, tepelné mosty s elastickým těsněním,
 * BIM kusovník, pevnostní limity a 5-osé NC obrábění v jediném DAG grafu.
 *
 * Každá změna vstupního parametru selektivně zneplatní pouze závislou větev
 * a okamžitě přepočítá geometrii, kusovník, pevnostní/tepelné kontroly i NC kód.
 */

export interface AssociativeCortizoParameters {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly ambientTempC: number;
  readonly designWindForceN: number;
  readonly coatingThicknessUm: number;
  readonly toleranceClass?: ToleranceClass;
}

export interface ThermalStiffnessNodeOutput {
  readonly ambientTempC: number;
  readonly referenceTempC: number;
  readonly maxThermalExpansionMm: number;
  readonly thermalBreakLabel: string;
  readonly gasketLabel: string;
  readonly coupledStiffness: CoupledStiffnessResult;
  readonly withinTolerance: boolean;
}

export interface FiveAxisCamNodeOutput {
  readonly cutSpecs: readonly CortizoFiveAxisCutSpec[];
  readonly jointNcPrograms: readonly GeneratedJointNcProgram[];
  readonly totalGrossCutLengthMm: number;
  readonly coatingThicknessUm: number;
  readonly toleranceClass: ToleranceClass;
  readonly allProfilesVerified: boolean;
}

export interface ManufacturingDocsNodeOutput {
  readonly revisionTag: string;
  readonly assemblyId: string;
  readonly standardCompliance: readonly string[];
  readonly totalWeightKg: number;
  readonly totalSurfaceAreaM2: number;
  readonly totalNcLines: number;
  readonly strengthWithinTolerance: boolean;
  readonly nonlinearYielded: boolean;
  readonly verifiedFromCatalog: boolean;
  readonly notices_cs: readonly string[];
}

export interface AssociativeCortizoSnapshot {
  readonly assembly: AssemblyDocument;
  readonly thermalStiffness: ThermalStiffnessNodeOutput;
  readonly bimBundle: BimAssociativeBundle;
  readonly camOutput: FiveAxisCamNodeOutput;
  readonly docsOutput: ManufacturingDocsNodeOutput;
  readonly lastDiff: RecomputeDiffReport;
}

export interface BimToDagTransformInput {
  readonly profiles: readonly (ProfileRecord | ValidatedCortizoDagProfile)[];
  readonly initialParams: AssociativeCortizoParameters;
}

export interface BimToDagTransformResult {
  readonly validatedProfiles: readonly ValidatedCortizoDagProfile[];
  readonly profileCatalog: ReadonlyMap<string, ProfileRecord>;
  readonly nodes: readonly DagNode[];
}

export const ASSOCIATIVE_NODE_IDS = {
  params: 'params:window',
  geometry: 'geometry:assembly',
  thermal: 'thermal:stiffness',
  bim: 'bim:bom',
  cam: 'cam:nc5axis',
  docs: 'docs:manufacturing',
  staticMeta: 'meta:static-settings',
} as const;

function profileNodeId(code: string): string {
  return `profile:${code}`;
}

/**
 * Bezpečně převede vstupní profil (surový `ProfileRecord` nebo již ověřený
 * `ValidatedCortizoDagProfile`) do striktně validované struktury a zároveň
 * zachová případný `crossSection` pro 5-osé CAM vazby.
 */
function normalizeProfileEntry(
  raw: ProfileRecord | ValidatedCortizoDagProfile,
): { readonly validated: ValidatedCortizoDagProfile; readonly record: ProfileRecord } {
  if (isValidatedCortizoDagProfile(raw)) {
    const syntheticRecord: ProfileRecord = {
      schemaVersion: 1,
      code: raw.code,
      category: raw.category,
      system: raw.system,
      type: raw.type,
      descriptionCs: raw.descriptionCs,
      descriptionEs: '',
      weightGPerM: raw.weightGPerM,
      surfaceDm2PerM: raw.surfaceDm2PerM,
      depthMm: raw.depthMm,
      ptmMm: raw.ptmMm > 0 ? raw.ptmMm : undefined,
      note: '',
      approximate: raw.approximate,
    };
    return { validated: raw, record: syntheticRecord };
  }

  const validated = assertCortizoProfileForDag(raw);
  return { validated, record: raw };
}

/**
 * Převede fyzické, materiálové, tepelné a geometrické parametry profilů Cortizo
 * do orientovaných acyklických uzlů grafu (`DagNode[]`) propojujících geometrii,
 * tepelné mosty, BIM kusovník, 5-osé NC obrábění a výrobní dokumentaci.
 */
export function transformBimBindingsToDagNodes(
  input: BimToDagTransformInput,
): BimToDagTransformResult {
  if (input.profiles.length === 0) {
    throw new Error('Nelze sestavit asociativní DAG graf: seznam Cortizo profilů je prázdný.');
  }

  const validatedProfiles: ValidatedCortizoDagProfile[] = [];
  const profileCatalog = new Map<string, ProfileRecord>();
  const profileNodes: DagNode[] = [];
  const seenCodes = new Set<string>();

  for (const raw of input.profiles) {
    const { validated, record } = normalizeProfileEntry(raw);
    if (seenCodes.has(validated.code)) {
      continue;
    }
    seenCodes.add(validated.code);
    validatedProfiles.push(validated);
    profileCatalog.set(validated.code, record);

    profileNodes.push({
      id: profileNodeId(validated.code),
      kind: 'source',
      label: `Profil ${validated.code} (${validated.system})`,
      dependsOn: [],
      payload: {
        code: validated.code,
        system: validated.system,
        type: validated.type,
        category: validated.category,
        weightGPerM: validated.weightGPerM,
        surfaceDm2PerM: validated.surfaceDm2PerM,
        depthMm: validated.depthMm,
        areaMm2: validated.areaMm2,
        estimatedInertiaMm4: validated.estimatedInertiaMm4,
        ptmMm: validated.ptmMm,
        hasThermalBreak: validated.hasThermalBreak,
        thermalBreakMaterial: validated.thermalBreakMaterial,
        thermalBreakConductivityWPerMK: validated.thermalBreakConductivityWPerMK,
        aluminumCtePerK: validated.aluminumCtePerK,
        youngsModulusMPa: validated.youngsModulusMPa,
        yieldStrengthMPa: validated.yieldStrengthMPa,
        crossSectionSource: validated.crossSectionSource,
        verifiedFromCatalog: validated.verifiedFromCatalog,
      },
      approximate: validated.approximate,
      provenance: {
        sourceName: `cortizo:${validated.code}:${validated.crossSectionSource}`,
      },
    });
  }

  const anyApproximate = validatedProfiles.some((p) => p.approximate);
  const profileIds = profileNodes.map((n) => n.id);
  const tolClass: ToleranceClass = input.initialParams.toleranceClass ?? 'medium';

  const coreNodes: DagNode[] = [
    {
      id: ASSOCIATIVE_NODE_IDS.params,
      kind: 'parameter',
      label: 'Parametry okna a výroby',
      dependsOn: [],
      payload: {
        widthMm: input.initialParams.widthMm,
        heightMm: input.initialParams.heightMm,
        ambientTempC: input.initialParams.ambientTempC,
        designWindForceN: input.initialParams.designWindForceN,
        coatingThicknessUm: input.initialParams.coatingThicknessUm,
        toleranceClass: tolClass,
      },
      approximate: false,
      provenance: {},
    },
    {
      id: ASSOCIATIVE_NODE_IDS.geometry,
      kind: 'feature',
      label: 'Parametrická geometrie sestavy',
      dependsOn: [ASSOCIATIVE_NODE_IDS.params, ...profileIds],
      payload: {},
      approximate: anyApproximate,
      provenance: { engineVersion: 'cortizo-dag-1.0' },
    },
    {
      id: ASSOCIATIVE_NODE_IDS.thermal,
      kind: 'result',
      label: 'Tepelné mosty a matice tuhosti',
      dependsOn: [ASSOCIATIVE_NODE_IDS.geometry, ASSOCIATIVE_NODE_IDS.params],
      payload: {},
      approximate: anyApproximate,
      provenance: { engineVersion: 'cortizo-dag-1.0' },
    },
    {
      id: ASSOCIATIVE_NODE_IDS.bim,
      kind: 'result',
      label: 'BIM vazby a asociativní kusovník',
      dependsOn: [
        ASSOCIATIVE_NODE_IDS.geometry,
        ASSOCIATIVE_NODE_IDS.thermal,
        ASSOCIATIVE_NODE_IDS.params,
      ],
      payload: {},
      approximate: anyApproximate,
      provenance: { engineVersion: 'cortizo-dag-1.0' },
    },
    {
      id: ASSOCIATIVE_NODE_IDS.cam,
      kind: 'result',
      label: '5-osé NC obrábění a toleranční kompenzace',
      dependsOn: [
        ASSOCIATIVE_NODE_IDS.geometry,
        ASSOCIATIVE_NODE_IDS.thermal,
        ASSOCIATIVE_NODE_IDS.params,
      ],
      payload: {},
      approximate: anyApproximate,
      provenance: { engineVersion: 'cortizo-dag-1.0' },
    },
    {
      id: ASSOCIATIVE_NODE_IDS.docs,
      kind: 'result',
      label: 'Výrobní dokumentace a kontrola limitů',
      dependsOn: [ASSOCIATIVE_NODE_IDS.bim, ASSOCIATIVE_NODE_IDS.cam],
      payload: {},
      approximate: anyApproximate,
      provenance: { engineVersion: 'cortizo-dag-1.0' },
    },
    {
      id: ASSOCIATIVE_NODE_IDS.staticMeta,
      kind: 'setup',
      label: 'Statické nastavení dílny',
      dependsOn: [],
      payload: { workshopStandard: 'ISO 2768-m' },
      approximate: false,
      provenance: {},
    },
  ];

  return {
    validatedProfiles,
    profileCatalog,
    nodes: [...profileNodes, ...coreNodes],
  };
}

export type AssociativeParamKey =
  | 'widthMm'
  | 'heightMm'
  | 'ambientTempC'
  | 'designWindForceN'
  | 'coatingThicknessUm';

export interface AssociativeCortizoEngine {
  readonly bridge: ReactiveStateBridge;
  readonly validatedProfiles: readonly ValidatedCortizoDagProfile[];
  updateParameter(param: AssociativeParamKey, value: number): AssociativeCortizoSnapshot;
  getSnapshot(): AssociativeCortizoSnapshot;
}

/**
 * Vytvoří plně propojený reaktivní engine nad jedním DAG grafem.
 * Všechny vstupní profily jsou předem striktně validovány type guardem.
 */
export function createAssociativeCortizoEngine(
  input: BimToDagTransformInput,
): AssociativeCortizoEngine {
  const transformed = transformBimBindingsToDagNodes(input);
  const { validatedProfiles, profileCatalog, nodes } = transformed;
  const tolClass: ToleranceClass = input.initialParams.toleranceClass ?? 'medium';
  const fallbackProfile = validatedProfiles[0]!;
  const fallbackRecord = profileCatalog.get(fallbackProfile.code)!;

  const bridge = new ReactiveStateBridge(nodes, [
    {
      id: 'widthMm',
      label: 'Šířka okna',
      expression: String(input.initialParams.widthMm),
      unit: 'mm',
      min: 300,
      max: 4500,
    },
    {
      id: 'heightMm',
      label: 'Výška okna',
      expression: String(input.initialParams.heightMm),
      unit: 'mm',
      min: 300,
      max: 3500,
    },
    {
      id: 'ambientTempC',
      label: 'Okolní teplota',
      expression: String(input.initialParams.ambientTempC),
      unit: 'count',
      min: -40,
      max: 80,
    },
    {
      id: 'designWindForceN',
      label: 'Zatížení větrem',
      expression: String(input.initialParams.designWindForceN),
      unit: 'N',
      min: 0,
      max: 5000,
    },
    {
      id: 'coatingThicknessUm',
      label: 'Tloušťka laku (µm)',
      expression: String(input.initialParams.coatingThicknessUm),
      unit: 'count',
      min: 0,
      max: 300,
    },
  ]);

  const refTempC = 20;

  bridge.registerComputeHandler(ASSOCIATIVE_NODE_IDS.geometry, (_node, _deps, params) => {
    const widthMm = params['widthMm'] ?? input.initialParams.widthMm;
    const heightMm = params['heightMm'] ?? input.initialParams.heightMm;
    return createWindowFrameAssembly({
      widthMm,
      heightMm,
      sectionWidthMm: fallbackProfile.depthMm,
      sectionHeightMm: Math.max(30, fallbackProfile.depthMm * 0.7),
    });
  });

  bridge.registerComputeHandler(ASSOCIATIVE_NODE_IDS.thermal, (_node, deps, params) => {
    const assembly = deps[ASSOCIATIVE_NODE_IDS.geometry] as AssemblyDocument;
    const ambientTempC = params['ambientTempC'] ?? input.initialParams.ambientTempC;
    const windForceN = params['designWindForceN'] ?? input.initialParams.designWindForceN;
    const deltaT = ambientTempC - refTempC;

    let maxThermalExpansionMm = 0;
    let weightedAreaSum = 0;
    let lengthSum = 0;
    for (const comp of assembly.components) {
      const vp = validatedProfiles.find((p) => p.code === comp.profileCode) ?? fallbackProfile;
      const expMm = Math.round(comp.lengthMm * vp.aluminumCtePerK * deltaT * 1000) / 1000;
      if (Math.abs(expMm) > Math.abs(maxThermalExpansionMm)) {
        maxThermalExpansionMm = expMm;
      }
      weightedAreaSum += vp.areaMm2;
      lengthSum += comp.lengthMm;
    }

    const avgLength = lengthSum / Math.max(1, assembly.components.length);
    const avgArea = weightedAreaSum / Math.max(1, assembly.components.length);
    const thermalLoadN = Math.abs(deltaT) * 1.8;
    const coupledStiffness = solveCoupledStiffnessWithTolerances({
      profileLengthMm: avgLength,
      profileAreaMm2: avgArea,
      nodalLoadsN: [windForceN * 0.3 + thermalLoadN, 0],
      thermalBreak: DEFAULT_PA66_THERMAL_BREAK,
      gasket: DEFAULT_EPDM_GASKET,
    });

    const out: ThermalStiffnessNodeOutput = {
      ambientTempC,
      referenceTempC: refTempC,
      maxThermalExpansionMm,
      thermalBreakLabel: DEFAULT_PA66_THERMAL_BREAK.materialLabel,
      gasketLabel: DEFAULT_EPDM_GASKET.materialLabel,
      coupledStiffness,
      withinTolerance: coupledStiffness.withinTolerance,
    };
    return out;
  });

  bridge.registerComputeHandler(ASSOCIATIVE_NODE_IDS.bim, (_node, deps, params) => {
    const assembly = deps[ASSOCIATIVE_NODE_IDS.geometry] as AssemblyDocument;
    return buildCortizoBimAssociativeBundle({
      assembly,
      profileCatalog,
      ambientTempC: params['ambientTempC'] ?? input.initialParams.ambientTempC,
      referenceTempC: refTempC,
      designWindForceN: params['designWindForceN'] ?? input.initialParams.designWindForceN,
    });
  });

  bridge.registerComputeHandler(ASSOCIATIVE_NODE_IDS.cam, (_node, deps, params) => {
    const assembly = deps[ASSOCIATIVE_NODE_IDS.geometry] as AssemblyDocument;
    const coatingThicknessUm =
      params['coatingThicknessUm'] ?? input.initialParams.coatingThicknessUm;

    const cutSpecs: CortizoFiveAxisCutSpec[] = assembly.components.map((comp) => {
      const record = profileCatalog.get(comp.profileCode) ?? fallbackRecord;
      const isTransom = comp.id.includes('transom');
      return buildCortizoFiveAxisCutSpec({
        profile: record,
        nominalLengthMm: comp.lengthMm,
        startMiterAngleDeg: isTransom ? 90 : 45,
        endMiterAngleDeg: isTransom ? 90 : 45,
      });
    });

    const jointNcPrograms: GeneratedJointNcProgram[] = assembly.constraints
      .filter((c) => c.kind === 'miter' || c.kind === 'tee')
      .map((c) => {
        const comp = assembly.components.find((m) => m.id === c.entityA.componentId);
        return generateFiveAxisJointNcProgram({
          jointId: c.id,
          profileCode: comp?.profileCode ?? fallbackProfile.code,
          kind: c.kind === 'tee' ? 'tee_coped' : 'miter_45',
          intersectionAngleDeg: 90,
          sectionWidthMm: comp?.sectionWidthMm ?? fallbackProfile.depthMm,
          sectionHeightMm: comp?.sectionHeightMm ?? 40,
          targetCutDepthMm: 22,
          nodePositionMm: comp?.transform.position ?? [0, 0, 0],
          coatingThicknessUm,
          toleranceClass: tolClass,
        });
      });

    const totalGrossCutLengthMm =
      Math.round(cutSpecs.reduce((s, c) => s + c.grossCutLengthMm, 0) * 100) / 100;

    const out: FiveAxisCamNodeOutput = {
      cutSpecs,
      jointNcPrograms,
      totalGrossCutLengthMm,
      coatingThicknessUm,
      toleranceClass: tolClass,
      allProfilesVerified: cutSpecs.every((c) => c.verifiedFromCatalog),
    };
    return out;
  });

  bridge.registerComputeHandler(ASSOCIATIVE_NODE_IDS.docs, (_node, deps) => {
    const bim = deps[ASSOCIATIVE_NODE_IDS.bim] as BimAssociativeBundle;
    const cam = deps[ASSOCIATIVE_NODE_IDS.cam] as FiveAxisCamNodeOutput;
    const totalNcLines = cam.jointNcPrograms.reduce((s, p) => s + p.lineCount, 0);
    const notices = [...bim.bomNotices_cs];
    if (!cam.allProfilesVerified) {
      notices.push('NC výstupy vycházejí z částečně náhradních (equivalent) průřezů — před spuštěním stroje doplňte DXF konturu.');
    }
    const out: ManufacturingDocsNodeOutput = {
      revisionTag: bridge.graph.getActiveRevision().revisionHash.slice(0, 8),
      assemblyId: bim.assemblyId,
      standardCompliance: bim.standardCompliance,
      totalWeightKg: bim.totalWeightKg,
      totalSurfaceAreaM2: bim.totalSurfaceAreaM2,
      totalNcLines,
      strengthWithinTolerance: bim.coupledStiffnessWithinTolerance && !bim.nonlinearYielded,
      nonlinearYielded: bim.nonlinearYielded,
      verifiedFromCatalog: cam.allProfilesVerified,
      notices_cs: notices,
    };
    return out;
  });

  let lastDiff = bridge.recomputeDirty();

  const getSnapshot = (): AssociativeCortizoSnapshot => ({
    assembly: bridge.getNodeValue<AssemblyDocument>(ASSOCIATIVE_NODE_IDS.geometry)!,
    thermalStiffness: bridge.getNodeValue<ThermalStiffnessNodeOutput>(ASSOCIATIVE_NODE_IDS.thermal)!,
    bimBundle: bridge.getNodeValue<BimAssociativeBundle>(ASSOCIATIVE_NODE_IDS.bim)!,
    camOutput: bridge.getNodeValue<FiveAxisCamNodeOutput>(ASSOCIATIVE_NODE_IDS.cam)!,
    docsOutput: bridge.getNodeValue<ManufacturingDocsNodeOutput>(ASSOCIATIVE_NODE_IDS.docs)!,
    lastDiff,
  });

  return {
    bridge,
    validatedProfiles,
    updateParameter(param: AssociativeParamKey, value: number): AssociativeCortizoSnapshot {
      const res = bridge.updateParameterFromUi(param, String(value), ASSOCIATIVE_NODE_IDS.params);
      if (!res.paramResult.valid) {
        throw new Error(
          `Neplatná hodnota parametru "${param}": ${[...res.paramResult.errors, ...res.paramResult.ruleViolations.map((v) => v.message_cs)].join('; ')}`,
        );
      }
      lastDiff = bridge.recomputeDirty();
      return getSnapshot();
    },
    getSnapshot,
  };
}
