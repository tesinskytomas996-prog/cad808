import {
  getDescendants,
  UnifiedDependencyGraph,
  type DagNode,
  type GraphRevisionSnapshot,
} from './state/dependencyGraph';

/**
 * Příkazová propojovací vrstva oddělující vizuální UI rozhraní od přímé
 * manipulace s acyklickým grafem závislostí (DAG). Každá interaktivní akce
 * z tlačítka či formuláře je zabalena do příkazového objektu s plnou podporou
 * Undo / Redo a atomického rollbacku při chybě validace nebo vzniku cyklu.
 */

export interface UiGraphCommand {
  readonly id: string;
  readonly label: string;
  readonly targetNodeId: string;
  readonly createdAtIso: string;
  apply(graph: UnifiedDependencyGraph): {
    readonly affectedNodeIds: readonly string[];
    readonly revisionHash: string;
  };
  revert(graph: UnifiedDependencyGraph, previousRevisionHash: string): GraphRevisionSnapshot;
}

export interface CommandDispatchOutcome {
  readonly ok: boolean;
  readonly commandId: string;
  readonly label: string;
  readonly revisionHash: string;
  readonly affectedNodeIds: readonly string[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly error?: string;
}

interface CommandHistoryRecord {
  readonly command: UiGraphCommand;
  readonly beforeRevisionHash: string;
  readonly afterRevisionHash: string;
}

let seqCounter = 0;
function nextCommandId(prefix: string): string {
  seqCounter += 1;
  return `${prefix}_${seqCounter}`;
}

/**
 * Vytvoří příkazový objekt pro aktualizaci payloadu uzlu (bez přímé mutace z UI).
 */
export function createUpdateNodePayloadCommand(
  nodeId: string,
  payloadPatch: Readonly<Record<string, unknown>>,
  label: string,
): UiGraphCommand {
  return {
    id: nextCommandId('cmd_update'),
    label,
    targetNodeId: nodeId,
    createdAtIso: new Date().toISOString(),
    apply(graph) {
      const currentRev = graph.getActiveRevision();
      const target = currentRev.nodes[nodeId];
      if (!target) {
        throw new Error(`Cílový uzel "${nodeId}" v acyklickém grafu neexistuje.`);
      }
      const nextNode: DagNode = {
        ...target,
        payload: { ...target.payload, ...payloadPatch },
      };
      const { revision, staledNodeIds } = graph.updateNode(nextNode, label);
      return {
        affectedNodeIds: [nodeId, ...staledNodeIds],
        revisionHash: revision.revisionHash,
      };
    },
    revert(graph, previousRevisionHash) {
      return graph.checkoutRevision(previousRevisionHash);
    },
  };
}

/**
 * Vytvoří příkazový objekt pro přepnutí příznaku `approximate` na uzlu a jeho potomcích.
 */
export function createToggleApproximateCommand(
  nodeId: string,
  approximate: boolean,
): UiGraphCommand {
  return {
    id: nextCommandId('cmd_approx'),
    label: approximate
      ? `Označit "${nodeId}" jako přibližný (approximate)`
      : `Označit "${nodeId}" jako přesnou geometrii`,
    targetNodeId: nodeId,
    createdAtIso: new Date().toISOString(),
    apply(graph) {
      const currentRev = graph.getActiveRevision();
      const target = currentRev.nodes[nodeId];
      if (!target) {
        throw new Error(`Cílový uzel "${nodeId}" v acyklickém grafu neexistuje.`);
      }
      const { revision, staledNodeIds } = graph.updateNode(
        { ...target, approximate },
        `Přepnutí approximate=${String(approximate)} (${nodeId})`,
      );
      return {
        affectedNodeIds: [nodeId, ...staledNodeIds],
        revisionHash: revision.revisionHash,
      };
    },
    revert(graph, previousRevisionHash) {
      return graph.checkoutRevision(previousRevisionHash);
    },
  };
}

/**
 * Vytvoří příkazový objekt pro přidání nebo přepojení hrany závislosti v DAG.
 */
export function createAddDependencyEdgeCommand(
  targetNodeId: string,
  dependsOnId: string,
  label?: string,
): UiGraphCommand {
  return {
    id: nextCommandId('cmd_edge'),
    label: label ?? `Přidat vazbu ${dependsOnId} → ${targetNodeId}`,
    targetNodeId,
    createdAtIso: new Date().toISOString(),
    apply(graph) {
      const currentRev = graph.getActiveRevision();
      const target = currentRev.nodes[targetNodeId];
      if (!target) {
        throw new Error(`Uzel "${targetNodeId}" neexistuje.`);
      }
      if (target.dependsOn.includes(dependsOnId)) {
        const descendants = getDescendants(currentRev.nodes, targetNodeId);
        return {
          affectedNodeIds: [targetNodeId, ...descendants],
          revisionHash: currentRev.revisionHash,
        };
      }
      const { revision, staledNodeIds } = graph.updateNode(
        { ...target, dependsOn: [...target.dependsOn, dependsOnId] },
        label ?? `Vazba ${dependsOnId} → ${targetNodeId}`,
      );
      return {
        affectedNodeIds: [targetNodeId, ...staledNodeIds],
        revisionHash: revision.revisionHash,
      };
    },
    revert(graph, previousRevisionHash) {
      return graph.checkoutRevision(previousRevisionHash);
    },
  };
}

/**
 * Kontrolér zprostředkující veškeré interaktivní akce UI tlačítek na příkazy pro DAG.
 */
export class UiCommandController {
  readonly graph: UnifiedDependencyGraph;
  private readonly undoStack: CommandHistoryRecord[] = [];
  private readonly redoStack: CommandHistoryRecord[] = [];
  private readonly listeners = new Set<(outcome: CommandDispatchOutcome) => void>();
  private readonly maxHistory: number;

