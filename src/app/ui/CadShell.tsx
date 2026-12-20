import { useEffect, useRef, useState } from 'react';
import {
  Grid3x3,
  Layers,
  Magnet,
  Maximize2,
  Square,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  generateContourToolpath,
  toViewportToolpathSegments,
  type ViewportToolpathSegment,
} from '../../extensions/cam';
import { CadViewport } from '../../render/cadViewport';
import type { CameraPreset, ViewportSnapshot } from '../../render/types';
import { CadController, type CadAppState, type ExportFormatId } from '../cadController';
import {
  loadWorkspacePreferences,
  saveWorkspacePreferences,
  type WorkspacePreferences,
} from '../workspacePrefs';
import { BrowserTree } from './BrowserTree';
import { CamPanel } from './CamPanel';
import {
  ArchitectureAndPluginsPanel,
  ExchangePanel,
  JsonPanel,
  ParametersPanel,
  ProfilePanel,
} from './DockPanels';
import { RibbonBar, type RibbonTabId } from './RibbonBar';
import { TimelineBar } from './TimelineBar';
import { ViewCube } from './ViewCube';

type RightTabId = 'params' | 'profiles' | 'cam' | 'exchange' | 'json' | 'layers';

/**
 * Hlavní prezentační shell profesionálního CAD prostředí (Krok 6 UX).
 * Žádná geometrická ani OCCT logika zde nežije — UI jen volá CadController a CadViewport.
 */
