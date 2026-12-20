import {
  mat4RotationEuler,
  mat4Translation,
  multiplyMat4,
  solveKinematicChain,
  transformPoint3,
  type GripPoint,
  type HierarchicalJoint,
  type KinematicChain,
  type KinematicSolveResult,
  type Mat4,
} from './kinematics';

/**
 * Parametrický modul pro speciální valivá ložiska (kosoúhlá kuličková,
 * kuželíková, jehlová/axiální pro vysoce zatížené závěsy a 5osá vřetena Cortizo),
 * jejich import z CAD/JSON popisu, kinematickou integraci a výpočet
 * provozních vůlí se zohledněním tepelné dilatace.
 */

export type SpecialBearingKind =
  | 'angular_contact_ball'
  | 'tapered_roller'
  | 'needle_thrust'
  | 'hybrid_ceramic_spindle';

export interface ImportedBearingGeometry {
  readonly bearingId: string;
  readonly designation: string;
  readonly kind: SpecialBearingKind;
  readonly sourceFormat: 'step_brep_proxy' | 'json_cad' | 'parametric_cortizo_hinge';
  readonly boreDiameterMm: number;
  readonly outerDiameterMm: number;
  readonly widthMm: number;
  readonly rollingElementDiameterMm: number;
  readonly rollingElementCount: number;
  readonly contactAngleDeg: number;
  readonly nominalRadialClearanceUm: number;
  readonly nominalAxialClearanceUm?: number;
  readonly innerRingCtePerK?: number;
  readonly outerRingCtePerK?: number;
  readonly housingCtePerK?: number;
  readonly rollingElementCtePerK?: number;
  readonly housingWallFitInterferenceUm?: number;
  readonly referenceTempC?: number;
  readonly approximate?: boolean;
}

export interface ParametricRollingBearingSpec {
  readonly bearingId: string;
  readonly designation: string;
  readonly kind: SpecialBearingKind;
  readonly sourceFormat: 'step_brep_proxy' | 'json_cad' | 'parametric_cortizo_hinge';
  readonly boreDiameterMm: number;
  readonly outerDiameterMm: number;
  readonly widthMm: number;
  readonly pitchDiameterMm: number;
  readonly rollingElementDiameterMm: number;
  readonly rollingElementCount: number;
  readonly contactAngleDeg: number;
  readonly nominalRadialClearanceUm: number;
  readonly nominalAxialClearanceUm: number;
  readonly innerRingCtePerK: number;
  readonly outerRingCtePerK: number;
  readonly housingCtePerK: number;
  readonly rollingElementCtePerK: number;
  readonly housingWallFitInterferenceUm: number;
  readonly referenceTempC: number;
  readonly approximate: boolean;
}

export interface BearingThermalClearanceInput {
  readonly innerRingTempC: number;
  readonly outerRingTempC: number;
  readonly housingTempC?: number;
  readonly shaftRpm: number;
  readonly axialPreloadN?: number;
}

export type BearingClearanceStatus =
  | 'optimal'
  | 'preload_warning'
  | 'thermal_seizure'
  | 'excessive_looseness';

export interface BearingThermalClearanceResult {
  readonly bearingId: string;
  readonly designation: string;
  readonly operatingDeltaTInnerK: number;
  readonly operatingDeltaTOuterK: number;
  readonly innerRingExpansionUm: number;
  readonly outerRingAndHousingExpansionUm: number;
  readonly rollingElementExpansionUm: number;
  readonly centrifugalShaftGrowthUm: number;
  readonly effectiveRadialClearanceUm: number;
  readonly effectiveAxialClearanceUm: number;
  readonly clearanceDeltaUm: number;
  readonly status: BearingClearanceStatus;
  readonly cageRpm: number;
  readonly elementSpinRpm: number;
  readonly diagnostics_cs: readonly string[];
}

export interface BearingRotationSimulationStep {
  readonly stepIndex: number;
  readonly timeSec: number;
  readonly innerRingAngleDeg: number;
  readonly cageOrbitalAngleDeg: number;
  readonly elementSpinAngleDeg: number;
  readonly kinematicSolve: KinematicSolveResult;
  readonly firstRollerWorldPosMm: readonly [number, number, number];
}

export interface BearingRotationSimulationReport {
  readonly bearing: ParametricRollingBearingSpec;
  readonly clearance: BearingThermalClearanceResult;
  readonly steps: readonly BearingRotationSimulationStep[];
  readonly kinematicsValid: boolean;
}

const DEFAULT_STEEL_CTE = 11.5e-6;
const DEFAULT_ALUMINUM_CORTIZO_CTE = 23.4e-6;
const DEFAULT_CERAMIC_SI3N4_CTE = 3.2e-6;

/**
 * Validuje a importuje geometrii speciálního valivého ložiska do parametrického
 * modelu s roztečnou kružnicí, úhlem styku a materiálovými koeficienty roztažnosti.
 */
export function importSpecialRollingBearing(
  raw: ImportedBearingGeometry,
): ParametricRollingBearingSpec {
  if (raw.boreDiameterMm <= 0 || raw.outerDiameterMm <= raw.boreDiameterMm) {
    throw new Error(
      `Neplatné rozměry ložiska ${raw.designation}: D (${raw.outerDiameterMm} mm) musí být větší než d (${raw.boreDiameterMm} mm).`,
    );
  }
  if (raw.widthMm <= 0 || raw.rollingElementDiameterMm <= 0 || raw.rollingElementCount < 3) {
    throw new Error(
      `Neplatný počet nebo rozměr valivých elementů ložiska ${raw.designation}.`,
    );
  }

  const pitchDiameterMm = (raw.boreDiameterMm + raw.outerDiameterMm) * 0.5;
  const contactRad = (Math.max(0, Math.min(85, raw.contactAngleDeg)) * Math.PI) / 180;
  const defaultAxialUm =
    raw.contactAngleDeg > 2
      ? Math.round(raw.nominalRadialClearanceUm / Math.max(0.15, Math.tan(contactRad)) * 100) / 100
      : Math.round(raw.nominalRadialClearanceUm * 4 * 100) / 100;

  const defaultBallCte =
    raw.kind === 'hybrid_ceramic_spindle' ? DEFAULT_CERAMIC_SI3N4_CTE : DEFAULT_STEEL_CTE;

  return {
    bearingId: raw.bearingId,
    designation: raw.designation,
    kind: raw.kind,
    sourceFormat: raw.sourceFormat,
    boreDiameterMm: raw.boreDiameterMm,
    outerDiameterMm: raw.outerDiameterMm,
    widthMm: raw.widthMm,
    pitchDiameterMm,
    rollingElementDiameterMm: raw.rollingElementDiameterMm,
    rollingElementCount: raw.rollingElementCount,
    contactAngleDeg: raw.contactAngleDeg,
    nominalRadialClearanceUm: raw.nominalRadialClearanceUm,
    nominalAxialClearanceUm: raw.nominalAxialClearanceUm ?? defaultAxialUm,
    innerRingCtePerK: raw.innerRingCtePerK ?? DEFAULT_STEEL_CTE,
    outerRingCtePerK: raw.outerRingCtePerK ?? DEFAULT_STEEL_CTE,
    housingCtePerK: raw.housingCtePerK ?? DEFAULT_ALUMINUM_CORTIZO_CTE,
    rollingElementCtePerK: raw.rollingElementCtePerK ?? defaultBallCte,
    housingWallFitInterferenceUm: raw.housingWallFitInterferenceUm ?? 4,
    referenceTempC: raw.referenceTempC ?? 20,
    approximate: raw.approximate ?? raw.sourceFormat === 'step_brep_proxy',
  };
}

