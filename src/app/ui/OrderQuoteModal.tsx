import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Archive,
  Building2,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileCheck2,
  FileSpreadsheet,
  FolderKanban,
  FolderOpen,
  Minus,
  Plus,
  Printer,
  QrCode,
  ReceiptText,
  RotateCcw,
  Scissors,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  buildConsolidatedGlassOrder,
  buildConsolidatedHardwareOrder,
  buildGlobalCuttingPlan,
  computeAdjustedUnitPriceExVat,
  computeOrderTotals,
  CORTIZO_ORDER_STATUS_META,
  DEFAULT_ALU_PRICE_PER_KG_CZK,
  exportGlobalCuttingCsv,
  exportOrderToJson,
  parseImportedOrderJson,
  type CortizoOrderPosition,
  type CortizoOrderRecord,
  type CortizoOrderStatus,
  type CortizoQuoteSettings,
} from '../cortizoOrderManager';
import {
  computeNzuSubsidyAndSavings,
  NZU_RULES,
  type NzuProgramId,
} from '../cortizoNzuAndSpayd';
import {
  applyRemnantsToCuttingPlan,
  buildRemnantsFromGlobalCuttingPlan,
  type CortizoBarRemnant,
} from '../cortizoRemnantWarehouse';
import { SpaydQrCode } from './SpaydQrCode';

export type OrderModalTab = 'orders' | 'quote' | 'cutting' | 'workshop' | 'dossier';

export interface OrderQuoteModalProps {
  readonly isOpen: boolean;
  readonly initialTab?: OrderModalTab;
  readonly isDark: boolean;
  readonly orders: readonly CortizoOrderRecord[];
  readonly activeOrderId: string;
  readonly activeStatus: CortizoOrderStatus;
  readonly positions: readonly CortizoOrderPosition[];
  readonly settings: CortizoQuoteSettings;
  readonly onSelectOrder: (id: string) => void;
  readonly onCreateOrder: () => void;
  readonly onDuplicateOrder: (id: string) => void;
  readonly onDeleteOrder: (id: string) => void;
  readonly onUpdateOrderStatus: (id: string, status: CortizoOrderStatus) => void;
  readonly onUpdateSettings: (patch: Partial<CortizoQuoteSettings>) => void;
  readonly onAddCurrentPosition: () => void;
  readonly onUpdateQuantity: (id: string, delta: number) => void;
  readonly onUpdatePosition: (
    id: string,
    patch: Partial<Pick<CortizoOrderPosition, 'label' | 'roomNote'>>,
  ) => void;
  readonly onImportOrder: (
    positions: readonly CortizoOrderPosition[],
    settings: CortizoQuoteSettings,
  ) => void;
  readonly onDuplicatePosition: (id: string) => void;
  readonly onDeletePosition: (id: string) => void;
  readonly onLoadPosition: (position: CortizoOrderPosition) => void;
  readonly remnants: readonly CortizoBarRemnant[];
  readonly onAddRemnants: (items: readonly CortizoBarRemnant[]) => void;
  readonly onDeleteRemnant: (id: string) => void;
  readonly onAddManualRemnant: (input: {
    readonly profileId: string;
    readonly finishCode: string;
    readonly lengthMm: number;
    readonly note: string;
  }) => void;
  readonly onClose: () => void;
}

const ORIGIN_PALETTE = [
  '#2563eb',
  '#059669',
  '#d97706',
  '#7c3aed',
  '#db2777',
  '#0891b2',
  '#65a30d',
  '#dc2626',
] as const;

function originColor(code: string): string {
  let num = 0;
  for (let i = 0; i < code.length; i += 1) {
    num = (num * 31 + code.charCodeAt(i)) >>> 0;
  }
  return ORIGIN_PALETTE[num % ORIGIN_PALETTE.length]!;
}

function formatCzk(amount: number): string {
  return `${Math.round(amount).toLocaleString('cs-CZ')} Kč`;
}

