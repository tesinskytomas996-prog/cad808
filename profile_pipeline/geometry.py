"""2D geometrické kontroly, orientace smyček a výpočet průřezových charakteristik (Shapely / čistý Python)."""

from __future__ import annotations

import hashlib
import json
import math
from typing import Any

from .models import (
    ALUMINUM_DENSITY_G_CM3,
    ArcSegmentModel,
    ContourModel,
    DerivedSectionPropsModel,
    LineSegmentModel,
    SegmentModel,
    ValidationIssueModel,
)


def segment_start_end(seg: SegmentModel) -> tuple[list[float], list[float]]:
    if isinstance(seg, LineSegmentModel):
        return list(seg.start), list(seg.end)
    a0 = math.radians(seg.startAngleDeg)
    a1 = math.radians(seg.endAngleDeg)
    return (
        [seg.center[0] + seg.radius * math.cos(a0), seg.center[1] + seg.radius * math.sin(a0)],
        [seg.center[0] + seg.radius * math.cos(a1), seg.center[1] + seg.radius * math.sin(a1)],
    )


def reverse_segment(seg: SegmentModel) -> SegmentModel:
    if isinstance(seg, LineSegmentModel):
        return LineSegmentModel(type="line", start=list(seg.end), end=list(seg.start))
    return ArcSegmentModel(
        type="arc",
        center=list(seg.center),
        radius=seg.radius,
        startAngleDeg=seg.endAngleDeg,
        endAngleDeg=seg.startAngleDeg,
        ccw=not seg.ccw,
    )


def segment_length(seg: SegmentModel) -> float:
    if isinstance(seg, LineSegmentModel):
        return math.hypot(seg.end[0] - seg.start[0], seg.end[1] - seg.start[1])
    span = arc_signed_span_deg(seg)
    return abs(math.radians(span)) * seg.radius


def arc_signed_span_deg(seg: ArcSegmentModel) -> float:
    a0 = seg.startAngleDeg % 360.0
    a1 = seg.endAngleDeg % 360.0
    if seg.ccw:
        delta = (a1 - a0) % 360.0
        if delta <= 1e-9:
            delta = 360.0
        return delta
    delta = (a0 - a1) % 360.0
    if delta <= 1e-9:
        delta = 360.0
    return -delta


def sample_segment_points(seg: SegmentModel, arc_steps: int = 32) -> list[tuple[float, float]]:
    if isinstance(seg, LineSegmentModel):
        return [(float(seg.start[0]), float(seg.start[1])), (float(seg.end[0]), float(seg.end[1]))]
    span = arc_signed_span_deg(seg)
    steps = max(4, min(128, int(abs(span) / 360.0 * arc_steps)))
    pts: list[tuple[float, float]] = []
    for i in range(steps + 1):
        ang = math.radians(seg.startAngleDeg + span * (i / steps))
        pts.append((seg.center[0] + seg.radius * math.cos(ang), seg.center[1] + seg.radius * math.sin(ang)))
    return pts


def contour_to_polygon_points(contour: ContourModel, arc_steps: int = 48) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for seg in contour.segments:
        spts = sample_segment_points(seg, arc_steps=arc_steps)
        if not pts:
            pts.extend(spts[:-1])
        else:
            pts.extend(spts[:-1])
    return pts


def _signed_area_pts(pts: list[tuple[float, float]]) -> float:
    s = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        s += x0 * y1 - x1 * y0
    return 0.5 * s


def _contour_signed_area(contour: ContourModel) -> float:
    """Přesný výpočet orientované plochy kontury složené z úseček a oblouků."""
    pts: list[tuple[float, float]] = []
    for seg in contour.segments:
        s, _e = segment_start_end(seg)
        pts.append((s[0], s[1]))
    poly_area = _signed_area_pts(pts)

    arc_corr = 0.0
    for seg in contour.segments:
        if isinstance(seg, ArcSegmentModel):
            theta = math.radians(arc_signed_span_deg(seg))
            # Kruhová úseč: (r^2 / 2) * (theta - sin(theta))
            arc_corr += 0.5 * (seg.radius ** 2) * (theta - math.sin(theta))
    return poly_area + arc_corr


