import { evaluateExpression } from '../../data/expressions';
import type { ProfileRecord } from '../../data/cortizo/schema';
import type { AssemblyDocument } from '../assembly/schema';
import { createWindowFrameAssembly } from '../assembly/windowFrameSample';

/**
 * Výrobní konfigurátor řízený datovými pravidly s bezpečnými výrazy (KROK 12).
 * Nikdy nepoužívá eval() ani new Function().
 */

export type CortizoSystemCode = 'COR 2000' | 'COR 60' | 'COR 70';

export interface WindowSystemRule {
  readonly systemCode: CortizoSystemCode;
  readonly label: string;
  readonly frameProfileCode: string;
  readonly transomProfileCode: string;
  readonly defaultFrameOuterWidthMm: number;
  readonly defaultFrameOuterHeightMm: number;
  readonly defaultTransomOuterWidthMm: number;
  readonly defaultWallThicknessMm: number;
  readonly defaultMiterAngleDeg: number;
  /** Výrazy používají proměnné: W, H, fw, fh, tw, allowance, N */
  readonly horizontalRailLengthExpr: string;
  readonly verticalStileLengthExpr: string;
  readonly transomLengthExpr: string;
  readonly cornerAllowanceMm: number;
  readonly transomAllowanceMm: number;
}

export const DEFAULT_WINDOW_SYSTEM_RULES: Readonly<Record<CortizoSystemCode, WindowSystemRule>> = {
  'COR 2000': {
    systemCode: 'COR 2000',
    label: 'Cortizo COR 2000 (bez přerušeného tep. mostu)',
    frameProfileCode: 'COR-2022',
    transomProfileCode: 'COR-2040',
    defaultFrameOuterWidthMm: 50,
    defaultFrameOuterHeightMm: 40,
    defaultTransomOuterWidthMm: 44,
    defaultWallThicknessMm: 1.8,
    defaultMiterAngleDeg: 45,
    horizontalRailLengthExpr: 'W + allowance',
    verticalStileLengthExpr: 'H + allowance',
    transomLengthExpr: 'W - 2 * fw + transomAllowance',
    cornerAllowanceMm: 0,
    transomAllowanceMm: 0,
  },
  'COR 60': {
    systemCode: 'COR 60',
    label: 'Cortizo COR 60 (PTM 24 mm)',
    frameProfileCode: 'COR-6022',
    transomProfileCode: 'COR-6040',
    defaultFrameOuterWidthMm: 60,
    defaultFrameOuterHeightMm: 45,
    defaultTransomOuterWidthMm: 52,
    defaultWallThicknessMm: 2.2,
    defaultMiterAngleDeg: 45,
    horizontalRailLengthExpr: 'W + allowance',
    verticalStileLengthExpr: 'H + allowance',
    transomLengthExpr: 'W - 2 * fw + transomAllowance',
    cornerAllowanceMm: 2,
    transomAllowanceMm: 0,
  },
  'COR 70': {
    systemCode: 'COR 70',
    label: 'Cortizo COR 70 (PTM 32 mm)',
    frameProfileCode: 'COR-7022',
    transomProfileCode: 'COR-7040',
    defaultFrameOuterWidthMm: 70,
    defaultFrameOuterHeightMm: 55,
    defaultTransomOuterWidthMm: 60,
    defaultWallThicknessMm: 2.4,
    defaultMiterAngleDeg: 45,
    horizontalRailLengthExpr: 'W + allowance',
    verticalStileLengthExpr: 'H + allowance',
    transomLengthExpr: 'W - 2 * fw + transomAllowance',
    cornerAllowanceMm: 3,
    transomAllowanceMm: 0,
  },
};

export interface WindowConfiguratorInput {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly systemCode: CortizoSystemCode;
  readonly transomCount: number;
  readonly customRule?: Partial<WindowSystemRule>;
  readonly profilesByCode?: Readonly<Record<string, ProfileRecord>>;
}

export interface ManufacturingCutLine {
  readonly componentId: string;
  readonly componentName: string;
  readonly profileCode: string;
  readonly outerLengthMm: number;
  readonly startCutAngleDeg: number;
  readonly endCutAngleDeg: number;
  readonly innerLengthEstimateMm: number;
  readonly quantity: number;
  readonly approximate: boolean;
  readonly approximateReason: string | null;
}

export interface WindowConfigurationResult {
  readonly rule: WindowSystemRule;
  readonly assembly: AssemblyDocument;
  readonly cutLines: readonly ManufacturingCutLine[];
  readonly containsApproximate: boolean;
}

/**
 * Vypočítá řeznou délku vnějšího/vnitřního okraje profilu pro pokosový úhel (45° rám).
 */
export function computeInnerLengthForCutAngles(
  outerLengthMm: number,
  profileWidthMm: number,
  startAngleDeg: number,
  endAngleDeg: number,
): number {
  const dedStart =
    Math.abs(startAngleDeg - 90) < 1e-3
      ? 0
      : profileWidthMm / Math.tan((startAngleDeg * Math.PI) / 180);
  const dedEnd =
    Math.abs(endAngleDeg - 90) < 1e-3
      ? 0
      : profileWidthMm / Math.tan((endAngleDeg * Math.PI) / 180);
  return Math.max(0, outerLengthMm - dedStart - dedEnd);
}

