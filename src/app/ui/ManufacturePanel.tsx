import { AlertTriangle, Download, Pause, Play, ShieldAlert, Wrench } from 'lucide-react';
import {
  MACHINE_PROFILE_TEMPLATES,
  exportCuttingListToCsv,
} from '../../extensions/cam';
import type { CamStateSlice } from '../stores/workflowStore';
import type {
  CamInputValues,
  FieldErrorMap,
  WindowDimensionsInput,
} from '../workspaceSchemas';
import type { ProjectIntegrityGateReport } from '../projectIntegrityGate';
import { ApproximateBadge } from './ApproximateBadge';
import { StatusIndicator } from './StatusIndicator';

export interface ManufacturePanelProps {
  readonly isDark: boolean;
  readonly windowDims: WindowDimensionsInput;
  readonly windowErrors: FieldErrorMap;
  readonly containsApproximate: boolean;
  readonly values: CamInputValues;
  readonly errors: FieldErrorMap;
  readonly camState: CamStateSlice;
  readonly exportDialogOpen: boolean;
  readonly onUpdateWindowDims: (patch: Partial<WindowDimensionsInput>) => void;
  readonly onUpdateValues: (patch: Partial<CamInputValues>) => void;
  readonly onGenerateToolpath: () => void;
  readonly onTogglePlayBackplot: () => void;
  readonly onScrubBackplot: (step: number) => void;
  readonly onOpenExportDialog: (open: boolean) => void;
  readonly onConfirmExportGcode: () => void;
  readonly onExportCsv?: (csvContent: string) => void;
  readonly onRequestDxfImport?: () => void;
  readonly integrityGateReport?: ProjectIntegrityGateReport;
  readonly onApproveVersion?: () => void;
}

/**
 * Fusion-style panel pracovního prostoru Výroba (CAM) — KROK 9.
 * Obsahuje výběr stroje/nástroje, řezné parametry s validací, cutting list,
 * generování drah, ovládání backplotu, panel varování a blokaci exportu G-kódu
 * u zastaralých výsledků s předexportním ověřovacím dialogem a hashem revize.
 */
