import { CAM_SAFETY_WARNING, type Point3D, type ToolpathMove, type ToolpathPlan } from './toolpath2d';

/**
 * Postprocesor pro G-kód s uživatelsky definovaným profilem stroje — Krok 12 (src/extensions/cam).
 *
 * Všechny parametry i šablony strojů musí uživatel zkontrolovat a přizpůsobit svému CNC řízení.
 */

export type GcodeDialect = 'grbl' | 'fanuc' | 'linuxcnc' | 'generic-iso';
export type MachineUnits = 'mm' | 'inch';

export interface MachineProfile {
  readonly id: string;
  readonly name: string;
  readonly units: MachineUnits;
  readonly dialect: GcodeDialect;
  readonly coordinateDecimals: number;
  readonly lineNumbers: boolean;
  readonly programStartLines: readonly string[];
  readonly programEndLines: readonly string[];
  /** Explicitní označení, že šablona není ověřena pro konkrétní stroj uživatele. */
  readonly verifiedForMachine: false;
}

/**
 * Výchozí EDITOVATELNÉ šablony strojů — NEJSOU ověřeny pro konkrétní hardware uživatele!
 */
export const MACHINE_PROFILE_TEMPLATES: Readonly<Record<string, MachineProfile>> = {
  grblMm: {
    id: 'template-grbl-mm',
    name: 'GRBL (mm) — neověřená šablona',
    units: 'mm',
    dialect: 'grbl',
    coordinateDecimals: 3,
    lineNumbers: false,
    programStartLines: ['G90', 'G17', 'G94'],
    programEndLines: ['M5', 'M30'],
    verifiedForMachine: false,
  },
  linuxCncMm: {
    id: 'template-linuxcnc-mm',
    name: 'LinuxCNC (mm) — neověřená šablona',
    units: 'mm',
    dialect: 'linuxcnc',
    coordinateDecimals: 3,
    lineNumbers: true,
    programStartLines: ['G90', 'G17', 'G40', 'G49', 'G80', 'G94'],
    programEndLines: ['M5', 'M2'],
    verifiedForMachine: false,
  },
  fanucMm: {
    id: 'template-fanuc-mm',
    name: 'Fanuc ISO (mm) — neověřená šablona',
    units: 'mm',
    dialect: 'fanuc',
    coordinateDecimals: 3,
    lineNumbers: true,
    programStartLines: ['G90', 'G17', 'G40', 'G49', 'G80', 'G94'],
    programEndLines: ['M5', 'M30'],
    verifiedForMachine: false,
  },
};

export interface PostProcessResult {
  readonly machineProfileId: string;
  readonly dialect: GcodeDialect;
  readonly units: MachineUnits;
  readonly gcode: string;
  readonly lineCount: number;
  readonly warnings: readonly string[];
}

export interface ViewportToolpathSegment {
  readonly kind: ToolpathMove['kind'];
  readonly from: Point3D;
  readonly to: Point3D;
}

function sanitizeComment(text: string): string {
  return text.replace(/[()]/g, '').trim();
}

function formatAxis(axis: 'X' | 'Y' | 'Z', valueMm: number, scale: number, decimals: number): string {
  return `${axis}${(valueMm * scale).toFixed(decimals)}`;
}

/**
 * Vygeneruje G-kód z 2D plánu drah nástroje podle profilu stroje.
 * Při volbě `units: 'inch'` přepočítá souřadnice i posuvy z mm na palce (`/ 25.4`).
 */
export function postProcessToGcode(
  plan: ToolpathPlan,
  profile: MachineProfile,
): PostProcessResult {
  const scale = profile.units === 'inch' ? 1 / 25.4 : 1;
  const dec = Math.max(1, Math.min(6, Math.round(profile.coordinateDecimals)));
  const unitCode = profile.units === 'inch' ? 'G20' : 'G21';

  const rawLines: string[] = [];
  const push = (line: string) => rawLines.push(line);

  if (profile.dialect === 'fanuc') {
    push('%');
    push('O0001');
  }

  push(`(OPERACE: ${sanitizeComment(plan.operationName)})`);
  push(`(STROJ: ${sanitizeComment(profile.name)})`);
  push(`(DIALEKT: ${profile.dialect.toUpperCase()} | JEDNOTKY: ${profile.units.toUpperCase()})`);
  push(`(VAROVANI: ${sanitizeComment(CAM_SAFETY_WARNING)})`);
  push(`(NASTROJ D=${(plan.params.toolDiameterMm * scale).toFixed(dec)} ${profile.units})`);

  push(unitCode);
  for (const startLine of profile.programStartLines) {
    if (startLine.trim()) push(startLine.trim());
  }

  // Spuštění vřetena uživatelskou hodnotou otáček
  push(`S${Math.round(plan.params.spindleRpm)} M3`);

  let lastFeed: number | null = null;
  for (const move of plan.moves) {
    const comment = move.comment ? ` (${sanitizeComment(move.comment)})` : '';
    const coords = `${formatAxis('X', move.to[0], scale, dec)} ${formatAxis('Y', move.to[1], scale, dec)} ${formatAxis('Z', move.to[2], scale, dec)}`;

    if (move.kind === 'rapid' || move.kind === 'retract') {
      push(`G0 ${coords}${comment}`);
      continue;
    }

    const feedMmMin =
      move.feedRateMmMin ??
      (move.kind === 'plunge' ? plan.params.plungeFeedMmMin : plan.params.cutFeedMmMin);
    const feedScaled = Math.round(feedMmMin * scale * 10) / 10;
    const feedToken = lastFeed !== feedScaled ? ` F${feedScaled}` : '';
    lastFeed = feedScaled;
    push(`G1 ${coords}${feedToken}${comment}`);
  }

  for (const endLine of profile.programEndLines) {
    if (endLine.trim()) push(endLine.trim());
  }
  if (profile.dialect === 'fanuc') {
    push('%');
  }

  let seq = 10;
  const finalLines = rawLines.map((line) => {
    if (!profile.lineNumbers || line.startsWith('%') || line.startsWith('(') || /^O\d+/i.test(line)) {
      return line;
    }
    const numbered = `N${seq} ${line}`;
    seq += 10;
    return numbered;
  });

  return {
    machineProfileId: profile.id,
    dialect: profile.dialect,
    units: profile.units,
    gcode: finalLines.join('\n'),
    lineCount: finalLines.length,
    warnings: [CAM_SAFETY_WARNING, ...plan.warnings.filter((w) => w !== CAM_SAFETY_WARNING)],
  };
}

/**
 * Převod plánu drah do jednoduchých úseček pro simulaci ve 3D viewportu (src/render).
 */
export function toViewportToolpathSegments(
  plan: ToolpathPlan,
): readonly ViewportToolpathSegment[] {
  return plan.moves.map((m) => ({
    kind: m.kind,
    from: m.from,
    to: m.to,
  }));
}
