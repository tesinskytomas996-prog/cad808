"""KROK 17a(d) — Revizní workflow kandidátů vůlí v Pythonu se zákazem automatického schvalování.

Všichni extrahovaní kandidáti vstupují do fronty výhradně ve stavu `pending` nebo `needs_review`
(`autoApproved=False`). Přechod na `approved` a zápis do `SystemAllowanceSet` vyžaduje
explicitní lidský podpis (`reviewedBy`), platné ISO razítko (`reviewedAt`) a zdrojový výřez.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime
from typing import Any, Sequence

from .allowance_schemas import (
    AllowanceCandidate,
    AllowanceReviewQueueItem,
    CatalogAllowanceExtractionBundle,
    CatalogTextIndex,
    UnrecognizedCatalogLine,
    build_allowance_extraction_schema,
    to_json_dict,
    validate_against_json_schema,
)

FORBIDDEN_AUTO_REVIEWERS = frozenset(
    {
        "",
        "auto",
        "automatic",
        "system",
        "bot",
        "parser",
        "importer",
        "ai",
        "llm",
        "script",
    }
)


class AutoApprovalForbiddenError(ValueError):
    """Vyvoláno při jakémkoli pokusu o automatické nebo anonymní schválení kandidáta."""


class SourceExcerptMissingError(ValueError):
    """Vyvoláno při pokusu o schválení položky bez zdrojového výřezu z katalogu."""


def is_valid_human_reviewer(reviewer: str | None) -> bool:
    if not reviewer:
        return False
    norm = reviewer.strip().lower()
    if len(norm) < 2:
        return False
    return norm not in FORBIDDEN_AUTO_REVIEWERS


def create_review_queue(
    candidates: Sequence[AllowanceCandidate],
    default_system_id: str,
) -> list[AllowanceReviewQueueItem]:
    queue: list[AllowanceReviewQueueItem] = []
    for idx, cand in enumerate(candidates, start=1):
        status = "needs_review" if len(cand.ambiguities) > 0 else "pending"
        note = (
            f"Čeká na ruční revizi (nejednoznačnosti: {', '.join(cand.ambiguities)})."
            if cand.ambiguities
            else "Čeká na schválení konstruktérem (automatické schválení zakázáno)."
        )
        queue.append(
            AllowanceReviewQueueItem(
                reviewId=f"rev_{idx:04d}_{cand.candidateId}",
                candidateId=cand.candidateId,
                systemId=cand.systemHint or default_system_id,
                slotId=cand.slotIdHint,
                side=cand.sideHint or "all",
                reviewStatus=status,  # type: ignore[arg-type]
                reviewedBy=None,
                reviewedAt=None,
                decisionNote=note,
                autoApproved=False,
                sourceDocument=cand.document,
                sourcePage=cand.page,
                sourceExcerpt=cand.sourceExcerpt,
            )
        )
    return queue


def submit_human_review(
    item: AllowanceReviewQueueItem,
    *,
    action: str,
    reviewer: str | None,
    reviewed_at_iso: str,
    decision_note: str,
    resolved_slot_id: str | None = None,
    resolved_side: str | None = None,
) -> AllowanceReviewQueueItem:
    if action not in ("approve", "reject"):
        raise ValueError(f"Neplatná akce revize: {action!r}")

    if not is_valid_human_reviewer(reviewer):
        raise AutoApprovalForbiddenError(
            f"E_AUTO_APPROVAL_FORBIDDEN: automatické nebo anonymní schválení ({reviewer!r}) je zakázáno."
        )

    # Kontrola ISO-8601 časového razítka
    datetime.fromisoformat(reviewed_at_iso.replace("Z", "+00:00"))

    if not item.sourceDocument.strip() or item.sourcePage < 1 or not item.sourceExcerpt.strip():
        raise SourceExcerptMissingError(
            f"E_SOURCE_EXCERPT_MISSING: položka {item.reviewId} nemá kompletní zdrojový výřez."
        )

    final_slot = resolved_slot_id if resolved_slot_id is not None else item.slotId
    if action == "approve" and (not final_slot or not final_slot.strip()):
        raise ValueError(f"E_SLOT_UNDEFINED: nelze schválit položku {item.reviewId} bez slotId.")

    assert reviewer is not None
    return replace(
        item,
        slotId=final_slot,
        side=resolved_side if resolved_side is not None else item.side,
        reviewStatus="approved" if action == "approve" else "rejected",
        reviewedBy=reviewer.strip(),
        reviewedAt=reviewed_at_iso,
        decisionNote=decision_note,
        autoApproved=False,
    )


def build_extraction_bundle(
    *,
    document_id: str,
    source_file: str,
    file_hash: str,
    text_index: CatalogTextIndex,
    candidates: Sequence[AllowanceCandidate],
    unrecognized_lines: Sequence[UnrecognizedCatalogLine],
    review_queue: Sequence[AllowanceReviewQueueItem],
) -> dict[str, Any]:
    bundle = CatalogAllowanceExtractionBundle(
        schemaVersion=1,
        documentId=document_id,
        sourceFile=source_file,
        fileHash=file_hash,
        textIndex=text_index,
        candidates=list(candidates),
        unrecognizedLines=list(unrecognized_lines),
        reviewQueue=list(review_queue),
    )
    payload = to_json_dict(bundle)
    schema = build_allowance_extraction_schema()
    errs = validate_against_json_schema(payload, schema)
    if errs:
        raise ValueError("Vygenerovaný extrakční balíček neodpovídá JSON Schema: " + "; ".join(errs))
    return payload
