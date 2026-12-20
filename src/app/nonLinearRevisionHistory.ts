import {
  SceneObjectGraphSerializer,
  type CompleteSceneProjectBundle,
  type SerializedProjectConfiguration,
} from './scenePersistenceSerializer';
import type { SceneObjectModel } from './sceneTransactionSystem';
import type { SerializedHistoryEntry } from '../data/projectSerializer';

/**
 * Správce nelineární revizní historie propojující serializované JSON snímky
 * celého objektového modelu scény s větvením (design variants) a operacemi Zpět / Znovu.
 */

export interface RevisionTreeNode {
  readonly revisionId: string;
  readonly parentRevisionId: string | null;
  readonly branchName: string;
  readonly label_cs: string;
  readonly createdAtIso: string;
  readonly bundleChecksumHex: string;
  readonly envelopeJson: string;
}

export class NonLinearRevisionHistoryManager {
  private readonly serializer = new SceneObjectGraphSerializer();
  private readonly nodes = new Map<string, RevisionTreeNode>();
  private readonly branchHeads = new Map<string, string>();
  private activeBranch = 'main';
  private activeRevisionId: string | null = null;
  private redoCursorByBranch = new Map<string, string[]>();
  private seq = 0;

  commitRevision(input: {
    readonly projectId: string;
    readonly projectName: string;
    readonly label_cs: string;
    readonly model: SceneObjectModel;
    readonly configuration: SerializedProjectConfiguration;
    readonly operationHistory: readonly SerializedHistoryEntry[];
  }): RevisionTreeNode {
    this.seq += 1;
    const revisionId = `REV-${String(this.seq).padStart(4, '0')}`;
    const archive = this.serializer.serialize({
      projectId: input.projectId,
      projectName: input.projectName,
      model: input.model,
      configuration: input.configuration,
      operationHistory: input.operationHistory,
    });

    const node: RevisionTreeNode = {
      revisionId,
      parentRevisionId: this.activeRevisionId,
      branchName: this.activeBranch,
      label_cs: input.label_cs,
      createdAtIso: new Date().toISOString(),
      bundleChecksumHex: archive.bundleChecksumHex,
      envelopeJson: archive.envelopeJson,
    };

    this.nodes.set(revisionId, node);
    this.activeRevisionId = revisionId;
    this.branchHeads.set(this.activeBranch, revisionId);
    this.redoCursorByBranch.set(this.activeBranch, []);
    return node;
  }

  /**
   * Vytvoří novou inženýrskou větev z libovolné historické revize bez ztráty ostatních variant.
   */
  createBranchFromRevision(baseRevisionId: string, branchName: string): CompleteSceneProjectBundle {
    const base = this.nodes.get(baseRevisionId);
    if (!base) {
      throw new Error(`Revize "${baseRevisionId}" v nelineární historii neexistuje.`);
    }
    const decoded = this.serializer.deserialize(base.envelopeJson);
    if (!decoded.ok || !decoded.bundle) {
      throw new Error(decoded.error ?? `Nepodařilo se obnovit revizi "${baseRevisionId}".`);
    }
    this.activeBranch = branchName;
    this.activeRevisionId = baseRevisionId;
    this.branchHeads.set(branchName, baseRevisionId);
    this.redoCursorByBranch.set(branchName, []);
    return decoded.bundle;
  }

  checkoutRevision(revisionId: string): CompleteSceneProjectBundle {
    const target = this.nodes.get(revisionId);
    if (!target) {
      throw new Error(`Revize "${revisionId}" nebyla nalezena.`);
    }
    const decoded = this.serializer.deserialize(target.envelopeJson);
    if (!decoded.ok || !decoded.bundle) {
      throw new Error(decoded.error ?? 'Obnova revize selhala.');
    }
    this.activeBranch = target.branchName;
    this.activeRevisionId = target.revisionId;
    return decoded.bundle;
  }

  undoOnActiveBranch(): CompleteSceneProjectBundle | null {
    if (!this.activeRevisionId) return null;
    const current = this.nodes.get(this.activeRevisionId);
    if (!current || !current.parentRevisionId) return null;

    const redoList = this.redoCursorByBranch.get(this.activeBranch) ?? [];
    redoList.push(current.revisionId);
    this.redoCursorByBranch.set(this.activeBranch, redoList);

    return this.checkoutRevision(current.parentRevisionId);
  }

  redoOnActiveBranch(): CompleteSceneProjectBundle | null {
    const redoList = this.redoCursorByBranch.get(this.activeBranch);
    if (!redoList || redoList.length === 0) return null;
    const nextId = redoList.pop()!;
    return this.checkoutRevision(nextId);
  }

  listBranches(): readonly { readonly branchName: string; readonly headRevisionId: string }[] {
    return [...this.branchHeads.entries()].map(([branchName, headRevisionId]) => ({
      branchName,
      headRevisionId,
    }));
  }

  listRevisions(branchName?: string): readonly RevisionTreeNode[] {
    const all = [...this.nodes.values()];
    return branchName ? all.filter((n) => n.branchName === branchName) : all;
  }

  getActiveRevisionId(): string | null {
    return this.activeRevisionId;
  }

  getActiveBranch(): string {
    return this.activeBranch;
  }
}
