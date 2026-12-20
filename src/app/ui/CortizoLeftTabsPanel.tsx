import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FileSpreadsheet,
  History,
  Layers,
  ListChecks,
  Ruler,
  Scissors,
  Sliders,
} from 'lucide-react';
import {
  CORTIZO_ASSEMBLY_PRESETS,
  CORTIZO_GLASS_TYPES,
  CORTIZO_HANDLE_STYLES,
  CORTIZO_RAL_FINISHES,
  CORTIZO_SASH_LAYOUTS,
  exportBomToCsv,
  exportBomToJson,
  type CortizoAssemblyPreset,
  type CortizoHandleStyle,
  type CortizoKernelParameters,
  type CortizoKernelSnapshot,
  type CortizoMuntinGrid,
  type CortizoSashAction,
} from '../cortizoCadKernelEngine';
import {
  CORTIZO_EXTRACTOR_SYSTEM_INSTRUCTION,
  parseAndExtractCortizoParams,
  queryCortizoExtractorStrictJson,
} from '../cortizoStrictJsonEngine';
import type { CortizoProfileCatalogTemplate } from '../cortizoCatalogRegistry';
import type { CommandDispatcher } from '../sceneTransactionSystem';
import { CortizoCatalogPanel } from './CortizoCatalogPanel';
import { computeNzuSubsidyAndSavings } from '../cortizoNzuAndSpayd';

export type LeftSidebarTabId = 'params' | 'catalog' | 'bom' | 'history';

export interface CortizoLayerVisibility {
  readonly glass: boolean;
  readonly handles: boolean;
  readonly gaskets: boolean;
}

export interface CortizoLeftTabsPanelProps {
  readonly isDark: boolean;
  readonly activeTab: LeftSidebarTabId;
  readonly onTabChange: (tab: LeftSidebarTabId) => void;
  readonly dispatcher: CommandDispatcher;
  readonly kernelSnapshot: CortizoKernelSnapshot | null;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly systemCode: string;
  readonly glazingThicknessMm: number;
  readonly layerVisibility: CortizoLayerVisibility;
  readonly showDimensions3D: boolean;
  readonly sectionAxis: 'off' | 'x' | 'y' | 'z';
  readonly sectionRatio: number;
  readonly onToggleDimensions3D: () => void;
  readonly onChangeSectionCut: (axis: 'off' | 'x' | 'y' | 'z', ratio: number) => void;
  readonly onOpenTechnicalDrawing: () => void;
  readonly orderCount: number;
  readonly onAddToOrder: () => void;
  readonly onOpenOrderQuote: (tab: 'orders' | 'quote' | 'cutting' | 'workshop' | 'dossier') => void;
  readonly onOpenVariantCompare: () => void;
  readonly onToggleLayer: (layer: keyof CortizoLayerVisibility) => void;
  readonly onUpdateKernelParams: (patch: Partial<CortizoKernelParameters>, labelCs?: string) => void;
  readonly onApplyPreset: (preset: CortizoAssemblyPreset) => void;
  readonly onInstallCatalogProfile: (template: CortizoProfileCatalogTemplate, bimBodyId?: string) => void;
  readonly onNotifyStatus: (message: string) => void;
  readonly documentTreeSlot: ReactNode;
}

const PROFILE_OPTIONS = [
  { value: 'COR 70', label: 'Cortizo COR 70 Evolution (70 mm)' },
  { value: 'COR 60', label: 'Cortizo COR 60 (60 mm)' },
  { value: 'COR 2000', label: 'Cortizo COR 2000 (45 mm)' },
  { value: 'COR Vision', label: 'Cortizo COR Vision (posuvný)' },
  { value: 'COR 4200', label: 'Cortizo COR 4200 Sliding' },
] as const;

