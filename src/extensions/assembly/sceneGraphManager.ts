import {
  MAT4_IDENTITY,
  multiplyMat4,
  type Mat4,
} from './kinematics';

/**
 * Správce grafu scén (Scene Graph Manager) a asynchronní fronta úloh (Assembly Job Queue).
 * Implementuje hierarchické překreslování s příznaky změn (dirty tracking)
 * pro zachování vysokého počtu snímků za sekundu (60 FPS) při manipulaci s komplexní sestavou.
 */

export interface SceneGraphNode {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly childrenIds: readonly string[];
  readonly localMatrix: Mat4;
  readonly worldMatrix: Mat4;
  readonly isDirty: boolean;
  readonly visible: boolean;
}

export class AssemblySceneGraph {
  private nodes = new Map<string, SceneGraphNode>();
  private rootId: string | null = null;

  setRoot(id: string, name: string): void {
    this.rootId = id;
    this.nodes.set(id, {
      id,
      name,
      parentId: null,
      childrenIds: [],
      localMatrix: MAT4_IDENTITY,
      worldMatrix: MAT4_IDENTITY,
      isDirty: true,
      visible: true,
    });
  }

  addNode(id: string, name: string, parentId: string, localMatrix: Mat4 = MAT4_IDENTITY): void {
    const parent = this.nodes.get(parentId);
    if (parent) {
      this.nodes.set(parentId, {
        ...parent,
        childrenIds: [...parent.childrenIds.filter((cid) => cid !== id), id],
      });
    }

    this.nodes.set(id, {
      id,
      name,
      parentId,
      childrenIds: [],
      localMatrix,
      worldMatrix: MAT4_IDENTITY,
      isDirty: true,
      visible: true,
    });
  }

  setLocalMatrix(id: string, localMatrix: Mat4): void {
    const node = this.nodes.get(id);
    if (!node) return;
    this.nodes.set(id, {
      ...node,
      localMatrix,
      isDirty: true,
    });
    this.markDescendantsDirty(id);
  }

  private markDescendantsDirty(parentId: string): void {
    const parent = this.nodes.get(parentId);
    if (!parent) return;
    for (const childId of parent.childrenIds) {
      const child = this.nodes.get(childId);
      if (child) {
        this.nodes.set(childId, { ...child, isDirty: true });
        this.markDescendantsDirty(childId);
      }
    }
  }

  /**
   * Hierarchická aktualizace: přepočítá světové matice POUZE pro uzly s isDirty=true.
   */
  updateMatrices(): number {
    if (!this.rootId) return 0;
    let updatedCount = 0;

    const traverse = (nodeId: string, parentWorldMat: Mat4, forceDirty: boolean) => {
      const node = this.nodes.get(nodeId);
      if (!node) return;

      const needsUpdate = forceDirty || node.isDirty;
      let curWorldMat = node.worldMatrix;

      if (needsUpdate) {
        curWorldMat = multiplyMat4(parentWorldMat, node.localMatrix);
        this.nodes.set(nodeId, {
          ...node,
          worldMatrix: curWorldMat,
          isDirty: false,
        });
        updatedCount += 1;
      }

      for (const cid of node.childrenIds) {
        traverse(cid, curWorldMat, needsUpdate);
      }
    };

    const root = this.nodes.get(this.rootId);
    if (root) {
      let rootWorld = root.worldMatrix;
      if (root.isDirty) {
        rootWorld = root.localMatrix;
        this.nodes.set(this.rootId, { ...root, worldMatrix: rootWorld, isDirty: false });
        updatedCount += 1;
      }
      for (const cid of root.childrenIds) {
        traverse(cid, rootWorld, root.isDirty);
      }
    }

    return updatedCount;
  }

  getNode(id: string): SceneGraphNode | undefined {
    return this.nodes.get(id);
  }

  getAllNodes(): readonly SceneGraphNode[] {
    return Array.from(this.nodes.values());
  }

