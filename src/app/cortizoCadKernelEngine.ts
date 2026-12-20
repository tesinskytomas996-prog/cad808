import type {
  AxisAlignedBounds,
  EdgeMeshPolyline,
  MeshMaterialKey,
  PartMeshPacket,
  SceneMeshPacket,
} from '../kernel/meshTypes';
import {
  FASTENER_LIBRARY,
  GASKET_MATERIAL_LIBRARY,
} from '../extensions/assembly/fastenerAndGasketLibrary';
import {
  parseAndExtractCortizoParams,
  queryCortizoExtractorStrictJson,
  type ExtractedCortizoCadParameters,
} from './cortizoStrictJsonEngine';
import type { CommandDispatcher } from './sceneTransactionSystem';

export type CortizoAssemblyPreset =
  | 'standard-window'
  | 'balcony-door'
  | 'sliding-door'
  | 'window-with-fanlight'
  | 'sliding-door-fanlight'
  | 'triple-bay-window'
  | 'hs-portal'
  | 'corner-window';

export type CortizoMuntinGrid = 'none' | '1x1' | '2x1' | '2x2';

export type CortizoSashLayout =
  | 'single'
  | 'double-sash'
  | 'fixed-plus-sash'
  | 'double-sliding'
  | 'triple-bay'
  | 'hs-portal'
  | 'corner-90';

export interface CortizoSashLayoutSpec {
  readonly id: CortizoSashLayout;
  readonly labelCs: string;
  readonly descriptionCs: string;
}

export const CORTIZO_SASH_LAYOUTS: readonly CortizoSashLayoutSpec[] = [
  {
    id: 'single',
    labelCs: 'Jednokřídlé',
    descriptionCs: 'Jedno otevíravé nebo posuvné křídlo v obvodovém rámu.',
  },
  {
    id: 'double-sash',
    labelCs: 'Dvoukřídlé',
    descriptionCs: 'Středový sloupek / štulp a dvě samostatná křídla.',
  },
  {
    id: 'fixed-plus-sash',
    labelCs: 'Fix + křídlo',
    descriptionCs: 'Levé pevné zasklení a pravé otevíravé křídlo se sloupkem.',
  },
  {
    id: 'double-sliding',
    labelCs: '2-křídlý posuv',
    descriptionCs: 'Dvě překrývající se posuvná křídla na dvou kolejnicích.',
  },
  {
    id: 'triple-bay',
    labelCs: '3-polové (fix+kř+fix)',
    descriptionCs: 'Dvě postranní pevná pole a středové otevíravé křídlo.',
  },
  {
    id: 'hs-portal',
    labelCs: 'HS-portál',
    descriptionCs: 'Velkoformátová zdvižně-posuvná stěna s pojezdy do 300 kg.',
  },
  {
    id: 'corner-90',
    labelCs: 'Roh 90°',
    descriptionCs: 'Rohové napojení 90° s rohovým sloupkem a bočním křídlem.',
  },
];

export type CortizoHandleStyle = 'standard' | 'security-key' | 'long-bar';

export interface CortizoHandleStyleSpec {
  readonly id: CortizoHandleStyle;
  readonly labelCs: string;
  readonly surchargeCzk: number;
}

export const CORTIZO_HANDLE_STYLES: readonly CortizoHandleStyleSpec[] = [
  { id: 'standard', labelCs: 'Standardní klika', surchargeCzk: 0 },
  { id: 'security-key', labelCs: 'Bezpečnostní s klíčem', surchargeCzk: 580 },
  { id: 'long-bar', labelCs: 'Dlouhé nerez madlo', surchargeCzk: 1290 },
];

export type CortizoSashAction = 'closed' | 'open' | 'tilt' | 'micro' | 'slide';

export type CortizoEnergyClass = 'A+' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface CortizoThermalPhysics {
  readonly uwWPerM2K: number;
  readonly ufWPerM2K: number;
  readonly ugWPerM2K: number;
  readonly psiGWPerMK: number;
  readonly agM2: number;
  readonly afM2: number;
  readonly lgM: number;
  readonly energyClass: CortizoEnergyClass;
  readonly acousticRwDb: number;
  readonly windLoadClass: string;
  readonly tripleGlazing: boolean;
}

export interface CortizoHardwareKitItem {
  readonly code: string;
  readonly labelCs: string;
  readonly quantity: number;
  readonly unit: 'ks' | 'sada' | 'm';
  readonly noteCs: string;
}

export interface CortizoGlassCutSpec {
  readonly id: string;
  readonly labelCs: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly thicknessMm: number;
  readonly areaM2: number;
  readonly quantity: number;
}

export interface CortizoProfileFinishOption {
  readonly id: string;
  readonly labelCs: string;
  readonly code: string;
  readonly colorHex: string;
  readonly metalness: number;
  readonly roughness: number;
  readonly surchargePct: number;
  readonly isWoodgrain?: boolean;
  readonly woodGrainAccentHex?: string;
}

export interface CortizoStructuralCheck {
  readonly sashWeightKg: number;
  readonly maxHingeLoadKg: number;
  readonly recommendedHinges: number;
  readonly loadUtilizationPct: number;
  readonly windDeflectionRatio: number;
  readonly deflectionLimitRatio: number;
  readonly status: 'ok' | 'warning' | 'critical';
  readonly recommendationCs: string;
}

export interface CortizoCncOperation {
  readonly id: string;
  readonly code: string;
  readonly partCs: string;
  readonly kind: 'handle' | 'drainage' | 'hinge' | 'lock';
  readonly labelCs: string;
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly noteCs: string;
}

export const CORTIZO_RAL_FINISHES: readonly CortizoProfileFinishOption[] = [
  {
    id: 'elox-silver',
    labelCs: 'Stříbrný Elox',
    code: 'E6/EV1',
    colorHex: '#c3ccd4',
    metalness: 0.78,
    roughness: 0.34,
    surchargePct: 0,
  },
  {
    id: 'ral-7016',
    labelCs: 'Antracitová šedá',
    code: 'RAL 7016',
    colorHex: '#3a4149',
    metalness: 0.28,
    roughness: 0.48,
    surchargePct: 12,
  },
  {
    id: 'ral-9005',
    labelCs: 'Hluboká černá',
    code: 'RAL 9005',
    colorHex: '#1b1e23',
    metalness: 0.22,
    roughness: 0.46,
    surchargePct: 14,
  },
  {
    id: 'ral-9016',
    labelCs: 'Dopravní bílá',
    code: 'RAL 9016',
    colorHex: '#eceef0',
    metalness: 0.1,
    roughness: 0.42,
    surchargePct: 6,
  },
  {
    id: 'elox-bronze',
    labelCs: 'Bronzový Elox',
    code: 'E6/C33',
    colorHex: '#6c563f',
    metalness: 0.76,
    roughness: 0.32,
    surchargePct: 18,
  },
  {
    id: 'elox-champagne',
    labelCs: 'Šampaňský Elox',
    code: 'E6/C31',
    colorHex: '#b8a586',
    metalness: 0.8,
    roughness: 0.3,
    surchargePct: 18,
  },
  {
    id: 'ral-8019',
    labelCs: 'Šedohnědá',
    code: 'RAL 8019',
    colorHex: '#4a3d35',
    metalness: 0.2,
    roughness: 0.5,
    surchargePct: 12,
  },
  {
    id: 'wood-golden-oak',
    labelCs: 'Zlatý dub (dekor)',
    code: 'DEKOR-ZD',
    colorHex: '#b57b3c',
    metalness: 0.04,
    roughness: 0.62,
    surchargePct: 26,
    isWoodgrain: true,
    woodGrainAccentHex: '#633915',
  },
  {
    id: 'wood-walnut',
    labelCs: 'Ořech (dekor)',
    code: 'DEKOR-OR',
    colorHex: '#6e472c',
    metalness: 0.04,
    roughness: 0.62,
    surchargePct: 26,
    isWoodgrain: true,
    woodGrainAccentHex: '#331d0e',
  },
  {
    id: 'wood-anthracite-oak',
    labelCs: 'Antracitový dub',
    code: 'DEKOR-AD',
    colorHex: '#464d56',
    metalness: 0.06,
    roughness: 0.6,
    surchargePct: 28,
    isWoodgrain: true,
    woodGrainAccentHex: '#202429',
  },
];

export interface CortizoGlassTypeOption {
  readonly id: string;
  readonly labelCs: string;
  readonly ugWPerM2K: number;
  readonly colorHex: string;
  readonly opacity: number;
  readonly roughness: number;
  readonly pricePerM2Czk: number;
}

export const CORTIZO_GLASS_TYPES: readonly CortizoGlassTypeOption[] = [
  {
    id: 'clear-low-e',
    labelCs: 'Čiré Low-E',
    ugWPerM2K: 1.0,
    colorHex: '#9fd0ee',
    opacity: 0.32,
    roughness: 0.06,
    pricePerM2Czk: 2150,
  },
  {
    id: 'solar-grey',
    labelCs: 'Protisluneční šedé',
    ugWPerM2K: 1.0,
    colorHex: '#4f5d6b',
    opacity: 0.48,
    roughness: 0.05,
    pricePerM2Czk: 3150,
  },
  {
    id: 'frosted-satin',
    labelCs: 'Mléčné Satinato',
    ugWPerM2K: 1.1,
    colorHex: '#dbe5ec',
    opacity: 0.72,
    roughness: 0.42,
    pricePerM2Czk: 2790,
  },
  {
    id: 'bronze-tinted',
    labelCs: 'Bronzové reflexní',
    ugWPerM2K: 1.0,
    colorHex: '#8d7256',
    opacity: 0.44,
    roughness: 0.06,
    pricePerM2Czk: 3290,
  },
];

export function getProfileFinish(finishId?: string): CortizoProfileFinishOption {
  return (
    CORTIZO_RAL_FINISHES.find((f) => f.id === finishId) ??
    CORTIZO_RAL_FINISHES[0]!
  );
}

export function getGlassType(glassTypeId?: string): CortizoGlassTypeOption {
  return (
    CORTIZO_GLASS_TYPES.find((g) => g.id === glassTypeId) ??
    CORTIZO_GLASS_TYPES[0]!
  );
}

export interface CortizoAssemblyPresetSpec {
  readonly id: CortizoAssemblyPreset;
  readonly labelCs: string;
  readonly descriptionCs: string;
  readonly defaultProfile: string;
  readonly defaultSashLayout: CortizoSashLayout;
  readonly defaultWidthMm: number;
  readonly defaultHeightMm: number;
  readonly defaultSlideMm: number;
  readonly includeThreshold: boolean;
  readonly includeFanlight: boolean;
  readonly defaultFanlightHeightMm: number;
  readonly slidingTrack: boolean;
}

export const CORTIZO_ASSEMBLY_PRESETS: readonly CortizoAssemblyPresetSpec[] = [
  {
    id: 'standard-window',
    labelCs: 'Otevíravé okno',
    descriptionCs: 'Obvodový rám, 1 křídlo, izolační sklo a klika.',
    defaultProfile: 'COR 70',
    defaultSashLayout: 'single',
    defaultWidthMm: 1200,
    defaultHeightMm: 1500,
    defaultSlideMm: 0,
    includeThreshold: false,
    includeFanlight: false,
    defaultFanlightHeightMm: 0,
    slidingTrack: false,
  },
  {
    id: 'sliding-door',
    labelCs: 'Posuvné dveře',
    descriptionCs: 'Nízký práh, vodicí kolejnice a 2-křídlý posuv.',
    defaultProfile: 'COR 4200',
    defaultSashLayout: 'double-sliding',
    defaultWidthMm: 2200,
    defaultHeightMm: 2100,
    defaultSlideMm: 280,
    includeThreshold: true,
    includeFanlight: false,
    defaultFanlightHeightMm: 0,
    slidingTrack: true,
  },
  {
    id: 'window-with-fanlight',
    labelCs: 'Okno s nadsvětlíkem',
    descriptionCs: 'Pevný horní nadsvětlík oddělený poutcem nad okenním křídlem.',
    defaultProfile: 'COR 70',
    defaultSashLayout: 'fixed-plus-sash',
    defaultWidthMm: 1800,
    defaultHeightMm: 2100,
    defaultSlideMm: 0,
    includeThreshold: false,
    includeFanlight: true,
    defaultFanlightHeightMm: 450,
    slidingTrack: false,
  },
  {
    id: 'sliding-door-fanlight',
    labelCs: 'Posuvné dveře + nadsvětlík',
    descriptionCs: 'Nízký práh, kolejnice, posuvná křídla a horní nadsvětlík.',
    defaultProfile: 'COR Vision',
    defaultSashLayout: 'double-sliding',
    defaultWidthMm: 2400,
    defaultHeightMm: 2500,
    defaultSlideMm: 320,
    includeThreshold: true,
    includeFanlight: true,
    defaultFanlightHeightMm: 460,
    slidingTrack: true,
  },
  {
    id: 'balcony-door',
    labelCs: 'Balkonové dveře',
    descriptionCs: 'Nízký práh, dlouhé nerez madlo a dveřní křídlo COR 70.',
    defaultProfile: 'COR 70',
    defaultSashLayout: 'single',
    defaultWidthMm: 950,
    defaultHeightMm: 2200,
    defaultSlideMm: 0,
    includeThreshold: true,
    includeFanlight: false,
    defaultFanlightHeightMm: 0,
    slidingTrack: false,
  },
  {
    id: 'triple-bay-window',
    labelCs: '3-polové okno',
    descriptionCs: 'Symetrické třípolové okno: fixní boky a středové otevíravé křídlo.',
    defaultProfile: 'COR 70',
    defaultSashLayout: 'triple-bay',
    defaultWidthMm: 2600,
    defaultHeightMm: 1550,
    defaultSlideMm: 0,
    includeThreshold: false,
    includeFanlight: false,
    defaultFanlightHeightMm: 0,
    slidingTrack: false,
  },
  {
    id: 'hs-portal',
    labelCs: 'HS-portál',
    descriptionCs: 'Zdvižně-posuvný terasový HS-portál s nízkým prahem a pojezdy 300 kg.',
    defaultProfile: 'COR Vision',
    defaultSashLayout: 'hs-portal',
    defaultWidthMm: 3200,
    defaultHeightMm: 2350,
    defaultSlideMm: 520,
    includeThreshold: true,
    includeFanlight: false,
    defaultFanlightHeightMm: 0,
    slidingTrack: true,
  },
  {
    id: 'corner-window',
    labelCs: 'Rohové okno 90°',
    descriptionCs: 'Čelní otevíravé křídlo spojené rohovým sloupkem 90° s bočním fixním polem.',
    defaultProfile: 'COR 70',
    defaultSashLayout: 'corner-90',
    defaultWidthMm: 1900,
    defaultHeightMm: 1650,
    defaultSlideMm: 0,
    includeThreshold: false,
    includeFanlight: false,
    defaultFanlightHeightMm: 0,
    slidingTrack: false,
  },
];

export type SketchConstraintKind =
  | 'parallel_walls'
  | 'fixed_depth'
  | 'coincident_corners'
  | 'minimum_wall_thickness';

export interface SketchConstraint2D {
  readonly id: string;
  readonly kind: SketchConstraintKind;
  readonly targetIds: readonly string[];
  readonly valueMm?: number;
  readonly satisfied: boolean;
}

export interface SketchSegment2D {
  readonly id: string;
  readonly start: readonly [number, number];
  readonly end: readonly [number, number];
}

export interface CortizoSketch2D {
  readonly profileId: string;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly wallThicknessMm: number;
  readonly outerLoop: readonly SketchSegment2D[];
  readonly innerCavityLoop: readonly SketchSegment2D[];
  readonly constraints: readonly SketchConstraint2D[];
}

export interface AluminumMaterialProps {
  readonly alloy: 'EN-AW-6063 T5';
  readonly densityKgPerM3: number;
  readonly youngsModulusGPa: number;
  readonly yieldStrengthMPa: number;
  readonly thermalConductivityWPerMK: number;
}

export const CORTIZO_ALUMINUM_MATERIAL: AluminumMaterialProps = {
  alloy: 'EN-AW-6063 T5',
  densityKgPerM3: 2700,
  youngsModulusGPa: 69.5,
  yieldStrengthMPa: 160,
  thermalConductivityWPerMK: 160,
};

