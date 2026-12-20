import {
  getDescendants,
  topologicalOrder,
  UnifiedDependencyGraph,
  type DagNode,
} from './state/dependencyGraph';
import {
  UserParametersEngine,
  type UserParameterDef,
  type UserParameterEvalResult,
} from './userParametersEngine';

/**
 * Reaktivní most propojující UI panely, engine uživatelských parametrů,
 * stavový manažer (graf závislostí) a událostmi řízený výstup pro subscribery.
 *
 * Tok dat:
 *   UI ovládací prvek
 *     → `ReactiveStateBridge.updateParameter()`
 *     → `UserParametersEngine` (bezpečné vyhodnocení výrazů a geometrických pravidel)
 *     → `UnifiedDependencyGraph` (označí POUZE tranzitivní potomky jako `dirty/stale`)
 *     → `recomputeDirty()` (přepočítá POUZE zasažené uzly v topologickém pořadí)
 *     → reaktivní subscriber (`subscribeNode` / `subscribeAll`) aktualizuje dotčené UI panely a viewport.
 */

export type ReactiveUiEventKind = 'invalidated' | 'recomputed' | 'validation_error' | 'render_patch';

export interface ReactiveUiEvent {
  readonly kind: ReactiveUiEventKind;
  readonly revisionHash: string;
  readonly nodeIds: readonly string[];
  readonly values: Readonly<Record<string, unknown>>;
  readonly message_cs: string;
  readonly errors?: readonly string[];
}

export type ReactiveNodeComputeFn = (
  node: DagNode,
  dependencyValues: Readonly<Record<string, unknown>>,
  parameterValues: Readonly<Record<string, number>>,
) => unknown;

export type ReactiveUiListener = (event: ReactiveUiEvent) => void;

export interface RecomputeDiffReport {
  readonly recomputedNodeIds: readonly string[];
  readonly skippedCleanNodeIds: readonly string[];
  readonly renderPatchedNodeIds: readonly string[];
  readonly revisionHash: string;
}

export class ReactiveStateBridge {
  readonly graph: UnifiedDependencyGraph;
  readonly paramsEngine: UserParametersEngine;

  private readonly dirtyNodes = new Set<string>();
  private readonly nodeValues = new Map<string, unknown>();
  private readonly computeHandlers = new Map<string, ReactiveNodeComputeFn>();
  private readonly globalListeners = new Set<ReactiveUiListener>();
  private readonly nodeListeners = new Map<string, Set<ReactiveUiListener>>();

  constructor(initialNodes: readonly DagNode[], initialParams: readonly UserParameterDef[] = []) {
    this.graph = new UnifiedDependencyGraph(initialNodes, 'Počáteční reaktivní stav');
    this.paramsEngine = new UserParametersEngine();
    for (const p of initialParams) {
      this.paramsEngine.defineParameter(p);
    }
    for (const n of initialNodes) {
      this.nodeValues.set(n.id, n.payload);
      this.dirtyNodes.add(n.id);
    }
  }

  registerComputeHandler(nodeId: string, fn: ReactiveNodeComputeFn): void {
    this.computeHandlers.set(nodeId, fn);
  }

  subscribeAll(listener: ReactiveUiListener): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  subscribeNode(nodeId: string, listener: ReactiveUiListener): () => void {
    const set = this.nodeListeners.get(nodeId) ?? new Set<ReactiveUiListener>();
    set.add(listener);
    this.nodeListeners.set(nodeId, set);
    return () => {
      set.delete(listener);
    };
  }

  getNodeValue<T = unknown>(nodeId: string): T | undefined {
    return this.nodeValues.get(nodeId) as T | undefined;
  }

  getDirtyNodeIds(): readonly string[] {
    return [...this.dirtyNodes];
  }

