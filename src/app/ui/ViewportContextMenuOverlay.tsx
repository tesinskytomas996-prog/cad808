import { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  Cpu,
  Play,
  Ruler,
  ShieldCheck,
  Sliders,
  Wrench,
} from 'lucide-react';
import type { MultiAxisCollisionReport } from '../../extensions/manufacturing/multiAxisDigitalTwinGuard';
import type { ContextMenuCategory, ResolvedViewportContextMenu } from '../viewportContextMenu';
import type { ViewportPickedProfileInspection } from '../viewportEventCoordinator';

export interface ViewportContextMenuOverlayProps {
  readonly isOpen: boolean;
  readonly isDark: boolean;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly menu: ResolvedViewportContextMenu;
  readonly onSelectAction: (actionId: string) => void;
  readonly onClose: () => void;
  readonly collisionReport: MultiAxisCollisionReport | null;
  readonly onDismissReport: () => void;
  readonly profileInspection?: ViewportPickedProfileInspection | null;
  readonly onDismissInspection?: () => void;
  readonly measureModeActive?: boolean;
  readonly measurePointA?: readonly [number, number, number] | null;
  readonly measurePointB?: readonly [number, number, number] | null;
  readonly onClearMeasurement?: () => void;
  readonly onExitMeasureMode?: () => void;
}

function renderCategoryIcon(category: ContextMenuCategory) {
  switch (category) {
    case 'parametric':
      return <Sliders className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />;
    case 'cam':
      return <Wrench className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />;
    case 'collision':
      return <ShieldCheck className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />;
    case 'simulation':
      return <Cpu className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />;
    case 'measure':
      return <Ruler className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />;
    case 'view':
    default:
      return <Play className="h-3 w-3 opacity-70" aria-hidden="true" />;
  }
}

/**
 * Fusion-style plovoucí kontextová nabídka vázaná na pravé tlačítko myši
 * uvnitř 3D viewportu + přehledný kompaktní report multi-osé kontroly kolizí.
 */
