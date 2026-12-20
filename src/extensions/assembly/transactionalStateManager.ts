import type { AssemblyDocument } from './schema';
import type { KinematicChain } from './kinematics';
import type { AttachedHardwareEntry } from './bomSerializer';
import {
  buildAssemblyDag,
  detectDagCycles,
  auditAssemblyConstraints,
  type AssemblyDag,
} from './dependencyAudit';
import { DynamicBvhSpatialIndex } from './bvhSpatialIndex';
import type { BvhItem } from './bvh';
import { AssemblyAsyncJobQueue, type AssemblySceneGraph } from './sceneGraphManager';
import type { ParameterTable } from './parametricSync';

/**
 * Transakční stavový manažer (Assembly Transactional State Manager) s dirty-bit propagací
 * a asynchronní frontou úloh.
 * Zajišťuje atomické operace, audit závislostí, ochranu proti cyklům, okamžitý rollback,
 * plný reset z posledního validního základu a vysokou snímkovou frekvenci (60 FPS) při manipulaci.
 */

export interface AssemblyStateSnapshot {
  readonly assembly: AssemblyDocument;
  readonly chain: KinematicChain;
  readonly parameters: ParameterTable;
  readonly attachedHardware: readonly AttachedHardwareEntry[];
}

export interface TransactionResult {
  readonly success: boolean;
  readonly transactionLabel: string;
  readonly dirtyComponentIds: readonly string[];
  readonly rolledBack: boolean;
  readonly error?: string;
  readonly diagnostics: readonly string[];
}

export interface PendingTransactionRecord {
  readonly id: string;
  readonly label: string;
  readonly baseSnapshot: AssemblyStateSnapshot;
  readonly startedAtIso: string;
}

export interface StateManagerResetOptions {
  /** Pokud true, vymaže také celou Undo historii (výchozí: false — ponechá pouze po poslední validní základ). */
  readonly clearUndoHistory?: boolean;
  /** Volitelný graf scény pro vyčištění příznaků isDirty a topologickou obnovu matic (jinak použije připojený). */
  readonly sceneGraph?: AssemblySceneGraph;
}

export interface StateManagerResetResult {
  readonly success: boolean;
  readonly clearedTransactionCount: number;
  readonly clearedJobCount: number;
  readonly clearedRedoCount: number;
  readonly clearedDirtyComponentIds: readonly string[];
  readonly clearedSceneGraphDirtyCount: number;
  readonly rebuiltSceneGraphNodeCount: number;
  readonly restoredComponentCount: number;
  readonly topologicalOrder: readonly string[];
  readonly baselineSource: 'last-valid-baseline' | 'undo-fallback' | 'initial-baseline';
  readonly bvhDirtyAfterReset: boolean;
  readonly error?: string;
  readonly diagnostics: readonly string[];
}

function isSnapshotValid(snapshot: AssemblyStateSnapshot): boolean {
  const candidateDag = buildAssemblyDag(snapshot.assembly);
  if (detectDagCycles(candidateDag) !== null) {
    return false;
  }
  const audit = auditAssemblyConstraints(snapshot.assembly, snapshot.parameters);
  return audit.valid;
}

function computeDagTopologicalOrder(dag: AssemblyDag): readonly string[] {
  const cycle = detectDagCycles(dag);
  if (cycle) {
    throw new Error(`Cyklická závislost při topologické obnově: ${cycle.join(' → ')}`);
  }

  const visited = new Set<string>();
  const order: string[] = [];

  const visit = (nodeId: string): void => {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const node = dag.nodes[nodeId];
    if (node) {
      for (const depId of node.dependsOn) {
        visit(depId);
      }
    }
    order.push(nodeId);
  };

  for (const id of Object.keys(dag.nodes).sort()) {
    visit(id);
  }
  return order;
}

export class AssemblyTransactionalStateManager {
  private currentSnapshot: AssemblyStateSnapshot;
  private readonly initialBaseline: AssemblyStateSnapshot;
  private lastValidBaseline: AssemblyStateSnapshot;
  private readonly undoStack: AssemblyStateSnapshot[] = [];
  private readonly redoStack: AssemblyStateSnapshot[] = [];
  private readonly maxHistory: number;
  private dag: AssemblyDag;
  private topologicalOrder: readonly string[];
  private readonly bvhIndex = new DynamicBvhSpatialIndex();
  private readonly asyncJobQueue = new AssemblyAsyncJobQueue();
  private readonly dirtyComponents = new Set<string>();
  private readonly incompleteTransactions: PendingTransactionRecord[] = [];
  private activeTransaction: PendingTransactionRecord | null = null;
  private txSequence = 0;
  private sceneGraph: AssemblySceneGraph | null = null;

