"""KROK 17a(b) — Extrakce kandidátů vůlí, normalizace hodnot a detekce nejednoznačností.

Každý technický řádek z katalogového extraktu je buď:
1. Převeden na `AllowanceCandidate` se zachováním `rawLine`, `sourceExcerpt`,
   `page`, `lineNumber`, normalizovaných hodnot a seznamu `ambiguities`, NEBO
2. Odložen do `UnrecognizedCatalogLine` s explicitním důvodem.

Nikdy nenastavuje `autoApprovalBlocked = False`. Chybějící nebo sporný údaj zůstává
k ruční kontrole recenzenta.
"""

from __future__ import annotations

import hashlib
import re
from typing import Sequence

from .allowance_schemas import (
    AllowanceCandidate,
    AmbiguityReason,
    CatalogTextIndex,
    ParserConfidence,
    UnrecognizedCatalogLine,
)

_SLOT_KEYWORD_MAP: list[tuple[re.Pattern[str], str, list[str]]] = [
    (re.compile(r"\b(vůle\s+křídla|sash\.?clearance|spára\s+křídla|holgura\s+hoja)\b", re.I), "sash.clearance", []),
    (re.compile(r"\b(přesah\s+křídla|překrytí\s+křídla|sash\.?overlap|solape)\b", re.I), "sash.overlap", []),
    (re.compile(r"\b(obvodová\s+vůle\s+zasklení|glazing\.?edge_clearance|vůle\s+skla)\b", re.I), "glazing.edge_clearance", []),
    (re.compile(r"\b(zapuštění\s+skla|zasklívací\s+drážka|glass\.?bite|galce)\b", re.I), "glass.bite", []),
    (re.compile(r"\b(zkrácení\s+lišt\w*|zasklívací\s+lišt\w*|bead\.?length_reduction)\b", re.I), "bead.length_reduction", []),
    (re.compile(r"\b(korekce\s+pokosu|mitre\.?cut_compensation)\b", re.I), "mitre.cut_compensation", []),
    (re.compile(r"\b(zasunutí\s+sloupku|tee\.?insertion_depth)\b", re.I), "tee.insertion_depth", []),
    (re.compile(r"\b(montážní\s+spára|frame\.?install_gap)\b", re.I), "frame.install_gap", []),
    (re.compile(r"\b(prořez\s+pily|saw\.?kerf)\b", re.I), "saw.kerf", []),
    (re.compile(r"\b(délka\s+tyče|skladová\s+délka|stock\.?length)\b", re.I), "stock.length", []),
    (re.compile(r"\b(tolerance\s+délky\s+řezu|cut\.?tolerance_length)\b", re.I), "cut.tolerance_length", []),
    (re.compile(r"\b(tolerance\s+úhlu|cut\.?tolerance_angle)\b", re.I), "cut.tolerance_angle", []),
    (re.compile(r"\b(tolerance\s+skla|glass\.?size_tolerance)\b", re.I), "glass.size_tolerance", []),
    (re.compile(r"\b(max\.?\s*hmotnost\s+křídla|limit\.?max_sash_weight)\b", re.I), "limit.max_sash_weight", []),
    (re.compile(r"\b(překrytí\s+labyrintu|sliding\.?interlock_overlap)\b", re.I), "sliding.interlock_overlap", []),
    (re.compile(r"\b(vůle\s+pojezd\w*|sliding\.?carriage_clearance)\b", re.I), "sliding.carriage_clearance", []),
    (re.compile(r"\b(vůle\s+prahu|door\.?threshold_clearance)\b", re.I), "door.threshold_clearance", []),
]

_AMBIGUOUS_TERM_RE = re.compile(r"\b(vůle|spára|mezera|přesah|tolerance|clearance|overlap)\b", re.I)
_SYSTEM_HINT_RE = re.compile(r"\b(COR[\s_-]?(?:70\s*Evolution|70|60|2000|4200|4600)|CORTIZO)\b", re.I)