def orient_contour(contour: ContourModel, want_ccw: bool) -> ContourModel:
    area = _contour_signed_area(contour)
    is_ccw = area >= 0
    if is_ccw == want_ccw:
        return contour
    reversed_segs = [reverse_segment(seg) for seg in reversed(contour.segments)]
    return ContourModel(closed=True, segments=reversed_segs)


def _segments_cross(a0: tuple[float, float], a1: tuple[float, float], b0: tuple[float, float], b1: tuple[float, float]) -> bool:
    eps = 1e-8

    def cross(o: tuple[float, float], p: tuple[float, float], q: tuple[float, float]) -> float:
        return (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])

    d1 = cross(a0, a1, b0)
    d2 = cross(a0, a1, b1)
    d3 = cross(b0, b1, a0)
    d4 = cross(b0, b1, a1)
    return ((d1 > eps and d2 < -eps) or (d1 < -eps and d2 > eps)) and (
        (d3 > eps and d4 < -eps) or (d3 < -eps and d4 > eps)
    )


def check_polygon_self_intersection(pts: list[tuple[float, float]]) -> tuple[float, float] | None:
    try:
        from shapely.geometry import Polygon  # type: ignore

        poly = Polygon(pts)
        if not poly.is_valid:
            return pts[0] if pts else None
        return None
    except ImportError:
        pass

    n = len(pts)
    for i in range(n):
        a0 = pts[i]
        a1 = pts[(i + 1) % n]
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            b0 = pts[j]
            b1 = pts[(j + 1) % n]
            if _segments_cross(a0, a1, b0, b1):
                return a1
    return None


def point_in_polygon(pt: tuple[float, float], poly: list[tuple[float, float]]) -> bool:
    try:
        from shapely.geometry import Point, Polygon  # type: ignore

        return Polygon(poly).contains(Point(pt))
    except ImportError:
        pass

    inside = False
    x, y = pt
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) if abs(yj - yi) > 1e-18 else 1e-18) + xi):
            inside = not inside
        j = i
    return inside


def polygons_overlap_or_intersect(p1: list[tuple[float, float]], p2: list[tuple[float, float]]) -> bool:
    try:
        from shapely.geometry import Polygon  # type: ignore

        g1 = Polygon(p1)
        g2 = Polygon(p2)
        return g1.intersects(g2) and g1.intersection(g2).area > 1e-6
    except ImportError:
        pass

    if any(point_in_polygon(pt, p2) for pt in p1) or any(point_in_polygon(pt, p1) for pt in p2):
        return True
    n1, n2 = len(p1), len(p2)
    for i in range(n1):
        for j in range(n2):
            if _segments_cross(p1[i], p1[(i + 1) % n1], p2[j], p2[(j + 1) % n2]):
                return True
    return False