export function CadShell() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<CadController | null>(null);
  const viewportRef = useRef<CadViewport | null>(null);

  const [prefs, setPrefs] = useState<WorkspacePreferences>(() => loadWorkspacePreferences());
  const [state, setState] = useState<CadAppState | null>(null);
  const [viewportInfo, setViewportInfo] = useState<ViewportSnapshot | null>(null);
  const [cameraDir, setCameraDir] = useState<readonly [number, number, number]>([0.6, 0.45, 0.66]);
  const [cursorCoords, setCursorCoords] = useState<readonly [number, number, number]>([0, 0, 0]);
  const [ribbonTab, setRibbonTab] = useState<RibbonTabId>('design');
  const [rightTab, setRightTab] = useState<RightTabId>('params');
  const [sketchMode, setSketchMode] = useState(false);
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const updatePrefs = (patch: Partial<WorkspacePreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveWorkspacePreferences(next);
      return next;
    });
  };

  useEffect(() => {
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    const controller = new CadController();
    const viewport = new CadViewport(mountEl, (snapshot) => {
      setViewportInfo(snapshot);
    });

    controllerRef.current = controller;
    viewportRef.current = viewport;

    const unsubState = controller.subscribeState((nextState) => {
      setState(nextState);
    });
    const unsubMesh = controller.subscribeMesh((scene) => {
      viewport.setMeshScene(scene);
    });
    const unsubSelection = controller.subscribeSelection((selection) => {
      viewport.setHighlight({
        selectedPartId: selection?.partId ?? null,
        selectedFaceId: selection?.kind === 'face' ? selection.faceId : null,
        selectedEdgeId: selection?.kind === 'edge' ? selection.edgeId : null,
      });
    });
    const unsubPick = viewport.onPick((pick) => {
      controller.setSelection(pick);
    });
    const unsubCam = viewport.onCameraDirection((dir) => {
      setCameraDir(dir);
    });
    const unsubCoords = viewport.onPointerCoords((coords) => {
      setCursorCoords(coords);
    });

    void controller.start();

    return () => {
      unsubCoords();
      unsubCam();
      unsubPick();
      unsubSelection();
      unsubMesh();
      unsubState();
      controller.dispose();
      viewport.dispose();
      controllerRef.current = null;
      viewportRef.current = null;
    };
  }, []);

  useEffect(() => {
    viewportRef.current?.setOptions({
      showEdges: prefs.showEdges,
      wireframe: prefs.wireframe,
      showGrid: prefs.showGrid,
      selectionMode: state?.selectionMode ?? 'auto',
    });
  }, [prefs.showEdges, prefs.wireframe, prefs.showGrid, state?.selectionMode]);

  useEffect(() => {
    viewportRef.current?.setTheme(prefs.theme);
  }, [prefs.theme]);

  useEffect(() => {
    viewportRef.current?.setNavigationMode(prefs.navMode);
  }, [prefs.navMode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !isEditing) {
        event.preventDefault();
        if (event.shiftKey) {
          controllerRef.current?.redo();
        } else {
          controllerRef.current?.undo();
        }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y' && !isEditing) {
        event.preventDefault();
        controllerRef.current?.redo();
        return;
      }
      if (isEditing) return;

      if (event.key === 'Escape') {
        controllerRef.current?.setSelection(null);
        setSelectedFeatureId(null);
        setStatusMessage('Výběr zrušen.');
      } else if (event.key.toLowerCase() === 'f') {
        viewportRef.current?.zoomExtents();
      } else if (event.key.toLowerCase() === 'h') {
        setPrefs((prev) => {
          const next = { ...prev, leftOpen: !prev.leftOpen, rightOpen: !prev.rightOpen };
          saveWorkspacePreferences(next);
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const startResize = (side: 'left' | 'right', event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const initial = side === 'left' ? prefs.leftWidth : prefs.rightWidth;
    const onMove = (moveEvt: MouseEvent) => {
      const delta = moveEvt.clientX - startX;
      if (side === 'left') {
        updatePrefs({ leftWidth: Math.max(180, Math.min(420, initial + delta)) });
      } else {
        updatePrefs({ rightWidth: Math.max(240, Math.min(500, initial - delta)) });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handlePreviewToolpath = (segments: readonly ViewportToolpathSegment[]) => {
    viewportRef.current?.setToolpathPreview(segments);
    setStatusMessage(`Simulace dráhy: ${segments.length} pohybů zobrazeno ve viewportu.`);
  };

  const handleClearToolpath = () => {
    viewportRef.current?.clearToolpathPreview();
    setStatusMessage('Simulace dráhy skryta.');
  };

  const handleSimulateSampleToolpath = () => {
    const plan = generateContourToolpath({
      name: 'Ukázková kontura',
      contour: [
        [-40, -25],
        [40, -25],
        [40, 25],
        [-40, 25],
      ],
      compensation: 'outside',
      params: {
        toolDiameterMm: 6,
        spindleRpm: 12000,
        cutFeedMmMin: 600,
        plungeFeedMmMin: 150,
        safeZMm: 10,
        topZMm: 0,
        targetDepthMm: 4,
        stepDownMm: 2,
      },
    });
    handlePreviewToolpath(toViewportToolpathSegments(plan));
    setRightTab('cam');
    updatePrefs({ rightOpen: true });
  };

  const handleExecuteCommand = (name: string, args: readonly string[]): string => {
    const ctrl = controllerRef.current;
    const vp = viewportRef.current;
    switch (name) {
      case 'UNDO':
        ctrl?.undo();
        return 'Vráceno zpět.';
      case 'REDO':
        ctrl?.redo();
        return 'Zopakováno.';
      case 'ZOOM': {
        const preset = (args[0]?.toLowerCase() ?? 'iso') as CameraPreset;
        if (['iso', 'top', 'front', 'right'].includes(preset)) {
          vp?.setCameraPreset(preset);
          return `Pohled: ${preset.toUpperCase()}`;
        }
        vp?.zoomExtents();
        return 'Pohled přizpůsoben modelu.';
      }
      case 'EXPORT': {
        const fmt = args[0]?.toLowerCase() as ExportFormatId | undefined;
        if (fmt && ['stl', 'obj', 'step', 'iges', 'dxf', 'svg'].includes(fmt)) {
          void ctrl?.exportFormat(fmt);
          return `Spuštěn export ${fmt.toUpperCase()}.`;
        }
        return 'Použití: EXPORT <stl|obj|step|iges|dxf|svg>';
      }
      case 'FILLET': {
        const val = Number(args[0]);
        if (!Number.isFinite(val) || val <= 0) return 'Použití: FILLET <poloměr>';
        ctrl?.updateParameter('filletRadius', val);
        return `Zaoblení nastaveno na ${val} mm.`;
      }
      case 'HELP':
        return 'Příkazy: ZOOM, UNDO, REDO, EXPORT, FILLET, HELP';
      default:
        return `Příkaz ${name} rozpoznán (pro plné zadání použijte panel vpravo).`;
    }
  };

  const isDark = prefs.theme === 'dark';
  const unitFactor = prefs.units === 'inch' ? 1 / 25.4 : 1;
  const formatCoord = (v: number) => (v * unitFactor).toFixed(prefs.units === 'inch' ? 3 : 1);

  const navBtnCls = `cursor-pointer rounded p-1.5 transition-colors ${
    isDark ? 'text-slate-200 hover:bg-slate-700' : 'text-slate-700 hover:bg-slate-200'
  }`;

  return (
    <div
      className={`flex h-full w-full flex-col overflow-hidden select-none ${
        isDark ? 'bg-[#11161d] text-slate-100' : 'bg-[#dfe6ed] text-slate-900'
      }`}
      data-ready={state?.meshStats ? 'true' : 'false'}
      data-backend={state?.kernelCapabilities?.backend ?? 'initializing'}
      data-revision={state?.meshStats?.revision ?? 0}
      data-parts={state?.meshStats?.partCount ?? 0}
      data-triangles={state?.meshStats?.triangleCount ?? 0}
      data-volume={state?.meshStats?.totalVolumeMm3 ?? 0}
      data-selected-kind={state?.selection?.kind ?? ''}
      data-selected-id={
        state?.selection?.semanticId ??
        state?.selection?.edgeId ??
        state?.selection?.faceId ??
        ''
      }
      data-view-mode={state?.viewMode ?? 'model'}
      data-theme={prefs.theme}
      data-nav-mode={prefs.navMode}
    >
      {/* Horní pás karet */}
      <RibbonBar
        activeTab={ribbonTab}
        onSelectTab={setRibbonTab}
        sketchMode={sketchMode}
        onToggleSketchMode={() => setSketchMode((v) => !v)}
        theme={prefs.theme}
        onToggleTheme={() => updatePrefs({ theme: isDark ? 'light' : 'dark' })}
        navMode={prefs.navMode}
        onChangeNavMode={(navMode) => updatePrefs({ navMode })}
        canUndo={state?.history.canUndo ?? false}
        canRedo={state?.history.canRedo ?? false}
        onUndo={() => controllerRef.current?.undo()}
        onRedo={() => controllerRef.current?.redo()}
        selectionMode={state?.selectionMode ?? 'auto'}
        onSelectionMode={(m) => controllerRef.current?.setSelectionMode(m)}
        showEdges={prefs.showEdges}
        onToggleEdges={() => updatePrefs({ showEdges: !prefs.showEdges })}
        wireframe={prefs.wireframe}
        onToggleWireframe={() => updatePrefs({ wireframe: !prefs.wireframe })}
        showGrid={prefs.showGrid}
        onToggleGrid={() => updatePrefs({ showGrid: !prefs.showGrid })}
        leftOpen={prefs.leftOpen}
        rightOpen={prefs.rightOpen}
        onToggleLeft={() => updatePrefs({ leftOpen: !prefs.leftOpen })}
        onToggleRight={() => updatePrefs({ rightOpen: !prefs.rightOpen })}
        onLoadPreset={(p) => controllerRef.current?.loadPreset(p)}
        onExport={(fmt) => void controllerRef.current?.exportFormat(fmt)}
        onOpenRightTab={(tab) => {
          setRightTab(tab);
          updatePrefs({ rightOpen: true });
        }}
        onRunSketchSolver={() => controllerRef.current?.runDemoConstraintSolver(42)}
        onSimulateSampleToolpath={handleSimulateSampleToolpath}
        onClearToolpath={handleClearToolpath}
      />

      {/* Prostřední pracovní plocha: prohlížeč | viewport | inspektor */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {prefs.leftOpen && (
          <>
            <div style={{ width: prefs.leftWidth }} className="h-full shrink-0">
              <BrowserTree
                theme={prefs.theme}
                documentName={state?.document.name ?? 'Inicializace…'}
                features={state?.document.features ?? []}
                selectedFeatureId={selectedFeatureId}
                onSelectFeature={(id) => {
                  setSelectedFeatureId(id);
                  setStatusMessage(`Vybrán prvek: ${id}`);
                }}
                onToggleFeature={(id) => controllerRef.current?.toggleFeature(id)}
                onMoveFeature={(id, dir) => controllerRef.current?.moveFeature(id, dir)}
                onEnterSketch={() => {
                  setSketchMode(true);
                  setRibbonTab('sketch');
                }}
                onOpenCam={() => {
                  setRightTab('cam');
                  updatePrefs({ rightOpen: true });
                }}
              />
            </div>
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(e) => startResize('left', e)}
              className={`w-1 shrink-0 cursor-col-resize transition-colors hover:bg-blue-500/60 ${
                isDark ? 'bg-slate-800' : 'bg-slate-300/70'
              }`}
            />
          </>
        )}

        {/* Centrální 3D viewport */}
        <main className="relative min-w-0 flex-1 overflow-hidden">
          <div ref={canvasMountRef} className="absolute inset-0 h-full w-full" />

          {/* Jemný informační překryv vlevo nahoře */}
          <div className="pointer-events-none absolute top-3 left-3 z-10 flex flex-col gap-1">
            <div
              className={`rounded border px-2 py-1 text-[11px] backdrop-blur-sm tabular-nums ${
                isDark
                  ? 'border-slate-700/80 bg-[#151a23]/80 text-slate-200'
                  : 'border-slate-300/90 bg-white/80 text-slate-800'
              }`}
            >
              {state?.viewMode === 'profile' && state.activeProfileMeta
                ? `Profil ${state.activeProfileMeta.code}`
                : state?.document.name ?? 'Inicializace…'}
              {' · '}
              {state?.meshStats
                ? `${state.meshStats.partCount} těles · ${state.meshStats.triangleCount} ∆ · ${state.meshStats.totalVolumeMm3.toLocaleString('cs-CZ')} mm³`
                : 'Načítání OpenCascade.js…'}
            </div>

            {state?.viewMode === 'profile' && state.activeProfileMeta?.approximate && (
              <div className="inline-block rounded border border-amber-500 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-950 shadow-sm">
                NÁHRADNÍ PRŮŘEZ, NEJDE O SKUTEČNÝ TVAR PROFILU
              </div>
            )}

            {(state?.buildError || viewportInfo?.contextLost) && (
              <div
                role="alert"
                className="pointer-events-auto max-w-sm rounded border border-red-400 bg-red-50 px-2.5 py-1.5 text-xs text-red-900 shadow-sm"
              >
                {viewportInfo?.contextLost
                  ? 'WebGL kontext byl přerušen. Čekám na obnovení.'
                  : state?.buildError}
              </div>
            )}
          </div>

          {/* Interaktivní ViewCube v pravém horním rohu viewportu */}
          <ViewCube
            cameraDirection={cameraDir}
            theme={prefs.theme}
            onSelectDirection={(x, y, z) => viewportRef.current?.setCameraDirection(x, y, z)}
            onRotateStep={(az, pol) => viewportRef.current?.rotateCameraStep(az, pol)}
            onHome={() => viewportRef.current?.setCameraPreset('iso')}
          />

          {/* Plovoucí navigační lišta dole uprostřed viewportu */}
          <div
            className={`absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-md border px-1.5 py-0.5 shadow-md backdrop-blur-sm ${
              isDark
                ? 'border-slate-600/90 bg-[#1b212c]/90'
                : 'border-slate-300 bg-white/90'
            }`}
          >
            <button
              type="button"
              title="Přiblížit"
              onClick={() => viewportRef.current?.zoomBy(0.8)}
              className={navBtnCls}
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Oddálit"
              onClick={() => viewportRef.current?.zoomBy(1.25)}
              className={navBtnCls}
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Zoom na vše (F / dvojklik kolečka)"
              onClick={() => viewportRef.current?.zoomExtents()}
              className={navBtnCls}
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            <div className="mx-1 h-4 w-px bg-slate-400/40" />
            <button
              type="button"
              title="Zobrazit/skrýt hrany"
              onClick={() => updatePrefs({ showEdges: !prefs.showEdges })}
              className={`${navBtnCls} ${prefs.showEdges ? 'text-blue-500' : ''}`}
            >
              <Square className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Drátové zobrazení"
              onClick={() => updatePrefs({ wireframe: !prefs.wireframe })}
              className={`${navBtnCls} ${prefs.wireframe ? 'text-blue-500' : ''}`}
            >
              <Layers className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Mřížka"
              onClick={() => updatePrefs({ showGrid: !prefs.showGrid })}
              className={`${navBtnCls} ${prefs.showGrid ? 'text-blue-500' : ''}`}
            >
              <Grid3x3 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Přichytávání k mřížce"
              onClick={() => updatePrefs({ snapEnabled: !prefs.snapEnabled })}
              className={`${navBtnCls} ${prefs.snapEnabled ? 'text-emerald-500' : ''}`}
            >
              <Magnet className="h-3.5 w-3.5" />
            </button>
          </div>
        </main>

        {/* Pravý inspektor vlastností a parametrů */}
        {prefs.rightOpen && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(e) => startResize('right', e)}
              className={`w-1 shrink-0 cursor-col-resize transition-colors hover:bg-blue-500/60 ${
                isDark ? 'bg-slate-800' : 'bg-slate-300/70'
              }`}
            />
            <aside
              aria-label="Inspektor vlastností"
              style={{ width: prefs.rightWidth }}
              className={`flex h-full shrink-0 flex-col overflow-hidden border-l select-text ${
                isDark
                  ? 'border-slate-700/80 bg-[#181e28] text-slate-200'
                  : 'border-slate-300 bg-white text-slate-800'
              }`}
            >
              <div
                className={`flex items-center gap-0.5 overflow-x-auto border-b px-1.5 py-1 ${
                  isDark ? 'border-slate-700/80 bg-[#151a23]' : 'border-slate-200 bg-[#f4f6f9]'
                }`}
              >
                {(
                  [
                    { id: 'params', label: 'Parametry' },
                    { id: 'profiles', label: 'Profily' },
                    { id: 'cam', label: 'CAM' },
                    { id: 'exchange', label: 'I/O' },
                    { id: 'json', label: 'JSON' },
                    { id: 'layers', label: 'Pluginy' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setRightTab(tab.id)}
                    className={`cursor-pointer rounded px-2 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 ${
                      rightTab === tab.id
                        ? isDark
                          ? 'bg-blue-600/30 text-blue-200'
                          : 'bg-white text-slate-950 shadow-sm'
                        : isDark
                          ? 'text-slate-400 hover:text-slate-100'
                          : 'text-slate-600 hover:text-slate-950'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Stručné vlastnosti výběru */}
              {state?.selection && (
                <div
                  className={`border-b px-3 py-1.5 text-[10px] font-mono ${
                    isDark ? 'border-slate-700/80 bg-blue-950/30 text-blue-200' : 'border-slate-200 bg-blue-50 text-blue-950'
                  }`}
                >
                  Vybráno ({state.selection.kind === 'edge' ? 'hrana' : 'plocha'}):{' '}
                  {state.selection.semanticId ?? state.selection.edgeId ?? state.selection.faceId}
                </div>
              )}

              <div className="flex-1 overflow-y-auto p-3">
                {state && rightTab === 'params' && (
                  <ParametersPanel
                    state={state}
                    onParameterChange={(name, value) =>
                      controllerRef.current?.updateParameter(name, value)
                    }
                    onPresetChange={(preset) => controllerRef.current?.loadPreset(preset)}
                    onReset={() => controllerRef.current?.resetDefaultModel()}
                  />
                )}
                {state && rightTab === 'profiles' && (
                  <ProfilePanel
                    state={state}
                    onSelectChange={(code, len, depth) =>
                      controllerRef.current?.setProfileSelection(code, len, depth)
                    }
                    onBuildProfile={() => void controllerRef.current?.buildSelectedProfile()}
                    onReturnToModel={() => controllerRef.current?.returnToModelView()}
                    onImportCsv={(text) => controllerRef.current?.importCortizoCsv(text)}
                  />
                )}
                {rightTab === 'cam' && (
                  <CamPanel
                    theme={prefs.theme}
                    onPreviewToolpath={handlePreviewToolpath}
                    onClearToolpath={handleClearToolpath}
                  />
                )}
                {state && rightTab === 'exchange' && (
                  <ExchangePanel
                    state={state}
                    onExport={(fmt) => void controllerRef.current?.exportFormat(fmt)}
                    onImportFile={(name, content) =>
                      void controllerRef.current?.importFile(name, content)
                    }
                  />
                )}
                {state && rightTab === 'json' && (
                  <JsonPanel
                    state={state}
                    onDraftChange={(next) => controllerRef.current?.setJsonDraft(next)}
                    onApply={() => controllerRef.current?.applyJsonDraft()}
                  />
                )}
                {state && rightTab === 'layers' && (
                  <ArchitectureAndPluginsPanel
                    state={state}
                    onRunPlugin={() => void controllerRef.current?.runSamplePlugin()}
                    onRunSolver={(d) => controllerRef.current?.runDemoConstraintSolver(d)}
                  />
                )}
              </div>
            </aside>
          </>
        )}
      </div>

      {/* Dolní časová osa prvků a příkazová řádka */}
      {prefs.timelineOpen && (
        <TimelineBar
          theme={prefs.theme}
          features={state?.document.features ?? []}
          selectedFeatureId={selectedFeatureId}
          onSelectFeature={(id) => setSelectedFeatureId(id)}
          onToggleFeature={(id) => controllerRef.current?.toggleFeature(id)}
          onMoveFeature={(id, dir) => controllerRef.current?.moveFeature(id, dir)}
          onExecuteCommand={handleExecuteCommand}
        />
      )}

      {/* Stavový řádek */}
      <footer
        className={`flex h-6 items-center justify-between gap-3 border-t px-3 text-[10px] font-mono tabular-nums select-none ${
          isDark
            ? 'border-slate-700/80 bg-[#151a23] text-slate-400'
            : 'border-slate-300 bg-[#edf1f5] text-slate-600'
        }`}
      >
        <div className="flex items-center gap-3">
          <span>
            X:{formatCoord(cursorCoords[0])} Y:{formatCoord(cursorCoords[1])} Z:
            {formatCoord(cursorCoords[2])} {prefs.units}
          </span>
          <button
            type="button"
            onClick={() => updatePrefs({ snapEnabled: !prefs.snapEnabled })}
            className={`cursor-pointer ${prefs.snapEnabled ? 'text-emerald-600 font-semibold' : ''}`}
          >
            SNAP {prefs.snapEnabled ? `ON (${prefs.snapStepMm} mm)` : 'OFF'}
          </button>
          <button
            type="button"
            onClick={() => updatePrefs({ units: prefs.units === 'mm' ? 'inch' : 'mm' })}
            className="cursor-pointer uppercase hover:underline"
          >
            {prefs.units}
          </button>
          <span className="hidden sm:inline">NAV: {prefs.navMode.toUpperCase()}</span>
        </div>

        <span className="truncate">
          {statusMessage ?? state?.exchangeNotice ?? state?.migrationNotice ?? 'Připraveno · OpenCascade.js'}
        </span>
      </footer>
    </div>
  );
}