_SIDE_HINTS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(horní|nahoře|top|superior)\b", re.I), "top"),
    (re.compile(r"\b(spodní|dole|bottom|inferior|prah)\b", re.I), "bottom"),
    (re.compile(r"\b(lev[áý]|left|izquierda)\b", re.I), "left"),
    (re.compile(r"\b(prav[áý]|right|derecha)\b", re.I), "right"),
    (re.compile(r"\b(pantov[áý]|hinge_side|bisagra)\b", re.I), "hinge_side"),
    (re.compile(r"\b(zámkov[áý]|klikov[áý]|lock_side|cerradura)\b", re.I), "lock_side"),
]

_ASYM_TOL_RE = re.compile(
    r"\+\s*([0-9Ol]+(?:[.,][0-9Ol]+)?)\s*/\s*-\s*([0-9Ol]+(?:[.,][0-9Ol]+)?)"
)
_SYM_TOL_RE = re.compile(r"±\s*([0-9Ol]+(?:[.,][0-9Ol]+)?)")
_RANGE_RE = re.compile(
    r"(?<![+/±-])\b([0-9Ol]+(?:[.,][0-9Ol]+)?)\s*(?:-|–|až|to)\s*([0-9Ol]+(?:[.,][0-9Ol]+)?)\b(?:\s*(mm|cm|m|deg|°|kg|m2|%|pcs|ks))?",
    re.I,
)
_VALUE_UNIT_RE = re.compile(
    r"([+-]?[0-9Ol]+(?:[.,][0-9Ol]+)?)\s*(mm|cm|m|deg|°|kg|m2|%|pct|pcs|ks)?\b",
    re.I,
)


def _fix_ocr_digits(token: str, ambiguities: list[AmbiguityReason]) -> str:
    fixed = token
    if "O" in fixed or "o" in fixed:
        if "ocr_o_zero" not in ambiguities:
            ambiguities.append("ocr_o_zero")
        fixed = fixed.replace("O", "0").replace("o", "0")
    if "l" in fixed or "I" in fixed:
        if "ocr_l_one" not in ambiguities:
            ambiguities.append("ocr_l_one")
        fixed = fixed.replace("l", "1").replace("I", "1")
    return fixed


def _parse_number_token(token: str, ambiguities: list[AmbiguityReason]) -> float | None:
    cleaned = _fix_ocr_digits(token.strip(), ambiguities)
    if "," in cleaned:
        if "decimal_comma_normalized" not in ambiguities:
            ambiguities.append("decimal_comma_normalized")
        cleaned = cleaned.replace(",", ".")
    try:
        return float(cleaned)
    except ValueError:
        return None


def _normalize_unit(
    raw_unit: str | None,
    ambiguities: list[AmbiguityReason],
) -> tuple[str | None, float]:
    """Vrací `(normalized_unit, multiplier_to_unit)`. Nikdy neschovává nejisté převody."""
    if not raw_unit:
        if "ambiguous_unit" not in ambiguities:
            ambiguities.append("ambiguous_unit")
        return None, 1.0
    u = raw_unit.strip().lower()
    if u == "mm":
        return "mm", 1.0
    if u in ("deg", "°"):
        return "deg", 1.0
    if u == "kg":
        return "kg", 1.0
    if u == "m2":
        return "m2", 1.0
    if u in ("%", "pct"):
        return "pct", 1.0
    if u in ("pcs", "ks"):
        return "pcs", 1.0
    if u == "cm":
        if "ambiguous_unit" not in ambiguities:
            ambiguities.append("ambiguous_unit")
        return "mm", 10.0
    if "ambiguous_unit" not in ambiguities:
        ambiguities.append("ambiguous_unit")
    return u, 1.0


def _detect_system_hint(line: str) -> str | None:
    m = _SYSTEM_HINT_RE.search(line)
    if not m:
        return None
    raw = re.sub(r"[\s_-]+", "", m.group(0)).lower()
    if "cor70evolution" in raw:
        return "cor70evo"
    if "cor70" in raw:
        return "cor70evo"
    if "cor60" in raw:
        return "cor60"
    if "cor2000" in raw:
        return "cor2000"
    if "cor4200" in raw:
        return "cor4200"
    if "cor4600" in raw:
        return "cor4600"
    return None


