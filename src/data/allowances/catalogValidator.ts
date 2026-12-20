import { parseSystemYaml } from '../configurator/yamlParser';
import { extractAstSlotRefs, parseExpression } from '../expressions';
import {
  allowanceSlotCatalogFileSchema,
  type AllowanceSlot,
  type AllowanceValidationIssue,
} from './generatedSchemas';

/**
 * KROK 17A — Validátor katalogu slotů (`slots/*.yaml`).
 * Systémově neutrální katalog popisuje význam slotů, jednotky, strany a konzumenty.
 * Nikdy neobsahuje hodnoty konkrétního systému.
 */

export interface SlotCatalog {
  readonly slotsById: Readonly<Record<string, AllowanceSlot>>;
  readonly slots: readonly AllowanceSlot[];
}

export interface SlotCatalogBuildResult {
  readonly ok: boolean;
  readonly catalog: SlotCatalog;
  readonly issues: readonly AllowanceValidationIssue[];
}

function makeIssue(
  code: AllowanceValidationIssue['code'],
  severity: 'error' | 'warning',
  path: string,
  messageCs: string,
  messageEn: string,
  hint: string,
  slotId?: string | null,
): AllowanceValidationIssue {
  return {
    code,
    severity,
    path,
    message_cs: messageCs,
    message_en: messageEn,
    hint,
    slotId: slotId ?? null,
  };
}

export function parseSlotCatalogYaml(
  yamlText: string,
  fileName = 'slots.yaml',
): { readonly ok: true; readonly slots: readonly AllowanceSlot[] } | { readonly ok: false; readonly issues: readonly AllowanceValidationIssue[] } {
  const parsedYaml = parseSystemYaml(yamlText);
  if (!parsedYaml.ok) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_YAML_PARSE',
          'error',
          `/files/${fileName}`,
          `Chyba syntaxe YAML v souboru "${fileName}": ${parsedYaml.issue.message_cs}`,
          `YAML syntax error in "${fileName}": ${parsedYaml.issue.message_en}`,
          parsedYaml.issue.hint,
        ),
      ],
    };
  }

  const parsedSchema = allowanceSlotCatalogFileSchema.safeParse(parsedYaml.data);
  if (!parsedSchema.success) {
    return {
      ok: false,
      issues: parsedSchema.error.issues.map((iss) =>
        makeIssue(
          'E_SCHEMA_INVALID',
          'error',
          `/files/${fileName}/${iss.path.map((p) => String(p)).join('/')}`,
          `Neplatná struktura katalogu slotů v "${fileName}": ${iss.message}`,
          `Invalid slot catalog schema in "${fileName}": ${iss.message}`,
          'Zkontroluj pole podle schemas/allowances/allowance_slot.schema.json.',
        ),
      ),
    };
  }

  const slots =
    'slots' in parsedSchema.data ? parsedSchema.data.slots : [parsedSchema.data];
  return { ok: true, slots };
}

export function buildSlotCatalog(
  slotGroups: readonly (readonly AllowanceSlot[])[],
): SlotCatalogBuildResult {
  const issues: AllowanceValidationIssue[] = [];
  const slotsById: Record<string, AllowanceSlot> = {};
  const orderedSlots: AllowanceSlot[] = [];

  for (const group of slotGroups) {
    for (const slot of group) {
      if (slotsById[slot.id]) {
        issues.push(
          makeIssue(
            'E_SLOT_DUPLICATE',
            'error',
            `/slots/${slot.id}`,
            `Duplicitní definice slotu "${slot.id}" v katalogu slotů.`,
            `Duplicate slot definition "${slot.id}" in slot catalog.`,
            'Každý slot musí mít v katalogu unikátní id.',
            slot.id,
          ),
        );
        continue;
      }

      if (slot.consumers.length === 0) {
        issues.push(
          makeIssue(
            'E_SLOT_DEAD',
            'error',
            `/slots/${slot.id}/consumers`,
            `Mrtvý slot "${slot.id}": nemá definovaného žádného konzumenta (vzorec ani výstup).`,
            `Dead slot "${slot.id}": no consumer formulas or outputs declared.`,
            'Přiřaď slot ke vzorci/výstupu v consumers nebo jej z katalogu odstraň.',
            slot.id,
          ),
        );
      }

      slotsById[slot.id] = slot;
      orderedSlots.push(slot);
    }
  }

  return {
    ok: !issues.some((i) => i.severity === 'error'),
    catalog: {
      slotsById,
      slots: orderedSlots,
    },
    issues,
  };
}