export function configureWindowManufacturing(
  input: WindowConfiguratorInput,
): WindowConfigurationResult {
  const baseRule = DEFAULT_WINDOW_SYSTEM_RULES[input.systemCode];
  const rule: WindowSystemRule = { ...baseRule, ...input.customRule };

  const frameRec = input.profilesByCode?.[rule.frameProfileCode];
  const transomRec = input.profilesByCode?.[rule.transomProfileCode];

  const fw = frameRec?.depthMm ?? rule.defaultFrameOuterWidthMm;
  const fh = rule.defaultFrameOuterHeightMm;
  const tw = transomRec?.depthMm ?? rule.defaultTransomOuterWidthMm;

  const scope = {
    W: input.widthMm,
    H: input.heightMm,
    fw,
    fh,
    tw,
    allowance: rule.cornerAllowanceMm,
    transomAllowance: rule.transomAllowanceMm,
    N: input.transomCount,
  };

  const railLen = evaluateExpression(rule.horizontalRailLengthExpr, scope);
  const stileLen = evaluateExpression(rule.verticalStileLengthExpr, scope);
  const transomLen = evaluateExpression(rule.transomLengthExpr, scope);

  const frameApprox = !frameRec?.crossSection || frameRec.crossSection.source !== 'contour' || Boolean(frameRec.approximate);
  const transomApprox = !transomRec?.crossSection || transomRec.crossSection.source !== 'contour' || Boolean(transomRec.approximate);

  const assembly = createWindowFrameAssembly({
    widthMm: input.widthMm,
    heightMm: input.heightMm,
    sectionWidthMm: fw,
    sectionHeightMm: fh,
    wallThicknessMm: rule.defaultWallThicknessMm,
  });

  const components = assembly.components
    .filter((c) => c.id !== 'transom-mid' || input.transomCount > 0)
    .map((c) => {
      const isTransom = c.id === 'transom-mid';
      const approx = isTransom ? transomApprox : frameApprox;
      return {
        ...c,
        profileCode: isTransom ? rule.transomProfileCode : rule.frameProfileCode,
        lengthMm: isTransom ? transomLen : c.id.startsWith('rail-') ? railLen : stileLen,
        approximate: approx,
        crossSectionSource: approx ? ('equivalent' as const) : ('contour' as const),
      };
    });

  const approxReason = (isApprox: boolean) =>
    isApprox
      ? 'Profil nemá přesnou konturu DXF (crossSection.source = "contour") — délka je odvozena z vnějších rozměrů pravidla.'
      : null;

  const cutLines: ManufacturingCutLine[] = [
    {
      componentId: 'rail-bottom',
      componentName: 'Spodní rám',
      profileCode: rule.frameProfileCode,
      outerLengthMm: railLen,
      startCutAngleDeg: rule.defaultMiterAngleDeg,
      endCutAngleDeg: rule.defaultMiterAngleDeg,
      innerLengthEstimateMm: computeInnerLengthForCutAngles(
        railLen,
        fw,
        rule.defaultMiterAngleDeg,
        rule.defaultMiterAngleDeg,
      ),
      quantity: 1,
      approximate: frameApprox,
      approximateReason: approxReason(frameApprox),
    },
    {
      componentId: 'rail-top',
      componentName: 'Horní rám',
      profileCode: rule.frameProfileCode,
      outerLengthMm: railLen,
      startCutAngleDeg: rule.defaultMiterAngleDeg,
      endCutAngleDeg: rule.defaultMiterAngleDeg,
      innerLengthEstimateMm: computeInnerLengthForCutAngles(
        railLen,
        fw,
        rule.defaultMiterAngleDeg,
        rule.defaultMiterAngleDeg,
      ),
      quantity: 1,
      approximate: frameApprox,
      approximateReason: approxReason(frameApprox),
    },
    {
      componentId: 'stile-left',
      componentName: 'Levý sloupek',
      profileCode: rule.frameProfileCode,
      outerLengthMm: stileLen,
      startCutAngleDeg: rule.defaultMiterAngleDeg,
      endCutAngleDeg: rule.defaultMiterAngleDeg,
      innerLengthEstimateMm: computeInnerLengthForCutAngles(
        stileLen,
        fw,
        rule.defaultMiterAngleDeg,
        rule.defaultMiterAngleDeg,
      ),
      quantity: 1,
      approximate: frameApprox,
      approximateReason: approxReason(frameApprox),
    },
    {
      componentId: 'stile-right',
      componentName: 'Pravý sloupek',
      profileCode: rule.frameProfileCode,
      outerLengthMm: stileLen,
      startCutAngleDeg: rule.defaultMiterAngleDeg,
      endCutAngleDeg: rule.defaultMiterAngleDeg,
      innerLengthEstimateMm: computeInnerLengthForCutAngles(
        stileLen,
        fw,
        rule.defaultMiterAngleDeg,
        rule.defaultMiterAngleDeg,
      ),
      quantity: 1,
      approximate: frameApprox,
      approximateReason: approxReason(frameApprox),
    },
  ];

  if (input.transomCount > 0) {
    cutLines.push({
      componentId: 'transom-mid',
      componentName: 'Příčník (T-spoj)',
      profileCode: rule.transomProfileCode,
      outerLengthMm: transomLen,
      startCutAngleDeg: 90,
      endCutAngleDeg: 90,
      innerLengthEstimateMm: transomLen,
      quantity: input.transomCount,
      approximate: transomApprox,
      approximateReason: approxReason(transomApprox),
    });
  }

  return {
    rule,
    assembly: { ...assembly, components },
    cutLines,
    containsApproximate: cutLines.some((l) => l.approximate),
  };
}
