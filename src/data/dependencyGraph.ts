import type { ValidationIssue } from './errors';
import {
  evaluateAst,
  extractAstVariables,
  parseExpression,
  type ExpressionAst,
} from './expressions';
import type { CadDocument, CadFeature, ParameterDefinition, ScalarExpr } from './types';

export interface DependencyNode {
  readonly id: string;
  readonly kind: 'parameter' | 'feature';
  readonly dependsOn: readonly string[];
  readonly usedBy: readonly string[];
}

export interface DependencyGraph {
  readonly nodes: Readonly<Record<string, DependencyNode>>;
  readonly parameterOrder: readonly string[];
  readonly cycle: readonly string[] | null;
}

export type ParameterResolutionResult =
  | {
      readonly ok: true;
      readonly values: Readonly<Record<string, number>>;
      readonly order: readonly string[];
      readonly dependencies: Readonly<Record<string, readonly string[]>>;
    }
  | {
      readonly ok: false;
      readonly errors: readonly ValidationIssue[];
      readonly cycle: readonly string[] | null;
    };

function extractScalarExprVariables(expr: ScalarExpr): string[] {
  if (typeof expr === 'number') {
    return [];
  }
  if (typeof expr === 'string') {
    return Array.from(extractAstVariables(parseExpression(expr)));
  }
  return [expr.param];
}

function findCyclePath(
  names: readonly string[],
  deps: Readonly<Record<string, readonly string[]>>,
): readonly string[] | null {
  const state = new Map<string, 'visiting' | 'visited'>();
  const stack: string[] = [];

  const dfs = (name: string): readonly string[] | null => {
    state.set(name, 'visiting');
    stack.push(name);

    const neighbors = deps[name] ?? [];
    for (const next of neighbors) {
      if (!Object.prototype.hasOwnProperty.call(deps, next)) {
        continue;
      }
      const nextState = state.get(next);
      if (nextState === 'visiting') {
        const startIdx = stack.indexOf(next);
        return [...stack.slice(startIdx), next];
      }
      if (!nextState) {
        const found = dfs(next);
        if (found) {
          return found;
        }
      }
    }

    stack.pop();
    state.set(name, 'visited');
    return null;
  };

  for (const name of names) {
    if (!state.has(name)) {
      const cycle = dfs(name);
      if (cycle) {
        return cycle;
      }
    }
  }
  return null;
}

/**
 * Vyhodnotí všechny pojmenované parametry (včetně výrazových závislostí) v topologickém pořadí.
 * Okamžitě odhalí neznámé parametry, syntaktické chyby i cyklické závislosti.
 */
