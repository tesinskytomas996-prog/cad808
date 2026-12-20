import type { HardwareItem } from '../../data/hardware/generatedSchemas';
import type { ExtractedProfileBRep } from '../../data/cortizo/profileBRepExtractor';
import type { ComponentTransform } from './schema';
import {
  transformPoint3,
  transformToMat4,
} from './kinematics';

/**
 * Dynamické parametrické vazby pro kotvení hardwaru na eurodrážku (Eurogroove)
 * a montážní body profilů Cortizo.
 * Při manipulaci prvkem automaticky aktualizuje polohu spojovacích prvků i vrtání a frézování v profilech.
 */

export interface DerivedMachiningOp {
  readonly id: string;
  readonly componentId: string;
  readonly operation: string;
  readonly localPositionMm: readonly [number, number, number];
  readonly diameterMm?: number | null;
  readonly widthMm?: number | null;
  readonly lengthMm?: number | null;
  readonly depthMm: number;
}

export interface CoupledHardwareBinding {
  readonly hardwareItem: HardwareItem;
  readonly componentId: string;
  readonly profileBRep: ExtractedProfileBRep;
  readonly anchorNodeId: string;
  readonly positionFromBottomMm: number;
  readonly worldTransform: ComponentTransform;
  readonly derivedMachiningOps: readonly DerivedMachiningOp[];
}

/**
 * Spočítá dynamickou polohu kování na eurodrážce profilu a odvodí potřebné obráběcí operace.
 */
export function coupleHardwareToProfile(
  hardwareItem: HardwareItem,
  componentId: string,
  profileBRep: ExtractedProfileBRep,
  componentTransform: ComponentTransform,
  componentLengthMm: number,
  options?: {
    readonly anchorNodeId?: string;
    readonly positionFromBottomMm?: number;
  },
): CoupledHardwareBinding {
  const anchorId = options?.anchorNodeId ?? 'node_eurogroove';
  const node = profileBRep.nodePointsById[anchorId] ?? profileBRep.nodePoints[0]!;

  const posFromBottom =
    options?.positionFromBottomMm ??
    (hardwareItem.kind === 'handle' || hardwareItem.kind === 'tilt_turn_gear'
      ? Math.min(1050, componentLengthMm * 0.5)
      : componentLengthMm * 0.5);

  // Lokální souřadnice v rámci komponenty: osa Y je podél délky profilu
  const localGripPos: [number, number, number] = [
    node.localOffsetMm[0],
    posFromBottom,
    node.localOffsetMm[1],
  ];

  const compMat = transformToMat4(componentTransform);
  const worldPos = transformPoint3(compMat, localGripPos);

  const worldTransform: ComponentTransform = {
    position: [worldPos[0], worldPos[1], worldPos[2]],
    rotationDeg: [componentTransform.rotationDeg[0], componentTransform.rotationDeg[1], componentTransform.rotationDeg[2]],
  };

  // Odvození operací obrábění profilu z definice kování
  const derivedMachiningOps: DerivedMachiningOp[] = hardwareItem.machiningOps.map((op, idx) => {
    const opPosFromBottom = op.position_from_bottom_mm ?? posFromBottom;
    const opLocalPos: [number, number, number] = [
      node.localOffsetMm[0],
      opPosFromBottom,
      node.localOffsetMm[1],
    ];

    return {
      id: `${componentId}_${hardwareItem.id}_op_${idx}`,
      componentId,
      operation: op.operation,
      localPositionMm: opLocalPos,
      diameterMm: op.diameter_mm,
      widthMm: op.width_mm,
      lengthMm: op.length_mm,
      depthMm: op.depth_mm,
    };
  });

  return {
    hardwareItem,
    componentId,
    profileBRep,
    anchorNodeId: anchorId,
    positionFromBottomMm: posFromBottom,
    worldTransform,
    derivedMachiningOps,
  };
}