export interface CortizoMainFrameSpec {
  readonly profileId: string;
  readonly name: string;
  readonly delkaMm: number;
  readonly sirkaMm: number;
  readonly hloubkaMm: number;
  readonly tloustkaStenyMm: number;
  readonly barWidthMm: number;
  readonly sashLayout: CortizoSashLayout;
  readonly includeThreshold: boolean;
  readonly includeFanlight: boolean;
  readonly fanlightHeightMm: number;
  readonly slidingTrack: boolean;
  readonly glazingThicknessMm: number;
  readonly profileFinishId: string;
  readonly profileFinishInteriorId: string;
  readonly glassTypeId: string;
  readonly explodedFactor: number;
  readonly showWallOpening: boolean;
  readonly includeDripCap: boolean;
  readonly showVenetianBlind: boolean;
  readonly blindLoweringPct: number;
  readonly includeInsectScreen: boolean;
  readonly muntinBarsGrid: CortizoMuntinGrid;
  readonly includeSunshades: boolean;
  readonly sunshadeBladeCount: number;
  readonly handleStyle: CortizoHandleStyle;
  readonly sashAction: CortizoSashAction;
}

export interface CortizoChildSash {
  readonly id: string;
  readonly parentId: string;
  readonly sirkaMm: number;
  readonly vyskaMm: number;
  readonly hloubkaMm: number;
  readonly posuvMm: number;
  readonly maxPosuvMm: number;
  readonly leafCount: 1 | 2;
}

export interface CortizoChildThermalBreak {
  readonly id: string;
  readonly parentId: string;
  readonly enabled: boolean;
  readonly material: 'polyamide_66_gf25' | 'none';
  readonly stripWidthMm: number;
  readonly totalLengthMm: number;
}

export interface CortizoChildGasket {
  readonly id: string;
  readonly parentId: string;
  readonly kind: 'epdm-60sha' | 'brush-pile' | 'tpe-coex';
  readonly labelCs: string;
  readonly totalLengthMm: number;
  readonly compressionMm: number;
}

export interface CortizoChildHardware {
  readonly id: string;
  readonly parentId: string;
  readonly fastenerKind: 'metric-screw-m6' | 'metric-screw-m8';
  readonly labelCs: string;
  readonly screwCount: number;
  readonly anchorCount: number;
  readonly cornerCleatCount: number;
  readonly handleCount: number;
  readonly recommendedTorqueNm: number;
}

export interface CortizoAssemblyHierarchy {
  readonly preset: CortizoAssemblyPreset;
  readonly hlavniRam: CortizoMainFrameSpec;
  readonly kridlo: CortizoChildSash;
  readonly tepelnyMost: CortizoChildThermalBreak;
  readonly tesneni: CortizoChildGasket;
  readonly kovani: CortizoChildHardware;
  readonly material: AluminumMaterialProps;
}

export interface CortizoToleranceCheck {
  readonly id: string;
  readonly labelCs: string;
  readonly measured: number;
  readonly limit: number;
  readonly unit: string;
  readonly passed: boolean;
}

export interface CortizoBomItem {
  readonly code: string;
  readonly labelCs: string;
  readonly category: 'profile' | 'thermal-break' | 'gasket' | 'hardware' | 'glazing';
  readonly quantity: number;
  readonly unit: 'ks' | 'm' | 'm²';
  readonly unitLengthMm?: number;
  readonly massKg: number;
}

export interface CortizoPriceBreakdown {
  readonly profilesCzk: number;
  readonly finishSurchargeCzk: number;
  readonly glazingCzk: number;
  readonly thermalAndGasketCzk: number;
  readonly hardwareCzk: number;
  readonly accessoriesCzk: number;
  readonly laborCzk: number;
  readonly subtotalExVatCzk: number;
  readonly vat21Czk: number;
  readonly totalIncVatCzk: number;
}

export interface CortizoCuttingItem {
  readonly code: string;
  readonly labelCs: string;
  readonly lengthMm: number;
  readonly leftAngleDeg: 45 | 90;
  readonly rightAngleDeg: 45 | 90;
  readonly stockBarIndex: number;
}

export interface CortizoStockBarSummary {
  readonly barIndex: number;
  readonly stockLengthMm: number;
  readonly usedMm: number;
  readonly wasteMm: number;
  readonly cuts: readonly CortizoCuttingItem[];
}

export interface CortizoCuttingPlan {
  readonly stockLengthMm: number;
  readonly sawKerfMm: number;
  readonly totalBars: number;
  readonly totalUsedMm: number;
  readonly totalWasteMm: number;
  readonly wastePercent: number;
  readonly items: readonly CortizoCuttingItem[];
  readonly bars: readonly CortizoStockBarSummary[];
}

export interface CortizoHistoryEntry {
  readonly revision: number;
  readonly labelCs: string;
  readonly profileId: string;
  readonly preset: CortizoAssemblyPreset;
  readonly sashLayout: CortizoSashLayout;
  readonly sirkaMm: number;
  readonly delkaMm: number;
  readonly posuvMm: number;
  readonly tolerancesPassed: boolean;
  readonly timestampIso: string;
}

export interface CortizoKernelParameters {
  readonly profileQuery: string;
  readonly sirkaMm: number;
  readonly delkaMm: number;
  readonly preset?: CortizoAssemblyPreset;
  readonly sashLayout?: CortizoSashLayout;
  readonly fanlightHeightMm?: number;
  readonly tloustkaStenyMm?: number;
  readonly posuvKridlaMm?: number;
  readonly glazingThicknessMm?: number;
  readonly profileFinishId?: string;
  readonly profileFinishInteriorId?: string;
  readonly glassTypeId?: string;
  readonly explodedFactor?: number;
  readonly showWallOpening?: boolean;
  readonly includeDripCap?: boolean;
  readonly showVenetianBlind?: boolean;
  readonly blindLoweringPct?: number;
  readonly includeInsectScreen?: boolean;
  readonly muntinBarsGrid?: CortizoMuntinGrid;
  readonly includeSunshades?: boolean;
  readonly sunshadeBladeCount?: number;
  readonly handleStyle?: CortizoHandleStyle;
  readonly sashAction?: CortizoSashAction;
}

export interface CortizoKernelSnapshot {
  readonly revision: number;
  readonly preset: CortizoAssemblyPreset;
  readonly sashLayout: CortizoSashLayout;
  readonly sashAction: CortizoSashAction;
  readonly profileFinish: CortizoProfileFinishOption;
  readonly profileFinishInterior: CortizoProfileFinishOption;
  readonly isBicolor: boolean;
  readonly glassType: CortizoGlassTypeOption;
  readonly explodedFactor: number;
  readonly extractedParams: ExtractedCortizoCadParameters;
  readonly sketch2d: CortizoSketch2D;
  readonly hierarchy: CortizoAssemblyHierarchy;
  readonly thermalPhysics: CortizoThermalPhysics;
  readonly structuralCheck: CortizoStructuralCheck;
  readonly cncOperations: readonly CortizoCncOperation[];
  readonly hardwareKit: readonly CortizoHardwareKitItem[];
  readonly glassCuts: readonly CortizoGlassCutSpec[];
  readonly extrusionVolumeMm3: number;
  readonly tolerances: readonly CortizoToleranceCheck[];
  readonly allTolerancesPassed: boolean;
  readonly alertPartIds: readonly string[];
  readonly bom: readonly CortizoBomItem[];
  readonly cuttingPlan: CortizoCuttingPlan;
  readonly priceBreakdown: CortizoPriceBreakdown;
  readonly totalMassKg: number;
  readonly history: readonly CortizoHistoryEntry[];
  readonly proxyMesh: SceneMeshPacket;
}

export type CortizoSceneSyncListener = (snapshot: CortizoKernelSnapshot) => void;

const MIN_WALL_THICKNESS_MM = 1.8;
const FRAME_TO_SASH_CLEARANCE_MM = 10;
const ANCHOR_SPACING_MM = 600;
const SCREW_SPACING_MM = 350;
const STOCK_BAR_LENGTH_MM = 6000;
const SAW_KERF_MM = 4;

export function getPresetSpec(preset: CortizoAssemblyPreset): CortizoAssemblyPresetSpec {
  return (
    CORTIZO_ASSEMBLY_PRESETS.find((p) => p.id === preset) ??
    CORTIZO_ASSEMBLY_PRESETS[0]!
  );
}

function makeBoxPart(
  partId: string,
  name: string,
  materialKey: MeshMaterialKey,
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): PartMeshPacket {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;

  const positions = new Float32Array([
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
    x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0,
    x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1,
    x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0,
    x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0,
    x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1,
  ]);

  const normals = new Float32Array([
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
  ]);

  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11,
    12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19,
    20, 21, 22, 20, 22, 23,
  ]);

  const dx = Math.max(0.1, x1 - x0);
  const dy = Math.max(0.1, y1 - y0);
  const dz = Math.max(0.1, z1 - z0);

  const edgeSegments: readonly [number, number, number, number, number, number][] = [
    [x0, y0, z0, x1, y0, z0],
    [x1, y0, z0, x1, y1, z0],
    [x1, y1, z0, x0, y1, z0],
    [x0, y1, z0, x0, y0, z0],
    [x0, y0, z1, x1, y0, z1],
    [x1, y0, z1, x1, y1, z1],
    [x1, y1, z1, x0, y1, z1],
    [x0, y1, z1, x0, y0, z1],
    [x0, y0, z0, x0, y0, z1],
    [x1, y0, z0, x1, y0, z1],
    [x1, y1, z0, x1, y1, z1],
    [x0, y1, z0, x0, y1, z1],
  ];

  const edges: EdgeMeshPolyline[] = edgeSegments.map((seg, i) => ({
    edgeId: `${partId}:edge:${i}`,
    points: new Float32Array(seg),
  }));

  return {
    partId,
    name,
    materialKey,
    positions,
    normals,
    indices,
    vertexCount: 24,
    triangleCount: 12,
    faceRanges: [
      { faceId: `${partId}:front`, indexOffset: 0, indexCount: 6 },
      { faceId: `${partId}:back`, indexOffset: 6, indexCount: 6 },
      { faceId: `${partId}:right`, indexOffset: 12, indexCount: 6 },
      { faceId: `${partId}:left`, indexOffset: 18, indexCount: 6 },
      { faceId: `${partId}:top`, indexOffset: 24, indexCount: 6 },
      { faceId: `${partId}:bottom`, indexOffset: 30, indexCount: 6 },
    ],
    edges,
    volumeMm3: dx * dy * dz,
    surfaceAreaMm2: 2 * (dx * dy + dy * dz + dx * dz),
  };
}

