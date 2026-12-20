import {
  mat4RotationEuler,
  mat4Translation,
  multiplyMat4,
  transformToMat4,
  type Mat4,
} from '../extensions/assembly/kinematics';
import {
  SceneObjectModel,
  TransactionManager,
  type BrepBodyRecord,
  type SceneGraphMemento,
} from './sceneTransactionSystem';
import {
  assertAcyclicGraph,
  type DagNode,
  type GraphRevisionSnapshot,
} from './state/dependencyGraph';

/**
 * 1. Rozhraní příkazového objektu a transakční fronty pro úpravu topologie a parametrů.
 * Každý povel projde validací integrity grafu i modelu ještě před potvrzením a ukládá
 * Memento checkpoint pro spolehlivé vrácení změn (Undo/Redo).
 */

export interface TopologyCommandValidationResult {
  readonly valid: boolean;
  readonly reason_cs?: string;
}

export interface ITopologyCommand<TResult = unknown> {
  readonly commandId: string;
  readonly kind: 'topology_edit' | 'geometry_op' | 'parametric_edit' | 'pattern_array';
  readonly label_cs: string;
  readonly targetNodeIds: readonly string[];
  validate(model: SceneObjectModel): TopologyCommandValidationResult;
  execute(model: SceneObjectModel): TResult;
}

export interface QueuedTransactionRecord {
  readonly queueEntryId: string;
  readonly commandId: string;
  readonly label_cs: string;
  readonly status: 'queued' | 'committed' | 'rejected_validation' | 'rolled_back';
  readonly revisionHashAfter?: string;
  readonly error_cs?: string;
}

/**
 * Atomický správce transakcí a fronty povelů pro úpravu topologie B-rep/DAGu,
 * parametrických vazeb a asociativních modelovacích operací.
 */
export class AtomicTopologyTransactionQueue {
  readonly model: SceneObjectModel;
  readonly transactions: TransactionManager;
  private readonly pendingQueue: ITopologyCommand[] = [];
  private readonly auditLog: QueuedTransactionRecord[] = [];
  private seq = 0;

  constructor(model: SceneObjectModel) {
    this.model = model;
    this.transactions = new TransactionManager(model);
  }

  enqueue(command: ITopologyCommand): string {
    this.seq += 1;
    const queueEntryId = `TXQ-${String(this.seq).padStart(4, '0')}`;
    this.pendingQueue.push(command);
    return queueEntryId;
  }

  getPendingCount(): number {
    return this.pendingQueue.length;
  }

  getAuditLog(): readonly QueuedTransactionRecord[] {
    return [...this.auditLog];
  }

  /**
   * Atomicky zpracuje všechny zařazené povely ve frontě:
   * každý povel projde validací integrity (`validate` + `assertAcyclicGraph`)
   * uvnitř Memento transakce; selhání automaticky vrátí předchozí platný stav.
   */
  flushQueue(): readonly QueuedTransactionRecord[] {
    const processed: QueuedTransactionRecord[] = [];
    while (this.pendingQueue.length > 0) {
      const cmd = this.pendingQueue.shift()!;
      const entryId = `TXQ-RUN-${Date.now() % 100000}-${cmd.commandId}`;

      const validation = cmd.validate(this.model);
      if (!validation.valid) {
        const rec: QueuedTransactionRecord = {
          queueEntryId: entryId,
          commandId: cmd.commandId,
          label_cs: cmd.label_cs,
          status: 'rejected_validation',
          error_cs: validation.reason_cs ?? 'Povel neprošel validací integrity.',
        };
        this.auditLog.push(rec);
        processed.push(rec);
        continue;
      }

      try {
        this.transactions.runTransaction(cmd.label_cs, () => {
          cmd.execute(this.model);
          assertAcyclicGraph(this.model.graph.getActiveRevision().nodes);
        });
        const rec: QueuedTransactionRecord = {
          queueEntryId: entryId,
          commandId: cmd.commandId,
          label_cs: cmd.label_cs,
          status: 'committed',
          revisionHashAfter: this.model.graph.getActiveRevision().revisionHash,
        };
        this.auditLog.push(rec);
        processed.push(rec);
      } catch (err) {
        const rec: QueuedTransactionRecord = {
          queueEntryId: entryId,
          commandId: cmd.commandId,
          label_cs: cmd.label_cs,
          status: 'rolled_back',
          error_cs: err instanceof Error ? err.message : String(err),
        };
        this.auditLog.push(rec);
        processed.push(rec);
      }
    }
    return processed;
  }

