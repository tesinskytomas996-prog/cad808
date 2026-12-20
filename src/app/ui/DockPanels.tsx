import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Download, Eye, EyeOff, Upload } from 'lucide-react';
import { ALL_EXCHANGE_FORMATS } from '../../data/adapters';
import { canMoveFeature, isFeatureEnabled } from '../../data/featureHistory';
import type { CadAppState, ExportFormatId, SamplePresetId } from '../cadController';

interface ParametersPanelProps {
  readonly state: CadAppState;
  readonly onParameterChange: (paramName: string, value: number) => void;
  readonly onPresetChange: (preset: SamplePresetId) => void;
  readonly onReset: () => void;
}

export function ParametersPanel({
  state,
  onParameterChange,
  onPresetChange,
  onReset,
}: ParametersPanelProps) {
  const entries = Object.entries(state.document.parameters);
  const editableEntries = entries.filter(([, param]) => !param.expression);
  const derivedEntries = entries.filter(([, param]) => Boolean(param.expression));

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {editableEntries.map(([key, param]) => {
          const inputId = `param-${key}`;
          return (
            <div key={key} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <label htmlFor={inputId} className="font-medium text-slate-700 truncate">
                  {param.label}
                </label>
                <span className="font-mono tabular-nums text-slate-900 shrink-0">
                  {param.value} {param.unit}
                </span>
              </div>
              <input
                id={inputId}
                type="range"
                min={param.min}
                max={param.max}
                step={param.step}
                value={param.value}
                onChange={(event) => onParameterChange(key, Number(event.target.value))}
                className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700"
              />
            </div>
          );
        })}

        {derivedEntries.map(([key, param]) => {
          const computedValue = state.resolvedParameters[key] ?? param.value;
          return (
            <div key={key} className="flex flex-col justify-center gap-0.5 text-xs">
              <span className="font-medium text-slate-500 truncate">{param.label}</span>
              <span className="font-mono tabular-nums text-slate-800">
                {param.expression} = {Math.round(computedValue * 100) / 100} {param.unit}
              </span>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-2 text-xs text-slate-500">
        <span className="truncate tabular-nums">
          {state.meshStats
            ? `${state.meshStats.sizeMm[0]} × ${state.meshStats.sizeMm[1]} × ${state.meshStats.sizeMm[2]} mm · Objem ${state.meshStats.totalVolumeMm3.toLocaleString('cs-CZ')} mm³ · ${state.meshStats.buildTimeMs} ms`
            : 'Inicializuji OpenCascade.js (WASM)…'}
          {state.meshStats?.cacheStats && (
            <>
              {' · '}Cache: {state.meshStats.cacheStats.reusedFeatures}/{state.meshStats.cacheStats.totalFeatures}
            </>
          )}
        </span>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {(
            [
              { id: 'block-with-hole-filleted', label: 'Kvádr + zaoblení' },
              { id: 'block-with-hole', label: 'Kvádr s otvorem' },
              { id: 'bearing-bracket', label: 'Ložiskový držák' },
            ] as const
          ).map((preset, idx) => (
            <span key={preset.id} className="flex items-center gap-2">
              {idx > 0 && <span aria-hidden="true" className="text-slate-300">/</span>}
              <button
                type="button"
                onClick={() => onPresetChange(preset.id)}
                className={`cursor-pointer font-medium transition-colors whitespace-nowrap hover:text-slate-950 ${
                  state.activePreset === preset.id && state.viewMode === 'model'
                    ? 'text-slate-950 underline underline-offset-2'
                    : 'text-slate-500'
                }`}
              >
                {preset.label}
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={onReset}
            className="cursor-pointer font-medium text-slate-700 hover:text-slate-950 whitespace-nowrap underline-offset-2 hover:underline"
          >
            Obnovit
          </button>
        </div>
      </div>
    </div>
  );
}

interface HistoryPanelProps {
  readonly state: CadAppState;
  readonly onToggleFeature: (featureId: string) => void;
  readonly onMoveFeature: (featureId: string, dir: 'up' | 'down') => void;
}

export function HistoryPanel({ state, onToggleFeature, onMoveFeature }: HistoryPanelProps) {
  const dirtyFrom = state.meshStats?.cacheStats?.dirtyFromIndex ?? state.document.features.length;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>
          Strom historie prvků ({state.document.features.length} kroků) — vypnutí i přesun podporují Undo/Redo.
        </span>
        {state.meshStats?.cacheStats && (
          <span className="font-mono text-slate-700">
            Z cache: {state.meshStats.cacheStats.reusedFeatures} · Přepočteno: {state.meshStats.cacheStats.rebuiltFeatures}
          </span>
        )}
      </div>

      <ul className="max-h-36 divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-200 bg-white">
        {state.document.features.map((feature, index) => {
          const enabled = isFeatureEnabled(feature);
          const reused = index < dirtyFrom;
          const canUp = canMoveFeature(state.document, feature.id, 'up');
          const canDown = canMoveFeature(state.document, feature.id, 'down');

          return (
            <li
              key={feature.id}
              className={`flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs ${
                enabled ? 'text-slate-800' : 'text-slate-400 line-through'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  aria-label={`${enabled ? 'Vypnout' : 'Zapnout'} prvek ${feature.name}`}
                  aria-pressed={enabled}
                  onClick={() => onToggleFeature(feature.id)}
                  className="cursor-pointer rounded p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  {enabled ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                </button>
                <span className="font-mono text-[11px] uppercase text-slate-400 w-14 shrink-0">
                  {feature.kind}
                </span>
                <span className="truncate font-medium">{feature.name}</span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span className="font-mono text-[11px] text-slate-400">
                  {reused ? 'cache' : 'rebuild'}
                </span>
                <button
                  type="button"
                  aria-label={`Posunout výš: ${feature.name}`}
                  disabled={!canUp}
                  onClick={() => onMoveFeature(feature.id, 'up')}
                  className="cursor-pointer rounded p-1 text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={`Posunout níž: ${feature.name}`}
                  disabled={!canDown}
                  onClick={() => onMoveFeature(feature.id, 'down')}
                  className="cursor-pointer rounded p-1 text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

interface ExchangePanelProps {
  readonly state: CadAppState;
  readonly onExport: (format: ExportFormatId) => void;
  readonly onImportFile: (fileName: string, content: string | ArrayBuffer) => void;
}

export function ExchangePanel({ state, onExport, onImportFile }: ExchangePanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const isBinaryCandidate = file.name.toLowerCase().endsWith('.stl');
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result !== null) {
        onImportFile(file.name, reader.result);
      }
    };
    if (isBinaryCandidate) {
      reader.readAsArrayBuffer(file);
    } else {
      reader.readAsText(file, 'utf-8');
    }
    event.target.value = '';
  };

  return (
    <div className="flex flex-col gap-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        {(['stl', 'obj', 'step', 'iges', 'dxf', 'svg'] as const).map((fmt) => (
          <button
            key={fmt}
            type="button"
            onClick={() => onExport(fmt)}
            className="flex cursor-pointer items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-100 whitespace-nowrap"
          >
            <Download className="h-3 w-3" />
            <span>Export {fmt.toUpperCase()}</span>
          </button>
        ))}

        <input
          ref={fileInputRef}
          type="file"
          accept=".stl,.obj,.step,.stp,.json"
          onChange={handleFileChange}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex cursor-pointer items-center gap-1 rounded bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 whitespace-nowrap"
        >
          <Upload className="h-3 w-3" />
          <span>Import (STL/OBJ/STEP/JSON)</span>
        </button>
      </div>

      {state.exchangeNotice && (
        <div role="status" className="rounded border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-slate-800">
          {state.exchangeNotice}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-[11px]">
          <thead>
            <tr className="border-b border-slate-200 text-slate-500">
              <th className="py-1 pr-3">Formát</th>
              <th className="py-1 pr-3">Export</th>
              <th className="py-1 pr-3">Import</th>
              <th className="py-1">Poznámka</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {ALL_EXCHANGE_FORMATS.map((f) => (
              <tr key={f.formatId}>
                <td className="py-1 pr-3 font-mono whitespace-nowrap">{f.label}</td>
                <td className="py-1 pr-3">{f.supportsExport ? 'Ano' : 'Ne'}</td>
                <td className="py-1 pr-3">{f.supportsImport ? 'Ano' : 'Pouze export'}</td>
                <td className="py-1 text-slate-500">{f.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface ProfilePanelProps {
  readonly state: CadAppState;
  readonly onSelectChange: (code: string, lengthMm: number, depthOverride: string) => void;
  readonly onBuildProfile: () => void;
  readonly onReturnToModel: () => void;
  readonly onImportCsv: (csvText: string) => void;
}

export function ProfilePanel({
  state,
  onSelectChange,
  onBuildProfile,
  onReturnToModel,
  onImportCsv,
}: ProfilePanelProps) {
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const handleCsv = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onImportCsv(reader.result);
      }
    };
    reader.readAsText(file, 'utf-8');
    event.target.value = '';
  };

  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-0.5 min-w-[240px] flex-1">
          <label htmlFor="profile-select" className="font-medium text-slate-700">
            Profil (Cortizo CSV nebo ukázkový fixture)
          </label>
          <select
            id="profile-select"
            value={state.selectedProfileCode}
            onChange={(e) =>
              onSelectChange(e.target.value, state.profileLengthMm, state.profileDepthOverrideMm)
            }
            className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-800"
          >
            {state.profileCatalog.map((item) => (
              <option key={item.code} value={item.code}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-0.5 w-24">
          <label htmlFor="profile-length" className="font-medium text-slate-700">
            Délka (mm)
          </label>
          <input
            id="profile-length"
            type="number"
            min={10}
            max={6000}
            step={10}
            value={state.profileLengthMm}
            onChange={(e) =>
              onSelectChange(
                state.selectedProfileCode,
                Math.max(10, Number(e.target.value) || 100),
                state.profileDepthOverrideMm,
              )
            }
            className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-slate-800"
          />
        </div>

        <div className="flex flex-col gap-0.5 w-28">
          <label htmlFor="profile-depth" className="font-medium text-slate-700">
            Hloubka (volit.)
          </label>
          <input
            id="profile-depth"
            type="number"
            placeholder="z dat"
            value={state.profileDepthOverrideMm}
            onChange={(e) =>
              onSelectChange(state.selectedProfileCode, state.profileLengthMm, e.target.value)
            }
            className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-slate-800"
          />
        </div>

        <button
          type="button"
          onClick={onBuildProfile}
          className="cursor-pointer rounded bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800 whitespace-nowrap"
        >
          Vytvořit profil
        </button>

        <input
          ref={csvInputRef}
          type="file"
          accept=".csv,text/csv"
          onChange={handleCsv}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => csvInputRef.current?.click()}
          className="cursor-pointer rounded border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
        >
          Načíst Cortizo CSV
        </button>

        {state.viewMode === 'profile' && (
          <button
            type="button"
            onClick={onReturnToModel}
            className="cursor-pointer font-medium text-slate-700 underline underline-offset-2 whitespace-nowrap py-1.5"
          >
            Zpět na model
          </button>
        )}
      </div>

      {state.activeProfileMeta?.approximate && (
        <div
          role="alert"
          className="rounded border border-amber-400 bg-amber-50 px-2.5 py-1.5 font-semibold text-amber-950"
        >
          NÁHRADNÍ PRŮŘEZ, NEJDE O SKUTEČNÝ TVAR PROFILU — {state.activeProfileMeta.derivationSource}
        </div>
      )}

      {state.activeProfileMeta && (
        <p className="font-mono text-[11px] text-slate-600">
          {state.activeProfileMeta.code} · zdroj: {state.activeProfileMeta.source} · očekáváno:{' '}
          {state.activeProfileMeta.expectedWeightG.toFixed(2)} g · z objemu:{' '}
          {state.activeProfileMeta.computedWeightG.toFixed(2)} g (Δ{' '}
          {state.activeProfileMeta.relativeErrorPct.toFixed(3)} %)
        </p>
      )}
    </div>
  );
}

interface JsonPanelProps {
  readonly state: CadAppState;
  readonly onDraftChange: (value: string) => void;
  readonly onApply: () => void;
}

export function JsonPanel({ state, onDraftChange, onApply }: JsonPanelProps) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor="cad-json-editor" className="text-xs font-medium text-slate-700">
          Vstupní JSON dokument (schéma v2, výrazy bez eval, jednotky mm)
        </label>
        <button
          type="button"
          onClick={onApply}
          className="cursor-pointer rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          Přepočítat
        </button>
      </div>

      <textarea
        id="cad-json-editor"
        value={state.jsonDraft}
        onChange={(event) => onDraftChange(event.target.value)}
        spellCheck={false}
        rows={5}
        className="w-full resize-none rounded-md border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs leading-relaxed text-slate-800 focus:border-slate-600 focus:outline-none"
      />

      {state.migrationNotice && (
        <div role="status" className="rounded-md border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-xs text-slate-800">
          {state.migrationNotice}
        </div>
      )}

      {state.validationErrors.length > 0 && (
        <div role="alert" className="max-h-16 overflow-y-auto rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800">
          {state.validationErrors.map((err, idx) => (
            <div key={`${err.path}-${idx}`} className="font-mono">
              {err.path}: {err.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface PluginsPanelProps {
  readonly state: CadAppState;
  readonly onRunPlugin: () => void;
  readonly onRunSolver: (targetDist: number) => void;
}

const LAYER_STATUS_ROWS: ReadonlyArray<{
  readonly layer: string;
  readonly state: string;
  readonly detail: string;
}> = [
  {
    layer: 'src/data',
    state: 'Hotové',
    detail: 'Schéma v2, migrace v1→v2, výrazy bez eval(), graf závislostí, STL/OBJ/DXF/SVG adaptéry, Cortizo CSV loader.',
  },
  {
    layer: 'src/kernel',
    state: 'Hotové',
    detail: 'OpenCascade.js Worker: 9 operací, inkrementální cache, persistentní topologie, STEP/IGES, profile_extrusion.',
  },
  {
    layer: 'src/render',
    state: 'Hotové',
    detail: 'Three.js on-demand renderer, výběr těles, B-Rep ploch i hran + zvýraznění.',
  },
  {
    layer: 'src/app',
    state: 'Hotové',
    detail: 'Command Pattern (parametry, zapnutí/vypnutí, pořadí), historie prvků, import/export, výběr profilů.',
  },
  {
    layer: 'src/extensions',
    state: 'Částečné',
    detail: 'Implementováno: Plugin API, ukázkový plugin, 2D ConstraintSolver (distance + parallel). Assembly/FEM/CAM: jen kontrakty.',
  },
];

export function ArchitectureAndPluginsPanel({ state, onRunPlugin, onRunSolver }: PluginsPanelProps) {
  const [targetDist, setTargetDist] = useState(50);

  return (
    <div className="flex flex-col gap-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onRunPlugin}
          className="cursor-pointer rounded bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 whitespace-nowrap"
        >
          Spustit ukázkový plugin
        </button>
        <div className="flex items-center gap-1.5">
          <label htmlFor="solver-dist" className="text-slate-600 whitespace-nowrap">
            2D vazba délky:
          </label>
          <input
            id="solver-dist"
            type="number"
            min={5}
            max={200}
            value={targetDist}
            onChange={(e) => setTargetDist(Math.max(5, Number(e.target.value) || 50))}
            className="w-16 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-slate-800"
          />
          <button
            type="button"
            onClick={() => onRunSolver(targetDist)}
            className="cursor-pointer rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-100 whitespace-nowrap"
          >
            Vyřešit distance + parallel
          </button>
        </div>
      </div>

      {state.pluginResult && (
        <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700">
          <strong className="text-slate-900">{state.pluginResult.title}:</strong> {state.pluginResult.summary}
        </div>
      )}

      {state.solverResult && (
        <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-700">
          {state.solverResult.diagnostics[0]}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-[11px]">
          <thead>
            <tr className="border-b border-slate-200 text-slate-500 font-medium">
              <th className="py-1 pr-3 whitespace-nowrap">Vrstva</th>
              <th className="py-1 pr-3 whitespace-nowrap">Stav</th>
              <th className="py-1">Rozsah</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {LAYER_STATUS_ROWS.map((row) => (
              <tr key={row.layer}>
                <td className="py-1 pr-3 font-mono text-slate-900 whitespace-nowrap">{row.layer}</td>
                <td className="py-1 pr-3 font-medium whitespace-nowrap text-slate-800">{row.state}</td>
                <td className="py-1 text-slate-600">{row.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