function makeSteppedBarPart(
  partId: string,
  name: string,
  materialKey: MeshMaterialKey,
  axis: 'x' | 'y',
  start: number,
  end: number,
  crossOffset: number,
  width: number,
  depth: number,
  stepSide: 'positive' | 'negative',
  zOffset = 0,
): PartMeshPacket {
  const zHalf = depth * 0.5;
  const lipWidth = Math.max(8, width * 0.34);
  const stepDepth = Math.max(6, depth * 0.24);
  const chamfer = Math.min(3, width * 0.08);
  const s = stepSide === 'positive' ? 1 : -1;
  const w0 = crossOffset;
  const w1 = crossOffset + s * width;
  const wLip = crossOffset + s * (width - lipWidth);
  const wChamf = crossOffset + s * (width - chamfer);

  const rawProfile: readonly [number, number][] =
    s > 0
      ? [
          [w0, -zHalf],
          [w1, -zHalf],
          [w1, zHalf - stepDepth - chamfer],
          [wChamf, zHalf - stepDepth],
          [wLip, zHalf - stepDepth],
          [wLip, zHalf],
          [w0, zHalf],
        ]
      : [
          [w0, zHalf],
          [wLip, zHalf],
          [wLip, zHalf - stepDepth],
          [wChamf, zHalf - stepDepth],
          [w1, zHalf - stepDepth - chamfer],
          [w1, -zHalf],
          [w0, -zHalf],
        ];

  const n = rawProfile.length;
  const posArr: number[] = [];
  const normArr: number[] = [];
  const idxArr: number[] = [];
  const edges: EdgeMeshPolyline[] = [];

  const toWorld = (u: number, w: number, z: number): readonly [number, number, number] =>
    axis === 'x' ? [u, w, z + zOffset] : [w, u, z + zOffset];

  const pushQuad = (
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    p3: readonly [number, number, number],
    normal: readonly [number, number, number],
  ) => {
    const base = posArr.length / 3;
    posArr.push(...p0, ...p1, ...p2, ...p3);
    for (let i = 0; i < 4; i += 1) {
      normArr.push(normal[0], normal[1], normal[2]);
    }
    if (axis === 'x') {
      idxArr.push(base, base + 1, base + 2, base, base + 2, base + 3);
    } else {
      idxArr.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  };

  for (let i = 0; i < n; i += 1) {
    const [wa, za] = rawProfile[i]!;
    const [wb, zb] = rawProfile[(i + 1) % n]!;
    const dw = wb - wa;
    const dz = zb - za;
    const len = Math.max(1e-6, Math.hypot(dw, dz));
    const nw = dz / len;
    const nz = -dw / len;

    const a0 = toWorld(start, wa, za);
    const b0 = toWorld(start, wb, zb);
    const b1 = toWorld(end, wb, zb);
    const a1 = toWorld(end, wa, za);
    const norm: readonly [number, number, number] = axis === 'x' ? [0, nw, nz] : [nw, 0, nz];
    pushQuad(a0, b0, b1, a1, norm);

    edges.push({ edgeId: `${partId}:side:${i}`, points: new Float32Array([...a0, ...a1]) });
    edges.push({ edgeId: `${partId}:capA:${i}`, points: new Float32Array([...a0, ...b0]) });
    edges.push({ edgeId: `${partId}:capB:${i}`, points: new Float32Array([...a1, ...b1]) });
  }

  let cw = 0;
  let cz = 0;
  for (const [w, z] of rawProfile) {
    cw += w;
    cz += z;
  }
  cw /= n;
  cz /= n;

  const capStartCenter = toWorld(start, cw, cz);
  const capStartBase = posArr.length / 3;
  posArr.push(...capStartCenter);
  normArr.push(...(axis === 'x' ? [-1, 0, 0] : [0, -1, 0]));
  for (let i = 0; i < n; i += 1) {
    const [wa, za] = rawProfile[i]!;
    posArr.push(...toWorld(start, wa, za));
    normArr.push(...(axis === 'x' ? [-1, 0, 0] : [0, -1, 0]));
  }
  for (let i = 0; i < n; i += 1) {
    const next = (i + 1) % n;
    if (axis === 'x') {
      idxArr.push(capStartBase, capStartBase + 1 + next, capStartBase + 1 + i);
    } else {
      idxArr.push(capStartBase, capStartBase + 1 + i, capStartBase + 1 + next);
    }
  }

  const capEndCenter = toWorld(end, cw, cz);
  const capEndBase = posArr.length / 3;
  posArr.push(...capEndCenter);
  normArr.push(...(axis === 'x' ? [1, 0, 0] : [0, 1, 0]));
  for (let i = 0; i < n; i += 1) {
    const [wa, za] = rawProfile[i]!;
    posArr.push(...toWorld(end, wa, za));
    normArr.push(...(axis === 'x' ? [1, 0, 0] : [0, 1, 0]));
  }
  for (let i = 0; i < n; i += 1) {
    const next = (i + 1) % n;
    if (axis === 'x') {
      idxArr.push(capEndBase, capEndBase + 1 + i, capEndBase + 1 + next);
    } else {
      idxArr.push(capEndBase, capEndBase + 1 + next, capEndBase + 1 + i);
    }
  }

  const length = Math.max(0.1, Math.abs(end - start));
  const area = Math.max(10, width * depth - lipWidth * stepDepth);

  return {
    partId,
    name,
    materialKey,
    positions: new Float32Array(posArr),
    normals: new Float32Array(normArr),
    indices: new Uint32Array(idxArr),
    vertexCount: posArr.length / 3,
    triangleCount: idxArr.length / 3,
    faceRanges: [
      { faceId: `${partId}:body`, indexOffset: 0, indexCount: n * 6 },
      { faceId: `${partId}:cap-a`, indexOffset: n * 6, indexCount: n * 3 },
      { faceId: `${partId}:cap-b`, indexOffset: n * 9, indexCount: n * 3 },
    ],
    edges,
    volumeMm3: area * length,
    surfaceAreaMm2: 2 * area + length * (2 * width + 2 * depth),
  };
}

function buildSketch2D(
  profileId: string,
  barWidthMm: number,
  depthMm: number,
  wallThicknessMm: number,
): CortizoSketch2D {
  const outerLoop: SketchSegment2D[] = [
    { id: 'outer-bottom', start: [0, 0], end: [depthMm, 0] },
    { id: 'outer-right', start: [depthMm, 0], end: [depthMm, barWidthMm] },
    { id: 'outer-top', start: [depthMm, barWidthMm], end: [0, barWidthMm] },
    { id: 'outer-left', start: [0, barWidthMm], end: [0, 0] },
  ];
  const t = Math.min(wallThicknessMm, Math.min(depthMm, barWidthMm) * 0.25);
  const innerCavityLoop: SketchSegment2D[] = [
    { id: 'inner-bottom', start: [t, t], end: [depthMm - t, t] },
    { id: 'inner-right', start: [depthMm - t, t], end: [depthMm - t, barWidthMm - t] },
    { id: 'inner-top', start: [depthMm - t, barWidthMm - t], end: [t, barWidthMm - t] },
    { id: 'inner-left', start: [t, barWidthMm - t], end: [t, t] },
  ];

  const constraints: SketchConstraint2D[] = [
    { id: 'c-parallel-v', kind: 'parallel_walls', targetIds: ['outer-left', 'outer-right'], satisfied: true },
    { id: 'c-parallel-h', kind: 'parallel_walls', targetIds: ['outer-bottom', 'outer-top'], satisfied: true },
    { id: 'c-fixed-depth', kind: 'fixed_depth', targetIds: ['outer-bottom'], valueMm: depthMm, satisfied: depthMm >= 40 },
    { id: 'c-corners', kind: 'coincident_corners', targetIds: ['outer-bottom', 'outer-right', 'outer-top', 'outer-left'], satisfied: true },
    { id: 'c-min-wall', kind: 'minimum_wall_thickness', targetIds: ['inner-bottom', 'inner-top'], valueMm: wallThicknessMm, satisfied: wallThicknessMm >= MIN_WALL_THICKNESS_MM },
  ];

  return {
    profileId,
    widthMm: barWidthMm,
    depthMm,
    wallThicknessMm,
    outerLoop,
    innerCavityLoop,
    constraints,
  };
}

function buildHierarchyFromExtracted(
  extracted: ExtractedCortizoCadParameters,
  params: CortizoKernelParameters,
): CortizoAssemblyHierarchy {
  const preset: CortizoAssemblyPreset = params.preset ?? 'standard-window';
  const presetSpec = getPresetSpec(preset);
  const sashLayout: CortizoSashLayout = params.sashLayout ?? 'single';
  const depthMm = extracted.frameDepthMm !== 0 ? extracted.frameDepthMm : 60;
  const barWidthMm = depthMm >= 80 ? 56 : depthMm >= 70 ? 50 : 45;
  const wallThicknessMm = params.tloustkaStenyMm ?? (depthMm >= 70 ? 2.2 : 2.0);
  const profileId = extracted.profileId !== 0 ? extracted.profileId : params.profileQuery;
  const name = extracted.name !== 0 ? extracted.name : `Cortizo ${params.profileQuery}`;
  const glazingThicknessMm = params.glazingThicknessMm ?? 28;
  const includeFanlight = presetSpec.includeFanlight;
  const fanlightHeightMm = includeFanlight
    ? Math.max(260, Math.min(params.delkaMm * 0.42, params.fanlightHeightMm ?? presetSpec.defaultFanlightHeightMm))
    : 0;
  const profileFinishId = params.profileFinishId ?? 'elox-silver';
  const profileFinishInteriorId = params.profileFinishInteriorId || profileFinishId;
  const glassTypeId = params.glassTypeId ?? 'clear-low-e';
  const explodedFactor = Math.max(0, Math.min(1, params.explodedFactor ?? 0));
  const slidingTrack =
    presetSpec.slidingTrack ||
    sashLayout === 'double-sliding' ||
    sashLayout === 'hs-portal';
  const showWallOpening = Boolean(params.showWallOpening);
  const includeDripCap = params.includeDripCap ?? !presetSpec.includeThreshold;
  const showVenetianBlind = Boolean(params.showVenetianBlind);
  const blindLoweringPct = Math.max(0, Math.min(100, Math.round(params.blindLoweringPct ?? 45)));
  const includeInsectScreen = Boolean(params.includeInsectScreen);
  const muntinBarsGrid: CortizoMuntinGrid = params.muntinBarsGrid ?? 'none';
  const handleStyle: CortizoHandleStyle =
    params.handleStyle ??
    (preset === 'balcony-door' || preset === 'hs-portal' || sashLayout === 'hs-portal'
      ? 'long-bar'
      : 'standard');
  const rawAction: CortizoSashAction = params.sashAction ?? 'closed';
  const sashAction: CortizoSashAction =
    slidingTrack && (rawAction === 'open' || rawAction === 'tilt' || rawAction === 'micro')
      ? 'slide'
      : !slidingTrack && rawAction === 'slide'
        ? 'open'
        : rawAction;

  const hlavniRam: CortizoMainFrameSpec = {
    profileId,
    name,
    delkaMm: params.delkaMm,
    sirkaMm: params.sirkaMm,
    hloubkaMm: depthMm,
    tloustkaStenyMm: wallThicknessMm,
    barWidthMm,
    sashLayout,
    includeThreshold: presetSpec.includeThreshold,
    includeFanlight,
    fanlightHeightMm: Math.round(fanlightHeightMm),
    slidingTrack,
    glazingThicknessMm,
    profileFinishId,
    profileFinishInteriorId,
    glassTypeId,
    explodedFactor,
    showWallOpening,
    includeDripCap,
    showVenetianBlind,
    blindLoweringPct,
    includeInsectScreen,
    muntinBarsGrid,
    includeSunshades: Boolean(params.includeSunshades ?? false),
    sunshadeBladeCount: Math.max(3, Math.min(12, Number(params.sunshadeBladeCount ?? 5))),
    handleStyle,
    sashAction,
  };

  const lowerOpeningHeightMm = includeFanlight
    ? params.delkaMm - fanlightHeightMm - barWidthMm
    : params.delkaMm;
  const bottomBarH = presetSpec.includeThreshold ? Math.max(20, barWidthMm * 0.44) : barWidthMm;
  const innerW = Math.max(200, params.sirkaMm - 2 * barWidthMm - FRAME_TO_SASH_CLEARANCE_MM);
  const isTwoLeaf =
    sashLayout === 'double-sash' ||
    sashLayout === 'double-sliding' ||
    sashLayout === 'hs-portal';
  const sashW =
    sashLayout === 'double-sliding' || sashLayout === 'hs-portal'
      ? Math.max(220, Math.round(innerW * 0.52))
      : sashLayout === 'triple-bay'
        ? Math.max(220, Math.round(innerW * 0.48 - barWidthMm))
        : sashLayout === 'corner-90'
          ? Math.max(220, Math.round(innerW - barWidthMm * 1.4))
          : sashLayout === 'double-sash' || sashLayout === 'fixed-plus-sash'
            ? Math.max(220, Math.round((innerW - barWidthMm) * 0.5))
            : innerW;
  const sashH = Math.max(200, lowerOpeningHeightMm - bottomBarH - barWidthMm - FRAME_TO_SASH_CLEARANCE_MM);
  const maxPosuvMm = Math.max(
    0,
    Math.round(
      sashW * (sashLayout === 'double-sliding' || sashLayout === 'hs-portal' ? 0.85 : 0.48),
    ),
  );
  const clampedPosuv = Math.max(0, Math.min(maxPosuvMm, Math.round(params.posuvKridlaMm ?? 0)));
  const kridloDepthMm = extracted.sashDepthMm !== 0 ? extracted.sashDepthMm : depthMm + 6;

  const kridlo: CortizoChildSash = {
    id: `sash:${profileId}`,
    parentId: `frame:${profileId}`,
    sirkaMm: Math.round(sashW),
    vyskaMm: Math.round(sashH),
    hloubkaMm: kridloDepthMm,
    posuvMm: clampedPosuv,
    maxPosuvMm,
    leafCount: isTwoLeaf ? 2 : 1,
  };

  const transomLengthMm = includeFanlight ? params.sirkaMm - 2 * barWidthMm : 0;
  const mullionLengthMm =
    sashLayout === 'triple-bay'
      ? 2 * (sashH + barWidthMm)
      : sashLayout === 'double-sash' || sashLayout === 'fixed-plus-sash' || sashLayout === 'corner-90'
        ? sashH + barWidthMm
        : 0;
  const cornerWingPerimeterMm =
    sashLayout === 'corner-90' ? 2 * (Math.round(params.sirkaMm * 0.48) + params.delkaMm) : 0;
  const framePerimeterMm =
    2 * (params.sirkaMm + params.delkaMm) + transomLengthMm + mullionLengthMm + cornerWingPerimeterMm;
  const sashPerimeterMm = (isTwoLeaf ? 2 : 1) * 2 * (kridlo.sirkaMm + kridlo.vyskaMm);

  const hasThermalBreak = depthMm >= 60;
  const stripWidthMm = depthMm >= 100 ? 32 : depthMm >= 70 ? 34 : depthMm >= 60 ? 24 : 0;
  const tepelnyMost: CortizoChildThermalBreak = {
    id: `ptm:${profileId}`,
    parentId: `frame:${profileId}`,
    enabled: hasThermalBreak,
    material: hasThermalBreak ? 'polyamide_66_gf25' : 'none',
    stripWidthMm,
    totalLengthMm: hasThermalBreak ? framePerimeterMm + sashPerimeterMm : 0,
  };

  const gasketKind =
    depthMm >= 80
      ? 'brush-pile'
      : depthMm >= 70
        ? 'tpe-coex'
        : 'epdm-60sha';
  const gasketSpec = GASKET_MATERIAL_LIBRARY[gasketKind];
  const fanlightGasketMm = includeFanlight ? 2 * (transomLengthMm + Math.max(120, fanlightHeightMm - barWidthMm)) : 0;
  const fixedLeafGasketMm = sashLayout === 'fixed-plus-sash' ? 2 * (sashW + sashH) : 0;
  const tesneni: CortizoChildGasket = {
    id: `gasket:${profileId}`,
    parentId: `frame:${profileId}`,
    kind: gasketKind,
    labelCs: gasketSpec.labelCs,
    totalLengthMm: framePerimeterMm + sashPerimeterMm + fanlightGasketMm + fixedLeafGasketMm,
    compressionMm: depthMm >= 70 ? 2.2 : 1.8,
  };

  const fastenerKind = depthMm >= 70 ? 'metric-screw-m8' : 'metric-screw-m6';
  const screwSpec = FASTENER_LIBRARY[fastenerKind];
  const screwCount = Math.max(8, Math.ceil((framePerimeterMm + sashPerimeterMm) / SCREW_SPACING_MM));
  const anchorCount = Math.max(4, Math.ceil(framePerimeterMm / ANCHOR_SPACING_MM));
  const cornerCleatCount = (includeFanlight ? 12 : 8) + (isTwoLeaf ? 4 : 0);
  const handleCount = isTwoLeaf ? 2 : 1;

  const kovani: CortizoChildHardware = {
    id: `hw:${profileId}`,
    parentId: `frame:${profileId}`,
    fastenerKind,
    labelCs: screwSpec.labelCs,
    screwCount,
    anchorCount,
    cornerCleatCount,
    handleCount,
    recommendedTorqueNm: screwSpec.recommendedTorqueNm,
  };

  return {
    preset,
    hlavniRam,
    kridlo,
    tepelnyMost,
    tesneni,
    kovani,
    material: CORTIZO_ALUMINUM_MATERIAL,
  };
}

function buildSashUnit(
  parts: PartMeshPacket[],
  trackAlert: (partId: string, mat: MeshMaterialKey) => void,
  opts: {
    readonly idPrefix: string;
    readonly labelPrefix: string;
    readonly x0: number;
    readonly x1: number;
    readonly y0: number;
    readonly y1: number;
    readonly sashBar: number;
    readonly sashDepth: number;
    readonly zOffset: number;
    readonly glazingThicknessMm: number;
    readonly sashMat: MeshMaterialKey;
    readonly glassMat: MeshMaterialKey;
    readonly glassZExtra: number;
    readonly handleZExtra: number;
    readonly handleSide: 'left' | 'right' | 'none';
    readonly handleStyle: CortizoHandleStyle;
    readonly muntinBarsGrid: CortizoMuntinGrid;
    readonly includeThreshold: boolean;
    readonly isBicolor: boolean;
  },
): void {
  const {
    idPrefix,
    labelPrefix,
    x0,
    x1,
    y0,
    y1,
    sashBar,
    sashDepth,
    zOffset,
    glazingThicknessMm,
    sashMat,
    glassMat,
    glassZExtra,
    handleZExtra,
    handleSide,
    handleStyle,
    muntinBarsGrid,
    includeThreshold,
    isBicolor,
  } = opts;

  const szHalf = sashDepth * 0.42;
  parts.push(
    makeSteppedBarPart(`${idPrefix}-bottom`, `${labelPrefix} – spodní lišta`, sashMat, 'x', x0, x1, y0, sashBar, sashDepth * 0.84, 'positive', zOffset),
    makeSteppedBarPart(`${idPrefix}-top`, `${labelPrefix} – horní lišta`, sashMat, 'x', x0, x1, y1, sashBar, sashDepth * 0.84, 'negative', zOffset),
    makeSteppedBarPart(`${idPrefix}-left`, `${labelPrefix} – levá lišta`, sashMat, 'y', y0 + sashBar, y1 - sashBar, x0, sashBar, sashDepth * 0.84, 'positive', zOffset),
    makeSteppedBarPart(`${idPrefix}-right`, `${labelPrefix} – pravá lišta`, sashMat, 'y', y0 + sashBar, y1 - sashBar, x1, sashBar, sashDepth * 0.84, 'negative', zOffset),
  );
  if (isBicolor && sashMat !== 'alert-collision') {
    const iz0 = zOffset + szHalf - 1;
    const iz1 = zOffset + szHalf + 2.2;
    parts.push(
      makeBoxPart(`${idPrefix}-int-b`, `${labelPrefix} – interiér spodní`, 'aluminum-interior', [x0, y0, iz0], [x1, y0 + sashBar * 0.68, iz1]),
      makeBoxPart(`${idPrefix}-int-t`, `${labelPrefix} – interiér horní`, 'aluminum-interior', [x0, y1 - sashBar * 0.68, iz0], [x1, y1, iz1]),
      makeBoxPart(`${idPrefix}-int-l`, `${labelPrefix} – interiér levá`, 'aluminum-interior', [x0, y0, iz0], [x0 + sashBar * 0.68, y1, iz1]),
      makeBoxPart(`${idPrefix}-int-r`, `${labelPrefix} – interiér pravá`, 'aluminum-interior', [x1 - sashBar * 0.68, y0, iz0], [x1, y1, iz1]),
    );
  }
  trackAlert(`${idPrefix}-bottom`, sashMat);
  trackAlert(`${idPrefix}-top`, sashMat);
  trackAlert(`${idPrefix}-left`, sashMat);
  trackAlert(`${idPrefix}-right`, sashMat);

  const glassPad = 5;
  const gx0 = x0 + sashBar + glassPad;
  const gx1 = x1 - sashBar - glassPad;
  const gy0 = y0 + sashBar + glassPad;
  const gy1 = y1 - sashBar - glassPad;
  const glassHalfZ = Math.max(7, Math.min(szHalf * 0.82, glazingThicknessMm * 0.5));
  const gz = zOffset + glassZExtra;
  const gStrip = 6;

  if (gx1 > gx0 + 30 && gy1 > gy0 + 30) {
    parts.push(
      makeBoxPart(`${idPrefix}-glass`, `${labelPrefix} – zasklení (${glazingThicknessMm} mm)`, glassMat, [gx0, gy0, gz - glassHalfZ], [gx1, gy1, gz + glassHalfZ]),
      makeBoxPart(`${idPrefix}-gasket-b`, `${labelPrefix} – těsnění EPDM spodní`, 'gasket-epdm', [gx0 - gStrip, gy0 - gStrip, gz - glassHalfZ - 4], [gx1 + gStrip, gy0, gz + glassHalfZ + 4]),
      makeBoxPart(`${idPrefix}-gasket-t`, `${labelPrefix} – těsnění EPDM horní`, 'gasket-epdm', [gx0 - gStrip, gy1, gz - glassHalfZ - 4], [gx1 + gStrip, gy1 + gStrip, gz + glassHalfZ + 4]),
      makeBoxPart(`${idPrefix}-gasket-l`, `${labelPrefix} – těsnění EPDM levé`, 'gasket-epdm', [gx0 - gStrip, gy0, gz - glassHalfZ - 4], [gx0, gy1, gz + glassHalfZ + 4]),
      makeBoxPart(`${idPrefix}-gasket-r`, `${labelPrefix} – těsnění EPDM pravé`, 'gasket-epdm', [gx1, gy0, gz - glassHalfZ - 4], [gx1 + gStrip, gy1, gz + glassHalfZ + 4]),
    );
    trackAlert(`${idPrefix}-glass`, glassMat);

    if (muntinBarsGrid !== 'none') {
      const cols = muntinBarsGrid === '2x1' || muntinBarsGrid === '2x2' ? 2 : 1;
      const rows = muntinBarsGrid === '2x2' || muntinBarsGrid === '1x1' ? 1 : 0;
      const barHalf = 8;
      const gzBar = glassHalfZ + 2;
      for (let c = 1; c <= cols; c += 1) {
        const mx = gx0 + ((gx1 - gx0) * c) / (cols + 1);
        parts.push(
          makeBoxPart(`${idPrefix}-muntin-v-${c}`, `${labelPrefix} – příčka svislá ${c}`, 'aluminum-brushed', [mx - barHalf, gy0, gz - gzBar], [mx + barHalf, gy1, gz + gzBar]),
        );
      }
      for (let r = 1; r <= rows; r += 1) {
        const my = gy0 + ((gy1 - gy0) * r) / (rows + 1);
        parts.push(
          makeBoxPart(`${idPrefix}-muntin-h-${r}`, `${labelPrefix} – příčka vodorovná ${r}`, 'aluminum-brushed', [gx0, my - barHalf, gz - gzBar], [gx1, my + barHalf, gz + gzBar]),
        );
      }
    }
  }

  if (handleSide !== 'none') {
    const handleCenterX = handleSide === 'left' ? x0 + sashBar * 0.5 : x1 - sashBar * 0.5;
    const handleCenterY = Math.min(y1 - 120, Math.max(y0 + 180, includeThreshold ? 1020 : (y0 + y1) * 0.5));
    const handleFaceZ = zOffset + szHalf + handleZExtra;
    if (handleStyle === 'long-bar') {
      const barHalf = Math.min(360, (y1 - y0) * 0.34);
      parts.push(
        makeBoxPart(`${idPrefix}-handle-esc-t`, `${labelPrefix} – úchyt madla horní`, 'handle-steel', [handleCenterX - 10, handleCenterY + barHalf - 28, handleFaceZ], [handleCenterX + 10, handleCenterY + barHalf, handleFaceZ + 42]),
        makeBoxPart(`${idPrefix}-handle-esc-b`, `${labelPrefix} – úchyt madla spodní`, 'handle-steel', [handleCenterX - 10, handleCenterY - barHalf, handleFaceZ], [handleCenterX + 10, handleCenterY - barHalf + 28, handleFaceZ + 42]),
        makeBoxPart(`${idPrefix}-handle-grip`, `${labelPrefix} – nerez madlo`, 'handle-steel', [handleCenterX - 12, handleCenterY - barHalf - 16, handleFaceZ + 42], [handleCenterX + 12, handleCenterY + barHalf + 16, handleFaceZ + 66]),
        makeBoxPart(`${idPrefix}-handle-back`, `${labelPrefix} – venkovní madlo`, 'handle-steel', [handleCenterX - 11, handleCenterY - barHalf * 0.7, zOffset - szHalf - 40 - handleZExtra * 0.3], [handleCenterX + 11, handleCenterY + barHalf * 0.7, zOffset - szHalf - handleZExtra * 0.3]),
      );
    } else {
      parts.push(
        makeBoxPart(`${idPrefix}-handle-esc`, `${labelPrefix} – rozeta kliky`, 'handle-steel', [handleCenterX - 16, handleCenterY - 78, handleFaceZ], [handleCenterX + 16, handleCenterY + 78, handleFaceZ + 11]),
        makeBoxPart(`${idPrefix}-handle-neck`, `${labelPrefix} – krček kliky`, 'handle-steel', [handleCenterX - 9, handleCenterY - 9, handleFaceZ + 11], [handleCenterX + 9, handleCenterY + 9, handleFaceZ + 46]),
        makeBoxPart(`${idPrefix}-handle-grip`, `${labelPrefix} – páka kliky`, 'handle-steel', [handleCenterX - 9, handleCenterY - 115, handleFaceZ + 42], [handleCenterX + 9, handleCenterY + 12, handleFaceZ + 62]),
        makeBoxPart(`${idPrefix}-handle-back`, `${labelPrefix} – venkovní madlo`, 'handle-steel', [handleCenterX - 10, handleCenterY - 65, zOffset - szHalf - 26 - handleZExtra * 0.3], [handleCenterX + 10, handleCenterY + 65, zOffset - szHalf - handleZExtra * 0.3]),
      );
      if (handleStyle === 'security-key') {
        parts.push(
          makeBoxPart(`${idPrefix}-handle-cyl`, `${labelPrefix} – bezpečnostní zámek`, 'brass', [handleCenterX - 8, handleCenterY - 58, handleFaceZ + 11], [handleCenterX + 8, handleCenterY - 38, handleFaceZ + 22]),
        );
      }
    }
  }
}

function buildDetailedAssemblyMesh(
  hierarchy: CortizoAssemblyHierarchy,
  revision: number,
  tolerances: readonly CortizoToleranceCheck[],
): { readonly packet: SceneMeshPacket; readonly alertPartIds: readonly string[] } {
  const startMs = Date.now();
  const { hlavniRam: f, kridlo: s, tepelnyMost: ptm } = hierarchy;
  const W = f.sirkaMm;
  const H = f.delkaMm;
  const D = f.hloubkaMm;
  const B = f.barWidthMm;
  const xHalf = W * 0.5;
  const zHalf = D * 0.5;
  const ex = f.explodedFactor;
  const ptmExplodeZ = ex * 95;
  const sashExplodeZ = ex * 185;
  const glassExplodeZ = ex * 155;
  const handleExplodeZ = ex * 175;
  const cleatSpread = ex * 75;

  const wallFailed = tolerances.some((t) => t.id === 'tol-wall-thickness' && !t.passed);
  const widthFailed = tolerances.some((t) => t.id === 'tol-frame-width' && !t.passed);
  const clearanceFailed = tolerances.some((t) => t.id === 'tol-sash-clearance' && !t.passed);
  const glazingFailed = tolerances.some((t) => t.id === 'tol-glazing-max' && !t.passed);

  const frameMat: MeshMaterialKey = wallFailed || widthFailed ? 'alert-collision' : 'aluminum-brushed';
  const sashMat: MeshMaterialKey = wallFailed || clearanceFailed ? 'alert-collision' : 'steel-machined';
  const glassMat: MeshMaterialKey = glazingFailed ? 'alert-collision' : 'glass-clear';

  const alertPartIds: string[] = [];
  const trackAlert = (partId: string, mat: MeshMaterialKey) => {
    if (mat === 'alert-collision') {
      alertPartIds.push(partId);
    }
  };

  const bottomBarH = f.includeThreshold ? Math.max(20, Math.round(B * 0.44)) : B;
  const parts: PartMeshPacket[] = [];

  if (f.includeThreshold) {
    parts.push(
      makeBoxPart('frame-bottom', 'Nízký práh – dveřní profil', wallFailed || widthFailed ? 'alert-collision' : 'steel-anodized', [-xHalf, 0, -zHalf - 4], [xHalf, bottomBarH, zHalf + 4]),
    );
  } else {
    parts.push(
      makeSteppedBarPart('frame-bottom', 'Rám – spodní profil (řez L)', frameMat, 'x', -xHalf, xHalf, 0, B, D, 'positive', 0),
    );
  }
  trackAlert('frame-bottom', frameMat);

  parts.push(
    makeSteppedBarPart('frame-top', 'Rám – horní profil (řez L)', frameMat, 'x', -xHalf, xHalf, H, B, D, 'negative', 0),
    makeSteppedBarPart('frame-left', 'Rám – levá stojka (řez L)', frameMat, 'y', bottomBarH, H - B, -xHalf, B, D, 'positive', 0),
    makeSteppedBarPart('frame-right', 'Rám – pravá stojka (řez L)', frameMat, 'y', bottomBarH, H - B, xHalf, B, D, 'negative', 0),
  );
  trackAlert('frame-top', frameMat);
  trackAlert('frame-left', frameMat);
  trackAlert('frame-right', frameMat);

  const isBicolor = f.profileFinishInteriorId !== f.profileFinishId;
  if (isBicolor && frameMat !== 'alert-collision') {
    const fz0 = zHalf - 1;
    const fz1 = zHalf + 2.4;
    parts.push(
      makeBoxPart('frame-int-top', 'Rám – interiérový povrch horní', 'aluminum-interior', [-xHalf, H - B, fz0], [xHalf, H, fz1]),
      makeBoxPart('frame-int-left', 'Rám – interiérový povrch levý', 'aluminum-interior', [-xHalf, bottomBarH, fz0], [-xHalf + B, H - B, fz1]),
      makeBoxPart('frame-int-right', 'Rám – interiérový povrch pravý', 'aluminum-interior', [xHalf - B, bottomBarH, fz0], [xHalf, H - B, fz1]),
    );
    if (!f.includeThreshold) {
      parts.push(
        makeBoxPart('frame-int-bottom', 'Rám – interiérový povrch spodní', 'aluminum-interior', [-xHalf, 0, fz0], [xHalf, B, fz1]),
      );
    }
  }

  if (f.slidingTrack) {
    parts.push(
      makeBoxPart('sliding-track-rail-1', 'Pojezdová kolejnice – přední', 'steel-machined', [-xHalf + B * 0.3, bottomBarH, zHalf * 0.22], [xHalf - B * 0.3, bottomBarH + 8, zHalf * 0.4]),
      makeBoxPart('sliding-track-rail-2', 'Pojezdová kolejnice – zadní', 'steel-machined', [-xHalf + B * 0.3, bottomBarH, -zHalf * 0.4], [xHalf - B * 0.3, bottomBarH + 8, -zHalf * 0.22]),
    );
  }

  if (ptm.enabled) {
    const ptmZ = Math.min(ptm.stripWidthMm * 0.5, D * 0.24);
    parts.push(
      makeBoxPart('ptm-bottom', 'Tepelný most PA66 – spodní', 'polymer-slate', [-xHalf + B * 0.4, Math.max(4, bottomBarH * 0.35), -ptmZ + ptmExplodeZ], [xHalf - B * 0.4, Math.max(10, bottomBarH * 0.65), ptmZ + ptmExplodeZ]),
      makeBoxPart('ptm-top', 'Tepelný most PA66 – horní', 'polymer-slate', [-xHalf + B * 0.4, H - B * 0.65, -ptmZ + ptmExplodeZ], [xHalf - B * 0.4, H - B * 0.35, ptmZ + ptmExplodeZ]),
      makeBoxPart('ptm-left', 'Tepelný most PA66 – levý', 'polymer-slate', [-xHalf + B * 0.35, bottomBarH, -ptmZ + ptmExplodeZ], [-xHalf + B * 0.65, H - B, ptmZ + ptmExplodeZ]),
      makeBoxPart('ptm-right', 'Tepelný most PA66 – pravý', 'polymer-slate', [xHalf - B * 0.65, bottomBarH, -ptmZ + ptmExplodeZ], [xHalf - B * 0.35, H - B, ptmZ + ptmExplodeZ]),
    );
  }

  let lowerTopY = H - B;
  if (f.includeFanlight && f.fanlightHeightMm > 0) {
    const transomBottomY = H - f.fanlightHeightMm - B;
    const transomTopY = transomBottomY + B;
    lowerTopY = transomBottomY;

    parts.push(
      makeSteppedBarPart('fanlight-transom', 'Nadsvětlíkový poutec', frameMat, 'x', -xHalf + B, xHalf - B, transomBottomY, B, D, 'positive', 0),
    );
    trackAlert('fanlight-transom', frameMat);

    const fgX0 = -xHalf + B + 6;
    const fgX1 = xHalf - B - 6;
    const fgY0 = transomTopY + 6;
    const fgY1 = H - B - 6;
    const gHalfZ = Math.max(6, Math.min(D * 0.35, f.glazingThicknessMm * 0.5));
    const gasketThick = 6;
    const fgz = glassExplodeZ;

    if (fgX1 > fgX0 + 40 && fgY1 > fgY0 + 40) {
      parts.push(
        makeBoxPart('fanlight-glass', 'Zasklení nadsvětlíku', glassMat, [fgX0, fgY0, fgz - gHalfZ], [fgX1, fgY1, fgz + gHalfZ]),
        makeBoxPart('fanlight-gasket-b', 'Těsnění nadsvětlíku – spodní', 'gasket-epdm', [fgX0 - 4, fgY0 - gasketThick, fgz - gHalfZ - 4], [fgX1 + 4, fgY0, fgz + gHalfZ + 4]),
        makeBoxPart('fanlight-gasket-t', 'Těsnění nadsvětlíku – horní', 'gasket-epdm', [fgX0 - 4, fgY1, fgz - gHalfZ - 4], [fgX1 + 4, fgY1 + gasketThick, fgz + gHalfZ + 4]),
        makeBoxPart('fanlight-gasket-l', 'Těsnění nadsvětlíku – levé', 'gasket-epdm', [fgX0 - gasketThick, fgY0, fgz - gHalfZ - 4], [fgX0, fgY1, fgz + gHalfZ + 4]),
        makeBoxPart('fanlight-gasket-r', 'Těsnění nadsvětlíku – pravé', 'gasket-epdm', [fgX1, fgY0, fgz - gHalfZ - 4], [fgX1 + gasketThick, fgY1, fgz + gHalfZ + 4]),
      );
      trackAlert('fanlight-glass', glassMat);
    }
  }

  const sashBar = Math.max(30, B * 0.82);
  const sy0 = bottomBarH + (f.slidingTrack ? 9 : 5);
  const sy1 = Math.max(sy0 + 180, lowerTopY - 5);
  const innerX0 = -xHalf + B + 5;
  const innerX1 = xHalf - B - 5;

  if (f.sashLayout === 'double-sash') {
    const midX = 0;
    parts.push(
      makeSteppedBarPart('frame-mullion', 'Středový sloupek', frameMat, 'y', bottomBarH, lowerTopY, midX - B * 0.5, B, D, 'positive', 0),
    );
    trackAlert('frame-mullion', frameMat);

    buildSashUnit(parts, trackAlert, {
      idPrefix: 'sash-left',
      labelPrefix: 'Levé křídlo',
      x0: innerX0,
      x1: midX - B * 0.5 - 4,
      y0: sy0,
      y1: sy1,
      sashBar,
      sashDepth: s.hloubkaMm,
      zOffset: sashExplodeZ,
      glazingThicknessMm: f.glazingThicknessMm,
      sashMat,
      glassMat,
      glassZExtra: glassExplodeZ * 0.55,
      handleZExtra: handleExplodeZ,
      handleSide: 'right',
      handleStyle: f.handleStyle,
      muntinBarsGrid: f.muntinBarsGrid,
      includeThreshold: f.includeThreshold,
      isBicolor,
    });
    buildSashUnit(parts, trackAlert, {
      idPrefix: 'sash-right',
      labelPrefix: 'Pravé křídlo',
      x0: midX + B * 0.5 + 4,
      x1: innerX1,
      y0: sy0,
      y1: sy1,
      sashBar,
      sashDepth: s.hloubkaMm,
      zOffset: sashExplodeZ,
      glazingThicknessMm: f.glazingThicknessMm,
      sashMat,
      glassMat,
      glassZExtra: glassExplodeZ * 0.55,
      handleZExtra: handleExplodeZ,
      handleSide: 'left',
      handleStyle: f.handleStyle,
      muntinBarsGrid: f.muntinBarsGrid,
      includeThreshold: f.includeThreshold,
      isBicolor,
    });
  } else if (f.sashLayout === 'fixed-plus-sash') {
    const midX = 0;
    parts.push(
      makeSteppedBarPart('frame-mullion', 'Středový sloupek', frameMat, 'y', bottomBarH, lowerTopY, midX - B * 0.5, B, D, 'positive', 0),
    );
    trackAlert('frame-mullion', frameMat);

    // Levé pevné zasklení přímo v rámu
    const fgX0 = innerX0 + 2;
    const fgX1 = midX - B * 0.5 - 6;
    const fgY0 = sy0 + 2;
    const fgY1 = sy1 - 2;
    const gHalfZ = Math.max(6, Math.min(D * 0.35, f.glazingThicknessMm * 0.5));
    const gz = glassExplodeZ;
    if (fgX1 > fgX0 + 30) {
      parts.push(
        makeBoxPart('fixed-glass-left', 'Pevné zasklení vlevo', glassMat, [fgX0, fgY0, gz - gHalfZ], [fgX1, fgY1, gz + gHalfZ]),
        makeBoxPart('fixed-gasket-b', 'Těsnění pevného pole – spodní', 'gasket-epdm', [fgX0 - 4, fgY0 - 6, gz - gHalfZ - 4], [fgX1 + 4, fgY0, gz + gHalfZ + 4]),
        makeBoxPart('fixed-gasket-t', 'Těsnění pevného pole – horní', 'gasket-epdm', [fgX0 - 4, fgY1, gz - gHalfZ - 4], [fgX1 + 4, fgY1 + 6, gz + gHalfZ + 4]),
        makeBoxPart('fixed-gasket-l', 'Těsnění pevného pole – levé', 'gasket-epdm', [fgX0 - 6, fgY0, gz - gHalfZ - 4], [fgX0, fgY1, gz + gHalfZ + 4]),
        makeBoxPart('fixed-gasket-r', 'Těsnění pevného pole – pravé', 'gasket-epdm', [fgX1, fgY0, gz - gHalfZ - 4], [fgX1 + 6, fgY1, gz + gHalfZ + 4]),
      );
      trackAlert('fixed-glass-left', glassMat);
    }

    buildSashUnit(parts, trackAlert, {
      idPrefix: 'sash',
      labelPrefix: 'Pravé otevíravé křídlo',
      x0: midX + B * 0.5 + 4,
      x1: innerX1,
      y0: sy0,
      y1: sy1,
      sashBar,
      sashDepth: s.hloubkaMm,
      zOffset: sashExplodeZ,
      glazingThicknessMm: f.glazingThicknessMm,
      sashMat,
      glassMat,
      glassZExtra: glassExplodeZ * 0.55,
      handleZExtra: handleExplodeZ,
      handleSide: 'left',
      handleStyle: f.handleStyle,
      muntinBarsGrid: f.muntinBarsGrid,
      includeThreshold: f.includeThreshold,
      isBicolor,
    });
  } else if (f.sashLayout === 'double-sliding' || f.sashLayout === 'hs-portal') {
    const isHs = f.sashLayout === 'hs-portal';
    const leafW = Math.min(s.sirkaMm, (innerX1 - innerX0) * (isHs ? 0.545 : 0.54));
    const maxShift = Math.max(0, innerX1 - innerX0 - leafW);
    const slideShift = Math.min(maxShift, s.posuvMm);
    const trackSepZ = Math.max(isHs ? 26 : 18, D * (isHs ? 0.34 : 0.28));

    if (isHs) {
      parts.push(
        makeBoxPart('hs-rail-bottom', 'HS-portál zesílená kolejnice', 'handle-steel', [-xHalf + B, bottomBarH - 2, -zHalf + 4], [xHalf - B, bottomBarH + 14, zHalf - 4]),
        makeBoxPart('hs-rail-top', 'HS-portál horní vodicí lišta', 'handle-steel', [-xHalf + B, lowerTopY - 12, -zHalf + 6], [xHalf - B, lowerTopY, zHalf - 6]),
      );
    }

    buildSashUnit(parts, trackAlert, {
      idPrefix: 'sash-back',
      labelPrefix: isHs ? 'HS-portál zadní pevné/posuvné křídlo' : 'Zadní posuvné křídlo',
      x0: innerX0,
      x1: innerX0 + leafW,
      y0: sy0,
      y1: sy1,
      sashBar: isHs ? Math.max(sashBar, 52) : sashBar,
      sashDepth: Math.max(isHs ? 56 : 38, s.hloubkaMm * (isHs ? 0.72 : 0.62)),
      zOffset: -trackSepZ + sashExplodeZ * 0.45,
      glazingThicknessMm: f.glazingThicknessMm,
      sashMat,
      glassMat,
      glassZExtra: glassExplodeZ * 0.35,
      handleZExtra: handleExplodeZ * 0.6,
      handleSide: 'left',
      handleStyle: f.handleStyle,
      muntinBarsGrid: f.muntinBarsGrid,
      includeThreshold: f.includeThreshold,
      isBicolor,
    });
    buildSashUnit(parts, trackAlert, {
      idPrefix: 'sash-front',
      labelPrefix: isHs ? 'HS-portál přední zdvižně-posuvné křídlo' : 'Přední posuvné křídlo',
      x0: innerX1 - leafW - slideShift,
      x1: innerX1 - slideShift,
      y0: sy0,
      y1: sy1,
      sashBar: isHs ? Math.max(sashBar, 52) : sashBar,
      sashDepth: Math.max(isHs ? 56 : 38, s.hloubkaMm * (isHs ? 0.72 : 0.62)),
      zOffset: trackSepZ + sashExplodeZ,
      glazingThicknessMm: f.glazingThicknessMm,
      sashMat,
      glassMat,
      glassZExtra: glassExplodeZ * 0.55,
      handleZExtra: handleExplodeZ,
      handleSide: 'right',
      handleStyle: isHs ? 'long-bar' : f.handleStyle,
      muntinBarsGrid: f.muntinBarsGrid,
      includeThreshold: f.includeThreshold,
      isBicolor,
    });
  } else if (f.sashLayout === 'triple-bay') {
    const totalInner = innerX1 - innerX0;
    const sideBayW = Math.round(totalInner * 0.26);
    const mLeftX = innerX0 + sideBayW;
    const mRightX = innerX1 - sideBayW - B;
    parts.push(
      makeSteppedBarPart('frame-mullion-left', 'Levý sloupek', frameMat, 'y', bottomBarH, lowerTopY, mLeftX, B, D, 'positive', 0),
      makeSteppedBarPart('frame-mullion-right', 'Pravý sloupek', frameMat, 'y', bottomBarH, lowerTopY, mRightX, B, D, 'positive', 0),
    );
    trackAlert('frame-mullion-left', frameMat);
    trackAlert('frame-mullion-right', frameMat);

    const gHalfZ = Math.max(6, Math.min(D * 0.35, f.glazingThicknessMm * 0.5));
    const gz = glassExplodeZ;
    const fgY0 = sy0 + 2;
    const fgY1 = sy1 - 2;

    // Levé a pravé pevné pole
    if (mLeftX - innerX0 > 60) {
      parts.push(
        makeBoxPart('fixed-glass-left', 'Levé pevné zasklení', glassMat, [innerX0 + 2, fgY0, gz - gHalfZ], [mLeftX - 4, fgY1, gz + gHalfZ]),
        makeBoxPart('fixed-glass-right', 'Pravé pevné zasklení', glassMat, [mRightX + B + 4, fgY0, gz - gHalfZ], [innerX1 - 2, fgY1, gz + gHalfZ]),
      );
      trackAlert('fixed-glass-left', glassMat);
      trackAlert('fixed-glass-right', glassMat);
    }

    // Středové otevíravé křídlo
    buildSashUnit(parts, trackAlert, {
      idPrefix: 'sash',
      labelPrefix: 'Středové otevíravé křídlo',
      x0: mLeftX + B + 4,
      x1: mRightX - 4,
      y0: sy0,
      y1: sy1,
      sashBar,
      sashDepth: s.hloubkaMm,
      zOffset: sashExplodeZ,
      glazingThicknessMm: f.glazingThicknessMm,
      sashMat,
      glassMat,
      glassZExtra: glassExplodeZ * 0.55,
      handleZExtra: handleExplodeZ,
      handleSide: 'left',
      handleStyle: f.handleStyle,
      muntinBarsGrid: f.muntinBarsGrid,
      includeThreshold: f.includeThreshold,
      isBicolor,
    });
  } else if (f.sashLayout === 'corner-90') {
    const postW = Math.round(B * 1.4);
    const postX = xHalf - postW;
    // Rohový sloupek 90° (ocelově vyztužený hliníkový profil)
    parts.push(
      makeBoxPart('corner-post-90', 'Rohový sloupek 90°', frameMat, [postX, 0, -zHalf], [xHalf, H, zHalf]),
    );
    trackAlert('corner-post-90', frameMat);

    // Čelní otevíravé křídlo
    buildSashUnit(parts, trackAlert, {
      idPrefix: 'sash',
      labelPrefix: 'Čelní křídlo (roh 90°)',
      x0: innerX0,
      x1: Math.max(innerX0 + 180, postX - 4),
      y0: sy0,
      y1: sy1,
      sashBar,
      sashDepth: s.hloubkaMm,
      zOffset: sashExplodeZ,
      glazingThicknessMm: f.glazingThicknessMm,
      sashMat,
      glassMat,
      glassZExtra: glassExplodeZ * 0.55,
      handleZExtra: handleExplodeZ,
      handleSide: 'left',
      handleStyle: f.handleStyle,
      muntinBarsGrid: f.muntinBarsGrid,
      includeThreshold: f.includeThreshold,
      isBicolor,
    });

    // Kolmé boční křídlo podél osy -Z (pevné zasklení)
    const wingLen = Math.max(550, Math.round(W * 0.48));
    const wx0 = xHalf - D;
    const wx1 = xHalf;
    const wzFar = -zHalf - wingLen;
    parts.push(
      makeBoxPart('corner-wing-bottom', 'Boční křídlo 90° – spodní rám', frameMat, [wx0, 0, wzFar], [wx1, bottomBarH, -zHalf]),
      makeBoxPart('corner-wing-top', 'Boční křídlo 90° – horní rám', frameMat, [wx0, H - B, wzFar], [wx1, H, -zHalf]),
      makeBoxPart('corner-wing-end', 'Boční křídlo 90° – koncová stojka', frameMat, [wx0, bottomBarH, wzFar], [wx1, H - B, wzFar + B]),
      makeBoxPart('corner-wing-glass', 'Boční křídlo 90° – zasklení', glassMat, [wx0 + D * 0.3, bottomBarH + 6, wzFar + B + 4], [wx1 - D * 0.3, H - B - 6, -zHalf - 4]),
    );
    trackAlert('corner-wing-end', frameMat);
  } else {
    const sashW = Math.min(s.sirkaMm, W - 2 * B - 6);
    const sashHalf = sashW * 0.5;
    const sx0 = -sashHalf + Math.min(s.posuvMm, W * 0.45);
    buildSashUnit(parts, trackAlert, {
      idPrefix: 'sash',
      labelPrefix: 'Křídlo',
      x0: sx0,
      x1: sx0 + sashW,
      y0: sy0,
      y1: sy1,
      sashBar,
      sashDepth: s.hloubkaMm,
      zOffset: sashExplodeZ,
      glazingThicknessMm: f.glazingThicknessMm,
      sashMat,
      glassMat,
      glassZExtra: glassExplodeZ * 0.55,
      handleZExtra: handleExplodeZ,
      handleSide: 'left',
      handleStyle: f.handleStyle,
      muntinBarsGrid: f.muntinBarsGrid,
      includeThreshold: f.includeThreshold,
      isBicolor,
    });
  }

  // Okapnice (vnější spodní hliníkový profil proti zatékání)
  if (f.includeDripCap) {
    parts.push(
      makeBoxPart('drip-cap-bottom', 'Venkovní okapnice – spodní rám', 'sill-aluminum', [-xHalf + B * 0.3, Math.max(4, bottomBarH * 0.35), -zHalf - 28], [xHalf - B * 0.3, Math.max(4, bottomBarH * 0.35) + 18, -zHalf + 2]),
    );
    if (f.includeFanlight && f.fanlightHeightMm > 0) {
      const transomBottomY = H - f.fanlightHeightMm - B;
      parts.push(
        makeBoxPart('drip-cap-transom', 'Venkovní okapnice – poutec nadsvětlíku', 'sill-aluminum', [-xHalf + B, transomBottomY + 8, -zHalf - 24], [xHalf - B, transomBottomY + 24, -zHalf + 2]),
      );
    }
  }

  // Stavební otvor s omítkou, vnějším hliníkovým parapetem, vnitřním parapetem a ocelovými kotvami
  if (f.showWallOpening) {
    const revealW = 190;
    const wallThick = Math.max(300, D + 220);
    const wz0 = -wallThick * 0.55;
    const wz1 = wallThick * 0.45;
    parts.push(
      makeBoxPart('wall-left', 'Stavební otvor – levé ostění', 'wall-plaster', [-xHalf - revealW, -120, wz0], [-xHalf - 12, H + 190, wz1]),
      makeBoxPart('wall-right', 'Stavební otvor – pravé ostění', 'wall-plaster', [xHalf + 12, -120, wz0], [xHalf + revealW, H + 190, wz1]),
      makeBoxPart('wall-top', 'Stavební otvor – nadpraží', 'wall-plaster', [-xHalf - 12, H + 12, wz0], [xHalf + 12, H + 190, wz1]),
      makeBoxPart('wall-bottom', 'Stavební otvor – parapetní zdivo', 'wall-plaster', [-xHalf - 12, -120, wz0], [xHalf + 12, -18, wz1]),
      makeBoxPart('sill-exterior', 'Venkovní hliníkový parapet', 'sill-aluminum', [-xHalf - 16, -18, wz0 - 46], [xHalf + 16, 4, -zHalf + 8]),
      makeBoxPart('sill-ext-nose', 'Okapový nos parapetu', 'sill-aluminum', [-xHalf - 16, -42, wz0 - 46], [xHalf + 16, -18, wz0 - 30]),
      makeBoxPart('sill-interior', 'Vnitřní okenní parapet', 'sill-aluminum', [-xHalf - 12, -14, zHalf - 8], [xHalf + 12, 10, wz1 + 38]),
    );
    // Montážní rámové kotvy po obvodu ve spáře
    const sideCount = Math.max(2, Math.round(H / 650));
    for (let i = 0; i < sideCount; i += 1) {
      const ay = 160 + (i / Math.max(1, sideCount - 1)) * Math.max(100, H - 320);
      parts.push(
        makeBoxPart(`anchor-l-${i}`, `Montážní kotva L${i + 1}`, 'anchor-steel', [-xHalf - 14, ay - 16, -12], [-xHalf + 2, ay + 16, 12]),
        makeBoxPart(`anchor-r-${i}`, `Montážní kotva P${i + 1}`, 'anchor-steel', [xHalf - 2, ay - 16, -12], [xHalf + 14, ay + 16, 12]),
      );
    }
  }

  // Venkovní žaluzie (box, vodicí lišty a spuštěné naklopené lamely)
  if (f.showVenetianBlind) {
    const blindZ = -zHalf - (f.showWallOpening ? 88 : 58);
    const boxH = 140;
    const dropLen = Math.round(((H - 20) * f.blindLoweringPct) / 100);
    parts.push(
      makeBoxPart('blind-box', 'Box venkovní žaluzie', 'blind-slat', [-xHalf - 10, H - 10, blindZ - 58], [xHalf + 10, H + boxH - 10, blindZ + 52]),
      makeBoxPart('blind-rail-l', 'Vodicí lišta žaluzie – levá', 'blind-slat', [-xHalf - 4, 8, blindZ - 14], [-xHalf + 22, H - 10, blindZ + 14]),
      makeBoxPart('blind-rail-r', 'Vodicí lišta žaluzie – pravá', 'blind-slat', [xHalf - 22, 8, blindZ - 14], [xHalf + 4, H - 10, blindZ + 14]),
    );
    if (dropLen > 45) {
      const slatPitch = 68;
      const slatCount = Math.min(28, Math.max(2, Math.floor(dropLen / slatPitch)));
      const startTop = H - 26;
      for (let i = 0; i < slatCount; i += 1) {
        const sy = startTop - i * (dropLen / slatCount);
        parts.push(
          makeBoxPart(`blind-slat-${i}`, `Lamela žaluzie #${i + 1}`, 'blind-slat', [-xHalf + 22, sy - 14, blindZ - 34], [xHalf - 22, sy + 14, blindZ + 34]),
        );
      }
      parts.push(
        makeBoxPart('blind-bottom-bar', 'Koncová lišta žaluzie', 'blind-slat', [-xHalf + 18, startTop - dropLen - 18, blindZ - 26], [xHalf - 18, startTop - dropLen + 8, blindZ + 26]),
      );
    }
  }

  // Síť proti hmyzu (venkovní hliníkový rám + jemná tmavá síťovina)
  if (f.includeInsectScreen) {
    const scrZ = -zHalf - 14;
    const scrX0 = f.sashLayout === 'double-sliding' || f.sashLayout === 'fixed-plus-sash' ? 0 : -xHalf + B - 8;
    const scrX1 = xHalf - B + 8;
    const scrY0 = bottomBarH - 4;
    const scrY1 = lowerTopY + 4;
    const sf = 18;
    parts.push(
      makeBoxPart('screen-mesh', 'Síť proti hmyzu – síťovina', 'insect-screen', [scrX0 + sf, scrY0 + sf, scrZ - 2], [scrX1 - sf, scrY1 - sf, scrZ + 2]),
      makeBoxPart('screen-frame-b', 'Rám sítě – spodní', 'aluminum-brushed', [scrX0, scrY0, scrZ - 8], [scrX1, scrY0 + sf, scrZ + 8]),
      makeBoxPart('screen-frame-t', 'Rám sítě – horní', 'aluminum-brushed', [scrX0, scrY1 - sf, scrZ - 8], [scrX1, scrY1, scrZ + 8]),
      makeBoxPart('screen-frame-l', 'Rám sítě – levý', 'aluminum-brushed', [scrX0, scrY0 + sf, scrZ - 8], [scrX0 + sf, scrY1 - sf, scrZ + 8]),
      makeBoxPart('screen-frame-r', 'Rám sítě – pravý', 'aluminum-brushed', [scrX1 - sf, scrY0 + sf, scrZ - 8], [scrX1, scrY1 - sf, scrZ + 8]),
    );
  }

  // Perforované hliníkové slunolamy (exteriérové stínicí lamely)
  if (f.includeSunshades) {
    const sunZ = -zHalf - 72;
    const bladeCount = Math.max(2, Math.min(12, f.sunshadeBladeCount || 6));
    const spanH = H - 120;
    for (let i = 0; i < bladeCount; i += 1) {
      const by = 80 + (spanH * i) / (bladeCount - 1);
      parts.push(
        makeBoxPart(`sunshade-blade-${i}`, `Perforovaný slunolam #${i + 1}`, 'aluminum-brushed', [-xHalf - 30, by - 12, sunZ - 45], [xHalf + 30, by + 12, sunZ + 45]),
      );
    }
  }

  parts.push(
    makeBoxPart('cleat-bl', 'Rohová spojka vlevo dole', 'brass', [-xHalf + 4 - cleatSpread, 4 - cleatSpread * 0.4, -zHalf + 4], [-xHalf + B - 4 - cleatSpread, Math.max(16, bottomBarH - 4) - cleatSpread * 0.4, zHalf - 4]),
    makeBoxPart('cleat-br', 'Rohová spojka vpravo dole', 'brass', [xHalf - B + 4 + cleatSpread, 4 - cleatSpread * 0.4, -zHalf + 4], [xHalf - 4 + cleatSpread, Math.max(16, bottomBarH - 4) - cleatSpread * 0.4, zHalf - 4]),
    makeBoxPart('cleat-tl', 'Rohová spojka vlevo nahoře', 'brass', [-xHalf + 4 - cleatSpread, H - B + 4 + cleatSpread * 0.4, -zHalf + 4], [-xHalf + B - 4 - cleatSpread, H - 4 + cleatSpread * 0.4, zHalf - 4]),
    makeBoxPart('cleat-tr', 'Rohová spojka vpravo nahoře', 'brass', [xHalf - B + 4 + cleatSpread, H - B + 4 + cleatSpread * 0.4, -zHalf + 4], [xHalf - 4 + cleatSpread, H - 4 + cleatSpread * 0.4, zHalf - 4]),
  );

  let totalVertices = 0;
  let totalTriangles = 0;
  let totalVolumeMm3 = 0;
  let minZ = -zHalf - 30;
  let maxZ = zHalf + 66;
  let minX = -xHalf;
  let maxX = xHalf;
  for (const p of parts) {
    totalVertices += p.vertexCount;
    totalTriangles += p.triangleCount;
    totalVolumeMm3 += p.volumeMm3;
    for (let i = 0; i < p.positions.length; i += 3) {
      const px = p.positions[i] ?? 0;
      const pz = p.positions[i + 2] ?? 0;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
  }

  const bounds: AxisAlignedBounds = {
    min: [minX, 0, minZ],
    max: [maxX, H, maxZ],
  };

  return {
    packet: {
      documentId: `cortizo-${f.profileId}`,
      revision,
      backend: 'reference-tessellator',
      parts,
      bounds,
      totalVertices,
      totalTriangles,
      totalVolumeMm3,
      buildTimeMs: Math.max(0.1, Date.now() - startMs),
    },
    alertPartIds,
  };
}

function buildBomMassAndPrice(
  hierarchy: CortizoAssemblyHierarchy,
  sketch2d: CortizoSketch2D,
): {
  readonly bom: readonly CortizoBomItem[];
  readonly totalMassKg: number;
  readonly priceBreakdown: CortizoPriceBreakdown;
} {
  const { hlavniRam: f, kridlo: s, tepelnyMost: ptm, tesneni: g, kovani: hw, material } = hierarchy;
  const finish = getProfileFinish(f.profileFinishId);
  const glassSpec = getGlassType(f.glassTypeId);

  const crossSectionAreaMm2 = Math.max(
    100,
    f.barWidthMm * f.hloubkaMm -
      Math.max(0, f.barWidthMm - 2 * f.tloustkaStenyMm) *
        Math.max(0, f.hloubkaMm - 2 * f.tloustkaStenyMm),
  );
  const kgPerMm = (crossSectionAreaMm2 * 1e-6) * (material.densityKgPerM3 * 1e-3);

  const transomLenMm = f.includeFanlight ? Math.max(0, f.sirkaMm - 2 * f.barWidthMm) : 0;
  const hasMullion = f.sashLayout === 'double-sash' || f.sashLayout === 'fixed-plus-sash';
  const mullionLenMm = hasMullion ? s.vyskaMm + f.barWidthMm : 0;
  const frameTotalMm = 2 * (f.sirkaMm + f.delkaMm) + transomLenMm + mullionLenMm;
  const sashTotalMm = s.leafCount * 2 * (s.sirkaMm + s.vyskaMm);
  const frameMass = Math.round(frameTotalMm * kgPerMm * 100) / 100;
  const sashMass = Math.round(sashTotalMm * kgPerMm * 0.85 * 100) / 100;
  const ptmMass = ptm.enabled ? Math.round((ptm.totalLengthMm / 1000) * 0.24 * 100) / 100 : 0;
  const gasketMass = Math.round((g.totalLengthMm / 1000) * 0.085 * 100) / 100;

  const singleSashGlassArea =
    Math.max(0.1, (s.sirkaMm - 2 * f.barWidthMm * 0.82 - 10) / 1000) *
    Math.max(0.1, (s.vyskaMm - 2 * f.barWidthMm * 0.82 - 10) / 1000);
  const fixedSideArea = f.sashLayout === 'fixed-plus-sash' ? singleSashGlassArea : 0;
  const fanlightGlassArea = f.includeFanlight
    ? Math.max(0, ((f.sirkaMm - 2 * f.barWidthMm) / 1000) * Math.max(0.1, (f.fanlightHeightMm - f.barWidthMm) / 1000))
    : 0;
  const glazingAreaM2 = Math.round((s.leafCount * singleSashGlassArea + fixedSideArea + fanlightGlassArea) * 100) / 100;
  const glazingMass = Math.round(glazingAreaM2 * (f.glazingThicknessMm * 0.9) * 100) / 100;

  const handleMass = hw.handleCount * 0.85;
  const hwMass =
    Math.round(
      (hw.screwCount * 0.015 + hw.anchorCount * 0.065 + hw.cornerCleatCount * 0.09 + handleMass) * 100,
    ) / 100;

  const bom: CortizoBomItem[] = [
    {
      code: `${f.profileId}-FRAME`,
      labelCs: f.includeThreshold
        ? `Rám + nízký práh ${f.name}`
        : `Obvodový rám ${f.name}`,
      category: 'profile',
      quantity: f.includeThreshold ? 3 : 4,
      unit: 'ks',
      unitLengthMm: Math.round((2 * (f.sirkaMm + f.delkaMm)) / 4),
      massKg: frameMass,
    },
    ...(hasMullion
      ? [
          {
            code: `${f.profileId}-MULLION`,
            labelCs: `Středový sloupek (${mullionLenMm} mm)`,
            category: 'profile' as const,
            quantity: 1,
            unit: 'ks' as const,
            unitLengthMm: mullionLenMm,
            massKg: Math.round(mullionLenMm * kgPerMm * 100) / 100,
          },
        ]
      : []),
    ...(f.includeFanlight
      ? [
          {
            code: `${f.profileId}-TRANSOM`,
            labelCs: `Nadsvětlíkový poutec (${transomLenMm} mm)`,
            category: 'profile' as const,
            quantity: 1,
            unit: 'ks' as const,
            unitLengthMm: transomLenMm,
            massKg: Math.round(transomLenMm * kgPerMm * 100) / 100,
          },
        ]
      : []),
    {
      code: `${f.profileId}-SASH`,
      labelCs: `Křídlo × ${s.leafCount} (${s.sirkaMm}×${s.vyskaMm} mm, stěna ${sketch2d.wallThicknessMm} mm)`,
      category: 'profile',
      quantity: s.leafCount * 4,
      unit: 'ks',
      unitLengthMm: Math.round(sashTotalMm / (s.leafCount * 4)),
      massKg: sashMass,
    },
    {
      code: `IGU-${f.glazingThicknessMm}-${glassSpec.id.toUpperCase()}`,
      labelCs: `${glassSpec.labelCs} (${f.glazingThicknessMm} mm)`,
      category: 'glazing',
      quantity: glazingAreaM2,
      unit: 'm²',
      massKg: glazingMass,
    },
    ...(ptm.enabled
      ? [
          {
            code: `PTM-PA66-${ptm.stripWidthMm}`,
            labelCs: `Tepelný most PA66 GF25 (${ptm.stripWidthMm} mm)`,
            category: 'thermal-break' as const,
            quantity: Math.round((ptm.totalLengthMm / 1000) * 100) / 100,
            unit: 'm' as const,
            massKg: ptmMass,
          },
        ]
      : []),
    {
      code: `GASKET-${g.kind.toUpperCase()}`,
      labelCs: g.labelCs,
      category: 'gasket',
      quantity: Math.round((g.totalLengthMm / 1000) * 100) / 100,
      unit: 'm',
      massKg: gasketMass,
    },
    {
      code: hw.fastenerKind.toUpperCase(),
      labelCs: `${hw.labelCs} (M_A = ${hw.recommendedTorqueNm} N·m)`,
      category: 'hardware',
      quantity: hw.screwCount,
      unit: 'ks',
      massKg: Math.round(hw.screwCount * 0.015 * 100) / 100,
    },
    {
      code: 'ANCHOR-M10',
      labelCs: 'Rámová ocelová kotva M10',
      category: 'hardware',
      quantity: hw.anchorCount,
      unit: 'ks',
      massKg: Math.round(hw.anchorCount * 0.065 * 100) / 100,
    },
    {
      code: 'CORNER-CLEAT',
      labelCs: 'Lisovaný rohový úhelník hliníkový',
      category: 'hardware',
      quantity: hw.cornerCleatCount,
      unit: 'ks',
      massKg: Math.round(hw.cornerCleatCount * 0.09 * 100) / 100,
    },
    {
      code: f.slidingTrack ? 'HANDLE-SLIDE-SS' : 'HANDLE-WINDOW-SS',
      labelCs: f.slidingTrack ? 'Posuvná klika + venkovní madlo nerez' : 'Okenní klika + rozeta nerez',
      category: 'hardware',
      quantity: hw.handleCount,
      unit: 'ks',
      massKg: handleMass,
    },
  ];

  // Cenová kalkulace (orientační CZK výroba hliníkových sestav)
  const aluMassKg = frameMass + sashMass;
  const profilesCzk = Math.round(aluMassKg * 215);
  const finishInterior = getProfileFinish(f.profileFinishInteriorId);
  const isBicolor = finishInterior.id !== finish.id;
  const finishPct = Math.max(finish.surchargePct, finishInterior.surchargePct) + (isBicolor ? 8 : 0);
  const finishSurchargeCzk = Math.round((profilesCzk * finishPct) / 100);
  const glazingThicknessFactor = Math.max(0.85, f.glazingThicknessMm / 28);
  const glazingCzk = Math.round(glazingAreaM2 * glassSpec.pricePerM2Czk * glazingThicknessFactor);
  const thermalAndGasketCzk = Math.round(
    (ptm.enabled ? (ptm.totalLengthMm / 1000) * 95 : 0) + (g.totalLengthMm / 1000) * 38,
  );
  const handleSpec = CORTIZO_HANDLE_STYLES.find((h) => h.id === f.handleStyle) ?? CORTIZO_HANDLE_STYLES[0]!;
  const hardwareCzk = Math.round(
    hw.screwCount * 12 +
      hw.anchorCount * 45 +
      hw.cornerCleatCount * 85 +
      hw.handleCount * ((f.slidingTrack ? 1450 : 690) + handleSpec.surchargeCzk) +
      s.leafCount * (f.slidingTrack ? 2200 : 1450),
  );
  const dripCapCzk = f.includeDripCap ? Math.round((f.sirkaMm / 1000) * 420 * (f.includeFanlight ? 1.8 : 1)) : 0;
  const sillCzk = f.showWallOpening ? Math.round((f.sirkaMm / 1000) * 1490) : 0;
  const blindCzk = f.showVenetianBlind
    ? Math.round(4800 + ((f.sirkaMm * f.delkaMm) / 1_000_000) * 3200)
    : 0;
  const screenCzk = f.includeInsectScreen ? Math.round(1350 + ((f.sirkaMm * f.delkaMm) / 1_000_000) * 890) : 0;
  const sunshadeCzk = f.includeSunshades
    ? Math.round(3500 + ((f.sirkaMm * f.delkaMm) / 1_000_000) * 2100)
    : 0;
  const muntinCzk =
    f.muntinBarsGrid === 'none'
      ? 0
      : Math.round((f.muntinBarsGrid === '2x2' ? 1450 : f.muntinBarsGrid === '2x1' ? 980 : 690) * s.leafCount);
  const accessoriesCzk = dripCapCzk + sillCzk + blindCzk + screenCzk + sunshadeCzk + muntinCzk;
  const laborCzk = Math.round(
    2400 + (f.sirkaMm * f.delkaMm / 1_000_000) * 850 + (f.includeFanlight ? 1100 : 0) + (s.leafCount - 1) * 950,
  );
  const subtotalExVatCzk =
    profilesCzk + finishSurchargeCzk + glazingCzk + thermalAndGasketCzk + hardwareCzk + accessoriesCzk + laborCzk;
  const vat21Czk = Math.round(subtotalExVatCzk * 0.21);
  const totalIncVatCzk = subtotalExVatCzk + vat21Czk;

  const totalMassKg =
    Math.round((frameMass + sashMass + glazingMass + ptmMass + gasketMass + hwMass) * 100) / 100;

  return {
    bom,
    totalMassKg,
    priceBreakdown: {
      profilesCzk,
      finishSurchargeCzk,
      glazingCzk,
      thermalAndGasketCzk,
      hardwareCzk,
      accessoriesCzk,
      laborCzk,
      subtotalExVatCzk,
      vat21Czk,
      totalIncVatCzk,
    },
  };
}

function computeThermalPhysics(
  hierarchy: CortizoAssemblyHierarchy,
  extracted: ExtractedCortizoCadParameters,
): CortizoThermalPhysics {
  const { hlavniRam: f, tepelnyMost: ptm, kridlo: s } = hierarchy;
  const glassSpec = getGlassType(f.glassTypeId);
  const tripleGlazing = f.glazingThicknessMm >= 34;
  const totalW = f.sirkaMm / 1000;
  const totalH = f.delkaMm / 1000;
  const totalArea = Math.max(0.25, totalW * totalH);

  // Frame + sash projected area Af (m²)
  const sashBarM = Math.max(0.032, (f.barWidthMm * 0.82) / 1000);
  const leafGlassW = Math.max(0.15, s.sirkaMm / 1000 - 2 * sashBarM);
  const leafGlassH = Math.max(0.15, s.vyskaMm / 1000 - 2 * sashBarM);
  const fixedGlassArea = f.sashLayout === 'fixed-plus-sash' ? leafGlassW * leafGlassH : 0;
  const fanlightGlassArea = f.includeFanlight
    ? Math.max(0.05, (f.sirkaMm - 2 * f.barWidthMm) / 1000) *
      Math.max(0.05, (f.fanlightHeightMm - f.barWidthMm) / 1000)
    : 0;
  const agM2 = Math.min(totalArea * 0.88, s.leafCount * leafGlassW * leafGlassH + fixedGlassArea + fanlightGlassArea);
  const afM2 = Math.max(0.1, totalArea - agM2);

  // Visible glazing spacer perimeter lg (m)
  const leafPerim = 2 * (leafGlassW + leafGlassH);
  const fixedPerim = f.sashLayout === 'fixed-plus-sash' ? leafPerim : 0;
  const fanPerim = f.includeFanlight
    ? 2 * (Math.max(0.1, (f.sirkaMm - 2 * f.barWidthMm) / 1000) + Math.max(0.1, (f.fanlightHeightMm - f.barWidthMm) / 1000))
    : 0;
  const lgM = Math.round((s.leafCount * leafPerim + fixedPerim + fanPerim) * 100) / 100;

  // EN ISO 10077-1: Uf from catalog or depth/thermal-break estimate
  const ufWPerM2K =
    extracted.ufWPerM2K > 0
      ? extracted.ufWPerM2K
      : !ptm.enabled
        ? 3.1
        : f.hloubkaMm >= 80
          ? 1.35
          : f.hloubkaMm >= 70
            ? 1.65
            : 2.15;

  // Ug adjusts downward for triple glazing (≥34 mm)
  const ugWPerM2K = tripleGlazing ? Math.max(0.5, Math.round((glassSpec.ugWPerM2K - 0.45) * 100) / 100) : glassSpec.ugWPerM2K;
  const psiGWPerMK = tripleGlazing ? 0.036 : 0.048;

  const uwRaw = (agM2 * ugWPerM2K + afM2 * ufWPerM2K + lgM * psiGWPerMK) / (agM2 + afM2);
  const uwWPerM2K = Math.round(uwRaw * 100) / 100;

  const energyClass: CortizoEnergyClass =
    uwWPerM2K <= 0.85
      ? 'A+'
      : uwWPerM2K <= 1.1
        ? 'A'
        : uwWPerM2K <= 1.3
          ? 'B'
          : uwWPerM2K <= 1.6
            ? 'C'
            : uwWPerM2K <= 2.0
              ? 'D'
              : uwWPerM2K <= 2.6
                ? 'E'
                : 'F';

  const acousticRwDb = Math.round(
    32 + (tripleGlazing ? 5 : 1) + (f.glazingThicknessMm >= 40 ? 3 : 0) + (f.slidingTrack ? -3 : 1),
  );
  const windLoadClass =
    f.delkaMm >= 2300 && f.hloubkaMm < 70 ? 'C2' : f.hloubkaMm >= 70 ? 'C4 / B4' : 'C3';

  return {
    uwWPerM2K,
    ufWPerM2K: Math.round(ufWPerM2K * 100) / 100,
    ugWPerM2K,
    psiGWPerMK,
    agM2: Math.round(agM2 * 100) / 100,
    afM2: Math.round(afM2 * 100) / 100,
    lgM,
    energyClass,
    acousticRwDb,
    windLoadClass,
    tripleGlazing,
  };
}

function buildGlassCuts(hierarchy: CortizoAssemblyHierarchy): readonly CortizoGlassCutSpec[] {
  const { hlavniRam: f, kridlo: s } = hierarchy;
  const sashBar = Math.max(30, Math.round(f.barWidthMm * 0.82));
  const sashGlassW = Math.max(120, Math.round(s.sirkaMm - 2 * sashBar - 10));
  const sashGlassH = Math.max(120, Math.round(s.vyskaMm - 2 * sashBar - 10));
  const cuts: CortizoGlassCutSpec[] = [
    {
      id: 'glass-sash',
      labelCs: f.sashLayout === 'double-sash' || f.sashLayout === 'double-sliding' ? 'Sklo křídla (levé + pravé)' : 'Sklo křídla',
      widthMm: sashGlassW,
      heightMm: sashGlassH,
      thicknessMm: f.glazingThicknessMm,
      areaM2: Math.round((sashGlassW * sashGlassH * s.leafCount) / 1_000_000 * 100) / 100,
      quantity: s.leafCount,
    },
  ];
  if (f.sashLayout === 'fixed-plus-sash') {
    cuts.push({
      id: 'glass-fixed',
      labelCs: 'Pevné sklo levé pole',
      widthMm: sashGlassW,
      heightMm: sashGlassH,
      thicknessMm: f.glazingThicknessMm,
      areaM2: Math.round(((sashGlassW * sashGlassH) / 1_000_000) * 100) / 100,
      quantity: 1,
    });
  }
  if (f.includeFanlight && f.fanlightHeightMm > 0) {
    const fw = Math.max(120, Math.round(f.sirkaMm - 2 * f.barWidthMm - 12));
    const fh = Math.max(100, Math.round(f.fanlightHeightMm - f.barWidthMm - 12));
    cuts.push({
      id: 'glass-fanlight',
      labelCs: 'Sklo nadsvětlíku',
      widthMm: fw,
      heightMm: fh,
      thicknessMm: f.glazingThicknessMm,
      areaM2: Math.round(((fw * fh) / 1_000_000) * 100) / 100,
      quantity: 1,
    });
  }
  return cuts;
}

function buildHardwareKit(hierarchy: CortizoAssemblyHierarchy): readonly CortizoHardwareKitItem[] {
  const { hlavniRam: f, kridlo: s, kovani: hw, tesneni: g } = hierarchy;
  const handleSpec = CORTIZO_HANDLE_STYLES.find((h) => h.id === f.handleStyle) ?? CORTIZO_HANDLE_STYLES[0]!;
  const items: CortizoHardwareKitItem[] = [
    {
      code: f.slidingTrack ? 'KIT-SLIDE-ROLLER' : 'KIT-TILT-TURN',
      labelCs: f.slidingTrack ? 'Pojezdové vozíky nerez (pair)' : 'Otevíravě-sklopný převod + mikroventilace',
      quantity: s.leafCount,
      unit: 'sada',
      noteCs: f.slidingTrack ? 'Nosnost 180 kg/křídlo' : 'Včetně pojistky chybné manipulace',
    },
    {
      code: f.slidingTrack ? 'LOCK-MULTIPOINT' : 'HINGE-SET-3D',
      labelCs: f.slidingTrack ? 'Vícebodový hákový zámek + protikusy' : 'Sada 3D nastavitelných pantů',
      quantity: s.leafCount,
      unit: 'sada',
      noteCs: f.slidingTrack ? 'Nerez ocel' : 'Barva sladěná s RAL',
    },
    {
      code: `HANDLE-${f.handleStyle.toUpperCase()}`,
      labelCs: handleSpec.labelCs,
      quantity: hw.handleCount,
      unit: 'ks',
      noteCs: 'Včetně rozety / upevňovacího materiálu',
    },
    {
      code: 'CORNER-CLEAT',
      labelCs: 'Rohový lisovací úhelník hliníkový',
      quantity: hw.cornerCleatCount,
      unit: 'ks',
      noteCs: 'Lepidlo + čepy',
    },
    {
      code: 'ANCHOR-M10',
      labelCs: 'Ocelová rámová kotva M10',
      quantity: hw.anchorCount,
      unit: 'ks',
      noteCs: 'Rozteč max. 600 mm',
    },
    {
      code: `GASKET-${g.kind.toUpperCase()}`,
      labelCs: g.labelCs,
      quantity: Math.round((g.totalLengthMm / 1000) * 10) / 10,
      unit: 'm',
      noteCs: 'Včetně zasklívacího a středového těsnění',
    },
  ];
  if (f.includeDripCap) {
    items.push({
      code: 'DRIP-CAP-ALU',
      labelCs: 'Venkovní okapnice včetně bočních krytek',
      quantity: f.includeFanlight ? 2 : 1,
      unit: 'ks',
      noteCs: `Délka ${f.sirkaMm - 2 * f.barWidthMm} mm`,
    });
  }
  if (f.showVenetianBlind) {
    items.push({
      code: 'BLIND-MOTOR-EXT',
      labelCs: 'Venkovní žaluzie Z-90 + vodicí lišty + motor',
      quantity: 1,
      unit: 'sada',
      noteCs: `Rozměr ${f.sirkaMm}×${f.delkaMm} mm`,
    });
  }
  if (f.includeInsectScreen) {
    items.push({
      code: 'SCREEN-FRAME-ALU',
      labelCs: 'Síť proti hmyzu v hliníkovém rámu',
      quantity: 1,
      unit: 'ks',
      noteCs: 'Sklovláknitá síťovina, otočné klipy',
    });
  }
  if (f.muntinBarsGrid !== 'none') {
    items.push({
      code: `MUNTIN-${f.muntinBarsGrid.toUpperCase()}`,
      labelCs: `Meziskelní příčky (${f.muntinBarsGrid})`,
      quantity: s.leafCount,
      unit: 'sada',
      noteCs: 'Barva dle RAL rámu',
    });
  }
  return items;
}

export function buildCuttingPlan(hierarchy: CortizoAssemblyHierarchy): CortizoCuttingPlan {
  const { hlavniRam: f, kridlo: s } = hierarchy;
  const rawCuts: Array<Omit<CortizoCuttingItem, 'stockBarIndex'>> = [
    { code: `${f.profileId}-F-TOP`, labelCs: 'Rám – horní profil', lengthMm: f.sirkaMm, leftAngleDeg: 45, rightAngleDeg: 45 },
    {
      code: `${f.profileId}-F-BOT`,
      labelCs: f.includeThreshold ? 'Nízký dveřní práh' : 'Rám – spodní profil',
      lengthMm: f.sirkaMm,
      leftAngleDeg: f.includeThreshold ? 90 : 45,
      rightAngleDeg: f.includeThreshold ? 90 : 45,
    },
    { code: `${f.profileId}-F-LEFT`, labelCs: 'Rám – levá stojka', lengthMm: f.delkaMm, leftAngleDeg: f.includeThreshold ? 90 : 45, rightAngleDeg: 45 },
    { code: `${f.profileId}-F-RIGHT`, labelCs: 'Rám – pravá stojka', lengthMm: f.delkaMm, leftAngleDeg: f.includeThreshold ? 90 : 45, rightAngleDeg: 45 },
  ];

  for (let leaf = 1; leaf <= s.leafCount; leaf += 1) {
    const prefix = s.leafCount > 1 ? `K${leaf}` : 'Křídlo';
    rawCuts.push(
      { code: `${f.profileId}-S${leaf}-TOP`, labelCs: `${prefix} – horní lišta`, lengthMm: s.sirkaMm, leftAngleDeg: 45, rightAngleDeg: 45 },
      { code: `${f.profileId}-S${leaf}-BOT`, labelCs: `${prefix} – spodní lišta`, lengthMm: s.sirkaMm, leftAngleDeg: 45, rightAngleDeg: 45 },
      { code: `${f.profileId}-S${leaf}-LEFT`, labelCs: `${prefix} – levá lišta`, lengthMm: s.vyskaMm, leftAngleDeg: 45, rightAngleDeg: 45 },
      { code: `${f.profileId}-S${leaf}-RIGHT`, labelCs: `${prefix} – pravá lišta`, lengthMm: s.vyskaMm, leftAngleDeg: 45, rightAngleDeg: 45 },
    );
  }

  if (f.sashLayout === 'double-sash' || f.sashLayout === 'fixed-plus-sash') {
    rawCuts.push({
      code: `${f.profileId}-MULLION`,
      labelCs: 'Středový sloupek',
      lengthMm: s.vyskaMm + f.barWidthMm,
      leftAngleDeg: 90,
      rightAngleDeg: 90,
    });
  }
  if (f.includeFanlight) {
    rawCuts.push({
      code: `${f.profileId}-TRANSOM`,
      labelCs: 'Nadsvětlíkový poutec',
      lengthMm: Math.max(200, f.sirkaMm - 2 * f.barWidthMm),
      leftAngleDeg: 90,
      rightAngleDeg: 90,
    });
  }

  rawCuts.sort((a, b) => b.lengthMm - a.lengthMm);
  const barBuckets: Array<{ usedMm: number; cuts: CortizoCuttingItem[] }> = [];
  const items: CortizoCuttingItem[] = [];

  for (const cut of rawCuts) {
    const required = cut.lengthMm + SAW_KERF_MM;
    let placed = false;
    for (let i = 0; i < barBuckets.length; i += 1) {
      const b = barBuckets[i]!;
      if (b.usedMm + required <= STOCK_BAR_LENGTH_MM) {
        const entry: CortizoCuttingItem = { ...cut, stockBarIndex: i + 1 };
        b.cuts.push(entry);
        b.usedMm += required;
        items.push(entry);
        placed = true;
        break;
      }
    }
    if (!placed) {
      const barIndex = barBuckets.length + 1;
      const entry: CortizoCuttingItem = { ...cut, stockBarIndex: barIndex };
      barBuckets.push({ usedMm: required, cuts: [entry] });
      items.push(entry);
    }
  }

  const bars: CortizoStockBarSummary[] = barBuckets.map((b, idx) => ({
    barIndex: idx + 1,
    stockLengthMm: STOCK_BAR_LENGTH_MM,
    usedMm: b.usedMm,
    wasteMm: Math.max(0, STOCK_BAR_LENGTH_MM - b.usedMm),
    cuts: b.cuts,
  }));

  const totalUsedMm = bars.reduce((acc, b) => acc + b.usedMm, 0);
  const totalStockMm = bars.length * STOCK_BAR_LENGTH_MM;
  const totalWasteMm = Math.max(0, totalStockMm - totalUsedMm);
  const wastePercent = totalStockMm > 0 ? Math.round((totalWasteMm / totalStockMm) * 1000) / 10 : 0;

  return {
    stockLengthMm: STOCK_BAR_LENGTH_MM,
    sawKerfMm: SAW_KERF_MM,
    totalBars: bars.length,
    totalUsedMm,
    totalWasteMm,
    wastePercent,
    items,
    bars,
  };
}

export function exportBomToCsv(snapshot: CortizoKernelSnapshot): string {
  const escape = (val: string | number): string => {
    const s = String(val);
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines: string[] = [
    `# Cortizo CAD Kusovník, nářezový plán a kalkulace;Systém;${escape(snapshot.hierarchy.hlavniRam.name)};Povrch;${escape(snapshot.profileFinish.code)};Revize;${snapshot.revision}`,
    'Sekce;Kód;Položka;Kategorie;Množství;Jednotka;Délka (mm);Úhel L/P;Hmotnost (kg)',
  ];

  for (const item of snapshot.bom) {
    lines.push(
      ['KUSOVNIK', escape(item.code), escape(item.labelCs), escape(item.category), item.quantity, escape(item.unit), item.unitLengthMm ?? '', '', item.massKg].join(';'),
    );
  }
  for (const cut of snapshot.cuttingPlan.items) {
    lines.push(
      [`NAREZ-TYC-${cut.stockBarIndex}`, escape(cut.code), escape(cut.labelCs), 'cut-list', 1, 'ks', cut.lengthMm, `${cut.leftAngleDeg}/${cut.rightAngleDeg}`, ''].join(';'),
    );
  }
  lines.push(
    `FYZIKA;UW;Součinitel prostupu tepla Uw (třída ${snapshot.thermalPhysics.energyClass});thermal;${snapshot.thermalPhysics.uwWPerM2K};W/m²K;;;`,
    `CENA;BEZ_DPH;Celkem bez DPH (CZK);price;${snapshot.priceBreakdown.subtotalExVatCzk};Kč;;;`,
    `CENA;S_DPH;Celkem s DPH 21% (CZK);price;${snapshot.priceBreakdown.totalIncVatCzk};Kč;;;`,
    `SOUHRN;CELKEM;Tyče ${snapshot.cuttingPlan.stockLengthMm} mm: ${snapshot.cuttingPlan.totalBars} ks (odpad ${snapshot.cuttingPlan.wastePercent}%);summary;${snapshot.bom.length};pol.;${snapshot.cuttingPlan.totalUsedMm};;${snapshot.totalMassKg}`,
  );
  return lines.join('\n');
}

export function exportBomToJson(snapshot: CortizoKernelSnapshot): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      revision: snapshot.revision,
      preset: snapshot.preset,
      sashLayout: snapshot.sashLayout,
      sashAction: snapshot.sashAction,
      profileFinish: snapshot.profileFinish,
      glassType: snapshot.glassType,
      thermalPhysics: snapshot.thermalPhysics,
      profile: {
        id: snapshot.hierarchy.hlavniRam.profileId,
        name: snapshot.hierarchy.hlavniRam.name,
        widthMm: snapshot.hierarchy.hlavniRam.sirkaMm,
        heightMm: snapshot.hierarchy.hlavniRam.delkaMm,
        depthMm: snapshot.hierarchy.hlavniRam.hloubkaMm,
        wallThicknessMm: snapshot.hierarchy.hlavniRam.tloustkaStenyMm,
        glazingThicknessMm: snapshot.hierarchy.hlavniRam.glazingThicknessMm,
      },
      tolerancesPassed: snapshot.allTolerancesPassed,
      tolerances: snapshot.tolerances,
      totalMassKg: snapshot.totalMassKg,
      priceBreakdownCzk: snapshot.priceBreakdown,
      glassCuts: snapshot.glassCuts,
      hardwareKit: snapshot.hardwareKit,
      bom: snapshot.bom,
      cuttingPlan: snapshot.cuttingPlan,
    },
    null,
    2,
  );
}

