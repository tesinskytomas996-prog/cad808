import { computeRevisionHash } from '../workspaceSchemas';

/**
 * Sjednocený orientovaný acyklický graf závislostí (DAG) s neměnnými revizemi a verzovanou cache (KROK 13).
 *
 * Pravidla:
 * - Uzly: `feature`, `parameter`, `source` (soubor + hash), `setup`, `result`.
 * - Hrany: `dependsOn` (orientované "závisí na"). Detekce cyklů s jasnou českou chybou.
 * - Revize jsou neměnné obsahově adresované snímky (hash).
 * - Výsledky jsou uloženy pod klíčem `{ revisionHash, setupId, engineVersion, paramsHash }` a nikdy se nepřepisují.
 * - Návrat k dřívější revizi obnoví stav i cache (nebo označí výsledek jako `'uncomputed'`).
 * - Větvení (varianty) uchovává kompletní historii.
 * - Změna uzlu zastará pouze jeho tranzitivní potomky.
 * - `approximate` a `provenance` se šíří po hranách grafu.
 */

export type DagNodeKind = 'feature' | 'parameter' | 'source' | 'setup' | 'result';
export type DerivedNodeStatus = 'uncomputed' | 'current' | 'stale' | 'running' | 'cancelled' | 'error';

export interface DagNodeProvenance {
  readonly sourceName?: string;
  readonly sourceHash?: string;
  readonly engineVersion?: string;
  readonly paramsHash?: string;
}

export interface DagNode {
  readonly id: string;
  readonly kind: DagNodeKind;
  readonly label: string;
  readonly dependsOn: readonly string[];
  readonly payload: Readonly<Record<string, unknown>>;
  readonly approximate: boolean;
  readonly provenance: DagNodeProvenance;
}

export interface DerivedCacheKey {
  readonly revisionHash: string;
  readonly setupId: string;
  readonly engineVersion: string;
  readonly paramsHash: string;
}

export function serializeDerivedCacheKey(key: DerivedCacheKey): string {
  return `${key.revisionHash}|${key.setupId}|${key.engineVersion}|${key.paramsHash}`;
}

export interface DerivedResultEntry<T = unknown> {
  readonly key: DerivedCacheKey;
  readonly nodeId: string;
  readonly value: T;
  readonly effectiveApproximate: boolean;
  readonly createdAtIso: string;
}

export interface GraphRevisionSnapshot {
  readonly revisionHash: string;
  readonly parentRevisionHash: string | null;
  readonly branchName: string;
  readonly label: string;
  readonly nodes: Readonly<Record<string, DagNode>>;
  readonly nodeStatuses: Readonly<Record<string, DerivedNodeStatus>>;
  readonly effectiveApproximateByNode: Readonly<Record<string, boolean>>;
  readonly createdAtIso: string;
}

export interface DependencyGraphResetResult {
  readonly revision: GraphRevisionSnapshot;
  readonly abortedActiveRecalculation: boolean;
  readonly clearedTransactionCount: number;
  readonly clearedDirtyNodeIds: readonly string[];
  readonly topologicalOrder: readonly string[];
  readonly diagnostics: readonly string[];
}

/**
 * Zkontroluje, že graf neobsahuje cyklus; při nalezení cyklu vyhodí srozumitelnou českou chybu.
 */
export function assertAcyclicGraph(nodes: Readonly<Record<string, DagNode>>): void {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const visit = (id: string) => {
    if (visiting.has(id)) {
      const startIdx = stack.indexOf(id);
      const cycle = [...stack.slice(Math.max(0, startIdx)), id].join(' → ');
      throw new Error(`Detekován cyklus v grafu závislostí: ${cycle}`);
    }
    if (visited.has(id)) return;
    visiting.add(id);
    stack.push(id);

    const node = nodes[id];
    if (node) {
      for (const depId of node.dependsOn) {
        if (!nodes[depId]) {
          throw new Error(`Uzel "${id}" odkazuje na neexistující závislost "${depId}".`);
        }
        visit(depId);
      }
    }

    stack.pop();
    visiting.delete(id);
    visited.add(id);
  };

  for (const id of Object.keys(nodes)) {
    visit(id);
  }
}

/**
 * Vrátí všechny tranzitivní potomky daného uzlu (uzly, které přímo či nepřímo závisí na `rootId`).
 */
