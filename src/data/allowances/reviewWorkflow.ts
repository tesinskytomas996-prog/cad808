import type { SlotCatalog } from './catalogValidator';
import {
  type AllowanceCandidate,
  type AllowanceReviewQueueItem,
  type AllowanceSide,
  type AllowanceUnit,
  type AllowanceValidationIssue,
  type SystemAllowanceEntry,
  type SystemAllowanceSet,
} from './generatedSchemas';

/**
 * KROK 17a — Revizní workflow kandidátů matice vůlí (src/data/allowances/reviewWorkflow.ts).
 * - Automatické schvalování je ZAKÁZANÉ: každý extrahovaný kandidát vstupuje výhradně ve stavu
 *   `pending` / `needs_review` (`autoApproved: false`).
 * - Schválení do produkčního `SystemAllowanceSet` vyžaduje explicitního lidského recenzenta,
 *   časové razítko ISO a zdrojový výřez (dokument, strana, textový výřez).
 */

const FORBIDDEN_AUTO_REVIEWER_TOKENS = new Set([
  '',
  'auto',
  'automatic',
  'system',
  'bot',
  'parser',
  'importer',
  'ai',
  'llm',
  'script',
]);

function makeIssue(
  code: AllowanceValidationIssue['code'],
  path: string,
  messageCs: string,
  messageEn: string,
  hint: string,
  slotId: string | null = null,
): AllowanceValidationIssue {
  return {
    code,
    severity: 'error',
    path,
    message_cs: messageCs,
    message_en: messageEn,
    hint,
    slotId,
  };
}

export function isValidHumanReviewer(reviewer: string | null | undefined): reviewer is string {
  if (!reviewer) return false;
  const normalized = reviewer.trim().toLowerCase();
  if (normalized.length < 2) return false;
  return !FORBIDDEN_AUTO_REVIEWER_TOKENS.has(normalized);
}

function normalizeCandidateSide(rawSide: string | null): AllowanceSide {
  switch (rawSide) {
    case 'top':
    case 'bottom':
    case 'left':
    case 'right':
    case 'hinge_side':
    case 'lock_side':
    case 'all':
      return rawSide;
    default:
      return 'all';
  }
}

export function createReviewQueueFromCandidates(
  candidates: readonly AllowanceCandidate[],
  defaultSystemId: string,
): AllowanceReviewQueueItem[] {
  return candidates.map((cand, index) => ({
    reviewId: `rev_${String(index + 1).padStart(4, '0')}_${cand.candidateId}`,
    candidateId: cand.candidateId,
    systemId: cand.systemHint ?? defaultSystemId,
    slotId: cand.slotIdHint,
    side: normalizeCandidateSide(cand.sideHint),
    reviewStatus: cand.ambiguities.length > 0 ? 'needs_review' : 'pending',
    reviewedBy: null,
    reviewedAt: null,
    decisionNote:
      cand.ambiguities.length > 0
        ? `Čeká na ruční revizi (nejednoznačnosti: ${cand.ambiguities.join(', ')}).`
        : 'Čeká na schválení konstruktérem (automatické schválení zakázáno).',
    autoApproved: false,
    sourceDocument: cand.document,
    sourcePage: cand.page,
    sourceExcerpt: cand.sourceExcerpt,
  }));
}

export type ReviewDecisionResult =
  | { readonly ok: true; readonly item: AllowanceReviewQueueItem }
  | { readonly ok: false; readonly issue: AllowanceValidationIssue };

