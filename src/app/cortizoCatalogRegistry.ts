import {
  registerCortizoSystemProfilesForDag,
  type CortizoSystemKey,
  type RegisteredCortizoSystemEntry,
} from '../data/cortizo';
import { UnifiedDependencyGraph, type DagNode } from './state/dependencyGraph';
import { computeRevisionHash } from './workspaceSchemas';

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

/**
 * Registr katalogových položek s přímou vazbou na DAG graf (umístěný ve vrstvě src/app dle architektonických pravidel).
 */
export class CortizoProfileCatalogRegistry {
  private readonly templates = new Map<string, CortizoProfileCatalogTemplate>();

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

  public get(id: string): CortizoProfileCatalogTemplate {
    const template = this.templates.get(id);
    if (!template) {
      throw new Error(`Profil "${id}" neexistuje v katalogu Cortizo.`);
    }
    return template;
  }

  public listAll(): readonly CortizoProfileCatalogTemplate[] {
    return Array.from(this.templates.values());
  }

  public createDagNodeFromTemplate(id: string, graph: UnifiedDependencyGraph): DagNode {
    const template = this.get(id);
    const sourceHash = computeRevisionHash(template.entry.dagProfile);

    const node: DagNode = {
      id: `catalog-profile-${template.id}-${Date.now()}`,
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
      },
      approximate: false,
      provenance: {
        sourceName: `cortizo-catalog-${template.id}`,
        sourceHash,
      },
    };

    graph.updateNode(node, `Přetažení profilu ${template.name} do scény`);
    return node;
  }
}