export function getDescendants(
  nodes: Readonly<Record<string, DagNode>>,
  rootId: string,
): Set<string> {
  const children = new Map<string, string[]>();
  for (const node of Object.values(nodes)) {
    for (const depId of node.dependsOn) {
      const arr = children.get(depId) ?? [];
      arr.push(node.id);
      children.set(depId, arr);
    }
  }

  const descendants = new Set<string>();
  const queue = [...(children.get(rootId) ?? [])];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (descendants.has(cur)) continue;
    descendants.add(cur);
    for (const next of children.get(cur) ?? []) {
      if (!descendants.has(next)) queue.push(next);
    }
  }
  return descendants;
}

/**
 * Topologické pořadí uzlů (nejprve předci, poté potomci).
 */
export function topologicalOrder(
  nodes: Readonly<Record<string, DagNode>>,
): readonly string[] {
  assertAcyclicGraph(nodes);
  const visited = new Set<string>();
  const order: string[] = [];

  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = nodes[id];
    if (node) {
      for (const depId of node.dependsOn) {
        visit(depId);
      }
    }
    order.push(id);
  };

  for (const id of Object.keys(nodes)) {
    visit(id);
  }
  return order;
}

/**
 * Spočítá šíření `approximate` napříč celým grafem.
 * Uzel je efektivně přibližný, pokud je sám `approximate` NEBO některý z jeho předků je efektivně přibližný.
 */
export function propagateApproximateFlags(
  nodes: Readonly<Record<string, DagNode>>,
): Readonly<Record<string, boolean>> {
  const order = topologicalOrder(nodes);
  const effective: Record<string, boolean> = {};
  for (const id of order) {
    const node = nodes[id]!;
    effective[id] =
      node.approximate || node.dependsOn.some((depId) => Boolean(effective[depId]));
  }
  return effective;
}

function hashNodes(nodes: Readonly<Record<string, DagNode>>): string {
  const normalized = Object.keys(nodes)
    .sort()
    .map((id) => {
      const n = nodes[id]!;
      return {
        id: n.id,
        kind: n.kind,
        dependsOn: [...n.dependsOn].sort(),
        payload: n.payload,
        approximate: n.approximate,
        provenance: n.provenance,
      };
    });
  return computeRevisionHash(normalized);
}

/**
 * Správce sjednoceného grafu závislostí s neměnnými revizemi, větvením a líným přepočtem.
 */
export class UnifiedDependencyGraph {
  private readonly revisions = new Map<string, GraphRevisionSnapshot>();
  private readonly resultCache = new Map<string, DerivedResultEntry<unknown>>();
  private activeRevisionHash: string;
  private lastValidBaselineHash: string;
  private activeBranch = 'main';
  private activeRecalcAbort: AbortController | null = null;
  private readonly pendingTransactions = new Set<string>();
  private txSeq = 0;
  private resetGeneration = 0;

  constructor(initialNodes: readonly DagNode[], initialLabel = 'Počáteční revize') {
    const nodeMap: Record<string, DagNode> = {};
    for (const n of initialNodes) {
      nodeMap[n.id] = n;
    }
    assertAcyclicGraph(nodeMap);
    const effective = propagateApproximateFlags(nodeMap);
    const statuses: Record<string, DerivedNodeStatus> = {};
    for (const n of initialNodes) {
      statuses[n.id] = n.kind === 'result' ? 'uncomputed' : 'current';
    }
    const revHash = hashNodes(nodeMap);
    const snap: GraphRevisionSnapshot = {
      revisionHash: revHash,
      parentRevisionHash: null,
      branchName: this.activeBranch,
      label: initialLabel,
      nodes: nodeMap,
      nodeStatuses: statuses,
      effectiveApproximateByNode: effective,
      createdAtIso: new Date().toISOString(),
    };
    this.revisions.set(revHash, snap);
    this.activeRevisionHash = revHash;
    this.lastValidBaselineHash = revHash;
  }

  getLastValidBaselineHash(): string {
    return this.lastValidBaselineHash;
  }

  getPendingTransactionCount(): number {
    return this.pendingTransactions.size + (this.activeRecalcAbort ? 1 : 0);
  }

