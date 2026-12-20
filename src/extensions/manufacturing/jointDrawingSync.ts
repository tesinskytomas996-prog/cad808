import type { AssemblyDocument } from '../assembly/schema';
import type { MiterJointPlanResult } from './miterCutGenerator';

/**
 * Modul pro synchronizaci parametrických vazeb mezi 3D geometrií spojů
 * a 2D výrobními výkresy (šablony pro vrtání, frézování a pokosové řezy).
 *
 * Při každé změně v řešiči (solveru) vypočítá otisk každé komponenty a
 * přegeneruje pouze zastaralé 2D šablony s přehledem změn (diff).
 */

export type DrawingTemplateFeatureKind = 'miter_cut' | 'drill_hole' | 'mill_slot';

export interface DrawingTemplateFeature2D {
  readonly id: string;
  readonly kind: DrawingTemplateFeatureKind;
  readonly nodeId?: string;
  /** Souřadnice od počátku profilu (mm). */
  readonly uMm: number;
  /** Příčná souřadnice od spodní hrany profilu (mm). */
  readonly vMm: number;
  readonly angleDeg?: number;
  readonly diameterMm?: number;
  readonly slotLengthMm?: number;
  readonly slotWidthMm?: number;
  readonly depthMm: number;
  readonly label: string;
}

export interface ComponentDrawingTemplate2D {
  readonly componentId: string;
  readonly profileCode: string;
  readonly revisionHash: string;
  readonly grossLengthMm: number;
  readonly netLengthMm: number;
  readonly sectionWidthMm: number;
  readonly sectionHeightMm: number;
  readonly features: readonly DrawingTemplateFeature2D[];
  readonly updatedAtIso: string;
}

export interface DrawingSyncDiff {
  readonly addedIds: readonly string[];
  readonly updatedIds: readonly string[];
  readonly unchangedIds: readonly string[];
  readonly removedIds: readonly string[];
}

export interface DrawingSyncResult {
  readonly assemblyId: string;
  readonly revision: number;
  readonly templates: readonly ComponentDrawingTemplate2D[];
  readonly diff: DrawingSyncDiff;
  readonly totalFeatureCount: number;
}