  constructor(graph: UnifiedDependencyGraph, maxHistory = 100) {
    this.graph = graph;
    this.maxHistory = Math.max(10, maxHistory);
  }

  subscribe(listener: (outcome: CommandDispatchOutcome) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispatch(command: UiGraphCommand): CommandDispatchOutcome {
    const beforeHash = this.graph.getActiveRevision().revisionHash;

    try {
      const applied = command.apply(this.graph);
      this.undoStack.push({
        command,
        beforeRevisionHash: beforeHash,
        afterRevisionHash: applied.revisionHash,
      });
      if (this.undoStack.length > this.maxHistory) {
        this.undoStack.shift();
      }
      this.redoStack.length = 0;

      const outcome: CommandDispatchOutcome = {
        ok: true,
        commandId: command.id,
        label: command.label,
        revisionHash: applied.revisionHash,
        affectedNodeIds: applied.affectedNodeIds,
        canUndo: this.undoStack.length > 0,
        canRedo: this.redoStack.length > 0,
      };
      this.emit(outcome);
      return outcome;
    } catch (err) {
      // Atomický návrat k revizi před selhavším příkazem
      this.graph.checkoutRevision(beforeHash);
      const outcome: CommandDispatchOutcome = {
        ok: false,
        commandId: command.id,
        label: command.label,
        revisionHash: beforeHash,
        affectedNodeIds: [],
        canUndo: this.undoStack.length > 0,
        canRedo: this.redoStack.length > 0,
        error: err instanceof Error ? err.message : String(err),
      };
      this.emit(outcome);
      return outcome;
    }
  }

  undo(): CommandDispatchOutcome | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    const rev = entry.command.revert(this.graph, entry.beforeRevisionHash);
    this.redoStack.push(entry);
    const outcome: CommandDispatchOutcome = {
      ok: true,
      commandId: entry.command.id,
      label: `Zpět: ${entry.command.label}`,
      revisionHash: rev.revisionHash,
      affectedNodeIds: [entry.command.targetNodeId],
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    };
    this.emit(outcome);
    return outcome;
  }

  redo(): CommandDispatchOutcome | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    const rev = this.graph.checkoutRevision(entry.afterRevisionHash);
    this.undoStack.push(entry);
    const outcome: CommandDispatchOutcome = {
      ok: true,
      commandId: entry.command.id,
      label: `Vpřed: ${entry.command.label}`,
      revisionHash: rev.revisionHash,
      affectedNodeIds: [entry.command.targetNodeId],
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    };
    this.emit(outcome);
    return outcome;
  }

  getHistorySummary(): {
    readonly undoCount: number;
    readonly redoCount: number;
    readonly canUndo: boolean;
    readonly canRedo: boolean;
    readonly lastCommandLabel?: string;
  } {
    const last = this.undoStack[this.undoStack.length - 1];
    return {
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      lastCommandLabel: last?.command.label,
    };
  }

  private emit(outcome: CommandDispatchOutcome): void {
    for (const listener of this.listeners) {
      listener(outcome);
    }
  }
}
