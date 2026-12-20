import type {
  HierarchicalJoint,
  JointState,
  KinematicChain,
} from './kinematics';
import { clampJointState } from './kinematics';
import type { AttachedHardwareEntry } from './bomSerializer';
import {
  propagateAssemblyMotionToParameters,
  type ParameterTable,
} from './parametricSync';

/**
 * Rozhraní příkazu pro sestavu splňující jednosměrné závislosti vrstev (extensions nesmí importovat app).
 */
export interface IAssemblyCommand<T> {
  readonly label: string;
  execute(current: T): T;
  undo(current: T): T;
}

/**
 * Příkazy pro definici hierarchické vazby s povolenými stupni volnosti,
 * manipulaci kloubů s limity a dynamickým připojením kování.
 */

export interface AssemblyKinematicsState {
  readonly chain: KinematicChain;
  readonly parameters: ParameterTable;
  readonly attachedHardware: readonly AttachedHardwareEntry[];
}

/**
 * Příkaz pro definici / úpravu hierarchické vazby s povolenými stupni volnosti v sestavě.
 */
export class DefineHierarchicalJointCommand implements IAssemblyCommand<AssemblyKinematicsState> {
  readonly label: string;

  private readonly joint: HierarchicalJoint;
  private readonly previousJoint?: HierarchicalJoint;

  constructor(joint: HierarchicalJoint, previousJoint?: HierarchicalJoint, label?: string) {
    this.joint = joint;
    this.previousJoint = previousJoint;
    this.label = label ?? `Definovat hierarchickou vazbu: ${joint.name} (${joint.jointKind})`;
  }

  execute(current: AssemblyKinematicsState): AssemblyKinematicsState {
    const existingIndex = current.chain.joints.findIndex((j) => j.id === this.joint.id);
    let newJoints: HierarchicalJoint[];

    if (existingIndex >= 0) {
      newJoints = [...current.chain.joints];
      newJoints[existingIndex] = this.joint;
    } else {
      newJoints = [...current.chain.joints, this.joint];
    }

    return {
      ...current,
      chain: {
        ...current.chain,
        joints: newJoints,
      },
    };
  }

  undo(current: AssemblyKinematicsState): AssemblyKinematicsState {
    let newJoints: HierarchicalJoint[];
    if (this.previousJoint) {
      newJoints = current.chain.joints.map((j) => (j.id === this.joint.id ? this.previousJoint! : j));
    } else {
      newJoints = current.chain.joints.filter((j) => j.id !== this.joint.id);
    }

    return {
      ...current,
      chain: {
        ...current.chain,
        joints: newJoints,
      },
    };
  }
}

/**
 * Příkaz pro manipulaci kloubu (např. interaktivním gizmem nebo číselným posuvníkem)
 * s respektováním povolených stupňů volnosti, limitů a obousměrným přenosem do parametrů.
 */
export class ManipulateKinematicJointCommand implements IAssemblyCommand<AssemblyKinematicsState> {
  readonly label: string;
  private readonly jointId: string;
  private readonly previousState: JointState;
  private readonly targetState: JointState;

  constructor(
    jointId: string,
    previousState: JointState,
    targetState: JointState,
    label?: string,
  ) {
    this.jointId = jointId;
    this.previousState = previousState;
    this.targetState = targetState;
    this.label = label ?? `Nastavit kloub ${jointId}`;
  }

  execute(current: AssemblyKinematicsState): AssemblyKinematicsState {
    const joint = current.chain.joints.find((j) => j.id === this.jointId);
    if (!joint) return current;

    const clamped = clampJointState(this.targetState, joint.allowedDof);
    const syncRes = propagateAssemblyMotionToParameters(
      current.chain,
      this.jointId,
      clamped,
      current.parameters,
    );

    return {
      ...current,
      chain: syncRes.updatedChain,
      parameters: syncRes.updatedParameters,
    };
  }

  undo(current: AssemblyKinematicsState): AssemblyKinematicsState {
    const syncRes = propagateAssemblyMotionToParameters(
      current.chain,
      this.jointId,
      this.previousState,
      current.parameters,
    );

    return {
      ...current,
      chain: syncRes.updatedChain,
      parameters: syncRes.updatedParameters,
    };
  }
}

/**
 * Příkaz pro připojení kování z knihovny na bod úchopu profilu.
 */
export class AttachHardwareCommand implements IAssemblyCommand<AssemblyKinematicsState> {
  readonly label: string;
  private readonly entry: AttachedHardwareEntry;

  constructor(entry: AttachedHardwareEntry, label?: string) {
    this.entry = entry;
    this.label = label ?? `Připojit kování: ${entry.hardwareItem.name_cs} na ${entry.componentId}`;
  }

  execute(current: AssemblyKinematicsState): AssemblyKinematicsState {
    const withoutSame = current.attachedHardware.filter(
      (h) => !(h.hardwareItem.id === this.entry.hardwareItem.id && h.componentId === this.entry.componentId && h.gripPointId === this.entry.gripPointId),
    );

    return {
      ...current,
      attachedHardware: [...withoutSame, this.entry],
    };
  }

  undo(current: AssemblyKinematicsState): AssemblyKinematicsState {
    const withoutSame = current.attachedHardware.filter(
      (h) => !(h.hardwareItem.id === this.entry.hardwareItem.id && h.componentId === this.entry.componentId && h.gripPointId === this.entry.gripPointId),
    );

    return {
      ...current,
      attachedHardware: withoutSame,
    };
  }
}
