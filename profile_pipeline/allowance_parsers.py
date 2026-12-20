"""KROK 17a(c) — Parser tabulkových/CSV vstupů do `SystemAllowanceSet` bez automatického schválení."""

from __future__ import annotations

import csv
import io
from typing import Any

from .allowance_review import AutoApprovalForbiddenError


def _parse_optional_float(raw: str | None) -> float | None:
    if raw is None:
        return None
    cleaned = raw.strip().replace(",", ".")
    if cleaned == "" or cleaned.lower() == "null":
        return None
    return float(cleaned)


def parse_allowance_csv_rows(
    csv_text: str,
    system_id: str,
    system_name: str,
    document_name: str,
    *,
    is_fixture: bool = False,
) -> dict[str, Any]:
    """Načte CSV řádky do `SystemAllowanceSet` striktně se stavem `needs_review` (nebo `missing`).

    Sloupce CSV:
      slotId,side,nominal,tol_minus,tol_plus,unit,page,figure_or_table,note,status,autoApprove
    Jakýkoli pokus o předání `autoApprove=true` nebo `status=verified` vyvolá `AutoApprovalForbiddenError`.
    """
    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    entries: list[dict[str, Any]] = []

    for idx, row in enumerate(reader, start=1):
        auto_flag = (row.get("autoApprove") or "").strip().lower()
        requested_status = (row.get("status") or "").strip().lower()
        if auto_flag in ("1", "true", "yes", "ano") or requested_status == "verified":
            raise AutoApprovalForbiddenError(
                f"Řádek {idx} CSV pro slot {row.get('slotId')!r} se pokouší o automatické schválení — zakázáno."
            )

        slot_id = (row.get("slotId") or "").strip()
        if not slot_id:
            raise ValueError(f"Řádek {idx} CSV neobsahuje slotId.")

        side = (row.get("side") or "all").strip() or "all"
        nominal = _parse_optional_float(row.get("nominal"))
        tol_minus = _parse_optional_float(row.get("tol_minus"))
        tol_plus = _parse_optional_float(row.get("tol_plus"))
        unit = (row.get("unit") or "mm").strip() or "mm"
        page_raw = (row.get("page") or "").strip()
        page = int(page_raw) if page_raw else None
        figure_or_table = (row.get("figure_or_table") or "").strip() or None
        note = (row.get("note") or "").strip() or "Importováno z CSV — čeká na revizi."

        tolerance_obj: dict[str, float] | None = None
        if tol_minus is not None and tol_plus is not None:
            tolerance_obj = {"minus": tol_minus, "plus": tol_plus}

        if nominal is None:
            entries.append(
                {
                    "slotId": slot_id,
                    "side": side,
                    "value": None,
                    "applicability": {},
                    "provenance": {
                        "status": "missing",
                        "source": {
                            "document": None,
                            "page": None,
                            "figure_or_table": None,
                            "fileHash": None,
                        },
                        "enteredBy": None,
                        "enteredAt": None,
                        "overrideBy": None,
                        "note": note,
                    },
                }
            )
        else:
            entries.append(
                {
                    "slotId": slot_id,
                    "side": side,
                    "value": {
                        "nominal": nominal,
                        "tolerance": tolerance_obj,
                        "unit": unit,
                        "expr": None,
                    },
                    "applicability": {},
                    "provenance": {
                        "status": "needs_review",
                        "source": {
                            "document": document_name,
                            "page": page,
                            "figure_or_table": figure_or_table,
                            "fileHash": None,
                        },
                        "enteredBy": None,
                        "enteredAt": None,
                        "overrideBy": None,
                        "note": note,
                    },
                }
            )

    def _empty_rounding(unit: str) -> dict[str, Any]:
        return {
            "step": None,
            "mode": None,
            "unit": unit,
            "source": {
                "document": None,
                "page": None,
                "figure_or_table": None,
                "fileHash": None,
            },
            "note": "Čeká na doplnění a lidské schválení.",
        }

    return {
        "schemaVersion": 2,
        "systemId": system_id,
        "systemName": system_name,
        "isFixture": is_fixture,
        "fixtureWarning": "TEST FIXTURE" if is_fixture else None,
        "profileMaxWidthHint_mm": None,
        "rounding": {
            "cutLength": _empty_rounding("mm"),
            "cutAngle_deg": _empty_rounding("deg"),
            "glassSize": _empty_rounding("mm"),
        },
        "entries": entries,
    }