def validate_geometry_topology(
    outer: ContourModel,
    holes: list[ContourModel],
    closure_tol_mm: float = 0.01,
    zero_seg_mm: float = 1e-6,
) -> list[ValidationIssueModel]:
    """Ověří uzavřenost, nulové segmenty, samoprotnutí, vnoření dutin a vzájemné nepřekrytí dutin."""
    issues: list[ValidationIssueModel] = []

    def check_loop(loop: ContourModel, label: str, pointer: str) -> None:
        if not loop.segments:
            issues.append(
                ValidationIssueModel(
                    code="E_CONTOUR_OPEN",
                    severity="error",
                    path=pointer,
                    message_cs=f"Kontura na vrstvě {label} neobsahuje žádné segmenty.",
                    message_en=f"Contour on layer {label} has no segments.",
                    hint="Zkontroluj DXF geometrii.",
                    context={},
                )
            )
            return
        for idx, seg in enumerate(loop.segments):
            if segment_length(seg) <= zero_seg_mm:
                s, _e = segment_start_end(seg)
                issues.append(
                    ValidationIssueModel(
                        code="E_ZERO_LENGTH_SEGMENT",
                        severity="error",
                        path=f"{pointer}/segments/{idx}",
                        message_cs=f"Nulový segment #{idx} na vrstvě {label} v bodě [{s[0]:.3f}; {s[1]:.3f}].",
                        message_en=f"Zero-length segment #{idx} on layer {label}.",
                        hint="Odstraň duplicitní koncové body segmentu.",
                        context={"point": s, "segmentIndex": idx},
                    )
                )

        segs = loop.segments
        for idx in range(len(segs)):
            _s0, e0 = segment_start_end(segs[idx])
            s1, _e1 = segment_start_end(segs[(idx + 1) % len(segs)])
            gap = math.hypot(s1[0] - e0[0], s1[1] - e0[1])
            if gap > closure_tol_mm:
                issues.append(
                    ValidationIssueModel(
                        code="E_CONTOUR_OPEN",
                        severity="error",
                        path=pointer,
                        message_cs=(
                            f"Kontura na vrstvě {label} není uzavřená: mezera {gap:.2f} mm "
                            f"mezi [{e0[0]:.2f}; {e0[1]:.2f}] a [{s1[0]:.2f}; {s1[1]:.2f}]."
                        ),
                        message_en=(
                            f"Contour on layer {label} is open: gap {gap:.2f} mm "
                            f"between [{e0[0]:.2f}, {e0[1]:.2f}] and [{s1[0]:.2f}, {s1[1]:.2f}]."
                        ),
                        hint=f"Zmenši mezeru pod {closure_tol_mm} mm.",
                        context={"gap_mm": round(gap, 6), "from": e0, "to": s1, "layer": label},
                    )
                )
                break

    check_loop(outer, "OUTER", "/outer")
    outer_pts = contour_to_polygon_points(outer, arc_steps=64)
    hit = check_polygon_self_intersection(outer_pts)
    if hit is not None:
        issues.append(
            ValidationIssueModel(
                code="E_SELF_INTERSECT",
                severity="error",
                path="/outer",
                message_cs=f"Vnější obrys OUTER se sám protíná v okolí [{hit[0]:.2f}; {hit[1]:.2f}].",
                message_en="Outer contour self-intersects.",
                hint="Oprav překřížené čáry v DXF.",
                context={"point": [hit[0], hit[1]]},
            )
        )

    hole_polys: list[list[tuple[float, float]]] = []
    for h_idx, hole in enumerate(holes):
        check_loop(hole, "CAVITY", f"/holes/{h_idx}")
        h_pts = contour_to_polygon_points(hole, arc_steps=64)
        h_hit = check_polygon_self_intersection(h_pts)
        if h_hit is not None:
            issues.append(
                ValidationIssueModel(
                    code="E_SELF_INTERSECT",
                    severity="error",
                    path=f"/holes/{h_idx}",
                    message_cs=f"Dutina #{h_idx} se sama protíná v okolí [{h_hit[0]:.2f}; {h_hit[1]:.2f}].",
                    message_en=f"Hole #{h_idx} self-intersects.",
                    hint="Oprav geometrii dutiny.",
                    context={"point": [h_hit[0], h_hit[1]]},
                )
            )
        if h_pts and outer_pts and not all(point_in_polygon(pt, outer_pts) for pt in h_pts[: max(1, len(h_pts))]):
            issues.append(
                ValidationIssueModel(
                    code="E_HOLE_OUTSIDE",
                    severity="error",
                    path=f"/holes/{h_idx}",
                    message_cs=f"Dutina #{h_idx} neleží celá uvnitř vnějšího obrysu OUTER.",
                    message_en=f"Cavity #{h_idx} extends outside outer contour.",
                    hint="Zkontroluj vrstvu CAVITY a umístění dutiny.",
                    context={"holeIndex": h_idx, "samplePoint": [h_pts[0][0], h_pts[0][1]]},
                )
            )
        for prev_idx, prev_pts in enumerate(hole_polys):
            if polygons_overlap_or_intersect(h_pts, prev_pts):
                issues.append(
                    ValidationIssueModel(
                        code="E_HOLE_OVERLAP",
                        severity="error",
                        path=f"/holes/{h_idx}",
                        message_cs=f"Dutina #{h_idx} se překrývá s dutinou #{prev_idx}.",
                        message_en=f"Cavity #{h_idx} overlaps cavity #{prev_idx}.",
                        hint="Odděl komory na vrstvě CAVITY.",
                        context={"holeA": prev_idx, "holeB": h_idx},
                    )
                )
        hole_polys.append(h_pts)

    return issues


