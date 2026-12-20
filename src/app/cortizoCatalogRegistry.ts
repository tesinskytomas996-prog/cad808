import {
  registerCortizoSystemProfilesForDag,
  type CortizoSystemKey,
  type RegisteredCortizoSystemEntry,
} from '../data/cortizo';
import type { BrepBodyRecord, CommandDispatcher } from './sceneTransactionSystem';
import { UnifiedDependencyGraph, type DagNode } from './state/dependencyGraph';
import { computeRevisionHash } from './workspaceSchemas';

export const CORTIZO_CATALOG_DRAG_MIME = 'application/x-cortizo-profile-id';

export interface CortizoProfileCatalogTemplate {
  readonly id: string;
  readonly systemKey: CortizoSystemKey;
  readonly code: string;
  readonly name: string;
  readonly category: string;
  readonly depthMm: number;
  readonly weightGPerM: number;
  readonly entry: RegisteredCortizoSystemEntry;
}

export interface DagNodeBuilder<TResult = DagNode> {
  createFromTemplate(template: CortizoProfileCatalogTemplate): TResult;
}

export interface CatalogBimDropResult {
  readonly template: CortizoProfileCatalogTemplate;
  readonly dagNode: DagNode;
  readonly brepBody: BrepBodyRecord;
  readonly bimNodeId: string;
  readonly revisionHash: string;
}

/**
 * Registr katalogových položek s přímou vazbou na DAG graf (umístěný ve vrstvě src/app dle architektonických pravidel).
 * Umožňuje indexování všech systémových profilů Cortizo i jejich okamžité instancování přes `instantiate()`
 * nebo přetažením do viewportu s automatickým vytvořením odpovídající BIM/B-rep struktury.
 */
export class CortizoProfileCatalogRegistry {
  private readonly templates = new Map<string, CortizoProfileCatalogTemplate>();
  private instanceSeq = 0;

  constructor() {
    this.initDefaultCatalog();
  }

  private initDefaultCatalog(): void {
    const systems = registerCortizoSystemProfilesForDag([
      'COR-2000',
      'COR-2000-CORREDERA',
      'COR-VISION',
      'COR-4200',
    ]);

    for (const [key, entry] of Object.entries(systems)) {
      const id = key.toLowerCase();
      const template: CortizoProfileCatalogTemplate = {
        id,
        systemKey: key as CortizoSystemKey,
        code: entry.dagProfile.code,
        name: entry.dagProfile.system,
        category: entry.rawProfile.category,
        depthMm: entry.dagProfile.depthMm,
        weightGPerM: entry.rawProfile.weightGPerM,
        entry,
      };
      this.registerProfile(template);
    }
  }

  public registerProfile(profile: CortizoProfileCatalogTemplate): void {
    this.templates.set(profile.id, profile);
  }

  public get(id: string): CortizoProfileCatalogTemplate | undefined {
    return this.templates.get(id);
  }

  public getOrThrow(id: string): CortizoProfileCatalogTemplate {
    const template = this.templates.get(id);
    if (!template) {
      throw new Error(`Profil "${id}" neexistuje v katalogu Cortizo.`);
    }
    return template;
  }

  public listAll(): readonly CortizoProfileCatalogTemplate[] {
    return Array.from(this.templates.values());
  }

  public instantiate<TResult = DagNode>(
    id: string,
    builder: DagNodeBuilder<TResult>,
  ): TResult {
    const template = this.getOrThrow(id);
    return builder.createFromTemplate(template);
  }