function validateTolerances(
  hierarchy: CortizoAssemblyHierarchy,
  extracted: ExtractedCortizoCadParameters,
  glazingThicknessMm: number,
): readonly CortizoToleranceCheck[] {
  const { hlavniRam: f, kridlo: s } = hierarchy;
  const maxGlazing = extracted.glazingMaxThicknessMm !== 0 ? extracted.glazingMaxThicknessMm : 48;
  return [
    {
      id: 'tol-wall-thickness',
      labelCs: 'Minimální tloušťka stěny profilu',
      measured: f.tloustkaStenyMm,
      limit: MIN_WALL_THICKNESS_MM,
      unit: 'mm',
      passed: f.tloustkaStenyMm >= MIN_WALL_THICKNESS_MM,
    },
    {
      id: 'tol-frame-width',
      labelCs: 'Maximální povolená šířka rámu',
      measured: f.sirkaMm,
      limit: 3600,
      unit: 'mm',
      passed: f.sirkaMm >= 400 && f.sirkaMm <= 3600,
    },
    {
      id: 'tol-sash-clearance',
      labelCs: 'Vůle rám–křídlo',
      measured:
        f.sashLayout === 'single'
          ? f.sirkaMm - 2 * f.barWidthMm - s.sirkaMm
          : Math.max(4, FRAME_TO_SASH_CLEARANCE_MM),
      limit: FRAME_TO_SASH_CLEARANCE_MM,
      unit: 'mm',
      passed:
        f.sashLayout === 'single'
          ? f.sirkaMm - 2 * f.barWidthMm - s.sirkaMm >= 4
          : s.sirkaMm >= 220,
    },
    {
      id: 'tol-glazing-max',
      labelCs: 'Maximální tloušťka zasklení',
      measured: glazingThicknessMm,
      limit: maxGlazing,
      unit: 'mm',
      passed: glazingThicknessMm <= maxGlazing,
    },
  ];
}