def _polygon_moments_origin(pts: list[tuple[float, float]]) -> tuple[float, float, float, float, float, float]:
    """Vrátí (signed_area, Cx, Cy, Ixx_origin, Iyy_origin, Ixy_origin) přes Greenovu větu."""
    n = len(pts)
    if n < 3:
        return 0.0, 0.0, 0.0, 0.0, 0.0, 0.0
    two_a = 0.0
    cx_num = 0.0
    cy_num = 0.0
    ixx0 = 0.0
    iyy0 = 0.0
    ixy0 = 0.0
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        cross = x0 * y1 - x1 * y0
        two_a += cross
        cx_num += (x0 + x1) * cross
        cy_num += (y0 + y1) * cross
        ixx0 += (y0 * y0 + y0 * y1 + y1 * y1) * cross
        iyy0 += (x0 * x0 + x0 * x1 + x1 * x1) * cross
        ixy0 += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * cross

    area = 0.5 * two_a
    if abs(area) < 1e-12:
        return 0.0, 0.0, 0.0, 0.0, 0.0, 0.0
    cx = cx_num / (6.0 * area)
    cy = cy_num / (6.0 * area)
    return area, cx, cy, ixx0 / 12.0, iyy0 / 12.0, ixy0 / 24.0


def compute_derived_props(
    outer: ContourModel,
    holes: list[ContourModel],
) -> tuple[DerivedSectionPropsModel, float]:
    """Spočte area_mm2, perimeter_mm (vč. dutin), centroid, bbox, Ixx/Iyy/Ixy vůči těžišti a massFromShape_gm.
    Vrací také samotný vnější obvod outerPerimeter_mm pro kontrolu povrchu.
    """
    outer_pts = contour_to_polygon_points(outer, arc_steps=96)
    hole_pts_list = [contour_to_polygon_points(h, arc_steps=96) for h in holes]

    outer_perim = sum(segment_length(s) for s in outer.segments)
    total_perim = outer_perim + sum(sum(segment_length(s) for s in h.segments) for h in holes)

    # Plocha, momenty prvního a druhého řádu k počátku sečteme algebraicky (vnější CCW +, dutiny CW -)
    a_out, cx_out, cy_out, ixx_out, iyy_out, ixy_out = _polygon_moments_origin(outer_pts)
    net_area = abs(a_out)
    sum_ax = abs(a_out) * cx_out
    sum_ay = abs(a_out) * cy_out
    sign_out = 1.0 if a_out >= 0 else -1.0
    sum_ixx0 = sign_out * ixx_out
    sum_iyy0 = sign_out * iyy_out
    sum_ixy0 = sign_out * ixy_out

    for h_pts in hole_pts_list:
        a_h, cx_h, cy_h, ixx_h, iyy_h, ixy_h = _polygon_moments_origin(h_pts)
        abs_ah = abs(a_h)
        s_h = 1.0 if a_h >= 0 else -1.0
        net_area -= abs_ah
        sum_ax -= abs_ah * cx_h
        sum_ay -= abs_ah * cy_h
        sum_ixx0 -= s_h * ixx_h
        sum_iyy0 -= s_h * iyy_h
        sum_ixy0 -= s_h * ixy_h

    net_area = max(0.0, net_area)
    if net_area > 1e-9:
        cx = sum_ax / net_area
        cy = sum_ay / net_area
        # Steinerova věta: I_centroid = I_origin - A * d^2
        ixx = sum_ixx0 - net_area * (cy * cy)
        iyy = sum_iyy0 - net_area * (cx * cx)
        ixy = sum_ixy0 - net_area * (cx * cy)
    else:
        cx, cy, ixx, iyy, ixy = 0.0, 0.0, 0.0, 0.0, 0.0

    xs = [p[0] for p in outer_pts] if outer_pts else [0.0]
    ys = [p[1] for p in outer_pts] if outer_pts else [0.0]
    bbox = [round(min(xs), 6), round(min(ys), 6), round(max(xs), 6), round(max(ys), 6)]

    props = DerivedSectionPropsModel(
        area_mm2=round(net_area, 6),
        perimeter_mm=round(total_perim, 6),
        centroid=[round(cx, 6), round(cy, 6)],
        bbox=bbox,
        Ixx=round(ixx, 6),
        Iyy=round(iyy, 6),
        Ixy=round(ixy, 6),
        massFromShape_gm=round(net_area * ALUMINUM_DENSITY_G_CM3, 6),
    )
    return props, round(outer_perim, 6)