  constructor(
    initialState: AssemblyStateSnapshot,
    maxHistory = 50,
    sceneGraph?: AssemblySceneGraph,
  ) {
    this.currentSnapshot = initialState;
    this.initialBaseline = initialState;
    this.lastValidBaseline = initialState;
    this.maxHistory = maxHistory;
    this.sceneGraph = sceneGraph ?? null;
    this.dag = buildAssemblyDag(initialState.assembly);
    this.topologicalOrder = detectDagCycles(this.dag)
      ? []
      : computeDagTopologicalOrder(this.dag);
    this.updateBvhIndex();
  }

  getSnapshot(): AssemblyStateSnapshot {
    return this.currentSnapshot;
  }

  getLastValidBaseline(): AssemblyStateSnapshot {
    return this.lastValidBaseline;
  }

  getDag(): AssemblyDag {
    return this.dag;
  }

  getTopologicalOrder(): readonly string[] {
    return this.topologicalOrder;
  }

  getBvhIndex(): DynamicBvhSpatialIndex {
    return this.bvhIndex;
  }

  getAsyncJobQueue(): AssemblyAsyncJobQueue {
    return this.asyncJobQueue;
  }

  attachSceneGraph(sceneGraph: AssemblySceneGraph | null): void {
    this.sceneGraph = sceneGraph;
  }

  getSceneGraph(): AssemblySceneGraph | null {
    return this.sceneGraph;
  }

  getDirtyComponents(): ReadonlySet<string> {
    return this.dirtyComponents;
  }

  clearDirtyBits(): void {
    this.dirtyComponents.clear();
  }

  getPendingTransactionCount(): number {
    return (this.activeTransaction ? 1 : 0) + this.incompleteTransactions.length;
  }

  getActiveTransaction(): PendingTransactionRecord | null {
    return this.activeTransaction;
  }

  /**
   * Zahájí sledovanou transakci. Pokud již běží jiná neuzavřená transakce,
   * zaznamená ji jako neúplnou pro pozdější vyčištění/reset.
   */
  beginTransaction(label: string): PendingTransactionRecord {
    if (this.activeTransaction) {
      this.incompleteTransactions.push(this.activeTransaction);
    }
    this.txSequence += 1;
    const record: PendingTransactionRecord = {
      id: `tx_${this.txSequence}`,
      label,
      baseSnapshot: this.currentSnapshot,
      startedAtIso: new Date().toISOString(),
    };
    this.activeTransaction = record;
    return record;
  }

  /**
   * Ukončí aktivní neúplnou transakci a obnoví její výchozí snímek.
   */
  abortTransaction(): boolean {
    if (!this.activeTransaction) {
      return false;
    }
    const base = this.activeTransaction.baseSnapshot;
    this.activeTransaction = null;
    this.currentSnapshot = base;
    this.dag = buildAssemblyDag(base.assembly);
    this.topologicalOrder = detectDagCycles(this.dag)
      ? []
      : computeDagTopologicalOrder(this.dag);
    this.updateBvhIndex();
    return true;
  }

  /**
   * Explicitně označí aktuální validní stav jako poslední validní základ.
   */
  markCurrentAsValidBaseline(): boolean {
    if (!isSnapshotValid(this.currentSnapshot)) {
      return false;
    }
    this.lastValidBaseline = this.currentSnapshot;
    return true;
  }

  /**
   * Vymaže všechny neúplné/otevřené transakce a vyčistí frontu asynchronních úloh.
   */
  clearIncompleteTransactions(): {
    readonly clearedTransactionCount: number;
    readonly clearedJobCount: number;
    readonly clearedRedoCount: number;
  } {
    const clearedTransactionCount =
      (this.activeTransaction ? 1 : 0) + this.incompleteTransactions.length;
    this.activeTransaction = null;
    this.incompleteTransactions.length = 0;

    const clearedRedoCount = this.redoStack.length;
    this.redoStack.length = 0;

    const clearedJobCount = this.asyncJobQueue.clear();
    return { clearedTransactionCount, clearedJobCount, clearedRedoCount };
  }

