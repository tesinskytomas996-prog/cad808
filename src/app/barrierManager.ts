import type { DagNode } from './state/dependencyGraph';

/**
 * Správce synchronizačních bariér se zamykáním větví grafu závislostí,
 * verzovanými tagy modulů a deterministickou detekcí cyklů.
 * Zabraňuje čtení nekonzistentních dat při souběžných aktualizacích
 * mezi návrhem, simulací a výrobou.
 */

export type ProjectModuleTag = 'design' | 'simulation' | 'manufacture' | 'bom' | 'history';

export interface NodeLockRecord {
  readonly nodeId: string;
  readonly ownerToken: string;
  readonly moduleTag: ProjectModuleTag;
  readonly lockEpoch: number;
  readonly acquiredAtIso: string;
}

export interface CycleDetectionResult {
  readonly hasCycle: boolean;
  readonly cyclePath: readonly string[];
}

export class BarrierManager {
  private readonly locks = new Map<string, NodeLockRecord>();
  private readonly moduleVersions = new Map<ProjectModuleTag, number>([
    ['design', 1],
    ['simulation', 1],
    ['manufacture', 1],
    ['bom', 1],
    ['history', 1],
  ]);
  private epochCounter = 0;

  /**
   * Zablokuje zadané uzly (větve grafu) před zápisem.
   * Pokud je libovolný uzel již držen jiným vlastníkem, vyhodí srozumitelnou chybu.
   */
  lockNodes(
    nodeIds: readonly string[],
    ownerToken: string,
    moduleTag: ProjectModuleTag,
  ): readonly NodeLockRecord[] {
    if (ownerToken.trim().length === 0) {
      throw new Error('BarrierManager: ownerToken nesmí být prázdný.');
    }

    const uniqueIds = [...new Set(nodeIds)];
    for (const id of uniqueIds) {
      const existing = this.locks.get(id);
      if (existing && existing.ownerToken !== ownerToken) {
        throw new Error(
          `Uzel "${id}" je uzamčen transakcí "${existing.ownerToken}" (modul ${existing.moduleTag}, epocha ${existing.lockEpoch}).`,
        );
      }
    }

    const acquired: NodeLockRecord[] = [];
    const nowIso = new Date().toISOString();
    for (const id of uniqueIds) {
      const existing = this.locks.get(id);
      if (existing) {
        acquired.push(existing);
        continue;
      }
      this.epochCounter += 1;
      const rec: NodeLockRecord = {
        nodeId: id,
        ownerToken,
        moduleTag,
        lockEpoch: this.epochCounter,
        acquiredAtIso: nowIso,
      };
      this.locks.set(id, rec);
      acquired.push(rec);
    }

    return acquired;
  }

  /**
   * Uvolní zámky zadaných uzlů patřících danému vlastníkovi a posune verzovaný tag modulu.
   */
  unlockNodes(
    nodeIds: readonly string[],
    ownerToken: string,
    moduleTag?: ProjectModuleTag,
  ): number {
    const uniqueIds = [...new Set(nodeIds)];
    for (const id of uniqueIds) {
      const existing = this.locks.get(id);
      if (existing && existing.ownerToken !== ownerToken) {
        throw new Error(
          `Nelze uvolnit uzel "${id}": zámek vlastní jiná transakce ("${existing.ownerToken}").`,
        );
      }
    }

    let released = 0;
    const touchedModules = new Set<ProjectModuleTag>();
    if (moduleTag) {
      touchedModules.add(moduleTag);
    }

    for (const id of uniqueIds) {
      const existing = this.locks.get(id);
      if (existing) {
        touchedModules.add(existing.moduleTag);
        this.locks.delete(id);
        released += 1;
      }
    }

    for (const mod of touchedModules) {
      this.moduleVersions.set(mod, (this.moduleVersions.get(mod) ?? 1) + 1);
    }

    return released;
  }

  isLocked(nodeId: string): boolean {
    return this.locks.has(nodeId);
  }

