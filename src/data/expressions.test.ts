import { describe, expect, it } from 'vitest';
import { buildDependencyGraph, resolveParameters } from './dependencyGraph';
import { evaluateExpression, extractExpressionVariables } from './expressions';
import { createBlockWithHoleDocument } from './examples/blockWithHole';
import { loadModelFromJson, updateParameterValue } from './loader';
import { resolveCadDocument } from './schema';

describe('data/expressions & dependencyGraph', () => {
  it('evaluates safe arithmetic expressions with precedence and parentheses without eval()', () => {
    const scope = { width: 80, hole_d: 20, height: 32 };
    expect(evaluateExpression('width / 2', scope)).toBe(40);
    expect(evaluateExpression('hole_d * 1.5', scope)).toBe(30);
    expect(evaluateExpression('(width + 10) / 2 - 5', scope)).toBe(40);
    expect(evaluateExpression('2 ^ 3 + min(width, height)', scope)).toBe(40);
    expect(evaluateExpression('-hole_d / 4', scope)).toBe(-5);
    expect(extractExpressionVariables('hole_d * 1.5 + width / 2')).toEqual(['hole_d', 'width']);
  });

  it('throws readable errors on division by zero, unknown variable, or bad syntax', () => {
    expect(() => evaluateExpression('10 / 0', {})).toThrow('Dělení nulou');
    expect(() => evaluateExpression('neznamy + 1', {})).toThrow('Neznámý parametr');
    expect(() => evaluateExpression('(width + 2', { width: 10 })).toThrow('závorka');
    expect(() => evaluateExpression('alert(1)', {})).toThrow('Nepovolená funkce');
  });

  it('propagates parameter updates through derived expressions into resolved geometry', () => {
    const doc = createBlockWithHoleDocument();
    const updated = updateParameterValue(doc, 'holeDiameter', 34);
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;

    const resolvedParams = resolveParameters(updated.data.parameters);
    expect(resolvedParams.ok).toBe(true);
    if (!resolvedParams.ok) return;

    expect(resolvedParams.values['holeRadius']).toBe(17);

    const resolvedDoc = resolveCadDocument(updated.data, 2);
    const holeTool = resolvedDoc.features.find((f) => f.id === 'hole-cylinder');
    expect(holeTool?.kind === 'cylinder' ? holeTool.radius : null).toBe(17);
  });

  it('detects direct and indirect cyclic parameter dependencies with clear error path', () => {
    const cyclic = {
      schemaVersion: 2,
      id: 'cyklus',
      name: 'Cyklický model',
      units: 'mm',
      parameters: {
        a: { label: 'A', value: 10, min: 1, max: 100, step: 1, unit: 'mm', expression: 'b + 1' },
        b: { label: 'B', value: 10, min: 1, max: 100, step: 1, unit: 'mm', expression: 'c * 2' },
        c: { label: 'C', value: 10, min: 1, max: 100, step: 1, unit: 'mm', expression: 'a / 2' },
      },
      features: [
        {
          id: 'box-1',
          name: 'Kvádr',
          kind: 'box',
          width: 'a',
          height: 10,
          depth: 10,
        },
      ],
    };

    const result = loadModelFromJson(JSON.stringify(cyclic));
    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.errors.some((e) => e.message.includes('Cyklická závislost'))).toBe(true);
    expect(result.errors.some((e) => e.message.includes('→'))).toBe(true);
  });

  it('builds a dependency graph linking parameters and features', () => {
    const doc = createBlockWithHoleDocument();
    const graph = buildDependencyGraph(doc);

    expect(graph.cycle).toBeNull();
    expect(graph.nodes['param:holeRadius']?.dependsOn).toEqual(['param:holeDiameter']);
    expect(graph.nodes['param:holeDiameter']?.usedBy).toContain('param:holeRadius');
    expect(graph.nodes['feature:hole-cylinder']?.dependsOn).toContain('param:holeRadius');
    expect(graph.nodes['feature:block-with-hole']?.dependsOn).toEqual([
      'feature:base-block',
      'feature:hole-cylinder',
    ]);
  });
});