  /**
   * Pohodlné atomické provedení jednoho povelu přes frontu.
   */
  executeAtomic(command: ITopologyCommand): QueuedTransactionRecord {
    this.enqueue(command);
    const results = this.flushQueue();
    return results[results.length - 1]!;
  }

  undo(): SceneGraphMemento | null {
    return this.transactions.undo();
  }

  redo(): SceneGraphMemento | null {
    return this.transactions.redo();
  }
}

/**
 * 2. Modul pro asociativní pole (`AssociativePatternArray`), které rekurzivně
 * množí transformace geometrie v grafu při zachování lokálních offsetů a vazeb
 * na rodičovský uzel.
 */

export interface AssociativePatternDefinition {
  readonly patternId: string;
  readonly parentNodeId: string;
  readonly baseProfileBody: BrepBodyRecord;
  readonly mode: 'linear_1d' | 'linear_2d' | 'polar';
  readonly countX: number;
  readonly countY?: number;
  readonly stepXMm: number;
  readonly stepYMm?: number;
  readonly polarStepAngleDeg?: number;
  readonly polarRadiusMm?: number;
  readonly localOffsetMm: readonly [number, number, number];
  readonly localRotationDeg: readonly [number, number, number];
  readonly nestedChildPattern?: AssociativePatternDefinition;
}

export interface AssociativePatternInstanceNode {
  readonly instanceId: string;
  readonly dagNodeId: string;
  readonly parentNodeId: string;
  readonly indices: readonly [number, number];
  readonly worldMatrix4x4: Mat4;
  readonly worldOriginMm: readonly [number, number, number];
  readonly depth: number;
}

export interface AssociativePatternExpansionResult {
  readonly patternId: string;
  readonly instances: readonly AssociativePatternInstanceNode[];
  readonly createdDagNodes: readonly DagNode[];
  readonly activeRevision: GraphRevisionSnapshot;
}