function triggerDownload(filename: string, content: string, mime: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function PositionMiniElevation({ pos }: { readonly pos: CortizoOrderPosition }) {
  const maxW = 62;
  const maxH = 54;
  const scale = Math.min(maxW / Math.max(1, pos.widthMm), maxH / Math.max(1, pos.heightMm));
  const w = Math.max(20, Math.round(pos.widthMm * scale));
  const h = Math.max(20, Math.round(pos.heightMm * scale));
  const x = (72 - w) * 0.5;
  const y = (62 - h) * 0.5;
  const t = Math.max(3, Math.round(w * 0.08));
  const fanH = pos.includeFanlight ? Math.max(9, Math.round(pos.fanlightHeightMm * scale)) : 0;
  const ly = y + (pos.includeFanlight ? fanH + t : t);
  const lh = Math.max(8, y + h - t - ly);
  const iw = Math.max(10, w - 2 * t);
  const ix = x + t;
  const glassFill = pos.glassHex;
  const glassOpacity = Math.min(0.68, Math.max(0.32, pos.glassOpacity));

  const renderMuntins = (rx: number, ry: number, rw: number, rh: number) => {
    const grid = pos.muntinBarsGrid;
    if (!grid || grid === 'none') return null;
    const cols = grid === '2x2' ? 2 : 1;
    const rows = grid === '1x1' ? 1 : 2;
    const lines = [];
    for (let c = 1; c <= cols; c += 1) {
      const lx = rx + (rw * c) / (cols + 1);
      lines.push(<line key={`v-${c}`} x1={lx} y1={ry} x2={lx} y2={ry + rh} stroke={pos.finishHex} strokeWidth="0.9" />);
    }
    for (let r = 1; r <= rows; r += 1) {
      const hy = ry + (rh * r) / (rows + 1);
      lines.push(<line key={`h-${r}`} x1={rx} y1={hy} x2={rx + rw} y2={hy} stroke={pos.finishHex} strokeWidth="0.9" />);
    }
    return lines;
  };

  return (
    <svg width="72" height="62" viewBox="0 0 72 62" className="shrink-0 rounded border border-slate-400/40 bg-slate-100">
      <rect x={x} y={y} width={w} height={h} fill={pos.finishHex} stroke="#0f172a" strokeWidth="0.9" />
      {pos.includeFanlight && (
        <rect
          x={ix}
          y={y + t}
          width={iw}
          height={Math.max(4, fanH - t)}
          fill={glassFill}
          fillOpacity={glassOpacity}
          stroke="#1e293b"
          strokeWidth="0.6"
        />
      )}
      {pos.sashLayout === 'double-sash' || pos.sashLayout === 'fixed-plus-sash' ? (
        <>
          <rect
            x={ix}
            y={ly}
            width={Math.max(4, iw * 0.5 - 1.5)}
            height={lh}
            fill={glassFill}
            fillOpacity={glassOpacity}
            stroke="#1e293b"
            strokeWidth="0.6"
          />
          <rect
            x={ix + iw * 0.5 + 1.5}
            y={ly}
            width={Math.max(4, iw * 0.5 - 1.5)}
            height={lh}
            fill={glassFill}
            fillOpacity={glassOpacity}
            stroke="#1e293b"
            strokeWidth="0.6"
          />
          {renderMuntins(ix, ly, Math.max(4, iw * 0.5 - 1.5), lh)}
          {renderMuntins(ix + iw * 0.5 + 1.5, ly, Math.max(4, iw * 0.5 - 1.5), lh)}
          {pos.sashLayout === 'double-sash' && (
            <polyline
              points={`${ix + iw * 0.5 - 2},${ly} ${ix},${ly + lh * 0.5} ${ix + iw * 0.5 - 2},${ly + lh}`}
              fill="none"
              stroke="#0f172a"
              strokeWidth="0.6"
              strokeDasharray="2 1.5"
            />
          )}
          <polyline
            points={`${ix + iw * 0.5 + 2},${ly} ${ix + iw},${ly + lh * 0.5} ${ix + iw * 0.5 + 2},${ly + lh}`}
            fill="none"
            stroke="#0f172a"
            strokeWidth="0.6"
            strokeDasharray="2 1.5"
          />
        </>
      ) : pos.sashLayout === 'double-sliding' || pos.sashLayout === 'hs-portal' ? (
        <>
          <rect
            x={ix}
            y={ly}
            width={iw * 0.54}
            height={lh}
            fill={glassFill}
            fillOpacity={glassOpacity}
            stroke="#1e293b"
            strokeWidth={pos.sashLayout === 'hs-portal' ? '1.1' : '0.6'}
          />
          <rect
            x={ix + iw * 0.46}
            y={ly}
            width={iw * 0.54}
            height={lh}
            fill={glassFill}
            fillOpacity={glassOpacity}
            stroke="#1e293b"
            strokeWidth={pos.sashLayout === 'hs-portal' ? '1.2' : '0.8'}
          />
          {renderMuntins(ix, ly, iw * 0.54, lh)}
          {renderMuntins(ix + iw * 0.46, ly, iw * 0.54, lh)}
          <line x1={ix + iw * 0.55} y1={ly + lh * 0.5} x2={ix + iw * 0.85} y2={ly + lh * 0.5} stroke="#0f172a" strokeWidth="0.9" />
          <polyline points={`${ix + iw * 0.62},${ly + lh * 0.5 - 3} ${ix + iw * 0.55},${ly + lh * 0.5} ${ix + iw * 0.62},${ly + lh * 0.5 + 3}`} fill="none" stroke="#0f172a" strokeWidth="0.9" />
        </>
      ) : pos.sashLayout === 'triple-bay' ? (
        <>
          {[0, 1, 2].map((idx) => {
            const bw = (iw - 3) / 3;
            const bx = ix + idx * (bw + 1.5);
            return (
              <g key={idx}>
                <rect x={bx} y={ly} width={Math.max(3, bw)} height={lh} fill={glassFill} fillOpacity={glassOpacity} stroke="#1e293b" strokeWidth="0.6" />
                {idx === 1 && (
                  <polyline
                    points={`${bx},${ly} ${bx + bw},${ly + lh * 0.5} ${bx},${ly + lh}`}
                    fill="none"
                    stroke="#0f172a"
                    strokeWidth="0.55"
                    strokeDasharray="2 1.5"
                  />
                )}
              </g>
            );
          })}
        </>
      ) : pos.sashLayout === 'corner-90' ? (
        <>
          <rect x={ix} y={ly} width={Math.max(4, iw - 5)} height={lh} fill={glassFill} fillOpacity={glassOpacity} stroke="#1e293b" strokeWidth="0.6" />
          <rect x={ix + iw - 5} y={ly} width="5" height={lh} fill={pos.finishHex} stroke="#0f172a" strokeWidth="0.6" />
          <polyline
            points={`${ix},${ly} ${ix + iw - 5},${ly + lh * 0.5} ${ix},${ly + lh}`}
            fill="none"
            stroke="#0f172a"
            strokeWidth="0.55"
            strokeDasharray="2 1.5"
          />
        </>
      ) : (
        <>
          <rect
            x={ix}
            y={ly}
            width={iw}
            height={lh}
            fill={glassFill}
            fillOpacity={glassOpacity}
            stroke="#1e293b"
            strokeWidth="0.6"
          />
          {renderMuntins(ix, ly, iw, lh)}
          <polyline
            points={`${ix},${ly} ${ix + iw},${ly + lh * 0.5} ${ix},${ly + lh}`}
            fill="none"
            stroke="#0f172a"
            strokeWidth="0.6"
            strokeDasharray="2 1.5"
          />
        </>
      )}
      {pos.showVenetianBlind && (
        <rect x={x - 1} y={y - 3} width={w + 2} height={4} fill="#1e293b" />
      )}
      {pos.includeInsectScreen && (
        <rect x={x + 1} y={y + 1} width={w - 2} height={h - 2} fill="none" stroke="#0f766e" strokeWidth="0.8" strokeDasharray="1.5 1.5" />
      )}
    </svg>
  );
}

function DeterministicBarcode({ seed }: { readonly seed: string }) {
  const bars: number[] = [];
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  for (let i = 0; i < 36; i += 1) {
    h ^= (i + 1) * 2654435761;
    h = Math.imul(h, 1597334677);
    bars.push(Math.abs(h) % 3 === 0 ? 3 : Math.abs(h) % 2 === 0 ? 2 : 1);
  }
  let x = 4;
  return (
    <svg width="160" height="36" viewBox="0 0 160 36" className="rounded bg-white p-1 border border-slate-300">
      {bars.map((w, idx) => {
        const curX = x;
        x += w + (idx % 2 === 0 ? 1.5 : 2);
        return curX < 154 ? <rect key={idx} x={curX} y="2" width={w} height="24" fill="#0f172a" /> : null;
      })}
      <text x="80" y="34" textAnchor="middle" fontSize="6.5" fontFamily="monospace" fill="#0f172a">
        {seed}
      </text>
    </svg>
  );
}

function energyBadgeColor(cls: string): string {
  switch (cls) {
    case 'A+':
    case 'A':
      return 'bg-emerald-600 text-white';
    case 'B':
      return 'bg-lime-600 text-white';
    case 'C':
      return 'bg-amber-500 text-slate-950';
    case 'D':
      return 'bg-orange-500 text-white';
    default:
      return 'bg-rose-600 text-white';
  }
}

export function OrderQuoteModal({
  isOpen,
  initialTab = 'quote',
  isDark,
  orders,
  activeOrderId,
  activeStatus,
  positions,
  settings,
  onSelectOrder,
  onCreateOrder,
  onDuplicateOrder,
  onDeleteOrder,
  onUpdateOrderStatus,
  onUpdateSettings,
  onAddCurrentPosition,
  onUpdateQuantity,
  onUpdatePosition,
  onImportOrder,
  onDuplicatePosition,
  onDeletePosition,
  onLoadPosition,
  remnants,
  onAddRemnants,
  onDeleteRemnant,
  onAddManualRemnant,
  onClose,
}: OrderQuoteModalProps) {
  const [activeTab, setActiveTab] = useState<OrderModalTab>(initialTab);
  const [selectedLabelPosId, setSelectedLabelPosId] = useState<string>('all');
  const [showCompanyEditor, setShowCompanyEditor] = useState(false);
  const [showArchivedOrders, setShowArchivedOrders] = useState(false);
  const [orderSearch, setOrderSearch] = useState('');
  const [orderStatusFilter, setOrderStatusFilter] = useState<'all' | CortizoOrderStatus>('all');
  const [orderSort, setOrderSort] = useState<'newest' | 'totalDesc' | 'quoteNumber'>('newest');
  const [nzuProgram, setNzuProgram] = useState<NzuProgramId>('light');
  const [nzuOldUw, setNzuOldUw] = useState<number>(NZU_RULES.defaultOldUw);
  const [nzuHeatPrice, setNzuHeatPrice] = useState<number>(NZU_RULES.defaultHeatingPricePerKwhCzk);
  const [useWarehouseRemnants, setUseWarehouseRemnants] = useState(true);
  const [manualRemProfile, setManualRemProfile] = useState('COR 70');
  const [manualRemFinish, setManualRemFinish] = useState('RAL 7016');
  const [manualRemLen, setManualRemLen] = useState(1400);
  const [manualRemNote, setManualRemNote] = useState('');
  const [ioNotice, setIoNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const cuttingPlan = useMemo(() => buildGlobalCuttingPlan(positions), [positions]);
  const remnantOpt = useMemo(
    () => applyRemnantsToCuttingPlan(cuttingPlan, remnants),
    [cuttingPlan, remnants],
  );
  const displayedCuttingPlan = useWarehouseRemnants ? remnantOpt.updatedPlan : cuttingPlan;
  const consolidatedGlass = useMemo(() => buildConsolidatedGlassOrder(positions), [positions]);
  const consolidatedHardware = useMemo(() => buildConsolidatedHardwareOrder(positions), [positions]);
  const totalGlassAreaM2 = useMemo(
    () => Math.round(consolidatedGlass.reduce((acc, r) => acc + r.totalAreaM2, 0) * 100) / 100,
    [consolidatedGlass],
  );
  const orderStats = useMemo(() => {
    const byStatus: Record<CortizoOrderStatus, number> = {
      draft: 0,
      sent: 0,
      approved: 0,
      production: 0,
      mounted: 0,
      archived: 0,
    };
    let activeCount = 0;
    let totalTurnover = 0;
    for (const o of orders) {
      const sum = computeOrderTotals(o.positions, o.settings).grandTotalIncVatCzk;
      byStatus[o.status] = (byStatus[o.status] ?? 0) + sum;
      if (o.status !== 'archived') {
        activeCount += 1;
        totalTurnover += sum;
      }
    }
    const maxVal = Math.max(1, ...Object.values(byStatus));
    return {
      byStatus,
      totalTurnover,
      approvedTurnover: byStatus.approved + byStatus.production + byStatus.mounted,
      productionTurnover: byStatus.production,
      avgOrder: activeCount > 0 ? Math.round(totalTurnover / activeCount) : 0,
      maxVal,
    };
  }, [orders]);

  if (!isOpen) return null;

  const totals = computeOrderTotals(positions, settings);
  const nzuCalc = computeNzuSubsidyAndSavings({
    areaM2: totals.totalAreaM2,
    uwWPerM2K: totals.avgUwWPerM2K || 1.2,
    oldUwWPerM2K: nzuOldUw,
    heatingPricePerKwhCzk: nzuHeatPrice,
    program: nzuProgram,
  });
  const borderCls = isDark ? 'border-[#333f52]' : 'border-slate-300';
  const inputCls = `w-full rounded border px-2 py-1 text-xs ${
    isDark
      ? 'border-[#3c4a61] bg-[#161b23] text-slate-100'
      : 'border-slate-300 bg-white text-slate-900'
  }`;
  const inlineEditCls = `w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-xs focus:outline-none ${
    isDark
      ? 'hover:border-slate-600 focus:border-blue-500 focus:bg-[#12161d]'
      : 'hover:border-slate-300 focus:border-blue-500 focus:bg-white'
  }`;

  const labelPositions =
    selectedLabelPosId === 'all'
      ? positions
      : positions.filter((p) => p.id === selectedLabelPosId);

  const handleExportJson = () => {
    const json = exportOrderToJson(positions, settings);
    triggerDownload(
      `cortizo-zakazka-${settings.quoteNumber || 'export'}.json`,
      json,
      'application/json;charset=utf-8',
    );
    setIoNotice({ kind: 'ok', text: `Zakázka exportována do JSON (${positions.length} pozic).` });
  };

  const handleImportFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const res = parseImportedOrderJson(String(reader.result ?? ''));
      if (res.ok) {
        onImportOrder(res.state.positions, res.state.settings);
        setIoNotice({
          kind: 'ok',
          text: `Zakázka načtena: ${res.state.positions.length} pozic (${res.state.settings.quoteNumber}).`,
        });
      } else {
        setIoNotice({ kind: 'err', text: res.errorCs });
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleExportGlobalCsv = () => {
    const csv = exportGlobalCuttingCsv(positions, settings);
    triggerDownload(
      `cortizo-narez-objednavka-${settings.quoteNumber || 'zakazka'}.csv`,
      `\uFEFF${csv}`,
      'text/csv;charset=utf-8',
    );
    setIoNotice({ kind: 'ok', text: 'Globální nářezový plán a objednávka exportovány do CSV.' });
  };

  return (
    <div
      data-testid="order-quote-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 print:static print:bg-white print:p-0"
    >
      <div
        className={`flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border shadow-2xl print:max-h-none print:border-0 print:shadow-none ${
          isDark
            ? 'border-[#3a475c] bg-[#1a202b] text-slate-100'
            : 'border-slate-300 bg-white text-slate-900'
        }`}
      >
        {/* Horní lišta modalu */}
        <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 print:hidden ${borderCls}`}>
          <div className="flex items-center gap-2">
            <ReceiptText className="h-4 w-4 text-blue-400" />
            <h2 className="text-sm font-semibold">Zakázky, nářez 6000 mm a výroba</h2>
            <span className="rounded bg-blue-600/20 px-2 py-0.5 text-[11px] font-mono text-blue-300">
              {positions.length} pozic · {totals.totalQuantity} ks
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTab('orders')}
              className={`flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
                activeTab === 'orders'
                  ? 'bg-blue-600 text-white'
                  : isDark
                    ? 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <FolderKanban className="h-3.5 w-3.5" />
              Zakázky & záloha ({orders.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('quote')}
              className={`flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
                activeTab === 'quote'
                  ? 'bg-blue-600 text-white'
                  : isDark
                    ? 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Nabídka
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('cutting')}
              className={`flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
                activeTab === 'cutting'
                  ? 'bg-blue-600 text-white'
                  : isDark
                    ? 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <Scissors className="h-3.5 w-3.5" />
              Nářez 6m
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('workshop')}
              className={`flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
                activeTab === 'workshop'
                  ? 'bg-blue-600 text-white'
                  : isDark
                    ? 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <QrCode className="h-3.5 w-3.5" />
              Štítky
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('dossier')}
              className={`flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
                activeTab === 'dossier'
                  ? 'bg-violet-600 text-white'
                  : isDark
                    ? 'bg-slate-800 text-violet-300 hover:bg-slate-700'
                    : 'bg-violet-50 text-violet-700 hover:bg-violet-100'
              }`}
            >
              <FileCheck2 className="h-3.5 w-3.5" />
              Balíček PDF
            </button>
            <button
              type="button"
              onClick={onAddCurrentPosition}
              className="flex cursor-pointer items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
            >
              <Plus className="h-3.5 w-3.5" />
              Přidat okno
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="flex cursor-pointer items-center gap-1 rounded bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-700"
            >
              <Printer className="h-3.5 w-3.5" />
              Tisk / PDF
            </button>
            <button
              type="button"
              aria-label="Zavřít"
              onClick={onClose}
              className={`cursor-pointer rounded p-1 ${isDark ? 'hover:bg-slate-700' : 'hover:bg-slate-200'}`}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tělo modalu */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 print:p-2 print:text-slate-900">
          {ioNotice && (
            <div
              className={`flex items-center justify-between rounded border px-3 py-1.5 text-xs print:hidden ${
                ioNotice.kind === 'ok'
                  ? 'border-emerald-500/40 bg-emerald-600/15 text-emerald-300'
                  : 'border-rose-500/40 bg-rose-600/15 text-rose-300'
              }`}
            >
              <span>{ioNotice.text}</span>
              <button type="button" onClick={() => setIoNotice(null)} className="cursor-pointer opacity-80 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {activeTab === 'orders' && (() => {
            const q = orderSearch.trim().toLowerCase();
            const visibleOrders = orders
              .filter((o) => {
                if (!showArchivedOrders && o.status === 'archived' && o.id !== activeOrderId) return false;
                if (orderStatusFilter !== 'all' && o.status !== orderStatusFilter) return false;
                if (!q) return true;
                return (
                  o.settings.quoteNumber.toLowerCase().includes(q) ||
                  o.settings.projectTitle.toLowerCase().includes(q) ||
                  o.settings.customerName.toLowerCase().includes(q)
                );
              })
              .sort((a, b) => {
                if (orderSort === 'totalDesc') {
                  return (
                    computeOrderTotals(b.positions, b.settings).grandTotalIncVatCzk -
                    computeOrderTotals(a.positions, a.settings).grandTotalIncVatCzk
                  );
                }
                if (orderSort === 'quoteNumber') {
                  return a.settings.quoteNumber.localeCompare(b.settings.quoteNumber, 'cs');
                }
                return b.updatedAtIso.localeCompare(a.updatedAtIso);
              });
            const activeMeta =
              CORTIZO_ORDER_STATUS_META.find((m) => m.id === activeStatus) ?? CORTIZO_ORDER_STATUS_META[0]!;
            const vsDigits = settings.quoteNumber.replace(/\D+/g, '') || '2025001';
            const statusBarColors: Record<CortizoOrderStatus, string> = {
              draft: '#64748b',
              sent: '#0284c7',
              approved: '#10b981',
              production: '#f59e0b',
              mounted: '#8b5cf6',
              archived: '#475569',
            };
            return (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold">Správa více zakázek (lokální archiv)</span>
                    <button
                      type="button"
                      onClick={() => setShowArchivedOrders((v) => !v)}
                      className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] ${
                        showArchivedOrders
                          ? 'border-amber-500/50 bg-amber-600/20 text-amber-300'
                          : isDark
                            ? 'border-slate-600 text-slate-300 hover:bg-slate-800'
                            : 'border-slate-300 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {showArchivedOrders ? 'Včetně archivu' : 'Jen aktivní'}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={onCreateOrder}
                    className="flex cursor-pointer items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Nová zakázka
                  </button>
                </div>

                {/* KPI obratu + SVG graf podle stavu */}
                <div className="grid gap-3 md:grid-cols-5 print:hidden">
                  <div className={`rounded-lg border p-2.5 ${borderCls}`}>
                    <div className="text-[10px] opacity-70">Obrat aktivních (s DPH)</div>
                    <div className="font-mono text-sm font-bold text-blue-400">{formatCzk(orderStats.totalTurnover)}</div>
                  </div>
                  <div className={`rounded-lg border p-2.5 ${borderCls}`}>
                    <div className="text-[10px] opacity-70">Schválené + realizace</div>
                    <div className="font-mono text-sm font-bold text-emerald-400">{formatCzk(orderStats.approvedTurnover)}</div>
                  </div>
                  <div className={`rounded-lg border p-2.5 ${borderCls}`}>
                    <div className="text-[10px] opacity-70">Ve výrobě</div>
                    <div className="font-mono text-sm font-bold text-amber-400">{formatCzk(orderStats.productionTurnover)}</div>
                  </div>
                  <div className={`rounded-lg border p-2.5 ${borderCls}`}>
                    <div className="text-[10px] opacity-70">Průměrná zakázka</div>
                    <div className="font-mono text-sm font-bold">{formatCzk(orderStats.avgOrder)}</div>
                  </div>
                  <div className={`rounded-lg border p-2.5 ${borderCls}`}>
                    <div className="mb-1 text-[10px] opacity-70">Obrat podle stavu</div>
                    <svg viewBox="0 0 180 42" className="h-10 w-full" role="img" aria-label="Graf obratu podle stavu">
                      {CORTIZO_ORDER_STATUS_META.map((st, idx) => {
                        const val = orderStats.byStatus[st.id] ?? 0;
                        const bh = val > 0 ? Math.max(4, Math.round((val / orderStats.maxVal) * 28)) : 2;
                        const bx = idx * 30 + 3;
                        return (
                          <g key={st.id}>
                            <rect
                              x={bx}
                              y={31 - bh}
                              width="22"
                              height={bh}
                              rx="2"
                              fill={statusBarColors[st.id]}
                              fillOpacity={val > 0 ? 0.9 : 0.25}
                            >
                              <title>{st.labelCs}: {formatCzk(val)}</title>
                            </rect>
                            <text x={bx + 11} y="40" textAnchor="middle" fontSize="6.5" fill="currentColor" opacity="0.7">
                              {st.labelCs.slice(0, 3)}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </div>

                {/* Pokročilé vyhledávání, filtr stavů a řazení */}
                <div className="flex flex-wrap items-center gap-2 print:hidden">
                  <input
                    className={`${inputCls} max-w-[230px]`}
                    placeholder="Hledat číslo, název nebo klienta…"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                  />
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setOrderStatusFilter('all')}
                      className={`cursor-pointer rounded border px-2 py-0.5 text-[10px] font-medium ${
                        orderStatusFilter === 'all'
                          ? 'border-blue-500 bg-blue-600 text-white'
                          : isDark
                            ? 'border-slate-600 text-slate-300'
                            : 'border-slate-300 text-slate-700'
                      }`}
                    >
                      Vše ({orders.length})
                    </button>
                    {CORTIZO_ORDER_STATUS_META.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setOrderStatusFilter(st.id)}
                        className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          orderStatusFilter === st.id
                            ? 'border-blue-500 bg-blue-600 text-white'
                            : isDark
                              ? 'border-slate-600 text-slate-300 hover:bg-slate-800'
                              : 'border-slate-300 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {st.labelCs}
                      </button>
                    ))}
                  </div>
                  <select
                    aria-label="Řazení zakázek"
                    className={`${inputCls} ml-auto max-w-[165px]`}
                    value={orderSort}
                    onChange={(e) => setOrderSort(e.target.value as typeof orderSort)}
                  >
                    <option value="newest">Nejnovější úprava</option>
                    <option value="totalDesc">Nejvyšší částka</option>
                    <option value="quoteNumber">Podle čísla zakázky</option>
                  </select>
                </div>

                <div className={`overflow-x-auto rounded-lg border print:hidden ${borderCls}`}>
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className={isDark ? 'bg-slate-800/80 text-slate-300' : 'bg-slate-100 text-slate-700'}>
                      <tr>
                        <th className="px-3 py-2">Číslo / Zakázka</th>
                        <th className="px-3 py-2">Klient</th>
                        <th className="px-3 py-2">Stav</th>
                        <th className="px-3 py-2 text-right">Pozice / ks</th>
                        <th className="px-3 py-2 text-right">Celkem s DPH</th>
                        <th className="px-3 py-2 text-right">Akce</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-500/20">
                      {visibleOrders.map((ord) => {
                        const ordTotals = computeOrderTotals(ord.positions, ord.settings);
                        const isActive = ord.id === activeOrderId;
                        return (
                          <tr
                            key={ord.id}
                            className={isActive ? (isDark ? 'bg-blue-600/15' : 'bg-blue-50') : ''}
                          >
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-semibold">{ord.settings.quoteNumber}</span>
                                {isActive && (
                                  <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                                    AKTIVNÍ
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] opacity-75">{ord.settings.projectTitle}</div>
                            </td>
                            <td className="px-3 py-2 text-[11px] opacity-85">
                              {ord.settings.customerName || '—'}
                            </td>
                            <td className="px-3 py-2">
                              <select
                                aria-label={`Stav zakázky ${ord.settings.quoteNumber}`}
                                value={ord.status}
                                onChange={(e) => onUpdateOrderStatus(ord.id, e.target.value as CortizoOrderStatus)}
                                className={`cursor-pointer rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                                  isDark
                                    ? 'border-slate-600 bg-[#161b23] text-slate-100'
                                    : 'border-slate-300 bg-white text-slate-900'
                                }`}
                              >
                                {CORTIZO_ORDER_STATUS_META.map((st) => (
                                  <option key={st.id} value={st.id}>
                                    {st.labelCs}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="px-3 py-2 text-right font-mono">
                              {ordTotals.positionCount} / {ordTotals.totalQuantity} ks
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-500">
                              {formatCzk(ordTotals.grandTotalIncVatCzk)}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <div className="inline-flex items-center gap-1">
                                {!isActive && (
                                  <button
                                    type="button"
                                    onClick={() => onSelectOrder(ord.id)}
                                    className="cursor-pointer rounded border border-blue-500/40 px-1.5 py-0.5 text-[10px] font-medium text-blue-400 hover:bg-blue-600/20"
                                  >
                                    Otevřít
                                  </button>
                                )}
                                <button
                                  type="button"
                                  title="Duplikovat zakázku"
                                  onClick={() => onDuplicateOrder(ord.id)}
                                  className="cursor-pointer rounded p-1 hover:bg-slate-500/20"
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title={ord.status === 'archived' ? 'Obnovit z archivu' : 'Archivovat zakázku'}
                                  onClick={() =>
                                    onUpdateOrderStatus(ord.id, ord.status === 'archived' ? 'draft' : 'archived')
                                  }
                                  className="cursor-pointer rounded p-1 hover:bg-amber-500/20 text-amber-400"
                                >
                                  {ord.status === 'archived' ? (
                                    <RotateCcw className="h-3.5 w-3.5" />
                                  ) : (
                                    <Archive className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                {orders.length > 1 && (
                                  <button
                                    type="button"
                                    title="Smazat zakázku"
                                    onClick={() => onDeleteOrder(ord.id)}
                                    className="cursor-pointer rounded p-1 hover:bg-rose-500/20 text-rose-400"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Harmonogram a zálohová faktura aktivní zakázky */}
                <div className="grid gap-4 md:grid-cols-2">
                  <div className={`space-y-2.5 rounded-lg border p-4 print:border-slate-400 ${borderCls}`}>
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <CalendarClock className="h-4 w-4 text-sky-400" />
                        Harmonogram výroby a montáže
                      </span>
                      <span className={`rounded px-2 py-0.5 text-[10px] font-bold ${activeMeta.badgeClass}`}>
                        {activeMeta.labelCs}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <label>
                        Termín výroby
                        <input
                          type="date"
                          className={`${inputCls} mt-0.5 font-mono`}
                          value={settings.productionDate}
                          onChange={(e) => onUpdateSettings({ productionDate: e.target.value })}
                        />
                      </label>
                      <label>
                        Termín montáže
                        <input
                          type="date"
                          className={`${inputCls} mt-0.5 font-mono`}
                          value={settings.mountDate}
                          onChange={(e) => onUpdateSettings({ mountDate: e.target.value })}
                        />
                      </label>
                      <label>
                        Záloha (%)
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={5}
                          className={`${inputCls} mt-0.5 font-mono`}
                          value={settings.depositPct}
                          onChange={(e) =>
                            onUpdateSettings({
                              depositPct: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                            })
                          }
                        />
                      </label>
                      <label>
                        Splatnost zálohy
                        <input
                          type="date"
                          className={`${inputCls} mt-0.5 font-mono`}
                          value={settings.depositDueDate}
                          onChange={(e) => onUpdateSettings({ depositDueDate: e.target.value })}
                        />
                      </label>
                    </div>
                    <label className="block text-[11px]">
                      Bankovní účet dodavatele
                      <input
                        className={`${inputCls} mt-0.5 font-mono`}
                        value={settings.bankAccount}
                        onChange={(e) => onUpdateSettings({ bankAccount: e.target.value })}
                      />
                    </label>
                  </div>

                  {/* Tisknutelný souhrn zálohové faktury */}
                  <div className={`space-y-2 rounded-lg border-2 p-4 print:border-slate-900 print:bg-white ${borderCls}`}>
                    <div className="flex items-start justify-between border-b border-slate-500/25 pb-2">
                      <div>
                        <div className="text-xs font-bold uppercase tracking-wide">
                          Zálohová faktura / Výzva k platbě
                        </div>
                        <div className="font-mono text-[11px] opacity-75">
                          VS: {vsDigits} · Zakázka {settings.quoteNumber}
                        </div>
                      </div>
                      <span className="font-mono text-[11px] font-semibold">
                        Splatnost: {settings.depositDueDate || '—'}
                      </span>
                    </div>
                    <div className="flex items-start gap-3">
                      <div className="flex-1 space-y-1 text-xs">
                        <div className="flex justify-between">
                          <span className="opacity-75">Dodavatel</span>
                          <span className="font-medium">{settings.companyName} (IČO {settings.companyIco})</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="opacity-75">Účet / VS</span>
                          <span className="font-mono">{settings.bankAccount} / {vsDigits}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="opacity-75">Odběratel</span>
                          <span>{settings.customerName || '—'}</span>
                        </div>
                        <div className="flex justify-between border-t border-slate-500/20 pt-1.5">
                          <span className="opacity-75">Celková cena zakázky s DPH</span>
                          <span className="font-mono">{formatCzk(totals.grandTotalIncVatCzk)}</span>
                        </div>
                        <div className="flex justify-between text-sm font-bold text-emerald-500">
                          <span>Záloha k úhradě ({settings.depositPct} %)</span>
                          <span className="font-mono">{formatCzk(totals.depositIncVatCzk)}</span>
                        </div>
                        <div className="flex justify-between text-[11px] opacity-80">
                          <span>Doplatek po montáži ({Math.max(0, 100 - settings.depositPct)} %)</span>
                          <span className="font-mono">{formatCzk(totals.balanceIncVatCzk)}</span>
                        </div>
                      </div>
                      <SpaydQrCode
                        bankAccount={settings.bankAccount}
                        amountCzk={totals.depositIncVatCzk}
                        variableSymbol={vsDigits}
                        dueDateIso={settings.depositDueDate}
                        messageCs={`Zaloha ${settings.quoteNumber}`}
                        sizePx={96}
                      />
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {activeTab === 'quote' && (
            <>
              {/* Firemní hlavička pro tisk + lišta JSON zálohy */}
              <div className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 print:border-slate-400 print:bg-white ${borderCls}`}>
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-sm font-bold">
                    <Building2 className="h-4 w-4 text-blue-400 print:text-slate-800" />
                    <span>{settings.companyName || 'AluStudio s.r.o.'}</span>
                    {settings.companyIco && (
                      <span className="text-[11px] font-mono font-normal opacity-75">
                        IČO: {settings.companyIco}
                        {settings.companyDic ? ` · DIČ: ${settings.companyDic}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] opacity-75">
                    {settings.companyAddress}
                    {settings.companyPhone ? ` · Tel.: ${settings.companyPhone}` : ''}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 print:hidden">
                  <button
                    type="button"
                    onClick={() => setShowCompanyEditor((v) => !v)}
                    className={`flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium ${
                      isDark ? 'border-slate-600 hover:bg-slate-800' : 'border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {showCompanyEditor ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    Firma, marže & ceník
                  </button>
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className={`flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium ${
                      isDark ? 'border-blue-500/40 text-blue-300 hover:bg-blue-600/20' : 'border-blue-300 text-blue-700 hover:bg-blue-50'
                    }`}
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className={`flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium ${
                      isDark ? 'border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/20' : 'border-emerald-300 text-emerald-700 hover:bg-emerald-50'
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Import JSON
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={handleImportFileChange}
                  />
                </div>
              </div>

              {showCompanyEditor && (
                <div className={`grid gap-3 rounded-lg border p-3 md:grid-cols-2 print:hidden ${borderCls}`}>
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider opacity-70">
                      Firemní údaje dodavatele
                    </div>
                    <input
                      className={inputCls}
                      placeholder="Název firmy"
                      value={settings.companyName}
                      onChange={(e) => onUpdateSettings({ companyName: e.target.value })}
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        className={`${inputCls} font-mono`}
                        placeholder="IČO"
                        value={settings.companyIco}
                        onChange={(e) => onUpdateSettings({ companyIco: e.target.value })}
                      />
                      <input
                        className={`${inputCls} font-mono`}
                        placeholder="DIČ"
                        value={settings.companyDic}
                        onChange={(e) => onUpdateSettings({ companyDic: e.target.value })}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        className={inputCls}
                        placeholder="Telefon"
                        value={settings.companyPhone}
                        onChange={(e) => onUpdateSettings({ companyPhone: e.target.value })}
                      />
                      <input
                        className={inputCls}
                        placeholder="Adresa sídla"
                        value={settings.companyAddress}
                        onChange={(e) => onUpdateSettings({ companyAddress: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider opacity-70">
                      Marže a vlastní ceník materiálů
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <label className="text-[11px]">
                        Marže firmy (%)
                        <input
                          type="number"
                          min={0}
                          max={80}
                          step={1}
                          className={`${inputCls} mt-0.5 font-mono`}
                          value={settings.marginPct}
                          onChange={(e) =>
                            onUpdateSettings({ marginPct: Math.min(80, Math.max(0, Number(e.target.value) || 0)) })
                          }
                        />
                      </label>
                      <label className="text-[11px]">
                        Hliník (Kč/kg)
                        <input
                          type="number"
                          min={80}
                          max={500}
                          step={5}
                          className={`${inputCls} mt-0.5 font-mono`}
                          value={settings.aluPricePerKgCzk}
                          onChange={(e) =>
                            onUpdateSettings({
                              aluPricePerKgCzk: Math.max(80, Number(e.target.value) || DEFAULT_ALU_PRICE_PER_KG_CZK),
                            })
                          }
                        />
                      </label>
                      <label className="text-[11px]">
                        Index skla (%)
                        <input
                          type="number"
                          min={50}
                          max={250}
                          step={5}
                          className={`${inputCls} mt-0.5 font-mono`}
                          value={settings.glazingMultiplierPct}
                          onChange={(e) =>
                            onUpdateSettings({
                              glazingMultiplierPct: Math.max(50, Number(e.target.value) || 100),
                            })
                          }
                        />
                      </label>
                    </div>
                    <p className="text-[10px] opacity-70">
                      Změna ceny hliníku (výchozí {DEFAULT_ALU_PRICE_PER_KG_CZK} Kč/kg), indexu skel nebo marže okamžitě přepočítá všechny pozice nabídky.
                    </p>
                  </div>
                </div>
              )}

              {/* Zákazník a podmínky nabídky */}
              <div className={`grid gap-4 rounded-lg border p-4 md:grid-cols-2 print:border-slate-400 print:bg-white ${borderCls}`}>
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider opacity-70">
                    Zákazník a projekt
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px]">
                      Číslo nabídky
                      <input
                        className={`${inputCls} mt-0.5 font-mono`}
                        value={settings.quoteNumber}
                        onChange={(e) => onUpdateSettings({ quoteNumber: e.target.value })}
                      />
                    </label>
                    <label className="text-[11px]">
                      Název zakázky
                      <input
                        className={`${inputCls} mt-0.5`}
                        value={settings.projectTitle}
                        onChange={(e) => onUpdateSettings({ projectTitle: e.target.value })}
                      />
                    </label>
                  </div>
                  <input
                    className={inputCls}
                    placeholder="Jméno / firma zákazníka"
                    value={settings.customerName}
                    onChange={(e) => onUpdateSettings({ customerName: e.target.value })}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      className={inputCls}
                      placeholder="E-mail zákazníka"
                      value={settings.customerEmail}
                      onChange={(e) => onUpdateSettings({ customerEmail: e.target.value })}
                    />
                    <input
                      className={inputCls}
                      placeholder="Adresa realizace"
                      value={settings.customerAddress}
                      onChange={(e) => onUpdateSettings({ customerAddress: e.target.value })}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider opacity-70">
                    Montáž, doprava, sleva a DPH
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px]">
                      Montáž (Kč bez DPH)
                      <input
                        type="number"
                        min={0}
                        step={500}
                        className={`${inputCls} mt-0.5 font-mono`}
                        value={settings.installationCzk}
                        onChange={(e) => onUpdateSettings({ installationCzk: Number(e.target.value) || 0 })}
                      />
                    </label>
                    <label className="text-[11px]">
                      Doprava (Kč bez DPH)
                      <input
                        type="number"
                        min={0}
                        step={250}
                        className={`${inputCls} mt-0.5 font-mono`}
                        value={settings.deliveryCzk}
                        onChange={(e) => onUpdateSettings({ deliveryCzk: Number(e.target.value) || 0 })}
                      />
                    </label>
                    <label className="text-[11px]">
                      Sleva (%)
                      <input
                        type="number"
                        min={0}
                        max={40}
                        step={1}
                        className={`${inputCls} mt-0.5 font-mono`}
                        value={settings.discountPct}
                        onChange={(e) => onUpdateSettings({ discountPct: Math.min(40, Math.max(0, Number(e.target.value) || 0)) })}
                      />
                    </label>
                    <label className="text-[11px]">
                      Sazba DPH
                      <select
                        className={`${inputCls} mt-0.5`}
                        value={settings.vatRatePct}
                        onChange={(e) => onUpdateSettings({ vatRatePct: Number(e.target.value) === 12 ? 12 : 21 })}
                      >
                        <option value={21}>21 % (standardní)</option>
                        <option value={12}>12 % (bytová výstavba)</option>
                      </select>
                    </label>
                  </div>
                  <textarea
                    rows={2}
                    className={inputCls}
                    value={settings.notes}
                    onChange={(e) => onUpdateSettings({ notes: e.target.value })}
                    placeholder="Poznámka a dodací podmínky"
                  />
                </div>
              </div>

              {/* Tabulka pozic s inline přejmenováním a místností */}
              {positions.length === 0 ? (
                <div className={`rounded-lg border border-dashed p-8 text-center text-xs ${borderCls}`}>
                  <p className="font-medium">Zatím v zakázce nejsou žádné pozice.</p>
                  <p className="mt-1 opacity-70">
                    Nakonfigurujte okno či dveře ve 3D viewportu a klikněte na „Přidat okno“, nebo importujte uloženou zakázku JSON.
                  </p>
                  <button
                    type="button"
                    onClick={onAddCurrentPosition}
                    className="mt-3 inline-flex cursor-pointer items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Přidat aktuální okno do nabídky
                  </button>
                </div>
              ) : (
                <div className={`overflow-x-auto rounded-lg border print:border-slate-400 ${borderCls}`}>
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className={isDark ? 'bg-slate-800/80 text-slate-300' : 'bg-slate-100 text-slate-700'}>
                      <tr>
                        <th className="px-2.5 py-2">Poz.</th>
                        <th className="px-2.5 py-2">Pohled</th>
                        <th className="px-2.5 py-2">Název, místnost a specifikace</th>
                        <th className="px-2.5 py-2">Uw / Třída</th>
                        <th className="px-2.5 py-2 text-center">Ks</th>
                        <th className="px-2.5 py-2 text-right">Cena/ks bez DPH</th>
                        <th className="px-2.5 py-2 text-right">Celkem bez DPH</th>
                        <th className="px-2.5 py-2 text-right print:hidden">Akce</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-500/25">
                      {positions.map((pos) => {
                        const unitPrice = computeAdjustedUnitPriceExVat(pos, settings);
                        return (
                          <tr key={pos.id} className="align-middle">
                            <td className="px-2.5 py-2 font-mono font-semibold">{pos.code}</td>
                            <td className="px-2.5 py-2">
                              <PositionMiniElevation pos={pos} />
                            </td>
                            <td className="px-2.5 py-2 space-y-1 min-w-[240px]">
                              <div className="print:hidden space-y-0.5">
                                <input
                                  aria-label={`Název pozice ${pos.code}`}
                                  className={`${inlineEditCls} font-semibold`}
                                  value={pos.label}
                                  onChange={(e) => onUpdatePosition(pos.id, { label: e.target.value })}
                                />
                                <input
                                  aria-label={`Místnost pozice ${pos.code}`}
                                  className={`${inlineEditCls} text-[11px] opacity-80`}
                                  placeholder="Poznámka / místnost (např. Obývák jih)"
                                  value={pos.roomNote}
                                  onChange={(e) => onUpdatePosition(pos.id, { roomNote: e.target.value })}
                                />
                              </div>
                              <div className="hidden print:block">
                                <div className="font-semibold">{pos.label}</div>
                                {pos.roomNote && <div className="text-[11px] italic">{pos.roomNote}</div>}
                              </div>
                              <div className="text-[11px] opacity-75 px-1">
                                {pos.widthMm} × {pos.heightMm} mm ({pos.areaM2} m²) · {pos.massKg} kg
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 px-1 text-[10px]">
                                <span className="inline-flex items-center gap-1 rounded border border-slate-500/30 px-1.5 py-0.5">
                                  <span
                                    className="h-2.5 w-2.5 rounded-full border border-slate-500/40"
                                    style={{ backgroundColor: pos.finishHex }}
                                  />
                                  {pos.finishCode}
                                  {pos.finishInteriorCode && pos.finishInteriorCode !== pos.finishCode && (
                                    <>
                                      <span>/</span>
                                      <span
                                        className="h-2.5 w-2.5 rounded-full border border-slate-500/40"
                                        style={{ backgroundColor: pos.finishInteriorHex ?? pos.finishHex }}
                                      />
                                      <span>{pos.finishInteriorCode}</span>
                                    </>
                                  )}
                                </span>
                                <span className="opacity-80">
                                  {pos.glassLabel} ({pos.glazingThicknessMm} mm)
                                </span>
                                {pos.includeDripCap && <span className="opacity-80">· Okapnice</span>}
                                {pos.showVenetianBlind && <span className="opacity-80">· Žaluzie</span>}
                                {pos.includeInsectScreen && <span className="opacity-80">· Síť</span>}
                                {pos.muntinBarsGrid && pos.muntinBarsGrid !== 'none' && (
                                  <span className="opacity-80">· Příčky {pos.muntinBarsGrid}</span>
                                )}
                              </div>
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-semibold">{pos.uwWPerM2K.toFixed(2)}</span>
                                <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${energyBadgeColor(pos.energyClass)}`}>
                                  {pos.energyClass}
                                </span>
                              </div>
                              <div className="text-[10px] opacity-70">Rw ≈ {pos.acousticRwDb} dB</div>
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="flex items-center justify-center gap-1 print:hidden">
                                <button
                                  type="button"
                                  onClick={() => onUpdateQuantity(pos.id, -1)}
                                  className="cursor-pointer rounded border border-slate-500/40 p-0.5 hover:bg-slate-500/20"
                                  aria-label="Snížit počet"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <span className="w-6 text-center font-mono font-semibold">{pos.quantity}</span>
                                <button
                                  type="button"
                                  onClick={() => onUpdateQuantity(pos.id, 1)}
                                  className="cursor-pointer rounded border border-slate-500/40 p-0.5 hover:bg-slate-500/20"
                                  aria-label="Zvýšit počet"
                                >
                                  <Plus className="h-3 w-3" />
                                </button>
                              </div>
                              <div className="hidden text-center font-mono font-semibold print:block">{pos.quantity}</div>
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono">{formatCzk(unitPrice)}</td>
                            <td className="px-2.5 py-2 text-right font-mono font-semibold">
                              {formatCzk(unitPrice * pos.quantity)}
                            </td>
                            <td className="px-2.5 py-2 text-right print:hidden">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  title="Načíst pozici do 3D konfigurátoru"
                                  onClick={() => {
                                    onLoadPosition(pos);
                                    onClose();
                                  }}
                                  className="cursor-pointer rounded p-1 hover:bg-blue-500/20 text-blue-400"
                                >
                                  <FolderOpen className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title="Duplikovat pozici"
                                  onClick={() => onDuplicatePosition(pos.id)}
                                  className="cursor-pointer rounded p-1 hover:bg-slate-500/20"
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title="Odstranit pozici"
                                  onClick={() => onDeletePosition(pos.id)}
                                  className="cursor-pointer rounded p-1 hover:bg-rose-500/20 text-rose-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Souhrn nabídky */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className={`rounded-lg border p-3 text-xs space-y-1 print:border-slate-400 ${borderCls}`}>
                  <div className="font-semibold">Technický souhrn zakázky</div>
                  <div className="flex justify-between">
                    <span className="opacity-75">Celkový počet prvků</span>
                    <span className="font-mono">{totals.totalQuantity} ks</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="opacity-75">Celková plocha otvorů</span>
                    <span className="font-mono">{totals.totalAreaM2} m²</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="opacity-75">Celková hmotnost sestav</span>
                    <span className="font-mono">{totals.totalMassKg} kg</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="opacity-75">Tyčí 6000 mm (optimalizováno)</span>
                    <span className="font-mono">{cuttingPlan.totalBars} ks (odpad {cuttingPlan.wastePct} %)</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="opacity-75">Vážený průměr Uw</span>
                    <span className="font-mono font-semibold">
                      {totals.avgUwWPerM2K > 0 ? `${totals.avgUwWPerM2K.toFixed(2)} W/m²K` : '—'}
                    </span>
                  </div>
                  {settings.notes && (
                    <p className="pt-2 text-[11px] opacity-75 border-t border-slate-500/20">{settings.notes}</p>
                  )}
                </div>

                <div className={`rounded-lg border p-3 text-xs space-y-1 print:border-slate-400 ${borderCls}`}>
                  <div className="font-semibold">Cenová rekapitulace</div>
                  <div className="flex justify-between">
                    <span className="opacity-75">Základ výrobků (bez úprav)</span>
                    <span className="font-mono">{formatCzk(totals.baseMaterialsExVatCzk)}</span>
                  </div>
                  {totals.pricingAdjustmentCzk !== 0 && (
                    <div className="flex justify-between text-sky-400 print:text-slate-700">
                      <span>Ceník hliníku / skla</span>
                      <span className="font-mono">
                        {totals.pricingAdjustmentCzk > 0 ? '+' : ''}
                        {formatCzk(totals.pricingAdjustmentCzk)}
                      </span>
                    </div>
                  )}
                  {totals.marginCzk > 0 && (
                    <div className="flex justify-between text-amber-400 print:text-slate-700">
                      <span>Obchodní marže ({settings.marginPct} %)</span>
                      <span className="font-mono">+{formatCzk(totals.marginCzk)}</span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-slate-500/20 pt-1 font-medium">
                    <span>Výrobky celkem bez DPH</span>
                    <span className="font-mono">{formatCzk(totals.materialsExVatCzk)}</span>
                  </div>
                  {totals.discountCzk > 0 && (
                    <div className="flex justify-between text-emerald-500">
                      <span>Sleva ({settings.discountPct} %)</span>
                      <span className="font-mono">−{formatCzk(totals.discountCzk)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="opacity-75">Montáž</span>
                    <span className="font-mono">{formatCzk(totals.installationCzk)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="opacity-75">Doprava</span>
                    <span className="font-mono">{formatCzk(totals.deliveryCzk)}</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-500/25 pt-1 font-medium">
                    <span>Základ DPH</span>
                    <span className="font-mono">{formatCzk(totals.subtotalExVatCzk)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="opacity-75">DPH {settings.vatRatePct} %</span>
                    <span className="font-mono">{formatCzk(totals.vatCzk)}</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-500/35 pt-1.5 text-sm font-bold text-emerald-500">
                    <span>Celkem s DPH</span>
                    <span className="font-mono">{formatCzk(totals.grandTotalIncVatCzk)}</span>
                  </div>
                </div>
              </div>

              {/* Kalkulace dotace Nová zelená úsporám (NZÚ) a ročních úspor tepla */}
              <div className={`rounded-lg border p-4 space-y-2.5 print:border-slate-400 ${borderCls}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <span>Nová zelená úsporám (NZÚ) & roční úspora energie</span>
                    <span
                      className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                        nzuCalc.eligible
                          ? 'bg-emerald-600 text-white'
                          : 'bg-amber-500 text-slate-950'
                      }`}
                    >
                      {nzuCalc.eligible ? 'SPLŇUJE Uw ≤ 0,90' : `NAD LIMITEM ${nzuCalc.maxUwAllowed.toFixed(2)}`}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] print:hidden">
                    <select
                      aria-label="Program NZÚ"
                      className={`${inputCls} w-auto`}
                      value={nzuProgram}
                      onChange={(e) => setNzuProgram(e.target.value as NzuProgramId)}
                    >
                      <option value="light">NZÚ Light (8 000 Kč/m², max. 250 tis.)</option>
                      <option value="loan">Bezúročný úvěr (12 000 Kč/m²)</option>
                      <option value="heritage">Památkový objekt (18 000 Kč/m²)</option>
                    </select>
                    <label className="flex items-center gap-1 whitespace-nowrap">
                      <span className="opacity-70">Staré Uw:</span>
                      <input
                        type="number"
                        step={0.1}
                        min={1.0}
                        max={5.0}
                        className={`${inputCls} w-16 font-mono`}
                        value={nzuOldUw}
                        onChange={(e) => setNzuOldUw(Number(e.target.value) || NZU_RULES.defaultOldUw)}
                      />
                    </label>
                    <label className="flex items-center gap-1 whitespace-nowrap">
                      <span className="opacity-70">Cena Kč/kWh:</span>
                      <input
                        type="number"
                        step={0.2}
                        min={1}
                        max={12}
                        className={`${inputCls} w-16 font-mono`}
                        value={nzuHeatPrice}
                        onChange={(e) =>
                          setNzuHeatPrice(Number(e.target.value) || NZU_RULES.defaultHeatingPricePerKwhCzk)
                        }
                      />
                    </label>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs md:grid-cols-4">
                  <div className={`rounded border p-2 ${borderCls}`}>
                    <div className="text-[10px] opacity-70">Orientační podpora NZÚ</div>
                    <div className="font-mono text-sm font-bold text-emerald-500">
                      {formatCzk(nzuCalc.supportCzk)}
                    </div>
                  </div>
                  <div className={`rounded border p-2 ${borderCls}`}>
                    <div className="text-[10px] opacity-70">Odhad doplatku po dotaci</div>
                    <div className="font-mono text-sm font-bold">
                      {formatCzk(Math.max(0, totals.grandTotalIncVatCzk - nzuCalc.supportCzk))}
                    </div>
                  </div>
                  <div className={`rounded border p-2 ${borderCls}`}>
                    <div className="text-[10px] opacity-70">Roční úspora tepla</div>
                    <div className="font-mono text-sm font-bold text-sky-400">
                      {nzuCalc.annualSavingsKwh.toLocaleString('cs-CZ')} kWh/rok
                    </div>
                  </div>
                  <div className={`rounded border p-2 ${borderCls}`}>
                    <div className="text-[10px] opacity-70">Roční úspora v Kč</div>
                    <div className="font-mono text-sm font-bold text-amber-400">
                      {formatCzk(nzuCalc.annualSavingsCzk)} / rok
                    </div>
                  </div>
                </div>
                <p className="text-[10px] opacity-75">{nzuCalc.explanationCs}</p>
              </div>
            </>
          )}

          {activeTab === 'cutting' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs opacity-80">
                  Optimalizace sdružuje všechny pozice zakázky podle profilu a povrchu do tyčí <strong>6000 mm</strong> (prořez 4 mm).
                </div>
                <button
                  type="button"
                  disabled={positions.length === 0}
                  onClick={handleExportGlobalCsv}
                  className="flex cursor-pointer items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-40 print:hidden"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Export CSV (Excel)
                </button>
              </div>

              {positions.length === 0 ? (
                <div className={`rounded-lg border border-dashed p-8 text-center text-xs ${borderCls}`}>
                  Pro výpočet globálního nářezu 6000 mm a souhrnné objednávky přidejte do zakázky alespoň jednu pozici.
                </div>
              ) : (
                <>
                  {/* Souhrnné KPI karty */}
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                    <div className={`rounded-lg border p-3 ${borderCls}`}>
                      <div className="text-[11px] opacity-70">Nových tyčí 6000 mm</div>
                      <div className="mt-0.5 font-mono text-lg font-bold text-blue-400">
                        {displayedCuttingPlan.totalBars} ks
                      </div>
                    </div>
                    <div className={`rounded-lg border p-3 ${borderCls}`}>
                      <div className="text-[11px] opacity-70">Ušetřeno ze skladu</div>
                      <div className="mt-0.5 font-mono text-lg font-bold text-emerald-400">
                        {useWarehouseRemnants ? `${remnantOpt.savedBars} tyčí` : 'vypnuto'}
                      </div>
                    </div>
                    <div className={`rounded-lg border p-3 ${borderCls}`}>
                      <div className="text-[11px] opacity-70">Celkem řezů</div>
                      <div className="mt-0.5 font-mono text-lg font-bold">{displayedCuttingPlan.totalCuts} ks</div>
                    </div>
                    <div className={`rounded-lg border p-3 ${borderCls}`}>
                      <div className="text-[11px] opacity-70">Celkový prořez / odpad</div>
                      <div className={`mt-0.5 font-mono text-lg font-bold ${displayedCuttingPlan.wastePct > 20 ? 'text-amber-400' : 'text-emerald-400'}`}>
                        {displayedCuttingPlan.wastePct} %
                      </div>
                    </div>
                    <div className={`rounded-lg border p-3 ${borderCls}`}>
                      <div className="text-[11px] opacity-70">Souhrnná plocha skel</div>
                      <div className="mt-0.5 font-mono text-lg font-bold text-sky-400">
                        {totalGlassAreaM2} m²
                      </div>
                    </div>
                  </div>

                  {/* Sklad odřezků z 6000 mm tyčí */}
                  <div className={`rounded-lg border p-3.5 space-y-2.5 print:hidden ${borderCls}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold">
                        <span>Sklad odřezků ({remnants.length} ks skladem)</span>
                        <label className="flex cursor-pointer items-center gap-1 text-[11px] font-normal">
                          <input
                            type="checkbox"
                            checked={useWarehouseRemnants}
                            onChange={(e) => setUseWarehouseRemnants(e.target.checked)}
                          />
                          Využít zbytky ze skladu (Best-Fit)
                        </label>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const newItems = buildRemnantsFromGlobalCuttingPlan(
                            displayedCuttingPlan,
                            400,
                            settings.quoteNumber,
                          );
                          if (newItems.length === 0) {
                            setIoNotice({ kind: 'err', text: 'Žádné odřezky ≥ 400 mm k uložení.' });
                            return;
                          }
                          onAddRemnants(newItems);
                          setIoNotice({
                            kind: 'ok',
                            text: `Uloženo ${newItems.length} odřezků (≥ 400 mm) do skladu zbytků.`,
                          });
                        }}
                        className="cursor-pointer rounded bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-500"
                      >
                        Uložit zbytky ≥ 400 mm z této zakázky
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <input
                        className={`${inputCls} w-24 font-mono`}
                        value={manualRemProfile}
                        onChange={(e) => setManualRemProfile(e.target.value)}
                        placeholder="Profil (COR 70)"
                      />
                      <input
                        className={`${inputCls} w-28 font-mono`}
                        value={manualRemFinish}
                        onChange={(e) => setManualRemFinish(e.target.value)}
                        placeholder="Povrch (RAL 7016)"
                      />
                      <input
                        type="number"
                        min={200}
                        max={5950}
                        step={50}
                        className={`${inputCls} w-24 font-mono`}
                        value={manualRemLen}
                        onChange={(e) => setManualRemLen(Number(e.target.value) || 1000)}
                      />
                      <input
                        className={`${inputCls} min-w-[140px] flex-1`}
                        value={manualRemNote}
                        onChange={(e) => setManualRemNote(e.target.value)}
                        placeholder="Poznámka (např. regál A2)"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          onAddManualRemnant({
                            profileId: manualRemProfile,
                            finishCode: manualRemFinish,
                            lengthMm: manualRemLen,
                            note: manualRemNote,
                          });
                          setManualRemNote('');
                        }}
                        className="cursor-pointer rounded border border-emerald-500/50 bg-emerald-600/20 px-2.5 py-1 font-medium text-emerald-300 hover:bg-emerald-600/30"
                      >
                        + Přidat zbytek
                      </button>
                    </div>

                    {remnants.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {remnants.map((rem) => {
                          const isReused = useWarehouseRemnants && remnantOpt.consumedRemnantIds.includes(rem.id);
                          return (
                            <span
                              key={rem.id}
                              className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[10px] ${
                                isReused
                                  ? 'border-emerald-500/60 bg-emerald-600/20 text-emerald-300'
                                  : isDark
                                    ? 'border-slate-600 bg-slate-800/70 text-slate-300'
                                    : 'border-slate-300 bg-slate-100 text-slate-700'
                              }`}
                            >
                              <span
                                className="h-2 w-2 rounded-full border border-slate-500/40"
                                style={{ backgroundColor: rem.finishHex }}
                              />
                              <span>{rem.profileId} {rem.finishCode} · <strong>{rem.lengthMm} mm</strong></span>
                              {isReused && <span className="font-sans font-semibold">(využito)</span>}
                              <button
                                type="button"
                                aria-label={`Odstranit zbytek ${rem.lengthMm} mm`}
                                onClick={() => onDeleteRemnant(rem.id)}
                                className="cursor-pointer opacity-70 hover:text-rose-400 hover:opacity-100"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Vizuální nářezové plány podle systému + barvy */}
                  <div className="space-y-4">
                    {displayedCuttingPlan.groups.map((group) => (
                      <div key={group.groupKey} className={`rounded-lg border p-4 space-y-3 break-inside-avoid print:border-slate-500 ${borderCls}`}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs font-semibold">
                            <span
                              className="h-3.5 w-3.5 rounded-full border border-slate-500/50"
                              style={{ backgroundColor: group.finishHex }}
                            />
                            <span>{group.profileId}</span>
                            <span className="rounded border border-slate-500/30 px-1.5 py-0.5 font-mono text-[10px]">
                              {group.finishCode} · {group.finishLabel}
                            </span>
                          </div>
                          <div className="flex gap-3 font-mono text-[11px] opacity-80">
                            <span>{group.totalBars} nových tyčí</span>
                            <span>{group.totalCuts} řezů</span>
                            <span>Odpad {group.wastePct} % ({group.totalWasteMm} mm)</span>
                          </div>
                        </div>

                        <div className="space-y-2">
                          {group.bars.map((bar) => {
                            let cursorMm = 0;
                            const remUsed = useWarehouseRemnants
                              ? remnantOpt.allocatedBarMap[`${group.groupKey}:${bar.barNumber}`]
                              : undefined;
                            return (
                              <div key={bar.barNumber} className="space-y-1">
                                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono">
                                  <span className="flex items-center gap-1.5">
                                    <span>Tyč #{bar.barNumber} ({bar.stockLengthMm} mm)</span>
                                    {remUsed && (
                                      <span className="rounded bg-emerald-600/25 px-1.5 py-0.5 font-sans text-[9px] font-semibold text-emerald-400">
                                        Zbytek ze skladu ({remUsed.sourceQuoteNumber})
                                      </span>
                                    )}
                                  </span>
                                  <span>
                                    Využito {bar.usedMm} mm ({bar.fillPct} %) · Zbytek {bar.wasteMm} mm
                                  </span>
                                </div>
                                <svg viewBox="0 0 600 26" className="h-7 w-full rounded border border-slate-500/40 bg-slate-800/40">
                                  {bar.cuts.map((cut, cIdx) => {
                                    const startX = (cursorMm / bar.stockLengthMm) * 600;
                                    const segW = Math.max(2, (cut.lengthMm / bar.stockLengthMm) * 600);
                                    cursorMm += cut.lengthMm + group.sawKerfMm;
                                    const color = originColor(cut.originCode);
                                    return (
                                      <g key={`${cut.originCode}-${cut.partCode}-${cIdx}`}>
                                        <rect
                                          x={startX}
                                          y="1"
                                          width={Math.max(1, segW - 0.6)}
                                          height="24"
                                          fill={color}
                                          rx="1"
                                        >
                                          <title>
                                            {cut.originCode} ({cut.originLabel}) · {cut.labelCs}: {cut.lengthMm} mm ({cut.leftAngleDeg}°/{cut.rightAngleDeg}°)
                                          </title>
                                        </rect>
                                        {segW >= 34 && (
                                          <text
                                            x={startX + segW * 0.5}
                                            y="16"
                                            textAnchor="middle"
                                            fontSize="7.5"
                                            fontFamily="monospace"
                                            fontWeight="bold"
                                            fill="#ffffff"
                                          >
                                            {cut.originCode}:{cut.lengthMm}
                                          </text>
                                        )}
                                      </g>
                                    );
                                  })}
                                </svg>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Souhrnná objednávka skel */}
                  <div className={`overflow-x-auto rounded-lg border break-inside-avoid print:border-slate-500 ${borderCls}`}>
                    <div className={`border-b px-3 py-2 text-xs font-semibold ${borderCls}`}>
                      Souhrnná objednávka skel pro sklárnu ({consolidatedGlass.length} položek)
                    </div>
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className={isDark ? 'bg-slate-800/80 text-slate-300' : 'bg-slate-100 text-slate-700'}>
                        <tr>
                          <th className="px-3 py-1.5">Typ skla</th>
                          <th className="px-3 py-1.5 text-right">Rozměr (mm)</th>
                          <th className="px-3 py-1.5 text-right">Ks</th>
                          <th className="px-3 py-1.5 text-right">Plocha/ks</th>
                          <th className="px-3 py-1.5 text-right">Celkem m²</th>
                          <th className="px-3 py-1.5">Pozice</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-500/20">
                        {consolidatedGlass.map((row) => (
                          <tr key={row.key}>
                            <td className="px-3 py-1.5">{row.glassLabel}</td>
                            <td className="px-3 py-1.5 text-right font-mono">
                              {row.widthMm} × {row.heightMm} × {row.thicknessMm}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono font-semibold">{row.quantity}</td>
                            <td className="px-3 py-1.5 text-right font-mono">{row.unitAreaM2} m²</td>
                            <td className="px-3 py-1.5 text-right font-mono font-semibold">{row.totalAreaM2} m²</td>
                            <td className="px-3 py-1.5 font-mono text-[10px] opacity-80">{row.origins.join(', ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Souhrnná objednávka kování a doplňků */}
                  <div className={`overflow-x-auto rounded-lg border break-inside-avoid print:border-slate-500 ${borderCls}`}>
                    <div className={`border-b px-3 py-2 text-xs font-semibold ${borderCls}`}>
                      Souhrnná objednávka kování, sítí, příček a doplňků ({consolidatedHardware.length} položek)
                    </div>
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className={isDark ? 'bg-slate-800/80 text-slate-300' : 'bg-slate-100 text-slate-700'}>
                        <tr>
                          <th className="px-3 py-1.5">Kód</th>
                          <th className="px-3 py-1.5">Položka</th>
                          <th className="px-3 py-1.5 text-right">Celkové množství</th>
                          <th className="px-3 py-1.5">Pozice</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-500/20">
                        {consolidatedHardware.map((row) => (
                          <tr key={row.code}>
                            <td className="px-3 py-1.5 font-mono text-[11px]">{row.code}</td>
                            <td className="px-3 py-1.5">{row.labelCs}</td>
                            <td className="px-3 py-1.5 text-right font-mono font-semibold">
                              {row.quantity} {row.unit}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[10px] opacity-80">{row.origins.join(', ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {activeTab === 'workshop' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
                <div className="text-xs opacity-75">
                  Tiskový štítek obsahuje rozměry pro řezání skel, profilů a kontrolní seznam kování pro dílnu.
                </div>
                <select
                  className={`rounded border px-2 py-1 text-xs ${isDark ? 'border-[#3c4a61] bg-[#161b23]' : 'border-slate-300 bg-white'}`}
                  value={selectedLabelPosId}
                  onChange={(e) => setSelectedLabelPosId(e.target.value)}
                >
                  <option value="all">Všechny pozice ({positions.length})</option>
                  {positions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} – {p.label}
                    </option>
                  ))}
                </select>
              </div>

              {labelPositions.length === 0 ? (
                <div className={`rounded-lg border border-dashed p-8 text-center text-xs ${borderCls}`}>
                  Nejprve přidejte alespoň jednu pozici do zakázky pro vygenerování výrobního štítku.
                </div>
              ) : (
                <div className="grid gap-4">
                  {labelPositions.map((pos) => (
                    <div
                      key={pos.id}
                      className={`rounded-lg border-2 p-4 space-y-3 break-inside-avoid print:border-slate-900 print:bg-white ${borderCls}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-500/30 pb-3">
                        <div className="flex items-start gap-3">
                          <PositionMiniElevation pos={pos} />
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-mono font-bold text-white">
                                {pos.code}
                              </span>
                              <span className="text-sm font-bold">{pos.label}</span>
                              <span className="rounded border border-slate-500/40 px-1.5 py-0.5 text-[10px] font-mono">
                                {pos.quantity} ks
                              </span>
                            </div>
                            <div className="mt-1 text-[11px] opacity-80">
                              Zakázka: <strong>{settings.quoteNumber}</strong> · {settings.projectTitle}
                              {pos.roomNote ? ` · ${pos.roomNote}` : ''}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-2 text-[11px] font-mono">
                              <span>{pos.widthMm}×{pos.heightMm}×{pos.depthMm} mm</span>
                              <span>· Povrch: {pos.finishCode}</span>
                              <span>· {pos.massKg} kg</span>
                              <span className={`rounded px-1.5 py-0.2 font-bold ${energyBadgeColor(pos.energyClass)}`}>
                                Uw {pos.uwWPerM2K.toFixed(2)} ({pos.energyClass})
                              </span>
                            </div>
                          </div>
                        </div>
                        <DeterministicBarcode seed={`${settings.quoteNumber}-${pos.code}-${pos.profileId}`} />
                      </div>

                      <div className="grid gap-3 md:grid-cols-2 text-[11px]">
                        <div>
                          <div className="font-semibold uppercase tracking-wide opacity-75 mb-1">
                            Zasklení (výrobní rozměr)
                          </div>
                          <table className="w-full border border-slate-500/25">
                            <tbody>
                              {pos.glassCuts.map((g) => (
                                <tr key={g.id} className="border-b border-slate-500/20">
                                  <td className="px-2 py-1">{g.labelCs}</td>
                                  <td className="px-2 py-1 font-mono text-right">
                                    {g.widthMm}×{g.heightMm}×{g.thicknessMm} mm
                                  </td>
                                  <td className="px-2 py-1 font-mono text-right">{g.quantity} ks</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <div className="font-semibold uppercase tracking-wide opacity-75 mt-2 mb-1">
                            Nářez profilů (souhrn)
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {pos.cuttingItems.map((c, idx) => (
                              <span
                                key={`${c.code}-${idx}`}
                                className="rounded border border-slate-500/30 px-1.5 py-0.5 font-mono text-[10px]"
                              >
                                {c.labelCs}: {c.lengthMm} mm ({c.leftAngleDeg}°/{c.rightAngleDeg}°)
                              </span>
                            ))}
                          </div>
                        </div>

                        <div>
                          <div className="font-semibold uppercase tracking-wide opacity-75 mb-1">
                            Kontrolní seznam kování pro dílnu
                          </div>
                          <table className="w-full border border-slate-500/25">
                            <tbody>
                              {pos.hardwareKit.map((item) => (
                                <tr key={item.code} className="border-b border-slate-500/20">
                                  <td className="px-2 py-1">
                                    <span className="inline-block mr-1.5 h-3 w-3 rounded-sm border border-slate-500/60 align-middle" />
                                    {item.labelCs}
                                  </td>
                                  <td className="px-2 py-1 font-mono text-right whitespace-nowrap">
                                    {item.quantity} {item.unit}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'dossier' && (() => {
            const activeMeta =
              CORTIZO_ORDER_STATUS_META.find((m) => m.id === activeStatus) ?? CORTIZO_ORDER_STATUS_META[0]!;
            const vsDigits = settings.quoteNumber.replace(/\D+/g, '') || '2025001';
            return (
              <div className="space-y-6 print:space-y-4">
                <div className="flex items-center justify-between rounded border border-violet-500/40 bg-violet-600/15 px-3 py-2 text-xs print:hidden">
                  <span>
                    Kompletní tiskový balíček zakázky <strong>{settings.quoteNumber}</strong> připraven k exportu do PDF přes Tisk / PDF (titulní list → harmonogram & záloha → nabídka → nářez 6 m & objednávka → štítky).
                  </span>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="flex cursor-pointer items-center gap-1 rounded bg-violet-600 px-3 py-1 text-xs font-medium text-white hover:bg-violet-500"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    Vytisknout celý balíček
                  </button>
                </div>

                {/* 1. Titulní strana */}
                <section className={`rounded-lg border-2 p-6 space-y-4 print:border-slate-900 print:bg-white ${borderCls}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-500/30 pb-4">
                    <div>
                      <div className="text-[11px] font-mono uppercase tracking-widest opacity-60">
                        Kompletní výrobní a obchodní dokumentace
                      </div>
                      <h3 className="mt-1 text-xl font-bold">{settings.projectTitle}</h3>
                      <p className="mt-0.5 text-xs opacity-80">
                        {settings.companyName} · IČO {settings.companyIco} · {settings.companyAddress}
                      </p>
                    </div>
                    <div className="text-right">
                      <div className="font-mono text-sm font-bold">{settings.quoteNumber}</div>
                      <span className={`mt-1 inline-block rounded px-2 py-0.5 text-[10px] font-bold ${activeMeta.badgeClass}`}>
                        {activeMeta.labelCs}
                      </span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs md:grid-cols-4">
                    <div className={`rounded border p-3 ${borderCls}`}>
                      <div className="text-[10px] opacity-70">Odběratel</div>
                      <div className="mt-0.5 font-semibold">{settings.customerName || '—'}</div>
                    </div>
                    <div className={`rounded border p-3 ${borderCls}`}>
                      <div className="text-[10px] opacity-70">Pozic / kusů</div>
                      <div className="mt-0.5 font-mono font-bold">
                        {totals.positionCount} / {totals.totalQuantity} ks ({totals.totalAreaM2} m²)
                      </div>
                    </div>
                    <div className={`rounded border p-3 ${borderCls}`}>
                      <div className="text-[10px] opacity-70">Celkem s DPH ({settings.vatRatePct}%)</div>
                      <div className="mt-0.5 font-mono font-bold text-emerald-500">
                        {formatCzk(totals.grandTotalIncVatCzk)}
                      </div>
                    </div>
                    <div className={`rounded border p-3 ${borderCls}`}>
                      <div className="text-[10px] opacity-70">Vážený průměr Uw</div>
                      <div className="mt-0.5 font-mono font-bold">
                        {totals.avgUwWPerM2K > 0 ? `${totals.avgUwWPerM2K.toFixed(2)} W/m²K` : '—'}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex-1 grid gap-3 text-xs md:grid-cols-3">
                      <div className={`rounded border p-2.5 ${borderCls}`}>
                        <span className="opacity-70">Termín výroby:</span>{' '}
                        <strong className="font-mono">{settings.productionDate || '—'}</strong>
                      </div>
                      <div className={`rounded border p-2.5 ${borderCls}`}>
                        <span className="opacity-70">Termín montáže:</span>{' '}
                        <strong className="font-mono">{settings.mountDate || '—'}</strong>
                      </div>
                      <div className={`rounded border p-2.5 ${borderCls}`}>
                        <span className="opacity-70">Záloha ({settings.depositPct}% · VS {vsDigits}):</span>{' '}
                        <strong className="font-mono text-emerald-500">{formatCzk(totals.depositIncVatCzk)}</strong>
                      </div>
                      <div className={`rounded border p-2.5 md:col-span-3 ${borderCls}`}>
                        <span className="opacity-70">NZÚ ({nzuCalc.programLabelCs}):</span>{' '}
                        <strong className={nzuCalc.eligible ? 'text-emerald-500' : 'text-amber-400'}>
                          {nzuCalc.eligible
                            ? `splňuje Uw ≤ ${nzuCalc.maxUwAllowed.toFixed(2)} · orientační podpora ${formatCzk(nzuCalc.supportCzk)} · úspora ${formatCzk(nzuCalc.annualSavingsCzk)}/rok`
                            : `nesplňuje limit Uw ≤ ${nzuCalc.maxUwAllowed.toFixed(2)}`}
                        </strong>
                      </div>
                    </div>
                    <SpaydQrCode
                      bankAccount={settings.bankAccount}
                      amountCzk={totals.depositIncVatCzk}
                      variableSymbol={vsDigits}
                      dueDateIso={settings.depositDueDate}
                      messageCs={`Zaloha ${settings.quoteNumber}`}
                      sizePx={90}
                    />
                  </div>
                </section>

                {/* 2. Rekapitulace pozic */}
                <section className={`rounded-lg border p-4 space-y-2 print:break-before-page print:border-slate-500 ${borderCls}`}>
                  <h4 className="text-xs font-bold uppercase tracking-wide">
                    1. Soupis pozic cenové nabídky ({positions.length} pozic)
                  </h4>
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className={isDark ? 'bg-slate-800/70' : 'bg-slate-100'}>
                      <tr>
                        <th className="px-2 py-1">Poz.</th>
                        <th className="px-2 py-1">Popis / rozměr / povrch</th>
                        <th className="px-2 py-1 text-right">Uw</th>
                        <th className="px-2 py-1 text-right">Ks</th>
                        <th className="px-2 py-1 text-right">Celkem bez DPH</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-500/20">
                      {positions.map((p) => {
                        const unit = computeAdjustedUnitPriceExVat(p, settings);
                        return (
                          <tr key={p.id}>
                            <td className="px-2 py-1 font-mono font-semibold">{p.code}</td>
                            <td className="px-2 py-1">
                              {p.label} ({p.widthMm}×{p.heightMm} mm) · {p.finishCode}
                              {p.finishInteriorCode && p.finishInteriorCode !== p.finishCode
                                ? `/${p.finishInteriorCode}`
                                : ''}
                            </td>
                            <td className="px-2 py-1 text-right font-mono">{p.uwWPerM2K.toFixed(2)}</td>
                            <td className="px-2 py-1 text-right font-mono">{p.quantity}</td>
                            <td className="px-2 py-1 text-right font-mono font-semibold">
                              {formatCzk(unit * p.quantity)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </section>

                {/* 3. Globální nářez 6000 mm a objednávka */}
                <section className={`rounded-lg border p-4 space-y-2 print:break-before-page print:border-slate-500 ${borderCls}`}>
                  <h4 className="text-xs font-bold uppercase tracking-wide">
                    2. Nářez 6000 mm ({cuttingPlan.totalBars} tyčí, odpad {cuttingPlan.wastePct} %) & objednávka skel ({totalGlassAreaM2} m²)
                  </h4>
                  <div className="text-[11px] opacity-80">
                    Skupiny tyčí: {cuttingPlan.groups.map((g) => `${g.profileId} ${g.finishCode} (${g.totalBars} ks)`).join(' · ') || '—'}
                  </div>
                  <div className="text-[11px] opacity-80">
                    Kování celkem: {consolidatedHardware.length} položek · Skel celkem: {consolidatedGlass.reduce((a, r) => a + r.quantity, 0)} tabulí
                    {useWarehouseRemnants && remnantOpt.savedBars > 0 && (
                      <> · <strong className="text-emerald-500">Ušetřeno {remnantOpt.savedBars} nových tyčí díky skladu zbytků</strong></>
                    )}
                  </div>
                </section>

                {/* 4. Výrobní štítky */}
                {positions.length > 0 && (
                  <section className="space-y-2 print:break-before-page">
                    <h4 className="text-xs font-bold uppercase tracking-wide">
                      3. Výrobní štítky pro dílnu
                    </h4>
                    <div className="grid gap-3 md:grid-cols-2">
                      {positions.map((pos) => (
                        <div key={`dos-${pos.id}`} className={`rounded border p-3 text-[11px] break-inside-avoid print:border-slate-900 ${borderCls}`}>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-bold">{pos.code} · {pos.label} ({pos.quantity} ks)</div>
                              <div className="font-mono text-[10px] opacity-80">
                                {pos.widthMm}×{pos.heightMm} mm · {pos.finishCode}
                                {pos.finishInteriorCode && pos.finishInteriorCode !== pos.finishCode
                                  ? `/${pos.finishInteriorCode}`
                                  : ''}{' '}
                                · {pos.massKg} kg · Uw {pos.uwWPerM2K.toFixed(2)}
                              </div>
                            </div>
                            <DeterministicBarcode seed={`${settings.quoteNumber}-${pos.code}`} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