export class CortizoCadKernelEngine {
  private params: CortizoKernelParameters;
  private revision = 0;
  private history: CortizoHistoryEntry[] = [];
  private snapshot: CortizoKernelSnapshot;
  private readonly syncListeners = new Set<CortizoSceneSyncListener>();
  private readonly dispatcher?: CommandDispatcher;

  constructor(initialParams: CortizoKernelParameters, dispatcher?: CommandDispatcher) {
    this.params = { ...initialParams };
    this.dispatcher = dispatcher;
    this.snapshot = this.rebuild('Inicializace Cortizo CAD sestavy');
  }

  public getSnapshot(): CortizoKernelSnapshot {
    return this.snapshot;
  }

  public getParameters(): CortizoKernelParameters {
    return { ...this.params };
  }

  public subscribeSceneSync(listener: CortizoSceneSyncListener): () => void {
    this.syncListeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.syncListeners.delete(listener);
    };
  }

  public applyPreset(preset: CortizoAssemblyPreset): CortizoKernelSnapshot {
    const spec = getPresetSpec(preset);
    return this.updateParameters(
      {
        preset,
        sashLayout: spec.defaultSashLayout,
        profileQuery: spec.defaultProfile,
        sirkaMm: spec.defaultWidthMm,
        delkaMm: spec.defaultHeightMm,
        posuvKridlaMm: spec.defaultSlideMm,
        fanlightHeightMm: spec.defaultFanlightHeightMm,
      },
      `Šablona: ${spec.labelCs}`,
    );
  }

  public updateParameters(
    patch: Partial<CortizoKernelParameters>,
    labelCs?: string,
  ): CortizoKernelSnapshot {
    const cleanPatch = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ) as Partial<CortizoKernelParameters>;
    this.params = { ...this.params, ...cleanPatch };
    const label =
      labelCs ??
      `Změna ${this.params.profileQuery} (${this.params.sirkaMm}×${this.params.delkaMm} mm, posuv ${this.params.posuvKridlaMm ?? 0} mm)`;

    if (this.dispatcher) {
      this.dispatcher.updateSceneParameter('params:window', 'widthMm', this.params.sirkaMm, label);
      this.dispatcher.model.setUserParameter('heightMm', this.params.delkaMm);
      this.dispatcher.model.setUserParameter('systemCode', this.params.profileQuery);
    }

    this.snapshot = this.rebuild(label);
    for (const listener of this.syncListeners) {
      listener(this.snapshot);
    }
    return this.snapshot;
  }

  private rebuild(labelCs: string): CortizoKernelSnapshot {
    this.revision += 1;
    const rawJson = queryCortizoExtractorStrictJson(this.params.profileQuery);
    const outcome = parseAndExtractCortizoParams(rawJson);
    const extractedParams: ExtractedCortizoCadParameters = outcome.ok
      ? outcome.cadParams
      : {
          profileId: this.params.profileQuery,
          name: `Cortizo ${this.params.profileQuery}`,
          frameDepthMm: 60,
          sashDepthMm: 68,
          ufWPerM2K: 0,
          glazingMaxThicknessMm: 48,
          assemblySteps: 0,
        };

    const hierarchy = buildHierarchyFromExtracted(extractedParams, this.params);
    const profileFinish = getProfileFinish(hierarchy.hlavniRam.profileFinishId);
    const profileFinishInterior = getProfileFinish(hierarchy.hlavniRam.profileFinishInteriorId);
    const isBicolor = profileFinishInterior.id !== profileFinish.id;
    const glassType = getGlassType(hierarchy.hlavniRam.glassTypeId);
    const sketch2d = buildSketch2D(
      hierarchy.hlavniRam.profileId,
      hierarchy.hlavniRam.barWidthMm,
      hierarchy.hlavniRam.hloubkaMm,
      hierarchy.hlavniRam.tloustkaStenyMm,
    );
    const glazingThicknessMm = this.params.glazingThicknessMm ?? 28;
    const tolerances = validateTolerances(hierarchy, extractedParams, glazingThicknessMm);
    const allTolerancesPassed = tolerances.every((t) => t.passed);
    const { bom, totalMassKg, priceBreakdown } = buildBomMassAndPrice(hierarchy, sketch2d);
    const thermalPhysics = computeThermalPhysics(hierarchy, extractedParams);
    const glassCuts = buildGlassCuts(hierarchy);
    const hardwareKit = buildHardwareKit(hierarchy);
    const cuttingPlan = buildCuttingPlan(hierarchy);
    const structuralCheck = computeStructuralCheck(hierarchy, thermalPhysics);
    const cncOperations = buildCncOperations(hierarchy, structuralCheck);
    const { packet: proxyMesh, alertPartIds } = buildDetailedAssemblyMesh(
      hierarchy,
      this.revision,
      tolerances,
    );

    const historyEntry: CortizoHistoryEntry = {
      revision: this.revision,
      labelCs,
      profileId: hierarchy.hlavniRam.profileId,
      preset: hierarchy.preset,
      sashLayout: hierarchy.hlavniRam.sashLayout,
      sirkaMm: hierarchy.hlavniRam.sirkaMm,
      delkaMm: hierarchy.hlavniRam.delkaMm,
      posuvMm: hierarchy.kridlo.posuvMm,
      tolerancesPassed: allTolerancesPassed,
      timestampIso: new Date().toISOString(),
    };
    this.history = [...this.history.slice(-19), historyEntry];

    if (this.dispatcher) {
      const f = hierarchy.hlavniRam;
      this.dispatcher.model.upsertBrepBody({
        bodyId: `cortizo-frame-${f.profileId}`,
        profileCode: f.profileId,
        label: f.name,
        dimensionsMm: [f.sirkaMm, f.delkaMm, f.hloubkaMm],
        volumeMm3: proxyMesh.totalVolumeMm3,
        aabb: { min: proxyMesh.bounds.min, max: proxyMesh.bounds.max },
        approximate: false,
      });
    }

    return {
      revision: this.revision,
      preset: hierarchy.preset,
      sashLayout: hierarchy.hlavniRam.sashLayout,
      sashAction: hierarchy.hlavniRam.sashAction,
      profileFinish,
      profileFinishInterior,
      isBicolor,
      glassType,
      explodedFactor: hierarchy.hlavniRam.explodedFactor,
      extractedParams,
      sketch2d,
      hierarchy,
      thermalPhysics,
      structuralCheck,
      cncOperations,
      hardwareKit,
      glassCuts,
      extrusionVolumeMm3: proxyMesh.totalVolumeMm3,
      tolerances,
      allTolerancesPassed,
      alertPartIds,
      bom,
      cuttingPlan,
      priceBreakdown,
      totalMassKg,
      history: this.history,
      proxyMesh,
    };
  }
}

