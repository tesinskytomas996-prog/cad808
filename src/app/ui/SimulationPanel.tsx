import { Play, Square } from 'lucide-react';
import { SIMULATION_MATERIALS } from '../../extensions/simulation';
import type { SimulationStateSlice } from '../stores/workflowStore';
import type {
  FieldErrorMap,
  SimulationInputValues,
  WindowDimensionsInput,
} from '../workspaceSchemas';
import { ApproximateBadge } from './ApproximateBadge';
import { StatusIndicator } from './StatusIndicator';

export interface SimulationPanelProps {
  readonly isDark: boolean;
  readonly windowDims: WindowDimensionsInput;
  readonly windowErrors: FieldErrorMap;
  readonly containsApproximate: boolean;
  readonly values: SimulationInputValues;
  readonly errors: FieldErrorMap;
  readonly simulationState: SimulationStateSlice;
  readonly onUpdateWindowDims: (patch: Partial<WindowDimensionsInput>) => void;
  readonly onToggleApproximate: (approx: boolean) => void;
  readonly onUpdateValues: (patch: Partial<SimulationInputValues>) => void;
  readonly onRun: () => void;
  readonly onCancel: () => void;
  readonly onRequestDxfImport?: () => void;
}

/**
 * Fusion-style panel pracovního prostoru Simulace (KROK 9).
 * Veškeré úpravy volají callbacky napojené na CommandHistory ve workflowStore.
 * Komponenta neobsahuje žádnou výpočetní logiku.
 */