/**
 * Předdefinované přesné valivé ložisko vhodné pro těžké otočné závěsy nebo vřetena Cortizo.
 */
export function createCortizoSpindleBearingPreset(): ParametricRollingBearingSpec {
  return importSpecialRollingBearing({
    bearingId: 'BRG-COR-7008C',
    designation: '7008C/HCP4A Hybrid Cortizo Spindle',
    kind: 'hybrid_ceramic_spindle',
    sourceFormat: 'parametric_cortizo_hinge',
    boreDiameterMm: 40,
    outerDiameterMm: 68,
    widthMm: 15,
    rollingElementDiameterMm: 7.938,
    rollingElementCount: 18,
    contactAngleDeg: 15,
    nominalRadialClearanceUm: 18,
    housingCtePerK: DEFAULT_ALUMINUM_CORTIZO_CTE,
    housingWallFitInterferenceUm: 5,
    approximate: false,
  });
}

/**
 * Spočítá provozní radiální i axiální vůli ložiska se zohledněním tepelné dilatace
 * vnitřního/vnějšího kroužku, hliníkového tělesa Cortizo i odstředivé síly při otáčkách.
 */
export function computeBearingOperatingThermalClearance(
  bearing: ParametricRollingBearingSpec,
  input: BearingThermalClearanceInput,
): BearingThermalClearanceResult {
  const refT = bearing.referenceTempC;
  const deltaTInner = input.innerRingTempC - refT;
  const deltaTOuter = input.outerRingTempC - refT;
  const housingTempC = input.housingTempC ?? input.outerRingTempC;
  const deltaTHousing = housingTempC - refT;

  const innerRaceDiameterMm =
    bearing.pitchDiameterMm -
    bearing.rollingElementDiameterMm * Math.cos((bearing.contactAngleDeg * Math.PI) / 180);
  const outerRaceDiameterMm =
    bearing.pitchDiameterMm +
    bearing.rollingElementDiameterMm * Math.cos((bearing.contactAngleDeg * Math.PI) / 180);

  // Dilatace v mikrometrech (mm * 1000 * CTE * dT)
  const innerRingExpansionUm =
    innerRaceDiameterMm * 1000 * bearing.innerRingCtePerK * deltaTInner;

  // Vnější kroužek je uložen v hliníkovém tělese Cortizo -> kombinovaná poddajnost (70 % ocel + 30 % hliníkové uložení)
  const effectiveOuterCte = bearing.outerRingCtePerK * 0.7 + bearing.housingCtePerK * 0.3;
  const avgOuterDeltaT = (deltaTOuter + deltaTHousing) * 0.5;
  const outerRingAndHousingExpansionUm =
    outerRaceDiameterMm * 1000 * effectiveOuterCte * avgOuterDeltaT;

  const meanElementTempC = (input.innerRingTempC + input.outerRingTempC) * 0.5;
  const rollingElementExpansionUm =
    2 *
    bearing.rollingElementDiameterMm *
    1000 *
    bearing.rollingElementCtePerK *
    (meanElementTempC - refT);

  // Odstředivá radiální dilatace vnitřního kroužku při vyšších otáčkách
  const rpmNorm = Math.max(0, input.shaftRpm) / 10000;
  const centrifugalShaftGrowthUm = 0.008 * bearing.boreDiameterMm * rpmNorm * rpmNorm * 10;

  // Výsledná změna radiální vůle:
  // vnější kroužek vůli zvětšuje, vnitřní kroužek + valivé elementy + uložení + odstředivka vůli zmenšují
  const interferenceLossUm = bearing.housingWallFitInterferenceUm * 0.65;
  const preloadCompUm = (input.axialPreloadN ?? 0) * 0.004;
  const clearanceDeltaUm =
    outerRingAndHousingExpansionUm -
    innerRingExpansionUm -
    rollingElementExpansionUm -
    interferenceLossUm -
    centrifugalShaftGrowthUm -
    preloadCompUm;

  const effectiveRadialClearanceUm =
    Math.round((bearing.nominalRadialClearanceUm + clearanceDeltaUm) * 100) / 100;

  const sinAlpha = Math.max(
    0.1,
    Math.sin((Math.max(5, bearing.contactAngleDeg) * Math.PI) / 180),
  );
  const cosAlpha = Math.cos((bearing.contactAngleDeg * Math.PI) / 180);
  const effectiveAxialClearanceUm =
    Math.round((effectiveRadialClearanceUm / Math.max(0.18, sinAlpha / cosAlpha)) * 100) / 100;

  // Kinematické převody valivého ložiska bez prokluzu (vnitřní kroužek rotuje, vnější stojí)
  const ratioD = bearing.rollingElementDiameterMm / bearing.pitchDiameterMm;
  const cageRpm =
    Math.round(input.shaftRpm * 0.5 * (1 - ratioD * cosAlpha) * 100) / 100;
  const elementSpinRpm =
    Math.round(
      input.shaftRpm *
        (bearing.pitchDiameterMm / (2 * bearing.rollingElementDiameterMm)) *
        (1 - Math.pow(ratioD * cosAlpha, 2)) *
        100,
    ) / 100;

  let status: BearingClearanceStatus = 'optimal';
  const diagnostics: string[] = [];

  if (effectiveRadialClearanceUm <= 0) {
    status = 'thermal_seizure';
    diagnostics.push(
      `Nebezpečí tepelného zadření: provozní radiální vůle klesla na ${effectiveRadialClearanceUm} µm.`,
    );
  } else if (effectiveRadialClearanceUm < 4) {
    status = 'preload_warning';
    diagnostics.push(
      `Zvýšené tepelné předpětí ložiska: radiální vůle ${effectiveRadialClearanceUm} µm (doporučeno >= 4 µm).`,
    );
  } else if (effectiveRadialClearanceUm > bearing.nominalRadialClearanceUm * 2.2) {
    status = 'excessive_looseness';
    diagnostics.push(
      `Nadměrná provozní vůle ${effectiveRadialClearanceUm} µm vlivem roztažnosti hliníkového uložení.`,
    );
  } else {
    diagnostics.push(
      `Provozní vůle v normě: radiální ${effectiveRadialClearanceUm} µm, axiální ${effectiveAxialClearanceUm} µm.`,
    );
  }

  return {
    bearingId: bearing.bearingId,
    designation: bearing.designation,
    operatingDeltaTInnerK: Math.round(deltaTInner * 100) / 100,
    operatingDeltaTOuterK: Math.round(deltaTOuter * 100) / 100,
    innerRingExpansionUm: Math.round(innerRingExpansionUm * 100) / 100,
    outerRingAndHousingExpansionUm: Math.round(outerRingAndHousingExpansionUm * 100) / 100,
    rollingElementExpansionUm: Math.round(rollingElementExpansionUm * 100) / 100,
    centrifugalShaftGrowthUm: Math.round(centrifugalShaftGrowthUm * 100) / 100,
    effectiveRadialClearanceUm,
    effectiveAxialClearanceUm,
    clearanceDeltaUm: Math.round(clearanceDeltaUm * 100) / 100,
    status,
    cageRpm,
    elementSpinRpm,
    diagnostics_cs: diagnostics,
  };
}

