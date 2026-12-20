import type { BvhAabb } from '../extensions/assembly/bvh';
import type { FiveAxisCncOperationContract } from '../extensions/manufacturing/fiveAxisNcContract';
import {
  createCortizoTwinObstaclesPreset,
  runMultiAxisDigitalTwinCheck,
  fiveAxisOperationToSteps,
  type DigitalTwinSceneObstacles,
  type MultiAxisCollisionReport,
} from '../extensions/manufacturing/multiAxisDigitalTwinGuard';
import {
  assertAcyclicGraph,
  UnifiedDependencyGraph,
  type DagNode,
} from './state/dependencyGraph';
import { computeRevisionHash } from './workspaceSchemas';
import {
  createUpdateNodePayloadCommand,
  UiCommandController,
  type CommandDispatchOutcome,
  type UiGraphCommand,
} from './uiCommandController';

/**
 * Sjednocený objektový model celé CAD/CAM scény (`SceneObjectModel`),
 * `TransactionManager` se vzorem Memento (`createCheckpoint` / `restoreState` + atomické Undo/Redo)
 * a `CommandDispatcher` pro přímou synchronizaci mezi UI akcemi a interním DAG grafem.
 */

export interface BrepBodyRecord {
  readonly bodyId: string;
  readonly profileCode: string;
  readonly label: string;
  readonly dimensionsMm: readonly [number, number, number];
  readonly volumeMm3: number;
  readonly aabb: BvhAabb;
  readonly approximate: boolean;
}

export interface SceneObjectModelState {
  readonly brepBodies: readonly BrepBodyRecord[];
  readonly userParameters: Readonly<Record<string, number | string | boolean>>;
  readonly camOperations: readonly FiveAxisCncOperationContract[];
  readonly digitalTwin: DigitalTwinSceneObstacles;
  readonly lastCollisionReport: MultiAxisCollisionReport | null;
}

export interface SceneGraphMemento {
  readonly mementoId: string;
  readonly label_cs: string;
  readonly createdAtIso: string;
  readonly graphRevisionHash: string;
  readonly graphNodes: Readonly<Record<string, DagNode>>;
  readonly sceneSnapshot: SceneObjectModelState;
  readonly deterministicHash: string;
}

function cloneDagNodeMap(
  nodes: Readonly<Record<string, DagNode>>,
): Record<string, DagNode> {
  const out: Record<string, DagNode> = {};
  for (const [id, node] of Object.entries(nodes)) {
    out[id] = {
      ...node,
      dependsOn: [...node.dependsOn],
      payload: { ...node.payload },
      provenance: { ...node.provenance },
    };
  }
  return out;
}

function cloneSceneState(state: SceneObjectModelState): SceneObjectModelState {
  return {
    brepBodies: state.brepBodies.map((b) => ({
      ...b,
      dimensionsMm: [...b.dimensionsMm] as [number, number, number],
      aabb: {
        min: [...b.aabb.min] as [number, number, number],
        max: [...b.aabb.max] as [number, number, number],
      },
    })),
    userParameters: { ...state.userParameters },
    camOperations: state.camOperations.map((op) => ({
      ...op,
      tolerances: { ...op.tolerances },
      trajectory: op.trajectory.map((pt) => ({ ...pt })),
    })),
    digitalTwin: {
      ...state.digitalTwin,
      machine: {
        ...state.digitalTwin.machine,
        clampingFixtures: state.digitalTwin.machine.clampingFixtures.map((f) => ({
          ...f,
          min: [...f.min] as [number, number, number],
          max: [...f.max] as [number, number, number],
        })),
      },
      fixtures: state.digitalTwin.fixtures.map((f) => ({
        ...f,
        min: [...f.min] as [number, number, number],
        max: [...f.max] as [number, number, number],
      })),
      adjacentWorkpieces: state.digitalTwin.adjacentWorkpieces?.map((f) => ({
        ...f,
        min: [...f.min] as [number, number, number],
        max: [...f.max] as [number, number, number],
      })),
    },
    lastCollisionReport: state.lastCollisionReport
      ? {
          ...state.lastCollisionReport,
          hazards: state.lastCollisionReport.hazards.map((h) => ({
            ...h,
            tipPositionMm: [...h.tipPositionMm] as [number, number, number],
          })),
        }
      : null,
  };
}

