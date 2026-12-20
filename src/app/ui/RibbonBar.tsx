import { useState } from 'react';
import {
  Box,
  ChevronDown,
  Circle,
  Compass,
  Download,
  Eye,
  FileCode2,
  FolderOpen,
  Grid3x3,
  Layers,
  Moon,
  MousePointer2,
  Move3d,
  PanelLeft,
  PanelRight,
  PenTool,
  Play,
  Redo2,
  Ruler,
  Scissors,
  Square,
  Sun,
  Trash2,
  Undo2,
  Wrench,
} from 'lucide-react';
import type { SelectionMode } from '../../render/types';
import type { ExportFormatId, SamplePresetId } from '../cadController';
import type { NavigationPreset, WorkspaceTheme } from '../workspacePrefs';

export type RibbonTabId =
  | 'design'
  | 'sketch'
  | 'assembly'
  | 'inspect'
  | 'manufacture'
  | 'drawings';

interface RibbonBarProps {
  readonly activeTab: RibbonTabId;
  readonly onSelectTab: (tab: RibbonTabId) => void;
  readonly sketchMode: boolean;
  readonly onToggleSketchMode: () => void;
  readonly theme: WorkspaceTheme;
  readonly onToggleTheme: () => void;
  readonly navMode: NavigationPreset;
  readonly onChangeNavMode: (mode: NavigationPreset) => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly selectionMode: SelectionMode;
  readonly onSelectionMode: (mode: SelectionMode) => void;
  readonly showEdges: boolean;
  readonly onToggleEdges: () => void;
  readonly wireframe: boolean;
  readonly onToggleWireframe: () => void;
  readonly showGrid: boolean;
  readonly onToggleGrid: () => void;
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly onToggleLeft: () => void;
  readonly onToggleRight: () => void;
  readonly onLoadPreset: (preset: SamplePresetId) => void;
  readonly onExport: (fmt: ExportFormatId) => void;
  readonly onOpenRightTab: (tab: 'params' | 'profiles' | 'cam' | 'exchange' | 'json' | 'layers') => void;
  readonly onRunSketchSolver: () => void;
  readonly onSimulateSampleToolpath: () => void;
  readonly onClearToolpath: () => void;
}