  getActiveRevision(): GraphRevisionSnapshot {
    return this.revisions.get(this.activeRevisionHash)!;
  }

  getRevision(hash: string): GraphRevisionSnapshot | undefined {
    return this.revisions.get(hash);
  }

  listRevisions(): readonly GraphRevisionSnapshot[] {
    return [...this.revisions.values()];
  }

  getActiveBranch(): string {
    return this.activeBranch;
  }

  /**
   * Přidá nebo aktualizuje uzel, vytvoří novou neměnnou revizi a zastará POUZE jeho potomky.
   */
  updateNode(
    updated: DagNode,
    label?: string,
    branchName?: string,
  ): {
    readonly revision: GraphRevisionSnapshot;
    readonly staledNodeIds: readonly string[];
  } {
    const cur = this.getActiveRevision();
    const nextNodes: Record<string, DagNode> = {
      ...cur.nodes,
      [updated.id]: updated,
    };
    assertAcyclicGraph(nextNodes);

    const descendants = getDescendants(nextNodes, updated.id);
    const effective = propagateApproximateFlags(nextNodes);
    const nextStatuses: Record<string, DerivedNodeStatus> = { ...cur.nodeStatuses };
    nextStatuses[updated.id] = updated.kind === 'result' ? 'stale' : 'current';
    const staledNodeIds: string[] = [];
    for (const descId of descendants) {
      const desc = nextNodes[descId];
      if (desc && desc.kind === 'result') {
        nextStatuses[descId] = 'stale';
        staledNodeIds.push(descId);
      } else {
        nextStatuses[descId] = 'current';
      }
    }

    const nextBranch = branchName ?? this.activeBranch;
    const revHash = hashNodes(nextNodes);
    const existing = this.revisions.get(revHash);
    if (existing) {
      this.activeRevisionHash = existing.revisionHash;
      this.activeBranch = nextBranch;
      return { revision: existing, staledNodeIds };
    }

    const snap: GraphRevisionSnapshot = {
      revisionHash: revHash,
      parentRevisionHash: cur.revisionHash,
      branchName: nextBranch,
      label: label ?? `Změna uzlu ${updated.label}`,
      nodes: nextNodes,
      nodeStatuses: nextStatuses,
      effectiveApproximateByNode: effective,
      createdAtIso: new Date().toISOString(),
    };
    this.revisions.set(revHash, snap);
    this.activeRevisionHash = revHash;
    this.lastValidBaselineHash = revHash;
    this.activeBranch = nextBranch;
    return { revision: snap, staledNodeIds };
  }

  /**
   * Vytvoří větev (variantu) z aktuální nebo zadané revize bez ztráty historie.
   */
  branchFrom(baseRevisionHash: string, branchName: string): GraphRevisionSnapshot {
    const base = this.revisions.get(baseRevisionHash);
    if (!base) {
      throw new Error(`Revize "${baseRevisionHash}" neexistuje.`);
    }
    this.activeRevisionHash = base.revisionHash;
    this.activeBranch = branchName;
    return base;
  }

  /**
   * Návrat k dřívější revizi: obnoví model i dříve spočtené výsledky z cache, nebo je označí `uncomputed`.
   */
  checkoutRevision(revisionHash: string): GraphRevisionSnapshot {
    const target = this.revisions.get(revisionHash);
    if (!target) {
      throw new Error(`Revize "${revisionHash}" neexistuje.`);
    }
    const restoredStatuses: Record<string, DerivedNodeStatus> = {};
    for (const node of Object.values(target.nodes)) {
      if (node.kind !== 'result') {
        restoredStatuses[node.id] = 'current';
        continue;
      }
      const key = this.buildKeyForNode(target, node);
      const cached = this.resultCache.get(serializeDerivedCacheKey(key));
      restoredStatuses[node.id] = cached ? 'current' : 'uncomputed';
    }
    const refreshed: GraphRevisionSnapshot = {
      ...target,
      nodeStatuses: restoredStatuses,
    };
    this.revisions.set(target.revisionHash, refreshed);
    this.activeRevisionHash = refreshed.revisionHash;
    this.lastValidBaselineHash = refreshed.revisionHash;
    return refreshed;
  }