export function ManufacturePanel({
  isDark,
  windowDims,
  windowErrors,
  containsApproximate,
  values,
  errors,
  camState,
  exportDialogOpen,
  onUpdateWindowDims,
  onUpdateValues,
  onGenerateToolpath,
  onTogglePlayBackplot,
  onScrubBackplot,
  onOpenExportDialog,
  onConfirmExportGcode,
  onExportCsv,
  onRequestDxfImport,
  integrityGateReport,
  onApproveVersion,
}: ManufacturePanelProps) {
  const borderCls = isDark ? 'border-[#2c3442]' : 'border-slate-300';
  const mutedCls = isDark ? 'text-slate-400' : 'text-slate-600';
  const inputCls = `w-full rounded border px-2 py-1 text-xs font-mono tabular-nums focus:outline-none focus:ring-1 focus:ring-blue-500 ${
    isDark
      ? 'border-[#334054] bg-[#141922] text-slate-100'
      : 'border-slate-300 bg-white text-slate-900'
  }`;
  const errCls = `mt-0.5 text-[10px] ${isDark ? 'text-rose-400' : 'text-rose-700'}`;

  const parseNum = (raw: string): number => (raw.trim() === '' ? Number.NaN : Number(raw));

  const isStale = camState.status === 'stale';
  const canExportGcode =
    camState.status === 'current' && Boolean(camState.postResult) && !isStale;
  const maxMoves = camState.toolpathPlan?.moves.length ?? 0;

  const handleDownloadCsv = () => {
    const csv = exportCuttingListToCsv(camState.cuttingList);
    if (onExportCsv) {
      onExportCsv(csv);
      return;
    }
    if (typeof document === 'undefined') return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cutting-list-${camState.revisionHash}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      data-testid="manufacture-panel"
      className="flex h-full min-h-0 flex-col overflow-y-auto text-xs"
    >
      {/* Hlavička */}
      <div className={`flex items-center justify-between border-b px-3 py-2 ${borderCls}`}>
        <span className="font-semibold">Výroba a CAM</span>
        <StatusIndicator status={camState.status} isDark={isDark} />
      </div>

      {/* Agregovaný štítek approximate na úrovni sestavy */}
      {containsApproximate && (
        <div className={`border-b px-3 py-1.5 ${borderCls} ${isDark ? 'bg-amber-950/25' : 'bg-amber-50'}`}>
          <ApproximateBadge
            isDark={isDark}
            reason="Sestava obsahuje profily bez přesné DXF kontury. Řezné délky i hmotnosti jsou orientační."
            onImportDxf={onRequestDxfImport}
          />
        </div>
      )}

      {/* Rozměry okna (demonstruje přepočet cutting listu a zastarání G-kódu) */}
      <section className={`space-y-2 border-b px-3 py-2.5 ${borderCls}`}>
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Sestava okna</h3>
          <span className={`font-mono text-[10px] tabular-nums ${mutedCls}`}>
            #{camState.revisionHash}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Šířka (mm)</span>
            <input
              type="number"
              aria-label="Šířka rámu ve výrobě (mm)"
              value={windowDims.widthMm}
              onChange={(e) => onUpdateWindowDims({ widthMm: parseNum(e.target.value) })}
              className={inputCls}
            />
            {windowErrors.widthMm && <p className={errCls}>{windowErrors.widthMm}</p>}
          </label>
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Výška (mm)</span>
            <input
              type="number"
              aria-label="Výška rámu ve výrobě (mm)"
              value={windowDims.heightMm}
              onChange={(e) => onUpdateWindowDims({ heightMm: parseNum(e.target.value) })}
              className={inputCls}
            />
            {windowErrors.heightMm && <p className={errCls}>{windowErrors.heightMm}</p>}
          </label>
        </div>
      </section>

      {/* Cutting list */}
      <section className={`space-y-2 border-b px-3 py-2.5 ${borderCls}`}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">Cutting list</h3>
          <button
            type="button"
            onClick={handleDownloadCsv}
            className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium ${
              isDark
                ? 'border-[#334054] text-slate-200 hover:bg-slate-700/60'
                : 'border-slate-300 text-slate-800 hover:bg-slate-100'
            }`}
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            <span>Export CSV</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr className={`border-b text-left text-[10px] ${borderCls} ${mutedCls}`}>
                <th className="py-1 pr-1.5 font-medium">Profil</th>
                <th className="py-1 px-1 text-right font-medium">Délka</th>
                <th className="py-1 px-1 text-right font-medium">Úhly</th>
                <th className="py-1 pl-1 text-right font-medium">Ks</th>
              </tr>
            </thead>
            <tbody>
              {camState.cuttingList.rows.map((row) => (
                <tr
                  key={`${row.profileCode}-${row.lengthMm}-${row.startCutAngleDeg}-${row.endCutAngleDeg}`}
                  className={`border-b last:border-b-0 ${borderCls}`}
                >
                  <td className="py-1 pr-1.5 font-medium">{row.profileCode}</td>
                  <td className="py-1 px-1 text-right font-mono tabular-nums">
                    {row.lengthMm.toFixed(0)} mm
                  </td>
                  <td className="py-1 px-1 text-right font-mono tabular-nums">
                    {row.startCutAngleDeg}°/{row.endCutAngleDeg}°
                  </td>
                  <td className="py-1 pl-1 text-right font-mono tabular-nums">{row.quantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={`text-[10px] font-mono tabular-nums ${mutedCls}`}>
          Celkem: {camState.cuttingList.totalPieces} ks · {camState.cuttingList.totalLengthMm.toFixed(0)} mm
        </p>
      </section>

      {/* Stroj, nástroj a řezné parametry */}
      <section className={`space-y-2 border-b px-3 py-2.5 ${borderCls}`}>
        <h3 className="flex items-center gap-1.5 font-semibold">
          <Wrench className="h-3.5 w-3.5 opacity-75" aria-hidden="true" />
          <span>Stroj a nástroj</span>
        </h3>

        <label className="block">
          <span className={`text-[10px] ${mutedCls}`}>Profil stroje</span>
          <select
            aria-label="Profil CNC stroje"
            value={values.machineId}
            onChange={(e) =>
              onUpdateValues({ machineId: e.target.value as CamInputValues['machineId'] })
            }
            className={inputCls}
          >
            {Object.entries(MACHINE_PROFILE_TEMPLATES).map(([id, m]) => (
              <option key={id} value={id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Operace</span>
            <select
              aria-label="Typ CAM operace"
              value={values.operationKind}
              onChange={(e) =>
                onUpdateValues({
                  operationKind: e.target.value as CamInputValues['operationKind'],
                })
              }
              className={inputCls}
            >
              <option value="contour">Kontura 2D</option>
              <option value="pocket">Kapsa 2D</option>
              <option value="drill">Vrtání</option>
            </select>
          </label>
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Průměr nástroje (mm)</span>
            <input
              type="number"
              step="0.5"
              aria-label="Průměr nástroje (mm)"
              value={values.toolDiameterMm}
              onChange={(e) => onUpdateValues({ toolDiameterMm: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.toolDiameterMm && <p className={errCls}>{errors.toolDiameterMm}</p>}
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Otáčky (ot/min)</span>
            <input
              type="number"
              aria-label="Otáčky vřetena (ot/min)"
              value={values.spindleRpm}
              onChange={(e) => onUpdateValues({ spindleRpm: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.spindleRpm && <p className={errCls}>{errors.spindleRpm}</p>}
          </label>
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Posuv řezu (mm/min)</span>
            <input
              type="number"
              aria-label="Pracovní posuv (mm/min)"
              value={values.cutFeedMmMin}
              onChange={(e) => onUpdateValues({ cutFeedMmMin: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.cutFeedMmMin && <p className={errCls}>{errors.cutFeedMmMin}</p>}
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Přísuv Z (mm/min)</span>
            <input
              type="number"
              aria-label="Přísuv v ose Z (mm/min)"
              value={values.plungeFeedMmMin}
              onChange={(e) => onUpdateValues({ plungeFeedMmMin: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.plungeFeedMmMin && <p className={errCls}>{errors.plungeFeedMmMin}</p>}
          </label>
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Bezpečná výška Z (mm)</span>
            <input
              type="number"
              aria-label="Bezpečná výška Z (mm)"
              value={values.safeZMm}
              onChange={(e) => onUpdateValues({ safeZMm: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.safeZMm && <p className={errCls}>{errors.safeZMm}</p>}
          </label>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Horní Z (mm)</span>
            <input
              type="number"
              aria-label="Horní plocha Z (mm)"
              value={values.topZMm}
              onChange={(e) => onUpdateValues({ topZMm: parseNum(e.target.value) })}
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Hloubka (mm)</span>
            <input
              type="number"
              aria-label="Hloubka obrábění (mm)"
              value={values.targetDepthMm}
              onChange={(e) => onUpdateValues({ targetDepthMm: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.targetDepthMm && <p className={errCls}>{errors.targetDepthMm}</p>}
          </label>
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Krok Z (mm)</span>
            <input
              type="number"
              aria-label="Krok Z (mm)"
              value={values.stepDownMm}
              onChange={(e) => onUpdateValues({ stepDownMm: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.stepDownMm && <p className={errCls}>{errors.stepDownMm}</p>}
          </label>
        </div>
      </section>

      {/* Akce generování a export G-kódu */}
      <section className={`space-y-2 border-b px-3 py-2.5 ${borderCls}`}>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onGenerateToolpath}
            className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Generovat dráhy</span>
          </button>
          <button
            type="button"
            data-testid="export-gcode-btn"
            disabled={!canExportGcode}
            title={
              isStale
                ? 'Export G-kódu je blokován u zastaralého výsledku — nejprve dráhy přegenerujte.'
                : !camState.postResult
                  ? 'Nejprve vygenerujte dráhy nástroje.'
                  : 'Otevřít ověřovací dialog před exportem G-kódu'
            }
            onClick={() => onOpenExportDialog(true)}
            className="flex cursor-pointer items-center gap-1 rounded bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export G-kódu</span>
          </button>
        </div>

        {/* Backplot ovládání */}
        {camState.toolpathPlan && maxMoves > 0 && (
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between text-[11px]">
              <button
                type="button"
                onClick={onTogglePlayBackplot}
                className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                  isDark
                    ? 'border-[#334054] text-slate-200 hover:bg-slate-700/60'
                    : 'border-slate-300 text-slate-800 hover:bg-slate-100'
                }`}
              >
                {camState.backplotPlaying ? (
                  <>
                    <Pause className="h-3 w-3" aria-hidden="true" />
                    <span>Pozastavit</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3 w-3" aria-hidden="true" />
                    <span>Animovat backplot</span>
                  </>
                )}
              </button>
              <span className={`font-mono text-[10px] tabular-nums ${mutedCls}`}>
                Krok {camState.backplotStep}/{maxMoves}
              </span>
            </div>
            <input
              type="range"
              aria-label="Krok backplotu"
              min={0}
              max={maxMoves}
              value={camState.backplotStep}
              onChange={(e) => onScrubBackplot(Number(e.target.value))}
              className="w-full accent-emerald-500"
            />
            <div className={`flex flex-wrap gap-x-2 text-[10px] ${mutedCls}`}>
              <span>
                <span className="text-amber-400">---</span> Rychloposuv
              </span>
              <span>
                <span className="text-rose-400">—</span> Přísuv Z
              </span>
              <span>
                <span className="text-emerald-400">—</span> Řez
              </span>
            </div>
            <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10px]">
              <dt className={mutedCls}>Celková dráha</dt>
              <dd className="text-right font-mono tabular-nums">
                {camState.toolpathPlan.stats.totalLengthMm.toFixed(1)} mm
              </dd>
              <dt className={mutedCls}>Rychloposuv</dt>
              <dd className="text-right font-mono tabular-nums">
                {camState.toolpathPlan.stats.rapidLengthMm.toFixed(1)} mm
              </dd>
              <dt className={mutedCls}>Odhadovaný čas</dt>
              <dd className="text-right font-mono tabular-nums">
                {camState.toolpathPlan.stats.estimatedDurationSec.toFixed(1)} s
              </dd>
            </dl>
          </div>
        )}
      </section>

      {/* Panel varování validace */}
      <section className="space-y-1.5 px-3 py-2.5">
        <h3 className="flex items-center gap-1.5 font-semibold">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
          <span>Varování validace ({camState.validationWarnings.length})</span>
        </h3>
        {camState.error && (
          <p className={errCls} role="alert">
            {camState.error}
          </p>
        )}
        {camState.validationWarnings.length === 0 ? (
          <p className={`text-[11px] ${mutedCls}`}>Žádná aktivní varování.</p>
        ) : (
          <ul className="space-y-1 text-[10px] leading-relaxed">
            {camState.validationWarnings.map((w, idx) => (
              <li key={idx} className={isDark ? 'text-amber-200/90' : 'text-amber-900'}>
                • {w}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Kontrola integrity verze (Release Gate) */}
      {integrityGateReport && (
        <section
          data-testid="release-gate-panel"
          className={`space-y-1.5 border-t px-3 py-2.5 ${borderCls}`}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">Integrita verze</h3>
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                integrityGateReport.approved
                  ? isDark
                    ? 'bg-emerald-950/70 text-emerald-300'
                    : 'bg-emerald-100 text-emerald-800'
                  : isDark
                    ? 'bg-rose-950/70 text-rose-300'
                    : 'bg-rose-100 text-rose-800'
              }`}
            >
              {integrityGateReport.approved ? 'Připraveno ke schválení' : 'Blokováno'}
            </span>
          </div>
          <p className={`text-[10px] ${mutedCls}`}>
            Kontrol: {integrityGateReport.summary.totalChecks} · Chyb:{' '}
            {integrityGateReport.summary.errorCount} · Varování:{' '}
            {integrityGateReport.summary.warningCount}
          </p>
          {integrityGateReport.blockingIssues.length > 0 && (
            <ul className={`space-y-0.5 text-[10px] ${isDark ? 'text-rose-300' : 'text-rose-700'}`}>
              {integrityGateReport.blockingIssues.slice(0, 3).map((issue) => (
                <li key={issue.id}>• {issue.message_cs}</li>
              ))}
            </ul>
          )}
          {onApproveVersion && (
            <button
              type="button"
              disabled={!integrityGateReport.approved}
              onClick={onApproveVersion}
              className="mt-1 w-full cursor-pointer rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Schválit revizi #{integrityGateReport.revisionHash}
            </button>
          )}
        </section>
      )}

      {/* Dialog před exportem G-kódu s upozorněním na ověření a hashem revize */}
      {exportDialogOpen && camState.postResult && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Potvrzení exportu G-kódu"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div
            className={`w-full max-w-md rounded-md border p-4 shadow-xl ${
              isDark
                ? 'border-[#3a475c] bg-[#1a202b] text-slate-100'
                : 'border-slate-300 bg-white text-slate-900'
            }`}
          >
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
              <h2 className="text-sm font-semibold">Ověření před exportem G-kódu</h2>
            </div>
            <p className={`mt-2 text-xs leading-relaxed ${mutedCls}`}>
              Veškeré řezné parametry byly zadány uživatelem a nejsou automaticky ověřeny pro váš
              konkrétní stroj. Před spuštěním vždy zkontrolujte upnutí, nulový bod, bezpečné výšky a
              proveďte zkušební běh nasucho.
            </p>
            <dl className={`mt-3 grid grid-cols-2 gap-1.5 border-y py-2 text-xs ${borderCls}`}>
              <dt className={mutedCls}>Hash revize</dt>
              <dd data-testid="export-dialog-revision-hash" className="text-right font-mono font-semibold tabular-nums">
                #{camState.revisionHash}
              </dd>
              <dt className={mutedCls}>Řádků G-kódu</dt>
              <dd className="text-right font-mono tabular-nums">{camState.postResult.lineCount}</dd>
              <dt className={mutedCls}>Dialekt / jednotky</dt>
              <dd className="text-right font-mono">
                {camState.postResult.dialect.toUpperCase()} / {camState.postResult.units}
              </dd>
              <dt className={mutedCls}>Náhradní průřez</dt>
              <dd className={`text-right font-semibold ${containsApproximate ? 'text-amber-400' : 'text-emerald-400'}`}>
                {containsApproximate ? 'ANO (ověřit!)' : 'NE'}
              </dd>
            </dl>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => onOpenExportDialog(false)}
                className={`cursor-pointer rounded border px-3 py-1.5 text-xs font-medium ${
                  isDark
                    ? 'border-[#334054] text-slate-200 hover:bg-slate-700'
                    : 'border-slate-300 text-slate-800 hover:bg-slate-100'
                }`}
              >
                Zrušit
              </button>
              <button
                type="button"
                onClick={onConfirmExportGcode}
                className="cursor-pointer rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
              >
                Rozumím, stáhnout G-kód
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
