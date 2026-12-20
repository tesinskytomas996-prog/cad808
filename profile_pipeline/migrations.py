"""Registr verzovaných migrací (čisté funkce dict -> dict, idempotentní)."""

from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
from typing import Any, Callable

from .models import LATEST_SCHEMA_VERSION


MigrationFn = Callable[[dict[str, Any]], dict[str, Any]]


def migrate_v1_to_v2(doc: dict[str, Any]) -> dict[str, Any]:
    """Ukázková čistá idempotentní migrace v1 -> v2:
    - Přejmenování `profileCode` -> `code` a `depthMm` -> `nominalDepth_mm`,
    - Doplnění povinných polí `units: "mm"`, `meta.migratedFrom`, `meta.migratedAt`,
    - Pokud jde o ProfileGeometry bez `derived.massFromShape_gm`, odvodí `area_mm2 * 2.7`.
    """
    out = deepcopy(doc)
    if out.get("schemaVersion") == 2:
        return out

    if "profileCode" in out and "code" not in out:
        out["code"] = out.pop("profileCode")
    if "depthMm" in out and "nominalDepth_mm" not in out:
        out["nominalDepth_mm"] = out.pop("depthMm")
    if "weight_gm" not in out and "weightGPerM" in out:
        out["weight_gm"] = out.pop("weightGPerM")
    if "surface_dm2_m" not in out and "surfaceDm2PerM" in out:
        out["surface_dm2_m"] = out.pop("surfaceDm2PerM")
    if "units" not in out:
        out["units"] = "mm"

    derived = out.get("derived")
    if isinstance(derived, dict) and "massFromShape_gm" not in derived and "area_mm2" in derived:
        derived["massFromShape_gm"] = round(float(derived["area_mm2"]) * 2.7, 6)

    meta = out.get("meta")
    if not isinstance(meta, dict):
        meta = {}
    meta["migratedFrom"] = 1
    meta["migratedAt"] = meta.get("migratedAt") or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    out["meta"] = meta
    out["schemaVersion"] = 2
    return out


MIGRATIONS: dict[int, MigrationFn] = {
    1: migrate_v1_to_v2,
}


class UnsupportedSchemaVersionError(ValueError):
    def __init__(self, version: Any) -> None:
        super().__init__(
            f"Nepodporovaná verze schématu: {version}. Nejvyšší podporovaná verze je {LATEST_SCHEMA_VERSION}."
        )
        self.version = version


def migrate_profile_to_latest(raw_doc: dict[str, Any]) -> dict[str, Any]:
    ver = raw_doc.get("schemaVersion")
    if not isinstance(ver, int) or isinstance(ver, bool):
        raise UnsupportedSchemaVersionError(ver)
    if ver < 1 or ver > LATEST_SCHEMA_VERSION:
        raise UnsupportedSchemaVersionError(ver)

    current = deepcopy(raw_doc)
    current_ver = ver
    while current_ver < LATEST_SCHEMA_VERSION:
        fn = MIGRATIONS.get(current_ver)
        if fn is None:
            raise UnsupportedSchemaVersionError(current_ver)
        current = fn(current)
        next_ver = current.get("schemaVersion")
        if not isinstance(next_ver, int) or next_ver <= current_ver:
            raise UnsupportedSchemaVersionError(next_ver)
        current_ver = next_ver

    return current
