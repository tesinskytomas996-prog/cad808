import { useMemo, useState } from 'react';
import { AlertTriangle, Download, Play, Trash2 } from 'lucide-react';
import { createWindowFrameAssembly } from '../../extensions/assembly/windowFrameSample';
import {
  MACHINE_PROFILE_TEMPLATES,
  buildAggregatedCuttingList,
  exportCuttingListToCsv,
  generateContourToolpath,
  generateDrillToolpath,
  generatePocketToolpath,
  postProcessToGcode,
  toViewportToolpathSegments,
  type ViewportToolpathSegment,
} from '../../extensions/cam';

interface CamPanelProps {
  readonly theme: 'light' | 'dark';
  readonly onPreviewToolpath: (segments: readonly ViewportToolpathSegment[]) => void;
  readonly onClearToolpath: () => void;
}

const SAMPLE_RECT: readonly (readonly [number, number])[] = [
  [-40, -25],
  [40, -25],
  [40, 25],
  [-40, 25],
];

/**
 * Interaktivní panel CAM (Krok 12): cutting list z vazeb + 2D dráhy (kontura, kapsa, vrtání)
 * + G-kód postprocesor. Všechny řezné parametry jsou uživatelské a neověřené.
 */
export function CamPanel({ theme, onPreviewToolpath, onClearToolpath }: CamPanelProps) {
  const [opKind, setOpKind] = useState<'contour' | 'pocket' | 'drill'>('contour');
  const [machineId, setMachineId] = useState<string>('grblMm');
  const [toolDiameter, setToolDiameter] = useState('6');
  const [spindleRpm, setSpindleRpm] = useState('12000');
  const [cutFeed, setCutFeed] = useState('600');
  const [plungeFeed, setPlungeFeed] = useState('150');
  const [safeZ, setSafeZ] = useState('10');
  const [targetDepth, setTargetDepth] = useState('4');
  const [stepDown, setStepDown] = useState('2');
  const [stepOverRatio, setStepOverRatio] = useState('0.5');
  const [error, setError] = useState<string | null>(null);
  const [gcode, setGcode] = useState<string | null>(null);
  const [statsText, setStatsText] = useState<string | null>(null);

  const cuttingSummary = useMemo(
    () => buildAggregatedCuttingList(createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 })),
    [],
  );

  const isDark = theme === 'dark';
  const inputCls = `w-full rounded border px-1.5 py-1 text-xs font-mono ${
    isDark ? 'border-slate-600 bg-slate-800 text-slate-100' : 'border-slate-300 bg-white text-slate-900'
  }`;
  const labelCls = `flex flex-col gap-0.5 text-[10px] ${isDark ? 'text-slate-400' : 'text-slate-600'}`;

  const handleDownloadCuttingCsv = () => {
    const csv = exportCuttingListToCsv(cuttingSummary);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cutting-list.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleGenerate = () => {
    try {
      setError(null);
      const params = {
        toolDiameterMm: Number(toolDiameter),
        spindleRpm: Number(spindleRpm),
        cutFeedMmMin: Number(cutFeed),
        plungeFeedMmMin: Number(plungeFeed),
        safeZMm: Number(safeZ),
        topZMm: 0,
        targetDepthMm: Number(targetDepth),
        stepDownMm: Number(stepDown),
      };

      const plan =
        opKind === 'contour'
          ? generateContourToolpath({
              name: 'Kontura 80×50',
              contour: SAMPLE_RECT,
              compensation: 'outside',
              params,
            })
          : opKind === 'pocket'
            ? generatePocketToolpath({
                name: 'Kapsa 80×50',
                boundary: SAMPLE_RECT,
                stepOverRatio: Number(stepOverRatio),
                params,
              })
            : generateDrillToolpath({
                name: 'Vrtání 4 rohů',
                holes: [
                  [-30, -15],
                  [30, -15],
                  [30, 15],
                  [-30, 15],
                ],
                peckDepthMm: Number(stepDown),
                params,
              });

      const machine = MACHINE_PROFILE_TEMPLATES[machineId] ?? MACHINE_PROFILE_TEMPLATES.grblMm!;
      const post = postProcessToGcode(plan, machine);
      setGcode(post.gcode);
      setStatsText(
        `Řez: ${plan.stats.cutLengthMm.toFixed(1)} mm · Přejezd: ${plan.stats.rapidLengthMm.toFixed(1)} mm · Odhad: ${plan.stats.estimatedDurationSec.toFixed(1)} s`,
      );
      onPreviewToolpath(toViewportToolpathSegments(plan));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-3 text-xs">
      <div className={`flex items-start gap-1.5 rounded border p-2 text-[10px] ${
        isDark ? 'border-amber-500/60 bg-amber-950/50 text-amber-200' : 'border-amber-400 bg-amber-50 text-amber-950'
      }`}>
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
        <span>
          Všechny řezné parametry jsou <strong>uživatelské a neověřené</strong>. Před spuštěním na stroji program ručně zkontrolujte a ověřte nasucho.
        </span>
      </div>

      {/* Cutting list z vazeb */}
      <div className={`rounded border p-2 ${isDark ? 'border-slate-700 bg-slate-800/50' : 'border-slate-200 bg-slate-50'}`}>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="font-semibold text-[11px]">Cutting list ({cuttingSummary.totalPieces} ks)</span>
          <button
            type="button"
            onClick={handleDownloadCuttingCsv}
            className="flex cursor-pointer items-center gap-1 rounded border border-slate-400/50 px-1.5 py-0.5 text-[10px] hover:bg-blue-500/15"
          >
            <Download className="h-3 w-3" />
            CSV
          </button>
        </div>
        <div className="space-y-1 text-[10px] font-mono">
          {cuttingSummary.rows.map((row, idx) => (
            <div key={idx} className="flex justify-between gap-2">
              <span className="truncate">{row.profileCode}</span>
              <span className="shrink-0 tabular-nums">
                {row.quantity}× {row.lengthMm.toFixed(0)} mm ({row.startCutAngleDeg}°/{row.endCutAngleDeg}°)
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Parametry 2D CAM */}
      <div className="grid grid-cols-2 gap-2">
        <label className={labelCls}>
          <span>Operace</span>
          <select value={opKind} onChange={(e) => setOpKind(e.target.value as 'contour' | 'pocket' | 'drill')} className={inputCls}>
            <option value="contour">Kontura (venku)</option>
            <option value="pocket">Kapsa (offset)</option>
            <option value="drill">Vrtání (peck)</option>
          </select>
        </label>
        <label className={labelCls}>
          <span>Profil stroje</span>
          <select value={machineId} onChange={(e) => setMachineId(e.target.value)} className={inputCls}>
            <option value="grblMm">GRBL (mm)</option>
            <option value="linuxCncMm">LinuxCNC (mm)</option>
            <option value="fanucMm">Fanuc ISO (mm)</option>
          </select>
        </label>
        <label className={labelCls}>
          <span>Ø nástroje (mm)</span>
          <input type="number" step="0.5" value={toolDiameter} onChange={(e) => setToolDiameter(e.target.value)} className={inputCls} />
        </label>
        <label className={labelCls}>
          <span>Otáčky (ot/min)</span>
          <input type="number" step="500" value={spindleRpm} onChange={(e) => setSpindleRpm(e.target.value)} className={inputCls} />
        </label>
        <label className={labelCls}>
          <span>Posuv řezu (mm/min)</span>
          <input type="number" step="50" value={cutFeed} onChange={(e) => setCutFeed(e.target.value)} className={inputCls} />
        </label>
        <label className={labelCls}>
          <span>Přísuv Z (mm/min)</span>
          <input type="number" step="25" value={plungeFeed} onChange={(e) => setPlungeFeed(e.target.value)} className={inputCls} />
        </label>
        <label className={labelCls}>
          <span>Bezpečná Z (mm)</span>
          <input type="number" step="1" value={safeZ} onChange={(e) => setSafeZ(e.target.value)} className={inputCls} />
        </label>
        <label className={labelCls}>
          <span>Hloubka / Krok Z (mm)</span>
          <div className="flex gap-1">
            <input type="number" step="0.5" value={targetDepth} onChange={(e) => setTargetDepth(e.target.value)} className={inputCls} />
            <input type="number" step="0.5" value={stepDown} onChange={(e) => setStepDown(e.target.value)} className={inputCls} />
          </div>
        </label>
        {opKind === 'pocket' && (
          <label className={`${labelCls} col-span-2`}>
            <span>Boční krok (poměr 0–1)</span>
            <input type="number" step="0.05" min="0.1" max="0.95" value={stepOverRatio} onChange={(e) => setStepOverRatio(e.target.value)} className={inputCls} />
          </label>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={handleGenerate}
          className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
        >
          <Play className="h-3.5 w-3.5" />
          Vygenerovat a simulovat
        </button>
        <button
          type="button"
          title="Skrýt simulaci dráhy"
          onClick={onClearToolpath}
          className={`cursor-pointer rounded border p-1.5 ${isDark ? 'border-slate-600 hover:bg-slate-700' : 'border-slate-300 hover:bg-slate-100'}`}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {error && <p className="text-[11px] text-red-500">{error}</p>}
      {statsText && <p className="font-mono text-[10px] opacity-80">{statsText}</p>}

      {gcode && (
        <textarea
          readOnly
          aria-label="Vygenerovaný G-kód"
          value={gcode}
          rows={7}
          className={`w-full rounded border p-1.5 font-mono text-[10px] ${
            isDark ? 'border-slate-700 bg-[#0d1117] text-emerald-300' : 'border-slate-300 bg-slate-50 text-slate-800'
          }`}
        />
      )}
    </div>
  );
}
