"""Datové modely Pydantic v2 (s plnou čistou Python 3.11 kompatibilitou) pro profile_pipeline.

Mechanické vlastnosti materiálu NEMAJÍ výchozí hodnoty:
chybějící hodnoty zůstávají `null` (`None`) a validátor vydá `W_MATERIAL_INCOMPLETE`.
Hodnoty se berou z materiálového listu výrobce a normy (např. ČSN EN 755-2).
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import re
from typing import Any, Literal

try:
    from pydantic import BaseModel, Field, model_validator  # type: ignore

    HAS_PYDANTIC = True
except ImportError:
    HAS_PYDANTIC = False
    BaseModel = object  # type: ignore

LATEST_SCHEMA_VERSION = 2
ALUMINUM_DENSITY_KG_M3 = 2700.0
ALUMINUM_DENSITY_G_CM3 = 2.7

ProfileKind = Literal[
    "frame",
    "sash",
    "mullion",
    "transom",
    "glazing_bead",
    "adapter",
    "threshold",
    "other",
]
FaceRole = Literal[
    "visible_outer",
    "inner",
    "glazing_rebate",
    "gasket_groove",
    "drainage",
    "joint_reference",
    "other",
]
IssueSeverity = Literal["error", "warning"]
SourceType = Literal["dxf", "step", "pdf_vector", "equivalent"]
ConfidenceLevel = Literal["high", "medium", "low"]
CheckStatus = Literal["ok", "mismatch", "no_db"]


def to_dict_recursive(obj: Any) -> Any:
    if hasattr(obj, "model_dump"):
        return obj.model_dump(mode="json")
    if hasattr(obj, "__dataclass_fields__"):
        return {k: to_dict_recursive(v) for k, v in asdict(obj).items()}
    if isinstance(obj, list):
        return [to_dict_recursive(x) for x in obj]
    if isinstance(obj, dict):
        return {str(k): to_dict_recursive(v) for k, v in obj.items()}
    return obj


@dataclass
class ValidationIssueModel:
    code: str
    severity: IssueSeverity
    path: str
    message_cs: str
    message_en: str
    hint: str = ""
    context: dict[str, Any] = field(default_factory=dict)


@dataclass
class MaterialInputModel:
    """Mechanické hodnoty NEMAJÍ výchozí hodnoty (zdroj: materiálový list / EN 755-2)."""

    alloy: str
    temper: str
    density_kg_m3: float
    youngModulus_GPa: float | None = None
    poisson: float | None = None
    yield_MPa: float | None = None
    tensile_MPa: float | None = None
    source: str = ""


@dataclass
class ThermalBreakModel:
    present: bool
    material: str | None = None
    barWidth_mm: float | None = None


@dataclass
class FinishModel:
    type: str | None = None
    code: str | None = None


@dataclass
class ProfileInputModel:
    schemaVersion: int
    units: Literal["mm"]
    code: str
    system: str
    kind: ProfileKind
    nominalDepth_mm: float
    weight_gm: float
    surface_dm2_m: float
    material: MaterialInputModel
    thermalBreak: ThermalBreakModel
    finish: FinishModel = field(default_factory=FinishModel)
    notes: str = ""
    meta: dict[str, Any] = field(default_factory=dict)


@dataclass
class OriginModel:
    x_mm: float
    y_mm: float
    definition: str


@dataclass
class LineSegmentModel:
    type: Literal["line"]
    start: list[float]
    end: list[float]


@dataclass
class ArcSegmentModel:
    type: Literal["arc"]
    center: list[float]
    radius: float
    startAngleDeg: float
    endAngleDeg: float
    ccw: bool


SegmentModel = LineSegmentModel | ArcSegmentModel


@dataclass
class ContourModel:
    closed: Literal[True]
    segments: list[SegmentModel]


@dataclass
class FaceRoleEntryModel:
    id: str
    role: FaceRole
    segmentRefs: list[int]


@dataclass
class DerivedSectionPropsModel:
    area_mm2: float
    perimeter_mm: float
    centroid: list[float]
    bbox: list[float]
    Ixx: float
    Iyy: float
    Ixy: float
    massFromShape_gm: float


@dataclass
class WeightCheckModel:
    weightDeviation_pct: float | None
    tolerance_pct: float
    status: CheckStatus


@dataclass
class ProvenanceModel:
    sourceType: SourceType
    file: str
    sha256: str
    layersUsed: list[str]
    dxfVersion: str | None
    toolVersions: dict[str, str]
    createdAt: str


@dataclass
class QualityModel:
    approximate: bool
    confidence: ConfidenceLevel
    checks: list[ValidationIssueModel]


@dataclass
class MigrationMetaModel:
    migratedFrom: int | None = None
    migratedAt: str | None = None


@dataclass
class ProfileGeometryModel:
    schemaVersion: int
    units: Literal["mm"]
    code: str
    origin: OriginModel
    outer: ContourModel
    holes: list[ContourModel]
    faces: list[FaceRoleEntryModel]
    derived: DerivedSectionPropsModel
    check: WeightCheckModel
    provenance: ProvenanceModel
    quality: QualityModel
    meta: MigrationMetaModel = field(default_factory=MigrationMetaModel)


def validate_profile_input(
    data: dict[str, Any],
    allowed_systems: list[str] | None = None,
) -> list[ValidationIssueModel]:
    """Sesbírá VŠECHNY validační chyby a varování pro ProfileInput (nikdy nekončí u první chyby)."""
    issues: list[ValidationIssueModel] = []
    systems = allowed_systems if allowed_systems is not None else ["COR2000", "COR60", "COR70"]

    if data.get("units") != "mm":
        issues.append(
            ValidationIssueModel(
                code="E_UNIT_MISMATCH",
                severity="error",
                path="/units",
                message_cs=f"Nepodporované jednotky \"{data.get('units')}\"; vyžadovány jsou výhradně \"mm\".",
                message_en=f"Unsupported units \"{data.get('units')}\"; only \"mm\" is allowed.",
                hint="Nastav units na \"mm\".",
                context={"units": data.get("units")},
            )
        )

    code = str(data.get("code", "")).strip()
    if not code or not re.fullmatch(r"[A-Za-z0-9_-]+", code):
        issues.append(
            ValidationIssueModel(
                code="E_CODE_INVALID",
                severity="error",
                path="/code",
                message_cs="Kód profilu musí být neprázdný normalizovaný řetězec (písmena, číslice, - a _).",
                message_en="Profile code must be a non-empty normalized identifier.",
                hint="Např. COR-2022 nebo 770297.",
                context={"code": data.get("code")},
            )
        )

    system = str(data.get("system", ""))
    if system not in systems:
        issues.append(
            ValidationIssueModel(
                code="E_SYSTEM_UNKNOWN",
                severity="error",
                path="/system",
                message_cs=f"Neznámý profilový systém \"{system}\". Povolené v konfiguraci: {', '.join(systems)}.",
                message_en=f"Unknown system \"{system}\". Allowed in config: {', '.join(systems)}.",
                hint="Přidej systém do config/systems.yaml.",
                context={"system": system, "allowedSystems": systems},
            )
        )

    for field_name, msg_cs in [
        ("nominalDepth_mm", "Jmenovitá hloubka nominalDepth_mm musí být kladné číslo."),
        ("weight_gm", "Hmotnost weight_gm musí být kladné číslo."),
        ("surface_dm2_m", "Povrch surface_dm2_m musí být kladné číslo."),
    ]:
        val = data.get(field_name)
        if not isinstance(val, (int, float)) or float(val) <= 0:
            issues.append(
                ValidationIssueModel(
                    code="E_DIMENSION_INVALID",
                    severity="error",
                    path=f"/{field_name}",
                    message_cs=msg_cs,
                    message_en=f"Field {field_name} must be a positive number.",
                    hint="Zadej kladné číslo v mm / g/m / dm²/m.",
                    context={"value": val},
                )
            )

    mat = data.get("material")
    if not isinstance(mat, dict):
        issues.append(
            ValidationIssueModel(
                code="E_MATERIAL_INVALID",
                severity="error",
                path="/material",
                message_cs="Chybí objekt materiálu.",
                message_en="Material object is missing.",
                hint="Doplň údaje materiálu dle EN 755-2.",
                context={},
            )
        )
    else:
        density = mat.get("density_kg_m3")
        if not isinstance(density, (int, float)) or float(density) <= 0:
            issues.append(
                ValidationIssueModel(
                    code="E_MATERIAL_INVALID",
                    severity="error",
                    path="/material/density_kg_m3",
                    message_cs=f"Neplatná hustota materiálu ({density} kg/m³); musí být kladné číslo.",
                    message_en=f"Invalid material density ({density} kg/m³); must be positive.",
                    hint="U slitiny EN AW-6063 je typická hustota 2700 kg/m³ (EN 755-2).",
                    context={"density_kg_m3": density},
                )
            )

        missing_mech: list[str] = []
        for mech_key in ("youngModulus_GPa", "poisson", "yield_MPa", "tensile_MPa"):
            mv = mat.get(mech_key)
            if mv is None:
                missing_mech.append(mech_key)
            elif not isinstance(mv, (int, float)) or float(mv) <= 0:
                issues.append(
                    ValidationIssueModel(
                        code="E_MATERIAL_INVALID",
                        severity="error",
                        path=f"/material/{mech_key}",
                        message_cs=f"Mechanická hodnota {mech_key} musí být kladné číslo nebo null.",
                        message_en=f"Mechanical property {mech_key} must be positive or null.",
                        hint="Zadej hodnotu z materiálového listu výrobce / EN 755-2.",
                        context={mech_key: mv},
                    )
                )
        if missing_mech:
            issues.append(
                ValidationIssueModel(
                    code="W_MATERIAL_INCOMPLETE",
                    severity="warning",
                    path="/material",
                    message_cs=(
                        f"Materiál nemá vyplněny mechanické vlastnosti ({', '.join(missing_mech)}). "
                        "Simulace nesmí běžet bez ověřených hodnot z materiálového listu / EN 755-2."
                    ),
                    message_en=(
                        f"Material is missing mechanical properties ({', '.join(missing_mech)}). "
                        "Simulation refuses to run without values from manufacturer datasheet / EN 755-2."
                    ),
                    hint="Doplň E, Poisson, Rp0.2 a Rm podle materiálového listu výrobce.",
                    context={"missing": missing_mech},
                )
            )

    return issues


def build_json_schemas() -> tuple[dict[str, Any], dict[str, Any]]:
    """Vrátí JSON Schema (Draft 2020-12) pro ProfileInput a ProfileGeometry (jediný zdroj pravdy)."""
    validation_issue_schema = {
        "type": "object",
        "additionalProperties": False,
        "required": ["code", "severity", "path", "message_cs", "message_en", "hint", "context"],
        "properties": {
            "code": {"type": "string"},
            "severity": {"type": "string", "enum": ["error", "warning"]},
            "path": {"type": "string"},
            "message_cs": {"type": "string"},
            "message_en": {"type": "string"},
            "hint": {"type": "string"},
            "context": {"type": "object"},
        },
    }

    line_schema = {
        "type": "object",
        "additionalProperties": False,
        "required": ["type", "start", "end"],
        "properties": {
            "type": {"const": "line"},
            "start": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2},
            "end": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2},
        },
    }

    arc_schema = {
        "type": "object",
        "additionalProperties": False,
        "required": ["type", "center", "radius", "startAngleDeg", "endAngleDeg", "ccw"],
        "properties": {
            "type": {"const": "arc"},
            "center": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2},
            "radius": {"type": "number", "exclusiveMinimum": 0},
            "startAngleDeg": {"type": "number"},
            "endAngleDeg": {"type": "number"},
            "ccw": {"type": "boolean"},
        },
    }

    contour_schema = {
        "type": "object",
        "additionalProperties": False,
        "required": ["closed", "segments"],
        "properties": {
            "closed": {"const": True},
            "segments": {
                "type": "array",
                "minItems": 1,
                "items": {"oneOf": [line_schema, arc_schema]},
            },
        },
    }

    profile_input_schema: dict[str, Any] = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "https://cad.local/schemas/profile_input.schema.json",
        "title": "ProfileInput",
        "type": "object",
        "additionalProperties": False,
        "required": [
            "schemaVersion",
            "units",
            "code",
            "system",
            "kind",
            "nominalDepth_mm",
            "weight_gm",
            "surface_dm2_m",
            "material",
            "thermalBreak",
            "finish",
            "notes",
        ],
        "properties": {
            "schemaVersion": {"type": "integer", "minimum": 1},
            "units": {"const": "mm"},
            "code": {"type": "string", "pattern": "^[A-Za-z0-9_-]+$"},
            "system": {"type": "string", "minLength": 1},
            "kind": {
                "type": "string",
                "enum": [
                    "frame",
                    "sash",
                    "mullion",
                    "transom",
                    "glazing_bead",
                    "adapter",
                    "threshold",
                    "other",
                ],
            },
            "nominalDepth_mm": {"type": "number", "exclusiveMinimum": 0},
            "weight_gm": {"type": "number", "exclusiveMinimum": 0},
            "surface_dm2_m": {"type": "number", "exclusiveMinimum": 0},
            "material": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "alloy",
                    "temper",
                    "density_kg_m3",
                    "youngModulus_GPa",
                    "poisson",
                    "yield_MPa",
                    "tensile_MPa",
                    "source",
                ],
                "properties": {
                    "alloy": {"type": "string", "minLength": 1},
                    "temper": {"type": "string", "minLength": 1},
                    "density_kg_m3": {"type": "number", "exclusiveMinimum": 0},
                    "youngModulus_GPa": {"type": ["number", "null"], "exclusiveMinimum": 0},
                    "poisson": {"type": ["number", "null"], "exclusiveMinimum": 0},
                    "yield_MPa": {"type": ["number", "null"], "exclusiveMinimum": 0},
                    "tensile_MPa": {"type": ["number", "null"], "exclusiveMinimum": 0},
                    "source": {"type": "string"},
                },
            },
            "thermalBreak": {
                "type": "object",
                "additionalProperties": False,
                "required": ["present"],
                "properties": {
                    "present": {"type": "boolean"},
                    "material": {"type": ["string", "null"]},
                    "barWidth_mm": {"type": ["number", "null"], "exclusiveMinimum": 0},
                },
            },
            "finish": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "type": {"type": ["string", "null"]},
                    "code": {"type": ["string", "null"]},
                },
            },
            "notes": {"type": "string"},
            "meta": {"type": "object"},
        },
    }

    profile_geometry_schema: dict[str, Any] = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "https://cad.local/schemas/profile_geometry.schema.json",
        "title": "ProfileGeometry",
        "type": "object",
        "additionalProperties": False,
        "required": [
            "schemaVersion",
            "units",
            "code",
            "origin",
            "outer",
            "holes",
            "faces",
            "derived",
            "check",
            "provenance",
            "quality",
            "meta",
        ],
        "properties": {
            "schemaVersion": {"type": "integer", "minimum": 1},
            "units": {"const": "mm"},
            "code": {"type": "string", "minLength": 1},
            "origin": {
                "type": "object",
                "additionalProperties": False,
                "required": ["x_mm", "y_mm", "definition"],
                "properties": {
                    "x_mm": {"type": "number"},
                    "y_mm": {"type": "number"},
                    "definition": {"type": "string", "minLength": 1},
                },
            },
            "outer": contour_schema,
            "holes": {"type": "array", "items": contour_schema},
            "faces": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["id", "role", "segmentRefs"],
                    "properties": {
                        "id": {"type": "string", "minLength": 1},
                        "role": {
                            "type": "string",
                            "enum": [
                                "visible_outer",
                                "inner",
                                "glazing_rebate",
                                "gasket_groove",
                                "drainage",
                                "joint_reference",
                                "other",
                            ],
                        },
                        "segmentRefs": {"type": "array", "items": {"type": "integer", "minimum": 0}},
                    },
                },
            },
            "derived": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "area_mm2",
                    "perimeter_mm",
                    "centroid",
                    "bbox",
                    "Ixx",
                    "Iyy",
                    "Ixy",
                    "massFromShape_gm",
                ],
                "properties": {
                    "area_mm2": {"type": "number", "minimum": 0},
                    "perimeter_mm": {"type": "number", "minimum": 0},
                    "centroid": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2},
                    "bbox": {"type": "array", "items": {"type": "number"}, "minItems": 4, "maxItems": 4},
                    "Ixx": {"type": "number"},
                    "Iyy": {"type": "number"},
                    "Ixy": {"type": "number"},
                    "massFromShape_gm": {"type": "number", "minimum": 0},
                },
            },
            "check": {
                "type": "object",
                "additionalProperties": False,
                "required": ["weightDeviation_pct", "tolerance_pct", "status"],
                "properties": {
                    "weightDeviation_pct": {"type": ["number", "null"]},
                    "tolerance_pct": {"type": "number", "minimum": 0},
                    "status": {"type": "string", "enum": ["ok", "mismatch", "no_db"]},
                },
            },
            "provenance": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "sourceType",
                    "file",
                    "sha256",
                    "layersUsed",
                    "dxfVersion",
                    "toolVersions",
                    "createdAt",
                ],
                "properties": {
                    "sourceType": {"type": "string", "enum": ["dxf", "step", "pdf_vector", "equivalent"]},
                    "file": {"type": "string"},
                    "sha256": {"type": "string"},
                    "layersUsed": {"type": "array", "items": {"type": "string"}},
                    "dxfVersion": {"type": ["string", "null"]},
                    "toolVersions": {"type": "object"},
                    "createdAt": {"type": "string"},
                },
            },
            "quality": {
                "type": "object",
                "additionalProperties": False,
                "required": ["approximate", "confidence", "checks"],
                "properties": {
                    "approximate": {"type": "boolean"},
                    "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                    "checks": {"type": "array", "items": validation_issue_schema},
                },
            },
            "meta": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "migratedFrom": {"type": ["integer", "null"]},
                    "migratedAt": {"type": ["string", "null"]},
                },
            },
        },
    }

    return profile_input_schema, profile_geometry_schema