def compute_geometry_hash(outer: ContourModel, holes: list[ContourModel]) -> str:
    """Deterministický hash čisté geometrie nezávislý na kódu profilu."""

    def norm_seg(seg: SegmentModel) -> dict[str, Any]:
        if isinstance(seg, LineSegmentModel):
            return {
                "type": "line",
                "start": [round(seg.start[0], 5), round(seg.start[1], 5)],
                "end": [round(seg.end[0], 5), round(seg.end[1], 5)],
            }
        return {
            "type": "arc",
            "center": [round(seg.center[0], 5), round(seg.center[1], 5)],
            "radius": round(seg.radius, 5),
            "startAngleDeg": round(seg.startAngleDeg, 5),
            "endAngleDeg": round(seg.endAngleDeg, 5),
            "ccw": bool(seg.ccw),
        }

    payload = {
        "outer": [norm_seg(s) for s in outer.segments],
        "holes": [[norm_seg(s) for s in h.segments] for h in holes],
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def render_contour_svg(outer: ContourModel, holes: list[ContourModel]) -> str:
    outer_pts = contour_to_polygon_points(outer, arc_steps=32)
    hole_pts = [contour_to_polygon_points(h, arc_steps=32) for h in holes]
    all_pts = outer_pts + [p for hp in hole_pts for p in hp]
    if not all_pts:
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>'
    min_x = min(p[0] for p in all_pts)
    min_y = min(p[1] for p in all_pts)
    max_x = max(p[0] for p in all_pts)
    max_y = max(p[1] for p in all_pts)
    w = max(1.0, max_x - min_x)
    h = max(1.0, max_y - min_y)

    def path_of(pts: list[tuple[float, float]]) -> str:
        return " ".join(f"{'M' if i == 0 else 'L'}{p[0]:.2f},{p[1]:.2f}" for i, p in enumerate(pts)) + " Z"

    holes_svg = "".join(
        f'<path d="{path_of(hp)}" fill="#1e293b" stroke="#f59e0b" stroke-width="0.4"/>' for hp in hole_pts
    )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" '
        f'viewBox="{min_x - 2:.1f} {min_y - 2:.1f} {w + 4:.1f} {h + 4:.1f}">'
        f'<path d="{path_of(outer_pts)}" fill="#334155" stroke="#38bdf8" stroke-width="0.5"/>'
        f"{holes_svg}</svg>"
    )
