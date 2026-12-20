import type {
  AllowanceValidationIssue,
  RoundingConfig,
  RoundingRuleItem,
} from './generatedSchemas';

/**
 * KROK 17A — Pravidla zaokrouhlování a výrobní přesnosti.
 * Bez výchozí hodnoty: pokud je step nebo mode null, hlásí E_ROUNDING_MISSING a nehádá.
 */

export type RoundingTargetKind = keyof RoundingConfig;

export type RoundingApplyResult =
  | {
      readonly ok: true;
      readonly rawValue: number;
      readonly roundedValue: number;
      readonly step: number;
      readonly mode: NonNullable<RoundingRuleItem['mode']>;
      readonly unit: RoundingRuleItem['unit'];
    }
  | {
      readonly ok: false;
      readonly rawValue: number;
      readonly issue: AllowanceValidationIssue;
    };

export function isRoundingRuleComplete(rule: RoundingRuleItem): boolean {
  return rule.step !== null && rule.step > 0 && rule.mode !== null;
}

export function applyRoundingRule(
  rawValue: number,
  rule: RoundingRuleItem,
  targetKind: RoundingTargetKind,
): RoundingApplyResult {
  if (!Number.isFinite(rawValue)) {
    return {
      ok: false,
      rawValue,
      issue: {
        code: 'E_SCHEMA_INVALID',
        severity: 'error',
        path: `/rounding/${targetKind}`,
        message_cs: `Hodnota k zaokrouhlení pro "${targetKind}" není konečné číslo.`,
        message_en: `Value to round for "${targetKind}" is not finite.`,
        hint: 'Zkontroluj vstupní výpočet.',
        slotId: null,
      },
    };
  }

  if (rule.step === null || rule.step <= 0 || rule.mode === null) {
    return {
      ok: false,
      rawValue,
      issue: {
        code: 'E_ROUNDING_MISSING',
        severity: 'error',
        path: `/rounding/${targetKind}`,
        message_cs: `Chybí pravidlo zaokrouhlení "${targetKind}" (step nebo mode je null). Výchozí hodnota se nedoplňuje.`,
        message_en: `Missing rounding rule "${targetKind}" (step or mode is null).`,
        hint: 'Doplň krok zaokrouhlení, režim (nearest/up/down) a zdroj z katalogu nebo normy stroje.',
        slotId: null,
      },
    };
  }

  const ratio = rawValue / rule.step;
  let scaled: number;
  if (rule.mode === 'nearest') {
    scaled = Math.round(ratio);
  } else if (rule.mode === 'up') {
    scaled = Math.ceil(ratio - 1e-12);
  } else {
    scaled = Math.floor(ratio + 1e-12);
  }

  const roundedValue = Math.round(scaled * rule.step * 1_000_000) / 1_000_000;
  return {
    ok: true,
    rawValue,
    roundedValue,
    step: rule.step,
    mode: rule.mode,
    unit: rule.unit,
  };
}