  /**
   * Reset grafu závislostí:
   * 1. Přeruší běžící přepočet a vymaže neúplné transakce.
   * 2. Vyčistí přechodné dirty příznaky (`running`, `cancelled`, `error`, `stale`).
   * 3. Ověří acykličnost a kompletně obnoví topologický stav z posledního validního základu.
   */
  resetToLastValidBaseline(options?: { readonly clearCache?: boolean }): DependencyGraphResetResult {
    const diagnostics: string[] = [];
    this.resetGeneration += 1;

    const abortedActiveRecalculation = this.activeRecalcAbort !== null;
    if (this.activeRecalcAbort) {
      this.activeRecalcAbort.abort();
      this.activeRecalcAbort = null;
    }

    const clearedTransactionCount =
      this.pendingTransactions.size + (abortedActiveRecalculation ? 1 : 0);
    this.pendingTransactions.clear();

    if (options?.clearCache) {
      this.resultCache.clear();
    }

    // Vyhledání posledního validního acyklického základu
    let baseline = this.revisions.get(this.lastValidBaselineHash);
    while (baseline) {
      try {
        assertAcyclicGraph(baseline.nodes);
        break;
      } catch {
        baseline = baseline.parentRevisionHash
          ? this.revisions.get(baseline.parentRevisionHash)
          : undefined;
      }
    }
    if (!baseline) {
      const first = this.revisions.values().next().value;
      if (!first) {
        throw new Error('Nelze obnovit graf závislostí: neexistuje žádná validní revize.');
      }
      assertAcyclicGraph(first.nodes);
      baseline = first;
    }

    const order = topologicalOrder(baseline.nodes);
    const effective = propagateApproximateFlags(baseline.nodes);
    const clearedDirtyNodeIds: string[] = [];
    const cleanedStatuses: Record<string, DerivedNodeStatus> = {};

    for (const id of order) {
      const node = baseline.nodes[id]!;
      const prevStatus = baseline.nodeStatuses[id];
      const wasDirty =
        prevStatus === 'running' ||
        prevStatus === 'cancelled' ||
        prevStatus === 'error' ||
        prevStatus === 'stale';

      if (wasDirty) {
        clearedDirtyNodeIds.push(id);
      }

      if (node.kind !== 'result') {
        cleanedStatuses[id] = 'current';
        continue;
      }
      const key = this.buildKeyForNode(baseline, node);
      const cached = this.resultCache.get(serializeDerivedCacheKey(key));
      cleanedStatuses[id] = cached ? 'current' : 'uncomputed';
    }

    const restored: GraphRevisionSnapshot = {
      ...baseline,
      nodeStatuses: cleanedStatuses,
      effectiveApproximateByNode: effective,
    };

    this.revisions.set(restored.revisionHash, restored);
    this.activeRevisionHash = restored.revisionHash;
    this.lastValidBaselineHash = restored.revisionHash;

    diagnostics.push(
      `Vymazáno neúplných transakcí: ${clearedTransactionCount}, vyčištěno dirty uzlů: ${clearedDirtyNodeIds.length}.`,
    );
    diagnostics.push(
      `Topologický stav grafu obnoven z revize ${restored.revisionHash} (${order.length} uzlů).`,
    );

    return {
      revision: restored,
      abortedActiveRecalculation,
      clearedTransactionCount,
      clearedDirtyNodeIds,
      topologicalOrder: order,
      diagnostics,
    };
  }

  buildKeyForNode(revision: GraphRevisionSnapshot, node: DagNode): DerivedCacheKey {
    const setupDep = node.dependsOn
      .map((id) => revision.nodes[id])
      .find((n) => n?.kind === 'setup');
    return {
      revisionHash: revision.revisionHash,
      setupId: setupDep?.id ?? node.id,
      engineVersion: node.provenance.engineVersion ?? '1.0.0',
      paramsHash:
        node.provenance.paramsHash ??
        computeRevisionHash({
          payload: node.payload,
          deps: node.dependsOn.map((id) => ({
            id,
            approx: revision.effectiveApproximateByNode[id],
            payload: revision.nodes[id]?.payload,
          })),
        }),
    };
  }