/**
 * Objektový model celé scény sdružující B-rep tělesa, uživatelské parametry,
 * 5-osé CAM operace a digitální dvojče CNC stroje nad jedním DAG grafem.
 */
export class SceneObjectModel {
  readonly graph: UnifiedDependencyGraph;
  private state: SceneObjectModelState;

  constructor(
    graph: UnifiedDependencyGraph,
    initialState?: Partial<SceneObjectModelState>,
  ) {
    this.graph = graph;
    this.state = {
      brepBodies: initialState?.brepBodies ?? [],
      userParameters: initialState?.userParameters ?? {},
      camOperations: initialState?.camOperations ?? [],
      digitalTwin: initialState?.digitalTwin ?? createCortizoTwinObstaclesPreset(),
      lastCollisionReport: initialState?.lastCollisionReport ?? null,
    };
  }

  getState(): SceneObjectModelState {
    return this.state;
  }

  replaceState(nextState: SceneObjectModelState): void {
    this.state = cloneSceneState(nextState);
  }

  upsertBrepBody(body: BrepBodyRecord): void {
    const others = this.state.brepBodies.filter((b) => b.bodyId !== body.bodyId);
    this.state = {
      ...this.state,
      brepBodies: [...others, body],
    };
  }

  setUserParameter(name: string, value: number | string | boolean): void {
    this.state = {
      ...this.state,
      userParameters: {
        ...this.state.userParameters,
        [name]: value,
      },
    };
  }

  upsertCamOperation(op: FiveAxisCncOperationContract): void {
    const others = this.state.camOperations.filter((o) => o.operationId !== op.operationId);
    this.state = {
      ...this.state,
      camOperations: [...others, op],
    };
  }

  runDigitalTwinCollisionCheck(): MultiAxisCollisionReport {
    const allSteps = this.state.camOperations.flatMap((op) => fiveAxisOperationToSteps(op));
    const report = runMultiAxisDigitalTwinCheck(allSteps, this.state.digitalTwin);
    this.state = {
      ...this.state,
      lastCollisionReport: report,
    };
    return report;
  }
}

/**
 * Správce transakcí využívající vzor Memento pro zachycení kompletního snímku
 * grafu i objektového modelu scény před modifikací (`createCheckpoint`)
 * a deterministické obnovení (`restoreState`) pro atomické Undo / Redo.
 */
export class TransactionManager {
  private readonly model: SceneObjectModel;
  private readonly undoStack: SceneGraphMemento[] = [];
  private readonly redoStack: SceneGraphMemento[] = [];
  private seq = 0;

  constructor(model: SceneObjectModel) {
    this.model = model;
  }

  /**
   * Vytvoří neměnný záchytný bod (Memento) celého aktuálního stavu grafu a scény.
   */
  createCheckpoint(label_cs: string): SceneGraphMemento {
    this.seq += 1;
    const rev = this.model.graph.getActiveRevision();
    const graphNodes = cloneDagNodeMap(rev.nodes);
    const sceneSnapshot = cloneSceneState(this.model.getState());
    const deterministicHash = computeRevisionHash({
      graphRevisionHash: rev.revisionHash,
      nodeIds: Object.keys(graphNodes).sort(),
      userParameters: sceneSnapshot.userParameters,
      camOpIds: sceneSnapshot.camOperations.map((o) => o.operationId),
      bodyIds: sceneSnapshot.brepBodies.map((b) => b.bodyId),
    });

    return {
      mementoId: `MEM-${String(this.seq).padStart(4, '0')}`,
      label_cs,
      createdAtIso: new Date().toISOString(),
      graphRevisionHash: rev.revisionHash,
      graphNodes,
      sceneSnapshot,
      deterministicHash,
    };
  }

