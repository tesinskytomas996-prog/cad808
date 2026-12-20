import { useMemo, useState } from 'react';
import { ArrowRight, Scale, X } from 'lucide-react';
import {
  CortizoCadKernelEngine,
  type CortizoKernelParameters,
  type CortizoKernelSnapshot,
} from '../cortizoCadKernelEngine';

export interface VariantCompareModalProps {
  readonly isOpen: boolean;
  readonly isDark: boolean;
  readonly currentParams: CortizoKernelParameters;
  readonly currentSnapshot: CortizoKernelSnapshot | null;
  readonly onApplyParams: (params: Partial<CortizoKernelParameters>, labelCs: string) => void;
  readonly onClose: () => void;
}

function formatCzk(amount: number): string {
  return `${Math.round(amount).toLocaleString('cs-CZ')} Kč`;
}

function evalSnapshot(params: CortizoKernelParameters): CortizoKernelSnapshot {
  return new CortizoCadKernelEngine(params).getSnapshot();
}

export function VariantCompareModal({
  isOpen,
  isDark,
  currentParams,
  currentSnapshot,
  onApplyParams,
  onClose,
}: VariantCompareModalProps) {
  const [paramsA, setParamsA] = useState<CortizoKernelParameters>(() => ({ ...currentParams }));
  const [paramsB, setParamsB] = useState<CortizoKernelParameters>(() => ({
    ...currentParams,
    glazingThicknessMm: (currentParams.glazingThicknessMm ?? 28) >= 34 ? 28 : 42,
    profileQuery: currentParams.profileQuery === 'COR 60' ? 'COR 70' : currentParams.profileQuery,
  }));

  const snapA = useMemo(() => evalSnapshot(paramsA), [paramsA]);
  const snapB = useMemo(() => evalSnapshot(paramsB), [paramsB]);

  if (!isOpen) return null;

  const borderCls = isDark ? 'border-[#333f52]' : 'border-slate-300';
  const cardCls = isDark ? 'border-[#334054] bg-[#141922]' : 'border-slate-300 bg-slate-50';

  const priceDiffCzk = snapB.priceBreakdown.totalIncVatCzk - snapA.priceBreakdown.totalIncVatCzk;
  const uwDiff = snapB.thermalPhysics.uwWPerM2K - snapA.thermalPhysics.uwWPerM2K;
  const areaM2 = (snapA.hierarchy.hlavniRam.sirkaMm * snapA.hierarchy.hlavniRam.delkaMm) / 1_000_000;
  // Roční ztráta tepla cca 85 kKh/rok (CZ vytápěcí sezóna ~3500 denostupňů × 24 h)
  const annualKwhSaved = Math.round((snapA.thermalPhysics.uwWPerM2K - snapB.thermalPhysics.uwWPerM2K) * areaM2 * 84);
  const annualCzkSaved = Math.round(annualKwhSaved * 4.5);

  const loadPresetPair = (kind: 'double-triple' | 'cor60-cor70' | 'bicolor') => {
    const base = { ...currentParams };
    if (kind === 'double-triple') {
      setParamsA({ ...base, glazingThicknessMm: 24 });
      setParamsB({ ...base, glazingThicknessMm: 44 });
    } else if (kind === 'cor60-cor70') {
      setParamsA({ ...base, profileQuery: 'COR 60', glazingThicknessMm: 28 });
      setParamsB({ ...base, profileQuery: 'COR 70', glazingThicknessMm: 40 });
    } else {
      setParamsA({ ...base, profileFinishId: 'ral-9016', profileFinishInteriorId: 'ral-9016' });
      setParamsB({ ...base, profileFinishId: 'ral-7016', profileFinishInteriorId: 'wood-golden-oak' });
    }
  };

  const rows: Array<{
    readonly label: string;
    readonly a: string;
    readonly b: string;
    readonly highlight?: 'good' | 'warn';
  }> = [
    { label: 'Systém profilu', a: snapA.hierarchy.hlavniRam.profileId, b: snapB.hierarchy.hlavniRam.profileId },
    { label: 'Rozměr okna', a: `${snapA.hierarchy.hlavniRam.sirkaMm}×${snapA.hierarchy.hlavniRam.delkaMm} mm`, b: `${snapB.hierarchy.hlavniRam.sirkaMm}×${snapB.hierarchy.hlavniRam.delkaMm} mm` },
    { label: 'Zasklení', a: `${snapA.glassType.labelCs} (${snapA.hierarchy.hlavniRam.glazingThicknessMm} mm)`, b: `${snapB.glassType.labelCs} (${snapB.hierarchy.hlavniRam.glazingThicknessMm} mm)` },
    {
      label: 'Povrch (EXT / INT)',
      a: `${snapA.profileFinish.code} / ${snapA.profileFinishInterior.code}`,
      b: `${snapB.profileFinish.code} / ${snapB.profileFinishInterior.code}`,
    },
    {
      label: 'Prostup tepla Uw',
      a: `${snapA.thermalPhysics.uwWPerM2K.toFixed(2)} W/m²K (${snapA.thermalPhysics.energyClass})`,
      b: `${snapB.thermalPhysics.uwWPerM2K.toFixed(2)} W/m²K (${snapB.thermalPhysics.energyClass})`,
      highlight: uwDiff < 0 ? 'good' : uwDiff > 0 ? 'warn' : undefined,
    },
    { label: 'Akustický útlum Rw', a: `${snapA.thermalPhysics.acousticRwDb} dB`, b: `${snapB.thermalPhysics.acousticRwDb} dB` },
    {
      label: 'Hmotnost křídla / panty',
      a: `${snapA.structuralCheck.sashWeightKg} kg (${snapA.structuralCheck.loadUtilizationPct} %)`,
      b: `${snapB.structuralCheck.sashWeightKg} kg (${snapB.structuralCheck.loadUtilizationPct} %)`,
    },
    {
      label: 'Cena bez DPH',
      a: formatCzk(snapA.priceBreakdown.subtotalExVatCzk),
      b: formatCzk(snapB.priceBreakdown.subtotalExVatCzk),
    },
    {
      label: 'Cena s DPH 21 %',
      a: formatCzk(snapA.priceBreakdown.totalIncVatCzk),
      b: formatCzk(snapB.priceBreakdown.totalIncVatCzk),
      highlight: priceDiffCzk < 0 ? 'good' : priceDiffCzk > 0 ? 'warn' : undefined,
    },
  ];

  return (
    <div
      data-testid="variant-compare-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
    >
      <div
        className={`flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border shadow-2xl ${
          isDark ? 'border-[#3a475c] bg-[#1a202b] text-slate-100' : 'border-slate-300 bg-white text-slate-900'
        }`}
      >
        <div className={`flex items-center justify-between border-b px-4 py-2.5 ${borderCls}`}>
          <div className="flex items-center gap-2">
            <Scale className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold">Porovnání dvou variant okna (A vs B)</h2>
          </div>
          <button
            type="button"
            aria-label="Zavřít porovnání"
            onClick={onClose}
            className={`cursor-pointer rounded p-1 ${isDark ? 'hover:bg-slate-700' : 'hover:bg-slate-200'}`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Rychlé předvolby */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="opacity-70 mr-1">Rychlé srovnání:</span>
            <button
              type="button"
              onClick={() => loadPresetPair('double-triple')}
              className={`cursor-pointer rounded border px-2 py-1 ${isDark ? 'border-slate-600 hover:bg-slate-800' : 'border-slate-300 hover:bg-slate-100'}`}
            >
              Dvojsklo vs Trojsklo
            </button>
            <button
              type="button"
              onClick={() => loadPresetPair('cor60-cor70')}
              className={`cursor-pointer rounded border px-2 py-1 ${isDark ? 'border-slate-600 hover:bg-slate-800' : 'border-slate-300 hover:bg-slate-100'}`}
            >
              COR 60 vs COR 70
            </button>
            <button
              type="button"
              onClick={() => loadPresetPair('bicolor')}
              className={`cursor-pointer rounded border px-2 py-1 ${isDark ? 'border-slate-600 hover:bg-slate-800' : 'border-slate-300 hover:bg-slate-100'}`}
            >
              Bílá vs Bicolor (dřevodekor)
            </button>
          </div>

          {/* Uložení aktuálního stavu do A nebo B */}
          {currentSnapshot && (
            <div className="grid grid-cols-2 gap-3">
              <div className={`flex items-center justify-between rounded-lg border p-2.5 text-xs ${cardCls}`}>
                <div>
                  <div className="font-semibold text-blue-400">Varianta A</div>
                  <div className="opacity-75 font-mono text-[11px]">
                    {snapA.hierarchy.hlavniRam.profileId} · {snapA.hierarchy.hlavniRam.glazingThicknessMm} mm
                  </div>
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setParamsA({ ...currentParams })}
                    className="cursor-pointer rounded border border-blue-500/40 px-2 py-1 text-[10px] hover:bg-blue-600/20"
                  >
                    Načíst aktuální
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyParams(paramsA, 'Použita Varianta A');
                      onClose();
                    }}
                    className="cursor-pointer rounded bg-blue-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-blue-500"
                  >
                    Použít A
                  </button>
                </div>
              </div>

              <div className={`flex items-center justify-between rounded-lg border p-2.5 text-xs ${cardCls}`}>
                <div>
                  <div className="font-semibold text-emerald-400">Varianta B</div>
                  <div className="opacity-75 font-mono text-[11px]">
                    {snapB.hierarchy.hlavniRam.profileId} · {snapB.hierarchy.hlavniRam.glazingThicknessMm} mm
                  </div>
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setParamsB({ ...currentParams })}
                    className="cursor-pointer rounded border border-emerald-500/40 px-2 py-1 text-[10px] hover:bg-emerald-600/20"
                  >
                    Načíst aktuální
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyParams(paramsB, 'Použita Varianta B');
                      onClose();
                    }}
                    className="cursor-pointer rounded bg-emerald-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-emerald-500"
                  >
                    Použít B
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Souhrn rozdílu */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className={`rounded-lg border p-3 ${cardCls}`}>
              <div className="text-[11px] opacity-70">Cenový rozdíl (B − A)</div>
              <div className={`mt-0.5 font-mono text-base font-bold ${priceDiffCzk <= 0 ? 'text-emerald-400' : 'text-amber-400'}`}>
                {priceDiffCzk > 0 ? '+' : ''}
                {formatCzk(priceDiffCzk)}
              </div>
            </div>
            <div className={`rounded-lg border p-3 ${cardCls}`}>
              <div className="text-[11px] opacity-70">Změna Uw (B − A)</div>
              <div className={`mt-0.5 font-mono text-base font-bold ${uwDiff <= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {uwDiff > 0 ? '+' : ''}
                {uwDiff.toFixed(2)} W/m²K
              </div>
            </div>
            <div className={`rounded-lg border p-3 ${cardCls}`}>
              <div className="text-[11px] opacity-70">Odhad úspory energie / rok</div>
              <div className="mt-0.5 flex items-center gap-1 font-mono text-base font-bold text-sky-400">
                <ArrowRight className="h-3.5 w-3.5" />
                {annualKwhSaved >= 0 ? `${annualKwhSaved} kWh (~${annualCzkSaved} Kč)` : `${annualKwhSaved} kWh`}
              </div>
            </div>
          </div>

          {/* Porovnávací tabulka */}
          <div className={`overflow-x-auto rounded-lg border ${borderCls}`}>
            <table className="w-full border-collapse text-xs">
              <thead className={isDark ? 'bg-slate-800/80 text-slate-300' : 'bg-slate-100 text-slate-700'}>
                <tr>
                  <th className="px-3 py-2 text-left">Parametr</th>
                  <th className="px-3 py-2 text-right text-blue-400">Varianta A</th>
                  <th className="px-3 py-2 text-right text-emerald-400">Varianta B</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-500/20">
                {rows.map((r) => (
                  <tr key={r.label}>
                    <td className="px-3 py-2 font-medium">{r.label}</td>
                    <td className="px-3 py-2 text-right font-mono">{r.a}</td>
                    <td
                      className={`px-3 py-2 text-right font-mono font-semibold ${
                        r.highlight === 'good'
                          ? 'text-emerald-400'
                          : r.highlight === 'warn'
                            ? 'text-amber-400'
                            : ''
                      }`}
                    >
                      {r.b}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
