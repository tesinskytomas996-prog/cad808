"""Schémata a kontraktní validátor Fáze 17a pro `profile_pipeline`.

Jediným zdrojem pravdy jsou soubory `schemas/allowances/*.schema.json`.
Tento modul je načítá, poskytuje čisté datové struktury Python 3.11 (kompatibilní
s Pydantic v2, je-li nainstalován) a ověřuje strukturální shodu dat se JSON Schema.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import hashlib
import json
from pathlib import Path
import re
from typing import Any, Literal

try:
    from pydantic import BaseModel  # type: ignore

    HAS_PYDANTIC = True
except ImportError:
    HAS_PYDANTIC = False
    BaseModel = object  # type: ignore

REPO_ROOT = Path(__file__).resolve().parent.parent
ALLOWANCE_SCHEMAS_DIR = REPO_ROOT / "schemas" / "allowances"

PageQualityStatus = Literal["ok", "low_quality", "damaged", "empty"]
AmbiguityReason = Literal[
    "ocr_o_zero",
    "ocr_l_one",
    "decimal_comma_normalized",
    "ambiguous_unit",
    "ambiguous_term",
    "tolerance_format_ambiguous",
    "range_without_nominal",
    "missing_side_context",
    "damaged_page_source",
]
ParserConfidence = Literal["high", "medium", "low"]
ReviewStatus = Literal["pending", "needs_review", "approved", "rejected"]


@dataclass(frozen=True)
class PageIndexEntry:
    page: int
    charCount: int
    lineCount: int
    nonEmptyLineCount: int
    printableRatio: float
    garbledTokenRatio: float
    qualityScore: float
    status: PageQualityStatus
    reasons: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class CatalogTextIndex:
    totalPages: int
    indexedPages: int
    emptyPages: int
    damagedPages: int
    pageCoverageRatio: float
    damagedPageRatio: float
    pages: list[PageIndexEntry] = field(default_factory=list)


@dataclass(frozen=True)
class AllowanceCandidate:
    candidateId: str
    systemHint: str | None
    slotIdHint: str | None
    sideHint: str | None
    document: str
    page: int
    lineNumber: int
    rawLine: str
    sourceExcerpt: str
    rawValueText: str
    rawUnitText: str | None
    normalizedNominal: float | None
    normalizedUnit: str | None
    normalizedTolerance: dict[str, float] | None
    parserConfidence: ParserConfidence
    ambiguities: list[AmbiguityReason]
    autoApprovalBlocked: Literal[True] = True


@dataclass(frozen=True)
class UnrecognizedCatalogLine:
    page: int
    lineNumber: int
    rawLine: str
    reason: str


@dataclass(frozen=True)
class AllowanceReviewQueueItem:
    reviewId: str
    candidateId: str
    systemId: str
    slotId: str | None
    side: str
    reviewStatus: ReviewStatus
    reviewedBy: str | None
    reviewedAt: str | None
    decisionNote: str
    autoApproved: Literal[False]
    sourceDocument: str
    sourcePage: int
    sourceExcerpt: str


@dataclass(frozen=True)
class CatalogAllowanceExtractionBundle:
    schemaVersion: int
    documentId: str
    sourceFile: str
    fileHash: str
    textIndex: CatalogTextIndex
    candidates: list[AllowanceCandidate]
    unrecognizedLines: list[UnrecognizedCatalogLine]
    reviewQueue: list[AllowanceReviewQueueItem]


def to_json_dict(obj: Any) -> Any:
    if hasattr(obj, "model_dump"):
        return obj.model_dump(mode="json")
    if hasattr(obj, "__dataclass_fields__"):
        return {k: to_json_dict(v) for k, v in asdict(obj).items()}
    if isinstance(obj, list):
        return [to_json_dict(x) for x in obj]
    if isinstance(obj, dict):
        return {str(k): to_json_dict(v) for k, v in obj.items()}
    return obj


def load_allowance_json_schema(file_name: str, schemas_dir: Path | None = None) -> dict[str, Any]:
    target_dir = schemas_dir if schemas_dir is not None else ALLOWANCE_SCHEMAS_DIR
    schema_path = target_dir / file_name
    return json.loads(schema_path.read_text(encoding="utf-8"))


def build_allowance_extraction_schema(schemas_dir: Path | None = None) -> dict[str, Any]:
    """Vrací kanonické JSON Schema pro `CatalogAllowanceExtractionBundle`."""
    return load_allowance_json_schema("catalog_extraction.schema.json", schemas_dir)


def verify_schema_parity_with_files(schemas_dir: Path | None = None) -> dict[str, str]:
    """Ověří přítomnost a platnost všech kanonických allowance JSON Schema souborů."""
    required_files = [
        "allowance_slot.schema.json",
        "allowance_validation.schema.json",
        "stackup.schema.json",
        "system_allowance_set.schema.json",
        "catalog_extraction.schema.json",
    ]
    hashes: dict[str, str] = {}
    for fname in required_files:
        data = load_allowance_json_schema(fname, schemas_dir)
        if not isinstance(data, dict) or "$schema" not in data:
            raise ValueError(f"Neplatný JSON Schema soubor: {fname}")
        canonical = json.dumps(data, sort_keys=True, ensure_ascii=False)
        hashes[fname] = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]
    return hashes


def _resolve_ref(ref: str, root_schema: dict[str, Any]) -> dict[str, Any]:
    if not ref.startswith("#/$defs/"):
        raise ValueError(f"Nepodporovaný $ref odkaz: {ref}")
    key = ref[len("#/$defs/") :]
    defs = root_schema.get("$defs", {})
    if key not in defs:
        raise ValueError(f"Chybějící definice v $defs: {key}")
    return defs[key]


def _matches_type(value: Any, expected: str) -> bool:
    if expected == "null":
        return value is None
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return (isinstance(value, (int, float)) and not isinstance(value, bool))
    if expected == "string":
        return isinstance(value, str)
    if expected == "array":
        return isinstance(value, list)
    if expected == "object":
        return isinstance(value, dict)
    return True


def validate_against_json_schema(
    value: Any,
    schema_node: dict[str, Any],
    root_schema: dict[str, Any] | None = None,
    path: str = "$",
) -> list[str]:
    """Lehká deterministická validace JSON objektu proti Draft 2020-12 schématu."""
    root = root_schema if root_schema is not None else schema_node
    errors: list[str] = []

    if "$ref" in schema_node:
        target = _resolve_ref(schema_node["$ref"], root)
        return validate_against_json_schema(value, target, root, path)

    if "const" in schema_node:
        if value != schema_node["const"] or type(value) is not type(schema_node["const"]):
            errors.append(f"{path}: očekávána konstanta {schema_node['const']!r}, přijato {value!r}")
        return errors

    if "enum" in schema_node:
        if value not in schema_node["enum"]:
            errors.append(f"{path}: hodnota {value!r} není v povoleném výčtu {schema_node['enum']!r}")
        return errors

    if "oneOf" in schema_node:
        branch_matches = 0
        branch_errors: list[str] = []
        for branch in schema_node["oneOf"]:
            errs = validate_against_json_schema(value, branch, root, path)
            if not errs:
                branch_matches += 1
            else:
                branch_errors.extend(errs)
        if branch_matches != 1:
            errors.append(
                f"{path}: hodnota musí splnit právě jednu větev oneOf (splněno {branch_matches})"
            )
        return errors

    expected_types = schema_node.get("type")
    if expected_types is not None:
        allowed = expected_types if isinstance(expected_types, list) else [expected_types]
        if not any(_matches_type(value, t) for t in allowed):
            errors.append(f"{path}: neplatný typ {type(value).__name__}, očekáváno {allowed}")
            return errors

    if value is None:
        return errors

    if isinstance(value, str):
        if "minLength" in schema_node and len(value) < schema_node["minLength"]:
            errors.append(f"{path}: délka řetězce < {schema_node['minLength']}")
        if "pattern" in schema_node and not re.search(schema_node["pattern"], value):
            errors.append(f"{path}: řetězec neodpovídá vzoru {schema_node['pattern']}")

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema_node and value < schema_node["minimum"]:
            errors.append(f"{path}: hodnota {value} < minimum {schema_node['minimum']}")
        if "maximum" in schema_node and value > schema_node["maximum"]:
            errors.append(f"{path}: hodnota {value} > maximum {schema_node['maximum']}")
        if "exclusiveMinimum" in schema_node and value <= schema_node["exclusiveMinimum"]:
            errors.append(f"{path}: hodnota {value} <= exclusiveMinimum {schema_node['exclusiveMinimum']}")

    if isinstance(value, list):
        if "minItems" in schema_node and len(value) < schema_node["minItems"]:
            errors.append(f"{path}: počet prvků < {schema_node['minItems']}")
        item_schema = schema_node.get("items")
        if isinstance(item_schema, dict):
            for idx, item in enumerate(value):
                errors.extend(validate_against_json_schema(item, item_schema, root, f"{path}[{idx}]"))

    if isinstance(value, dict):
        props = schema_node.get("properties", {})
        for req_key in schema_node.get("required", []):
            if req_key not in value:
                errors.append(f"{path}: chybí povinné pole {req_key!r}")
        if schema_node.get("additionalProperties") is False:
            for k in value:
                if k not in props:
                    errors.append(f"{path}: nepovolené přebytečné pole {k!r}")
        for k, prop_schema in props.items():
            if k in value:
                errors.extend(
                    validate_against_json_schema(value[k], prop_schema, root, f"{path}.{k}")
                )

    return errors