export function reviewAllowanceCandidate(
  item: AllowanceReviewQueueItem,
  decision: {
    readonly action: 'approve' | 'reject';
    readonly reviewer: string;
    readonly reviewedAtIso: string;
    readonly resolvedSlotId?: string;
    readonly resolvedSide?: AllowanceSide;
    readonly decisionNote: string;
  },
): ReviewDecisionResult {
  if (!isValidHumanReviewer(decision.reviewer)) {
    return {
      ok: false,
      issue: makeIssue(
        'E_AUTO_APPROVAL_FORBIDDEN',
        `/reviewQueue/${item.reviewId}/reviewedBy`,
        `Automatické nebo anonymní schválení ("${decision.reviewer}") je přísně zakázáno. Vyžadován je podpis konkrétního recenzenta.`,
        `Automatic or anonymous approval ("${decision.reviewer}") is strictly forbidden.`,
        'Uveď jméno nebo identifikátor lidského recenzenta.',
        item.slotId,
      ),
    };
  }

  if (Number.isNaN(Date.parse(decision.reviewedAtIso))) {
    return {
      ok: false,
      issue: makeIssue(
        'E_SCHEMA_INVALID',
        `/reviewQueue/${item.reviewId}/reviewedAt`,
        `Neplatné časové razítko revize "${decision.reviewedAtIso}".`,
        `Invalid review timestamp "${decision.reviewedAtIso}".`,
        'Použij platný formát ISO-8601.',
        item.slotId,
      ),
    };
  }

  if (
    !item.sourceDocument.trim() ||
    item.sourcePage < 1 ||
    !item.sourceExcerpt.trim()
  ) {
    return {
      ok: false,
      issue: makeIssue(
        'E_SOURCE_EXCERPT_MISSING',
        `/reviewQueue/${item.reviewId}/sourceExcerpt`,
        `Položka revize "${item.reviewId}" nemá kompletní odkaz na zdrojový výřez a stranu dokumentu.`,
        `Review item "${item.reviewId}" lacks source document excerpt or page number.`,
        'Doplň document, page a sourceExcerpt před schválením.',
        item.slotId,
      ),
    };
  }

  const finalSlotId = decision.resolvedSlotId ?? item.slotId;
  if (decision.action === 'approve' && (!finalSlotId || finalSlotId.trim().length === 0)) {
    return {
      ok: false,
      issue: makeIssue(
        'E_SLOT_UNDEFINED',
        `/reviewQueue/${item.reviewId}/slotId`,
        `Nelze schválit položku "${item.reviewId}" bez přiřazeného slotId.`,
        `Cannot approve "${item.reviewId}" without assigned slotId.`,
        'Vyber cílový slot ze slots/*.yaml.',
      ),
    };
  }

  return {
    ok: true,
    item: {
      ...item,
      slotId: finalSlotId,
      side: decision.resolvedSide ?? item.side,
      reviewStatus: decision.action === 'approve' ? 'approved' : 'rejected',
      reviewedBy: decision.reviewer.trim(),
      reviewedAt: decision.reviewedAtIso,
      decisionNote: decision.decisionNote,
      autoApproved: false,
    },
  };
}

export interface CandidatePromotionOutcome {
  readonly ok: boolean;
  readonly updatedSet: SystemAllowanceSet;
  readonly promotedCount: number;
  readonly skippedPendingCount: number;
  readonly issues: readonly AllowanceValidationIssue[];
}

function toAllowanceUnit(unit: string | null): AllowanceUnit | null {
  switch (unit) {
    case 'mm':
    case 'deg':
    case 'kg':
    case 'm2':
    case 'pct':
    case 'pcs':
      return unit;
    default:
      return null;
  }
}

