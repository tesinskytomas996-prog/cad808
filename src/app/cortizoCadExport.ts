import type { CortizoKernelSnapshot } from './cortizoCadKernelEngine';

function dxfLine(layer: string, x1: number, y1: number, x2: number, y2: number, color = 7): string {
  return [
    '0', 'LINE',
    '8', layer,
    '62', String(color),
    '10', x1.toFixed(2), '20', y1.toFixed(2), '30', '0.0',
    '11', x2.toFixed(2), '21', y2.toFixed(2), '31', '0.0',
  ].join('\n');
}

function dxfRect(layer: string, x: number, y: number, w: number, h: number, color = 7): string {
  return [
    dxfLine(layer, x, y, x + w, y, color),
    dxfLine(layer, x + w, y, x + w, y + h, color),
    dxfLine(layer, x + w, y + h, x, y + h, color),
    dxfLine(layer, x, y + h, x, y, color),
  ].join('\n');
}

function dxfText(layer: string, x: number, y: number, height: number, text: string, color = 7): string {
  const safe = text.replace(/[^\x20-\x7E]/g, (ch) => {
    const map: Record<string, string> = {
      á: 'a', č: 'c', ď: 'd', é: 'e', ě: 'e', í: 'i', ň: 'n', ó: 'o', ř: 'r', š: 's', ť: 't', ú: 'u', ů: 'u', ý: 'y', ž: 'z',
      Á: 'A', Č: 'C', Ď: 'D', É: 'E', Ě: 'E', Í: 'I', Ň: 'N', Ó: 'O', Ř: 'R', Š: 'S', Ť: 'T', Ú: 'U', Ů: 'U', Ý: 'Y', Ž: 'Z',
      '×': 'x', '–': '-', '—': '-', '°': 'deg', 'Ø': 'D', '²': '2', '·': '-',
    };
    return map[ch] ?? '_';
  });
  return [
    '0', 'TEXT',
    '8', layer,
    '62', String(color),
    '10', x.toFixed(2), '20', y.toFixed(2), '30', '0.0',
    '40', height.toFixed(1),
    '1', safe,
  ].join('\n');
}

function dxfCircle(layer: string, cx: number, cy: number, r: number, color = 1): string {
  return [
    '0', 'CIRCLE',
    '8', layer,
    '62', String(color),
    '10', cx.toFixed(2), '20', cy.toFixed(2), '30', '0.0',
    '40', r.toFixed(2),
  ].join('\n');
}

/**
 * Vygeneruje validní ASCII AutoCAD DXF (AC1009 / R12) s vrstvami FRAME, SASH, GLASS, DIMS a CNC_HOLES.
 * Souřadnice jsou v reálných milimetrech (1:1).
 */
