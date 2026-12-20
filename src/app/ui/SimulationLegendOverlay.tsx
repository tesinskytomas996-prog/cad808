import type { AnalyticalBeamResult } from '../../extensions/simulation';

export interface SimulationLegendOverlayProps {
  readonly result: AnalyticalBeamResult;
  readonly deformationScale: number;
  readonly isStale: boolean;
  readonly isDark: boolean;
  readonly onChangeDeformationScale: (scale: number) => void;
}

/**
 * Plovoucí legenda barevné mapy deformace/napětí nad viewportem (KROK 9).
 */
export function SimulationLegendOverlay({
  result,
  deformationScale,
  isStale,
  isDark,
  onChangeDeformationScale,
}: SimulationLegendOverlayProps) {
  const minVal = result.overlay.minStressMpa;
  const maxVal = result.overlay.maxStressMpa;
  const midVal = (minVal + maxVal) * 0.5;
  const isApprox = result.classification === 'orientacni';

  return (
    <aside
      aria-label="Legenda barevné mapy simulace"
      className={`pointer-events-auto absolute bottom-14 left-4 z-20 w-56 rounded border p-3 text-xs backdrop-blur-sm ${
        isDark
          ? 'border-[#334054] bg-[#171d26]/92 text-slate-100'
          : 'border-slate-300 bg-white/95 text-slate-900'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">Napětí (MPa)</span>
        {isApprox && (
          <span
            data-testid="legend-approx-badge"
            className={`text-[10px] font-semibold tracking-wide ${
              isDark ? 'text-amber-300' : 'text-amber-700'
            }`}
          >
            ORIENTAČNÍ
          </span>
        )}
      </div>

      {isStale && (
        <p className={`mt-1 text-[10px] ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>
          Zastaralý výsledek — přepočtěte po úpravě modelu.
        </p>
      )}

      <div className="mt-2 flex items-stretch gap-2.5">
        <div
          aria-hidden="true"
          className="h-28 w-3.5 shrink-0 rounded-sm border border-black/20"
          style={{
            background:
              'linear-gradient(to top, hsl(238,90%,52%), hsl(180,90%,52%), hsl(120,90%,52%), hsl(60,90%,52%), hsl(0,90%,52%))',
          }}
        />
        <div className="flex flex-col justify-between font-mono text-[11px] tabular-nums">
          <span>{maxVal.toFixed(2)} MPa</span>
          <span>{midVal.toFixed(2)} MPa</span>
          <span>{minVal.toFixed(2)} MPa</span>
        </div>
      </div>

      <div className="mt-2.5 border-t border-slate-500/25 pt-2">
        <label className="flex items-center justify-between text-[11px]">
          <span>Měřítko deformace</span>
          <span className="font-mono tabular-nums">{deformationScale.toFixed(0)}×</span>
        </label>
        <input
          type="range"
          min={0}
          max={50}
          step={1}
          aria-label="Měřítko deformace"
          value={deformationScale}
          onChange={(e) => onChangeDeformationScale(Number(e.target.value))}
          className="mt-1 w-full accent-blue-500"
        />
        <p className={`mt-1 text-[10px] font-mono tabular-nums ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
          Max. průhyb: {result.maxDisplacementMm.toFixed(3)} mm
        </p>
      </div>
    </aside>
  );
}
