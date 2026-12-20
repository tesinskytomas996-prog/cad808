"""Konfigurační vrstva a jednotky pro profile_pipeline."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re
from typing import Any


PACKAGE_DIR = Path(__file__).resolve().parent
DEFAULT_TOLERANCES_PATH = PACKAGE_DIR / "config" / "tolerances.yaml"
DEFAULT_SYSTEMS_PATH = PACKAGE_DIR / "config" / "systems.yaml"


def _parse_simple_yaml(text: str) -> dict[str, Any]:
    """Jednoduchý parser pro flat/list YAML konfigurace, pokud není nainstalován PyYAML."""
    try:
        import yaml  # type: ignore

        loaded = yaml.safe_load(text)
        return dict(loaded) if isinstance(loaded, dict) else {}
    except ImportError:
        pass

    data: dict[str, Any] = {}
    current_list_key: str | None = None
    for raw_line in text.splitlines():
        stripped = raw_line.split("#", 1)[0].strip()
        if not stripped:
            continue
        if stripped.startswith("- ") and current_list_key is not None:
            val = stripped[2:].strip().strip('"').strip("'")
            data[current_list_key].append(val)
            continue
        current_list_key = None
        if ":" in stripped:
            key, val_part = stripped.split(":", 1)
            key = key.strip()
            val_part = val_part.strip()
            if val_part == "":
                data[key] = []
                current_list_key = key
            else:
                clean = val_part.strip('"').strip("'")
                if re.fullmatch(r"-?\d+(\.\d+)?([eE][+-]?\d+)?", clean):
                    data[key] = float(clean) if ("." in clean or "e" in clean.lower()) else int(clean)
                else:
                    data[key] = clean
    return data


@dataclass(frozen=True)
class PipelineTolerances:
    contour_closure_mm: float = 0.01
    weight_deviation_pct: float = 3.0
    depth_deviation_mm: float = 0.5
    surface_deviation_pct: float = 10.0
    spline_approximation_mm: float = 0.02
    ellipse_approximation_mm: float = 0.02
    zero_segment_mm: float = 1e-6
    file_code_regex: str = r"^([A-Za-z0-9_-]+)\.dxf$"


def load_tolerances(path: Path = DEFAULT_TOLERANCES_PATH) -> PipelineTolerances:
    if not path.exists():
        return PipelineTolerances()
    raw = _parse_simple_yaml(path.read_text(encoding="utf-8"))
    return PipelineTolerances(
        contour_closure_mm=float(raw.get("contour_closure_mm", 0.01)),
        weight_deviation_pct=float(raw.get("weight_deviation_pct", 3.0)),
        depth_deviation_mm=float(raw.get("depth_deviation_mm", 0.5)),
        surface_deviation_pct=float(raw.get("surface_deviation_pct", 10.0)),
        spline_approximation_mm=float(raw.get("spline_approximation_mm", 0.02)),
        ellipse_approximation_mm=float(raw.get("ellipse_approximation_mm", 0.02)),
        zero_segment_mm=float(raw.get("zero_segment_mm", 1e-6)),
        file_code_regex=str(raw.get("file_code_regex", r"^([A-Za-z0-9_-]+)\.dxf$")),
    )


def load_allowed_systems(path: Path = DEFAULT_SYSTEMS_PATH) -> list[str]:
    if not path.exists():
        return ["COR2000", "COR60", "COR70"]
    raw = _parse_simple_yaml(path.read_text(encoding="utf-8"))
    systems = raw.get("allowed_systems", [])
    return [str(s) for s in systems] if isinstance(systems, list) else ["COR2000", "COR60", "COR70"]


def load_expected_depths(path: Path = DEFAULT_SYSTEMS_PATH) -> dict[str, tuple[float, float]]:
    if not path.exists():
        return {}
    text = path.read_text(encoding="utf-8")
    try:
        import yaml  # type: ignore

        loaded = yaml.safe_load(text)
        if isinstance(loaded, dict) and isinstance(loaded.get("expected_depths_mm"), dict):
            out: dict[str, tuple[float, float]] = {}
            for k, v in loaded["expected_depths_mm"].items():
                if isinstance(v, list) and len(v) == 2:
                    out[str(k)] = (float(v[0]), float(v[1]))
            return out
        return {}
    except ImportError:
        pass

    out: dict[str, tuple[float, float]] = {}
    in_section = False
    for raw_line in text.splitlines():
        clean = raw_line.split("#", 1)[0].rstrip()
        if not clean.strip():
            continue
        if clean.strip() == "expected_depths_mm:":
            in_section = True
            continue
        if in_section:
            if not raw_line.startswith((" ", "\t")):
                break
            m = re.match(r"^\s*([^:]+:[^:]+):\s*\[\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\]", clean)
            if m:
                out[m.group(1).strip()] = (float(m.group(2)), float(m.group(3)))
    return out