export function RibbonBar(props: RibbonBarProps) {
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  const isDark = props.theme === 'dark';
  const surface = isDark ? 'bg-[#1b212c] border-slate-700/80 text-slate-200' : 'bg-[#f4f6f9] border-slate-300 text-slate-800';
  const subBar = isDark ? 'bg-[#151a23] border-slate-700/80' : 'bg-white border-slate-200';
  const muted = isDark ? 'text-slate-400 hover:text-slate-100' : 'text-slate-600 hover:text-slate-950';
  const btn = isDark
    ? 'hover:bg-slate-700/80 text-slate-200 disabled:opacity-35'
    : 'hover:bg-slate-200/80 text-slate-700 disabled:opacity-35';
  const btnActive = isDark
    ? 'bg-blue-600/30 text-blue-200 ring-1 ring-blue-500/50'
    : 'bg-blue-600 text-white';

  const tabs: ReadonlyArray<{ readonly id: RibbonTabId; readonly label: string; readonly contextual?: boolean }> = [
    { id: 'design', label: 'Návrh' },
    { id: 'sketch', label: 'Skica', contextual: props.sketchMode },
    { id: 'assembly', label: 'Sestava' },
    { id: 'inspect', label: 'Kontrola' },
    { id: 'manufacture', label: 'Výroba' },
    { id: 'drawings', label: 'Výkresy' },
  ];

  const groupCls = `flex items-center gap-1 border-r pr-2.5 mr-1 ${isDark ? 'border-slate-700/80' : 'border-slate-200'}`;
  const actionCls = `flex cursor-pointer flex-col items-center justify-center rounded px-2 py-1 text-[10px] font-medium transition-colors whitespace-nowrap shrink-0 ${btn}`;

  return (
    <header className={`relative z-30 flex flex-col border-b select-none ${surface}`}>
      {/* Horní řádek: karty podle úlohy + rychlé příkazy + téma + navigace */}
      <div className="flex h-8 items-center justify-between gap-2 px-2">
        <div className="flex items-center gap-1 overflow-x-auto">
          <span className="mr-2 flex items-center gap-1.5 pr-2 text-xs font-semibold tracking-tight whitespace-nowrap shrink-0 border-r border-slate-300/60">
            <Compass className={`h-4 w-4 ${isDark ? 'text-blue-400' : 'text-blue-600'}`} />
            <span>Parametric CAD</span>
          </span>

          <nav aria-label="Pás karet CAD" className="flex items-center gap-0.5">
            {tabs.map((tab) => {
              const active = props.activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => props.onSelectTab(tab.id)}
                  className={`cursor-pointer rounded-t px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? isDark
                        ? 'bg-[#151a23] text-white border-b-2 border-blue-400'
                        : 'bg-white text-slate-950 border-b-2 border-blue-600'
                      : tab.contextual
                        ? isDark
                          ? 'bg-emerald-900/50 text-emerald-200'
                          : 'bg-emerald-100 text-emerald-900'
                        : muted
                  }`}
                >
                  {tab.label}
                  {tab.contextual ? ' *' : ''}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            title="Zpět (Ctrl+Z)"
            disabled={!props.canUndo}
            onClick={props.onUndo}
            className={`cursor-pointer rounded p-1 ${btn}`}
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Vpřed (Ctrl+Y)"
            disabled={!props.canRedo}
            onClick={props.onRedo}
            className={`cursor-pointer rounded p-1 ${btn}`}
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>

          <select
            aria-label="Režim navigace viewportu"
            title="Předvolba ovládání myši (Fusion / AutoCAD)"
            value={props.navMode}
            onChange={(e) => props.onChangeNavMode(e.target.value as NavigationPreset)}
            className={`ml-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
              isDark
                ? 'border-slate-600 bg-slate-800 text-slate-200'
                : 'border-slate-300 bg-white text-slate-700'
            }`}
          >
            <option value="fusion">Nav: Fusion</option>
            <option value="autocad">Nav: AutoCAD</option>
          </select>

          <button
            type="button"
            title={props.theme === 'dark' ? 'Přepnout na světlé téma' : 'Přepnout na tmavé téma'}
            onClick={props.onToggleTheme}
            className={`cursor-pointer rounded p-1 ${btn}`}
          >
            {isDark ? <Sun className="h-3.5 w-3.5 text-amber-300" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            title="Zobrazit/skrýt levý prohlížeč"
            onClick={props.onToggleLeft}
            className={`cursor-pointer rounded p-1 ${props.leftOpen ? btnActive : btn}`}
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Zobrazit/skrýt pravý inspektor"
            onClick={props.onToggleRight}
            className={`cursor-pointer rounded p-1 ${props.rightOpen ? btnActive : btn}`}
          >
            <PanelRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Druhý řádek: skupiny příkazů aktivní karty */}
      <div className={`flex min-h-[52px] items-center gap-1 overflow-x-auto border-t px-2.5 py-1 ${subBar}`}>
        {props.activeTab === 'design' && (
          <>
            <div className={groupCls}>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setPresetMenuOpen((v) => !v);
                    setExportMenuOpen(false);
                  }}
                  className={actionCls}
                >
                  <span className="flex items-center gap-0.5">
                    <FolderOpen className="h-4 w-4" />
                    <ChevronDown className="h-3 w-3" />
                  </span>
                  <span>Modely</span>
                </button>
                {presetMenuOpen && (
                  <div
                    className={`absolute top-full left-0 z-40 mt-1 w-56 rounded border py-1 text-xs shadow-lg ${
                      isDark ? 'border-slate-600 bg-slate-800 text-slate-100' : 'border-slate-300 bg-white text-slate-800'
                    }`}
                  >
                    {[
                      { id: 'block-with-hole-filleted' as const, label: 'Kvádr s otvorem a zaoblením' },
                      { id: 'block-with-hole' as const, label: 'Kvádr s otvorem' },
                      { id: 'bearing-bracket' as const, label: 'Ložiskový držák' },
                    ].map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          props.onLoadPreset(p.id);
                          setPresetMenuOpen(false);
                        }}
                        className={`block w-full cursor-pointer px-3 py-1.5 text-left ${isDark ? 'hover:bg-slate-700' : 'hover:bg-slate-100'}`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  props.onToggleSketchMode();
                  props.onSelectTab('sketch');
                }}
                className={actionCls}
              >
                <PenTool className="h-4 w-4" />
                <span>Nová skica</span>
              </button>
              <button
                type="button"
                onClick={() => props.onOpenRightTab('profiles')}
                className={actionCls}
              >
                <Box className="h-4 w-4" />
                <span>Profily Cortizo</span>
              </button>
            </div>

            <div className={groupCls}>
              {(
                [
                  { id: 'auto' as const, label: 'Auto' },
                  { id: 'face' as const, label: 'Plochy' },
                  { id: 'edge' as const, label: 'Hrany' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => props.onSelectionMode(m.id)}
                  className={`flex cursor-pointer flex-col items-center rounded px-2 py-1 text-[10px] font-medium ${
                    props.selectionMode === m.id ? btnActive : btn
                  }`}
                >
                  <MousePointer2 className="h-4 w-4" />
                  <span>{m.label}</span>
                </button>
              ))}
            </div>

            <div className={groupCls}>
              <button
                type="button"
                onClick={props.onToggleEdges}
                className={`flex cursor-pointer flex-col items-center rounded px-2 py-1 text-[10px] font-medium ${
                  props.showEdges ? btnActive : btn
                }`}
              >
                <Square className="h-4 w-4" />
                <span>Hrany</span>
              </button>
              <button
                type="button"
                onClick={props.onToggleWireframe}
                className={`flex cursor-pointer flex-col items-center rounded px-2 py-1 text-[10px] font-medium ${
                  props.wireframe ? btnActive : btn
                }`}
              >
                <Layers className="h-4 w-4" />
                <span>Drát</span>
              </button>
              <button
                type="button"
                onClick={props.onToggleGrid}
                className={`flex cursor-pointer flex-col items-center rounded px-2 py-1 text-[10px] font-medium ${
                  props.showGrid ? btnActive : btn
                }`}
              >
                <Grid3x3 className="h-4 w-4" />
                <span>Mřížka</span>
              </button>
            </div>

            <button type="button" onClick={() => props.onOpenRightTab('params')} className={actionCls}>
              <Wrench className="h-4 w-4" />
              <span>Parametry</span>
            </button>
          </>
        )}

        {props.activeTab === 'sketch' && (
          <>
            <div className={groupCls}>
              <button
                type="button"
                onClick={props.onToggleSketchMode}
                className={`flex cursor-pointer flex-col items-center rounded px-2.5 py-1 text-[10px] font-medium ${
                  props.sketchMode ? btnActive : btn
                }`}
              >
                <PenTool className="h-4 w-4" />
                <span>{props.sketchMode ? 'Ukončit skicu' : 'Zahájit skicu'}</span>
              </button>
            </div>
            <div className={groupCls}>
              <button type="button" onClick={() => props.onOpenRightTab('layers')} className={actionCls}>
                <Move3d className="h-4 w-4" />
                <span>Úsečka</span>
              </button>
              <button type="button" onClick={() => props.onOpenRightTab('layers')} className={actionCls}>
                <Square className="h-4 w-4" />
                <span>Obdélník</span>
              </button>
              <button type="button" onClick={() => props.onOpenRightTab('layers')} className={actionCls}>
                <Circle className="h-4 w-4" />
                <span>Kružnice</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                props.onRunSketchSolver();
                props.onOpenRightTab('layers');
              }}
              className={actionCls}
            >
              <Play className="h-4 w-4" />
              <span>Vyřešit vazby</span>
            </button>
          </>
        )}

        {props.activeTab === 'assembly' && (
          <>
            <div className={groupCls}>
              <button type="button" onClick={() => props.onOpenRightTab('cam')} className={actionCls}>
                <Scissors className="h-4 w-4" />
                <span>Cutting list</span>
              </button>
              <button type="button" onClick={() => props.onOpenRightTab('profiles')} className={actionCls}>
                <Box className="h-4 w-4" />
                <span>Katalog profilů</span>
              </button>
            </div>
            <span className={`text-[11px] ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
              Ukázková sestava okenního rámu se 45° rohy a T-příčníkem je k dispozici v prohlížeči vlevo i v modulu Výroba.
            </span>
          </>
        )}

        {props.activeTab === 'inspect' && (
          <>
            <div className={groupCls}>
              <button type="button" onClick={() => props.onSelectionMode('face')} className={actionCls}>
                <MousePointer2 className="h-4 w-4" />
                <span>Vybrat plochu</span>
              </button>
              <button type="button" onClick={() => props.onSelectionMode('edge')} className={actionCls}>
                <Ruler className="h-4 w-4" />
                <span>Vybrat hranu</span>
              </button>
            </div>
            <button type="button" onClick={() => props.onOpenRightTab('params')} className={actionCls}>
              <Eye className="h-4 w-4" />
              <span>Inspektor</span>
            </button>
          </>
        )}

        {props.activeTab === 'manufacture' && (
          <>
            <div className={groupCls}>
              <button type="button" onClick={() => props.onOpenRightTab('cam')} className={actionCls}>
                <Scissors className="h-4 w-4" />
                <span>CAM / G-kód</span>
              </button>
              <button type="button" onClick={props.onSimulateSampleToolpath} className={actionCls}>
                <Play className="h-4 w-4 text-emerald-600" />
                <span>Simulovat dráhu</span>
              </button>
              <button type="button" onClick={props.onClearToolpath} className={actionCls}>
                <Trash2 className="h-4 w-4" />
                <span>Skrýt dráhu</span>
              </button>
            </div>
            <span className={`text-[11px] font-medium ${isDark ? 'text-amber-300' : 'text-amber-800'}`}>
              Uživatelské parametry CAM nejsou ověřeny pro stroj — před spuštěním zkontrolujte G-kód.
            </span>
          </>
        )}

        {props.activeTab === 'drawings' && (
          <>
            <div className={groupCls}>
              <button type="button" onClick={() => props.onExport('dxf')} className={actionCls}>
                <FileCode2 className="h-4 w-4" />
                <span>Export DXF</span>
              </button>
              <button type="button" onClick={() => props.onExport('svg')} className={actionCls}>
                <FileCode2 className="h-4 w-4" />
                <span>Export SVG</span>
              </button>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen((v) => !v);
                    setPresetMenuOpen(false);
                  }}
                  className={actionCls}
                >
                  <span className="flex items-center gap-0.5">
                    <Download className="h-4 w-4" />
                    <ChevronDown className="h-3 w-3" />
                  </span>
                  <span>3D formáty</span>
                </button>
                {exportMenuOpen && (
                  <div
                    className={`absolute top-full left-0 z-40 mt-1 w-40 rounded border py-1 text-xs shadow-lg ${
                      isDark ? 'border-slate-600 bg-slate-800 text-slate-100' : 'border-slate-300 bg-white text-slate-800'
                    }`}
                  >
                    {(['step', 'iges', 'stl', 'obj'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => {
                          props.onExport(fmt);
                          setExportMenuOpen(false);
                        }}
                        className={`block w-full cursor-pointer px-3 py-1.5 text-left uppercase ${isDark ? 'hover:bg-slate-700' : 'hover:bg-slate-100'}`}
                      >
                        Export {fmt.toUpperCase()}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <button type="button" onClick={() => props.onOpenRightTab('exchange')} className={actionCls}>
              <FolderOpen className="h-4 w-4" />
              <span>Import / Export</span>
            </button>
          </>
        )}
      </div>
    </header>
  );
}