  /**
   * Zápis z UI ovládacího prvku do parametrického enginu a grafu závislostí.
   * Označí jako neplatné pouze dotčené uzly (nikoliv celou scénu) a vyvolá událost `invalidated`.
   */
  updateParameterFromUi(
    paramId: string,
    expression: string,
    linkedGraphNodeId?: string,
  ): { readonly paramResult: UserParameterEvalResult; readonly invalidatedNodeIds: readonly string[] } {
    const paramResult = this.paramsEngine.setParameterExpression(paramId, expression);
    if (!paramResult.valid) {
      const errorMsgs = [
        ...paramResult.errors,
        ...paramResult.ruleViolations.map((v) => v.message_cs),
      ];
      this.emit({
        kind: 'validation_error',
        revisionHash: this.graph.getActiveRevision().revisionHash,
        nodeIds: linkedGraphNodeId ? [linkedGraphNodeId] : [],
        values: paramResult.values,
        message_cs: `Validace parametru "${paramId}" selhala.`,
        errors: errorMsgs,
      });
      return { paramResult, invalidatedNodeIds: [] };
    }

    const targetNodeId = linkedGraphNodeId ?? paramId;
    const rev = this.graph.getActiveRevision();
    const targetNode = rev.nodes[targetNodeId];
    if (!targetNode) {
      return { paramResult, invalidatedNodeIds: [] };
    }

    const updatedNode: DagNode = {
      ...targetNode,
      payload: {
        ...targetNode.payload,
        [paramId]: paramResult.values[paramId],
      },
    };
    this.graph.updateNode(updatedNode, `UI změna parametru ${paramId}`);

    const afterRev = this.graph.getActiveRevision();
    const descendants = getDescendants(afterRev.nodes, targetNodeId);
    const invalidated = [targetNodeId, ...descendants];
    for (const id of invalidated) {
      this.dirtyNodes.add(id);
    }

    this.emit({
      kind: 'invalidated',
      revisionHash: afterRev.revisionHash,
      nodeIds: invalidated,
      values: paramResult.values,
      message_cs: `Změna "${paramId}" označila ${invalidated.length} uzlů k selektivnímu přepočtu.`,
    });

    return { paramResult, invalidatedNodeIds: invalidated };
  }

  /**
   * Přímá změna hodnoty uzlu z UI kontroléru (např. volba materiálu nebo komponenty).
   */
  updateGraphNodeFromUi(nodeId: string, payloadPatch: Readonly<Record<string, unknown>>): readonly string[] {
    const rev = this.graph.getActiveRevision();
    const node = rev.nodes[nodeId];
    if (!node) return [];

    this.graph.updateNode(
      { ...node, payload: { ...node.payload, ...payloadPatch } },
      `UI změna uzlu ${nodeId}`,
    );

    const afterRev = this.graph.getActiveRevision();
    const invalidated = [nodeId, ...getDescendants(afterRev.nodes, nodeId)];
    for (const id of invalidated) {
      this.dirtyNodes.add(id);
    }

    this.emit({
      kind: 'invalidated',
      revisionHash: afterRev.revisionHash,
      nodeIds: invalidated,
      values: { [nodeId]: payloadPatch },
      message_cs: `Uzel "${nodeId}" změněn — neplatných potomků: ${invalidated.length - 1}.`,
    });

    return invalidated;
  }

  /**
   * Přepočítá POUZE špinavé (dirty) uzly v topologickém pořadí, čisté větve
   * přeskočí a okamžitě odešle výstupy reaktivním UI subscriberům.
   */
  recomputeDirty(): RecomputeDiffReport {
    const rev = this.graph.getActiveRevision();
    const order = topologicalOrder(rev.nodes);
    const paramValues = this.paramsEngine.evaluate().values;

    const recomputedNodeIds: string[] = [];
    const skippedCleanNodeIds: string[] = [];
    const patchValues: Record<string, unknown> = {};

    for (const nodeId of order) {
      if (!this.dirtyNodes.has(nodeId)) {
        skippedCleanNodeIds.push(nodeId);
        continue;
      }

      const node = rev.nodes[nodeId]!;
      const depVals: Record<string, unknown> = {};
      for (const depId of node.dependsOn) {
        depVals[depId] = this.nodeValues.get(depId);
      }

      const handler = this.computeHandlers.get(nodeId);
      const nextVal = handler ? handler(node, depVals, paramValues) : node.payload;
      this.nodeValues.set(nodeId, nextVal);
      patchValues[nodeId] = nextVal;
      recomputedNodeIds.push(nodeId);
      this.dirtyNodes.delete(nodeId);
    }

    if (recomputedNodeIds.length > 0) {
      this.emit({
        kind: 'recomputed',
        revisionHash: rev.revisionHash,
        nodeIds: recomputedNodeIds,
        values: patchValues,
        message_cs: `Přepočítáno ${recomputedNodeIds.length} uzlů (${skippedCleanNodeIds.length} přeskočeno).`,
      });
      this.emit({
        kind: 'render_patch',
        revisionHash: rev.revisionHash,
        nodeIds: recomputedNodeIds,
        values: patchValues,
        message_cs: `Vizuální vrstva aktualizována pro ${recomputedNodeIds.length} dotčených komponent.`,
      });
    }

    return {
      recomputedNodeIds,
      skippedCleanNodeIds,
      renderPatchedNodeIds: recomputedNodeIds,
      revisionHash: rev.revisionHash,
    };
  }

  private emit(event: ReactiveUiEvent): void {
    for (const listener of this.globalListeners) {
      listener(event);
    }
    const notified = new Set<ReactiveUiListener>();
    for (const nodeId of event.nodeIds) {
      const set = this.nodeListeners.get(nodeId);
      if (!set) continue;
      for (const listener of set) {
        if (!notified.has(listener)) {
          notified.add(listener);
          listener(event);
        }
      }
    }
  }
}
