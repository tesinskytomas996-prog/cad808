import {
  evaluateAst,
  extractExpressionVariables,
  parseExpression,
  type ExpressionAst,
} from '../data/expressions';

/**
 * Modul pro definici uživatelských parametrů a bezpečně skriptovatelných
 * geometrických vazeb (využívá čistý AST parser ze `src/data/expressions`,
 * bez `eval()` nebo `new Function()`).
 */

export interface UserParameterDef {
  readonly id: string;
  readonly label: string;
  /** Číselná hodnota nebo výraz odkazující na ostatní parametry (např. "sirka - 2 * ram"). */
  readonly expression: string;
  readonly unit?: 'mm' | 'deg' | 'count' | 'ratio' | 'N' | 'Pa';
  readonly min?: number;
  readonly max?: number;
}

export interface ScriptedGeometricRule {
  readonly id: string;
  readonly label: string;
  /** Výraz, který se porovnává s prahem (např. "sirka / vyska" nebo "svetla_sirka"). */
  readonly expression: string;
  readonly operator: '>=' | '<=' | '>' | '<' | '==';
  readonly threshold: number;
  readonly message_cs: string;
}

export interface ParameterConstraintViolation {
  readonly ruleId: string;
  readonly message_cs: string;
  readonly actualValue: number;
  readonly threshold: number;
}

export interface UserParameterEvalResult {
  readonly valid: boolean;
  readonly values: Readonly<Record<string, number>>;
  readonly dependencies: Readonly<Record<string, readonly string[]>>;
  readonly evaluationOrder: readonly string[];
  readonly affectedParamIds: readonly string[];
  readonly ruleViolations: readonly ParameterConstraintViolation[];
  readonly errors: readonly string[];
}

function validateParamId(id: string): boolean {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(id);
}

/**
 * Vyhledá tranzitivní závislosti (parametry, které přímo či nepřímo závisí na `changedId`).
 */
