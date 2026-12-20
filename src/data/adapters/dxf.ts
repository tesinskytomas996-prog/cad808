import type { IExchangeFormatAdapter, MeshExportScene, ProjectionPlane } from './types';

interface Segment2D {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

function projectPoint(
  p: readonly [number, number, number],
  plane: ProjectionPlane,
): readonly [number, number] {
  const [x, y, z] = p;
  switch (plane) {
    case 'top':
      return [x, z];
    case 'right':
      return [z, y];
    case 'front':
    default:
      return [x, y];
  }
}

export function extractProjectionSegments(
  scene: MeshExportScene,
  plane: ProjectionPlane,
): Segment2D[] {
  const segments: Segment2D[] = [];
  const dedupe = new Set<string>();

  const pushSeg = (ax: number, ay: number, bx: number, by: number) => {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-4) return;
    const k1 = `${ax.toFixed(2)},${ay.toFixed(2)}`;
    const k2 = `${bx.toFixed(2)},${by.toFixed(2)}`;
    const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
    if (dedupe.has(key)) return;
    dedupe.add(key);
    segments.push({ x1: ax, y1: ay, x2: bx, y2: by });
  };

  if (scene.edgeSegments && scene.edgeSegments.length > 0) {
    for (const edge of scene.edgeSegments) {
      for (let i = 0; i + 1 < edge.points.length; i += 1) {
        const p1 = edge.points[i];
        const p2 = edge.points[i + 1];
        if (!p1 || !p2) continue;
        const [x1, y1] = projectPoint(p1, plane);
        const [x2, y2] = projectPoint(p2, plane);
        pushSeg(x1, y1, x2, y2);
      }
    }
    return segments;
  }

  for (const part of scene.parts) {
    const { positions, indices } = part;
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const ia = (indices[i] ?? 0) * 3;
      const ib = (indices[i + 1] ?? 0) * 3;
      const ic = (indices[i + 2] ?? 0) * 3;
      const pa: readonly [number, number, number] = [
        positions[ia] ?? 0,
        positions[ia + 1] ?? 0,
        positions[ia + 2] ?? 0,
      ];
      const pb: readonly [number, number, number] = [
        positions[ib] ?? 0,
        positions[ib + 1] ?? 0,
        positions[ib + 2] ?? 0,
      ];
      const pc: readonly [number, number, number] = [
        positions[ic] ?? 0,
        positions[ic + 1] ?? 0,
        positions[ic + 2] ?? 0,
      ];
      const [ax, ay] = projectPoint(pa, plane);
      const [bx, by] = projectPoint(pb, plane);
      const [cx, cy] = projectPoint(pc, plane);
      pushSeg(ax, ay, bx, by);
      pushSeg(bx, by, cx, cy);
      pushSeg(cx, cy, ax, ay);
    }
  }

  return segments;
}

export function exportProjectionToDxf(
  scene: MeshExportScene,
  plane: ProjectionPlane = 'top',
): string {
  const segments = extractProjectionSegments(scene, plane);
  const lines: string[] = [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$INSUNITS',
    '70',
    '4', // mm
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'ENTITIES',
  ];

  for (const s of segments) {
    lines.push(
      '0',
      'LINE',
      '8',
      `PROJECTION_${plane.toUpperCase()}`,
      '10',
      s.x1.toFixed(4),
      '20',
      s.y1.toFixed(4),
      '30',
      '0.0',
      '11',
      s.x2.toFixed(4),
      '21',
      s.y2.toFixed(4),
      '31',
      '0.0',
    );
  }

  lines.push('0', 'ENDSEC', '0', 'EOF');
  return lines.join('\n');
}

export const dxfAdapter: IExchangeFormatAdapter = {
  formatId: 'dxf',
  label: 'DXF (2D průmět)',
  fileExtension: '.dxf',
  mimeType: 'application/dxf',
  supportsExport: true,
  supportsImport: true,
  note: 'Export 2D ortografického průmětu (LINE entity v mm) a import uzavřených 2D kontur profilů (LINE, ARC, CIRCLE, LWPOLYLINE/POLYLINE s bulge) přes importDxfCrossSections.',
  exportProjection2D: exportProjectionToDxf,
};
