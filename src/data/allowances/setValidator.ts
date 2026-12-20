import { parseExpression } from '../expressions';
import type { SlotCatalog } from './catalogValidator';
import { computeAllOutputsCompleteness, type SystemAllowancesReadinessSummary } from './completeness';
import {
  type AllowanceSide,
  type AllowanceValidationIssue,
  type SystemAllowanceEntry,
  type SystemAllowanceSet,
} from './generatedSchemas';
import { computeSystemAllowanceSetHash } from './resolver';
import { isRoundingRuleComplete } from './rounding';

/**
 * KROK 17A + 17B — Validátor matice vůlí konkrétního systému (`SystemAllowanceSet`) proti katalogu slotů.
 * Kontroluje definici slotů, strany, jednotky, záporné hodnoty, zdroje, tolerance a zaokrouhlení.
 */

export interface AllowanceSetValidationOutcome {
  readonly ok: boolean;
  readonly systemId: string;
  readonly setHash: string;
  readonly approximate: boolean;
  readonly issues: readonly AllowanceValidationIssue[];
  readonly readiness: SystemAllowancesReadinessSummary;
}

function makeIssue(
  code: AllowanceValidationIssue['code'],
  severity: 'error' | 'warning',
  path: string,
  messageCs: string,
  messageEn: string,
  hint: string,
  slotId: string | null = null,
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

function isRangeSatisfiable(
  range: { readonly min?: number | null; readonly max?: number | null } | undefined,
): boolean {
  if (!range || range.min == null || range.max == null) {
    return true;
  }
  return range.min <= range.max;
}

function validateEntryTolerance(
  entry: SystemAllowanceEntry,
  index: number,
): AllowanceValidationIssue | null {
  const tol = entry.value?.tolerance;
  if (!tol) return null;
  if ('min' in tol && tol.min > tol.max) {
    return makeIssue(
      'E_ALLOWANCE_TOLERANCE_INVALID',
      'error',
      `/entries/${index}/value/tolerance`,
      `Tolerance u slotu "${entry.slotId}" má min (${tol.min}) > max (${tol.max}).`,
      `Tolerance on slot "${entry.slotId}" has min (${tol.min}) > max (${tol.max}).`,
      'Oprav dolní a horní mez tolerance tak, aby platilo min <= max.',
      entry.slotId,
    );
  }
  return null;
}

export function validateSystemAllowanceSet(
  allowanceSet: SystemAllowanceSet,
  catalog: SlotCatalog,
  familyId?: string,
): AllowanceSetValidationOutcome {
  const issues: AllowanceValidationIssue[] = [];
  const seenBucketKeys = new Map<string, number>();

  for (let idx = 0; idx < allowanceSet.entries.length; idx += 1) {
    const entry = allowanceSet.entries[idx];
    if (!entry) continue;

    const slot = catalog.slotsById[entry.slotId];
    if (!slot) {
      issues.push(
        makeIssue(
          'E_SLOT_UNDEFINED',
          'error',
          `/entries/${idx}/slotId`,
          `Záznam odkazuje na nedefinovaný slot "${entry.slotId}".`,
          `Entry references undefined slot "${entry.slotId}".`,
          'Definuj slot v katalogu slots/*.yaml nebo oprav slotId.',
          entry.slotId,
        ),
      );
      continue;
    }

    const side: AllowanceSide = entry.side ?? 'all';
    if (!slot.sides.includes(side)) {
      issues.push(
        makeIssue(
          'E_ALLOWANCE_SIDE_INVALID',
          'error',
          `/entries/${idx}/side`,
          `Strana "${side}" není povolena pro slot "${slot.id}" (povoleno: ${slot.sides.join(', ')}).`,
          `Side "${side}" is invalid for slot "${slot.id}".`,
          `Použij povolenou stranu: ${slot.sides.join(', ')}.`,
          slot.id,
        ),
      );
    }

    if (
      !isRangeSatisfiable(entry.applicability.glassThickness_mm) ||
      !isRangeSatisfiable(entry.applicability.sashWidth_mm) ||
      !isRangeSatisfiable(entry.applicability.sashHeight_mm)
    ) {
      issues.push(
        makeIssue(
          'E_ALLOWANCE_UNSATISFIABLE_CONDITION',
          'error',
          `/entries/${idx}/applicability`,
          `Podmínka platnosti u slotu "${slot.id}" je nesplnitelná (min > max).`,
          `Unsatisfiable applicability condition on slot "${slot.id}" (min > max).`,
          'Zkontroluj rozsahy tloušťky skla a rozměrů křídla.',
          slot.id,
        ),
      );
    }

    const bucketKey = `${slot.id}|${side}|${JSON.stringify(entry.applicability)}`;
    const prevIdx = seenBucketKeys.get(bucketKey);
    if (prevIdx !== undefined) {
      const prevEntry = allowanceSet.entries[prevIdx];
      const prevVal = prevEntry?.value?.nominal;
      const curVal = entry.value?.nominal;
      if (prevVal !== undefined && curVal !== undefined && Math.abs(prevVal - curVal) > 1e-6) {
        issues.push(
          makeIssue(
            'E_ALLOWANCE_CONFLICT',
            'error',
            `/entries/${idx}`,
            `Konflikt záznamů stejné specifičnosti pro slot "${slot.id}" (strana "${side}"): ${prevVal} vs ${curVal}.`,
            `Conflicting entries of identical specificity for slot "${slot.id}" (side "${side}").`,
            'Rozliš podmínky applicability nebo odstraň duplicitní záznam.',
            slot.id,
          ),
        );
      } else {
        issues.push(
          makeIssue(
            'E_ALLOWANCE_DUPLICATE',
            'error',
            `/entries/${idx}`,
            `Duplicitní záznam pro slot "${slot.id}", stranu "${side}" a shodnou podmínku platnosti.`,
            `Duplicate entry for slot "${slot.id}", side "${side}", and identical applicability.`,
            'Odstraň duplicitní položku z matice.',
            slot.id,
          ),
        );
      }
    } else {
      seenBucketKeys.set(bucketKey, idx);
    }

    if (entry.provenance.status === 'verified') {
      if (!entry.provenance.enteredBy || !entry.provenance.enteredAt) {
        issues.push(
          makeIssue(
            'E_ALLOWANCE_VERIFIED_WITHOUT_AUTHOR',
            'error',
            `/entries/${idx}/provenance`,
            `Záznam slotu "${slot.id}" má stav "verified", ale chybí enteredBy nebo enteredAt.`,
            `Verified entry for slot "${slot.id}" is missing enteredBy or enteredAt.`,
            'Uveď autora ověření a časové razítko ISO.',
            slot.id,
          ),
        );
      }
    }

    if (entry.value === null || entry.provenance.status === 'missing') {
      continue;
    }

    if (!allowanceSet.isFixture && !entry.provenance.source.document) {
      issues.push(
        makeIssue(
          'E_ALLOWANCE_SOURCE_MISSING',
          'error',
          `/entries/${idx}/provenance/source/document`,
          `Vyplněná hodnota slotu "${slot.id}" nemá uveden zdrojový katalog (document).`,
          `Filled value for slot "${slot.id}" lacks source document reference.`,
          'Doplň název dokumentu katalogu Cortizo a číslo strany.',
          slot.id,
        ),
      );
    }

    if (entry.value.unit !== slot.unit) {
      issues.push(
        makeIssue(
          'E_ALLOWANCE_UNIT_MISMATCH',
          'error',
          `/entries/${idx}/value/unit`,
          `Nesoulad jednotky slotu "${slot.id}": katalog očekává "${slot.unit}", zadáno "${entry.value.unit}".`,
          `Unit mismatch on slot "${slot.id}": expected "${slot.unit}", got "${entry.value.unit}".`,
          `Změň jednotku na "${slot.unit}".`,
          slot.id,
        ),
      );
    }

    if (!slot.allowNegative && entry.value.nominal < 0) {
      issues.push(
        makeIssue(
          'E_ALLOWANCE_NEGATIVE_FORBIDDEN',
          'error',
          `/entries/${idx}/value/nominal`,
          `Slot "${slot.id}" nepovoluje zápornou hodnotu (${entry.value.nominal}).`,
          `Slot "${slot.id}" forbids negative nominal value (${entry.value.nominal}).`,
          'Zadej nezápornou hodnotu z katalogu.',
          slot.id,
        ),
      );
    }

    if (entry.value.expr && entry.value.expr.trim().length > 0) {
      try {
        parseExpression(entry.value.expr);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'chyba syntaxe výrazu';
        issues.push(
          makeIssue(
            'E_ALLOWANCE_EXPRESSION_INVALID',
            'error',
            `/entries/${idx}/value/expr`,
            `Neplatný výraz u slotu "${slot.id}": ${msg}`,
            `Invalid expression on slot "${slot.id}": ${msg}`,
            'Oprav syntaxi vzorce.',
            slot.id,
          ),
        );
      }
    }

    const tolIssue = validateEntryTolerance(entry, idx);
    if (tolIssue) {
      issues.push(tolIssue);
    }

    if (
      allowanceSet.profileMaxWidthHint_mm != null &&
      slot.unit === 'mm' &&
      slot.kind !== 'limit' &&
      entry.value.nominal > allowanceSet.profileMaxWidthHint_mm
    ) {
      issues.push(
        makeIssue(
          'W_ALLOWANCE_EXCEEDS_PROFILE_WIDTH',
          'warning',
          `/entries/${idx}/value/nominal`,
          `Hodnota ${entry.value.nominal} mm u slotu "${slot.id}" převyšuje šířku profilu (${allowanceSet.profileMaxWidthHint_mm} mm).`,
          `Value ${entry.value.nominal} mm on "${slot.id}" exceeds profile width hint (${allowanceSet.profileMaxWidthHint_mm} mm).`,
          'Zkontroluj zadanou hodnotu proti katalogu Cortizo.',
          slot.id,
        ),
      );
    }

    if (entry.provenance.status === 'needs_review') {
      issues.push(
        makeIssue(
          'W_ALLOWANCE_NEEDS_REVIEW',
          'warning',
          `/entries/${idx}/provenance/status`,
          `Položka slotu "${slot.id}" čeká na kontrolu ("needs_review").`,
          `Entry for slot "${slot.id}" is marked "needs_review".`,
          'Ověř údaj proti katalogu a přepni stav na from_catalog nebo verified.',
          slot.id,
        ),
      );
    }

    if (entry.value.tolerance === null) {
      issues.push(
        makeIssue(
          'W_TOLERANCE_MISSING',
          'warning',
          `/entries/${idx}/value/tolerance`,
          `Slot "${slot.id}" nemá uvedenou toleranci (tolerance: null).`,
          `Slot "${slot.id}" lacks tolerance specification.`,
          'Doplň toleranci z katalogu nebo normy EN 12020-2.',
          slot.id,
        ),
      );
    }
  }

  // Kontrola pravidel zaokrouhlení
  const roundingTargets = [
    ['cutLength', allowanceSet.rounding.cutLength],
    ['cutAngle_deg', allowanceSet.rounding.cutAngle_deg],
    ['glassSize', allowanceSet.rounding.glassSize],
  ] as const;

  for (const [key, rule] of roundingTargets) {
    if (!isRoundingRuleComplete(rule)) {
      issues.push(
        makeIssue(
          'E_ROUNDING_MISSING',
          'error',
          `/rounding/${key}`,
          `Pravidlo zaokrouhlení "${key}" není vyplněno (step nebo mode je null).`,
          `Rounding rule "${key}" is incomplete (step or mode is null).`,
          'Doplň step a mode (nearest/up/down) včetně zdroje.',
        ),
      );
    } else if (!allowanceSet.isFixture && !rule.source.document) {
      issues.push(
        makeIssue(
          'W_ROUNDING_UNVERIFIED',
          'warning',
          `/rounding/${key}/source/document`,
          `Pravidlo zaokrouhlení "${key}" nemá uveden zdrojový dokument.`,
          `Rounding rule "${key}" has no source document.`,
          'Doplň název dokumentu do rounding.<key>.source.document.',
        ),
      );
    }
  }

  const readiness = computeAllOutputsCompleteness(
    allowanceSet.systemId,
    catalog,
    allowanceSet,
    familyId,
  );

  const hasBlockingErrors = issues.some((i) => i.severity === 'error');
  const approximate =
    allowanceSet.isFixture ||
    hasBlockingErrors ||
    !readiness.readyForExactCuts ||
    !readiness.readyForGlassOrder;

  return {
    ok: !hasBlockingErrors,
    systemId: allowanceSet.systemId,
    setHash: computeSystemAllowanceSetHash(allowanceSet),
    approximate,
    issues,
    readiness,
  };
}
