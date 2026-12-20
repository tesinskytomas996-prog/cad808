import { computeSourceHash } from '../adapters/profileSource';
import { evaluateExpression } from '../expressions';
import type { SlotCatalog } from './catalogValidator';
import type {
  AllowanceApplicability,
  AllowanceOutputTarget,
  AllowanceProvenance,
  AllowanceSide,
  AllowanceSlot,
  AllowanceToleranceSpec,
  AllowanceUnit,
  AllowanceValidationIssue,
  SystemAllowanceEntry,
  SystemAllowanceSet,
} from './generatedSchemas';

/**
 * KROK 17A — Čistý resolver matice vůlí, překrytí a tolerancí.
 * - Vybírá záznam s nejvyšší specifičností (nejvíce splněných podmínek + přesná shoda strany).
 * - Dva záznamy stejné specifičnosti s různou hodnotou => E_ALLOWANCE_CONFLICT.
 * - Chybějící nebo prázdný (null) záznam => E_ALLOWANCE_MISSING (nikdy výchozí hodnota).
 * - Deterministická cache podle hashe (slot, strana, kontext, hash záznamu).
 */

export interface AllowanceResolutionContext {
  readonly openingType?: string;
  readonly sashType?: string;
  readonly hardwareSystem?: string;
  readonly glassThickness_mm?: number;
  readonly sashWidth_mm?: number;
  readonly sashHeight_mm?: number;
  readonly sashWeight_kg?: number;
  readonly finish?: string;
  readonly systemVariant?: string;
  readonly params?: Readonly<Record<string, number>>;
}

export interface AllowanceResolvedSuccess {
  readonly ok: true;
  readonly slot: AllowanceSlot;
  readonly entry: SystemAllowanceEntry;
  readonly entryHash: string;
  readonly cacheKey: string;
  readonly cached: boolean;
  readonly side: AllowanceSide;
  readonly value: number;
  readonly tolerance: AllowanceToleranceSpec | null;
  readonly unit: AllowanceUnit;
  readonly provenance: AllowanceProvenance;
  readonly approximate: boolean;
  readonly warnings: readonly AllowanceValidationIssue[];
}

export interface AllowanceResolvedFailure {
  readonly ok: false;
  readonly slot: AllowanceSlot | null;
  readonly side: AllowanceSide;
  readonly cacheKey: string;
  readonly cached: boolean;
  readonly issue: AllowanceValidationIssue;
  readonly approximate: true;
  readonly blockedOutputs: readonly AllowanceOutputTarget[];
}

export type AllowanceResolveResult = AllowanceResolvedSuccess | AllowanceResolvedFailure;

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
}

export function computeAllowanceEntryHash(entry: SystemAllowanceEntry): string {
  return computeSourceHash(canonicalStringify(entry));
}

export function computeSystemAllowanceSetHash(set: SystemAllowanceSet): string {
  return computeSourceHash(
    canonicalStringify({
      schemaVersion: set.schemaVersion,
      systemId: set.systemId,
      isFixture: set.isFixture,
      rounding: set.rounding,
      entries: set.entries,
    }),
  );
}

export function computeAllowanceCacheKey(
  slotId: string,
  side: AllowanceSide,
  context: AllowanceResolutionContext,
  setOrEntryHash: string,
): string {
  return computeSourceHash(
    canonicalStringify({
      slotId,
      side,
      context,
      hash: setOrEntryHash,
    }),
  );
}

export class AllowanceResolverCache {
  private readonly store = new Map<string, AllowanceResolveResult>();

  get(key: string): AllowanceResolveResult | undefined {
    return this.store.get(key);
  }