function computeStructuralCheck(
  hierarchy: CortizoAssemblyHierarchy,
  physics: CortizoThermalPhysics,
): CortizoStructuralCheck {
  const { hlavniRam: f, kridlo: s } = hierarchy;
  // Glass density: ~2.5 kg/m² per mm of pane thickness (4mm+4mm = 20 kg/m²; triple 4+4+4 = 30 kg/m²)
  const glassPaneMm = physics.tripleGlazing ? 12 : f.glazingThicknessMm >= 32 ? 10 : 8;
  const leafGlassAreaM2 = Math.max(0.15, ((s.sirkaMm - 90) * (s.vyskaMm - 90)) / 1_000_000);
  const sashAluKg = (2 * (s.sirkaMm + s.vyskaMm) / 1000) * 1.45;
  const sashWeightKg = Math.round((leafGlassAreaM2 * glassPaneMm * 2.5 + sashAluKg) * 10) / 10;

  const isHsPortal = f.sashLayout === 'hs-portal';
  const maxHingeLoadKg = isHsPortal ? 300 : f.slidingTrack ? 160 : f.hloubkaMm >= 70 ? 130 : 100;
  const recommendedHinges = f.slidingTrack
    ? 2
    : sashWeightKg > 85 || s.vyskaMm >= 1850
      ? 3
      : 2;
  const loadUtilizationPct = Math.round((sashWeightKg / maxHingeLoadKg) * 100);

  // Simplified wind load deflection check (EN 12210, q = 0.8 kPa, I_x scales with depth^3 & wall thickness)
  const spanM = Math.max(0.8, s.vyskaMm / 1000);
  const depthFactor = Math.pow(f.hloubkaMm / 70, 2.6);
  const wallFactor = Math.max(0.6, f.tloustkaStenyMm / 2.2);
  const cornerBonus = f.sashLayout === 'corner-90' ? 1.45 : f.sashLayout === 'hs-portal' ? 1.25 : 1.0;
  const effectiveIx = 28 * depthFactor * wallFactor * cornerBonus; // cm^4 approx
  const qLoadNPerMm = Math.max(0.25, (s.sirkaMm / 1000) * 0.8);
  const eModulus = 69500; // MPa
  const inertiaMm4 = effectiveIx * 10_000;
  const deflectionMm = Math.max(
    0.2,
    (5 * qLoadNPerMm * Math.pow(spanM * 1000, 4)) / (384 * eModulus * inertiaMm4),
  );
  const windDeflectionRatio = Math.min(2000, Math.round((spanM * 1000) / deflectionMm));
  const deflectionLimitRatio = 300;

  let status: 'ok' | 'warning' | 'critical' = 'ok';
  let recommendationCs = isHsPortal
    ? 'Zdvižně-posuvné vozíky HS (limit 300 kg) i statika vyhovují.'
    : f.sashLayout === 'corner-90'
      ? 'Rohový sloupek 90° zvyšuje tuhost sestavy; parametry vyhovují.'
      : 'Nosnost závěsů i statika profilu vyhovují s rezervou.';
  if (loadUtilizationPct > 100 || windDeflectionRatio < deflectionLimitRatio) {
    status = 'critical';
    recommendationCs =
      loadUtilizationPct > 100
        ? `Překročena nosnost kování (${sashWeightKg} / ${maxHingeLoadKg} kg)! Použijte těžké panty 150 kg nebo rozdělte křídlo.`
        : `Nedostatečná tuhost profilu (L/${windDeflectionRatio} < L/${deflectionLimitRatio})! Přidejte ocelovou výztuhu nebo zvolte hlubší systém.`;
  } else if (loadUtilizationPct > 80 || windDeflectionRatio < 380) {
    status = 'warning';
    recommendationCs = `Doporučeny ${recommendedHinges} panty (zatížení ${loadUtilizationPct} %) a průběžná kontrola průhybu.`;
  }

  return {
    sashWeightKg,
    maxHingeLoadKg,
    recommendedHinges,
    loadUtilizationPct,
    windDeflectionRatio,
    deflectionLimitRatio,
    status,
    recommendationCs,
  };
}