  /**
   * Vyčistí příznaky `isDirty` u všech uzlů v grafu scény.
   * Vrací počet uzlů, u kterých byl příznak vyčištěn.
   */
  clearDirtyFlags(): number {
    let clearedCount = 0;
    for (const [id, node] of this.nodes.entries()) {
      if (node.isDirty) {
        this.nodes.set(id, { ...node, isDirty: false });
        clearedCount += 1;
      }
    }
    return clearedCount;
  }

  /**
   * Vrací počet uzlů označených jako `isDirty`.
   */
  getDirtyCount(): number {
    let count = 0;
    for (const node of this.nodes.values()) {
      if (node.isDirty) count += 1;
    }
    return count;
  }

  /**
   * Kompletně přepočítá světové matice všech uzlů v topologickém pořadí od kořene
   * a zanechá celý graf v čistém stavu (`isDirty: false`).
   */
  rebuildTopologyFromRoot(): number {
    if (!this.rootId) return 0;
    const root = this.nodes.get(this.rootId);
    if (!root) return 0;

    let rebuiltCount = 0;
    const visited = new Set<string>();

    const traverse = (nodeId: string, parentWorldMat: Mat4) => {
      if (visited.has(nodeId)) return;
      visited.add(nodeId);

      const node = this.nodes.get(nodeId);
      if (!node) return;

      const worldMat =
        node.parentId === null ? node.localMatrix : multiplyMat4(parentWorldMat, node.localMatrix);

      this.nodes.set(nodeId, {
        ...node,
        worldMatrix: worldMat,
        isDirty: false,
      });
      rebuiltCount += 1;

      for (const cid of node.childrenIds) {
        traverse(cid, worldMat);
      }
    };

    traverse(this.rootId, MAT4_IDENTITY);

    // Pro jistotu vyčistíme dirty příznak i u případných odpojených uzlů
    for (const [id, node] of this.nodes.entries()) {
      if (!visited.has(id) && node.isDirty) {
        this.nodes.set(id, { ...node, isDirty: false });
      }
    }

    return rebuiltCount;
  }
}

/**
 * Asynchronní fronta úloh pro propojení událostí UI s jádrem,
 * aby náročné geometrické výpočty neblokovaly odezvu aplikace ani plynulost gizma.
 */

export interface AssemblyTask<T = unknown> {
  readonly id: string;
  readonly description: string;
  readonly execute: () => Promise<T> | T;
}

export class AssemblyAsyncJobQueue {
  private queue: AssemblyTask[] = [];
  private isProcessing = false;
  private generation = 0;
  private readonly listeners = new Set<(status: { pending: number; current?: string }) => void>();

  enqueue<T>(task: AssemblyTask<T>): void {
    this.queue.push(task as AssemblyTask);
    this.notify();
    if (!this.isProcessing) {
      void this.processNext(this.generation);
    }
  }

  private async processNext(expectedGeneration: number): Promise<void> {
    if (expectedGeneration !== this.generation) {
      return;
    }
    if (this.queue.length === 0) {
      this.isProcessing = false;
      this.notify();
      return;
    }

    this.isProcessing = true;
    const task = this.queue.shift();
    if (task) {
      this.notify(task.description);
      try {
        await task.execute();
      } catch (err) {
        // Zaznamenáme chybu, fronta pokračuje
        console.warn(`Chyba v úloze sestavy "${task.id}":`, err);
      }
    }

    if (expectedGeneration !== this.generation) {
      return;
    }

    // Přejdeme na další úlohu na příštím ticku
    setTimeout(() => {
      void this.processNext(expectedGeneration);
    }, 0);
  }

  subscribe(listener: (status: { pending: number; current?: string }) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(current?: string): void {
    for (const l of this.listeners) {
      l({ pending: this.queue.length, current });
    }
  }

  getPendingCount(): number {
    return this.queue.length;
  }

  getIsProcessing(): boolean {
    return this.isProcessing;
  }

  clear(): number {
    const cleared = this.queue.length + (this.isProcessing ? 1 : 0);
    this.generation += 1;
    this.queue = [];
    this.isProcessing = false;
    this.notify();
    return cleared;
  }
}