export function collectDependentParameters(
  dependencies: Readonly<Record<string, readonly string[]>>,
  changedId: string,
): string[] {
  const reverse = new Map<string, string[]>();
  for (const [paramId, deps] of Object.entries(dependencies)) {
    for (const d of deps) {
      const list = reverse.get(d) ?? [];
      list.push(paramId);
      reverse.set(d, list);
    }
  }

  const visited = new Set<string>([changedId]);
  const queue = [changedId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of reverse.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return [...visited];
}

export class UserParametersEngine {
  private readonly params = new Map<string, UserParameterDef>();
  private readonly rules = new Map<string, ScriptedGeometricRule>();
  private lastValues: Record<string, number> = {};

  defineParameter(def: UserParameterDef): UserParameterEvalResult {
    if (!validateParamId(def.id)) {
      return {
        valid: false,
        values: { ...this.lastValues },
        dependencies: {},
        evaluationOrder: [],
        affectedParamIds: [],
        ruleViolations: [],
        errors: [`Neplatný identifikátor parametru "${def.id}" (povolena písmena, číslice a _).`],
      };
    }
    this.params.set(def.id, def);
    return this.evaluate(def.id);
  }

  setParameterExpression(id: string, expression: string): UserParameterEvalResult {
    const existing = this.params.get(id);
    if (!existing) {
      return {
        valid: false,
        values: { ...this.lastValues },
        dependencies: {},
        evaluationOrder: [],
        affectedParamIds: [],
        ruleViolations: [],
        errors: [`Parametr "${id}" neexistuje.`],
      };
    }
    this.params.set(id, { ...existing, expression });
    return this.evaluate(id);
  }

  defineRule(rule: ScriptedGeometricRule): UserParameterEvalResult {
    this.rules.set(rule.id, rule);
    return this.evaluate();
  }

  removeRule(ruleId: string): void {
    this.rules.delete(ruleId);
  }

  listParameters(): readonly UserParameterDef[] {
    return [...this.params.values()];
  }

  getValue(id: string): number | undefined {
    return this.lastValues[id];
  }

  evaluate(changedParamId?: string): UserParameterEvalResult {
    const errors: string[] = [];
    const asts = new Map<string, ExpressionAst>();
    const deps: Record<string, readonly string[]> = {};

    for (const [id, def] of this.params.entries()) {
      try {
        asts.set(id, parseExpression(def.expression));
        const vars = extractExpressionVariables(def.expression).filter(
          (v) => v !== 'pi' && v !== 'PI',
        );
        deps[id] = vars;
        for (const v of vars) {
          if (!this.params.has(v)) {
            errors.push(`Parametr "${id}" odkazuje na nedefinovaný parametr "${v}".`);
          }
        }
      } catch (err) {
        errors.push(`Chyba syntaxe v parametru "${id}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (errors.length > 0) {
      return {
        valid: false,
        values: { ...this.lastValues },
        dependencies: deps,
        evaluationOrder: [],
        affectedParamIds: [],
        ruleViolations: [],
        errors,
      };
    }

    // Topologické řazení s detekcí cyklů
    const order: string[] = [];
    const state = new Map<string, 'visiting' | 'visited'>();
    const stack: string[] = [];

    const visit = (id: string): boolean => {
      const s = state.get(id);
      if (s === 'visiting') {
        const start = stack.indexOf(id);
        const cycle = [...stack.slice(Math.max(0, start)), id].join(' → ');
        errors.push(`Detekován cyklus v uživatelských parametrech: ${cycle}`);
        return false;
      }
      if (s === 'visited') return true;
      state.set(id, 'visiting');
      stack.push(id);
      for (const depId of deps[id] ?? []) {
        if (!visit(depId)) return false;
      }
      stack.pop();
      state.set(id, 'visited');
      order.push(id);
      return true;
    };

    for (const id of this.params.keys()) {
      if (!visit(id)) {
        return {
          valid: false,
          values: { ...this.lastValues },
          dependencies: deps,
          evaluationOrder: [],
          affectedParamIds: [],
          ruleViolations: [],
          errors,
        };
      }
    }

    // Vyhodnocení v topologickém pořadí
    const nextValues: Record<string, number> = {};
    for (const id of order) {
      const ast = asts.get(id)!;
      const def = this.params.get(id)!;
      try {
        const val = evaluateAst(ast, nextValues);
        if (!Number.isFinite(val)) {
          errors.push(`Parametr "${id}" vyhodnotil nekonečnou hodnotu.`);
          continue;
        }
        if (def.min !== undefined && val < def.min) {
          errors.push(`Parametr "${id}" (${val}) je pod minimem (${def.min}).`);
        }
        if (def.max !== undefined && val > def.max) {
          errors.push(`Parametr "${id}" (${val}) je nad maximem (${def.max}).`);
        }
        nextValues[id] = val;
      } catch (err) {
        errors.push(`Chyba výpočtu parametru "${id}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Vyhodnocení uživatelských geometrických pravidel
    const ruleViolations: ParameterConstraintViolation[] = [];
    for (const rule of this.rules.values()) {
      try {
        const ruleAst = parseExpression(rule.expression);
        const actual = evaluateAst(ruleAst, nextValues);
        const ok =
          rule.operator === '>='
            ? actual >= rule.threshold - 1e-9
            : rule.operator === '<='
              ? actual <= rule.threshold + 1e-9
              : rule.operator === '>'
                ? actual > rule.threshold
                : rule.operator === '<'
                  ? actual < rule.threshold
                  : Math.abs(actual - rule.threshold) <= 1e-6;
        if (!ok) {
          ruleViolations.push({
            ruleId: rule.id,
            message_cs: rule.message_cs,
            actualValue: Math.round(actual * 1000) / 1000,
            threshold: rule.threshold,
          });
        }
      } catch (err) {
        errors.push(`Chyba v pravidle "${rule.id}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (errors.length === 0) {
      this.lastValues = nextValues;
    }

    const affectedParamIds = changedParamId
      ? collectDependentParameters(deps, changedParamId)
      : order;

    return {
      valid: errors.length === 0 && ruleViolations.length === 0,
      values: errors.length === 0 ? nextValues : { ...this.lastValues },
      dependencies: deps,
      evaluationOrder: order,
      affectedParamIds,
      ruleViolations,
      errors,
    };
  }
}