function downloadTextFile(filename: string, content: string, mime: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function formatCzk(value: number): string {
  return `${Math.round(value).toLocaleString('cs-CZ')} Kč`;
}

export function CortizoLeftTabsPanel({
  isDark,
  activeTab,
  onTabChange,
  dispatcher,
  kernelSnapshot,
  widthMm,
  heightMm,
  systemCode,
  glazingThicknessMm,
  layerVisibility,
  showDimensions3D,
  sectionAxis,
  sectionRatio,
  onToggleDimensions3D,
  onChangeSectionCut,
  onOpenTechnicalDrawing,
  orderCount,
  onAddToOrder,
  onOpenOrderQuote,
  onOpenVariantCompare,
  onToggleLayer,
  onUpdateKernelParams,
  onApplyPreset,
  onInstallCatalogProfile,
  onNotifyStatus,
  documentTreeSlot,
}: CortizoLeftTabsPanelProps) {
  const [inspectQuery, setInspectQuery] = useState(systemCode || 'COR 70');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const extractorPreview = useMemo(() => {
    const rawJson = queryCortizoExtractorStrictJson(inspectQuery);
    const parsed = parseAndExtractCortizoParams(rawJson);
    let prettyJson = rawJson;
    try {
      prettyJson = JSON.stringify(JSON.parse(rawJson), null, 2);
    } catch {
      prettyJson = rawJson;
    }
    return { rawJson, prettyJson, parsed };
  }, [inspectQuery]);

  const cardBg = isDark
    ? 'border-[#334054] bg-[#161b23]'
    : 'border-slate-300 bg-white';
  const subBg = isDark
    ? 'border-[#2c3442] bg-[#11161e]'
    : 'border-slate-200 bg-slate-50';
  const borderLine = isDark ? 'border-[#2c3442]' : 'border-slate-300';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';

  const tabs: ReadonlyArray<{
    readonly id: LeftSidebarTabId;
    readonly label: string;
    readonly icon: typeof Sliders;
    readonly badge?: string;
  }> = [
    {
      id: 'params',
      label: 'Parametry',
      icon: Sliders,
      badge: kernelSnapshot && !kernelSnapshot.allTolerancesPassed ? '!' : undefined,
    },
    { id: 'catalog', label: 'Katalog', icon: BookOpen },
    {
      id: 'bom',
      label: 'Kusovník',
      icon: ListChecks,
      badge: kernelSnapshot ? String(kernelSnapshot.bom.length) : undefined,
    },
    {
      id: 'history',
      label: 'Historie',
      icon: History,
      badge: kernelSnapshot ? String(kernelSnapshot.history.length) : undefined,
    },
  ];

  const handleExportCsv = () => {
    if (!kernelSnapshot) return;
    const csv = exportBomToCsv(kernelSnapshot);
    downloadTextFile(
      `cortizo-${kernelSnapshot.hierarchy.hlavniRam.profileId}-rev${kernelSnapshot.revision}.csv`,
      `\uFEFF${csv}`,
      'text/csv;charset=utf-8',
    );
    onNotifyStatus(`Exportován kusovník, nářezový plán i cena do CSV (rev #${kernelSnapshot.revision}).`);
  };

  const handleExportJson = () => {
    if (!kernelSnapshot) return;
    const json = exportBomToJson(kernelSnapshot);
    downloadTextFile(
      `cortizo-${kernelSnapshot.hierarchy.hlavniRam.profileId}-rev${kernelSnapshot.revision}.json`,
      json,
      'application/json;charset=utf-8',
    );
    onNotifyStatus(`Exportován kusovník, nářezový plán i cena do JSON (rev #${kernelSnapshot.revision}).`);
  };

  const handleCopyPrompt = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(CORTIZO_EXTRACTOR_SYSTEM_INSTRUCTION);
    }
    setCopiedPrompt(true);
    onNotifyStatus('Systémová instrukce pro striktní JSON extraktor zkopírována.');
    window.setTimeout(() => setCopiedPrompt(false), 1800);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="tablist"
        aria-label="Sekce levého panelu"
        className={`grid grid-cols-4 border-b ${borderLine}`}
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`left-tab-${tab.id}`}
              onClick={() => onTabChange(tab.id)}
              className={`relative flex cursor-pointer flex-col items-center justify-center gap-0.5 border-b-2 px-1 py-1.5 text-[10px] font-medium transition-colors ${
                active
                  ? isDark
                    ? 'border-blue-400 bg-[#161b23] text-blue-300'
                    : 'border-blue-600 bg-white text-blue-700'
                  : `border-transparent ${mutedText} hover:text-current`
              }`}
            >
              <span className="flex items-center gap-1">
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {tab.badge && (
                  <span
                    className={`rounded px-1 font-mono text-[9px] leading-tight ${
                      tab.badge === '!'
                        ? 'bg-red-600 text-white'
                        : isDark
                          ? 'bg-slate-700 text-slate-200'
                          : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </span>
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2">
        {activeTab === 'params' && (
          <>
            {/* Šablonové sestavy a typy křídel */}
            <div className={`space-y-2 rounded border p-2.5 ${cardBg}`}>
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-[11px] font-semibold">Šablona sestavy</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={onAddToOrder}
                    className="cursor-pointer rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-emerald-500"
                    title="Přidat aktuální okno do zakázky"
                  >
                    + Zakázka
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenOrderQuote('quote')}
                    className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                      isDark
                        ? 'border-blue-500/40 text-blue-300 hover:bg-blue-600/20'
                        : 'border-blue-300 text-blue-700 hover:bg-blue-50'
                    }`}
                  >
                    Nabídka ({orderCount})
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1">
                {CORTIZO_ASSEMBLY_PRESETS.map((preset) => {
                  const selected = kernelSnapshot?.preset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`preset-${preset.id}`}
                      title={preset.descriptionCs}
                      onClick={() => {
                        onApplyPreset(preset.id);
                        setInspectQuery(preset.defaultProfile);
                      }}
                      className={`cursor-pointer rounded border px-1.5 py-1.5 text-left text-[10px] leading-tight transition-colors ${
                        selected
                          ? 'border-blue-500 bg-blue-600/20 font-semibold text-blue-300'
                          : isDark
                            ? 'border-[#2c3442] bg-[#12161d] text-slate-200 hover:bg-[#1e2633]'
                            : 'border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100'
                      }`}
                    >
                      {preset.labelCs}
                    </button>
                  );
                })}
              </div>

              <div className="pt-1">
                <div className={`mb-1 text-[10px] ${mutedText}`}>Uspořádání křídel</div>
                <div className="grid grid-cols-2 gap-1">
                  {CORTIZO_SASH_LAYOUTS.map((layout) => {
                    const active = kernelSnapshot?.sashLayout === layout.id;
                    return (
                      <button
                        key={layout.id}
                        type="button"
                        title={layout.descriptionCs}
                        onClick={() =>
                          onUpdateKernelParams(
                            { sashLayout: layout.id },
                            `Uspořádání: ${layout.labelCs}`,
                          )
                        }
                        className={`cursor-pointer rounded border px-1.5 py-1 text-[10px] transition-colors ${
                          active
                            ? 'border-sky-500 bg-sky-600/20 font-semibold text-sky-300'
                            : isDark
                              ? 'border-[#2c3442] bg-[#12161d] text-slate-300 hover:bg-[#1e2633]'
                              : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {layout.labelCs}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Povrchová úprava RAL / Elox & Sklo */}
            <div className={`space-y-2 rounded border p-2.5 ${cardBg}`}>
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span>Povrch (RAL / Elox / Dřevodekor)</span>
                <span className="font-mono text-[10px] opacity-75">
                  {kernelSnapshot?.profileFinish.code ?? 'E6/EV1'}
                </span>
              </div>
              <div className="text-[10px] opacity-70">Exteriér</div>
              <div className="flex flex-wrap gap-1.5">
                {CORTIZO_RAL_FINISHES.map((finish) => {
                  const selected = kernelSnapshot?.profileFinish.id === finish.id;
                  return (
                    <button
                      key={finish.id}
                      type="button"
                      title={`${finish.code} · ${finish.labelCs} (+${finish.surchargePct}%)`}
                      aria-label={`${finish.code} ${finish.labelCs}`}
                      onClick={() =>
                        onUpdateKernelParams(
                          {
                            profileFinishId: finish.id,
                            ...(kernelSnapshot && !kernelSnapshot.isBicolor
                              ? { profileFinishInteriorId: finish.id }
                              : {}),
                          },
                          `Povrch exteriér: ${finish.code} ${finish.labelCs}`,
                        )
                      }
                      className={`h-6 w-6 cursor-pointer rounded border-2 transition-transform hover:scale-110 ${
                        selected ? 'border-blue-400 ring-1 ring-blue-400' : 'border-slate-500/50'
                      }`}
                      style={{ backgroundColor: finish.colorHex }}
                    />
                  );
                })}
              </div>

              <div className="flex items-center justify-between pt-0.5 text-[10px]">
                <span className="flex items-center gap-1.5 opacity-80">
                  <span>Interiér (bicolor)</span>
                  {kernelSnapshot?.isBicolor && (
                    <span className="rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[9px] font-semibold text-amber-300">
                      Bicolor (+8%)
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (!kernelSnapshot) return;
                    onUpdateKernelParams(
                      { profileFinishInteriorId: kernelSnapshot.profileFinish.id },
                      'Interiér sjednocen s exteriérem',
                    );
                  }}
                  className={`cursor-pointer rounded border px-1.5 py-0.5 text-[9px] ${
                    isDark ? 'border-slate-600 hover:bg-slate-700' : 'border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  Stejný
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {CORTIZO_RAL_FINISHES.map((finish) => {
                  const selected = kernelSnapshot?.profileFinishInterior.id === finish.id;
                  return (
                    <button
                      key={`int-${finish.id}`}
                      type="button"
                      title={`Interiér: ${finish.code} · ${finish.labelCs}`}
                      aria-label={`Interiér ${finish.code} ${finish.labelCs}`}
                      onClick={() =>
                        onUpdateKernelParams(
                          { profileFinishInteriorId: finish.id },
                          `Povrch interiér: ${finish.code} ${finish.labelCs}`,
                        )
                      }
                      className={`h-5 w-5 cursor-pointer rounded border-2 transition-transform hover:scale-110 ${
                        selected ? 'border-amber-400 ring-1 ring-amber-400' : 'border-slate-500/40'
                      }`}
                      style={{ backgroundColor: finish.colorHex }}
                    />
                  );
                })}
              </div>

              <label className="block space-y-1 text-[11px]">
                <span className={mutedText}>Typ zasklení</span>
                <select
                  value={kernelSnapshot?.glassType.id ?? 'clear-low-e'}
                  onChange={(e) =>
                    onUpdateKernelParams(
                      { glassTypeId: e.target.value },
                      'Změna typu zasklení',
                    )
                  }
                  className={`w-full cursor-pointer rounded border px-2 py-1 text-[11px] ${
                    isDark
                      ? 'border-[#3a475c] bg-[#12161d] text-slate-100'
                      : 'border-slate-300 bg-white text-slate-900'
                  }`}
                >
                  {CORTIZO_GLASS_TYPES.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.labelCs} (Ug {g.ugWPerM2K} · {g.pricePerM2Czk} Kč/m²)
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Energetický štítek EN ISO 10077-1 */}
            {kernelSnapshot && (
              <div className={`space-y-1.5 rounded border p-2.5 ${cardBg}`}>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold">Energetický štítek</span>
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                      kernelSnapshot.thermalPhysics.energyClass === 'A+' ||
                      kernelSnapshot.thermalPhysics.energyClass === 'A'
                        ? 'bg-emerald-600 text-white'
                        : kernelSnapshot.thermalPhysics.energyClass === 'B'
                          ? 'bg-lime-600 text-white'
                          : kernelSnapshot.thermalPhysics.energyClass === 'C'
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-rose-600 text-white'
                    }`}
                  >
                    Třída {kernelSnapshot.thermalPhysics.energyClass}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 text-center font-mono text-[10px]">
                  <div className={`rounded border p-1 ${subBg}`}>
                    <div className={`text-[9px] ${mutedText}`}>Uw (W/m²K)</div>
                    <div className="font-bold text-emerald-400">
                      {kernelSnapshot.thermalPhysics.uwWPerM2K.toFixed(2)}
                    </div>
                  </div>
                  <div className={`rounded border p-1 ${subBg}`}>
                    <div className={`text-[9px] ${mutedText}`}>Akustika</div>
                    <div className="font-bold">{kernelSnapshot.thermalPhysics.acousticRwDb} dB</div>
                  </div>
                  <div className={`rounded border p-1 ${subBg}`}>
                    <div className={`text-[9px] ${mutedText}`}>Vítr</div>
                    <div className="font-bold">{kernelSnapshot.thermalPhysics.windLoadClass}</div>
                  </div>
                </div>
                <div className={`flex justify-between font-mono text-[9px] ${mutedText}`}>
                  <span>Uf {kernelSnapshot.thermalPhysics.ufWPerM2K}</span>
                  <span>Ug {kernelSnapshot.thermalPhysics.ugWPerM2K}</span>
                  <span>Ψg {kernelSnapshot.thermalPhysics.psiGWPerMK}</span>
                  <span>{kernelSnapshot.thermalPhysics.tripleGlazing ? 'Trojsklo' : 'Dvojsklo'}</span>
                </div>
                {(() => {
                  const areaM2 =
                    (kernelSnapshot.hierarchy.hlavniRam.sirkaMm *
                      kernelSnapshot.hierarchy.hlavniRam.delkaMm) /
                    1_000_000;
                  const nzu = computeNzuSubsidyAndSavings({
                    areaM2,
                    uwWPerM2K: kernelSnapshot.thermalPhysics.uwWPerM2K,
                    program: 'light',
                  });
                  return (
                    <div
                      className={`flex items-center justify-between rounded border px-2 py-1 text-[10px] ${
                        nzu.eligible
                          ? isDark
                            ? 'border-emerald-500/40 bg-emerald-600/15 text-emerald-300'
                            : 'border-emerald-400 bg-emerald-50 text-emerald-800'
                          : isDark
                            ? 'border-amber-500/35 bg-amber-600/10 text-amber-300'
                            : 'border-amber-300 bg-amber-50 text-amber-800'
                      }`}
                    >
                      <span>{nzu.eligible ? 'NZÚ splňuje (≤ 0,90)' : 'NZÚ nad limitem 0,90'}</span>
                      <span className="font-mono font-semibold">
                        {nzu.eligible ? `~${formatCzk(nzu.supportCzk)}` : '—'}
                      </span>
                    </div>
                  );
                })()}
                <button
                  type="button"
                  onClick={onOpenVariantCompare}
                  className={`mt-1 w-full cursor-pointer rounded border px-2 py-1 text-[10px] font-medium ${
                    isDark
                      ? 'border-blue-500/40 bg-blue-600/15 text-blue-300 hover:bg-blue-600/25'
                      : 'border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100'
                  }`}
                >
                  Porovnat A / B (cena & Uw)
                </button>
              </div>
            )}

            {/* Otevírání křídel, kliky, okapnice, stavební otvor a venkovní žaluzie */}
            {kernelSnapshot && (
              <div className={`space-y-2 rounded border p-2.5 ${cardBg}`}>
                <div className="text-[11px] font-semibold">Otevírání křídel a detaily</div>
                <div className="grid grid-cols-4 gap-1">
                  {(kernelSnapshot.hierarchy.hlavniRam.slidingTrack
                    ? ([
                        { id: 'closed', label: 'Zavřeno' },
                        { id: 'slide', label: 'Posunout' },
                      ] as const)
                    : ([
                        { id: 'closed', label: 'Zavřeno' },
                        { id: 'open', label: 'Otevřít' },
                        { id: 'tilt', label: 'Sklopit' },
                        { id: 'micro', label: 'Mikro' },
                      ] as const)
                  ).map((act) => {
                    const active = kernelSnapshot.sashAction === act.id;
                    return (
                      <button
                        key={act.id}
                        type="button"
                        onClick={() =>
                          onUpdateKernelParams(
                            { sashAction: act.id as CortizoSashAction },
                            `Poloha křídla: ${act.label}`,
                          )
                        }
                        className={`cursor-pointer rounded border px-1 py-1 text-[10px] font-medium transition-colors ${
                          active
                            ? 'border-blue-500 bg-blue-600 text-white'
                            : isDark
                              ? 'border-[#2c3442] bg-[#12161d] text-slate-300 hover:bg-[#1e2633]'
                              : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {act.label}
                      </button>
                    );
                  })}
                </div>

                <label className="block space-y-1 text-[11px]">
                  <span className={mutedText}>Typ kliky / madla</span>
                  <select
                    value={kernelSnapshot.hierarchy.hlavniRam.handleStyle}
                    onChange={(e) =>
                      onUpdateKernelParams(
                        { handleStyle: e.target.value as CortizoHandleStyle },
                        'Změna typu kliky',
                      )
                    }
                    className={`w-full cursor-pointer rounded border px-2 py-1 text-[11px] ${
                      isDark
                        ? 'border-[#3a475c] bg-[#12161d] text-slate-100'
                        : 'border-slate-300 bg-white text-slate-900'
                    }`}
                  >
                    {CORTIZO_HANDLE_STYLES.map((hs) => (
                      <option key={hs.id} value={hs.id}>
                        {hs.labelCs}{hs.surchargeCzk > 0 ? ` (+${hs.surchargeCzk} Kč)` : ''}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-3 gap-1 text-[10px]">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateKernelParams(
                        { showWallOpening: !kernelSnapshot.hierarchy.hlavniRam.showWallOpening },
                        'Přepnut stavební otvor s parapetem',
                      )
                    }
                    className={`cursor-pointer rounded border px-1 py-1 font-medium ${
                      kernelSnapshot.hierarchy.hlavniRam.showWallOpening
                        ? 'border-amber-500/60 bg-amber-600/20 text-amber-300'
                        : isDark
                          ? 'border-[#2c3442] text-slate-400'
                          : 'border-slate-300 text-slate-600'
                    }`}
                  >
                    Otvor & kotvy
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateKernelParams(
                        { includeDripCap: !kernelSnapshot.hierarchy.hlavniRam.includeDripCap },
                        'Přepnuta okapnice',
                      )
                    }
                    className={`cursor-pointer rounded border px-1 py-1 font-medium ${
                      kernelSnapshot.hierarchy.hlavniRam.includeDripCap
                        ? 'border-sky-500/60 bg-sky-600/20 text-sky-300'
                        : isDark
                          ? 'border-[#2c3442] text-slate-400'
                          : 'border-slate-300 text-slate-600'
                    }`}
                  >
                    Okapnice
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateKernelParams(
                        { showVenetianBlind: !kernelSnapshot.hierarchy.hlavniRam.showVenetianBlind },
                        'Přepnuty venkovní žaluzie',
                      )
                    }
                    className={`cursor-pointer rounded border px-1 py-1 font-medium ${
                      kernelSnapshot.hierarchy.hlavniRam.showVenetianBlind
                        ? 'border-violet-500/60 bg-violet-600/20 text-violet-300'
                        : isDark
                          ? 'border-[#2c3442] text-slate-400'
                          : 'border-slate-300 text-slate-600'
                    }`}
                  >
                    Žaluzie
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateKernelParams(
                        { includeInsectScreen: !kernelSnapshot.hierarchy.hlavniRam.includeInsectScreen },
                        'Přepnuta síť proti hmyzu',
                      )
                    }
                    className={`col-span-3 cursor-pointer rounded border px-2 py-1 font-medium ${
                      kernelSnapshot.hierarchy.hlavniRam.includeInsectScreen
                        ? 'border-emerald-500/60 bg-emerald-600/20 text-emerald-300'
                        : isDark
                          ? 'border-[#2c3442] text-slate-400'
                          : 'border-slate-300 text-slate-600'
                    }`}
                  >
                    Síť proti hmyzu (exteriér)
                  </button>
                </div>

                <label className="block space-y-1 text-[11px]">
                  <span className={mutedText}>Meziskelní příčky</span>
                  <select
                    value={kernelSnapshot.hierarchy.hlavniRam.muntinBarsGrid}
                    onChange={(e) =>
                      onUpdateKernelParams(
                        { muntinBarsGrid: e.target.value as CortizoMuntinGrid },
                        'Změna meziskelních příček',
                      )
                    }
                    className={`w-full cursor-pointer rounded border px-2 py-1 text-[11px] ${
                      isDark
                        ? 'border-[#3a475c] bg-[#12161d] text-slate-100'
                        : 'border-slate-300 bg-white text-slate-900'
                    }`}
                  >
                    <option value="none">Bez příček</option>
                    <option value="1x1">Kříž 1×1 (1 svislá, 1 vodorovná)</option>
                    <option value="2x1">Mříž 2×1 (1 svislá, 2 vodorovné)</option>
                    <option value="2x2">Mříž 2×2 (2 svislé, 2 vodorovné)</option>
                  </select>
                </label>

                {kernelSnapshot.hierarchy.hlavniRam.showVenetianBlind && (
                  <div className="space-y-1 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className={mutedText}>Spuštění žaluzií</span>
                      <span className="font-mono tabular-nums">
                        {kernelSnapshot.hierarchy.hlavniRam.blindLoweringPct}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={kernelSnapshot.hierarchy.hlavniRam.blindLoweringPct}
                      onChange={(e) =>
                        onUpdateKernelParams(
                          { blindLoweringPct: Number(e.target.value) },
                          `Spuštění žaluzií (${e.target.value}%)`,
                        )
                      }
                      className="w-full cursor-pointer accent-violet-500"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Profil a rozměrové posuvníky */}
            <div className={`space-y-2.5 rounded border p-2.5 ${cardBg}`}>
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-blue-400">Rozměry a profil</span>
                <span
                  className={`font-mono text-[10px] ${
                    kernelSnapshot?.allTolerancesPassed !== false
                      ? 'text-emerald-400'
                      : 'text-red-400'
                  }`}
                >
                  {kernelSnapshot?.allTolerancesPassed !== false ? 'OK' : 'TOLERANCE'}
                </span>
              </div>

              <label className="block space-y-1 text-[11px]">
                <span className={mutedText}>Systém profilu Cortizo</span>
                <select
                  value={kernelSnapshot?.hierarchy.hlavniRam.profileId ?? systemCode}
                  onChange={(e) => {
                    const next = e.target.value;
                    setInspectQuery(next);
                    onUpdateKernelParams({ profileQuery: next }, `Přepnutí profilu na ${next}`);
                  }}
                  className={`w-full cursor-pointer rounded border px-2 py-1 text-[11px] font-medium ${
                    isDark
                      ? 'border-[#3a475c] bg-[#12161d] text-slate-100'
                      : 'border-slate-300 bg-white text-slate-900'
                  }`}
                >
                  {PROFILE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className={mutedText}>Šířka rámu</span>
                  <span className="font-mono tabular-nums">{widthMm} mm</span>
                </div>
                <input
                  type="range"
                  min={600}
                  max={3800}
                  step={10}
                  value={widthMm}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onUpdateKernelParams({ sirkaMm: val }, `Živá změna šířky (${val} mm)`);
                  }}
                  className="w-full cursor-pointer accent-blue-500"
                />
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className={mutedText}>Výška rámu</span>
                  <span className="font-mono tabular-nums">{heightMm} mm</span>
                </div>
                <input
                  type="range"
                  min={800}
                  max={3000}
                  step={10}
                  value={heightMm}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onUpdateKernelParams({ delkaMm: val }, `Živá změna výšky (${val} mm)`);
                  }}
                  className="w-full cursor-pointer accent-blue-500"
                />
              </div>

              {kernelSnapshot?.hierarchy.hlavniRam.includeFanlight && (
                <div className="space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span className={mutedText}>Výška nadsvětlíku</span>
                    <span className="font-mono tabular-nums">
                      {kernelSnapshot.hierarchy.hlavniRam.fanlightHeightMm} mm
                    </span>
                  </div>
                  <input
                    type="range"
                    min={280}
                    max={900}
                    step={10}
                    value={kernelSnapshot.hierarchy.hlavniRam.fanlightHeightMm}
                    onChange={(e) =>
                      onUpdateKernelParams(
                        { fanlightHeightMm: Number(e.target.value) },
                        `Výška nadsvětlíku (${e.target.value} mm)`,
                      )
                    }
                    className="w-full cursor-pointer accent-sky-500"
                  />
                </div>
              )}

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className={mutedText}>Tloušťka stěny profilu</span>
                  <span
                    className={`font-mono tabular-nums ${
                      (kernelSnapshot?.hierarchy.hlavniRam.tloustkaStenyMm ?? 2.2) < 1.8
                        ? 'font-semibold text-red-400'
                        : ''
                    }`}
                  >
                    {(kernelSnapshot?.hierarchy.hlavniRam.tloustkaStenyMm ?? 2.2).toFixed(1)} mm
                  </span>
                </div>
                <input
                  type="range"
                  min={1.2}
                  max={3.5}
                  step={0.1}
                  value={kernelSnapshot?.hierarchy.hlavniRam.tloustkaStenyMm ?? 2.2}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onUpdateKernelParams(
                      { tloustkaStenyMm: val },
                      `Změna tloušťky stěny (${val.toFixed(1)} mm)`,
                    );
                  }}
                  className="w-full cursor-pointer accent-amber-500"
                />
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className={mutedText}>Tloušťka zasklení</span>
                  <span
                    className={`font-mono tabular-nums ${
                      kernelSnapshot?.tolerances.some((t) => t.id === 'tol-glazing-max' && !t.passed)
                        ? 'font-semibold text-red-400'
                        : ''
                    }`}
                  >
                    {glazingThicknessMm} mm
                  </span>
                </div>
                <input
                  type="range"
                  min={16}
                  max={64}
                  step={2}
                  value={glazingThicknessMm}
                  onChange={(e) =>
                    onUpdateKernelParams(
                      { glazingThicknessMm: Number(e.target.value) },
                      `Změna zasklení (${e.target.value} mm)`,
                    )
                  }
                  className="w-full cursor-pointer accent-cyan-500"
                />
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className={mutedText}>Posuv křídla</span>
                  <span className="font-mono tabular-nums">
                    {kernelSnapshot?.hierarchy.kridlo.posuvMm ?? 0} mm
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(100, kernelSnapshot?.hierarchy.kridlo.maxPosuvMm ?? 500)}
                  step={5}
                  value={kernelSnapshot?.hierarchy.kridlo.posuvMm ?? 0}
                  onChange={(e) =>
                    onUpdateKernelParams(
                      { posuvKridlaMm: Number(e.target.value) },
                      `Kinematický posuv křídla (${e.target.value} mm)`,
                    )
                  }
                  className="w-full cursor-pointer accent-emerald-500"
                />
              </div>
            </div>

            {/* Rozpad sestavy, 3D řezací rovina, živé kóty a vrstvy */}
            <div className={`space-y-2 rounded border p-2.5 ${cardBg}`}>
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span className="flex items-center gap-1">
                  <Layers className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                  Rozpad, řez a kóty ve 3D
                </span>
                <button
                  type="button"
                  onClick={onToggleDimensions3D}
                  className={`flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${
                    showDimensions3D
                      ? 'border-sky-500/50 bg-sky-600/20 text-sky-300'
                      : isDark
                        ? 'border-[#2c3442] text-slate-400'
                        : 'border-slate-300 text-slate-600'
                  }`}
                >
                  <Ruler className="h-3 w-3" aria-hidden="true" />
                  <span>Kóty</span>
                </button>
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className={mutedText}>Rozpad sestavy (Exploded)</span>
                  <span className="font-mono tabular-nums">
                    {Math.round((kernelSnapshot?.explodedFactor ?? 0) * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={kernelSnapshot?.explodedFactor ?? 0}
                  onChange={(e) =>
                    onUpdateKernelParams(
                      { explodedFactor: Number(e.target.value) },
                      `Rozpad sestavy (${Math.round(Number(e.target.value) * 100)}%)`,
                    )
                  }
                  className="w-full cursor-pointer accent-violet-500"
                />
              </div>

              <div className="space-y-1">
                <div className={`flex items-center gap-1 text-[10px] ${mutedText}`}>
                  <Scissors className="h-3 w-3" aria-hidden="true" />
                  <span>3D řezací rovina</span>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {(['off', 'x', 'y', 'z'] as const).map((axis) => (
                    <button
                      key={axis}
                      type="button"
                      onClick={() => onChangeSectionCut(axis, sectionRatio)}
                      className={`cursor-pointer rounded border py-0.5 font-mono text-[10px] uppercase ${
                        sectionAxis === axis
                          ? 'border-sky-500 bg-sky-600 text-white'
                          : isDark
                            ? 'border-[#2c3442] bg-[#12161d] text-slate-300'
                            : 'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {axis === 'off' ? 'Vyp' : axis}
                    </button>
                  ))}
                </div>
                {sectionAxis !== 'off' && (
                  <input
                    type="range"
                    min={0.05}
                    max={0.95}
                    step={0.02}
                    value={sectionRatio}
                    onChange={(e) => onChangeSectionCut(sectionAxis, Number(e.target.value))}
                    className="w-full cursor-pointer accent-sky-500"
                  />
                )}
              </div>

              <div className="grid grid-cols-3 gap-1 pt-0.5">
                {(
                  [
                    { key: 'glass', label: 'Sklo' },
                    { key: 'handles', label: 'Kliky' },
                    { key: 'gaskets', label: 'Těsnění' },
                  ] as const
                ).map((layer) => {
                  const visible = layerVisibility[layer.key];
                  return (
                    <button
                      key={layer.key}
                      type="button"
                      onClick={() => onToggleLayer(layer.key)}
                      className={`flex cursor-pointer items-center justify-center gap-1 rounded border px-1.5 py-1 text-[10px] font-medium ${
                        visible
                          ? isDark
                            ? 'border-emerald-500/40 bg-emerald-600/15 text-emerald-300'
                            : 'border-emerald-500/40 bg-emerald-50 text-emerald-800'
                          : isDark
                            ? 'border-[#2c3442] bg-[#12161d] text-slate-400'
                            : 'border-slate-200 bg-slate-100 text-slate-500'
                      }`}
                    >
                      {visible ? (
                        <Eye className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <EyeOff className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>{layer.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Validace tolerancí */}
            {kernelSnapshot && (
              <div className={`space-y-1.5 rounded border p-2.5 ${cardBg}`}>
                <div className="flex items-center justify-between text-[11px] font-semibold">
                  <span>Kontrola tolerancí</span>
                  {kernelSnapshot.allTolerancesPassed ? (
                    <span className="flex items-center gap-1 text-[10px] text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      Bez kolizí
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-[10px] text-red-400">
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      Zvýrazněno ve 3D
                    </span>
                  )}
                </div>
                <ul className="space-y-1 text-[10px]">
                  {kernelSnapshot.tolerances.map((t) => (
                    <li
                      key={t.id}
                      className={`flex items-center justify-between rounded border px-2 py-1 ${
                        t.passed
                          ? subBg
                          : isDark
                            ? 'border-red-500/50 bg-red-950/40 text-red-200'
                            : 'border-red-300 bg-red-50 text-red-800'
                      }`}
                    >
                      <span className="truncate pr-1">{t.labelCs}</span>
                      <span className="shrink-0 font-mono tabular-nums">
                        {t.measured} / {t.limit} {t.unit}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Nosnost pantů a statika profilu */}
            {kernelSnapshot && (
              <div className={`space-y-1.5 rounded border p-2.5 ${cardBg}`}>
                <div className="flex items-center justify-between text-[11px] font-semibold">
                  <span>Nosnost pantů a statika</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-bold ${
                      kernelSnapshot.structuralCheck.status === 'ok'
                        ? 'bg-emerald-600/20 text-emerald-400'
                        : kernelSnapshot.structuralCheck.status === 'warning'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-red-600/25 text-red-300'
                    }`}
                  >
                    {kernelSnapshot.structuralCheck.status === 'ok'
                      ? 'V NORMĚ'
                      : kernelSnapshot.structuralCheck.status === 'warning'
                        ? 'POZOR'
                        : 'PŘETÍŽENO'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 text-center font-mono text-[10px]">
                  <div className={`rounded border p-1 ${subBg}`}>
                    <div className={`text-[9px] ${mutedText}`}>Křídlo / max</div>
                    <div className="font-bold">
                      {kernelSnapshot.structuralCheck.sashWeightKg}/{kernelSnapshot.structuralCheck.maxHingeLoadKg} kg
                    </div>
                  </div>
                  <div className={`rounded border p-1 ${subBg}`}>
                    <div className={`text-[9px] ${mutedText}`}>Panty</div>
                    <div className="font-bold">{kernelSnapshot.structuralCheck.recommendedHinges} ks</div>
                  </div>
                  <div className={`rounded border p-1 ${subBg}`}>
                    <div className={`text-[9px] ${mutedText}`}>Průhyb</div>
                    <div className="font-bold">L/{kernelSnapshot.structuralCheck.windDeflectionRatio}</div>
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded bg-slate-500/25">
                  <div
                    className={`h-full transition-all ${
                      kernelSnapshot.structuralCheck.status === 'ok'
                        ? 'bg-emerald-500'
                        : kernelSnapshot.structuralCheck.status === 'warning'
                          ? 'bg-amber-500'
                          : 'bg-red-500'
                    }`}
                    style={{ width: `${Math.min(100, kernelSnapshot.structuralCheck.loadUtilizationPct)}%` }}
                  />
                </div>
                <p className={`text-[10px] leading-snug ${mutedText}`}>
                  {kernelSnapshot.structuralCheck.recommendationCs}
                </p>
              </div>
            )}
          </>
        )}

        {activeTab === 'catalog' && (
          <>
            <CortizoCatalogPanel
              isDark={isDark}
              dispatcher={dispatcher}
              defaultLengthMm={widthMm}
              onInstallProfile={onInstallCatalogProfile}
            />

            <div className={`space-y-2 rounded border p-2.5 ${cardBg}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                  <FileJson className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                  <span>JSON extraktor katalogu</span>
                </div>
                <button
                  type="button"
                  onClick={handleCopyPrompt}
                  className={`flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${
                    isDark
                      ? 'border-[#3a475c] hover:bg-slate-700/60'
                      : 'border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {copiedPrompt ? (
                    <ClipboardCheck className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{copiedPrompt ? 'Zkopírováno' : 'Instrukce'}</span>
                </button>
              </div>

              <select
                aria-label="Profil pro JSON inspekci"
                value={inspectQuery}
                onChange={(e) => setInspectQuery(e.target.value)}
                className={`w-full cursor-pointer rounded border px-2 py-1 text-[11px] ${
                  isDark
                    ? 'border-[#3a475c] bg-[#12161d] text-slate-100'
                    : 'border-slate-300 bg-white text-slate-900'
                }`}
              >
                <option value="COR 70">COR 70 Evolution</option>
                <option value="COR 60">COR 60</option>
                <option value="COR 2000">COR 2000</option>
                <option value="COR Vision">COR Vision</option>
                <option value="COR 4200">COR 4200 Sliding</option>
              </select>

              {extractorPreview.parsed.ok ? (
                <div className={`grid grid-cols-2 gap-1 rounded border p-2 font-mono text-[10px] tabular-nums ${subBg}`}>
                  <span>Rám: {extractorPreview.parsed.cadParams.frameDepthMm} mm</span>
                  <span>Křídlo: {extractorPreview.parsed.cadParams.sashDepthMm} mm</span>
                  <span>Uf: {extractorPreview.parsed.cadParams.ufWPerM2K} W/m²K</span>
                  <span>Max sklo: {extractorPreview.parsed.cadParams.glazingMaxThicknessMm} mm</span>
                </div>
              ) : (
                <div className="rounded border border-red-500/40 bg-red-950/30 p-2 text-[10px] text-red-300">
                  Chyba validace: {extractorPreview.parsed.error_code}
                </div>
              )}

              <pre
                data-testid="catalog-json-preview"
                className={`max-h-48 overflow-auto rounded border p-2 font-mono text-[10px] leading-relaxed ${subBg}`}
              >
                {extractorPreview.prettyJson}
              </pre>
            </div>
          </>
        )}

        {activeTab === 'bom' && kernelSnapshot && (
          <>
            {/* Cenová kalkulace */}
            <div className={`space-y-2 rounded border p-2.5 ${cardBg}`}>
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span>Cenová kalkulace</span>
                <button
                  type="button"
                  onClick={onOpenTechnicalDrawing}
                  className="cursor-pointer rounded border border-blue-500/40 px-2 py-0.5 text-[10px] font-medium text-blue-400 hover:bg-blue-600/15"
                >
                  2D výkres & tisk
                </button>
              </div>
              <div className="space-y-1 font-mono text-[10px] tabular-nums">
                <div className="flex justify-between">
                  <span className={mutedText}>Hliníkové profily</span>
                  <span>{formatCzk(kernelSnapshot.priceBreakdown.profilesCzk)}</span>
                </div>
                <div className="flex justify-between">
                  <span className={mutedText}>Povrch {kernelSnapshot.profileFinish.code}</span>
                  <span>{formatCzk(kernelSnapshot.priceBreakdown.finishSurchargeCzk)}</span>
                </div>
                <div className="flex justify-between">
                  <span className={mutedText}>Zasklení ({kernelSnapshot.glassType.labelCs})</span>
                  <span>{formatCzk(kernelSnapshot.priceBreakdown.glazingCzk)}</span>
                </div>
                <div className="flex justify-between">
                  <span className={mutedText}>PTM, těsnění & kování</span>
                  <span>
                    {formatCzk(
                      kernelSnapshot.priceBreakdown.thermalAndGasketCzk +
                        kernelSnapshot.priceBreakdown.hardwareCzk,
                    )}
                  </span>
                </div>
                {kernelSnapshot.priceBreakdown.accessoriesCzk > 0 && (
                  <div className="flex justify-between">
                    <span className={mutedText}>Okapnice, parapet & žaluzie</span>
                    <span>{formatCzk(kernelSnapshot.priceBreakdown.accessoriesCzk)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className={mutedText}>Výroba a montáž</span>
                  <span>{formatCzk(kernelSnapshot.priceBreakdown.laborCzk)}</span>
                </div>
                <div className={`mt-1 flex justify-between border-t pt-1 text-xs font-semibold ${borderLine}`}>
                  <span>Celkem bez DPH</span>
                  <span>{formatCzk(kernelSnapshot.priceBreakdown.subtotalExVatCzk)}</span>
                </div>
                <div className="flex justify-between text-xs font-bold text-emerald-400">
                  <span>Celkem s DPH 21%</span>
                  <span>{formatCzk(kernelSnapshot.priceBreakdown.totalIncVatCzk)}</span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={onAddToOrder}
                  className="cursor-pointer rounded bg-emerald-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-emerald-500"
                >
                  + Přidat do zakázky
                </button>
                <button
                  type="button"
                  onClick={() => onOpenOrderQuote('workshop')}
                  className="cursor-pointer rounded border border-sky-500/40 px-2 py-1 text-[10px] font-medium text-sky-400 hover:bg-sky-600/15"
                >
                  Výrobní štítek
                </button>
              </div>
            </div>

            <div className={`space-y-2 rounded border p-2.5 ${cardBg}`}>
              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className={`rounded border p-1.5 ${subBg}`}>
                  <div className={`text-[9px] uppercase ${mutedText}`}>Hmotnost</div>
                  <div className="font-mono text-xs font-semibold tabular-nums text-emerald-400">
                    {kernelSnapshot.totalMassKg} kg
                  </div>
                </div>
                <div className={`rounded border p-1.5 ${subBg}`}>
                  <div className={`text-[9px] uppercase ${mutedText}`}>Tyče 6m</div>
                  <div className="font-mono text-xs font-semibold tabular-nums">
                    {kernelSnapshot.cuttingPlan.totalBars} ks
                  </div>
                </div>
                <div className={`rounded border p-1.5 ${subBg}`}>
                  <div className={`text-[9px] uppercase ${mutedText}`}>Odpad</div>
                  <div className="font-mono text-xs font-semibold tabular-nums">
                    {kernelSnapshot.cuttingPlan.wastePercent}%
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid="export-bom-csv"
                  onClick={handleExportCsv}
                  className="flex cursor-pointer items-center justify-center gap-1 rounded bg-emerald-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  data-testid="export-bom-json"
                  onClick={handleExportJson}
                  className="flex cursor-pointer items-center justify-center gap-1 rounded bg-blue-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-blue-500"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Export JSON</span>
                </button>
              </div>
            </div>

            <div className={`space-y-1.5 rounded border p-2.5 ${cardBg}`}>
              <div className="text-[11px] font-semibold">
                Kusovník ({kernelSnapshot.bom.length} položek)
              </div>
              <div className="space-y-1">
                {kernelSnapshot.bom.map((item) => (
                  <div key={item.code} className={`rounded border px-2 py-1.5 text-[10px] ${subBg}`}>
                    <div className="flex items-start justify-between gap-1">
                      <span className="font-medium leading-tight">{item.labelCs}</span>
                      <span className="shrink-0 font-mono tabular-nums text-emerald-400">
                        {item.massKg} kg
                      </span>
                    </div>
                    <div className={`mt-0.5 flex items-center justify-between font-mono text-[9px] ${mutedText}`}>
                      <span>{item.code}</span>
                      <span>
                        {item.quantity} {item.unit}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className={`space-y-2 rounded border p-2.5 ${cardBg}`}>
              <div className="text-[11px] font-semibold">
                Nářezový plán ({kernelSnapshot.cuttingPlan.stockLengthMm} mm tyče)
              </div>
              {kernelSnapshot.cuttingPlan.bars.map((bar) => {
                const usedPct = Math.min(100, Math.round((bar.usedMm / bar.stockLengthMm) * 100));
                return (
                  <div key={bar.barIndex} className={`space-y-1 rounded border p-2 text-[10px] ${subBg}`}>
                    <div className="flex items-center justify-between font-mono">
                      <span className="font-semibold">Tyč #{bar.barIndex}</span>
                      <span className={mutedText}>
                        {bar.usedMm} / {bar.stockLengthMm} mm ({usedPct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded bg-slate-500/25">
                      <div className="h-full bg-blue-500" style={{ width: `${usedPct}%` }} />
                    </div>
                    <ul className="space-y-0.5 font-mono text-[9px]">
                      {bar.cuts.map((c, idx) => (
                        <li key={`${c.code}-${idx}`} className="flex justify-between gap-1">
                          <span className="truncate">{c.labelCs}</span>
                          <span className="shrink-0 tabular-nums">
                            {c.lengthMm} mm ({c.leftAngleDeg}°/{c.rightAngleDeg}°)
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {activeTab === 'history' && (
          <>
            {kernelSnapshot && (
              <div className={`space-y-1.5 rounded border p-2.5 ${cardBg}`}>
                <div className="text-[11px] font-semibold">
                  Historie revizí ({kernelSnapshot.history.length})
                </div>
                <ul className="space-y-1">
                  {[...kernelSnapshot.history].reverse().map((entry) => (
                    <li key={entry.revision} className={`rounded border px-2 py-1.5 text-[10px] ${subBg}`}>
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-medium">
                          #{entry.revision} · {entry.labelCs}
                        </span>
                        <span
                          className={`shrink-0 font-mono text-[9px] ${
                            entry.tolerancesPassed ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {entry.tolerancesPassed ? 'OK' : 'WARN'}
                        </span>
                      </div>
                      <div className={`mt-0.5 font-mono text-[9px] tabular-nums ${mutedText}`}>
                        {entry.profileId} · {entry.sirkaMm}×{entry.delkaMm} mm · posuv {entry.posuvMm} mm
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className={`rounded border p-2.5 ${cardBg}`}>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider opacity-80">
                Struktura dokumentu
              </div>
              {documentTreeSlot}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