export function ViewportContextMenuOverlay({
  isOpen,
  isDark,
  anchorX,
  anchorY,
  menu,
  onSelectAction,
  onClose,
  collisionReport,
  onDismissReport,
  profileInspection = null,
  onDismissInspection,
  measureModeActive = false,
  measurePointA = null,
  measurePointB = null,
  onClearMeasurement,
  onExitMeasureMode,
}: ViewportContextMenuOverlayProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (evt: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(evt.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  const panelSurface = isDark
    ? 'border-[#334054] bg-[#1a202b]/95 text-slate-100'
    : 'border-slate-300 bg-white/95 text-slate-900';
  const dividerCls = isDark ? 'border-[#2c3442]' : 'border-slate-200';
  const mutedCls = isDark ? 'text-slate-400' : 'text-slate-500';

  return (
    <>
      {isOpen && (
        <div
          ref={menuRef}
          role="menu"
          data-testid="viewport-context-menu"
          aria-label="Kontextová nabídka viewportu"
          style={{
            left: `${Math.max(12, anchorX)}px`,
            top: `${Math.max(12, anchorY)}px`,
          }}
          className={`absolute z-40 w-72 rounded-md border shadow-xl backdrop-blur-sm ${panelSurface}`}
        >
          <div className={`border-b px-3 py-2 ${dividerCls}`}>
            <p className="truncate text-xs font-semibold">{menu.headerTitle}</p>
            <p className={`truncate text-[10px] font-mono tabular-nums ${mutedCls}`}>
              {menu.subtitle}
            </p>
          </div>

          <div className="max-h-[62vh] overflow-y-auto py-1">
            {menu.groups.map((group, idx) => (
              <div
                key={group.id}
                className={idx > 0 ? `mt-1 border-t pt-1 ${dividerCls}` : ''}
              >
                <p className={`px-3 py-0.5 text-[10px] font-medium ${mutedCls}`}>
                  {group.title}
                </p>
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    data-testid={`ctx-action-${item.id}`}
                    onClick={() => {
                      onSelectAction(item.id);
                      onClose();
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      isDark ? 'hover:bg-blue-600/30' : 'hover:bg-blue-50'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {renderCategoryIcon(item.category)}
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.shortcutHint && (
                      <span className={`shrink-0 font-mono text-[10px] ${mutedCls}`}>
                        {item.shortcutHint}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {collisionReport && (
        <div
          data-testid="collision-guard-banner"
          className={`absolute top-12 left-3 z-30 w-80 rounded-md border p-2.5 text-xs shadow-lg backdrop-blur-sm ${panelSurface}`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              {collisionReport.safeToRun ? (
                <ShieldCheck className="h-4 w-4 text-emerald-500" aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden="true" />
              )}
              <span>
                {collisionReport.safeToRun
                  ? 'Digitální dvojče: bez kolizí'
                  : 'Varování digitálního dvojčete'}
              </span>
            </div>
            <button
              type="button"
              onClick={onDismissReport}
              aria-label="Zavřít hlášení kolizí"
              className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${
                isDark ? 'hover:bg-slate-700' : 'hover:bg-slate-200'
              }`}
            >
              Zavřít
            </button>
          </div>
          <p className={`mt-1 text-[11px] leading-snug ${mutedCls}`}>
            {collisionReport.summary_cs}
          </p>
          <p className={`mt-1 font-mono text-[10px] tabular-nums ${mutedCls}`}>
            Kroků: {collisionReport.checkedSteps} · Podvzorků: {collisionReport.checkedSubSamples} · Min. vůle:{' '}
            {collisionReport.minObservedClearanceMm} mm
          </p>
          {collisionReport.hazards.length > 0 && (
            <ul className="mt-1.5 max-h-28 space-y-1 overflow-y-auto border-t pt-1.5 text-[10px] leading-snug border-slate-500/30">
              {collisionReport.hazards.slice(0, 4).map((h) => (
                <li
                  key={h.id}
                  className={
                    h.severity === 'error'
                      ? isDark
                        ? 'text-rose-300'
                        : 'text-rose-700'
                      : isDark
                        ? 'text-amber-300'
                        : 'text-amber-800'
                  }
                >
                  • {h.message_cs}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {profileInspection && (
        <div
          data-testid="profile-integrity-hud"
          className={`absolute right-3 bottom-14 z-30 w-80 rounded-md border p-2.5 text-xs shadow-lg backdrop-blur-sm ${panelSurface}`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              <Cpu className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span className="truncate">
                Inspekce {profileInspection.partName} ({profileInspection.profileCode})
              </span>
            </div>
            {onDismissInspection && (
              <button
                type="button"
                onClick={onDismissInspection}
                aria-label="Zavřít inspekci profilu"
                className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${
                  isDark ? 'hover:bg-slate-700' : 'hover:bg-slate-200'
                }`}
              >
                Zavřít
              </button>
            )}
          </div>
          <div className={`mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 font-mono text-[10px] tabular-nums ${mutedCls}`}>
            <span>von Mises: {profileInspection.vonMisesStressMPa} MPa</span>
            <span>Mez kluzu: {profileInspection.yieldStrengthMPa} MPa</span>
            <span>Dilatace ΔL: {profileInspection.thermalExpansionMm} mm</span>
            <span>Bezpečnost SF: {profileInspection.safetyFactor}×</span>
          </div>
          <p className={`mt-1 truncate font-mono text-[10px] ${mutedCls}`}>
            Bod [{profileInspection.worldPointMm.join(', ')}] · rev #{profileInspection.revisionHash}
          </p>
        </div>
      )}

      {(measureModeActive || measurePointA) && (
        <div
          data-testid="viewport-measurement-hud"
          className={`absolute top-3 left-1/2 z-30 w-80 -translate-x-1/2 rounded-md border p-2.5 text-xs shadow-lg ${panelSurface}`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-cyan-400">
              <Ruler className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Měření ve 3D {measureModeActive ? '(aktivní)' : ''}</span>
            </div>
            <div className="flex items-center gap-1">
              {measurePointA && onClearMeasurement && (
                <button
                  type="button"
                  onClick={onClearMeasurement}
                  className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${
                    isDark ? 'hover:bg-slate-700' : 'hover:bg-slate-200'
                  }`}
                >
                  Vymazat
                </button>
              )}
              {measureModeActive && onExitMeasureMode && (
                <button
                  type="button"
                  onClick={onExitMeasureMode}
                  className="cursor-pointer rounded bg-cyan-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-cyan-500"
                >
                  Hotovo
                </button>
              )}
            </div>
          </div>
          {!measurePointA && (
            <p className={`mt-1 text-[11px] ${mutedCls}`}>
              Klikněte na první bod (A) na 3D modelu.
            </p>
          )}
          {measurePointA && !measurePointB && (
            <p className={`mt-1 font-mono text-[10px] ${mutedCls}`}>
              A: [{measurePointA.map((v) => Math.round(v)).join(', ')}] mm → klikněte na bod B.
            </p>
          )}
          {measurePointA && measurePointB && (() => {
            const dx = measurePointB[0] - measurePointA[0];
            const dy = measurePointB[1] - measurePointA[1];
            const dz = measurePointB[2] - measurePointA[2];
            const dist = Math.hypot(dx, dy, dz);
            return (
              <div className="mt-1.5 space-y-1 font-mono text-[10px] tabular-nums">
                <div className="text-sm font-semibold text-cyan-300">
                  Vzdálenost: {dist.toFixed(1)} mm
                </div>
                <div className={`flex justify-between ${mutedCls}`}>
                  <span>ΔX: {dx.toFixed(1)}</span>
                  <span>ΔY: {dy.toFixed(1)}</span>
                  <span>ΔZ: {dz.toFixed(1)}</span>
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </>
  );
}