  public createDagNodeFromTemplate(id: string, graph: UnifiedDependencyGraph): DagNode {
    return this.instantiate(id, {
      createFromTemplate: (template) => {
        this.instanceSeq += 1;
        const sourceHash = computeRevisionHash(template.entry.dagProfile);
        const node: DagNode = {
          id: `catalog-profile-${template.id}-${Date.now()}-${this.instanceSeq}`,
          kind: 'source',
          label: `Katalogový profil ${template.name} (${template.code})`,
          dependsOn: [],
          payload: {
            systemKey: template.systemKey,
            code: template.code,
            depthMm: template.depthMm,
            weightGPerM: template.weightGPerM,
            areaMm2: template.entry.crossSectionMatrix.areaMm2,
            inertiaIxMm4: template.entry.crossSectionMatrix.inertiaIxMm4,
            inertiaIyMm4: template.entry.crossSectionMatrix.inertiaIyMm4,
            supportsLinearSlide: template.entry.slidingSpec.supportsLinearSlide,
            thresholdProfileCode: template.entry.thresholdProfileCode,
            fanlightTransomCode: template.entry.fanlightTransomCode,
            gasketProfileCode: template.entry.gasketProfileCode,
          },
          approximate: false,
          provenance: {
            sourceName: `cortizo-catalog-${template.id}`,
            sourceHash,
          },
        };

        graph.updateNode(node, `Přetažení profilu ${template.name} do scény`);
        return node;
      },
    });
  }

  /**
   * Kompletní obsluha přetažení katalogové položky do viewportu:
   * uvnitř Memento transakce vytvoří zdrojový DAG uzel profilu, navázaný BIM uzel
   * a B-rep těleso v `SceneObjectModel`.
   */
  public instantiateBimStructureInScene(
    id: string,
    dispatcher: CommandDispatcher,
    options?: {
      readonly lengthMm?: number;
      readonly dropWorldPoint?: readonly [number, number, number];
    },
  ): CatalogBimDropResult {
    const template = this.getOrThrow(id);
    const lengthMm = Math.max(200, Math.round(options?.lengthMm ?? 1200));
    const [dx, dy, dz] = options?.dropWorldPoint ?? [0, 0, 0];

    return dispatcher.transactions.runTransaction(
      `BIM vložení ${template.name} (${template.code})`,
      () => {
        const dagNode = this.createDagNodeFromTemplate(template.id, dispatcher.model.graph);
        const depthMm = template.depthMm;
        const heightMm = Math.max(40, Math.round(template.entry.crossSectionMatrix.areaMm2 / Math.max(10, depthMm) * 4));
        const bodyId = `bim-body-${template.id}-${this.instanceSeq}`;
        const bimNodeId = `bim-element-${template.id}-${this.instanceSeq}`;

        const bimNode: DagNode = {
          id: bimNodeId,
          kind: 'feature',
          label: `BIM prvek ${template.name} (${lengthMm} mm)`,
          dependsOn: [dagNode.id],
          payload: {
            ifcClass: template.entry.slidingSpec.supportsLinearSlide ? 'IfcWindow' : 'IfcMember',
            systemKey: template.systemKey,
            profileCode: template.code,
            lengthMm,
            depthMm,
            heightMm,
            positionMm: [dx, dy, dz],
            nominalUfWPerM2K: template.entry.crossSectionMatrix.nominalUfWPerM2K,
            thresholdProfileCode: template.entry.thresholdProfileCode,
            gasketProfileCode: template.entry.gasketProfileCode,
            massKg: Math.round(((template.weightGPerM * lengthMm) / 1_000_000) * 1000) / 1000,
          },
          approximate: false,
          provenance: {
            sourceName: `cortizo-bim-${template.id}`,
            sourceHash: dagNode.provenance.sourceHash,
          },
        };

        const updateRes = dispatcher.model.graph.updateNode(
          bimNode,
          `BIM struktura pro ${template.name}`,
        );

        const brepBody: BrepBodyRecord = {
          bodyId,
          profileCode: template.code,
          label: `${template.name} ${template.code} (${lengthMm} mm)`,
          dimensionsMm: [depthMm, heightMm, lengthMm],
          volumeMm3: Math.round(template.entry.crossSectionMatrix.areaMm2 * lengthMm),
          aabb: {
            min: [dx, dy, dz],
            max: [dx + depthMm, dy + heightMm, dz + lengthMm],
          },
          approximate: false,
        };
        dispatcher.model.upsertBrepBody(brepBody);

        return {
          template,
          dagNode,
          brepBody,
          bimNodeId,
          revisionHash: updateRes.revision.revisionHash,
        };
      },
    );
  }
}