/**
 * Sestaví hierarchický kinematický řetězec ložiska (vnější kroužek/těleso ->
 * vnitřní rotační kroužek -> klec a valivý element) pro předání do `solveKinematicChain`.
 */
export function buildBearingKinematicChain(
  bearing: ParametricRollingBearingSpec,
  innerRingAngleDeg: number,
  cageOrbitalAngleDeg: number,
  radialClearanceUm: number,
): KinematicChain {
  const outerId = `${bearing.bearingId}:outer-housing`;
  const innerId = `${bearing.bearingId}:inner-ring`;
  const cageId = `${bearing.bearingId}:cage`;
  const rollerId = `${bearing.bearingId}:element-0`;

  const pitchRadiusMm = bearing.pitchDiameterMm * 0.5;
  const radialShiftMm = radialClearanceUm * 0.0005;

  const gripsByComp: Record<string, readonly GripPoint[]> = {
    [outerId]: [
      {
        id: 'bore-axis',
        name: 'Osa uložení vnějšího kroužku',
        localPosition: [0, 0, 0],
        localRotationDeg: [0, 0, 0],
        purpose: 'roller',
      },
    ],
    [innerId]: [
      {
        id: 'inner-axis',
        name: 'Osa vnitřního kroužku',
        localPosition: [0, 0, 0],
        localRotationDeg: [0, 0, 0],
        purpose: 'roller',
      },
    ],
    [cageId]: [
      {
        id: 'cage-center',
        name: 'Střed klece',
        localPosition: [0, 0, 0],
        localRotationDeg: [0, 0, 0],
        purpose: 'roller',
      },
      {
        id: 'roller-pocket-0',
        name: 'Kapsa prvního valivého elementu',
        localPosition: [pitchRadiusMm + radialShiftMm, 0, 0],
        localRotationDeg: [0, 0, 0],
        purpose: 'roller',
      },
    ],
    [rollerId]: [
      {
        id: 'element-center',
        name: 'Střed valivého elementu',
        localPosition: [0, 0, 0],
        localRotationDeg: [0, 0, 0],
        purpose: 'roller',
      },
    ],
  };

  const joints: HierarchicalJoint[] = [
    {
      id: `${bearing.bearingId}:joint-inner-spin`,
      name: 'Rotace vnitřního kroužku',
      parentComponentId: outerId,
      childComponentId: innerId,
      parentGripId: 'bore-axis',
      childGripId: 'inner-axis',
      jointKind: 'revolute',
      allowedDof: { rz: true },
      state: { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: innerRingAngleDeg },
    },
    {
      id: `${bearing.bearingId}:joint-cage-orbit`,
      name: 'Orbitální pohyb klece',
      parentComponentId: outerId,
      childComponentId: cageId,
      parentGripId: 'bore-axis',
      childGripId: 'cage-center',
      jointKind: 'revolute',
      allowedDof: { rz: true },
      state: { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: cageOrbitalAngleDeg },
    },
    {
      id: `${bearing.bearingId}:joint-roller-pocket`,
      name: 'Vazba valivého elementu v kapse klece',
      parentComponentId: cageId,
      childComponentId: rollerId,
      parentGripId: 'roller-pocket-0',
      childGripId: 'element-center',
      jointKind: 'revolute',
      allowedDof: { rz: true },
      state: { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
    },
  ];

  return {
    id: `chain-${bearing.bearingId}`,
    rootComponentId: outerId,
    joints,
    gripPointsByComponent: gripsByComp,
  };
}

/**
 * Provede krokovou simulaci otáčení ložiska propojenou s provozní tepelnou vůlí.
 */
export function simulateSpecialBearingRotation(
  bearing: ParametricRollingBearingSpec,
  thermalInput: BearingThermalClearanceInput,
  options: {
    readonly totalShaftRotationDeg: number;
    readonly stepCount: number;
  },
): BearingRotationSimulationReport {
  const clearance = computeBearingOperatingThermalClearance(bearing, thermalInput);
  const stepCount = Math.max(2, options.stepCount);
  const dtSec =
    thermalInput.shaftRpm > 0
      ? options.totalShaftRotationDeg / ((thermalInput.shaftRpm / 60) * 360 * (stepCount - 1))
      : 0.05;

  const cageToShaftRatio =
    thermalInput.shaftRpm > 0 ? clearance.cageRpm / thermalInput.shaftRpm : 0.44;
  const spinToShaftRatio =
    thermalInput.shaftRpm > 0 ? clearance.elementSpinRpm / thermalInput.shaftRpm : 2.2;

  const steps: BearingRotationSimulationStep[] = [];
  for (let i = 0; i < stepCount; i += 1) {
    const tNorm = i / (stepCount - 1);
    const innerAngle = Math.round(options.totalShaftRotationDeg * tNorm * 1000) / 1000;
    const cageAngle = Math.round(innerAngle * cageToShaftRatio * 1000) / 1000;
    const spinAngle = Math.round(innerAngle * spinToShaftRatio * 1000) / 1000;

    const chain = buildBearingKinematicChain(
      bearing,
      innerAngle,
      cageAngle,
      clearance.effectiveRadialClearanceUm,
    );
    const kinematicSolve = solveKinematicChain(chain);
    const rollerTransform = kinematicSolve.transforms[`${bearing.bearingId}:element-0`];
    const firstRollerWorldPosMm: readonly [number, number, number] = rollerTransform
      ? [...rollerTransform.position]
      : [0, 0, 0];

    steps.push({
      stepIndex: i,
      timeSec: Math.round(i * dtSec * 10000) / 10000,
      innerRingAngleDeg: innerAngle,
      cageOrbitalAngleDeg: cageAngle,
      elementSpinAngleDeg: spinAngle,
      kinematicSolve,
      firstRollerWorldPosMm,
    });
  }

  return {
    bearing,
    clearance,
    steps,
    kinematicsValid: clearance.status !== 'thermal_seizure',
  };
}

/**
 * Katalogová položka speciálního ložiska včetně dynamické únosnosti a parametrů valivých prvků.
 */
export interface BearingCatalogEntry {
  readonly catalogCode: string;
  readonly manufacturerSeries: string;
  readonly spec: ParametricRollingBearingSpec;
  readonly dynamicLoadRatingC_N: number;
  readonly staticLoadRatingC0_N: number;
  readonly maxSpeedGreaseRpm: number;
  readonly racewayCurvatureRatio: number;
}

/**
 * Vstup teplotního pole z MKP / termomechanické analýzy sestavy Cortizo.
 */
export interface FemThermalFieldSample {
  readonly analysisStepId: string;
  readonly innerRingTempC: number;
  readonly outerRingTempC: number;
  readonly cortizoProfileSeatTempC: number;
  readonly thermalGradientKPerMm: readonly [number, number, number];
  readonly shaftRpm: number;
  readonly externalRadialLoadN: number;
  readonly externalAxialLoadN: number;
  readonly innerAngleDeg?: number;
}

/**
 * Kontaktní bod valivého prvku pro přenos radiálního i axiálního zatížení do profilu Cortizo.
 */
export interface RollingElementContactPoint {
  readonly elementIndex: number;
  readonly racewaySide: 'inner' | 'outer';
  readonly azimuthDeg: number;
  readonly localPositionMm: readonly [number, number, number];
  readonly worldPositionMm: readonly [number, number, number];
  readonly contactNormal: readonly [number, number, number];
  readonly radialLoadShareN: number;
  readonly axialLoadShareN: number;
  readonly contactStiffnessNPerMm: number;
}

/**
 * Výsledek přepočtu vnitřní geometrie ložiska z MKP teplotního pole s aktualizací matic 4x4.
 */
export interface DynamicInternalBearingGeometry {
  readonly catalogCode: string;
  readonly clearance: BearingThermalClearanceResult;
  readonly effectivePitchDiameterMm: number;
  readonly effectiveContactAngleDeg: number;
  readonly rollingElementDiameterThermMm: number;
  readonly contactPoints: readonly RollingElementContactPoint[];
  readonly assemblyMatrices: {
    readonly outerHousingMatrix: Mat4;
    readonly innerRingMatrix: Mat4;
    readonly cageMatrix: Mat4;
    readonly loadTransferFrameMatrix: Mat4;
    readonly rollingElementMatrices: readonly Mat4[];
  };
  readonly kinematicSolve: KinematicSolveResult;
}

export function createCortizoBearingCatalogEntry(): BearingCatalogEntry {
  return {
    catalogCode: 'COR-BRG-7008C-HYB',
    manufacturerSeries: 'Cortizo Precision Spindle / Pivot Series',
    spec: createCortizoSpindleBearingPreset(),
    dynamicLoadRatingC_N: 20800,
    staticLoadRatingC0_N: 14600,
    maxSpeedGreaseRpm: 22000,
    racewayCurvatureRatio: 0.515,
  };
}

/**
 * Dynamicky přepočítá vnitřní geometrii, vůle, úhel styku, kontaktní body pro přenos zatížení
 * a transformační matice 4x4 v mechanické sestavě Cortizo podle aktuálního teplotního pole MKP.
 */
export function recomputeBearingGeometryFromThermalField(
  catalog: BearingCatalogEntry,
  thermalField: FemThermalFieldSample,
  seatWorldTransform: {
    readonly position: readonly [number, number, number];
    readonly rotationDeg: readonly [number, number, number];
  } = { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
): DynamicInternalBearingGeometry {
  const spec = catalog.spec;
  const clearance = computeBearingOperatingThermalClearance(spec, {
    innerRingTempC: thermalField.innerRingTempC,
    outerRingTempC: thermalField.outerRingTempC,
    housingTempC: thermalField.cortizoProfileSeatTempC,
    shaftRpm: thermalField.shaftRpm,
    axialPreloadN: thermalField.externalAxialLoadN,
  });

  const meanDeltaT = (thermalField.innerRingTempC + thermalField.outerRingTempC) * 0.5 - spec.referenceTempC;
  const effectivePitchDiameterMm =
    Math.round(
      (spec.pitchDiameterMm * (1 + ((spec.innerRingCtePerK + spec.outerRingCtePerK) * 0.5) * meanDeltaT)) *
        10000,
    ) / 10000;
  const rollingElementDiameterThermMm =
    Math.round(
      (spec.rollingElementDiameterMm * (1 + spec.rollingElementCtePerK * meanDeltaT)) * 10000,
    ) / 10000;

  // Vliv axiálního posuvu a tepelné změny radiální vůle na provozní úhel styku
  const radialShiftMm = (clearance.clearanceDeltaUm * 0.001);
  const gradZ = thermalField.thermalGradientKPerMm[2] ?? 0;
  const contactAngleShiftDeg = -radialShiftMm * 35 + gradZ * 0.5;
  const effectiveContactAngleDeg =
    Math.round(Math.max(5, Math.min(45, spec.contactAngleDeg + contactAngleShiftDeg)) * 100) / 100;

  const innerAngleDeg = thermalField.innerAngleDeg ?? 0;
  const ratio = thermalField.shaftRpm > 0 ? clearance.cageRpm / thermalField.shaftRpm : 0.44;
  const cageOrbitalAngleDeg = Math.round(innerAngleDeg * ratio * 1000) / 1000;

  const chain = buildBearingKinematicChain(
    spec,
    innerAngleDeg,
    cageOrbitalAngleDeg,
    clearance.effectiveRadialClearanceUm,
  );
  const kinematicSolve = solveKinematicChain(chain, {
    [`${spec.bearingId}:outer-housing`]: {
      position: [...seatWorldTransform.position],
      rotationDeg: [...seatWorldTransform.rotationDeg],
    },
  });

  const baseSeatMat = multiplyMat4(
    mat4Translation(
      seatWorldTransform.position[0],
      seatWorldTransform.position[1],
      seatWorldTransform.position[2],
    ),
    mat4RotationEuler(
      seatWorldTransform.rotationDeg[0],
      seatWorldTransform.rotationDeg[1],
      seatWorldTransform.rotationDeg[2],
    ),
  );

  // Osové vychýlení tepelného spádu v uložení profilu Cortizo (pružná dilatace Z)
  const axialThermalOffsetMm =
    Math.round(
      spec.widthMm *
        spec.housingCtePerK *
        (thermalField.cortizoProfileSeatTempC - spec.referenceTempC) *
        10000,
    ) / 10000;
  const thermalSeatOffsetMat = mat4Translation(0, 0, axialThermalOffsetMm);

  const outerHousingMatrix =
    kinematicSolve.globalMatrices[`${spec.bearingId}:outer-housing`] ?? baseSeatMat;
  const innerRingMatrix = multiplyMat4(
    kinematicSolve.globalMatrices[`${spec.bearingId}:inner-ring`] ?? baseSeatMat,
    thermalSeatOffsetMat,
  );
  const cageMatrix =
    kinematicSolve.globalMatrices[`${spec.bearingId}:cage`] ?? baseSeatMat;

  const contactRad = (effectiveContactAngleDeg * Math.PI) / 180;
  const pitchRadiusMm = effectivePitchDiameterMm * 0.5;
  const nElements = spec.rollingElementCount;

  // Kontaktní body valivých prvků pro přenos radiálního i axiálního zatížení do rámu Cortizo
  const contactPoints: RollingElementContactPoint[] = [];
  const rollingElementMatrices: Mat4[] = [];
  const loadedZoneCount = Math.max(1, Math.floor(nElements * 0.45));

  for (let i = 0; i < nElements; i += 1) {
    const azDeg = (360 / nElements) * i + cageOrbitalAngleDeg;
    const azRad = (azDeg * Math.PI) / 180;
    const cx = pitchRadiusMm * Math.cos(azRad);
    const cy = pitchRadiusMm * Math.sin(azRad);
    const elemMat = multiplyMat4(
      outerHousingMatrix,
      multiplyMat4(mat4Translation(cx, cy, axialThermalOffsetMm * 0.5), mat4RotationEuler(0, 0, azDeg)),
    );
    rollingElementMatrices.push(elemMat);

    // Přenos zatížení: vážené rozložení (Stribeckova aproximace v zatížené půlzóně)
    const cosAz = Math.cos(azRad);
    const inLoadedZone = cosAz > 0;
    const radialWeight = inLoadedZone ? Math.pow(cosAz, 1.5) / loadedZoneCount : 0;
    const axialWeight = 1 / nElements;

    const normalOuter: readonly [number, number, number] = [
      Math.round(Math.cos(contactRad) * Math.cos(azRad) * 10000) / 10000,
      Math.round(Math.cos(contactRad) * Math.sin(azRad) * 10000) / 10000,
      Math.round(Math.sin(contactRad) * 10000) / 10000,
    ];

    const localOuter: readonly [number, number, number] = [
      Math.round((cx + (rollingElementDiameterThermMm * 0.5) * Math.cos(azRad)) * 1000) / 1000,
      Math.round((cy + (rollingElementDiameterThermMm * 0.5) * Math.sin(azRad)) * 1000) / 1000,
      Math.round(axialThermalOffsetMm * 0.5 * 1000) / 1000,
    ];

    contactPoints.push({
      elementIndex: i,
      racewaySide: 'outer',
      azimuthDeg: Math.round((azDeg % 360) * 100) / 100,
      localPositionMm: localOuter,
      worldPositionMm: transformPoint3(outerHousingMatrix, localOuter),
      contactNormal: normalOuter,
      radialLoadShareN: Math.round(thermalField.externalRadialLoadN * radialWeight * 100) / 100,
      axialLoadShareN: Math.round(thermalField.externalAxialLoadN * axialWeight * 100) / 100,
      contactStiffnessNPerMm: Math.round(42000 * Math.pow(rollingElementDiameterThermMm, 0.5)),
    });
  }

  const loadTransferFrameMatrix = multiplyMat4(
    outerHousingMatrix,
    multiplyMat4(
      mat4Translation(0, 0, axialThermalOffsetMm),
      mat4RotationEuler(gradZ * 0.1, effectiveContactAngleDeg * 0.05, 0),
    ),
  );

  return {
    catalogCode: catalog.catalogCode,
    clearance,
    effectivePitchDiameterMm,
    effectiveContactAngleDeg,
    rollingElementDiameterThermMm,
    contactPoints,
    assemblyMatrices: {
      outerHousingMatrix,
      innerRingMatrix,
      cageMatrix,
      loadTransferFrameMatrix,
      rollingElementMatrices,
    },
    kinematicSolve,
  };
}

export interface RealTimeBearingTransformSyncResult {
  readonly bearingId: string;
  readonly clearance: BearingThermalClearanceResult;
  readonly outerHousingMatrix: Mat4;
  readonly innerRingMatrix: Mat4;
  readonly cageMatrix: Mat4;
  readonly loadTransferFrameMatrix: Mat4;
  readonly synchronizedAssemblyTransforms: KinematicSolveResult['transforms'];
  readonly synchronizedGripPoints: KinematicSolveResult['globalGripPoints'];
}

/**
 * Synchronizuje lokální souřadný systém a 4×4 transformační matice ložiska
 * s celkovým kinematickým modelem sestavy v reálném čase podle vypočtené tepelné vůle.
 */
export function synchronizeBearingMatricesWithKinematicModel(
  bearing: ParametricRollingBearingSpec,
  clearance: BearingThermalClearanceResult,
  kinematicState: {
    readonly innerRingAngleDeg: number;
    readonly cageOrbitalAngleDeg: number;
    readonly assemblyRootTransform?: {
      readonly position: readonly [number, number, number];
      readonly rotationDeg: readonly [number, number, number];
    };
  },
): RealTimeBearingTransformSyncResult {
  const chain = buildBearingKinematicChain(
    bearing,
    kinematicState.innerRingAngleDeg,
    kinematicState.cageOrbitalAngleDeg,
    clearance.effectiveRadialClearanceUm,
  );

  const rootSeat = kinematicState.assemblyRootTransform ?? {
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
  };

  const solved = solveKinematicChain(chain, {
    [`${bearing.bearingId}:outer-housing`]: {
      position: [...rootSeat.position],
      rotationDeg: [...rootSeat.rotationDeg],
    },
  });

  const outerHousingMatrix =
    solved.globalMatrices[`${bearing.bearingId}:outer-housing`] ??
    mat4Translation(rootSeat.position[0], rootSeat.position[1], rootSeat.position[2]);

  // Posun osového a radiálního uložení podle vypočtené tepelné vůle v reálném čase
  const radialClearanceShiftMm = clearance.effectiveRadialClearanceUm * 0.0005;
  const axialClearanceShiftMm = clearance.effectiveAxialClearanceUm * 0.0005;
  const clearanceFrameMat = mat4Translation(
    radialClearanceShiftMm,
    0,
    axialClearanceShiftMm,
  );

  const innerRingMatrix = multiplyMat4(
    solved.globalMatrices[`${bearing.bearingId}:inner-ring`] ?? outerHousingMatrix,
    clearanceFrameMat,
  );
  const cageMatrix =
    solved.globalMatrices[`${bearing.bearingId}:cage`] ?? outerHousingMatrix;
  const loadTransferFrameMatrix = multiplyMat4(outerHousingMatrix, clearanceFrameMat);

  return {
    bearingId: bearing.bearingId,
    clearance,
    outerHousingMatrix,
    innerRingMatrix,
    cageMatrix,
    loadTransferFrameMatrix,
    synchronizedAssemblyTransforms: solved.transforms,
    synchronizedGripPoints: solved.globalGripPoints,
  };
}

export interface RacewayDeformationInput {
  readonly racewayRadialDeformationUm: number;
  readonly housingEllipticalOvalityUm: number;
  readonly shaftMisalignmentTiltDeg: number;
  readonly externalRadialLoadN: number;
  readonly externalAxialLoadN: number;
  readonly cageOrbitalAngleDeg?: number;
}

export type RollingContactStateKind =
  | 'clearance_gap'
  | 'active_hertz_contact'
  | 'negative_clearance_jam';

export interface ResolvedRacewayContactItem {
  readonly elementIndex: number;
  readonly azimuthDeg: number;
  readonly localDeformationUm: number;
  readonly contactState: RollingContactStateKind;
  readonly hertzContactForceN: number;
  readonly localContactPointMm: readonly [number, number, number];
}

export interface RacewayContactResolutionResult {
  readonly bearingId: string;
  readonly activeContactCount: number;
  readonly jammedElementCount: number;
  readonly unloadedElementCount: number;
  readonly resolvedRadialDisplacementUm: number;
  readonly maxContactForceN: number;
  readonly maxContactStressEstimateMPa: number;
  readonly mechanismFunctional: boolean;
  readonly contacts: readonly ResolvedRacewayContactItem[];
  readonly diagnostics_cs: readonly string[];
}

/**
 * Detekuje a numericky řeší kontakty valivých elementů s oběžnými drahami
 * v závislosti na tepelné vůli, ovalitě uložení a mechanické deformaci profilu Cortizo.
 */
export function detectAndResolveRacewayContactsFromDeformation(
  bearing: ParametricRollingBearingSpec,
  clearance: BearingThermalClearanceResult,
  deformation: RacewayDeformationInput,
): RacewayContactResolutionResult {
  const n = bearing.rollingElementCount;
  const pitchRadiusMm = bearing.pitchDiameterMm * 0.5;
  const halfClearanceUm = clearance.effectiveRadialClearanceUm * 0.5;
  const tiltUm =
    Math.sin((deformation.shaftMisalignmentTiltDeg * Math.PI) / 180) *
    bearing.widthMm *
    1000 *
    0.25;
  const cageDeg = deformation.cageOrbitalAngleDeg ?? 0;

  // Iterativní hledání rovnovážného radiálního posunutí hřídele (Gauss-Newton / půlení)
  // tak, aby součet radiálních složek Hertzových reakcí odpovídal vnějšímu zatížení.
  const hertzK = 35000 * Math.pow(bearing.rollingElementDiameterMm, 0.5); // N / mm^1.5
  let shiftUm = halfClearanceUm + 5;

  const evalRadialReaction = (radialShiftUm: number): number => {
    let sumFx = 0;
    for (let i = 0; i < n; i += 1) {
      const azRad = (((360 / n) * i + cageDeg) * Math.PI) / 180;
      const cosA = Math.cos(azRad);
      const localDeltaUm =
        radialShiftUm * cosA -
        halfClearanceUm +
        deformation.housingEllipticalOvalityUm * Math.cos(2 * azRad) +
        deformation.racewayRadialDeformationUm * Math.abs(cosA) +
        Math.abs(tiltUm) * 0.3;
      if (localDeltaUm > 0) {
        const deltaMm = localDeltaUm * 0.001;
        const force = hertzK * Math.pow(deltaMm, 1.5);
        sumFx += force * cosA;
      }
    }
    return sumFx;
  };

  if (deformation.externalRadialLoadN > 0) {
    let low = -50;
    let high = 250;
    for (let iter = 0; iter < 24; iter += 1) {
      const mid = (low + high) * 0.5;
      if (evalRadialReaction(mid) < deformation.externalRadialLoadN) {
        low = mid;
      } else {
        high = mid;
      }
    }
    shiftUm = (low + high) * 0.5;
  } else {
    shiftUm = 0;
  }

  const contacts: ResolvedRacewayContactItem[] = [];
  let activeContactCount = 0;
  let jammedElementCount = 0;
  let unloadedElementCount = 0;
  let maxContactForceN = 0;

  for (let i = 0; i < n; i += 1) {
    const azDeg = (360 / n) * i + cageDeg;
    const azRad = (azDeg * Math.PI) / 180;
    const cosA = Math.cos(azRad);
    const localDefUm =
      shiftUm * cosA -
      halfClearanceUm +
      deformation.housingEllipticalOvalityUm * Math.cos(2 * azRad) +
      deformation.racewayRadialDeformationUm * Math.abs(cosA) +
      Math.abs(tiltUm) * 0.3;

    let contactState: RollingContactStateKind = 'clearance_gap';
    let forceN = 0;

    if (localDefUm > 0) {
      const deltaMm = localDefUm * 0.001;
      forceN = Math.round(hertzK * Math.pow(deltaMm, 1.5) * 100) / 100;
      if (clearance.effectiveRadialClearanceUm <= 0 && localDefUm > 12) {
        contactState = 'negative_clearance_jam';
        jammedElementCount += 1;
      } else {
        contactState = 'active_hertz_contact';
        activeContactCount += 1;
      }
    } else {
      unloadedElementCount += 1;
    }

    if (forceN > maxContactForceN) {
      maxContactForceN = forceN;
    }

    contacts.push({
      elementIndex: i,
      azimuthDeg: Math.round((azDeg % 360) * 100) / 100,
      localDeformationUm: Math.round(localDefUm * 100) / 100,
      contactState,
      hertzContactForceN: forceN,
      localContactPointMm: [
        Math.round(pitchRadiusMm * Math.cos(azRad) * 1000) / 1000,
        Math.round(pitchRadiusMm * Math.sin(azRad) * 1000) / 1000,
        0,
      ],
    });
  }

  // Orientační Hertzův kontaktní tlak (MPa) ze špičkové síly na valivém prvku
  const maxContactStressEstimateMPa =
    Math.round(
      (280 * Math.pow(Math.max(0, maxContactForceN) / Math.max(1, bearing.rollingElementDiameterMm ** 2), 1 / 3)) *
        10,
    ) / 10;

  const mechanismFunctional =
    jammedElementCount === 0 && maxContactStressEstimateMPa < 2800;

  const diagnostics: string[] = [
    `Vyřešeno kontaktů: ${activeContactCount} aktivních, ${unloadedElementCount} v radiální vůli, ${jammedElementCount} v kolizním sevření.`,
  ];
  if (!mechanismFunctional) {
    diagnostics.push(
      'Varování extrémní teploty / deformace: mechanismus vykazuje tepelné sevření nebo překročení kontaktního tlaku.',
    );
  }

  return {
    bearingId: bearing.bearingId,
    activeContactCount,
    jammedElementCount,
    unloadedElementCount,
    resolvedRadialDisplacementUm: Math.round(shiftUm * 100) / 100,
    maxContactForceN: Math.round(maxContactForceN * 100) / 100,
    maxContactStressEstimateMPa,
    mechanismFunctional,
    contacts,
    diagnostics_cs: diagnostics,
  };
}

/**
 * Stav 6-DOF posunutí a natočení ložiskového uzlu v globálních souřadnicích sestavy.
 */
export type BearingPose6Dof = readonly [
  number, // uxMm
  number, // uyMm
  number, // uzMm
  number, // rxDeg
  number, // ryDeg
  number, // rzDeg
];

export type Matrix6x6 = readonly [
  readonly [number, number, number, number, number, number],
  readonly [number, number, number, number, number, number],
  readonly [number, number, number, number, number, number],
  readonly [number, number, number, number, number, number],
  readonly [number, number, number, number, number, number],
  readonly [number, number, number, number, number, number],
];

export interface StructuralDeformationState {
  readonly pose6Dof: BearingPose6Dof;
  readonly radialElasticDeflectionMm: number;
  readonly axialElasticDeflectionMm: number;
  readonly tiltMisalignmentDeg: number;
  readonly thermalClearance: BearingThermalClearanceResult;
}

export interface ExternalLoadVector {
  readonly fxN: number;
  readonly fyN: number;
  readonly fzN: number;
  readonly mxNm: number;
  readonly myNm: number;
  readonly mzNm: number;
}

export interface ResidualForceVector {
  readonly residual6Dof: readonly [number, number, number, number, number, number];
  readonly internalForce6Dof: readonly [number, number, number, number, number, number];
  readonly residualNormL2: number;
}

/**
 * Rozhraní kinematické vazby počítající Jacobiho matici J = ∂Φ / ∂q pro globální
 * nelineární solver sestavy.
 */
export interface BearingKinematicJacobianConstraint {
  readonly constraintId: string;
  readonly bearingId: string;
  evaluateConstraintResidual(
    pose: BearingPose6Dof,
    targetSeatPose: BearingPose6Dof,
  ): readonly [number, number, number, number, number, number];
  computeJacobianMatrix(
    pose: BearingPose6Dof,
    targetSeatPose: BearingPose6Dof,
  ): Matrix6x6;
}

/**
 * Strukturální rozhraní pro reziduální silové vektory R(u) = F_int(u) - F_ext
 * a tečnou matici tuhosti K_T(u) pro Newton-Raphsonův řešič.
 */
export interface StructuralResidualForceInterface {
  readonly componentId: string;
  computeResidualForceVector(
    state: StructuralDeformationState,
    externalLoads: ExternalLoadVector,
  ): ResidualForceVector;
  computeTangentStiffnessMatrix(state: StructuralDeformationState): Matrix6x6;
}

/**
 * Konkrétní nelineární vazba valivého ložiska s výpočtem 6×6 Jacobiho matice
 * i Hertzových reziduálních silových vektorů pro Newton-Raphsonův řešič.
 */
export class BearingNonlinearAssemblyConstraint
  implements BearingKinematicJacobianConstraint, StructuralResidualForceInterface
{
  readonly constraintId: string;
  readonly bearingId: string;
  readonly componentId: string;
  private readonly spec: ParametricRollingBearingSpec;

  constructor(spec: ParametricRollingBearingSpec, componentId?: string) {
    this.spec = spec;
    this.bearingId = spec.bearingId;
    this.constraintId = `kin-jac:${spec.bearingId}`;
    this.componentId = componentId ?? `${spec.bearingId}:structural-joint`;
  }

  evaluateConstraintResidual(
    pose: BearingPose6Dof,
    targetSeatPose: BearingPose6Dof,
  ): readonly [number, number, number, number, number, number] {
    // Radiální a axiální kinematická vazba + kuželové natočení kolem osy styku
    const dx = pose[0] - targetSeatPose[0];
    const dy = pose[1] - targetSeatPose[1];
    const dz = pose[2] - targetSeatPose[2];
    const contactSin = Math.sin((this.spec.contactAngleDeg * Math.PI) / 180);
    const drx = (pose[3] - targetSeatPose[3]) + 0.015 * dy * contactSin;
    const dry = (pose[4] - targetSeatPose[4]) - 0.015 * dx * contactSin;
    // Rotační stupeň volnosti Rz je pro valivé ložisko volný -> nízký valivý odpor
    const drz = (pose[5] - targetSeatPose[5]) * 0.02;
    return [dx, dy, dz, drx, dry, drz];
  }

  computeJacobianMatrix(
    pose: BearingPose6Dof,
    targetSeatPose: BearingPose6Dof,
  ): Matrix6x6 {
    const eps = 1e-6;
    const base = this.evaluateConstraintResidual(pose, targetSeatPose);
    const cols: number[][] = [];

    for (let j = 0; j < 6; j += 1) {
      const perturbed = [...pose] as [number, number, number, number, number, number];
      perturbed[j] = (perturbed[j] ?? 0) + eps;
      const val = this.evaluateConstraintResidual(perturbed, targetSeatPose);
      const col = new Array<number>(6);
      for (let i = 0; i < 6; i += 1) {
        col[i] = Math.round((((val[i] ?? 0) - (base[i] ?? 0)) / eps) * 1e6) / 1e6;
      }
      cols.push(col);
    }

    const row = (r: number): readonly [number, number, number, number, number, number] => [
      cols[0]![r]!,
      cols[1]![r]!,
      cols[2]![r]!,
      cols[3]![r]!,
      cols[4]![r]!,
      cols[5]![r]!,
    ];

    return [row(0), row(1), row(2), row(3), row(4), row(5)];
  }

  computeResidualForceVector(
    state: StructuralDeformationState,
    externalLoads: ExternalLoadVector,
  ): ResidualForceVector {
    const halfClearMm = Math.max(0, state.thermalClearance.effectiveRadialClearanceUm * 0.0005);
    const halfAxialClearMm = Math.max(0, state.thermalClearance.effectiveAxialClearanceUm * 0.0005);

    const kHertz = 36000 * Math.pow(this.spec.rollingElementDiameterMm, 0.5); // N/mm^1.5
    const ux = state.pose6Dof[0];
    const uy = state.pose6Dof[1];
    const uz = state.pose6Dof[2];
    const rxRad = (state.pose6Dof[3] * Math.PI) / 180;
    const ryRad = (state.pose6Dof[4] * Math.PI) / 180;
    const rzRad = (state.pose6Dof[5] * Math.PI) / 180;

    // Nelineární Hertzova síla při překročení poloviční radiální / axiální tepelné vůle
    const radialMag = Math.hypot(ux, uy);
    const radialPenetrationMm = Math.max(0, radialMag - halfClearMm);
    const radialForceN = radialMag > 1e-12 ? kHertz * Math.pow(radialPenetrationMm, 1.5) : 0;
    const fxInt = radialMag > 1e-12 ? radialForceN * (ux / radialMag) + 850 * ux : 0;
    const fyInt = radialMag > 1e-12 ? radialForceN * (uy / radialMag) + 850 * uy : 0;

    const axialPenMm = Math.max(0, Math.abs(uz) - halfAxialClearMm);
    const fzInt =
      Math.sign(uz) * kHertz * Math.pow(axialPenMm, 1.5) * 0.65 + 600 * uz;

    const momentArm = this.spec.widthMm * 0.5;
    const mxInt = 18000 * rxRad * (1 + momentArm * 0.05);
    const myInt = 18000 * ryRad * (1 + momentArm * 0.05);
    // Třecí moment valivého ložiska při rotaci Rz
    const mzInt = 12 * rzRad;

    const internalForce6Dof: readonly [number, number, number, number, number, number] = [
      fxInt,
      fyInt,
      fzInt,
      mxInt,
      myInt,
      mzInt,
    ];

    const residual6Dof: readonly [number, number, number, number, number, number] = [
      fxInt - externalLoads.fxN,
      fyInt - externalLoads.fyN,
      fzInt - externalLoads.fzN,
      mxInt - externalLoads.mxNm,
      myInt - externalLoads.myNm,
      mzInt - externalLoads.mzNm,
    ];

    const sumSq = residual6Dof.reduce((acc, v) => acc + v * v, 0);
    return {
      residual6Dof,
      internalForce6Dof,
      residualNormL2: Math.sqrt(sumSq),
    };
  }

  computeTangentStiffnessMatrix(state: StructuralDeformationState): Matrix6x6 {
    const epsDispMm = 1e-5;
    const epsRotDeg = 1e-4;
    const dummyLoads: ExternalLoadVector = {
      fxN: 0,
      fyN: 0,
      fzN: 0,
      mxNm: 0,
      myNm: 0,
      mzNm: 0,
    };
    const base = this.computeResidualForceVector(state, dummyLoads).internalForce6Dof;
    const cols: number[][] = [];

    for (let j = 0; j < 6; j += 1) {
      const h = j < 3 ? epsDispMm : epsRotDeg;
      const perturbedPose = [...state.pose6Dof] as [number, number, number, number, number, number];
      perturbedPose[j] = (perturbedPose[j] ?? 0) + h;
      const next = this.computeResidualForceVector(
        { ...state, pose6Dof: perturbedPose },
        dummyLoads,
      ).internalForce6Dof;

      const col = new Array<number>(6);
      for (let i = 0; i < 6; i += 1) {
        col[i] = ((next[i] ?? 0) - (base[i] ?? 0)) / h;
      }
      cols.push(col);
    }

    const row = (r: number): readonly [number, number, number, number, number, number] => [
      cols[0]![r]!,
      cols[1]![r]!,
      cols[2]![r]!,
      cols[3]![r]!,
      cols[4]![r]!,
      cols[5]![r]!,
    ];

    return [row(0), row(1), row(2), row(3), row(4), row(5)];
  }
}

function solveLinear6x6(mat: Matrix6x6, rhs: readonly number[]): number[] {
  const a = mat.map((r, i) => [...r, rhs[i] ?? 0]);
  for (let col = 0; col < 6; col += 1) {
    let pivotRow = col;
    let maxVal = Math.abs(a[col]![col]!);
    for (let r = col + 1; r < 6; r += 1) {
      const val = Math.abs(a[r]![col]!);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = r;
      }
    }
    if (pivotRow !== col) {
      const tmp = a[col]!;
      a[col] = a[pivotRow]!;
      a[pivotRow] = tmp;
    }
    const diag = Math.abs(a[col]![col]!) < 1e-9 ? 1e-9 : a[col]![col]!;
    for (let r = col + 1; r < 6; r += 1) {
      const factor = a[r]![col]! / diag;
      for (let c = col; c < 7; c += 1) {
        a[r]![c] = a[r]![c]! - factor * a[col]![c]!;
      }
    }
  }
  const x = new Array<number>(6).fill(0);
  for (let r = 5; r >= 0; r -= 1) {
    let sum = a[r]![6]!;
    for (let c = r + 1; c < 6; c += 1) {
      sum -= a[r]![c]! * x[c]!;
    }
    const diag = Math.abs(a[r]![r]!) < 1e-9 ? 1e-9 : a[r]![r]!;
    x[r] = sum / diag;
  }
  return x;
}

export interface NewtonRaphsonIterationRecord {
  readonly iteration: number;
  readonly residualNormL2: number;
  readonly stepNorm: number;
}

export interface NewtonRaphsonEquilibriumResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly equilibriumPose6Dof: BearingPose6Dof;
  readonly finalResidual: ResidualForceVector;
  readonly jacobianAtEquilibrium: Matrix6x6;
  readonly convergenceTrace: readonly NewtonRaphsonIterationRecord[];
}