  set(key: string, result: AllowanceResolveResult): void {
    this.store.set(key, result);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

function makeIssue(
  code: AllowanceValidationIssue['code'],
  severity: 'error' | 'warning',
  path: string,
  messageCs: string,
  messageEn: string,
  hint: string,
  slotId: string | null,
): AllowanceValidationIssue {
  return {
    code,
    severity,
    path,
    message_cs: messageCs,
    message_en: messageEn,
    hint,
    slotId,
  };
}

function matchesNumericRange(
  actual: number | undefined,
  range: { readonly min?: number | null; readonly max?: number | null } | undefined,
): { readonly matched: boolean; readonly conditionActive: boolean } {
  if (!range || (range.min == null && range.max == null)) {
    return { matched: true, conditionActive: false };
  }
  if (actual === undefined || !Number.isFinite(actual)) {
    return { matched: false, conditionActive: true };
  }
  if (range.min != null && actual < range.min) {
    return { matched: false, conditionActive: true };
  }
  if (range.max != null && actual > range.max) {
    return { matched: false, conditionActive: true };
  }
  return { matched: true, conditionActive: true };
}

function evaluateApplicability(
  app: AllowanceApplicability,
  context: AllowanceResolutionContext,
): { readonly matched: boolean; readonly conditionCount: number } {
  let conditionCount = 0;

  const stringChecks: ReadonlyArray<readonly [string | null | undefined, string | undefined]> = [
    [app.openingType, context.openingType],
    [app.sashType, context.sashType],
    [app.hardwareSystem, context.hardwareSystem],
    [app.finish, context.finish],
    [app.systemVariant, context.systemVariant],
  ];

  for (const [expected, actual] of stringChecks) {
    if (expected != null && expected !== '') {
      conditionCount += 1;
      if (actual !== expected) {
        return { matched: false, conditionCount };
      }
    }
  }

  const rangeChecks: ReadonlyArray<
    readonly [
      number | undefined,
      { readonly min?: number | null; readonly max?: number | null } | undefined,
    ]
  > = [
    [context.glassThickness_mm, app.glassThickness_mm],
    [context.sashWidth_mm, app.sashWidth_mm],
    [context.sashHeight_mm, app.sashHeight_mm],
  ];

  for (const [actual, range] of rangeChecks) {
    const res = matchesNumericRange(actual, range);
    if (res.conditionActive) {
      conditionCount += 1;
      if (!res.matched) {
        return { matched: false, conditionCount };
      }
    }
  }

  return { matched: true, conditionCount };
}

function evaluateEntryNumericValue(
  entry: SystemAllowanceEntry,
  context: AllowanceResolutionContext,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly issue: AllowanceValidationIssue } {
  const valSpec = entry.value;
  if (!valSpec) {
    return {
      ok: false,
      issue: makeIssue(
        'E_ALLOWANCE_MISSING',
        'error',
        `/entries/${entry.slotId}`,
        `Záznam pro slot "${entry.slotId}" má prázdnou hodnotu (null).`,
        `Entry for slot "${entry.slotId}" has null value.`,
        'Doplň hodnotu z katalogu Cortizo.',
        entry.slotId,
      ),
    };
  }

  if (valSpec.expr && valSpec.expr.trim().length > 0) {
    const scope: Record<string, number> = {
      nominal: valSpec.nominal,
      ...(context.params ?? {}),
    };
    if (context.glassThickness_mm !== undefined) {
      scope.glassThickness_mm = context.glassThickness_mm;
    }
    if (context.sashWidth_mm !== undefined) {
      scope.sashWidth_mm = context.sashWidth_mm;
    }
    if (context.sashHeight_mm !== undefined) {
      scope.sashHeight_mm = context.sashHeight_mm;
    }
    if (context.sashWeight_kg !== undefined) {
      scope.sashWeight_kg = context.sashWeight_kg;
    }

    try {
      const evaluated = evaluateExpression(valSpec.expr, scope);
      return { ok: true, value: evaluated };
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'chyba výrazu';
      return {
        ok: false,
        issue: makeIssue(
          'E_ALLOWANCE_EXPRESSION_INVALID',
          'error',
          `/entries/${entry.slotId}/value/expr`,
          `Nelze vyhodnotit výraz "${valSpec.expr}" pro slot "${entry.slotId}": ${detail}`,
          `Cannot evaluate expression "${valSpec.expr}" for slot "${entry.slotId}": ${detail}`,
          'Ověř parametry kontextu a syntaxi výrazu.',
          entry.slotId,
        ),
      };
    }
  }

  return { ok: true, value: valSpec.nominal };
}

function areTolerancesEqual(
  a: AllowanceToleranceSpec | null,
  b: AllowanceToleranceSpec | null,
): boolean {
  return canonicalStringify(a) === canonicalStringify(b);
}

function formatContextSummary(context: AllowanceResolutionContext): string {
  const parts: string[] = [];
  if (context.openingType) parts.push(`openingType=${context.openingType}`);
  if (context.sashType) parts.push(`sashType=${context.sashType}`);
  if (context.hardwareSystem) parts.push(`hardware=${context.hardwareSystem}`);
  if (context.glassThickness_mm !== undefined) parts.push(`glass=${context.glassThickness_mm}mm`);
  if (context.sashWidth_mm !== undefined) parts.push(`sashW=${context.sashWidth_mm}mm`);
  if (context.sashHeight_mm !== undefined) parts.push(`sashH=${context.sashHeight_mm}mm`);
  if (context.finish) parts.push(`finish=${context.finish}`);
  if (context.systemVariant) parts.push(`variant=${context.systemVariant}`);
  return parts.length > 0 ? parts.join(', ') : 'obecný kontext';
}

export function resolveAllowance(
  slotId: string,
  side: AllowanceSide,
  context: AllowanceResolutionContext,
  catalog: SlotCatalog,
  allowanceSet: SystemAllowanceSet,
  cache?: AllowanceResolverCache,
): AllowanceResolveResult {
  const setHash = computeSystemAllowanceSetHash(allowanceSet);
  const cacheKey = computeAllowanceCacheKey(slotId, side, context, setHash);

  if (cache) {
    const hit = cache.get(cacheKey);
    if (hit) {
      return hit.ok ? { ...hit, cached: true } : { ...hit, cached: true };
    }
  }

  const slot = catalog.slotsById[slotId];
  if (!slot) {
    const failure: AllowanceResolvedFailure = {
      ok: false,
      slot: null,
      side,
      cacheKey,
      cached: false,
      issue: makeIssue(
        'E_SLOT_UNDEFINED',
        'error',
        `/slots/${slotId}`,
        `Neznámý slot "${slotId}" — není definován v katalogu slotů.`,
        `Undefined slot "${slotId}" — not present in slot catalog.`,
        'Přidej definici slotu do slots/*.yaml nebo oprav dotazovaný slotId.',
        slotId,
      ),
      approximate: true,
      blockedOutputs: ['exact_cuts', 'glass_order', 'cutting_optimization', 'simulation', 'export_saw'],
    };
    cache?.set(cacheKey, failure);
    return failure;
  }

  if (!slot.sides.includes(side)) {
    const failure: AllowanceResolvedFailure = {
      ok: false,
      slot,
      side,
      cacheKey,
      cached: false,
      issue: makeIssue(
        'E_ALLOWANCE_SIDE_INVALID',
        'error',
        `/slots/${slotId}/sides`,
        `Strana "${side}" není pro slot "${slotId}" povolena (povoleno: ${slot.sides.join(', ')}).`,
        `Side "${side}" is not valid for slot "${slotId}" (allowed: ${slot.sides.join(', ')}).`,
        `Použij povolenou stranu: ${slot.sides.join(', ')}.`,
        slotId,
      ),
      approximate: true,
      blockedOutputs: slot.requiredFor,
    };
    cache?.set(cacheKey, failure);
    return failure;
  }

  interface ScoredCandidate {
    readonly entry: SystemAllowanceEntry;
    readonly specificity: number;
  }

  const candidates: ScoredCandidate[] = [];
  for (const entry of allowanceSet.entries) {
    if (entry.slotId !== slotId) continue;
    const entrySide: AllowanceSide = entry.side ?? 'all';
    const sideMatches = entrySide === side || entrySide === 'all';
    if (!sideMatches) continue;

    const appEval = evaluateApplicability(entry.applicability, context);
    if (!appEval.matched) continue;

    const exactSideBonus = side !== 'all' && entrySide === side ? 1 : 0;
    const specificity = appEval.conditionCount * 2 + exactSideBonus;
    candidates.push({ entry, specificity });
  }

  if (candidates.length === 0) {
    const failure: AllowanceResolvedFailure = {
      ok: false,
      slot,
      side,
      cacheKey,
      cached: false,
      issue: makeIssue(
        'E_ALLOWANCE_MISSING',
        'error',
        `/allowances/${slotId}`,
        `Chybí záznam v matici pro systém "${allowanceSet.systemId}", slot "${slotId}", strana "${side}" (${formatContextSummary(context)}). Výchozí hodnota se nedoplňuje.`,
        `Missing allowance entry for "${allowanceSet.systemId}", slot "${slotId}", side "${side}".`,
        'Doplň hodnotu a zdroj z katalogu Cortizo do systems/<id>/allowances.yaml.',
        slotId,
      ),
      approximate: true,
      blockedOutputs: slot.requiredFor,
    };
    cache?.set(cacheKey, failure);
    return failure;
  }

  let maxSpecificity = -1;
  for (const cand of candidates) {
    if (cand.specificity > maxSpecificity) {
      maxSpecificity = cand.specificity;
    }
  }
  const topCandidates = candidates.filter((c) => c.specificity === maxSpecificity);

  // Vyhodnoť nejlepší kandidáty a ověř konflikty
  const evaluatedTop: Array<{
    readonly entry: SystemAllowanceEntry;
    readonly value: number;
  }> = [];

  for (const cand of topCandidates) {
    if (cand.entry.value === null || cand.entry.provenance.status === 'missing') {
      continue;
    }
    const evalRes = evaluateEntryNumericValue(cand.entry, context);
    if (!evalRes.ok) {
      const failure: AllowanceResolvedFailure = {
        ok: false,
        slot,
        side,
        cacheKey,
        cached: false,
        issue: evalRes.issue,
        approximate: true,
        blockedOutputs: slot.requiredFor,
      };
      cache?.set(cacheKey, failure);
      return failure;
    }
    evaluatedTop.push({ entry: cand.entry, value: evalRes.value });
  }

  if (evaluatedTop.length === 0) {
    const failure: AllowanceResolvedFailure = {
      ok: false,
      slot,
      side,
      cacheKey,
      cached: false,
      issue: makeIssue(
        'E_ALLOWANCE_MISSING',
        'error',
        `/allowances/${slotId}`,
        `Slot "${slotId}" (strana "${side}", ${formatContextSummary(context)}) má v systému "${allowanceSet.systemId}" stav "missing" / hodnotu null.`,
        `Slot "${slotId}" (side "${side}") is marked missing/null in system "${allowanceSet.systemId}".`,
        'Vyplň ověřenou hodnotu z katalogu Cortizo včetně čísla strany.',
        slotId,
      ),
      approximate: true,
      blockedOutputs: slot.requiredFor,
    };
    cache?.set(cacheKey, failure);
    return failure;
  }

  const first = evaluatedTop[0];
  if (!first) {
    const failure: AllowanceResolvedFailure = {
      ok: false,
      slot,
      side,
      cacheKey,
      cached: false,
      issue: makeIssue(
        'E_ALLOWANCE_MISSING',
        'error',
        `/allowances/${slotId}`,
        `Chybí hodnota pro slot "${slotId}".`,
        `Missing value for slot "${slotId}".`,
        'Doplň hodnotu z katalogu.',
        slotId,
      ),
      approximate: true,
      blockedOutputs: slot.requiredFor,
    };
    cache?.set(cacheKey, failure);
    return failure;
  }

  for (let i = 1; i < evaluatedTop.length; i += 1) {
    const other = evaluatedTop[i];
    if (!other) continue;
    const valueDiff = Math.abs(other.value - first.value) > 1e-6;
    const tolDiff = !areTolerancesEqual(
      other.entry.value?.tolerance ?? null,
      first.entry.value?.tolerance ?? null,
    );
    if (valueDiff || tolDiff) {
      const failure: AllowanceResolvedFailure = {
        ok: false,
        slot,
        side,
        cacheKey,
        cached: false,
        issue: makeIssue(
          'E_ALLOWANCE_CONFLICT',
          'error',
          `/allowances/${slotId}`,
          `Konflikt záznamů stejné specifičnosti (${maxSpecificity}) pro slot "${slotId}", strana "${side}" (${formatContextSummary(context)}): ${first.value} vs ${other.value}.`,
          `Conflict between equally specific entries for slot "${slotId}", side "${side}": ${first.value} vs ${other.value}.`,
          'Upřesni podmínky applicability nebo odstraň duplicitní záznam.',
          slotId,
        ),
        approximate: true,
        blockedOutputs: slot.requiredFor,
      };
      cache?.set(cacheKey, failure);
      return failure;
    }
  }

  const chosenEntry = first.entry;
  const chosenValue = first.value;
  const chosenSpec = chosenEntry.value;
  if (!chosenSpec) {
    const failure: AllowanceResolvedFailure = {
      ok: false,
      slot,
      side,
      cacheKey,
      cached: false,
      issue: makeIssue(
        'E_ALLOWANCE_MISSING',
        'error',
        `/allowances/${slotId}`,
        `Slot "${slotId}" nemá hodnotu.`,
        `Slot "${slotId}" has no value.`,
        'Doplň hodnotu z katalogu.',
        slotId,
      ),
      approximate: true,
      blockedOutputs: slot.requiredFor,
    };
    cache?.set(cacheKey, failure);
    return failure;
  }

  if (chosenSpec.unit !== slot.unit) {
    const failure: AllowanceResolvedFailure = {
      ok: false,
      slot,
      side,
      cacheKey,
      cached: false,
      issue: makeIssue(
        'E_ALLOWANCE_UNIT_MISMATCH',
        'error',
        `/allowances/${slotId}/value/unit`,
        `Nesoulad jednotky u slotu "${slotId}": očekáváno "${slot.unit}", zadáno "${chosenSpec.unit}".`,
        `Unit mismatch for slot "${slotId}": expected "${slot.unit}", got "${chosenSpec.unit}".`,
        `Uprav jednotku záznamu na "${slot.unit}".`,
        slotId,
      ),
      approximate: true,
      blockedOutputs: slot.requiredFor,
    };
    cache?.set(cacheKey, failure);
    return failure;
  }

  if (!slot.allowNegative && chosenValue < 0) {
    const failure: AllowanceResolvedFailure = {
      ok: false,
      slot,
      side,
      cacheKey,
      cached: false,
      issue: makeIssue(
        'E_ALLOWANCE_NEGATIVE_FORBIDDEN',
        'error',
        `/allowances/${slotId}/value/nominal`,
        `Slot "${slotId}" nepovoluje zápornou hodnotu (získáno ${chosenValue} ${slot.unit}).`,
        `Slot "${slotId}" does not allow negative values (got ${chosenValue} ${slot.unit}).`,
        'Zadej nezápornou hodnotu.',
        slotId,
      ),
      approximate: true,
      blockedOutputs: slot.requiredFor,
    };
    cache?.set(cacheKey, failure);
    return failure;
  }

  const warnings: AllowanceValidationIssue[] = [];
  if (chosenEntry.provenance.status === 'needs_review') {
    warnings.push(
      makeIssue(
        'W_ALLOWANCE_NEEDS_REVIEW',
        'warning',
        `/allowances/${slotId}/provenance/status`,
        `Hodnota slotu "${slotId}" má stav "needs_review" — ověř podle katalogu.`,
        `Slot "${slotId}" value has status "needs_review".`,
        'Ověř údaj v katalogu a potvrď jej.',
        slotId,
      ),
    );
  }
  if (chosenSpec.tolerance === null) {
    warnings.push(
      makeIssue(
        'W_TOLERANCE_MISSING',
        'warning',
        `/allowances/${slotId}/value/tolerance`,
        `Slot "${slotId}" má vyplněný nominál bez výrobní tolerance (tolerance: null).`,
        `Slot "${slotId}" has nominal value without tolerance (tolerance: null).`,
        'Doplň výrobní toleranci z katalogu nebo normy EN 12020-2.',
        slotId,
      ),
    );
  }

  const entryHash = computeAllowanceEntryHash(chosenEntry);
  const resolvedKey = computeAllowanceCacheKey(slotId, side, context, entryHash);
  const approximate =
    allowanceSet.isFixture ||
    chosenEntry.provenance.status === 'needs_review' ||
    !chosenEntry.provenance.source.document;

  const success: AllowanceResolvedSuccess = {
    ok: true,
    slot,
    entry: chosenEntry,
    entryHash,
    cacheKey: resolvedKey,
    cached: false,
    side,
    value: chosenValue,
    tolerance: chosenSpec.tolerance,
    unit: chosenSpec.unit,
    provenance: chosenEntry.provenance,
    approximate,
    warnings,
  };
  cache?.set(cacheKey, success);
  return success;
}
