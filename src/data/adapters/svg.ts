import { extractProjectionSegments } from './dxf';
import type { IExchangeFormatAdapter, MeshExportScene, ProjectionPlane } from './types';

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function exportProjectionToSvg(
  scene: MeshExportScene,
  plane: ProjectionPlane = 'top',
): string {
  const segments = extractProjectionSegments(scene, plane);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const s of segments) {
    if (s.x1 < minX) minX = s.x1;
    if (s.x2 < minX) minX = s.x2;
    if (s.y1 < minY) minY = s.y1;
    if (s.y2 < minY) minY = s.y2;
    if (s.x1 > maxX) maxX = s.x1;
    if (s.x2 > maxX) maxX = s.x2;
    if (s.y1 > maxY) maxY = s.y1;
    if (s.y2 > maxY) maxY = s.y2;
  }

  if (!Number.isFinite(minX)) {
    minX = -10;
    minY = -10;
    maxX = 10;
    maxY = 10;
  }

  const pad = Math.max(4, Math.max(maxX - minX, maxY - minY) * 0.08);
  const vbX = minX - pad;
  const vbY = minY - pad;
  const vbW = maxX - minX + pad * 2;
  const vbH = maxY - minY + pad * 2;
  const strokeWidth = Math.max(0.25, Math.max(vbW, vbH) / 420);

  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX.toFixed(3)} ${vbY.toFixed(3)} ${vbW.toFixed(3)} ${vbH.toFixed(3)}" width="${vbW.toFixed(1)}mm" height="${vbH.toFixed(1)}mm">`,
    `  <title>${escapeXml(scene.name)} (${plane})</title>`,
    `  <g fill="none" stroke="#1e293b" stroke-width="${strokeWidth.toFixed(3)}" stroke-linecap="round">`,
  ];

  for (const s of segments) {
    lines.push(
      `    <line x1="${s.x1.toFixed(3)}" y1="${(-s.y1 + minY + maxY).toFixed(3)}" x2="${s.x2.toFixed(3)}" y2="${(-s.y2 + minY + maxY).toFixed(3)}" />`,
    );
  }

  lines.push('  </g>', '</svg>');
  return lines.join('\n');
}

export const svgAdapter: IExchangeFormatAdapter = {
  formatId: 'svg',
  label: 'SVG (2D průmět)',
  fileExtension: '.svg',
  mimeType: 'image/svg+xml',
  supportsExport: true,
  supportsImport: false,
  note: 'Export 2D vektorového průmětu v mm. Import SVG není implementován.',
  exportProjection2D: exportProjectionToSvg,
};
