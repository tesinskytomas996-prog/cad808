import type { CadDocument, CadFeature } from '../data/schema';
import type { AllowedDof } from '../extensions/assembly/kinematics';
import type { AssemblyDocument } from '../extensions/assembly/schema';
import type { ICommand } from './commands';

export interface GizmoTransformDelta {
  readonly featureId: string;
  readonly previousPosition: readonly [number, number, number];
  readonly nextPosition: readonly [number, number, number];
  readonly previousRotationDeg: readonly [number, number, number];
  readonly nextRotationDeg: readonly [number, number, number];
}

function snapValue(value: number, gridStep: number): number {
  if (gridStep <= 0) return value;
  return Math.round(value / gridStep) * gridStep;
}

export function snapTransformToGrid(
  pos: readonly [number, number, number],
  gridStepMm: number,
): readonly [number, number, number] {
  return [snapValue(pos[0], gridStepMm), snapValue(pos[1], gridStepMm), snapValue(pos[2], gridStepMm)];
}

/**
 * Příkaz převádějící potvrzený pohyb transformačního gizma do Command Pattern historie (Undo/Redo).
 * Tažení gizmem nemění data přímo — teprve puštění vytvoří tento příkaz (Krok 7).
 */
export class TransformFeatureCommand implements ICommand<CadDocument> {
  readonly label: string;
  private readonly delta: GizmoTransformDelta;

  constructor(delta: GizmoTransformDelta, label?: string) {
    this.delta = delta;
    this.label = label ?? `Přesunout: ${delta.featureId}`;
  }

  execute(current: CadDocument): CadDocument {
    return this.applyTransform(current, this.delta.nextPosition, this.delta.nextRotationDeg);
  }

  undo(current: CadDocument): CadDocument {
    return this.applyTransform(current, this.delta.previousPosition, this.delta.previousRotationDeg);
  }

  private applyTransform(
    doc: CadDocument,
    position: readonly [number, number, number],
    rotationDeg: readonly [number, number, number],
  ): CadDocument {
    const features: CadFeature[] = doc.features.map((feature) => {
      if (feature.id !== this.delta.featureId) {
        return feature;
      }
      if (
        feature.kind === 'box' ||
        feature.kind === 'cylinder' ||
        feature.kind === 'sphere' ||
        feature.kind === 'extrude' ||
        feature.kind === 'revolve'
      ) {
        return {
          ...feature,
          position: [position[0], position[1], position[2]] as [number, number, number],
          rotationDeg: [rotationDeg[0], rotationDeg[1], rotationDeg[2]] as [number, number, number],
        };
      }
      return feature;
    });
    return { ...doc, features };
  }
}

export function createGizmoTransformCommand(
  featureId: string,
  prevPos: readonly [number, number, number],
  rawNextPos: readonly [number, number, number],
  prevRot: readonly [number, number, number],
  nextRot: readonly [number, number, number],
  gridStepMm = 0,
): TransformFeatureCommand {
  const nextPosition = gridStepMm > 0 ? snapTransformToGrid(rawNextPos, gridStepMm) : rawNextPos;
  return new TransformFeatureCommand({
    featureId,
    previousPosition: prevPos,
    nextPosition,
    previousRotationDeg: prevRot,
    nextRotationDeg: nextRot,
  });
}

/**
 * Podpora interaktivních gizmů pro komponenty sestav (KROK 17b — kinematické vazby).
 */
export interface AssemblyComponentGizmoDelta {
  readonly componentId: string;
  readonly previousPosition: readonly [number, number, number];
  readonly nextPosition: readonly [number, number, number];
  readonly previousRotationDeg: readonly [number, number, number];
  readonly nextRotationDeg: readonly [number, number, number];
}

export class TransformAssemblyComponentCommand implements ICommand<AssemblyDocument> {
  readonly label: string;
  private readonly delta: AssemblyComponentGizmoDelta;

  constructor(delta: AssemblyComponentGizmoDelta, label?: string) {
    this.delta = delta;
    this.label = label ?? `Manipulovat komponentu: ${delta.componentId}`;
  }

  execute(current: AssemblyDocument): AssemblyDocument {
    return this.applyTransform(current, this.delta.nextPosition, this.delta.nextRotationDeg);
  }

  undo(current: AssemblyDocument): AssemblyDocument {
    return this.applyTransform(current, this.delta.previousPosition, this.delta.previousRotationDeg);
  }

  private applyTransform(
    doc: AssemblyDocument,
    position: readonly [number, number, number],
    rotationDeg: readonly [number, number, number],
  ): AssemblyDocument {
    const components = doc.components.map((c) => {
      if (c.id !== this.delta.componentId) return c;
      return {
        ...c,
        transform: {
          position: [position[0], position[1], position[2]] as [number, number, number],
          rotationDeg: [rotationDeg[0], rotationDeg[1], rotationDeg[2]] as [number, number, number],
        },
      };
    });
    return { ...doc, components };
  }
}

export function createAssemblyGizmoTransformCommand(
  componentId: string,
  prevPos: readonly [number, number, number],
  rawNextPos: readonly [number, number, number],
  prevRot: readonly [number, number, number],
  rawNextRot: readonly [number, number, number],
  allowedDof?: AllowedDof,
  gridStepMm = 0,
): TransformAssemblyComponentCommand {
  const snappedPos = gridStepMm > 0 ? snapTransformToGrid(rawNextPos, gridStepMm) : rawNextPos;

  // Respektování povolených stupňů volnosti pro manipulaci gizmem
  const nextPos: [number, number, number] = [
    allowedDof?.tx === false ? prevPos[0] : snappedPos[0],
    allowedDof?.ty === false ? prevPos[1] : snappedPos[1],
    allowedDof?.tz === false ? prevPos[2] : snappedPos[2],
  ];

  const nextRot: [number, number, number] = [
    allowedDof?.rx === false ? prevRot[0] : rawNextRot[0],
    allowedDof?.ry === false ? prevRot[1] : rawNextRot[1],
    allowedDof?.rz === false ? prevRot[2] : rawNextRot[2],
  ];

  return new TransformAssemblyComponentCommand({
    componentId,
    previousPosition: prevPos,
    nextPosition: nextPos,
    previousRotationDeg: prevRot,
    nextRotationDeg: nextRot,
  });
}