  /**
   * Obnoví graf závislostí i objektový model scény přesně do stavu zachyceného v Mementu.
   */
  restoreState(memento: SceneGraphMemento): SceneGraphMemento {
    assertAcyclicGraph(memento.graphNodes);
    const existing = this.model.graph.getRevision(memento.graphRevisionHash);
    if (existing) {
      this.model.graph.checkoutRevision(memento.graphRevisionHash);
    } else {
      for (const node of Object.values(memento.graphNodes)) {
        this.model.graph.updateNode(node, `Obnovení z Mementa ${memento.mementoId}`);
      }
    }
    this.model.replaceState(memento.sceneSnapshot);
    return memento;
  }

  /**
   * Provede atomickou transakci: před mutací uloží checkpoint; při selhání
   * automaticky obnoví původní stav bez narušení determinismu grafu.
   */
  runTransaction<T>(label_cs: string, operation: () => T): T {
    const before = this.createCheckpoint(label_cs);
    try {
      const result = operation();
      assertAcyclicGraph(this.model.graph.getActiveRevision().nodes);
      this.undoStack.push(before);
      this.redoStack.length = 0;
      return result;
    } catch (err) {
      this.restoreState(before);
      throw err;
    }
  }

  undo(): SceneGraphMemento | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    const current = this.createCheckpoint(`Redo: ${prev.label_cs}`);
    this.redoStack.push(current);
    return this.restoreState(prev);
  }

  redo(): SceneGraphMemento | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    const current = this.createCheckpoint(`Undo: ${next.label_cs}`);
    this.undoStack.push(current);
    return this.restoreState(next);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getUndoCount(): number {
    return this.undoStack.length;
  }

  getRedoCount(): number {
    return this.redoStack.length;
  }
}

export interface DispatcherExecutionResult {
  readonly ok: boolean;
  readonly actionLabel: string;
  readonly revisionHash: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly commandOutcome?: CommandDispatchOutcome;
  readonly collisionReport?: MultiAxisCollisionReport | null;
  readonly error?: string;
}

/**
 * Centrální `CommandDispatcher` propojující interaktivní UI akce (pásu příkazů,
 * panelů i kontextových nabídek pravého tlačítka myši) s `UiCommandController`,
 * `TransactionManager` (Memento) a `SceneObjectModel`.
 */
export class CommandDispatcher {
  readonly model: SceneObjectModel;
  readonly transactions: TransactionManager;
  readonly controller: UiCommandController;
  private readonly listeners = new Set<(res: DispatcherExecutionResult) => void>();

  constructor(model: SceneObjectModel) {
    this.model = model;
    this.transactions = new TransactionManager(model);
    this.controller = new UiCommandController(model.graph);
  }