/**
 * Newton-Raphsonův iterativní řešič rovnováhy ložiskového uzlu spojující
 * Jacobiho kinematickou vazbu a strukturální reziduální silové vektory.
 */
export function solveBearingAssemblyNewtonRaphson(
  constraint: BearingNonlinearAssemblyConstraint,
  clearance: BearingThermalClearanceResult,
  externalLoads: ExternalLoadVector,
  options?: {
    readonly initialPose?: BearingPose6Dof;
    readonly maxIterations?: number;
    readonly toleranceNorm?: number;
  },
): NewtonRaphsonEquilibriumResult {
  const maxIter = options?.maxIterations ?? 25;
  const tol = options?.toleranceNorm ?? 1e-3;
  let pose: [number, number, number, number, number, number] = [
    ...(options?.initialPose ?? [0.005, 0.001, 0.002, 0.01, 0.01, 0]),
  ];
  const trace: NewtonRaphsonIterationRecord[] = [];

  let state: StructuralDeformationState = {
    pose6Dof: pose,
    radialElasticDeflectionMm: Math.hypot(pose[0], pose[1]),
    axialElasticDeflectionMm: Math.abs(pose[2]),
    tiltMisalignmentDeg: Math.hypot(pose[3], pose[4]),
    thermalClearance: clearance,
  };
  let residual = constraint.computeResidualForceVector(state, externalLoads);
  let converged = residual.residualNormL2 <= tol;

  for (let iter = 1; iter <= maxIter && !converged; iter += 1) {
    const kTan = constraint.computeTangentStiffnessMatrix(state);
    const negRes = residual.residual6Dof.map((v) => -v);
    const deltaQ = solveLinear6x6(kTan, negRes);

    // Tlumený Newtonův krok pro zaručení konvergence při nelineárním náběhu Hertzova kontaktu
    let alpha = 1.0;
    let nextPose = pose;
    let nextRes = residual;
    for (let ls = 0; ls < 8; ls += 1) {
      const candidate: [number, number, number, number, number, number] = [
        pose[0] + alpha * (deltaQ[0] ?? 0),
        pose[1] + alpha * (deltaQ[1] ?? 0),
        pose[2] + alpha * (deltaQ[2] ?? 0),
        pose[3] + alpha * (deltaQ[3] ?? 0),
        pose[4] + alpha * (deltaQ[4] ?? 0),
        pose[5] + alpha * (deltaQ[5] ?? 0),
      ];
      const candState: StructuralDeformationState = {
        pose6Dof: candidate,
        radialElasticDeflectionMm: Math.hypot(candidate[0], candidate[1]),
        axialElasticDeflectionMm: Math.abs(candidate[2]),
        tiltMisalignmentDeg: Math.hypot(candidate[3], candidate[4]),
        thermalClearance: clearance,
      };
      const candRes = constraint.computeResidualForceVector(candState, externalLoads);
      if (candRes.residualNormL2 <= residual.residualNormL2 || ls === 7) {
        nextPose = candidate;
        nextRes = candRes;
        break;
      }
      alpha *= 0.5;
    }

    const stepNorm = Math.sqrt(deltaQ.reduce((acc, v) => acc + v * v, 0));
    pose = nextPose;
    state = {
      pose6Dof: pose,
      radialElasticDeflectionMm: Math.hypot(pose[0], pose[1]),
      axialElasticDeflectionMm: Math.abs(pose[2]),
      tiltMisalignmentDeg: Math.hypot(pose[3], pose[4]),
      thermalClearance: clearance,
    };
    residual = nextRes;
    trace.push({
      iteration: iter,
      residualNormL2: Math.round(residual.residualNormL2 * 1e6) / 1e6,
      stepNorm: Math.round(stepNorm * 1e6) / 1e6,
    });
    if (residual.residualNormL2 <= tol) {
      converged = true;
    }
  }

  const finalPose: BearingPose6Dof = [
    Math.round(pose[0] * 1e6) / 1e6,
    Math.round(pose[1] * 1e6) / 1e6,
    Math.round(pose[2] * 1e6) / 1e6,
    Math.round(pose[3] * 1e6) / 1e6,
    Math.round(pose[4] * 1e6) / 1e6,
    Math.round(pose[5] * 1e6) / 1e6,
  ];
  const jacobianAtEquilibrium = constraint.computeJacobianMatrix(
    finalPose,
    [0, 0, 0, 0, 0, 0],
  );

  return {
    converged,
    iterations: trace.length,
    equilibriumPose6Dof: finalPose,
    finalResidual: residual,
    jacobianAtEquilibrium,
    convergenceTrace: trace,
  };
}