  getCachedResult<T = unknown>(nodeId: string): {
    readonly hit: boolean;
    readonly entry?: DerivedResultEntry<T>;
  } {
    const rev = this.getActiveRevision();
    const node = rev.nodes[nodeId];
    if (!node) return { hit: false };
    const key = this.buildKeyForNode(rev, node);
    const entry = this.resultCache.get(serializeDerivedCacheKey(key)) as
      | DerivedResultEntry<T>
      | undefined;
    return entry ? { hit: true, entry } : { hit: false };
  }

  /**
   * Líný, přerušitelný přepočet zadaných výsledkových uzlů.
   * Nový přepočet vždy automaticky zruší jakýkoli předchozí běžící přepočet.
   */
  async recomputeNodes<T = unknown>(
    targetNodeIds: readonly string[],
    computeFn: (node: DagNode, effectiveApproximate: boolean, signal: AbortSignal) => Promise<T>,
  ): Promise<{
    readonly computedNodeIds: readonly string[];
    readonly cacheHits: readonly string[];
    readonly cancelled: boolean;
    readonly revision: GraphRevisionSnapshot;
  }> {
    if (this.activeRecalcAbort) {
      this.activeRecalcAbort.abort();
    }
    const controller = new AbortController();
    this.activeRecalcAbort = controller;
    const expectedGeneration = this.resetGeneration;
    this.txSeq += 1;
    const txId = `recalc_${this.txSeq}`;
    this.pendingTransactions.add(txId);

    const rev = this.getActiveRevision();
    const order = topologicalOrder(rev.nodes).filter((id) => targetNodeIds.includes(id));
    const statuses: Record<string, DerivedNodeStatus> = { ...rev.nodeStatuses };
    const computedNodeIds: string[] = [];
    const cacheHits: string[] = [];

    try {
      for (const id of order) {
        if (controller.signal.aborted || expectedGeneration !== this.resetGeneration) {
          statuses[id] = 'cancelled';
          const cancelledSnap: GraphRevisionSnapshot = { ...rev, nodeStatuses: statuses };
          if (expectedGeneration === this.resetGeneration) {
            this.revisions.set(rev.revisionHash, cancelledSnap);
          }
          return {
            computedNodeIds,
            cacheHits,
            cancelled: true,
            revision:
              expectedGeneration === this.resetGeneration
                ? cancelledSnap
                : this.getActiveRevision(),
          };
        }

        const node = rev.nodes[id]!;
        const key = this.buildKeyForNode(rev, node);
        const cacheId = serializeDerivedCacheKey(key);
        const cached = this.resultCache.get(cacheId);

        if (cached) {
          statuses[id] = 'current';
          cacheHits.push(id);
          continue;
        }

        statuses[id] = 'running';
        const effectiveApprox = Boolean(rev.effectiveApproximateByNode[id]);
        const value = await computeFn(node, effectiveApprox, controller.signal);
        if (controller.signal.aborted || expectedGeneration !== this.resetGeneration) {
          statuses[id] = 'cancelled';
          const cancelledSnap: GraphRevisionSnapshot = { ...rev, nodeStatuses: statuses };
          if (expectedGeneration === this.resetGeneration) {
            this.revisions.set(rev.revisionHash, cancelledSnap);
          }
          return {
            computedNodeIds,
            cacheHits,
            cancelled: true,
            revision:
              expectedGeneration === this.resetGeneration
                ? cancelledSnap
                : this.getActiveRevision(),
          };
        }

        // Výsledek se uloží pod neměnný klíč — nikdy nepřepíše existující záznam jiné revize
        this.resultCache.set(cacheId, {
          key,
          nodeId: id,
          value,
          effectiveApproximate: effectiveApprox,
          createdAtIso: new Date().toISOString(),
        });
        statuses[id] = 'current';
        computedNodeIds.push(id);
      }

      const updatedSnap: GraphRevisionSnapshot = { ...rev, nodeStatuses: statuses };
      if (expectedGeneration === this.resetGeneration) {
        this.revisions.set(rev.revisionHash, updatedSnap);
      }
      return {
        computedNodeIds,
        cacheHits,
        cancelled: false,
        revision:
          expectedGeneration === this.resetGeneration ? updatedSnap : this.getActiveRevision(),
      };
    } finally {
      this.pendingTransactions.delete(txId);
      if (this.activeRecalcAbort === controller) {
        this.activeRecalcAbort = null;
      }
    }
  }
}
