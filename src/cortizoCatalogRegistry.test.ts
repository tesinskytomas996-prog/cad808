import { describe, expect, it } from 'vitest';
import { CortizoProfileCatalogRegistry } from './app/cortizoCatalogRegistry';
import { CommandDispatcher, SceneObjectModel } from './app/sceneTransactionSystem';
import { UnifiedDependencyGraph } from './app/state/dependencyGraph';

describe('Cortizo Profile Catalog Registry & DAG Integration', () => {
  it('načte všechny systémové profily Cortizo do indexovaného seznamu', () => {
    const registry = new CortizoProfileCatalogRegistry();
    const all = registry.listAll();
    expect(all.length).toBeGreaterThanOrEqual(4);

    const cor2000 = registry.get('cor-2000');
    expect(cor2000?.code).toBe('2001');
    expect(cor2000?.depthMm).toBe(45);
    expect(registry.get('non-existent-system')).toBeUndefined();
  });

  it('vyhodí chybu při instancování neexistujícího profilu', () => {
    const registry = new CortizoProfileCatalogRegistry();
    expect(() =>
      registry.instantiate('non-existent-system', {
        createFromTemplate: (t) => t.id,
      }),
    ).toThrowError(/neexistuje v katalogu/);
  });

  it('vytvoří DAG uzel přes instantiate(id, builder)', () => {
    const registry = new CortizoProfileCatalogRegistry();
    const built = registry.instantiate('cor-vision', {
      createFromTemplate: (template) => ({
        templateId: template.id,
        systemKey: template.systemKey,
        code: template.code,
      }),
    });

    expect(built).toEqual({
      templateId: 'cor-vision',
      systemKey: 'COR-VISION',
      code: '7401',
    });
  });

  it('vytvoří DAG uzel i BIM/B-rep strukturu při přetažení katalogové položky do scény', () => {
    const registry = new CortizoProfileCatalogRegistry();
    const graph = new UnifiedDependencyGraph([], 'Test scene');
    const model = new SceneObjectModel(graph);
    const dispatcher = new CommandDispatcher(model);

    const dropRes = registry.instantiateBimStructureInScene('cor-4200', dispatcher, {
      lengthMm: 1800,
      dropWorldPoint: [100, 0, 50],
    });

    expect(dropRes.dagNode.kind).toBe('source');
    expect(dropRes.dagNode.payload['systemKey']).toBe('COR-4200');
    expect(dropRes.brepBody.profileCode).toBe('4201');
    expect(dropRes.brepBody.dimensionsMm[2]).toBe(1800);

    const activeNodes = graph.getActiveRevision().nodes;
    expect(activeNodes[dropRes.dagNode.id]).toBeDefined();
    expect(activeNodes[dropRes.bimNodeId]).toBeDefined();
    expect(activeNodes[dropRes.bimNodeId]!.dependsOn).toContain(dropRes.dagNode.id);
    expect(model.getState().brepBodies.some((b) => b.bodyId === dropRes.brepBody.bodyId)).toBe(true);
  });
});