  /**
   * Spustí atomickou transakci s validací DAG závislostí a limitů.
   * Při jakékoli chybě provede rollback a zachová předchozí stav.
   */
  commitTransaction(
    label: string,
    transformFn: (current: AssemblyStateSnapshot) => AssemblyStateSnapshot,
  ): TransactionResult {
    const prev = this.currentSnapshot;
    const diagnostics: string[] = [];
    this.txSequence += 1;
    const pending: PendingTransactionRecord = {
      id: `tx_${this.txSequence}`,
      label,
      baseSnapshot: prev,
      startedAtIso: new Date().toISOString(),
    };
    this.activeTransaction = pending;

    try {
      const candidate = transformFn(prev);

      // 1. Audit závislostí a detekce cyklických vazeb v DAG
      const newDag = buildAssemblyDag(candidate.assembly);
      const cycle = detectDagCycles(newDag);
      if (cycle) {
        this.activeTransaction = null;
        diagnostics.push(`Cyklická závislost detekována: ${cycle.join(' → ')}`);
        return {
          success: false,
          transactionLabel: label,
          dirtyComponentIds: [],
          rolledBack: true,
          error: `Cyklická závislost v sestavě (${cycle.join(' → ')}). Transakce vrácena.`,
          diagnostics,
        };
      }

      // 2. Audit geometrických vazeb (minimální délky, limity)
      const audit = auditAssemblyConstraints(candidate.assembly, candidate.parameters);
      if (!audit.valid) {
        this.activeTransaction = null;
        const blocker = audit.issues.find((i) => i.severity === 'error');
        diagnostics.push(blocker?.message_cs ?? 'Porušení geometrických vazeb.');
        return {
          success: false,
          transactionLabel: label,
          dirtyComponentIds: [],
          rolledBack: true,
          error: blocker?.message_cs ?? 'Porušení geometrických vazeb.',
          diagnostics,
        };
      }

      // 3. Detekce ovlivněných komponent (dirty bits)
      const affected = new Set<string>();
      for (const comp of candidate.assembly.components) {
        const prevComp = prev.assembly.components.find((c) => c.id === comp.id);
        if (
          !prevComp ||
          prevComp.lengthMm !== comp.lengthMm ||
          prevComp.transform.position[0] !== comp.transform.position[0] ||
          prevComp.transform.position[1] !== comp.transform.position[1] ||
          prevComp.transform.position[2] !== comp.transform.position[2] ||
          prevComp.transform.rotationDeg[2] !== comp.transform.rotationDeg[2]
        ) {
          affected.add(comp.id);
          this.dirtyComponents.add(comp.id);
        }
      }

      // 4. Potvrzení transakce a uložení do historie Undo i posledního validního základu
      this.undoStack.push(prev);
      if (this.undoStack.length > this.maxHistory) {
        this.undoStack.shift();
      }
      this.redoStack.length = 0; // Nová transakce maže Redo větev

      this.currentSnapshot = candidate;
      this.lastValidBaseline = candidate;
      this.dag = newDag;
      this.topologicalOrder = computeDagTopologicalOrder(newDag);
      this.activeTransaction = null;
      this.updateBvhIndex();

      diagnostics.push(`Transakce "${label}" úspěšně potvrzena. Ovlivněno komponent: ${affected.size}.`);
      return {
        success: true,
        transactionLabel: label,
        dirtyComponentIds: Array.from(affected),
        rolledBack: false,
        diagnostics,
      };
    } catch (err) {
      this.activeTransaction = null;
      const msg = err instanceof Error ? err.message : String(err);
      diagnostics.push(`Výjimka při provádění transakce: ${msg}`);
      return {
        success: false,
        transactionLabel: label,
        dirtyComponentIds: [],
        rolledBack: true,
        error: msg,
        diagnostics,
      };
    }
  }

