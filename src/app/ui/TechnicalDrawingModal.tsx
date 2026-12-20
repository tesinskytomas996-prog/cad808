import { useMemo, useState } from 'react';
import { Download, Drill, FileCode2, Printer, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { CortizoKernelSnapshot } from '../cortizoCadKernelEngine';
import {
  exportCncToIsoGCode,
  exportElevationToDxf,
  exportElevationToSvg,
} from '../cortizoCadExport';

export interface TechnicalDrawingModalProps {
  readonly isOpen: boolean;
  readonly isDark: boolean;
  readonly snapshot: CortizoKernelSnapshot | null;
  readonly onClose: () => void;
}

type DrawingModalTab = 'drawing' | 'cnc';

function formatCzk(value: number): string {
  return `${Math.round(value).toLocaleString('cs-CZ')} Kč`;
}

function downloadFile(filename: string, content: string, mime: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function TechnicalDrawingModal({
  isOpen,
  isDark,
  snapshot,
  onClose,
}: TechnicalDrawingModalProps) {
  const [activeTab, setActiveTab] = useState<DrawingModalTab>('drawing');
  const [showGcodePreview, setShowGcodePreview] = useState(false);

  const gcodeText = useMemo(
    () => (snapshot ? exportCncToIsoGCode(snapshot) : ''),
    [snapshot],
  );

  if (!isOpen || !snapshot) return null;

  const { hlavniRam: f, tepelnyMost: ptm, kridlo: s } = snapshot.hierarchy;
  const finishColor = snapshot.profileFinish.colorHex;
  const interiorFinishColor = snapshot.profileFinishInterior.colorHex;
  const glassColor = snapshot.glassType.colorHex;
  const glassOpacity = Math.min(0.65, Math.max(0.28, snapshot.glassType.opacity));
  const statics = snapshot.structuralCheck;

  // Elevation SVG coordinate mapping
  const maxDrawW = 280;
  const maxDrawH = 220;
  const scale = Math.min(maxDrawW / Math.max(1, f.sirkaMm), maxDrawH / Math.max(1, f.delkaMm));
  const drawW = Math.round(f.sirkaMm * scale);
  const drawH = Math.round(f.delkaMm * scale);
  const ox = 56 + (maxDrawW - drawW) * 0.5;
  const oy = 32 + (maxDrawH - drawH) * 0.5;
  const frameT = Math.max(6, Math.round(f.barWidthMm * scale));
  const botT = f.includeThreshold ? Math.max(4, Math.round(frameT * 0.45)) : frameT;
  const fanH = f.includeFanlight ? Math.max(24, Math.round(f.fanlightHeightMm * scale)) : 0;
  const lowerY = oy + (f.includeFanlight ? fanH + frameT : frameT);
  const lowerH = Math.max(20, oy + drawH - botT - lowerY);
  const innerX = ox + frameT;
  const innerW = Math.max(20, drawW - 2 * frameT);

  // Cross-section SVG coordinate mapping
  const secScale = 1.6;
  const secD = Math.max(70, Math.round(f.hloubkaMm * secScale));
  const secH = Math.round(f.barWidthMm * secScale * 1.4);
  const sx0 = 70;
  const sy0 = 44;
  const wallT = Math.max(3, Math.round(f.tloustkaStenyMm * secScale * 1.4));
  const glassSecT = Math.max(18, Math.round(f.glazingThicknessMm * secScale * 0.85));

  const finishBadge = snapshot.isBicolor
    ? `EXT ${snapshot.profileFinish.code} / INT ${snapshot.profileFinishInterior.code} (Bicolor)`
    : `${snapshot.profileFinish.code} (${snapshot.profileFinish.labelCs})`;

  const handleExportDxf = () => {
    const dxf = exportElevationToDxf(snapshot);
    downloadFile(
      `cortizo-${f.profileId.replace(/\s+/g, '-')}-${f.sirkaMm}x${f.delkaMm}.dxf`,
      dxf,
      'application/dxf;charset=utf-8',
    );
  };

  const handleExportSvg = () => {
    const svg = exportElevationToSvg(snapshot);
    downloadFile(
      `cortizo-${f.profileId.replace(/\s+/g, '-')}-${f.sirkaMm}x${f.delkaMm}.svg`,
      svg,
      'image/svg+xml;charset=utf-8',
    );
  };

  const handleExportGcode = () => {
    downloadFile(
      `cortizo-${f.profileId.replace(/\s+/g, '-')}-${f.sirkaMm}x${f.delkaMm}.nc`,
      gcodeText,
      'text/plain;charset=utf-8',
    );
  };

  return (
    <div
      data-testid="technical-drawing-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 print:static print:bg-white print:p-0"
    >
      <div
        className={`flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border shadow-2xl print:max-h-none print:border-0 print:shadow-none ${
          isDark
            ? 'border-[#334054] bg-[#161b23] text-slate-100 print:bg-white print:text-slate-900'
            : 'border-slate-300 bg-white text-slate-900'
        }`}
      >
        {/* Header */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 print:border-slate-400 ${
            isDark ? 'border-[#2c3442]' : 'border-slate-200'
          }`}
        >
          <div>
            <h2 className="text-sm font-semibold">
              Výrobní výkres, CNC šablona a nářezový list · {f.name}
            </h2>
            <p className="font-mono text-[10px] opacity-75">
              Revize #{snapshot.revision} · {f.sirkaMm} × {f.delkaMm} mm · Povrch {finishBadge} · Sklo {snapshot.glassType.labelCs} ({f.glazingThicknessMm} mm)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 print:hidden">
            <button
              type="button"
              onClick={() => setActiveTab('drawing')}
              className={`cursor-pointer rounded px-2.5 py-1 text-xs font-medium ${
                activeTab === 'drawing'
                  ? 'bg-blue-600 text-white'
                  : isDark
                    ? 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Výkres & nářez
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('cnc')}
              className={`flex cursor-pointer items-center gap-1 rounded px-2.5 py-1 text-xs font-medium ${
                activeTab === 'cnc'
                  ? 'bg-blue-600 text-white'
                  : isDark
                    ? 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <Drill className="h-3.5 w-3.5" aria-hidden="true" />
              <span>CNC šablona ({snapshot.cncOperations.length})</span>
            </button>
            <button
              type="button"
              onClick={handleExportDxf}
              className={`flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-xs font-medium ${
                isDark
                  ? 'border-amber-500/40 text-amber-300 hover:bg-amber-600/20'
                  : 'border-amber-400 text-amber-800 hover:bg-amber-50'
              }`}
            >
              <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export DXF</span>
            </button>
            <button
              type="button"
              onClick={handleExportSvg}
              className={`flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-xs font-medium ${
                isDark
                  ? 'border-sky-500/40 text-sky-300 hover:bg-sky-600/20'
                  : 'border-sky-400 text-sky-800 hover:bg-sky-50'
              }`}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export SVG</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="flex cursor-pointer items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tisk / PDF</span>
            </button>
            <button
              type="button"
              aria-label="Zavřít výkres"
              onClick={onClose}
              className={`cursor-pointer rounded p-1.5 ${
                isDark ? 'hover:bg-slate-700' : 'hover:bg-slate-200'
              }`}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        {activeTab === 'drawing' ? (
        <div className="grid gap-4 overflow-y-auto p-4 md:grid-cols-2">
          {/* 1. Čelný pohled sestavy */}
          <section className="rounded border border-slate-500/30 bg-white p-3 text-slate-900">
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600">
              Čelný pohled s kótami (M 1:{Math.max(10, Math.round(1 / scale))})
            </h3>
            <svg viewBox="0 0 400 290" className="h-64 w-full" role="img" aria-label="Čelný pohled sestavy">
              {/* Width dimension */}
              <line x1={ox} y1={oy - 14} x2={ox + drawW} y2={oy - 14} stroke="#0284c7" strokeWidth="1.2" />
              <line x1={ox} y1={oy - 20} x2={ox} y2={oy - 3} stroke="#0284c7" strokeWidth="1" />
              <line x1={ox + drawW} y1={oy - 20} x2={ox + drawW} y2={oy - 3} stroke="#0284c7" strokeWidth="1" />
              <text x={ox + drawW / 2} y={oy - 18} textAnchor="middle" fontSize="11" fontFamily="monospace" fill="#0f172a">
                {f.sirkaMm} mm
              </text>

              {/* Height dimension */}
              <line x1={ox + drawW + 16} y1={oy} x2={ox + drawW + 16} y2={oy + drawH} stroke="#0284c7" strokeWidth="1.2" />
              <line x1={ox + drawW + 3} y1={oy} x2={ox + drawW + 22} y2={oy} stroke="#0284c7" strokeWidth="1" />
              <line x1={ox + drawW + 3} y1={oy + drawH} x2={ox + drawW + 22} y2={oy + drawH} stroke="#0284c7" strokeWidth="1" />
              <text
                x={ox + drawW + 30}
                y={oy + drawH / 2}
                textAnchor="middle"
                fontSize="11"
                fontFamily="monospace"
                fill="#0f172a"
                transform={`rotate(90 ${ox + drawW + 30} ${oy + drawH / 2})`}
              >
                {f.delkaMm} mm
              </text>

              {/* Outer frame */}
              <rect x={ox} y={oy} width={drawW} height={drawH} fill={finishColor} stroke="#0f172a" strokeWidth="1.5" />

              {/* Fanlight */}
              {f.includeFanlight && (
                <>
                  <rect
                    x={innerX}
                    y={oy + frameT}
                    width={innerW}
                    height={Math.max(12, fanH - frameT)}
                    fill={glassColor}
                    fillOpacity={glassOpacity}
                    stroke="#0f172a"
                    strokeWidth="1"
                  />
                  <line x1={ox - 14} y1={oy} x2={ox - 14} y2={oy + fanH} stroke="#0284c7" strokeWidth="1" />
                  <text
                    x={ox - 24}
                    y={oy + fanH / 2}
                    textAnchor="middle"
                    fontSize="9"
                    fontFamily="monospace"
                    fill="#0f172a"
                    transform={`rotate(-90 ${ox - 24} ${oy + fanH / 2})`}
                  >
                    {f.fanlightHeightMm}
                  </text>
                </>
              )}

              {/* Lower sash layout */}
              {f.sashLayout === 'double-sash' || f.sashLayout === 'fixed-plus-sash' ? (
                <>
                  {/* Left bay */}
                  <rect
                    x={innerX}
                    y={lowerY}
                    width={innerW / 2 - frameT / 2}
                    height={lowerH}
                    fill={glassColor}
                    fillOpacity={glassOpacity}
                    stroke="#0f172a"
                    strokeWidth="1.2"
                  />
                  {f.sashLayout === 'double-sash' ? (
                    <polyline
                      points={`${innerX},${lowerY} ${innerX + innerW / 2 - frameT / 2},${lowerY + lowerH / 2} ${innerX},${lowerY + lowerH}`}
                      fill="none"
                      stroke="#334155"
                      strokeDasharray="4 3"
                      strokeWidth="1"
                    />
                  ) : (
                    <text x={innerX + innerW / 4} y={lowerY + lowerH / 2} textAnchor="middle" fontSize="10" fill="#334155" fontFamily="monospace">
                      FIX
                    </text>
                  )}
                  {/* Central mullion */}
                  <rect
                    x={innerX + innerW / 2 - frameT / 2}
                    y={lowerY}
                    width={frameT}
                    height={lowerH}
                    fill={finishColor}
                    stroke="#0f172a"
                    strokeWidth="1"
                  />
                  {/* Right operable sash */}
                  <rect
                    x={innerX + innerW / 2 + frameT / 2}
                    y={lowerY}
                    width={innerW / 2 - frameT / 2}
                    height={lowerH}
                    fill={glassColor}
                    fillOpacity={glassOpacity}
                    stroke="#0f172a"
                    strokeWidth="1.2"
                  />
                  <polyline
                    points={`${innerX + innerW},${lowerY} ${innerX + innerW / 2 + frameT / 2},${lowerY + lowerH / 2} ${innerX + innerW},${lowerY + lowerH}`}
                    fill="none"
                    stroke="#334155"
                    strokeDasharray="4 3"
                    strokeWidth="1"
                  />
                </>
              ) : f.sashLayout === 'double-sliding' || f.sashLayout === 'hs-portal' ? (
                <>
                  <rect
                    x={innerX}
                    y={lowerY}
                    width={innerW * 0.54}
                    height={lowerH}
                    fill={glassColor}
                    fillOpacity={glassOpacity}
                    stroke="#0f172a"
                    strokeWidth={f.sashLayout === 'hs-portal' ? '2.2' : '1.3'}
                  />
                  <rect
                    x={innerX + innerW * 0.46}
                    y={lowerY + 3}
                    width={innerW * 0.54}
                    height={lowerH - 6}
                    fill={glassColor}
                    fillOpacity={glassOpacity}
                    stroke="#0f172a"
                    strokeWidth={f.sashLayout === 'hs-portal' ? '2.2' : '1.3'}
                  />
                  <text x={innerX + innerW * 0.25} y={lowerY + lowerH / 2} textAnchor="middle" fontSize="14" fill="#0f172a">→</text>
                  <text x={innerX + innerW * 0.75} y={lowerY + lowerH / 2} textAnchor="middle" fontSize="14" fill="#0f172a">←</text>
                  {f.sashLayout === 'hs-portal' && (
                    <text x={innerX + innerW * 0.5} y={lowerY + 14} textAnchor="middle" fontSize="9" fontFamily="monospace" fontWeight="bold" fill="#0f172a">
                      HS-PORTÁL
                    </text>
                  )}
                </>
              ) : f.sashLayout === 'triple-bay' ? (
                <>
                  {[0, 1, 2].map((idx) => {
                    const bayW = (innerW - frameT * 2) / 3;
                    const bx = innerX + idx * (bayW + frameT);
                    return (
                      <g key={idx}>
                        <rect
                          x={bx}
                          y={lowerY}
                          width={bayW}
                          height={lowerH}
                          fill={glassColor}
                          fillOpacity={glassOpacity}
                          stroke="#0f172a"
                          strokeWidth="1.2"
                        />
                        {idx < 2 && (
                          <rect
                            x={bx + bayW}
                            y={lowerY}
                            width={frameT}
                            height={lowerH}
                            fill={finishColor}
                            stroke="#0f172a"
                            strokeWidth="1"
                          />
                        )}
                        {idx === 1 ? (
                          <polyline
                            points={`${bx + bayW},${lowerY} ${bx},${lowerY + lowerH / 2} ${bx + bayW},${lowerY + lowerH}`}
                            fill="none"
                            stroke="#334155"
                            strokeDasharray="4 3"
                            strokeWidth="1"
                          />
                        ) : (
                          <text x={bx + bayW / 2} y={lowerY + lowerH / 2} textAnchor="middle" fontSize="9" fill="#334155" fontFamily="monospace">
                            FIX
                          </text>
                        )}
                      </g>
                    );
                  })}
                </>
              ) : f.sashLayout === 'corner-90' ? (
                <>
                  <rect
                    x={innerX}
                    y={lowerY}
                    width={innerW - frameT * 1.4}
                    height={lowerH}
                    fill={glassColor}
                    fillOpacity={glassOpacity}
                    stroke="#0f172a"
                    strokeWidth="1.2"
                  />
                  <polyline
                    points={`${innerX + innerW - frameT * 1.4},${lowerY} ${innerX},${lowerY + lowerH / 2} ${innerX + innerW - frameT * 1.4},${lowerY + lowerH}`}
                    fill="none"
                    stroke="#334155"
                    strokeDasharray="4 3"
                    strokeWidth="1"
                  />
                  <rect
                    x={innerX + innerW - frameT * 1.4}
                    y={lowerY}
                    width={frameT * 1.4}
                    height={lowerH}
                    fill={finishColor}
                    stroke="#0f172a"
                    strokeWidth="1.2"
                  />
                  <text
                    x={innerX + innerW - frameT * 0.7}
                    y={lowerY + lowerH / 2}
                    textAnchor="middle"
                    fontSize="8"
                    fontFamily="monospace"
                    fill="#f8fafc"
                    transform={`rotate(-90 ${innerX + innerW - frameT * 0.7} ${lowerY + lowerH / 2})`}
                  >
                    ROH 90°
                  </text>
                </>
              ) : (
                <>
                  <rect
                    x={innerX}
                    y={lowerY}
                    width={innerW}
                    height={lowerH}
                    fill={glassColor}
                    fillOpacity={glassOpacity}
                    stroke="#0f172a"
                    strokeWidth="1.2"
                  />
                  <polyline
                    points={`${innerX + innerW},${lowerY} ${innerX},${lowerY + lowerH / 2} ${innerX + innerW},${lowerY + lowerH}`}
                    fill="none"
                    stroke="#334155"
                    strokeDasharray="4 3"
                    strokeWidth="1"
                  />
                </>
              )}
            </svg>
          </section>

          {/* 2. 2D řez profilem */}
          <section className="rounded border border-slate-500/30 bg-white p-3 text-slate-900">
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600">
              Detailní 2D řez profilem ({f.hloubkaMm} mm)
            </h3>
            <svg viewBox="0 0 380 290" className="h-64 w-full" role="img" aria-label="2D řez profilem Cortizo">
              {/* Outer aluminum body */}
              <rect x={sx0} y={sy0} width={secD} height={secH} fill={finishColor} stroke="#0f172a" strokeWidth="1.6" />
              {snapshot.isBicolor && (
                <rect x={sx0 + secD * 0.62} y={sy0} width={secD * 0.38} height={secH} fill={interiorFinishColor} stroke="#0f172a" strokeWidth="1.2" />
              )}
              {/* Inner hollow chambers */}
              <rect x={sx0 + wallT} y={sy0 + wallT} width={secD * 0.32} height={secH - 2 * wallT} fill="#f8fafc" stroke="#0f172a" strokeWidth="0.9" />
              <rect x={sx0 + secD - wallT - secD * 0.32} y={sy0 + wallT} width={secD * 0.32} height={secH - 2 * wallT} fill="#f8fafc" stroke="#0f172a" strokeWidth="0.9" />

              {/* Thermal break PA66 */}
              {ptm.enabled && (
                <>
                  <rect
                    x={sx0 + secD * 0.38}
                    y={sy0 + 8}
                    width={secD * 0.24}
                    height={secH - 16}
                    fill="#334155"
                    stroke="#0f172a"
                    strokeWidth="1"
                  />
                  <text
                    x={sx0 + secD * 0.5}
                    y={sy0 + secH * 0.5}
                    textAnchor="middle"
                    fontSize="8"
                    fontFamily="monospace"
                    fill="#f8fafc"
                  >
                    PA66
                  </text>
                </>
              )}

              {/* EPDM gaskets */}
              <rect x={sx0 + secD * 0.5 - glassSecT * 0.5 - 6} y={sy0 + secH} width={6} height={42} fill="#181c22" />
              <rect x={sx0 + secD * 0.5 + glassSecT * 0.5} y={sy0 + secH} width={6} height={42} fill="#181c22" />

              {/* Glazing unit */}
              <rect
                x={sx0 + secD * 0.5 - glassSecT * 0.5}
                y={sy0 + secH}
                width={glassSecT}
                height={100}
                fill={glassColor}
                fillOpacity="0.65"
                stroke="#0f172a"
                strokeWidth="1.2"
              />
              <line
                x1={sx0 + secD * 0.5}
                y1={sy0 + secH}
                x2={sx0 + secD * 0.5}
                y2={sy0 + secH + 100}
                stroke="#475569"
                strokeDasharray="3 2"
                strokeWidth="1"
              />

              {/* Depth dimension */}
              <line x1={sx0} y1={sy0 - 16} x2={sx0 + secD} y2={sy0 - 16} stroke="#0284c7" strokeWidth="1.2" />
              <text x={sx0 + secD / 2} y={sy0 - 21} textAnchor="middle" fontSize="11" fontFamily="monospace" fill="#0f172a">
                Hloubka {f.hloubkaMm} mm
              </text>

              {/* Glazing thickness dimension */}
              <line x1={sx0 + secD * 0.5 - glassSecT * 0.5} y1={sy0 + secH + 114} x2={sx0 + secD * 0.5 + glassSecT * 0.5} y2={sy0 + secH + 114} stroke="#0284c7" strokeWidth="1.2" />
              <text x={sx0 + secD * 0.5} y={sy0 + secH + 128} textAnchor="middle" fontSize="10" fontFamily="monospace" fill="#0f172a">
                Sklo {f.glazingThicknessMm} mm
              </text>

              {/* Legend text */}
              <text x={sx0 + secD + 16} y={sy0 + 22} fontSize="10" fontFamily="monospace" fill="#0f172a">
                Stěna: {f.tloustkaStenyMm.toFixed(1)} mm
              </text>
              <text x={sx0 + secD + 16} y={sy0 + 40} fontSize="10" fontFamily="monospace" fill="#0f172a">
                PTM: {ptm.enabled ? `PA66 ${ptm.stripWidthMm} mm` : 'bez PTM'}
              </text>
              <text x={sx0 + secD + 16} y={sy0 + 58} fontSize="10" fontFamily="monospace" fill="#0f172a">
                Křídlo: {s.hloubkaMm} mm
              </text>
              <text x={sx0 + secD + 16} y={sy0 + 76} fontSize="10" fontFamily="monospace" fill="#0f172a">
                Těsnění: {snapshot.hierarchy.tesneni.kind.toUpperCase()}
              </text>
              <text x={sx0 + secD + 16} y={sy0 + 94} fontSize="10" fontFamily="monospace" fill="#0f172a">
                Slitina: EN-AW-6063 T5
              </text>
            </svg>
          </section>

          {/* 3. Grafický nářezový plán 6000 mm tyčí */}
          <section className="rounded border border-slate-500/30 bg-white p-3 text-slate-900 md:col-span-2">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Nářezový plán hliníkových tyčí ({snapshot.cuttingPlan.stockLengthMm} mm, prořez {snapshot.cuttingPlan.sawKerfMm} mm)
              </h3>
              <span className="font-mono text-[11px] font-semibold">
                {snapshot.cuttingPlan.totalBars} tyčí · odpad {snapshot.cuttingPlan.wastePercent}%
              </span>
            </div>
            <div className="space-y-2">
              {snapshot.cuttingPlan.bars.map((bar) => (
                <div key={bar.barIndex} className="space-y-0.5">
                  <div className="flex justify-between font-mono text-[10px]">
                    <span className="font-semibold">Tyč #{bar.barIndex}</span>
                    <span>
                      Využito {bar.usedMm} mm · zbytek {bar.wasteMm} mm
                    </span>
                  </div>
                  <div className="flex h-6 w-full overflow-hidden rounded border border-slate-400 bg-slate-100">
                    {bar.cuts.map((cut, idx) => {
                      const pct = (cut.lengthMm / bar.stockLengthMm) * 100;
                      const bg = idx % 2 === 0 ? 'bg-sky-600' : 'bg-indigo-600';
                      return (
                        <div
                          key={`${cut.code}-${idx}`}
                          style={{ width: `${pct}%` }}
                          title={`${cut.labelCs}: ${cut.lengthMm} mm (${cut.leftAngleDeg}°/${cut.rightAngleDeg}°)`}
                          className={`flex items-center justify-center border-r border-white px-0.5 font-mono text-[8px] font-semibold text-white truncate ${bg}`}
                        >
                          {cut.lengthMm}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 4. Statika, nosnost pantů a cenová kalkulace souhrn */}
          <section className="rounded border border-slate-500/30 bg-white p-3 text-slate-900 md:col-span-2">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2 text-[11px]">
              <div className="flex items-center gap-1.5 font-semibold">
                {statics.status === 'ok' ? (
                  <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="h-4 w-4 text-amber-600" aria-hidden="true" />
                )}
                <span>
                  Statika a panty: křídlo {statics.sashWeightKg} / {statics.maxHingeLoadKg} kg ({statics.recommendedHinges} pantů) · průhyb L/{statics.windDeflectionRatio} (limit L/{statics.deflectionLimitRatio})
                </span>
              </div>
              <span className="text-[10px] text-slate-600">{statics.recommendationCs}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 font-mono text-[11px] sm:grid-cols-4">
              <div>
                <span className="text-slate-500">Profily + povrch:</span>{' '}
                <strong>{formatCzk(snapshot.priceBreakdown.profilesCzk + snapshot.priceBreakdown.finishSurchargeCzk)}</strong>
              </div>
              <div>
                <span className="text-slate-500">Zasklení:</span>{' '}
                <strong>{formatCzk(snapshot.priceBreakdown.glazingCzk)}</strong>
              </div>
              <div>
                <span className="text-slate-500">Kování + těsnění:</span>{' '}
                <strong>{formatCzk(snapshot.priceBreakdown.hardwareCzk + snapshot.priceBreakdown.thermalAndGasketCzk)}</strong>
              </div>
              <div className="text-right">
                <span className="text-slate-500">Celkem s DPH:</span>{' '}
                <strong className="text-emerald-700">{formatCzk(snapshot.priceBreakdown.totalIncVatCzk)}</strong>
              </div>
            </div>
          </section>
        </div>
        ) : (
          <div className="grid gap-4 overflow-y-auto p-4 md:grid-cols-2">
            {/* CNC kótovaná šablona otvorů */}
            <section className="rounded border border-slate-500/30 bg-white p-3 text-slate-900">
              <div className="mb-1 flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  CNC šablona otvorů (nulový bod = levý dolní roh rámu)
                </h3>
                <span className="font-mono text-[10px] text-slate-500">
                  {f.sirkaMm} × {f.delkaMm} mm
                </span>
              </div>
              <svg viewBox="0 0 420 310" className="h-72 w-full" role="img" aria-label="CNC šablona obráběcích otvorů">
                {/* Datum axes */}
                <line x1={ox} y1={oy + drawH} x2={ox + drawW + 18} y2={oy + drawH} stroke="#dc2626" strokeWidth="1" strokeDasharray="3 2" />
                <line x1={ox} y1={oy + drawH} x2={ox} y2={oy - 18} stroke="#dc2626" strokeWidth="1" strokeDasharray="3 2" />
                <circle cx={ox} cy={oy + drawH} r="3.5" fill="#dc2626" />
                <text x={ox - 4} y={oy + drawH + 14} fontSize="9" fontFamily="monospace" fill="#dc2626">
                  (0,0)
                </text>

                {/* Frame outline */}
                <rect x={ox} y={oy} width={drawW} height={drawH} fill="#f8fafc" stroke="#0f172a" strokeWidth="1.6" />
                <rect x={innerX} y={lowerY} width={innerW} height={lowerH} fill="#e2e8f0" fillOpacity="0.45" stroke="#475569" strokeWidth="1" />

                {/* CNC operations plotted from bottom-left datum */}
                {snapshot.cncOperations.map((op) => {
                  const px = ox + op.xMm * scale;
                  const py = oy + drawH - op.yMm * scale;
                  const color =
                    op.kind === 'handle'
                      ? '#dc2626'
                      : op.kind === 'lock'
                        ? '#9333ea'
                        : op.kind === 'drainage'
                          ? '#0284c7'
                          : '#d97706';
                  return (
                    <g key={op.id}>
                      {op.kind === 'drainage' ? (
                        <rect
                          x={px - 6}
                          y={py - 2.5}
                          width="12"
                          height="5"
                          rx="2"
                          fill={color}
                          stroke="#0f172a"
                          strokeWidth="0.6"
                        />
                      ) : (
                        <>
                          <line x1={px - 7} y1={py} x2={px + 7} y2={py} stroke={color} strokeWidth="1" />
                          <line x1={px} y1={py - 7} x2={px} y2={py + 7} stroke={color} strokeWidth="1" />
                          <circle cx={px} cy={py} r="4" fill={color} fillOpacity="0.25" stroke={color} strokeWidth="1.3" />
                        </>
                      )}
                      <text
                        x={op.xMm > f.sirkaMm * 0.7 ? px - 9 : px + 8}
                        y={op.yMm < 120 ? py + 12 : py + 3}
                        textAnchor={op.xMm > f.sirkaMm * 0.7 ? 'end' : 'start'}
                        fontSize="8.5"
                        fontWeight="bold"
                        fontFamily="monospace"
                        fill={color}
                      >
                        {op.code} ({op.xMm},{op.yMm})
                      </text>
                    </g>
                  );
                })}
              </svg>
              <div className="mt-1 flex flex-wrap gap-3 text-[10px] text-slate-600">
                <span><strong className="text-red-600">●</strong> Klika (KL)</span>
                <span><strong className="text-purple-600">●</strong> Zámek (ZM)</span>
                <span><strong className="text-sky-600">▬</strong> Odvodnění (OD)</span>
                <span><strong className="text-amber-600">●</strong> Panty (PT)</span>
              </div>
            </section>

            {/* Tabulka souřadnic pro CNC centrum */}
            <section className="rounded border border-slate-500/30 bg-white p-3 text-slate-900">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Tabulka obráběcích operací CNC ({snapshot.cncOperations.length} otvorů)
                </h3>
                <div className="flex flex-wrap items-center gap-1 print:hidden">
                  <button
                    type="button"
                    onClick={handleExportGcode}
                    className="cursor-pointer rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-emerald-500"
                  >
                    Export G-kód (.nc)
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowGcodePreview((v) => !v)}
                    className="cursor-pointer rounded border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-200"
                  >
                    {showGcodePreview ? 'Skrýt G-kód' : 'Náhled G-kódu'}
                  </button>
                  <button
                    type="button"
                    onClick={handleExportDxf}
                    className="cursor-pointer rounded bg-amber-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-amber-500"
                  >
                    DXF (CNC_HOLES)
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="border-b border-slate-300 px-2 py-1">Kód</th>
                      <th className="border-b border-slate-300 px-2 py-1">Díl / Operace</th>
                      <th className="border-b border-slate-300 px-2 py-1 text-right">X (mm)</th>
                      <th className="border-b border-slate-300 px-2 py-1 text-right">Y (mm)</th>
                      <th className="border-b border-slate-300 px-2 py-1 text-right">Rozměr</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {snapshot.cncOperations.map((op) => (
                      <tr key={op.id}>
                        <td className="px-2 py-1 font-mono font-semibold">{op.code}</td>
                        <td className="px-2 py-1">
                          <div className="font-medium">{op.labelCs}</div>
                          <div className="text-[10px] text-slate-500">{op.partCs} · {op.noteCs}</div>
                        </td>
                        <td className="px-2 py-1 text-right font-mono">{op.xMm}</td>
                        <td className="px-2 py-1 text-right font-mono">{op.yMm}</td>
                        <td className="px-2 py-1 text-right font-mono whitespace-nowrap">
                          {op.widthMm}×{op.heightMm}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-2 text-[10px] text-slate-700">
                <strong>Statická kontrola:</strong> křídlo {statics.sashWeightKg} kg / limit pantů {statics.maxHingeLoadKg} kg · doporučeno {statics.recommendedHinges} ks pantů · průhyb L/{statics.windDeflectionRatio}. {statics.recommendationCs}
              </div>
              {showGcodePreview && (
                <pre className="mt-2 max-h-52 overflow-auto rounded border border-slate-300 bg-slate-950 p-2 font-mono text-[10px] leading-relaxed text-emerald-300 print:hidden">
                  {gcodeText}
                </pre>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