function stableHash(input: string): string {
  // Jednoduchý deterministický FNV-1a 32-bit hash (synchronní a bez závislostí)
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function buildTemplateFeaturesForComponent(
  componentId: string,
  sectionHeightMm: number,
  netLengthMm: number,
  jointPlan: MiterJointPlanResult,
): DrawingTemplateFeature2D[] {
  const features: DrawingTemplateFeature2D[] = [];
  const midV = Math.round(sectionHeightMm * 0.5 * 100) / 100;

  for (const joint of jointPlan.joints) {
    const isA = joint.componentAId === componentId;
    const isB = joint.componentBId === componentId;
    if (!isA && !isB) continue;

    const matchingOp = joint.ncOperations.find((op) => op.componentId === componentId);
    const end: 'start' | 'end' = matchingOp ? matchingOp.end : isA ? 'end' : 'start';
    const cutU = end === 'start' ? 0 : Math.round(netLengthMm * 100) / 100;
    const angle = joint.geometry.miterAngleDeg;

    features.push({
      id: `${componentId}:${joint.nodeId}:cut:${end}`,
      kind: 'miter_cut',
      nodeId: joint.nodeId,
      uMm: cutU,
      vMm: midV,
      angleDeg: Math.round(angle * 100) / 100,
      depthMm: sectionHeightMm,
      label: `Řez ${angle.toFixed(1)}° (${end})`,
    });

    if (joint.hardwareKind === 'corner_cleat' || joint.hardwareKind === 'tee_connector') {
      const drillOffset = 18;
      const holeU = end === 'start' ? drillOffset : Math.max(0, netLengthMm - drillOffset);
      features.push({
        id: `${componentId}:${joint.nodeId}:drill:${end}`,
        kind: 'drill_hole',
        nodeId: joint.nodeId,
        uMm: Math.round(holeU * 100) / 100,
        vMm: midV,
        diameterMm: joint.hardwareKind === 'corner_cleat' ? 8 : 6.5,
        depthMm: 16,
        label:
          joint.hardwareKind === 'corner_cleat'
            ? 'Otvor rohovníku Ø8'
            : 'Otvor T-spojky Ø6.5',
      });
    }

    if (
      joint.hardwareKind === 'tilt_turn_gear' ||
      joint.hardwareKind === 'door_lock' ||
      joint.hardwareKind === 'roller_carriage'
    ) {
      const slotLen = joint.hardwareKind === 'door_lock' ? 160 : 75;
      const slotOffset = Math.min(netLengthMm * 0.5, 45);
      const slotU = end === 'start' ? slotOffset : Math.max(0, netLengthMm - slotOffset - slotLen);
      features.push({
        id: `${componentId}:${joint.nodeId}:slot:${end}`,
        kind: 'mill_slot',
        nodeId: joint.nodeId,
        uMm: Math.round(slotU * 100) / 100,
        vMm: midV,
        slotLengthMm: slotLen,
        slotWidthMm: 16,
        depthMm: 22,
        label: `Frézovaná kapsa ${slotLen}×16 mm`,
      });
    }
  }

  return features.sort((a, b) => a.uMm - b.uMm || a.id.localeCompare(b.id));
}

/**
 * Stavový synchronizátor mezi 3D řešičem sestavy a 2D výrobními šablonami.
 */
export class ParametricDrawingSyncEngine {
  private readonly templates = new Map<string, ComponentDrawingTemplate2D>();
  private revision = 0;

  sync(assembly: AssemblyDocument, jointPlan: MiterJointPlanResult): DrawingSyncResult {
    const addedIds: string[] = [];
    const updatedIds: string[] = [];
    const unchangedIds: string[] = [];
    const seenIds = new Set<string>();
    const nowIso = new Date().toISOString();

    for (const comp of assembly.components) {
      seenIds.add(comp.id);
      const member = jointPlan.members.find((m) => m.componentId === comp.id);
      const netLengthMm = member ? member.netCutLengthMm : comp.lengthMm;
      const grossLengthMm = member ? member.grossCutLengthMm : comp.lengthMm;

      const features = buildTemplateFeaturesForComponent(
        comp.id,
        comp.sectionHeightMm,
        netLengthMm,
        jointPlan,
      );

      const fingerprintPayload = JSON.stringify({
        profileCode: comp.profileCode,
        netLengthMm,
        grossLengthMm,
        sectionWidthMm: comp.sectionWidthMm,
        sectionHeightMm: comp.sectionHeightMm,
        features,
      });
      const revisionHash = stableHash(fingerprintPayload);

      const existing = this.templates.get(comp.id);
      if (!existing) {
        this.templates.set(comp.id, {
          componentId: comp.id,
          profileCode: comp.profileCode,
          revisionHash,
          grossLengthMm,
          netLengthMm,
          sectionWidthMm: comp.sectionWidthMm,
          sectionHeightMm: comp.sectionHeightMm,
          features,
          updatedAtIso: nowIso,
        });
        addedIds.push(comp.id);
      } else if (existing.revisionHash !== revisionHash) {
        this.templates.set(comp.id, {
          componentId: comp.id,
          profileCode: comp.profileCode,
          revisionHash,
          grossLengthMm,
          netLengthMm,
          sectionWidthMm: comp.sectionWidthMm,
          sectionHeightMm: comp.sectionHeightMm,
          features,
          updatedAtIso: nowIso,
        });
        updatedIds.push(comp.id);
      } else {
        unchangedIds.push(comp.id);
      }
    }

    const removedIds: string[] = [];
    for (const existingId of [...this.templates.keys()]) {
      if (!seenIds.has(existingId)) {
        this.templates.delete(existingId);
        removedIds.push(existingId);
      }
    }

    if (addedIds.length > 0 || updatedIds.length > 0 || removedIds.length > 0) {
      this.revision += 1;
    }

    const list = [...this.templates.values()].sort((a, b) =>
      a.componentId.localeCompare(b.componentId),
    );
    const totalFeatureCount = list.reduce((sum, t) => sum + t.features.length, 0);

    return {
      assemblyId: assembly.id,
      revision: this.revision,
      templates: list,
      diff: { addedIds, updatedIds, unchangedIds, removedIds },
      totalFeatureCount,
    };
  }

  getTemplate(componentId: string): ComponentDrawingTemplate2D | undefined {
    return this.templates.get(componentId);
  }

  reset(): void {
    this.templates.clear();
    this.revision = 0;
  }
}

/**
 * Vyexportuje jednu 2D výrobní šablonu vrtání/frézování do minimalistického DXF výkresu.
 */
export function exportDrawingTemplateToDxf(template: ComponentDrawingTemplate2D): string {
  const lines: string[] = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
  ];

  // Obrys profilu (obdélník)
  const w = template.netLengthMm;
  const h = template.sectionHeightMm;
  const pushLine = (layer: string, x1: number, y1: number, x2: number, y2: number) => {
    lines.push(
      '0', 'LINE', '8', layer,
      '10', x1.toFixed(3), '20', y1.toFixed(3),
      '11', x2.toFixed(3), '21', y2.toFixed(3),
    );
  };

  pushLine('OUTLINE', 0, 0, w, 0);
  pushLine('OUTLINE', w, 0, w, h);
  pushLine('OUTLINE', w, h, 0, h);
  pushLine('OUTLINE', 0, h, 0, 0);

  for (const feat of template.features) {
    if (feat.kind === 'drill_hole') {
      const r = (feat.diameterMm ?? 6) * 0.5;
      lines.push(
        '0', 'CIRCLE', '8', 'DRILL',
        '10', feat.uMm.toFixed(3), '20', feat.vMm.toFixed(3),
        '40', r.toFixed(3),
      );
    } else if (feat.kind === 'mill_slot') {
      const l = feat.slotLengthMm ?? 40;
      const sh = (feat.slotWidthMm ?? 12) * 0.5;
      pushLine('MILL_SLOT', feat.uMm, feat.vMm - sh, feat.uMm + l, feat.vMm - sh);
      pushLine('MILL_SLOT', feat.uMm + l, feat.vMm - sh, feat.uMm + l, feat.vMm + sh);
      pushLine('MILL_SLOT', feat.uMm + l, feat.vMm + sh, feat.uMm, feat.vMm + sh);
      pushLine('MILL_SLOT', feat.uMm, feat.vMm + sh, feat.uMm, feat.vMm - sh);
    } else {
      pushLine('MITER_CUT', feat.uMm, 0, feat.uMm, h);
    }
  }

  lines.push('0', 'ENDSEC', '0', 'EOF');
  return lines.join('\n');
}
