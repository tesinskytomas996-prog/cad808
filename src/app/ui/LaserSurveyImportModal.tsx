import { useState, useRef, type DragEvent, type ChangeEvent } from 'react';
import { Upload, AlertTriangle, CheckCircle2, X, FileText, RefreshCw } from 'lucide-react';
import type { LaserSurveyImportInput, LaserSurveyDagSyncResult } from '../../extensions/assembly';
import type { CortizoAssociativeDagSession } from '../cortizoSlidingDagIntegration';

interface LaserSurveyImportModalProps {
  readonly isOpen: boolean;
  readonly isDark: boolean;
  readonly dagSession: CortizoAssociativeDagSession | null;
  readonly onApplySurveyResult: (result: LaserSurveyDagSyncResult) => void;
  readonly onClose: () => void;
}

const SAMPLE_SURVEY_BATCH: LaserSurveyImportInput = {
  surveyBatchId: 'batch-total-station-01',
  noiseFilterThresholdMm: 0.3,
  maxAllowableDeviationMm: 12.5,
  rawRecords: [
    { pointId: 'corner-top-left', measuredDeltaXmm: 2.1, measuredDeltaYmm: -1.5, measuredDeltaZmm: 0.1 },
    { pointId: 'corner-top-right', measuredDeltaXmm: 1.8, measuredDeltaYmm: -1.2, measuredDeltaZmm: 0.0 },
    { pointId: 'corner-bottom-left', measuredDeltaXmm: -0.2, measuredDeltaYmm: 0.1, measuredDeltaZmm: 0.0, surfaceRoughnessMm: 0.1 },
    { pointId: 'corner-bottom-right', measuredDeltaXmm: -0.1, measuredDeltaYmm: 0.2, measuredDeltaZmm: 0.0 },
    { pointId: 'transom-mid', measuredDeltaXmm: 3.4, measuredDeltaYmm: 2.0, measuredDeltaZmm: 0.4 },
  ],
};

export function LaserSurveyImportModal({
  isOpen,
  isDark,
  dagSession,
  onApplySurveyResult,
  onClose,
}: LaserSurveyImportModalProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<LaserSurveyDagSyncResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const handleProcessSurveyData = async (inputData: LaserSurveyImportInput) => {
    if (!dagSession) {
      setErrorMsg('DAG relace není inicializována.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      // Dynamic import to keep boundaries clean
      const { applyLaserSurveyToDagSession } = await import('../cortizoSlidingDagIntegration');
      const res = await applyLaserSurveyToDagSession(dagSession, inputData);
      setSyncResult(res);
      onApplySurveyResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleFileDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        const json = JSON.parse(text) as LaserSurveyImportInput;
        if (!json.rawRecords || !Array.isArray(json.rawRecords)) {
          throw new Error('Neplatná struktura protokolu zaměření (chybí pole rawRecords).');
        }
        void handleProcessSurveyData(json);
      } catch (parseErr) {
        setErrorMsg(`Chyba parsování JSON protokolu: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`);
      }
    };
    reader.readAsText(file);
  };

  const handleFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        const json = JSON.parse(text) as LaserSurveyImportInput;
        void handleProcessSurveyData(json);
      } catch (parseErr) {
        setErrorMsg(`Chyba parsování souboru: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`);
      }
    };
    reader.readAsText(file);
  };

  const bgCls = isDark ? 'bg-[#1d232e] text-slate-100 border-[#3a475c]' : 'bg-white text-slate-900 border-slate-300';
  const dropzoneCls = isDark
    ? isDragging ? 'border-blue-500 bg-blue-600/20' : 'border-[#3a475c] bg-[#161b23] hover:border-blue-400'
    : isDragging ? 'border-blue-600 bg-blue-50' : 'border-slate-300 bg-slate-50 hover:border-blue-500';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <div className={`relative w-full max-w-xl rounded-lg border p-6 shadow-2xl ${bgCls}`}>
        <div className="flex items-center justify-between border-b pb-3 border-slate-500/30">
          <div className="flex items-center gap-2">
            <Upload className="h-5 w-5 text-blue-400" />
            <h2 className="text-base font-semibold">Import protokolu laserového zaměření</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 hover:bg-slate-500/20 cursor-pointer"
            aria-label="Zavřít"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          <p className="text-xs opacity-80 leading-relaxed">
            Přetáhněte soubor protokolu z totální stanice (formát JSON) nebo použijte vzorový dávkový import. 
            Survey parser automaticky odfiltruje šum, ověří geometrické tolerance a aktualizuje DAG graf i kusovník.
          </p>

          <div
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleFileDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 text-center transition-colors ${dropzoneCls}`}
          >
            <FileText className="h-10 w-10 text-blue-400 mb-2" />
            <span className="text-xs font-medium">Přetáhněte protokol sem nebo klikněte pro výběr souboru</span>
            <span className="text-[10px] opacity-60 mt-1">Podporované formáty: .json (Total Station Survey Batch)</span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.txt"
              className="hidden"
              onChange={handleFileSelect}
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleProcessSurveyData(SAMPLE_SURVEY_BATCH)}
              className="flex cursor-pointer items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {loading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              <span>Načíst vzorový protokol zaměření</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded px-3 py-1.5 text-xs font-medium opacity-80 hover:opacity-100 hover:bg-slate-500/20 cursor-pointer"
            >
              Zavřít
            </button>
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded bg-red-500/15 border border-red-500/40 p-3 text-xs text-red-300">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {syncResult && (
            <div className="space-y-2 rounded border border-emerald-500/40 bg-emerald-500/10 p-4 text-xs">
              <div className="flex items-center gap-2 font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>Zaměření úspěšně zpracováno a aplikováno do DAG grafu</span>
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] opacity-90 pt-1">
                <div>Dávka: {syncResult.auditResult.surveyBatchId}</div>
                <div>Zpracováno bodů: {syncResult.auditResult.totalRecordsCount}</div>
                <div>Odfiltrováno šumu: {syncResult.auditResult.noiseFilteredCount}</div>
                <div>Max. odchylka: {syncResult.auditResult.maxObservedDeviationMm} mm</div>
                <div>Nová šířka: {syncResult.updatedWidthMm} mm</div>
                <div>Nová výška: {syncResult.updatedHeightMm} mm</div>
              </div>
              <div className="text-[11px] text-emerald-200/90 pt-1 border-t border-emerald-500/30">
                {syncResult.auditResult.diagnostics_cs}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
