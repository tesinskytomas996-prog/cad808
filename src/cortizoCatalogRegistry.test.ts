import { describe, expect, it } from 'vitest';
import { CortizoProfileCatalogRegistry } from './extensions/assembly';
import { UnifiedDependencyGraph } from './app/state/dependencyGraph';

describe('Cortizo Profile Catalog Registry & DAG Integration', () => {
  it('načte všechny systémové profily Cortizo do indexovaného seznamu', () => {
    const registry = new CortizoProfileCatalogRegistry();
    const all = registry.listAll();
    expect(all.length).toBeGreaterThanOrEqual(4);

    const cor2000 = registry.get('cor-2000');
    expect(cor2000.code).toBe('2001');
    expect(cor2000.depthMm).toBe(45);
  } );

  it('vyhodí chybu při požadavku na neexistující profil', () => {
    const registry = new CortizoProfileCatalogRegistry();
    expect(() => registry.get('non-existent-system')).toThrowError(/neexistuje v katalogu/);
  });

  it('vytvoří DAG uzel z katalogové šablony přetažením do scény', () => {
    const registry = new CortizoProfileCatalogRegistry();
    const graph = new UnifiedDependencyGraph([], 'Test scene');

    const node = registry.createDagNodeFromTemplate('cor-vision', graph);
    expect(node.id).toContain('catalog-profile-cor-vision');
    expect(node.kind).toBe('source');
    expect(node.payload['systemKey']).toBe('COR-VISION');

    const activeNodes = graph.getActiveRevision().nodes;
    expect(activeNodes[node.id]).toBeDefined();
  });
});