export function SimulationPanel({
  isDark,
  windowDims,
  windowErrors,
  containsApproximate,
  values,
  errors,
  simulationState,
  onUpdateWindowDims,
  onToggleApproximate,
  onUpdateValues,
  onRun,
  onCancel,
  onRequestDxfImport,
}: SimulationPanelProps) {
  const borderCls = isDark ? 'border-[#2c3442]' : 'border-slate-300';
  const mutedCls = isDark ? 'text-slate-400' : 'text-slate-600';
  const inputCls = `w-full rounded border px-2 py-1 text-xs font-mono tabular-nums focus:outline-none focus:ring-1 focus:ring-blue-500 ${
    isDark
      ? 'border-[#334054] bg-[#141922] text-slate-100'
      : 'border-slate-300 bg-white text-slate-900'
  }`;
  const errCls = `mt-0.5 text-[10px] ${isDark ? 'text-rose-400' : 'text-rose-700'}`;

  const isRunning = simulationState.status === 'running';
  const result = simulationState.result;

  const parseNum = (raw: string): number => (raw.trim() === '' ? Number.NaN : Number(raw));

  return (
    <div
      data-testid="simulation-panel"
      className="flex h-full min-h-0 flex-col overflow-y-auto text-xs"
    >
      {/* Hlavička a stav */}
      <div className={`flex items-center justify-between border-b px-3 py-2 ${borderCls}`}>
        <span className="font-semibold">Statická simulace</span>
        <StatusIndicator status={simulationState.status} isDark={isDark} />
      </div>

      {/* Upozornění na typ řešiče a approximate průřez */}
      <div className={`border-b px-3 py-2 text-[11px] leading-relaxed ${borderCls}`}>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className={mutedCls}>Analytický náhled (Euler–Bernoulli)</span>
          {containsApproximate && (
            <ApproximateBadge isDark={isDark} onImportDxf={onRequestDxfImport} />
          )}
        </div>
        <p className={`mt-1 text-[10px] ${mutedCls}`}>
          Skutečný FEM řešič (Gmsh/CalculiX) je zatím pouze serverový kontrakt.
        </p>
      </div>

      {/* Rám okna (rychlá editace pro testování zastarání výsledků) */}
      <section className={`space-y-2 border-b px-3 py-2.5 ${borderCls}`}>
        <h3 className="font-semibold">Parametry okna</h3>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Šířka (mm)</span>
            <input
              type="number"
              aria-label="Šířka okna v mm"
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
              aria-label="Výška okna v mm"
              value={windowDims.heightMm}
              onChange={(e) => onUpdateWindowDims({ heightMm: parseNum(e.target.value) })}
              className={inputCls}
            />
            {windowErrors.heightMm && <p className={errCls}>{windowErrors.heightMm}</p>}
          </label>
        </div>

        <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px]">
          <input
            type="checkbox"
            checked={containsApproximate}
            onChange={(e) => onToggleApproximate(e.target.checked)}
            className="accent-amber-500"
          />
          <span>Obsahuje náhradní (approximate) průřez</span>
        </label>
      </section>

      {/* Materiál */}
      <section className={`space-y-2 border-b px-3 py-2.5 ${borderCls}`}>
        <h3 className="font-semibold">Materiál</h3>
        <label className="block">
          <span className={`text-[10px] ${mutedCls}`}>Výběr materiálu</span>
          <select
            aria-label="Materiál pro simulaci"
            value={values.materialId}
            onChange={(e) =>
              onUpdateValues({
                materialId: e.target.value as SimulationInputValues['materialId'],
              })
            }
            className={inputCls}
          >
            {SIMULATION_MATERIALS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} (E={m.youngModulusGpa} GPa, ρ={m.densityKgM3} kg/m³)
              </option>
            ))}
          </select>
          {errors.materialId && <p className={errCls}>{errors.materialId}</p>}
        </label>
      </section>

      {/* Okrajové podmínky */}
      <section className={`space-y-2 border-b px-3 py-2.5 ${borderCls}`}>
        <h3 className="font-semibold">Okrajové podmínky</h3>

        <label className="block">
          <span className={`text-[10px] ${mutedCls}`}>Uložení na plochu (ref)</span>
          <input
            type="text"
            aria-label="Uložení na plochu"
            value={values.fixedSupportRef}
            onChange={(e) => onUpdateValues({ fixedSupportRef: e.target.value })}
            className={inputCls}
          />
          {errors.fixedSupportRef && <p className={errCls}>{errors.fixedSupportRef}</p>}
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Tlak větru (Pa)</span>
            <input
              type="number"
              aria-label="Tlak větru v Pa"
              value={values.windPressurePa}
              onChange={(e) => onUpdateValues({ windPressurePa: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.windPressurePa && <p className={errCls}>{errors.windPressurePa}</p>}
          </label>
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Bodová síla (N)</span>
            <input
              type="number"
              aria-label="Bodová síla v N"
              value={values.pointForceN}
              onChange={(e) => onUpdateValues({ pointForceN: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.pointForceN && <p className={errCls}>{errors.pointForceN}</p>}
          </label>
        </div>

        <div>
          <span className={`text-[10px] ${mutedCls}`}>Směr tlaku větru (nx, ny, nz)</span>
          <div className="mt-0.5 grid grid-cols-3 gap-1.5">
            <input
              type="number"
              step="0.1"
              aria-label="Směr větru X"
              value={values.windDirX}
              onChange={(e) => onUpdateValues({ windDirX: parseNum(e.target.value) })}
              className={inputCls}
            />
            <input
              type="number"
              step="0.1"
              aria-label="Směr větru Y"
              value={values.windDirY}
              onChange={(e) => onUpdateValues({ windDirY: parseNum(e.target.value) })}
              className={inputCls}
            />
            <input
              type="number"
              step="0.1"
              aria-label="Směr větru Z"
              value={values.windDirZ}
              onChange={(e) => onUpdateValues({ windDirZ: parseNum(e.target.value) })}
              className={inputCls}
            />
          </div>
          {errors.windDirZ && <p className={errCls}>{errors.windDirZ}</p>}
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-[11px]">
          <input
            type="checkbox"
            checked={values.gravityEnabled}
            onChange={(e) => onUpdateValues({ gravityEnabled: e.target.checked })}
            className="accent-blue-500"
          />
          <span>Zahrnout gravitaci (9,81 m/s²)</span>
        </label>
      </section>

      {/* Parametry sítě */}
      <section className={`space-y-2 border-b px-3 py-2.5 ${borderCls}`}>
        <h3 className="font-semibold">Parametry sítě</h3>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Velikost prvku (mm)</span>
            <input
              type="number"
              aria-label="Velikost prvku sítě v mm"
              value={values.meshElementSizeMm}
              onChange={(e) => onUpdateValues({ meshElementSizeMm: parseNum(e.target.value) })}
              className={inputCls}
            />
            {errors.meshElementSizeMm && <p className={errCls}>{errors.meshElementSizeMm}</p>}
          </label>
          <label className="block">
            <span className={`text-[10px] ${mutedCls}`}>Řád prvku</span>
            <select
              aria-label="Řád prvku sítě"
              value={values.meshOrder}
              onChange={(e) =>
                onUpdateValues({
                  meshOrder: e.target.value as SimulationInputValues['meshOrder'],
                })
              }
              className={inputCls}
            >
              <option value="linear">Lineární</option>
              <option value="quadratic">Kvadratický</option>
            </select>
          </label>
        </div>
      </section>

      {/* Spuštění a průběh */}
      <section className={`space-y-2 border-b px-3 py-2.5 ${borderCls}`}>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isRunning}
            onClick={onRun}
            className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Spustit simulaci</span>
          </button>
          {isRunning && (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Zrušit simulaci"
              className={`flex cursor-pointer items-center gap-1 rounded border px-2.5 py-1.5 text-xs font-medium ${
                isDark
                  ? 'border-rose-500/60 text-rose-300 hover:bg-rose-500/15'
                  : 'border-rose-400 text-rose-700 hover:bg-rose-50'
              }`}
            >
              <Square className="h-3 w-3" aria-hidden="true" />
              <span>Zrušit</span>
            </button>
          )}
        </div>

        {(isRunning || simulationState.progress > 0) && (
          <div>
            <div className={`h-1.5 w-full overflow-hidden rounded-full ${isDark ? 'bg-slate-800' : 'bg-slate-200'}`}>
              <div
                className="h-full bg-blue-500 transition-[width] duration-100"
                style={{ width: `${simulationState.progress}%` }}
              />
            </div>
            <div className={`mt-1 flex justify-between text-[10px] ${mutedCls}`}>
              <span className="truncate">{simulationState.progressMessage}</span>
              <span className="font-mono tabular-nums">{simulationState.progress}%</span>
            </div>
          </div>
        )}

        {simulationState.error && (
          <p className={errCls} role="alert">
            {simulationState.error}
          </p>
        )}
      </section>

      {/* Výsledky */}
      {result && (
        <section className="space-y-2 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">Výsledky</h3>
            {result.classification === 'orientacni' && (
              <span
                data-testid="sim-orientacni-label"
                className={`text-[10px] font-semibold tracking-wide ${
                  isDark ? 'text-amber-300' : 'text-amber-700'
                }`}
              >
                ORIENTAČNÍ
              </span>
            )}
          </div>

          <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px]">
            <dt className={mutedCls}>Max. průhyb</dt>
            <dd className="text-right font-mono tabular-nums">{result.maxDisplacementMm.toFixed(3)} mm</dd>
            <dt className={mutedCls}>Max. napětí</dt>
            <dd className="text-right font-mono tabular-nums">{result.maxStressMpa.toFixed(2)} MPa</dd>
            <dt className={mutedCls}>Bezpečnost</dt>
            <dd className="text-right font-mono tabular-nums">
              {result.safetyFactor !== null ? result.safetyFactor.toFixed(2) : '—'}
            </dd>
            <dt className={mutedCls}>Uzly / prvky</dt>
            <dd className="text-right font-mono tabular-nums">
              {result.mesh.nodeCount} / {result.mesh.elementCount}
            </dd>
            <dt className={mutedCls}>Revize</dt>
            <dd className="text-right font-mono tabular-nums">
              #{simulationState.resultRevisionHash ?? '—'}
            </dd>
          </dl>

          <p className={`text-[10px] leading-relaxed ${mutedCls}`}>{result.notice}</p>
        </section>
      )}
    </div>
  );
}