export function promoteApprovedCandidatesToAllowanceSet(
  baseSet: SystemAllowanceSet,
  queue: readonly AllowanceReviewQueueItem[],
  candidatesById: Readonly<Record<string, AllowanceCandidate>>,
  catalog: SlotCatalog,
  fileHash: string | null = null,
): CandidatePromotionOutcome {
  const issues: AllowanceValidationIssue[] = [];
  const nextEntries: SystemAllowanceEntry[] = [...baseSet.entries];
  let promotedCount = 0;
  let skippedPendingCount = 0;

  for (const rev of queue) {
    if (rev.reviewStatus !== 'approved') {
      skippedPendingCount += 1;
      continue;
    }

    if (!isValidHumanReviewer(rev.reviewedBy) || !rev.reviewedAt) {
      issues.push(
        makeIssue(
          'E_AUTO_APPROVAL_FORBIDDEN',
          `/reviewQueue/${rev.reviewId}`,
          `Položka "${rev.reviewId}" nemá platného lidského recenzenta nebo čas schválení.`,
          `Approved item "${rev.reviewId}" lacks human reviewer or timestamp.`,
          'Každé schválení musí projít explicitní lidskou revizí.',
          rev.slotId,
        ),
      );
      continue;
    }

    const slot = rev.slotId ? catalog.slotsById[rev.slotId] : undefined;
    if (!slot) {
      issues.push(
        makeIssue(
          'E_SLOT_UNDEFINED',
          `/reviewQueue/${rev.reviewId}/slotId`,
          `Schválená položka "${rev.reviewId}" odkazuje na neznámý slot "${String(rev.slotId)}".`,
          `Approved item "${rev.reviewId}" references unknown slot "${String(rev.slotId)}".`,
          'Ověř ID slotu proti katalogu slots/*.yaml.',
          rev.slotId,
        ),
      );
      continue;
    }

    const cand = candidatesById[rev.candidateId];
    if (!cand || cand.normalizedNominal === null) {
      issues.push(
        makeIssue(
          'E_ALLOWANCE_MISSING',
          `/reviewQueue/${rev.reviewId}/candidateId`,
          `Kandidát "${rev.candidateId}" neobsahuje platnou normalizovanou číselnou hodnotu.`,
          `Candidate "${rev.candidateId}" lacks valid normalized nominal value.`,
          'Doplň hodnotu ručně před zápisem do matice.',
          rev.slotId,
        ),
      );
      continue;
    }

    const unit = toAllowanceUnit(cand.normalizedUnit) ?? slot.unit;
    const side = normalizeCandidateSide(rev.side);

    const rawTol = cand.normalizedTolerance;
    let typedTolerance: SystemAllowanceEntry['value'] extends infer V
      ? V extends { readonly tolerance: infer T }
        ? T
        : never
      : never = null;
    if (rawTol && typeof rawTol === 'object') {
      if (
        'minus' in rawTol &&
        'plus' in rawTol &&
        typeof rawTol.minus === 'number' &&
        typeof rawTol.plus === 'number'
      ) {
        typedTolerance = { minus: rawTol.minus, plus: rawTol.plus };
      } else if (
        'min' in rawTol &&
        'max' in rawTol &&
        typeof rawTol.min === 'number' &&
        typeof rawTol.max === 'number'
      ) {
        typedTolerance = { min: rawTol.min, max: rawTol.max };
      }
    }

    const existingIdx = nextEntries.findIndex(
      (e) =>
        e.slotId === slot.id &&
        (e.side ?? 'all') === side &&
        e.provenance.status === 'missing',
    );

    const newEntry: SystemAllowanceEntry = {
      id: rev.reviewId,
      slotId: slot.id,
      side,
      value: {
        nominal: cand.normalizedNominal,
        tolerance: typedTolerance,
        unit,
        expr: null,
      },
      applicability: {},
      provenance: {
        status: 'verified',
        source: {
          document: rev.sourceDocument,
          page: rev.sourcePage,
          figure_or_table: null,
          fileHash,
        },
        enteredBy: rev.reviewedBy,
        enteredAt: rev.reviewedAt,
        overrideBy: null,
        note: `${rev.decisionNote} | Výřez: ${rev.sourceExcerpt}`,
      },
    };

    if (existingIdx >= 0) {
      nextEntries[existingIdx] = newEntry;
    } else {
      nextEntries.push(newEntry);
    }
    promotedCount += 1;
  }

  return {
    ok: !issues.some((i) => i.severity === 'error'),
    updatedSet: {
      ...baseSet,
      entries: nextEntries,
    },
    promotedCount,
    skippedPendingCount,
    issues,
  };
}