export interface ExpressionSlotValidationOptions {
  /** Pokud je true, slot katalogu nepoužitý v žádném předaném výrazu ani kontrole je ohlášen jako E_SLOT_DEAD. */
  readonly checkUnusedCatalogSlots?: boolean;
  /** Dodatečné ID slotů používané přímo enginem mimo textové výrazy (např. limity a zaoblení/pila). */
  readonly directlyConsumedSlotIds?: readonly string[];
}

/**
 * Zkontroluje vzorce systému proti katalogu slotů:
 * - odkaz `{slot.id}` nebo `{slot.id.side}` musí v katalogu existovat (`E_SLOT_UNDEFINED`),
 * - při `checkUnusedCatalogSlots: true` hlásí nepoužité sloty jako mrtvé (`E_SLOT_DEAD`).
 */
export function validateExpressionsAgainstSlotCatalog(
  expressions: Readonly<Record<string, string>>,
  catalog: SlotCatalog,
  options: ExpressionSlotValidationOptions = {},
): readonly AllowanceValidationIssue[] {
  const issues: AllowanceValidationIssue[] = [];
  const referencedSlotIds = new Set<string>(options.directlyConsumedSlotIds ?? []);

  for (const [exprName, exprText] of Object.entries(expressions)) {
    try {
      const ast = parseExpression(exprText);
      const refs = extractAstSlotRefs(ast);
      for (const ref of refs) {
        const slot = catalog.slotsById[ref.slotId];
        if (!slot) {
          issues.push(
            makeIssue(
              'E_SLOT_UNDEFINED',
              'error',
              `/expressions/${exprName}`,
              `Vzorec "${exprName}" odkazuje na nedefinovaný slot "{${ref.raw}}".`,
              `Formula "${exprName}" references undefined slot "{${ref.raw}}".`,
              'Definuj slot v katalogu slots/*.yaml nebo oprav název slotu ve vzorci.',
              ref.slotId,
            ),
          );
          continue;
        }
        referencedSlotIds.add(slot.id);
        if (ref.side && !slot.sides.some((s) => s === ref.side)) {
          issues.push(
            makeIssue(
              'E_ALLOWANCE_SIDE_INVALID',
              'error',
              `/expressions/${exprName}`,
              `Vzorec "${exprName}" používá nepovolenou stranu "${ref.side}" pro slot "${slot.id}". Povolené strany: ${slot.sides.join(', ')}.`,
              `Formula "${exprName}" uses invalid side "${ref.side}" for slot "${slot.id}".`,
              `Použij některou z povolených stran slotu: ${slot.sides.join(', ')}.`,
              slot.id,
            ),
          );
        }
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'neplatná syntaxe výrazu';
      issues.push(
        makeIssue(
          'E_ALLOWANCE_EXPRESSION_INVALID',
          'error',
          `/expressions/${exprName}`,
          `Neplatný výraz "${exprName}": ${detail}`,
          `Invalid expression "${exprName}": ${detail}`,
          'Ověř syntaxi výrazu a formát odkazů {slot.id}.',
        ),
      );
    }
  }

  if (options.checkUnusedCatalogSlots) {
    for (const slot of catalog.slots) {
      if (!referencedSlotIds.has(slot.id)) {
        issues.push(
          makeIssue(
            'E_SLOT_DEAD',
            'error',
            `/slots/${slot.id}`,
            `Mrtvý slot "${slot.id}": není použit žádným vzorcem ani přímou kontrolou.`,
            `Dead slot "${slot.id}": unused by any formula or engine check.`,
            'Zapoj slot do vzorců/kontrol nebo jej odstraň.',
            slot.id,
          ),
        );
      }
    }
  }

  return issues;
}