function expandPatternRecursive(
  def: AssociativePatternDefinition,
  parentWorldMat: Mat4,
  parentDagId: string,
  depth: number,
  outInstances: AssociativePatternInstanceNode[],
  outNodes: DagNode[],
): void {
  const rows = def.mode === 'linear_2d' ? Math.max(1, def.countY ?? 1) : 1;
  const cols = Math.max(1, def.countX);

  const localBaseMat = transformToMat4({
    position: [...def.localOffsetMm],
    rotationDeg: [...def.localRotationDeg],
  });

  for (let iy = 0; iy < rows; iy += 1) {
    for (let ix = 0; ix < cols; ix += 1) {
      let stepMat: Mat4;
      if (def.mode === 'polar') {
        const angleDeg = (def.polarStepAngleDeg ?? 30) * ix;
        const r = def.polarRadiusMm ?? def.stepXMm;
        const rad = (angleDeg * Math.PI) / 180;
        stepMat = multiplyMat4(
          mat4Translation(r * Math.cos(rad), r * Math.sin(rad), 0),
          mat4RotationEuler(0, 0, angleDeg),
        );
      } else {
        stepMat = mat4Translation(ix * def.stepXMm, iy * (def.stepYMm ?? 0), 0);
      }

      // M_world = M_parent * M_step * M_localOffset (zachovává lokální offset i vazbu na rodiče)
      const worldMatrix = multiplyMat4(parentWorldMat, multiplyMat4(stepMat, localBaseMat));
      const worldOriginMm: readonly [number, number, number] = [
        Math.round((worldMatrix[3] ?? 0) * 1000) / 1000,
        Math.round((worldMatrix[7] ?? 0) * 1000) / 1000,
        Math.round((worldMatrix[11] ?? 0) * 1000) / 1000,
      ];

      const parentPrefix =
        depth === 0 ? '' : `${parentDagId.replace(/^pattern:/, '')}/`;
      const instanceId = `${parentPrefix}${def.patternId}[${ix},${iy}]@d${depth}`;
      const dagNodeId = `pattern:${instanceId}`;

      outInstances.push({
        instanceId,
        dagNodeId,
        parentNodeId: parentDagId,
        indices: [ix, iy],
        worldMatrix4x4: worldMatrix,
        worldOriginMm,
        depth,
      });

      outNodes.push({
        id: dagNodeId,
        kind: 'feature',
        label: `Pole ${def.baseProfileBody.profileCode} [${ix},${iy}]`,
        dependsOn: [parentDagId],
        payload: {
          patternId: def.patternId,
          profileCode: def.baseProfileBody.profileCode,
          indices: [ix, iy],
          worldOriginMm,
          depth,
        },
        approximate: def.baseProfileBody.approximate,
        provenance: { engineVersion: 'assoc-pattern-1.0' },
      });

      if (def.nestedChildPattern) {
        expandPatternRecursive(
          def.nestedChildPattern,
          worldMatrix,
          dagNodeId,
          depth + 1,
          outInstances,
          outNodes,
        );
      }
    }
  }
}

/**
 * Vyhodnotí rekurzivní asociativní pole a atomicky jej zapíše do DAG grafu i scény.
 */
export function buildAssociativePatternCommand(
  def: AssociativePatternDefinition,
  parentRootTransform: {
    readonly position: readonly [number, number, number];
    readonly rotationDeg: readonly [number, number, number];
  } = { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
): ITopologyCommand<AssociativePatternExpansionResult> {
  return {
    commandId: `cmd-pattern-${def.patternId}`,
    kind: 'pattern_array',
    label_cs: `Asociativní pole ${def.patternId} (${def.countX}×${def.countY ?? 1})`,
    targetNodeIds: [def.parentNodeId],
    validate: (model) => {
      const nodes = model.graph.getActiveRevision().nodes;
      if (!nodes[def.parentNodeId]) {
        return {
          valid: false,
          reason_cs: `Rodičovský uzel "${def.parentNodeId}" v grafu neexistuje.`,
        };
      }
      if (def.countX < 1 || (def.countY !== undefined && def.countY < 1)) {
        return {
          valid: false,
          reason_cs: 'Počet prvků asociativního pole musí být >= 1.',
        };
      }
      return { valid: true };
    },
    execute: (model) => {
      const parentMat = transformToMat4({
        position: [...parentRootTransform.position],
        rotationDeg: [...parentRootTransform.rotationDeg],
      });
      const instances: AssociativePatternInstanceNode[] = [];
      const createdDagNodes: DagNode[] = [];

      expandPatternRecursive(
        def,
        parentMat,
        def.parentNodeId,
        0,
        instances,
        createdDagNodes,
      );

      for (const n of createdDagNodes) {
        model.graph.updateNode(n, `Asociativní pole ${n.id}`);
      }
      for (const inst of instances) {
        const b = def.baseProfileBody;
        const [ox, oy, oz] = inst.worldOriginMm;
        model.upsertBrepBody({
          ...b,
          bodyId: inst.instanceId,
          label: `${b.label} ${inst.indices.join('×')}`,
          aabb: {
            min: [ox, oy, oz],
            max: [
              ox + b.dimensionsMm[0],
              oy + b.dimensionsMm[1],
              oz + b.dimensionsMm[2],
            ],
          },
        });
      }

      return {
        patternId: def.patternId,
        instances,
        createdDagNodes,
        activeRevision: model.graph.getActiveRevision(),
      };
    },
  };
}