export function exportElevationToDxf(snapshot: CortizoKernelSnapshot): string {
  const { hlavniRam: f, kridlo: s } = snapshot.hierarchy;
  const W = f.sirkaMm;
  const H = f.delkaMm;
  const B = f.barWidthMm;
  const botB = f.includeThreshold ? Math.max(20, Math.round(B * 0.44)) : B;
  const entities: string[] = [];

  // Obvodový rám
  entities.push(dxfRect('FRAME', 0, 0, W, H, 7));
  entities.push(dxfRect('FRAME', B, botB, W - 2 * B, H - B - botB, 7));

  const lowerTopY = f.includeFanlight ? H - f.fanlightHeightMm - B : H - B;
  const lowerH = Math.max(100, lowerTopY - botB);

  // Nadsvětlík
  if (f.includeFanlight && f.fanlightHeightMm > 0) {
    entities.push(dxfRect('FRAME', B, lowerTopY, W - 2 * B, B, 7));
    entities.push(dxfRect('GLASS', B + 8, lowerTopY + B + 8, W - 2 * B - 16, f.fanlightHeightMm - B - 16, 4));
  }

  // Křídla a zasklení
  const innerW = W - 2 * B;
  if (f.sashLayout === 'double-sash' || f.sashLayout === 'fixed-plus-sash') {
    const midX = W * 0.5;
    entities.push(dxfRect('FRAME', midX - B * 0.5, botB, B, lowerH, 7));
    const lw = innerW * 0.5 - B * 0.5;
    entities.push(dxfRect('GLASS', B + 8, botB + 8, lw - 16, lowerH - 16, 4));
    entities.push(dxfRect('SASH', midX + B * 0.5 + 4, botB + 4, lw - 8, lowerH - 8, 3));
    entities.push(dxfRect('GLASS', midX + B * 0.5 + 44, botB + 44, lw - 88, lowerH - 88, 4));
  } else if (f.sashLayout === 'double-sliding' || f.sashLayout === 'hs-portal') {
    const leafW = innerW * 0.54;
    entities.push(dxfRect('SASH', B + 4, botB + 4, leafW, lowerH - 8, 3));
    entities.push(dxfRect('GLASS', B + 44, botB + 44, leafW - 80, lowerH - 88, 4));
    entities.push(dxfRect('SASH', W - B - leafW - 4, botB + 4, leafW, lowerH - 8, 3));
    entities.push(dxfRect('GLASS', W - B - leafW + 36, botB + 44, leafW - 80, lowerH - 88, 4));
  } else if (f.sashLayout === 'triple-bay') {
    const sideW = innerW * 0.26;
    const centerW = innerW - 2 * sideW - 2 * B;
    entities.push(dxfRect('GLASS', B + 8, botB + 8, sideW - 16, lowerH - 16, 4));
    entities.push(dxfRect('FRAME', B + sideW, botB, B, lowerH, 7));
    entities.push(dxfRect('SASH', B + sideW + B + 4, botB + 4, Math.max(80, centerW - 8), lowerH - 8, 3));
    entities.push(dxfRect('GLASS', B + sideW + B + 44, botB + 44, Math.max(40, centerW - 88), lowerH - 88, 4));
    entities.push(dxfRect('FRAME', W - B - sideW - B, botB, B, lowerH, 7));
    entities.push(dxfRect('GLASS', W - B - sideW + 8, botB + 8, sideW - 16, lowerH - 16, 4));
  } else if (f.sashLayout === 'corner-90') {
    const postW = Math.round(B * 1.4);
    const frontW = Math.max(200, innerW - postW);
    entities.push(dxfRect('SASH', B + 4, botB + 4, frontW - 8, lowerH - 8, 3));
    entities.push(dxfRect('GLASS', B + 44, botB + 44, frontW - 88, lowerH - 88, 4));
    entities.push(dxfRect('FRAME', W - B - postW, botB, postW, lowerH, 2));
    entities.push(dxfText('DIMS', W - B - postW - 10, botB + lowerH * 0.5, 28, 'ROH 90', 2));
  } else {
    entities.push(dxfRect('SASH', B + 4, botB + 4, innerW - 8, lowerH - 8, 3));
    entities.push(dxfRect('GLASS', B + 44, botB + 44, innerW - 88, lowerH - 88, 4));
  }

  // CNC otvory (klika, odvodnění, panty)
  for (const op of snapshot.cncOperations) {
    if (op.kind === 'handle' || op.kind === 'hinge') {
      entities.push(dxfCircle('CNC_HOLES', op.xMm, op.yMm, Math.max(8, op.widthMm * 0.6), 1));
    } else {
      entities.push(dxfRect('CNC_HOLES', op.xMm - op.widthMm * 0.5, op.yMm - op.heightMm * 0.5, op.widthMm, op.heightMm, 1));
    }
    entities.push(dxfText('CNC_HOLES', op.xMm + 18, op.yMm - 8, 22, op.code, 1));
  }

  // Kóty
  const dimOff = 140;
  entities.push(dxfLine('DIMS', 0, H + dimOff, W, H + dimOff, 5));
  entities.push(dxfLine('DIMS', 0, H + 20, 0, H + dimOff + 30, 5));
  entities.push(dxfLine('DIMS', W, H + 20, W, H + dimOff + 30, 5));
  entities.push(dxfText('DIMS', W * 0.5 - 120, H + dimOff + 22, 48, `${W} mm`, 5));

  entities.push(dxfLine('DIMS', W + dimOff, 0, W + dimOff, H, 5));
  entities.push(dxfLine('DIMS', W + 20, 0, W + dimOff + 30, 0, 5));
  entities.push(dxfLine('DIMS', W + 20, H, W + dimOff + 30, H, 5));
  entities.push(dxfText('DIMS', W + dimOff + 25, H * 0.5, 48, `${H} mm`, 5));

  // Titulek
  entities.push(
    dxfText(
      'DIMS',
      0,
      -120,
      46,
      `CORTIZO ${f.profileId} | ${W}x${H} mm | Kridlo ${s.sirkaMm}x${s.vyskaMm} mm | Uw ${snapshot.thermalPhysics.uwWPerM2K}`,
      7,
    ),
  );
  entities.push(
    dxfText(
      'DIMS',
      0,
      -190,
      34,
      `EXT ${snapshot.profileFinish.code} / INT ${snapshot.profileFinishInterior.code} | Sklo ${f.glazingThicknessMm} mm | Rev ${snapshot.revision}`,
      7,
    ),
  );

  return [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1009',
    '9', '$INSUNITS', '70', '4',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...entities,
    '0', 'ENDSEC',
    '0', 'EOF',
  ].join('\n');
}