export function resolveParameters(
  parameters: Readonly<Record<string, ParameterDefinition>>,
): ParameterResolutionResult {
  const names = Object.keys(parameters);
  const errors: ValidationIssue[] = [];
  const astMap = new Map<string, ExpressionAst>();
  const dependencies: Record<string, string[]> = {};

  for (const name of names) {
    const def = parameters[name];
    if (!def || !def.expression) {
      dependencies[name] = [];
      continue;
    }

    try {
      const ast = parseExpression(def.expression);
      const vars = Array.from(extractAstVariables(ast));
      astMap.set(name, ast);
      dependencies[name] = vars;

      for (const ref of vars) {
        if (!Object.prototype.hasOwnProperty.call(parameters, ref)) {
          errors.push({
            path: `parameters.${name}.expression`,
            code: 'custom',
            message: `Neznámý parametr "${ref}" ve výrazu "${def.expression}".`,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Neplatný výraz';
      dependencies[name] = [];
      errors.push({
        path: `parameters.${name}.expression`,
        code: 'custom',
        message: `Chyba syntaxe výrazu parametru "${name}": ${msg}`,
      });
    }
  }

  const cycle = findCyclePath(names, dependencies);
  if (cycle) {
    errors.push({
      path: `parameters.${cycle[0] ?? 'root'}.expression`,
      code: 'custom',
      message: `Cyklická závislost parametrů: ${cycle.join(' → ')}.`,
    });
    return { ok: false, errors, cycle };
  }

  if (errors.length > 0) {
    return { ok: false, errors, cycle: null };
  }

  // Topologické seřazení parametrů (závislosti před závislými)
  const order: string[] = [];
  const visited = new Set<string>();
  const visit = (name: string): void => {
    if (visited.has(name)) return;
    visited.add(name);
    for (const dep of dependencies[name] ?? []) {
      visit(dep);
    }
    order.push(name);
  };
  for (const name of names) {
    visit(name);
  }

  const values: Record<string, number> = {};
  for (const name of order) {
    const def = parameters[name];
    if (!def) continue;
    const ast = astMap.get(name);
    if (!ast) {
      values[name] = def.value;
      continue;
    }

    try {
      values[name] = evaluateAst(ast, values);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chyba vyhodnocení';
      errors.push({
        path: `parameters.${name}.expression`,
        code: 'custom',
        message: `Nelze vyhodnotit parametr "${name}": ${msg}`,
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, cycle: null };
  }

  return { ok: true, values, order, dependencies };
}

function collectFeatureParamDeps(feature: CadFeature): string[] {
  const deps = new Set<string>();
  const add = (expr: ScalarExpr) => {
    try {
      for (const name of extractScalarExprVariables(expr)) {
        deps.add(name);
      }
    } catch {
      // Syntaktické chyby zachytí schéma při validaci.
    }
  };

  if (feature.kind === 'boolean') {
    return [];
  }
  if (feature.kind === 'fillet') {
    add(feature.radius);
    return Array.from(deps);
  }
  if (feature.kind === 'chamfer') {
    add(feature.distance);
    return Array.from(deps);
  }
  if (feature.kind === 'shell') {
    add(feature.thickness);
    return Array.from(deps);
  }

  feature.position.forEach(add);
  if (feature.kind === 'box') {
    add(feature.width);
    add(feature.height);
    add(feature.depth);
  } else if (feature.kind === 'cylinder') {
    add(feature.radius);
    add(feature.height);
  } else if (feature.kind === 'sphere') {
    add(feature.radius);
  } else if (feature.kind === 'extrude') {
    feature.profile.forEach(([x, y]) => {
      add(x);
      add(y);
    });
    add(feature.height);
  } else if (feature.kind === 'revolve') {
    feature.profile.forEach(([r, y]) => {
      add(r);
      add(y);
    });
    add(feature.angleDeg);
  }
  return Array.from(deps);
}

/**
 * Sestaví graf závislostí mezi parametry a prvky stromu historie.
 */
export function buildDependencyGraph(doc: CadDocument): DependencyGraph {
  const paramResult = resolveParameters(doc.parameters);
  const depMap = new Map<string, string[]>();
  const usedByMap = new Map<string, string[]>();
  const kinds = new Map<string, 'parameter' | 'feature'>();

  const ensure = (id: string, kind: 'parameter' | 'feature') => {
    if (!depMap.has(id)) depMap.set(id, []);
    if (!usedByMap.has(id)) usedByMap.set(id, []);
    kinds.set(id, kind);
  };

  for (const name of Object.keys(doc.parameters)) {
    ensure(`param:${name}`, 'parameter');
  }
  for (const feature of doc.features) {
    ensure(`feature:${feature.id}`, 'feature');
  }

  const link = (fromId: string, dependsOnId: string) => {
    const deps = depMap.get(fromId);
    if (deps && !deps.includes(dependsOnId)) {
      deps.push(dependsOnId);
    }
    const used = usedByMap.get(dependsOnId);
    if (used && !used.includes(fromId)) {
      used.push(fromId);
    }
  };

  for (const [name, def] of Object.entries(doc.parameters)) {
    if (!def.expression) continue;
    try {
      for (const depName of extractAstVariables(parseExpression(def.expression))) {
        link(`param:${name}`, `param:${depName}`);
      }
    } catch {
      // Neplatné výrazy jsou ohlášeny přes resolveParameters.
    }
  }

  for (const feature of doc.features) {
    if (feature.kind === 'boolean') {
      link(`feature:${feature.id}`, `feature:${feature.targetId}`);
      link(`feature:${feature.id}`, `feature:${feature.toolId}`);
    } else if (feature.kind === 'fillet' || feature.kind === 'chamfer' || feature.kind === 'shell') {
      link(`feature:${feature.id}`, `feature:${feature.targetId}`);
      for (const depName of collectFeatureParamDeps(feature)) {
        link(`feature:${feature.id}`, `param:${depName}`);
      }
    } else {
      for (const depName of collectFeatureParamDeps(feature)) {
        link(`feature:${feature.id}`, `param:${depName}`);
      }
    }
  }

  const nodes: Record<string, DependencyNode> = {};
  for (const [id, kind] of kinds.entries()) {
    nodes[id] = {
      id,
      kind,
      dependsOn: depMap.get(id) ?? [],
      usedBy: usedByMap.get(id) ?? [],
    };
  }

  return {
    nodes,
    parameterOrder: paramResult.ok ? paramResult.order : Object.keys(doc.parameters),
    cycle: paramResult.ok ? null : paramResult.cycle,
  };
}