  subscribe(listener: (res: DispatcherExecutionResult) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(res: DispatcherExecutionResult): DispatcherExecutionResult {
    for (const listener of this.listeners) {
      listener(res);
    }
    return res;
  }

  /**
   * Provede libovolný příkaz grafu v atomické Memento transakci.
   */
  dispatchGraphCommand(command: UiGraphCommand): DispatcherExecutionResult {
    try {
      const outcome = this.transactions.runTransaction(command.label, () => {
        const res = this.controller.dispatch(command);
        if (!res.ok) {
          throw new Error(res.error ?? `Příkaz "${command.label}" selhal.`);
        }
        return res;
      });
      return this.emit({
        ok: true,
        actionLabel: command.label,
        revisionHash: outcome.revisionHash,
        canUndo: this.transactions.canUndo(),
        canRedo: this.transactions.canRedo(),
        commandOutcome: outcome,
      });
    } catch (err) {
      return this.emit({
        ok: false,
        actionLabel: command.label,
        revisionHash: this.model.graph.getActiveRevision().revisionHash,
        canUndo: this.transactions.canUndo(),
        canRedo: this.transactions.canRedo(),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Aktualizuje parametr v objektovém modelu scény i v příslušném uzlu DAG grafu.
   */
  updateSceneParameter(
    targetNodeId: string,
    paramKey: string,
    value: number | string | boolean,
    label_cs?: string,
  ): DispatcherExecutionResult {
    const label = label_cs ?? `Změna parametru ${paramKey} = ${String(value)}`;
    try {
      const outcome = this.transactions.runTransaction(label, () => {
        this.model.setUserParameter(paramKey, value);
        const cmd = createUpdateNodePayloadCommand(targetNodeId, { [paramKey]: value }, label);
        const res = this.controller.dispatch(cmd);
        if (!res.ok) {
          throw new Error(res.error ?? `Aktualizace uzlu "${targetNodeId}" selhala.`);
        }
        return res;
      });
      return this.emit({
        ok: true,
        actionLabel: label,
        revisionHash: outcome.revisionHash,
        canUndo: this.transactions.canUndo(),
        canRedo: this.transactions.canRedo(),
        commandOutcome: outcome,
      });
    } catch (err) {
      return this.emit({
        ok: false,
        actionLabel: label,
        revisionHash: this.model.graph.getActiveRevision().revisionHash,
        canUndo: this.transactions.canUndo(),
        canRedo: this.transactions.canRedo(),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Zaregistruje/aktualizuje 5-osou CAM operaci v objektovém modelu a spustí
   * kontrolu kolizí digitálního dvojčete uvnitř Memento transakce.
   */
  commitCamOperationAndCheckCollisions(
    op: FiveAxisCncOperationContract,
    camNodeId?: string,
  ): DispatcherExecutionResult {
    const label = `CAM operace "${op.operationId}" (${op.profileCode}) + kontrola kolizí`;
    try {
      const report = this.transactions.runTransaction(label, () => {
        this.model.upsertCamOperation(op);
        if (camNodeId && this.model.graph.getActiveRevision().nodes[camNodeId]) {
          const cmd = createUpdateNodePayloadCommand(
            camNodeId,
            {
              lastOperationId: op.operationId,
              miterAngleDeg: op.miterAngleDeg,
              compensatedOffsetMm: op.compensatedOffsetMm,
            },
            label,
          );
          const outcome = this.controller.dispatch(cmd);
          if (!outcome.ok) {
            throw new Error(outcome.error ?? 'Selhala synchronizace CAM uzlu.');
          }
        }
        return this.model.runDigitalTwinCollisionCheck();
      });

      return this.emit({
        ok: true,
        actionLabel: label,
        revisionHash: this.model.graph.getActiveRevision().revisionHash,
        canUndo: this.transactions.canUndo(),
        canRedo: this.transactions.canRedo(),
        collisionReport: report,
      });
    } catch (err) {
      return this.emit({
        ok: false,
        actionLabel: label,
        revisionHash: this.model.graph.getActiveRevision().revisionHash,
        canUndo: this.transactions.canUndo(),
        canRedo: this.transactions.canRedo(),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  undo(): DispatcherExecutionResult | null {
    const restored = this.transactions.undo();
    if (!restored) return null;
    return this.emit({
      ok: true,
      actionLabel: `Zpět: ${restored.label_cs}`,
      revisionHash: this.model.graph.getActiveRevision().revisionHash,
      canUndo: this.transactions.canUndo(),
      canRedo: this.transactions.canRedo(),
    });
  }

  redo(): DispatcherExecutionResult | null {
    const restored = this.transactions.redo();
    if (!restored) return null;
    return this.emit({
      ok: true,
      actionLabel: `Vpřed: ${restored.label_cs}`,
      revisionHash: this.model.graph.getActiveRevision().revisionHash,
      canUndo: this.transactions.canUndo(),
      canRedo: this.transactions.canRedo(),
      collisionReport: this.model.getState().lastCollisionReport,
    });
  }
}