  getActiveLocks(): readonly NodeLockRecord[] {
    return [...this.locks.values()];
  }

  getVersionTag(moduleTag: ProjectModuleTag): string {
    const v = this.moduleVersions.get(moduleTag) ?? 1;
    return `${moduleTag}:v${v}`;
  }

  getAllVersionTags(): Readonly<Record<ProjectModuleTag, string>> {
    return {
      design: this.getVersionTag('design'),
      simulation: this.getVersionTag('simulation'),
      manufacture: this.getVersionTag('manufacture'),
      bom: this.getVersionTag('bom'),
      history: this.getVersionTag('history'),
    };
  }

  /**
   * Ověří, že čtený verzovaný tag modulu odpovídá aktuálnímu konzistentnímu stavu.
   */
  assertConsistentVersion(moduleTag: ProjectModuleTag, expectedTag: string): void {
    const actual = this.getVersionTag(moduleTag);
    if (actual !== expectedTag) {
      throw new Error(
        `Nekonzistentní verze modulu "${moduleTag}": očekáván tag "${expectedTag}", aktuální je "${actual}".`,
      );
    }
  }

  /**
   * Deterministická 3-barevná DFS detekce cyklů v grafu závislostí.
   * Ověřuje stabilitu DAG struktury před spuštěním přepočtu.
   */
  detectCycles(nodes: Readonly<Record<string, DagNode>> | readonly DagNode[]): CycleDetectionResult {
    const nodeMap = new Map<string, DagNode>();
    if (Array.isArray(nodes)) {
      for (const n of nodes) {
        nodeMap.set(n.id, n);
      }
    } else {
      for (const [id, n] of Object.entries(nodes)) {
        nodeMap.set(id, n);
      }
    }

    const sortedIds = [...nodeMap.keys()].sort();
    const state = new Map<string, 0 | 1 | 2>(); // 0 = neprozkoumán, 1 = na zásobníku, 2 = hotov
    const stack: string[] = [];

    const visit = (id: string): readonly string[] | null => {
      state.set(id, 1);
      stack.push(id);

      const node = nodeMap.get(id);
      if (node) {
        const deps = [...node.dependsOn].sort();
        for (const depId of deps) {
          if (!nodeMap.has(depId)) continue;
          const depState = state.get(depId) ?? 0;
          if (depState === 1) {
            const startIdx = stack.indexOf(depId);
            return [...stack.slice(startIdx), depId];
          }
          if (depState === 0) {
            const found = visit(depId);
            if (found) return found;
          }
        }
      }

      stack.pop();
      state.set(id, 2);
      return null;
    };

    for (const id of sortedIds) {
      if ((state.get(id) ?? 0) === 0) {
        const cycle = visit(id);
        if (cycle) {
          return { hasCycle: true, cyclePath: cycle };
        }
      }
    }

    return { hasCycle: false, cyclePath: [] };
  }

  /**
   * Transakční obálka: zamkne zasažené uzly, ověří nepřítomnost cyklů,
   * provede operaci a v `finally` vždy bezpečně uvolní zámky.
   */
  runWithBarrier<T>(input: {
    readonly nodeIds: readonly string[];
    readonly ownerToken: string;
    readonly moduleTag: ProjectModuleTag;
    readonly graphNodes?: Readonly<Record<string, DagNode>> | readonly DagNode[];
    readonly fn: () => T;
  }): T {
    this.lockNodes(input.nodeIds, input.ownerToken, input.moduleTag);
    try {
      if (input.graphNodes) {
        const cycle = this.detectCycles(input.graphNodes);
        if (cycle.hasCycle) {
          throw new Error(
            `Detekován cyklus v grafu závislostí: ${cycle.cyclePath.join(' -> ')}.`,
          );
        }
      }
      return input.fn();
    } finally {
      this.unlockNodes(input.nodeIds, input.ownerToken, input.moduleTag);
    }
  }
}
