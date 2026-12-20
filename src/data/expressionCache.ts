import {
  evaluateAst,
  extractAstVariables,
  parseExpression,
  type ExpressionAst,
} from './expressions';

/**
 * Momentová mezipaměť (Memoization Cache) pro vyhodnocené geometrické výrazy.
 * Eliminuje redundantní AST parsování a vyhodnocování při opakovaných parametrických změnách
 * (např. plynulý posuvník šířky/výšky v editoru) a zajišťuje rychlou odezvu (60 FPS).
 */

export interface CacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly astEntries: number;
  readonly valueEntries: number;
}

export class MemoizedExpressionCache {
  private readonly maxEntries: number;
  private readonly astCache = new Map<string, { readonly ast: ExpressionAst; readonly vars: readonly string[] }>();
  private readonly valueCache = new Map<string, number>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(maxEntries = 2000) {
    this.maxEntries = maxEntries;
  }

  /**
   * Získá nebo naparsuje AST výrazu a extrahuje použité proměnné.
   */
  getOrParseAst(expression: string): { readonly ast: ExpressionAst; readonly vars: readonly string[] } {
    const cached = this.astCache.get(expression);
    if (cached) {
      return cached;
    }

    const ast = parseExpression(expression);
    const vars = Array.from(extractAstVariables(ast));
    const entry = { ast, vars };

    if (this.astCache.size >= this.maxEntries) {
      const firstKey = this.astCache.keys().next().value;
      if (firstKey) this.astCache.delete(firstKey);
    }
    this.astCache.set(expression, entry);
    return entry;
  }

  /**
   * Vyhodnotí výraz s využitím mezipaměti hodnot.
   * Klíč hodnoty je složen z výrazu a hodnot pouze těch proměnných, které se v něm skutečně vyskytují.
   */
  evaluate(expression: string, scope: Readonly<Record<string, number>>): number {
    const { ast, vars } = this.getOrParseAst(expression);

    // Klíč pro mezipaměť hodnot: "expr#var1=val1;var2=val2"
    let key = expression + '#';
    for (let i = 0; i < vars.length; i += 1) {
      const vName = vars[i]!;
      const vVal = scope[vName] ?? 0;
      key += `${vName}=${vVal};`;
    }

    const cachedVal = this.valueCache.get(key);
    if (cachedVal !== undefined) {
      this.hits += 1;
      return cachedVal;
    }

    this.misses += 1;
    const computedVal = evaluateAst(ast, scope);

    if (this.valueCache.size >= this.maxEntries) {
      const firstKey = this.valueCache.keys().next().value;
      if (firstKey) {
        this.valueCache.delete(firstKey);
        this.evictions += 1;
      }
    }
    this.valueCache.set(key, computedVal);
    return computedVal;
  }

  /**
   * Selektivní invalidace: smaže pouze záznamy závislé na změněných proměnných.
   */
  invalidateVariables(changedVars: readonly string[]): void {
    if (changedVars.length === 0) return;
    const changedSet = new Set(changedVars);

    // Procházíme klíče hodnotové mezipaměti a smažeme ty, které obsahují změněné proměnné
    for (const key of Array.from(this.valueCache.keys())) {
      const hashIdx = key.indexOf('#');
      if (hashIdx >= 0) {
        const varsPart = key.slice(hashIdx + 1);
        for (const cVar of changedSet) {
          if (varsPart.includes(`${cVar}=`)) {
            this.valueCache.delete(key);
            break;
          }
        }
      }
    }
  }

  clear(): void {
    this.astCache.clear();
    this.valueCache.clear();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  getStats(): CacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      astEntries: this.astCache.size,
      valueEntries: this.valueCache.size,
    };
  }
}

/** Globální singleton mezipaměti výrazů pro celou aplikaci */
export const globalExpressionCache = new MemoizedExpressionCache(3000);