/**
 * Vygeneruje samostatný vektorový SVG výkres (čelný pohled, kóty, CNC body a popisové pole).
 */
export function exportElevationToSvg(snapshot: CortizoKernelSnapshot): string {
  const { hlavniRam: f, kridlo: s } = snapshot.hierarchy;
  const pad = 220;
  const vbW = f.sirkaMm + pad * 2;
  const vbH = f.delkaMm + pad * 2 + 120;
  const B = f.barWidthMm;
  const botB = f.includeThreshold ? Math.max(20, Math.round(B * 0.44)) : B;
  const extColor = snapshot.profileFinish.colorHex;
  const glassColor = snapshot.glassType.colorHex;

  const mapY = (yFromBottom: number) => pad + (f.delkaMm - yFromBottom);
  const ox = pad;

  const cncSvg = snapshot.cncOperations
    .map((op) => {
      const cx = ox + op.xMm;
      const cy = mapY(op.yMm);
      return `<g>
        <circle cx="${cx}" cy="${cy}" r="18" fill="none" stroke="#dc2626" stroke-width="5"/>
        <line x1="${cx - 26}" y1="${cy}" x2="${cx + 26}" y2="${cy}" stroke="#dc2626" stroke-width="3"/>
        <line x1="${cx}" y1="${cy - 26}" x2="${cx}" y2="${cy + 26}" stroke="#dc2626" stroke-width="3"/>
        <text x="${cx + 28}" y="${cy + 10}" font-family="monospace" font-size="34" font-weight="bold" fill="#dc2626">${op.code}</text>
      </g>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW} ${vbH}" width="1000" height="${Math.round((vbH / vbW) * 1000)}">
  <rect x="0" y="0" width="${vbW}" height="${vbH}" fill="#ffffff"/>
  <rect x="${ox}" y="${pad}" width="${f.sirkaMm}" height="${f.delkaMm}" fill="${extColor}" stroke="#0f172a" stroke-width="8"/>
  <rect x="${ox + B}" y="${pad + B}" width="${f.sirkaMm - 2 * B}" height="${f.delkaMm - B - botB}" fill="${glassColor}" fill-opacity="0.45" stroke="#0f172a" stroke-width="6"/>
  ${cncSvg}
  <line x1="${ox}" y1="${pad - 75}" x2="${ox + f.sirkaMm}" y2="${pad - 75}" stroke="#0284c7" stroke-width="6"/>
  <text x="${ox + f.sirkaMm * 0.5}" y="${pad - 96}" text-anchor="middle" font-family="monospace" font-size="48" font-weight="bold" fill="#0f172a">${f.sirkaMm} mm</text>
  <line x1="${ox + f.sirkaMm + 75}" y1="${pad}" x2="${ox + f.sirkaMm + 75}" y2="${pad + f.delkaMm}" stroke="#0284c7" stroke-width="6"/>
  <text x="${ox + f.sirkaMm + 115}" y="${pad + f.delkaMm * 0.5}" text-anchor="middle" font-family="monospace" font-size="48" font-weight="bold" fill="#0f172a" transform="rotate(90 ${ox + f.sirkaMm + 115} ${pad + f.delkaMm * 0.5})">${f.delkaMm} mm</text>
  <text x="${ox}" y="${pad + f.delkaMm + 110}" font-family="monospace" font-size="40" fill="#0f172a">
    ${f.name} · ${f.sirkaMm}×${f.delkaMm} mm · Křídlo ${s.sirkaMm}×${s.vyskaMm} mm · Uw ${snapshot.thermalPhysics.uwWPerM2K} (${snapshot.thermalPhysics.energyClass}) · EXT ${snapshot.profileFinish.code} / INT ${snapshot.profileFinishInterior.code}
  </text>
</svg>`;
}

/**
 * Vygeneruje komentovaný ISO G-kód (.nc) přímo ze souřadnic CNC otvorů (klika, zámek, odvodnění, panty).
 */
export function exportCncToIsoGCode(snapshot: CortizoKernelSnapshot): string {
  const { hlavniRam: f, kridlo: s } = snapshot.hierarchy;
  const safeZ = 25.0;
  const approachZ = 4.0;
  const lines: string[] = [
    `( CORTIZO CNC ISO G-KOD - ${f.profileId} )`,
    `( SESTAVA: ${f.sirkaMm} x ${f.delkaMm} mm | KRIDLO: ${s.sirkaMm} x ${s.vyskaMm} mm )`,
    `( POVRCH: ${snapshot.profileFinish.code} / ${snapshot.profileFinishInterior.code} | REV: ${snapshot.revision} )`,
    `( OVERTE UPINKY A NULOVY BOD G54 PRED SPUSTENIM NA STROJI )`,
    'G21 ( MILIMETRY )',
    'G90 ( ABSOLUTNI SOURADNICE )',
    'G17 ( ROVINA XY )',
    'G54 ( NULOVY BOD = LEVY DOLNI ROH RAMU )',
    `G00 Z${safeZ.toFixed(1)}`,
  ];

  const byKind = [
    { kind: 'handle' as const, tool: 'T01', label: 'VRTAK Ø10/Ø12 KLIKA', rpm: 6000, feed: 320, depth: -18.0 },
    { kind: 'lock' as const, tool: 'T02', label: 'FREZA Ø8 KAPSA ZAMKU', rpm: 14000, feed: 450, depth: -32.0 },
    { kind: 'drainage' as const, tool: 'T03', label: 'FREZA Ø5 ODVODNENI', rpm: 16000, feed: 520, depth: -12.0 },
    { kind: 'hinge' as const, tool: 'T04', label: 'FREZA Ø10 PANTY', rpm: 12000, feed: 380, depth: -16.0 },
  ];

  let lineNo = 10;
  const emit = (cmd: string) => {
    lines.push(`N${String(lineNo).padStart(4, '0')} ${cmd}`);
    lineNo += 10;
  };

  for (const grp of byKind) {
    const ops = snapshot.cncOperations.filter((op) => op.kind === grp.kind);
    if (ops.length === 0) continue;

    lines.push('');
    lines.push(`( --- ${grp.tool}: ${grp.label} --- )`);
    emit(`${grp.tool} M06`);
    emit(`S${grp.rpm} M03`);

    for (const op of ops) {
      lines.push(`( ${op.code}: ${op.partCs} - ${op.widthMm}x${op.heightMm} mm )`);
      if (op.kind === 'drainage' || op.kind === 'lock') {
        const x1 = op.xMm - Math.max(0, (op.widthMm - 6) * 0.5);
        const x2 = op.xMm + Math.max(0, (op.widthMm - 6) * 0.5);
        const y1 = op.yMm - Math.max(0, (op.heightMm - 6) * 0.5);
        const y2 = op.yMm + Math.max(0, (op.heightMm - 6) * 0.5);
        emit(`G00 X${x1.toFixed(2)} Y${y1.toFixed(2)} Z${safeZ.toFixed(1)}`);
        emit(`G00 Z${approachZ.toFixed(1)}`);
        emit(`G01 Z${grp.depth.toFixed(1)} F${Math.round(grp.feed * 0.6)}`);
        emit(`G01 X${x2.toFixed(2)} Y${y1.toFixed(2)} F${grp.feed}`);
        if (Math.abs(y2 - y1) > 1) {
          emit(`G01 X${x2.toFixed(2)} Y${y2.toFixed(2)}`);
          emit(`G01 X${x1.toFixed(2)} Y${y2.toFixed(2)}`);
          emit(`G01 X${x1.toFixed(2)} Y${y1.toFixed(2)}`);
        }
        emit(`G00 Z${safeZ.toFixed(1)}`);
      } else {
        emit(`G00 X${op.xMm.toFixed(2)} Y${op.yMm.toFixed(2)} Z${safeZ.toFixed(1)}`);
        emit(`G81 X${op.xMm.toFixed(2)} Y${op.yMm.toFixed(2)} Z${grp.depth.toFixed(1)} R${approachZ.toFixed(1)} F${grp.feed}`);
        emit('G80');
        emit(`G00 Z${safeZ.toFixed(1)}`);
      }
    }
  }

  lines.push('');
  emit('M05 ( STOP VRETENE )');
  emit(`G00 Z${safeZ.toFixed(1)}`);
  emit('G00 X0.00 Y0.00');
  emit('M30 ( KONEC PROGRAMU )');
  return lines.join('\n');
}
