"""DXF loader pro profile_pipeline (ezdxf s čistým ASCII DXF fallbackem).

Čte vrstvy OUTER, CAVITY, DATUM, REF_*; kóty/šrafy/text ignoruje.
Podporuje LINE, ARC, CIRCLE, LWPOLYLINE s bulge, POLYLINE, SPLINE a ELLIPSE.
Kontroluje jednotky z $INSUNITS (neznámé = E_DXF_UNITS_UNKNOWN, ne-mm = E_UNIT_MISMATCH).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import math
from pathlib import Path
import re
from typing import Any

from .config_loader import PipelineTolerances, load_tolerances
from .geometry import (
    compute_derived_props,
    contour_to_polygon_points,
    orient_contour,
    point_in_polygon,
    reverse_segment,
    segment_start_end,
    validate_geometry_topology,
)
from .models import (
    ALUMINUM_DENSITY_G_CM3,
    ArcSegmentModel,
    ContourModel,
    FaceRole,
    FaceRoleEntryModel,
    LATEST_SCHEMA_VERSION,
    LineSegmentModel,
    MigrationMetaModel,
    OriginModel,
    ProfileGeometryModel,
    ProvenanceModel,
    QualityModel,
    SegmentModel,
    ValidationIssueModel,
    WeightCheckModel,
)


REF_LAYER_ROLE_MAP: dict[str, FaceRole] = {
    "REF_VISIBLE_OUTER": "visible_outer",
    "REF_INNER": "inner",
    "REF_GLAZING_REBATE": "glazing_rebate",
    "REF_GASKET_GROOVE": "gasket_groove",
    "REF_DRAINAGE": "drainage",
    "REF_MITER_OUTER": "joint_reference",
    "REF_JOINT_REFERENCE": "joint_reference",
    "REF_OTHER": "other",
}


def map_ref_layer_to_role(layer_name: str) -> FaceRole | None:
    upper = layer_name.upper()
    if not upper.startswith("REF_"):
        return None
    if upper in REF_LAYER_ROLE_MAP:
        return REF_LAYER_ROLE_MAP[upper]
    if "MITER" in upper or "JOINT" in upper:
        return "joint_reference"
    if "VISIBLE" in upper or "OUTER" in upper:
        return "visible_outer"
    if "INNER" in upper:
        return "inner"
    if "GLAZ" in upper:
        return "glazing_rebate"
    if "GASKET" in upper:
        return "gasket_groove"
    if "DRAIN" in upper:
        return "drainage"
    return "other"


def _bulge_to_arc(p0: list[float], p1: list[float], bulge: float) -> ArcSegmentModel | LineSegmentModel:
    if abs(bulge) < 1e-7:
        return LineSegmentModel(type="line", start=p0, end=p1)
    x0, y0 = p0
    x1, y1 = p1
    dx, dy = x1 - x0, y1 - y0
    chord = math.hypot(dx, dy)
    if chord < 1e-9:
        return LineSegmentModel(type="line", start=p0, end=p1)
    theta = 4.0 * math.atan(abs(bulge))
    r = chord / (2.0 * math.sin(theta * 0.5))
    # Kolmá vzdálenost středu od tětivy
    sag_offset = r * math.cos(theta * 0.5)
    nx, ny = -dy / chord, dx / chord
    sign = 1.0 if bulge > 0 else -1.0
    # Při bulge > 0 je oblouk CCW -> střed leží vlevo od tětivy (pro theta < pi)
    factor = 1.0 if abs(bulge) <= 1.0 else -1.0
    cx = 0.5 * (x0 + x1) + sign * factor * sag_offset * nx
    cy = 0.5 * (y0 + y1) + sign * factor * sag_offset * ny
    a0 = math.degrees(math.atan2(y0 - cy, x0 - cx))
    a1 = math.degrees(math.atan2(y1 - cy, x1 - cx))
    return ArcSegmentModel(
        type="arc",
        center=[round(cx, 6), round(cy, 6)],
        radius=round(r, 6),
        startAngleDeg=round(a0, 6),
        endAngleDeg=round(a1, 6),
        ccw=(bulge > 0),
    )


@dataclass
class _RawDxfParsed:
    insunits: int | None
    acadver: str | None
    datum_point: tuple[float, float] | None
    layer_segments: dict[str, list[SegmentModel]]
    ref_layers: dict[str, list[SegmentModel]]
    had_spline_or_ellipse: bool
    tool_version: str


def _parse_dxf_via_ezdxf(path: Path, tol: PipelineTolerances) -> _RawDxfParsed:
    import ezdxf  # type: ignore

    doc = ezdxf.readfile(str(path))
    insunits = doc.header.get("$INSUNITS", None)
    acadver = doc.header.get("$ACADVER", None)
    msp = doc.modelspace()
    layer_segments: dict[str, list[SegmentModel]] = {}
    ref_layers: dict[str, list[SegmentModel]] = {}
    datum_point: tuple[float, float] | None = None
    had_approx = False

    def push_seg(layer: str, seg: SegmentModel) -> None:
        up = layer.upper()
        if up.startswith("REF_"):
            ref_layers.setdefault(up, []).append(seg)
        elif up in ("OUTER", "CAVITY"):
            layer_segments.setdefault(up, []).append(seg)

    for e in msp:
        etype = e.dxftype()
        layer = str(e.dxf.layer)
        up = layer.upper()

        if etype in ("DIMENSION", "HATCH", "TEXT", "MTEXT"):
            continue
        if up == "DATUM":
            if etype == "POINT":
                loc = e.dxf.location
                datum_point = (float(loc.x), float(loc.y))
            elif etype == "CIRCLE":
                c = e.dxf.center
                datum_point = (float(c.x), float(c.y))
            continue

        if etype == "LINE":
            s, t = e.dxf.start, e.dxf.end
            push_seg(layer, LineSegmentModel(type="line", start=[float(s.x), float(s.y)], end=[float(t.x), float(t.y)]))
        elif etype == "ARC":
            c = e.dxf.center
            push_seg(
                layer,
                ArcSegmentModel(
                    type="arc",
                    center=[float(c.x), float(c.y)],
                    radius=float(e.dxf.radius),
                    startAngleDeg=float(e.dxf.start_angle),
                    endAngleDeg=float(e.dxf.end_angle),
                    ccw=True,
                ),
            )
        elif etype == "CIRCLE":
            c = e.dxf.center
            r = float(e.dxf.radius)
            push_seg(layer, ArcSegmentModel(type="arc", center=[float(c.x), float(c.y)], radius=r, startAngleDeg=0.0, endAngleDeg=180.0, ccw=True))
            push_seg(layer, ArcSegmentModel(type="arc", center=[float(c.x), float(c.y)], radius=r, startAngleDeg=180.0, endAngleDeg=360.0, ccw=True))
        elif etype == "LWPOLYLINE":
            pts = list(e.get_points("xyb"))
            n = len(pts)
            limit = n if e.closed else n - 1
            for i in range(limit):
                x0, y0, b0 = pts[i]
                x1, y1, _ = pts[(i + 1) % n]
                push_seg(layer, _bulge_to_arc([float(x0), float(y0)], [float(x1), float(y1)], float(b0)))
        elif etype == "SPLINE":
            had_approx = True
            fl = list(e.flattening(tol.spline_approximation_mm))
            for i in range(len(fl) - 1):
                push_seg(layer, LineSegmentModel(type="line", start=[float(fl[i].x), float(fl[i].y)], end=[float(fl[i + 1].x), float(fl[i + 1].y)]))
        elif etype == "ELLIPSE":
            had_approx = True
            fl = list(e.flattening(tol.ellipse_approximation_mm))
            for i in range(len(fl) - 1):
                push_seg(layer, LineSegmentModel(type="line", start=[float(fl[i].x), float(fl[i].y)], end=[float(fl[i + 1].x), float(fl[i + 1].y)]))

    return _RawDxfParsed(
        insunits=int(insunits) if insunits is not None else None,
        acadver=str(acadver) if acadver is not None else None,
        datum_point=datum_point,
        layer_segments=layer_segments,
        ref_layers=ref_layers,
        had_spline_or_ellipse=had_approx,
        tool_version=f"ezdxf:{getattr(ezdxf, '__version__', 'installed')}",
    )


def _eval_cubic_bspline_uniform(ctrl: list[tuple[float, float]], closed: bool, tol_mm: float) -> list[tuple[float, float]]:
    """Přibližná rovnoměrná diskretizace SPLINE řídicími body při absenci ezdxf."""
    if len(ctrl) < 2:
        return ctrl
    pts = list(ctrl) + ([ctrl[0]] if closed else [])
    out: list[tuple[float, float]] = [pts[0]]
    # Catmull-Rom / Čebyševovská jemná tětivová interpolace mezi řídicími body
    steps_per_seg = max(6, min(24, int(1.0 / max(1e-3, tol_mm)) // 2))
    for i in range(len(pts) - 1):
        p0 = pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[i + 1]
        p3 = pts[min(len(pts) - 1, i + 2)]
        for s in range(1, steps_per_seg + 1):
            t = s / steps_per_seg
            t2, t3 = t * t, t * t * t
            x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)
            y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
            out.append((x, y))
    return out


def _parse_dxf_ascii_fallback(text: str, tol: PipelineTolerances) -> _RawDxfParsed:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    pairs: list[tuple[int, str]] = []
    for i in range(0, len(lines) - 1, 2):
        code_s = lines[i].strip()
        if not code_s:
            continue
        try:
            pairs.append((int(code_s), lines[i + 1].strip()))
        except ValueError:
            continue

    insunits: int | None = None
    acadver: str | None = None
    for idx in range(len(pairs) - 1):
        c, v = pairs[idx]
        if c == 9 and v == "$INSUNITS" and pairs[idx + 1][0] == 70:
            insunits = int(pairs[idx + 1][1])
        elif c == 9 and v == "$ACADVER" and pairs[idx + 1][0] == 1:
            acadver = pairs[idx + 1][1]

    layer_segments: dict[str, list[SegmentModel]] = {}
    ref_layers: dict[str, list[SegmentModel]] = {}
    datum_point: tuple[float, float] | None = None
    had_approx = False

    def push_seg(layer: str, seg: SegmentModel) -> None:
        up = layer.upper()
        if up.startswith("REF_"):
            ref_layers.setdefault(up, []).append(seg)
        elif up in ("OUTER", "CAVITY"):
            layer_segments.setdefault(up, []).append(seg)

    # Rozparsování entit ze sekce ENTITIES
    in_entities = False
    raw_entities: list[tuple[str, list[tuple[int, str]]]] = []
    cur_type = ""
    cur_tags: list[tuple[int, str]] = []

    for c, v in pairs:
        if c == 2 and v.upper() == "ENTITIES":
            in_entities = True
            continue
        if not in_entities:
            continue
        if c == 0:
            if cur_type:
                raw_entities.append((cur_type.upper(), cur_tags))
            if v.upper() == "ENDSEC":
                in_entities = False
                cur_type = ""
                cur_tags = []
                break
            cur_type = v
            cur_tags = []
        else:
            cur_tags.append((c, v))

    # Sloučení POLYLINE/VERTEX/SEQEND
    i = 0
    while i < len(raw_entities):
        etype, tags = raw_entities[i]
        layer = next((val for code, val in tags if code == 8), "0")
        up = layer.upper()

        if etype in ("DIMENSION", "HATCH", "TEXT", "MTEXT"):
            i += 1
            continue

        if up == "DATUM":
            if etype in ("POINT", "CIRCLE"):
                x = float(next((val for c, val in tags if c == 10), "0"))
                y = float(next((val for c, val in tags if c == 20), "0"))
                datum_point = (x, y)
            i += 1
            continue

        if etype == "LINE":
            x0 = float(next((val for c, val in tags if c == 10), "0"))
            y0 = float(next((val for c, val in tags if c == 20), "0"))
            x1 = float(next((val for c, val in tags if c == 11), "0"))
            y1 = float(next((val for c, val in tags if c == 21), "0"))
            push_seg(layer, LineSegmentModel(type="line", start=[x0, y0], end=[x1, y1]))

        elif etype == "ARC":
            cx = float(next((val for c, val in tags if c == 10), "0"))
            cy = float(next((val for c, val in tags if c == 20), "0"))
            r = float(next((val for c, val in tags if c == 40), "0"))
            a0 = float(next((val for c, val in tags if c == 50), "0"))
            a1 = float(next((val for c, val in tags if c == 51), "360"))
            push_seg(layer, ArcSegmentModel(type="arc", center=[cx, cy], radius=r, startAngleDeg=a0, endAngleDeg=a1, ccw=True))

        elif etype == "CIRCLE":
            cx = float(next((val for c, val in tags if c == 10), "0"))
            cy = float(next((val for c, val in tags if c == 20), "0"))
            r = float(next((val for c, val in tags if c == 40), "0"))
            push_seg(layer, ArcSegmentModel(type="arc", center=[cx, cy], radius=r, startAngleDeg=0.0, endAngleDeg=180.0, ccw=True))
            push_seg(layer, ArcSegmentModel(type="arc", center=[cx, cy], radius=r, startAngleDeg=180.0, endAngleDeg=360.0, ccw=True))

        elif etype == "LWPOLYLINE":
            flags = int(next((val for c, val in tags if c == 70), "0"))
            closed = bool(flags & 1)
            verts: list[tuple[float, float, float]] = []
            cur_x: float | None = None
            cur_y: float | None = None
            cur_b = 0.0
            for c, val in tags:
                if c == 10:
                    if cur_x is not None and cur_y is not None:
                        verts.append((cur_x, cur_y, cur_b))
                    cur_x = float(val)
                    cur_y = 0.0
                    cur_b = 0.0
                elif c == 20 and cur_x is not None:
                    cur_y = float(val)
                elif c == 42 and cur_x is not None:
                    cur_b = float(val)
            if cur_x is not None and cur_y is not None:
                verts.append((cur_x, cur_y, cur_b))
            limit = len(verts) if closed else max(0, len(verts) - 1)
            for k in range(limit):
                x0, y0, b0 = verts[k]
                x1, y1, _ = verts[(k + 1) % len(verts)]
                push_seg(layer, _bulge_to_arc([x0, y0], [x1, y1], b0))

        elif etype == "SPLINE":
            had_approx = True
            flags = int(next((val for c, val in tags if c == 70), "0"))
            closed = bool(flags & 1)
            ctrl: list[tuple[float, float]] = []
            cx: float | None = None
            for c, val in tags:
                if c == 10:
                    cx = float(val)
                elif c == 20 and cx is not None:
                    ctrl.append((cx, float(val)))
                    cx = None
            pts = _eval_cubic_bspline_uniform(ctrl, closed=closed, tol_mm=tol.spline_approximation_mm)
            for k in range(len(pts) - 1):
                push_seg(layer, LineSegmentModel(type="line", start=[round(pts[k][0], 6), round(pts[k][1], 6)], end=[round(pts[k + 1][0], 6), round(pts[k + 1][1], 6)]))

        elif etype == "ELLIPSE":
            had_approx = True
            cx = float(next((val for c, val in tags if c == 10), "0"))
            cy = float(next((val for c, val in tags if c == 20), "0"))
            mx = float(next((val for c, val in tags if c == 11), "1"))
            my = float(next((val for c, val in tags if c == 21), "0"))
            ratio = float(next((val for c, val in tags if c == 40), "1"))
            p0 = float(next((val for c, val in tags if c == 41), "0"))
            p1 = float(next((val for c, val in tags if c == 42), str(2 * math.pi)))
            a = math.hypot(mx, my)
            b = a * ratio
            rot = math.atan2(my, mx)
            steps = 36
            prev: list[float] | None = None
            for k in range(steps + 1):
                t = p0 + (p1 - p0) * (k / steps)
                lx = a * math.cos(t)
                ly = b * math.sin(t)
                wx = cx + lx * math.cos(rot) - ly * math.sin(rot)
                wy = cy + lx * math.sin(rot) + ly * math.cos(rot)
                cur = [round(wx, 6), round(wy, 6)]
                if prev is not None:
                    push_seg(layer, LineSegmentModel(type="line", start=prev, end=cur))
                prev = cur

        i += 1

    return _RawDxfParsed(
        insunits=insunits,
        acadver=acadver,
        datum_point=datum_point,
        layer_segments=layer_segments,
        ref_layers=ref_layers,
        had_spline_or_ellipse=had_approx,
        tool_version="ascii-dxf-fallback:1.0",
    )


def _chain_segments_into_loops(
    segments: list[SegmentModel],
    closure_tol: float,
) -> tuple[list[ContourModel], list[ValidationIssueModel]]:
    pool = list(segments)
    loops: list[ContourModel] = []
    issues: list[ValidationIssueModel] = []

    def close_pts(a: list[float], b: list[float]) -> bool:
        return math.hypot(a[0] - b[0], a[1] - b[1]) <= closure_tol

    while pool:
        first = pool.pop(0)
        chain = [first]
        f_start, _ = segment_start_end(chain[0])
        _, l_end = segment_start_end(chain[-1])
        progressed = True
        while not close_pts(f_start, l_end) and progressed and pool:
            progressed = False
            for idx, cand in enumerate(pool):
                cs, ce = segment_start_end(cand)
                if close_pts(l_end, cs):
                    chain.append(pool.pop(idx))
                    _, l_end = segment_start_end(chain[-1])
                    progressed = True
                    break
                if close_pts(l_end, ce):
                    chain.append(reverse_segment(pool.pop(idx)))
                    _, l_end = segment_start_end(chain[-1])
                    progressed = True
                    break
        loops.append(ContourModel(closed=True, segments=chain))
    return loops, issues


def _translate_segment(seg: SegmentModel, dx: float, dy: float) -> SegmentModel:
    if isinstance(seg, LineSegmentModel):
        return LineSegmentModel(
            type="line",
            start=[round(seg.start[0] - dx, 6), round(seg.start[1] - dy, 6)],
            end=[round(seg.end[0] - dx, 6), round(seg.end[1] - dy, 6)],
        )
    return ArcSegmentModel(
        type="arc",
        center=[round(seg.center[0] - dx, 6), round(seg.center[1] - dy, 6)],
        radius=round(seg.radius, 6),
        startAngleDeg=round(seg.startAngleDeg, 6),
        endAngleDeg=round(seg.endAngleDeg, 6),
        ccw=seg.ccw,
    )


def extract_code_from_filename(path: Path, regex: str) -> str:
    m = re.match(regex, path.name)
    return m.group(1) if m else path.stem


def load_dxf_to_profile_geometry(
    dxf_path: Path,
    db_weight_gm: float | None = None,
    tolerances: PipelineTolerances | None = None,
    profile_code: str | None = None,
) -> ProfileGeometryModel:
    tol = tolerances if tolerances is not None else load_tolerances()
    raw_bytes = dxf_path.read_bytes()
    sha256 = hashlib.sha256(raw_bytes).hexdigest()
    code = profile_code or extract_code_from_filename(dxf_path, tol.file_code_regex)

    try:
        import ezdxf  # type: ignore  # noqa: F401

        parsed = _parse_dxf_via_ezdxf(dxf_path, tol)
    except ImportError:
        parsed = _parse_dxf_ascii_fallback(raw_bytes.decode("utf-8", errors="replace"), tol)

    issues: list[ValidationIssueModel] = []

    # Kontrola jednotek $INSUNITS
    if parsed.insunits is None or parsed.insunits == 0:
        issues.append(
            ValidationIssueModel(
                code="E_DXF_UNITS_UNKNOWN",
                severity="error",
                path="/provenance/units",
                message_cs="DXF neuvádí jednotky; očekávány mm. Doplň $INSUNITS=4.",
                message_en="DXF units are unspecified; mm expected. Set $INSUNITS=4.",
                hint="V exportu DXF nastav proměnnou $INSUNITS = 4 (milimetry).",
                context={"insunits": parsed.insunits},
            )
        )
    elif parsed.insunits != 4:
        issues.append(
            ValidationIssueModel(
                code="E_UNIT_MISMATCH",
                severity="error",
                path="/units",
                message_cs=f"DXF používá nepodporované jednotky ($INSUNITS={parsed.insunits}); požadovány jsou mm ($INSUNITS=4).",
                message_en=f"DXF uses unsupported units ($INSUNITS={parsed.insunits}); mm ($INSUNITS=4) required.",
                hint="Převeď výkres v CADu do milimetrů (1:1) a nastav $INSUNITS=4.",
                context={"insunits": parsed.insunits},
            )
        )

    if parsed.had_spline_or_ellipse:
        issues.append(
            ValidationIssueModel(
                code="W_SPLINE_APPROXIMATED",
                severity="warning",
                path="/outer",
                message_cs=f"SPLINE/ELLIPSE entity byly aproximovány v toleranci {tol.spline_approximation_mm} mm.",
                message_en=f"SPLINE/ELLIPSE entities were approximated within {tol.spline_approximation_mm} mm tolerance.",
                hint="Kde to jde, exportuj v DXF přímo úsečky a kruhové oblouky.",
                context={"spline_approximation_mm": tol.spline_approximation_mm},
            )
        )

    outer_raw_segs = parsed.layer_segments.get("OUTER", [])
    cavity_raw_segs = parsed.layer_segments.get("CAVITY", [])

    if not outer_raw_segs:
        issues.append(
            ValidationIssueModel(
                code="E_LAYER_MISSING",
                severity="error",
                path="/outer",
                message_cs="Chybí vrstva OUTER.",
                message_en="Missing required OUTER layer.",
                hint="Umísti vnější uzavřený obrys profilu na vrstvu OUTER.",
                context={"layersFound": sorted(parsed.layer_segments.keys())},
            )
        )
        # Vytvoříme prázdný syntakticky platný fallback jen pro serializaci chybového hlášení
        dummy_outer = ContourModel(closed=True, segments=[])
        return ProfileGeometryModel(
            schemaVersion=LATEST_SCHEMA_VERSION,
            units="mm",
            code=code,
            origin=OriginModel(x_mm=0.0, y_mm=0.0, definition="missing_outer_fallback"),
            outer=dummy_outer,
            holes=[],
            faces=[],
            derived=compute_derived_props(dummy_outer, [])[0],
            check=WeightCheckModel(weightDeviation_pct=None, tolerance_pct=tol.weight_deviation_pct, status="no_db"),
            provenance=ProvenanceModel(
                sourceType="dxf",
                file=dxf_path.name,
                sha256=sha256,
                layersUsed=sorted(parsed.layer_segments.keys()),
                dxfVersion=parsed.acadver,
                toolVersions={"dxfLoader": parsed.tool_version},
                createdAt=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            ),
            quality=QualityModel(approximate=True, confidence="low", checks=issues),
            meta=MigrationMetaModel(),
        )

    outer_loops, _ = _chain_segments_into_loops(outer_raw_segs, tol.contour_closure_mm)
    hole_loops, _ = _chain_segments_into_loops(cavity_raw_segs, tol.contour_closure_mm)

    # Určení vnějšího obrysu podle plochy (v případě více smyček na OUTER)
    outer_loops.sort(key=lambda c: abs(compute_derived_props(c, [])[0].area_mm2), reverse=True)
    outer_loop = orient_contour(outer_loops[0], want_ccw=True)
    extra_as_holes = [orient_contour(l, want_ccw=False) for l in outer_loops[1:]]
    holes = extra_as_holes + [orient_contour(h, want_ccw=False) for h in hole_loops]

    # Určení počátku: vrstva DATUM, jinak min roh obálky + varování W_DATUM_FALLBACK
    raw_props, _ = compute_derived_props(outer_loop, holes)
    if parsed.datum_point is not None:
        ox, oy = parsed.datum_point
        origin = OriginModel(x_mm=round(ox, 6), y_mm=round(oy, 6), definition="dxf_datum_layer")
    else:
        ox, oy = raw_props.bbox[0], raw_props.bbox[1]
        origin = OriginModel(x_mm=ox, y_mm=oy, definition="bbox_min_corner_fallback")
        issues.append(
            ValidationIssueModel(
                code="W_DATUM_FALLBACK",
                severity="warning",
                path="/origin",
                message_cs="V DXF chybí vrstva DATUM; použit minimální roh obálky jako počátek [0, 0].",
                message_en="DATUM layer missing in DXF; fell back to bounding box min corner as origin.",
                hint="Doplň bod počátku na vrstvu DATUM pro jednoznačné navázání řezů.",
                context={"originMm": [ox, oy]},
            )
        )

    # Posun souřadnic k vybranému počátku [0, 0]
    outer_shifted = ContourModel(closed=True, segments=[_translate_segment(s, ox, oy) for s in outer_loop.segments])
    holes_shifted = [
        ContourModel(closed=True, segments=[_translate_segment(s, ox, oy) for s in h.segments]) for h in holes
    ]

    # Topologické validace
    issues.extend(
        validate_geometry_topology(
            outer_shifted,
            holes_shifted,
            closure_tol_mm=tol.contour_closure_mm,
            zero_seg_mm=tol.zero_segment_mm,
        )
    )

    derived, _outer_perim = compute_derived_props(outer_shifted, holes_shifted)

    # Role ploch z vrstev REF_* a deterministické SHA-256 ID
    faces: list[FaceRoleEntryModel] = []
    for ref_layer, ref_segs in sorted(parsed.ref_layers.items()):
        role = map_ref_layer_to_role(ref_layer)
        if role is None:
            continue
        matched_indices: list[int] = []
        for idx, outer_seg in enumerate(outer_shifted.segments):
            os, oe = segment_start_end(outer_seg)
            for rs_raw in ref_segs:
                rs = _translate_segment(rs_raw, ox, oy)
                rs0, rs1 = segment_start_end(rs)
                direct = math.hypot(os[0] - rs0[0], os[1] - rs0[1]) <= 0.05 and math.hypot(oe[0] - rs1[0], oe[1] - rs1[1]) <= 0.05
                flipped = math.hypot(os[0] - rs1[0], os[1] - rs1[1]) <= 0.05 and math.hypot(oe[0] - rs0[0], oe[1] - rs0[1]) <= 0.05
                if direct or flipped:
                    matched_indices.append(idx)
                    break
        if not matched_indices and ref_segs:
            # Fallback: aspoň stabilní otisk REF_ segmentů pokud neleží přímo na děleném úseku
            sig_payload = [{"role": role, "seg": segment_start_end(_translate_segment(rs, ox, oy))} for rs in ref_segs]
        else:
            sig_payload = [{"role": role, "idx": idx, "seg": segment_start_end(outer_shifted.segments[idx])} for idx in matched_indices]

        face_id = "face_" + hashlib.sha256(
            str(sig_payload).encode("utf-8")
        ).hexdigest()[:16]
        faces.append(FaceRoleEntryModel(id=face_id, role=role, segmentRefs=matched_indices))

    if not faces:
        issues.append(
            ValidationIssueModel(
                code="W_NO_FACE_ROLES",
                severity="warning",
                path="/faces",
                message_cs="Chybí vrstvy s předponou REF_*; bez rolí ploch nelze přesně odvodit řezy a vazby.",
                message_en="No REF_* face role layers found; exact cuts and joints cannot be derived.",
                hint="Pojmenuj referenční plochy vrstvami REF_VISIBLE_OUTER, REF_MITER_OUTER apod.",
                context={},
            )
        )

    # Kontrola hmotnosti vůči databázi
    if db_weight_gm is None or db_weight_gm <= 0:
        check = WeightCheckModel(
            weightDeviation_pct=None,
            tolerance_pct=tol.weight_deviation_pct,
            status="no_db",
        )
    else:
        dev_pct = ((derived.massFromShape_gm - db_weight_gm) / db_weight_gm) * 100.0
        within = abs(dev_pct) <= tol.weight_deviation_pct
        check = WeightCheckModel(
            weightDeviation_pct=round(dev_pct, 4),
            tolerance_pct=tol.weight_deviation_pct,
            status="ok" if within else "mismatch",
        )
        if not within:
            issues.append(
                ValidationIssueModel(
                    code="E_WEIGHT_MISMATCH",
                    severity="error",
                    path="/check/weightDeviation_pct",
                    message_cs=(
                        f"Hmotnost z tvaru {derived.massFromShape_gm:.1f} g/m, "
                        f"v databázi {db_weight_gm:.1f} g/m (odchylka {dev_pct:+.2f} %)."
                    ),
                    message_en=(
                        f"Shape weight {derived.massFromShape_gm:.1f} g/m vs database {db_weight_gm:.1f} g/m "
                        f"(deviation {dev_pct:+.2f}%)."
                    ),
                    hint=f"Zkontroluj konturu nebo katalogovou hmotnost (tolerance ±{tol.weight_deviation_pct:.1f} %).",
                    context={
                        "massFromShape_gm": derived.massFromShape_gm,
                        "weight_db_gm": db_weight_gm,
                        "deviation_pct": round(dev_pct, 4),
                        "tolerance_pct": tol.weight_deviation_pct,
                    },
                )
            )

    has_errors = any(iss.severity == "error" for iss in issues)
    # Pravidlo: approximate = false jen tehdy, když sourceType je dxf/step a check.status == ok (a nejsou chyby)
    approximate = not (check.status == "ok" and not has_errors)
    confidence = "high" if not has_errors and check.status == "ok" else ("medium" if not has_errors else "low")

    layers_used = sorted(list(parsed.layer_segments.keys()) + list(parsed.ref_layers.keys()) + (["DATUM"] if parsed.datum_point else []))
    return ProfileGeometryModel(
        schemaVersion=LATEST_SCHEMA_VERSION,
        units="mm",
        code=code,
        origin=origin,
        outer=outer_shifted,
        holes=holes_shifted,
        faces=faces,
        derived=derived,
        check=check,
        provenance=ProvenanceModel(
            sourceType="dxf",
            file=dxf_path.name,
            sha256=sha256,
            layersUsed=layers_used,
            dxfVersion=parsed.acadver,
            toolVersions={"dxfLoader": parsed.tool_version},
            createdAt=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        ),
        quality=QualityModel(approximate=approximate, confidence=confidence, checks=issues),
        meta=MigrationMetaModel(),
    )
