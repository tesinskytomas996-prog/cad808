"""Export JSON Schema ze zdrojových Python modelů do složky `schemas/`."""

from __future__ import annotations

import json
from pathlib import Path
from .models import build_json_schemas


def export_schemas(output_dir: Path | None = None) -> tuple[Path, Path]:
    repo_root = Path(__file__).resolve().parent.parent
    target_dir = output_dir if output_dir is not None else repo_root / "schemas"
    target_dir.mkdir(parents=True, exist_ok=True)

    input_schema, geometry_schema = build_json_schemas()

    input_path = target_dir / "profile_input.schema.json"
    geom_path = target_dir / "profile_geometry.schema.json"

    input_path.write_text(json.dumps(input_schema, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    geom_path.write_text(json.dumps(geometry_schema, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return input_path, geom_path
