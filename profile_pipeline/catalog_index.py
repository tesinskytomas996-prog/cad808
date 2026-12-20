"""KROK 17a(a) — Indexace textu katalogu a kontrola kvality stran (`pokrytí stran`, `poškozené strany`).

Vyhodnocuje každou stranu dodaného textového extraktu katalogu a hlásí:
- `pageCoverageRatio`: podíl stran s použitelným ne-prázdným textem (`ok` nebo `low_quality`),
- `damagedPageRatio`: podíl poškozených stran (`damaged`),
- pro každou stranu: `printableRatio`, `garbledTokenRatio`, `qualityScore`, `status`, `reasons`.
"""

from __future__ import annotations

import re
from typing import Sequence

from .allowance_schemas import CatalogTextIndex, PageIndexEntry, PageQualityStatus

_VALID_TOKEN_RE = re.compile(r"^[A-Za-z0-9ÁČĎÉĚÍŇÓŘŠŤÚŮÝŽáčďéěíňóřšťúůýž.,:;±+/°%()\[\]_-]+$")
_REPLACEMENT_CHAR = "\ufffd"


def evaluate_page_quality(page_number: int, text: str) -> PageIndexEntry:
    """Vyhodnotí čitelnost a poškození jedné stránky textového extraktu."""
    if page_number < 1:
        raise ValueError(f"Číslo strany musí být >= 1, přijato: {page_number}")

    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = normalized.split("\n")
    non_empty_lines = [ln for ln in lines if ln.strip()]
    stripped = normalized.strip()
    char_count = len(stripped)

    if char_count == 0:
        return PageIndexEntry(
            page=page_number,
            charCount=0,
            lineCount=len(lines) if normalized else 0,
            nonEmptyLineCount=0,
            printableRatio=0.0,
            garbledTokenRatio=0.0,
            qualityScore=0.0,
            status="empty",
            reasons=["Stránka neobsahuje žádný textový obsah (prázdný extrakt / scan bez OCR)."],
        )

    printable_chars = sum(
        1
        for ch in stripped
        if ch != _REPLACEMENT_CHAR and (ch.isprintable() or ch.isspace())
    )
    printable_ratio = round(printable_chars / max(1, len(stripped)), 6)

    tokens = stripped.split()
    garbled_count = 0
    for tok in tokens:
        if _REPLACEMENT_CHAR in tok:
            garbled_count += 1
            continue
        if len(tok) >= 2 and not _VALID_TOKEN_RE.match(tok):
            garbled_count += 1
            continue
        # Silné podezření na rozbitý OCR token: příliš vysoký podíl neobvyklých symbolů uvnitř slova
        symbol_count = sum(1 for c in tok if not c.isalnum() and c not in ".,:-+/±°()%[]_")
        if symbol_count >= 2 and symbol_count / len(tok) > 0.3:
            garbled_count += 1

    garbled_ratio = round(garbled_count / max(1, len(tokens)), 6)
    replacement_count = normalized.count(_REPLACEMENT_CHAR)

    reasons: list[str] = []
    if replacement_count > 0:
        reasons.append(f"Obsahuje {replacement_count} náhradních znaků U+FFFD (poškozené kódování/OCR).")
    if printable_ratio < 0.85:
        reasons.append(f"Nízký podíl tisknutelných znaků: {printable_ratio:.2%}.")
    if garbled_ratio > 0.25:
        reasons.append(f"Vysoký podíl nečitelných tokenů: {garbled_ratio:.2%}.")
    if len(non_empty_lines) < 2 and char_count < 25:
        reasons.append("Velmi málo textu na straně (možný pouze obrázek bez vektorového textu).")

    raw_score = max(
        0.0,
        min(
            1.0,
            printable_ratio * 0.55 + (1.0 - garbled_ratio) * 0.45 - (0.25 if replacement_count > 0 else 0.0),
        ),
    )
    quality_score = round(raw_score, 6)

    status: PageQualityStatus
    if replacement_count >= 3 or printable_ratio < 0.70 or garbled_ratio > 0.40 or quality_score < 0.45:
        status = "damaged"
    elif quality_score < 0.75 or garbled_ratio > 0.15 or len(reasons) > 0:
        status = "low_quality"
    else:
        status = "ok"

    return PageIndexEntry(
        page=page_number,
        charCount=char_count,
        lineCount=len(lines),
        nonEmptyLineCount=len(non_empty_lines),
        printableRatio=printable_ratio,
        garbledTokenRatio=garbled_ratio,
        qualityScore=quality_score,
        status=status,
        reasons=reasons,
    )


def index_catalog_pages(pages: Sequence[tuple[int, str]] | Sequence[dict[str, object]]) -> CatalogTextIndex:
    """Sestaví textový index a metriky pokrytí pro dávku stran katalogu."""
    entries: list[PageIndexEntry] = []
    for item in pages:
        if isinstance(item, dict):
            page_no = int(item["page"])  # type: ignore[arg-type]
            text = str(item.get("text", ""))
        else:
            page_no, text = item
        entries.append(evaluate_page_quality(page_no, text))

    entries.sort(key=lambda e: e.page)
    total_pages = len(entries)
    empty_pages = sum(1 for e in entries if e.status == "empty")
    damaged_pages = sum(1 for e in entries if e.status == "damaged")
    indexed_pages = sum(1 for e in entries if e.status in ("ok", "low_quality"))

    coverage_ratio = round(indexed_pages / total_pages, 6) if total_pages > 0 else 0.0
    damaged_ratio = round(damaged_pages / total_pages, 6) if total_pages > 0 else 0.0

    return CatalogTextIndex(
        totalPages=total_pages,
        indexedPages=indexed_pages,
        emptyPages=empty_pages,
        damagedPages=damaged_pages,
        pageCoverageRatio=coverage_ratio,
        damagedPageRatio=damaged_ratio,
        pages=entries,
    )