def _detect_slot_hint(line: str, ambiguities: list[AmbiguityReason]) -> str | None:
    for pattern, slot_id, extra_amb in _SLOT_KEYWORD_MAP:
        if pattern.search(line):
            for amb in extra_amb:
                if amb not in ambiguities:
                    ambiguities.append(amb)  # type: ignore[arg-type]
            return slot_id
    if _AMBIGUOUS_TERM_RE.search(line):
        if "ambiguous_term" not in ambiguities:
            ambiguities.append("ambiguous_term")
    return None


def _detect_side_hint(line: str, slot_id: str | None, ambiguities: list[AmbiguityReason]) -> str | None:
    for pattern, side in _SIDE_HINTS:
        if pattern.search(line):
            return side
    if slot_id in ("sash.clearance", "sash.overlap", "bead.length_reduction", "glazing.edge_clearance", "glass.bite"):
        if "missing_side_context" not in ambiguities:
            ambiguities.append("missing_side_context")
    return None


def extract_allowance_candidates(
    document_id: str,
    pages: Sequence[tuple[int, str]] | Sequence[dict[str, object]],
    text_index: CatalogTextIndex | None = None,
) -> tuple[list[AllowanceCandidate], list[UnrecognizedCatalogLine]]:
    """Extrahuje kandidáty matice vůlí a nepoznané řádky z textového extraktu katalogu."""
    candidates: list[AllowanceCandidate] = []
    unrecognized: list[UnrecognizedCatalogLine] = []

    damaged_pages: set[int] = set()
    if text_index is not None:
        damaged_pages = {p.page for p in text_index.pages if p.status == "damaged"}

    cand_seq = 0
    for item in pages:
        if isinstance(item, dict):
            page_no = int(item["page"])  # type: ignore[arg-type]
            raw_text = str(item.get("text", ""))
        else:
            page_no, raw_text = item

        lines = raw_text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        for line_idx, raw_line in enumerate(lines, start=1):
            stripped = raw_line.strip()
            if not stripped:
                continue

            # Převzetí kontextového výřezu (±1 sousední řádek)
            ctx_lines = [
                lines[i].strip()
                for i in range(max(0, line_idx - 2), min(len(lines), line_idx + 1))
                if lines[i].strip()
            ]
            source_excerpt = " | ".join(ctx_lines)[:280] if ctx_lines else stripped[:280]

            ambiguities: list[AmbiguityReason] = []
            if page_no in damaged_pages:
                ambiguities.append("damaged_page_source")

            system_hint = _detect_system_hint(stripped)
            slot_hint = _detect_slot_hint(stripped, ambiguities)
            side_hint = _detect_side_hint(stripped, slot_hint, ambiguities)

            # Kontrola číselného obsahu řádku
            asym_match = _ASYM_TOL_RE.search(stripped)
            sym_match = _SYM_TOL_RE.search(stripped)
            range_match = _RANGE_RE.search(stripped)

            # Odstraň toleranční zápis před hledáním nominální hodnoty
            line_without_tol = _ASYM_TOL_RE.sub(" ", _SYM_TOL_RE.sub(" ", stripped))
            val_match = None
            for candidate_val_m in _VALUE_UNIT_RE.finditer(line_without_tol):
                # Přeskoč typové označení COR 70 apod., pokud za ním následuje skutečná hodnota
                prefix = line_without_tol[: candidate_val_m.start()].rstrip().upper()
                if prefix.endswith("COR"):
                    continue
                val_match = candidate_val_m
                break

            has_term = slot_hint is not None or bool(_AMBIGUOUS_TERM_RE.search(stripped))
            has_numeric = bool(val_match or asym_match or sym_match or range_match)

            if not has_term and not has_numeric:
                unrecognized.append(
                    UnrecognizedCatalogLine(
                        page=page_no,
                        lineNumber=line_idx,
                        rawLine=stripped,
                        reason="Řádek neobsahuje rozpoznaný pojem vůle ani číselný rozměr.",
                    )
                )
                continue

            if not has_term and has_numeric:
                unrecognized.append(
                    UnrecognizedCatalogLine(
                        page=page_no,
                        lineNumber=line_idx,
                        rawLine=stripped,
                        reason="Řádek obsahuje číslo bez vazby na známý pojem vůle/tolerance.",
                    )
                )
                continue

            normalized_tolerance: dict[str, float] | None = None
            if asym_match:
                plus_v = _parse_number_token(asym_match.group(1), ambiguities)
                minus_v = _parse_number_token(asym_match.group(2), ambiguities)
                if plus_v is not None and minus_v is not None:
                    normalized_tolerance = {"minus": round(minus_v, 6), "plus": round(plus_v, 6)}
                else:
                    ambiguities.append("tolerance_format_ambiguous")
            elif sym_match:
                sym_v = _parse_number_token(sym_match.group(1), ambiguities)
                if sym_v is not None:
                    normalized_tolerance = {"minus": round(sym_v, 6), "plus": round(sym_v, 6)}
                else:
                    ambiguities.append("tolerance_format_ambiguous")

            raw_value_text = ""
            raw_unit_text: str | None = None
            normalized_nominal: float | None = None
            normalized_unit: str | None = None

            if range_match and not sym_match and not asym_match:
                # Např. "4 - 6 mm" bez uvedeného nominálu
                lo = _parse_number_token(range_match.group(1), ambiguities)
                hi = _parse_number_token(range_match.group(2), ambiguities)
                raw_value_text = range_match.group(0).strip()
                raw_unit_text = range_match.group(3)
                normalized_unit, mult = _normalize_unit(raw_unit_text, ambiguities)
                if "range_without_nominal" not in ambiguities:
                    ambiguities.append("range_without_nominal")
                if lo is not None and hi is not None:
                    normalized_tolerance = {
                        "min": round(min(lo, hi) * mult, 6),
                        "max": round(max(lo, hi) * mult, 6),
                    }
            elif val_match:
                raw_value_text = val_match.group(0).strip()
                raw_unit_text = val_match.group(2)
                raw_num = _parse_number_token(val_match.group(1), ambiguities)
                normalized_unit, mult = _normalize_unit(raw_unit_text, ambiguities)
                if raw_num is not None:
                    normalized_nominal = round(raw_num * mult, 6)
            else:
                if "range_without_nominal" not in ambiguities and "ambiguous_unit" not in ambiguities:
                    ambiguities.append("ambiguous_unit")

            # Pokud bylo nutné převést cm -> mm, přepočti i toleranci
            if normalized_tolerance is not None and raw_unit_text and raw_unit_text.strip().lower() == "cm":
                normalized_tolerance = {
                    k: round(v * 10.0, 6) for k, v in normalized_tolerance.items()
                }

            cand_seq += 1
            digest = hashlib.sha256(f"{document_id}:{page_no}:{line_idx}:{stripped}".encode("utf-8")).hexdigest()[:8]
            candidate_id = f"cand_{cand_seq:04d}_{digest}"

            confidence: ParserConfidence
            blocking_ambiguities = [
                a for a in ambiguities if a != "decimal_comma_normalized"
            ]
            if slot_hint and normalized_nominal is not None and len(blocking_ambiguities) == 0:
                confidence = "high"
            elif slot_hint and (normalized_nominal is not None or normalized_tolerance is not None):
                confidence = "medium"
            else:
                confidence = "low"

            candidates.append(
                AllowanceCandidate(
                    candidateId=candidate_id,
                    systemHint=system_hint,
                    slotIdHint=slot_hint,
                    sideHint=side_hint,
                    document=document_id,
                    page=page_no,
                    lineNumber=line_idx,
                    rawLine=stripped,
                    sourceExcerpt=source_excerpt,
                    rawValueText=raw_value_text,
                    rawUnitText=raw_unit_text,
                    normalizedNominal=normalized_nominal,
                    normalizedUnit=normalized_unit,
                    normalizedTolerance=normalized_tolerance,
                    parserConfidence=confidence,
                    ambiguities=ambiguities,
                    autoApprovalBlocked=True,
                )
            )

    return candidates, unrecognized
