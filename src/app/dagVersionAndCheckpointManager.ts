import type { DagNode } from './state/dependencyGraph';

/**
 * Sledování verzí návrhu, tvorba záchytných bodů (checkpoints), JSON export/import
 * s kontrolním součtem a undo/redo historie příkazů nad DAG grafem.
 */

export interface DagCheckpoint {
  readonly schemaVersion: 1;
  readonly checkpointId: string;
  readonly label_cs: string;
  readonly createdAtIso: string;
  readonly params: Readonly<Record<string, number>>;
  readonly nodes: readonly DagNode[];
  readonly checksum: string;
}

export interface TrackedDagVersion {
  readonly versionId: string;
  readonly label_cs: string;
  readonly createdAtIso: string;
  readonly checkpoint: DagCheckpoint;
}

export interface ReversibleDagOperation {
  readonly id: string;
  readonly label_cs: string;
  readonly apply: () => void;
  readonly revert: () => void;
}

function computeChecksumHex(input: string): string {
  // Deterministický CRC32-like FNV-1a hex podpis pro rychlou kontrolu integrity JSON milníků
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function cloneNodes(nodes: readonly DagNode[]): DagNode[] {
  return nodes.map((n) => ({
    ...n,
    dependsOn: [...n.dependsOn],
    payload: { ...n.payload },
    provenance: { ...n.provenance },
  }));
}

function canonicalPayloadForChecksum(
  checkpointId: string,
  label_cs: string,
  params: Readonly<Record<string, number>>,
  nodes: readonly DagNode[],
): string {
  return JSON.stringify({ checkpointId, label_cs, params, nodes });
}

/**
 * Vytvoří neměnný záchytný bod (checkpoint) serializující parametry a uzly grafu
 * včetně kontrolního součtu integrity.
 */
export function createDagCheckpoint(input: {
  readonly checkpointId: string;
  readonly label_cs: string;
  readonly params: Readonly<Record<string, number>>;
  readonly nodes: readonly DagNode[];
}): DagCheckpoint {
  const clonedParams = { ...input.params };
  const clonedNodes = cloneNodes(input.nodes);
  const checksum = computeChecksumHex(
    canonicalPayloadForChecksum(input.checkpointId, input.label_cs, clonedParams, clonedNodes),
  );
  return {
    schemaVersion: 1,
    checkpointId: input.checkpointId,
    label_cs: input.label_cs,
    createdAtIso: new Date().toISOString(),
    params: clonedParams,
    nodes: clonedNodes,
    checksum,
  };
}

/**
 * Exportuje stav grafu (záchytný bod) do verzovaného JSON řetězce.
 */
export function exportDagStateToJson(checkpoint: DagCheckpoint): string {
  return JSON.stringify(checkpoint, null, 2);
}

/**
 * Načte a ověří stav grafu z JSON řetězce (verze schématu + kontrolní součet).
 */
export function importDagStateFromJson(jsonText: string): DagCheckpoint {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Import stavu grafu selhal: neplatný formát JSON.');
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Import stavu grafu selhal: kořenový objekt chybí.');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj['schemaVersion'] !== 1) {
    throw new Error(`Nepodporovaná verze schématu milníku: ${String(obj['schemaVersion'])}.`);
  }

  const checkpointId = String(obj['checkpointId'] ?? '');
  const label_cs = String(obj['label_cs'] ?? '');
  const params = obj['params'] as Record<string, number> | undefined;
  const nodes = obj['nodes'] as DagNode[] | undefined;
  const checksum = String(obj['checksum'] ?? '');

  if (!checkpointId || !params || !Array.isArray(nodes) || !checksum) {
    throw new Error('Import stavu grafu selhal: chybí povinná pole checkpointu.');
  }

  const expected = computeChecksumHex(
    canonicalPayloadForChecksum(checkpointId, label_cs, params, nodes),
  );
  if (expected !== checksum) {
    throw new Error(
      `Integrita milníku "${checkpointId}" je porušena (očekáván hash ${expected}, nalezen ${checksum}).`,
    );
  }

  return {
    schemaVersion: 1,
    checkpointId,
    label_cs,
    createdAtIso: String(obj['createdAtIso'] ?? new Date().toISOString()),
    params: { ...params },
    nodes: cloneNodes(nodes),
    checksum,
  };
}

/**
 * Sledovač verzí parametrů a uzlů grafu — umožňuje přepínat mezi verzemi
 * návrhu nebo se k nim vrátit bez nutnosti přepočítávat celou historii.
 */
export class DagVersionTracker {
  private readonly versions: TrackedDagVersion[] = [];
  private activeVersionId: string | null = null;

  saveVersion(
    label_cs: string,
    params: Readonly<Record<string, number>>,
    nodes: readonly DagNode[],
  ): TrackedDagVersion {
    const versionId = `V${String(this.versions.length + 1).padStart(3, '0')}`;
    const checkpoint = createDagCheckpoint({
      checkpointId: `CP-${versionId}`,
      label_cs,
      params,
      nodes,
    });
    const entry: TrackedDagVersion = {
      versionId,
      label_cs,
      createdAtIso: checkpoint.createdAtIso,
      checkpoint,
    };
    this.versions.push(entry);
    this.activeVersionId = versionId;
    return entry;
  }

  switchToVersion(versionId: string): {
    readonly version: TrackedDagVersion;
    readonly params: Readonly<Record<string, number>>;
    readonly nodes: readonly DagNode[];
  } {
    const target = this.versions.find((v) => v.versionId === versionId);
    if (!target) {
      throw new Error(`Verze "${versionId}" nebyla nalezena.`);
    }
    this.activeVersionId = target.versionId;
    return {
      version: target,
      params: { ...target.checkpoint.params },
      nodes: cloneNodes(target.checkpoint.nodes),
    };
  }

  restoreCheckpoint(checkpoint: DagCheckpoint): {
    readonly params: Readonly<Record<string, number>>;
    readonly nodes: readonly DagNode[];
  } {
    return {
      params: { ...checkpoint.params },
      nodes: cloneNodes(checkpoint.nodes),
    };
  }

  getActiveVersionId(): string | null {
    return this.activeVersionId;
  }

  listVersions(): readonly TrackedDagVersion[] {
    return [...this.versions];
  }
}

/**
 * Třída pro zaznamenávání operací nad grafem s bezpečným Undo / Redo.
 */
export class DagCommandHistory {
  private readonly undoStack: ReversibleDagOperation[] = [];
  private readonly redoStack: ReversibleDagOperation[] = [];

  execute(op: ReversibleDagOperation): void {
    op.apply();
    this.undoStack.push(op);
    this.redoStack.length = 0;
  }

  undo(): ReversibleDagOperation | null {
    const op = this.undoStack.pop();
    if (!op) return null;
    op.revert();
    this.redoStack.push(op);
    return op;
  }

  redo(): ReversibleDagOperation | null {
    const op = this.redoStack.pop();
    if (!op) return null;
    op.apply();
    this.undoStack.push(op);
    return op;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getOperations(): readonly string[] {
    return this.undoStack.map((o) => o.label_cs);
  }
}