  /**
   * Kompletní reset stavového manažeru:
   * 1. Vymaže neúplné/otevřené transakce, Redo větev a frontu asynchronních úloh.
   * 2. Vyčistí všechny dirty-bit příznaky v manažeru, připojeném grafu scény i BVH indexu.
   * 3. Obnoví kompletní topologický stav (DAG, topologické pořadí, BVH, matice scény)
   *    z posledního validního základu (při poškození základu hledá nejnovější validní snímek v historii).
   */
  resetStateManager(options: StateManagerResetOptions = {}): StateManagerResetResult {
    const diagnostics: string[] = [];

    // 1. Vymazání neúplných transakcí a fronty úloh
    const { clearedTransactionCount, clearedJobCount, clearedRedoCount } =
      this.clearIncompleteTransactions();
    diagnostics.push(
      `Vymazáno neúplných transakcí: ${clearedTransactionCount}, úloh ve frontě: ${clearedJobCount}, kroků Redo: ${clearedRedoCount}.`,
    );

    // 2. Vyčištění dirty-bit příznaků
    const clearedDirtyComponentIds = Array.from(this.dirtyComponents);
    this.dirtyComponents.clear();
    const targetSceneGraph = options.sceneGraph ?? this.sceneGraph;
    const clearedSceneGraphDirtyCount = targetSceneGraph ? targetSceneGraph.clearDirtyFlags() : 0;
    diagnostics.push(
      `Vyčištěno dirty-bit příznaků komponent: ${clearedDirtyComponentIds.length}, uzlů grafu scény: ${clearedSceneGraphDirtyCount}.`,
    );

    // 3. Výběr a ověření posledního validního základu
    let baseline: AssemblyStateSnapshot | null = null;
    let baselineSource: StateManagerResetResult['baselineSource'] = 'last-valid-baseline';

    if (isSnapshotValid(this.lastValidBaseline)) {
      baseline = this.lastValidBaseline;
      baselineSource = 'last-valid-baseline';
    } else {
      for (let i = this.undoStack.length - 1; i >= 0; i -= 1) {
        const candidate = this.undoStack[i];
        if (candidate && isSnapshotValid(candidate)) {
          baseline = candidate;
          baselineSource = 'undo-fallback';
          diagnostics.push('Poslední základ nebyl validní — použit nejnovější validní snímek z Undo historie.');
          break;
        }
      }
      if (!baseline && isSnapshotValid(this.initialBaseline)) {
        baseline = this.initialBaseline;
        baselineSource = 'initial-baseline';
        diagnostics.push('Obnoven počáteční validní základ sestavy.');
      }
    }

    if (!baseline) {
      const error = 'Nelze obnovit topologický stav: žádný validní základ není k dispozici.';
      diagnostics.push(error);
      return {
        success: false,
        clearedTransactionCount,
        clearedJobCount,
        clearedRedoCount,
        clearedDirtyComponentIds,
        clearedSceneGraphDirtyCount,
        rebuiltSceneGraphNodeCount: 0,
        restoredComponentCount: 0,
        topologicalOrder: [],
        baselineSource,
        bvhDirtyAfterReset: this.bvhIndex.getIsDirty(),
        error,
        diagnostics,
      };
    }

    // 4. Kompletní obnova topologického stavu z validního základu
    this.currentSnapshot = baseline;
    this.lastValidBaseline = baseline;
    if (options.clearUndoHistory) {
      this.undoStack.length = 0;
    }

    this.dag = buildAssemblyDag(baseline.assembly);
    this.topologicalOrder = computeDagTopologicalOrder(this.dag);
    this.updateBvhIndex();
    this.bvhIndex.clearDirty();

    const rebuiltSceneGraphNodeCount = targetSceneGraph
      ? targetSceneGraph.rebuildTopologyFromRoot()
      : 0;

    diagnostics.push(
      `Topologický stav obnoven (${baselineSource}): ${baseline.assembly.components.length} komponent, ${this.topologicalOrder.length} uzlů DAG.`,
    );

    return {
      success: true,
      clearedTransactionCount,
      clearedJobCount,
      clearedRedoCount,
      clearedDirtyComponentIds,
      clearedSceneGraphDirtyCount,
      rebuiltSceneGraphNodeCount,
      restoredComponentCount: baseline.assembly.components.length,
      topologicalOrder: this.topologicalOrder,
      baselineSource,
      bvhDirtyAfterReset: this.bvhIndex.getIsDirty(),
      diagnostics,
    };
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;

    this.redoStack.push(this.currentSnapshot);
    this.currentSnapshot = prev;
    this.dag = buildAssemblyDag(prev.assembly);
    this.topologicalOrder = detectDagCycles(this.dag)
      ? []
      : computeDagTopologicalOrder(this.dag);
    this.updateBvhIndex();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;

    this.undoStack.push(this.currentSnapshot);
    this.currentSnapshot = next;
    this.dag = buildAssemblyDag(next.assembly);
    this.topologicalOrder = detectDagCycles(this.dag)
      ? []
      : computeDagTopologicalOrder(this.dag);
    this.updateBvhIndex();
    return true;
  }

  private updateBvhIndex(): void {
    const items: BvhItem[] = this.currentSnapshot.assembly.components.map((comp) => {
      const p = comp.transform.position;
      const w = comp.sectionWidthMm;
      const h = comp.sectionHeightMm;
      const len = comp.lengthMm;
      return {
        id: comp.id,
        aabb: {
          min: [p[0] - w * 0.5, p[1] - h * 0.5, p[2] - len * 0.5],
          max: [p[0] + w * 0.5, p[1] + h * 0.5, p[2] + len * 0.5],
        },
      };
    });
    this.bvhIndex.replaceAll(items);
  }
}