function buildCncOperations(
  hierarchy: CortizoAssemblyHierarchy,
  structural: CortizoStructuralCheck,
): readonly CortizoCncOperation[] {
  const { hlavniRam: f, kridlo: s } = hierarchy;
  const ops: CortizoCncOperation[] = [];
  const W = f.sirkaMm;
  const H = f.delkaMm;

  // 1. Otvor pro kliku / madlo (křídlo)
  const handleY = Math.min(
    s.vyskaMm - 140,
    Math.max(220, f.includeThreshold ? 1020 : Math.round(s.vyskaMm * 0.5)),
  );
  ops.push({
    id: 'cnc-handle-1',
    code: 'KL-01',
    partCs: 'Otevíravé křídlo',
    kind: 'handle',
    labelCs: 'Otvor kliky + 2× šroub Ø10',
    xMm: Math.round(f.barWidthMm * 0.5),
    yMm: handleY,
    widthMm: 12,
    heightMm: 43,
    noteCs: f.handleStyle === 'long-bar' ? 'Rozteč úchytů madla dle délky' : 'Trojotvor Ø12/Ø10/Ø10, osa 43 mm',
  });

  // 2. Zámek / uzávěr (balkon / dveře)
  if (f.includeThreshold || f.handleStyle === 'security-key') {
    ops.push({
      id: 'cnc-lock-1',
      code: 'ZM-01',
      partCs: 'Otevíravé křídlo',
      kind: 'lock',
      labelCs: 'Kapsa pro vložku FAB / závoru',
      xMm: Math.round(f.barWidthMm * 0.5),
      yMm: Math.max(180, handleY - 92),
      widthMm: 18,
      heightMm: 85,
      noteCs: 'Frézování pro zámkovou skříň',
    });
  }

  // 3. Odvodňovací drážky na spodním rámu (exteriér)
  const drainXList = W >= 1800 ? [120, Math.round(W * 0.5), W - 120] : [120, W - 120];
  drainXList.forEach((dx, idx) => {
    ops.push({
      id: `cnc-drain-${idx + 1}`,
      code: `OD-0${idx + 1}`,
      partCs: 'Spodní rám (exteriér)',
      kind: 'drainage',
      labelCs: 'Odvodňovací drážka 5×25 mm',
      xMm: dx,
      yMm: 18,
      widthMm: 25,
      heightMm: 5,
      noteCs: 'Sklon směrem ven, osadit krytku',
    });
  });

  // 4. Vrtání pro závěsy / panty
  const hingeYs =
    structural.recommendedHinges >= 3
      ? [180, Math.round(H * 0.5), H - 180]
      : [180, H - 180];
  hingeYs.forEach((hy, idx) => {
    ops.push({
      id: `cnc-hinge-${idx + 1}`,
      code: `PT-0${idx + 1}`,
      partCs: f.slidingTrack ? 'Kolejnice / pojezd' : 'Rám – pantová stojka',
      kind: 'hinge',
      labelCs: f.slidingTrack ? 'Doraz a uchycení vozíku' : `Kapsa pantu Ø6 (${idx + 1}/${hingeYs.length})`,
      xMm: f.slidingTrack ? 80 + idx * Math.round((W - 160) / Math.max(1, hingeYs.length - 1)) : W - 24,
      yMm: f.slidingTrack ? 22 : hy,
      widthMm: 28,
      heightMm: 12,
      noteCs: f.slidingTrack ? 'Nosnost 160 kg' : `Max. zatížení ${structural.maxHingeLoadKg} kg`,
    });
  });

  return ops;
}

