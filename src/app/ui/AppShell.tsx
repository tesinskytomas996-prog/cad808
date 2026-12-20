import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Cylinder,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  Filter,
  Grid3x3,
  Hand,
  Home,
  Layers,
  Link2,
  Maximize2,
  Moon,
  MousePointer2,
  Move,
  Orbit,
  PanelLeftClose,
  PanelLeftOpen,
  PenTool,
  Play,
  Redo2,
  Ruler,
  Save,
  Scissors,
  Settings,
  Sheet,
  SkipBack,
  SkipForward,
  Sparkles,
  Sun,
  Triangle,
  Undo2,
  Upload,
  UserCircle2,
  Wrench,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import { CadViewport } from '../../render/cadViewport';
import { computeChecksumHex } from '../../data/projectSerializer';
import {
  legacyToolpathToVerificationSteps,
  type MultiAxisCollisionReport,
} from '../../extensions/manufacturing/multiAxisDigitalTwinGuard';
import { runVersionApprovalGate } from '../projectIntegrityGate';
import { LocalProjectPersistenceManager } from '../scenePersistenceSerializer';
import { CommandDispatcher, SceneObjectModel } from '../sceneTransactionSystem';
import { UnifiedDependencyGraph } from '../state/dependencyGraph';
import {
  executeViewportContextAction,
  resolveViewportContextMenu,
} from '../viewportContextMenu';
import { useSelectionStore, type SelectionFilter } from '../stores/selectionStore';
import { useUiStore } from '../stores/uiStore';
import { DEFAULT_WORKFLOW_PARAMS, useWorkflowStore } from '../stores/workflowStore';
import {
  COMMAND_TAB_CATALOG,
  WORKSPACE_CATALOG,
  type CommandIconKey,
} from './commandCatalog';
import { SimulationLegendOverlay } from './SimulationLegendOverlay';
import { ViewCube } from './ViewCube';
import { ViewportContextMenuOverlay } from './ViewportContextMenuOverlay';
import { LaserSurveyImportModal } from './LaserSurveyImportModal';
import { OrderQuoteModal, type OrderModalTab } from './OrderQuoteModal';
import { TechnicalDrawingModal } from './TechnicalDrawingModal';
import { VariantCompareModal } from './VariantCompareModal';
import {
  buildOrderPositionFromSnapshot,
  createNewOrderRecord,
  loadOrdersWorkspace,
  saveOrdersWorkspace,
  type CortizoOrderPosition,
  type CortizoOrderRecord,
  type CortizoOrderStatus,
  type CortizoOrdersWorkspaceState,
} from '../cortizoOrderManager';
import {
  createRemnantRecord,
  loadRemnantsWarehouse,
  saveRemnantsWarehouse,
  type CortizoBarRemnant,
} from '../cortizoRemnantWarehouse';
import {
  CortizoLeftTabsPanel,
  type CortizoLayerVisibility,
  type LeftSidebarTabId,
} from './CortizoLeftTabsPanel';
import {
  CORTIZO_CATALOG_DRAG_MIME,
  CortizoProfileCatalogRegistry,
} from '../cortizoCatalogRegistry';
import {
  CortizoCadKernelEngine,
  type CortizoAssemblyPreset,
  type CortizoKernelParameters,
  type CortizoKernelSnapshot,
} from '../cortizoCadKernelEngine';
import {
  createCortizoAssociativeDagSession,
  type CortizoAssociativeDagSession,
} from '../cortizoSlidingDagIntegration';
import {
  AsyncCortizoDispatcher,
  CortizoInputHandler,
  registerSceneInputListeners,
  type AsyncCortizoDispatchReport,
  type ViewportPickedProfileInspection,
} from '../viewportEventCoordinator';

const LazyManufacturePanel = lazy(() =>
  import('./ManufacturePanel').then((m) => ({ default: m.ManufacturePanel })),
);
const LazySimulationPanel = lazy(() =>
  import('./SimulationPanel').then((m) => ({ default: m.SimulationPanel })),
);

type ActiveWorkspaceMode = 'design' | 'simulation' | 'manufacture';

const ICON_MAP: Readonly<Record<CommandIconKey, LucideIcon>> = {
  box: Box,
  cylinder: Cylinder,
  sphere: Box,
  'pen-tool': PenTool,
  move: Move,
  layers: Layers,
  sparkles: Sparkles,
  scissors: Scissors,
  link: Link2,
  compass: Compass,
  ruler: Ruler,
  eye: Eye,
  upload: Upload,
  download: Download,
  'mouse-pointer': MousePointer2,
  filter: Filter,
  grid: Grid3x3,
  wrench: Wrench,
  sheet: Sheet,
  triangle: Triangle,
};

interface EmptyDocTreeNode {
  readonly id: string;
  readonly label: string;
  readonly category: 'root' | 'settings' | 'origin';
  readonly canToggleVisibility?: boolean;
  readonly children?: readonly EmptyDocTreeNode[];
}

const EMPTY_DOCUMENT_TREE: readonly EmptyDocTreeNode[] = [
  {
    id: 'doc-root',
    label: 'Bez názvu',
    category: 'root',
    children: [
      {
        id: 'doc-settings',
        label: 'Nastavení dokumentu',
        category: 'settings',
        children: [
          {
            id: 'doc-units',
            label: 'Jednotky: mm',
            category: 'settings',
          },
        ],
      },
      {
        id: 'origin',
        label: 'Počátek (Origin)',
        category: 'origin',
        canToggleVisibility: true,
        children: [
          { id: 'origin-point', label: 'Bod O (0, 0, 0)', category: 'origin', canToggleVisibility: true },
          { id: 'origin-axis-x', label: 'Osa X', category: 'origin', canToggleVisibility: true },
          { id: 'origin-axis-y', label: 'Osa Y', category: 'origin', canToggleVisibility: true },
          { id: 'origin-axis-z', label: 'Osa Z', category: 'origin', canToggleVisibility: true },
          { id: 'origin-plane-xy', label: 'Rovina XY', category: 'origin', canToggleVisibility: true },
          { id: 'origin-plane-xz', label: 'Rovina XZ', category: 'origin', canToggleVisibility: true },
          { id: 'origin-plane-yz', label: 'Rovina YZ', category: 'origin', canToggleVisibility: true },
        ],
      },
    ],
  },
];

const SELECTION_FILTERS: ReadonlyArray<{ readonly id: SelectionFilter; readonly label: string }> = [
  { id: 'all', label: 'Vše' },
  { id: 'origin', label: 'Origin' },
  { id: 'sketch', label: 'Skica' },
  { id: 'body', label: 'Těleso' },
  { id: 'face', label: 'Plocha' },
  { id: 'edge', label: 'Hrana' },
];

/**
 * Hlavní aplikační shell (KROK 6A) — CSS Grid, tmavé téma, datový pás příkazů,
 * funkční Prohlížeč prázdného dokumentu a ViewCube nad Three.js scénou s mřížkou a osami.
 * Bez modelovacích operací, spouštění příkazů a časové osy.
 */
export function AppShell() {
  const viewportMountRef = useRef<HTMLDivElement | null>(null);
  const viewportMainRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<CadViewport | null>(null);
  const [cameraDir, setCameraDir] = useState<readonly [number, number, number]>([0.62, 0.48, 0.62]);
  const [activeMode, setActiveMode] = useState<ActiveWorkspaceMode>('design');
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [contextMenuPos, setContextMenuPos] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [collisionReport, setCollisionReport] = useState<MultiAxisCollisionReport | null>(null);
  const [profileInspection, setProfileInspection] =
    useState<ViewportPickedProfileInspection | null>(null);
  const [isSurveyModalOpen, setIsSurveyModalOpen] = useState(false);
  const [isCatalogDraggingOver, setIsCatalogDraggingOver] = useState(false);
  const [cortizoDagSession, setCortizoDagSession] = useState<CortizoAssociativeDagSession | null>(null);
  const [kernelSnapshot, setKernelSnapshot] = useState<CortizoKernelSnapshot | null>(null);
  const [leftTab, setLeftTab] = useState<LeftSidebarTabId>('params');
  const [glazingThicknessMm, setGlazingThicknessMm] = useState(28);
  const [layerVisibility, setLayerVisibility] = useState<CortizoLayerVisibility>({
    glass: true,
    handles: true,
    gaskets: true,
  });
  const [measureModeActive, setMeasureModeActive] = useState(false);
  const [measurePointA, setMeasurePointA] = useState<readonly [number, number, number] | null>(null);
  const [measurePointB, setMeasurePointB] = useState<readonly [number, number, number] | null>(null);
  const [showDimensions3D, setShowDimensions3D] = useState(true);
  const [sectionAxis, setSectionAxis] = useState<'off' | 'x' | 'y' | 'z'>('off');
  const [sectionRatio, setSectionRatio] = useState(0.5);
  const [isDrawingModalOpen, setIsDrawingModalOpen] = useState(false);
  const [isCompareModalOpen, setIsCompareModalOpen] = useState(false);
  const [lightingMood, setLightingMood] = useState<'studio' | 'day' | 'night'>('studio');
  const [envMode, setEnvMode] = useState<'studio' | 'house'>('studio');
  const [remnants, setRemnants] = useState<readonly CortizoBarRemnant[]>(
    () => loadRemnantsWarehouse(),
  );
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [orderModalTab, setOrderModalTab] = useState<OrderModalTab>('quote');
  const [ordersWorkspace, setOrdersWorkspace] = useState<CortizoOrdersWorkspaceState>(
    () => loadOrdersWorkspace(),
  );
  const activeOrder: CortizoOrderRecord =
    ordersWorkspace.orders.find((o) => o.id === ordersWorkspace.activeOrderId) ??
    ordersWorkspace.orders[0] ??
    createNewOrderRecord(1);
  const orderPositions = activeOrder.positions;
  const quoteSettings = activeOrder.settings;

  const commitWorkspace = (
    updater: (prev: CortizoOrdersWorkspaceState) => CortizoOrdersWorkspaceState,
  ) => {
    setOrdersWorkspace((prev) => {
      const next = updater(prev);
      saveOrdersWorkspace(next);
      return next;
    });
  };

  const updateActiveOrder = (
    updater: (ord: CortizoOrderRecord) => CortizoOrderRecord,
  ) => {
    const now = new Date().toISOString();
    commitWorkspace((prev) => ({
      ...prev,
      orders: prev.orders.map((ord) =>
        ord.id === prev.activeOrderId ? { ...updater(ord), updatedAtIso: now } : ord,
      ),
    }));
  };
  const measureModeRef = useRef(false);
  const measurePointARef = useRef<readonly [number, number, number] | null>(null);
  useEffect(() => {
    measureModeRef.current = measureModeActive;
  }, [measureModeActive]);
  useEffect(() => {
    measurePointARef.current = measurePointA;
  }, [measurePointA]);

  useEffect(() => {
    void createCortizoAssociativeDagSession({
      systemKey: 'COR-2000',
      widthMm: 1200,
      heightMm: 1500,
    }).then(({ session }) => {
      setCortizoDagSession(session);
    });
  }, []);
  const [graphTxStatus, setGraphTxStatus] = useState<{
    readonly revisionHash: string;
    readonly canUndo: boolean;
    readonly canRedo: boolean;
    readonly lastLabel: string;
  }>({
    revisionHash: 'init',
    canUndo: false,
    canRedo: false,
    lastLabel: 'Výchozí revize',
  });

  const [asyncStatusCode, setAsyncStatusCode] = useState<
    AsyncCortizoDispatchReport['statusCode'] | 'READY'
  >('READY');

  const sceneServicesRef = useRef<{
    readonly dispatcher: CommandDispatcher;
    readonly asyncDispatcher: AsyncCortizoDispatcher;
    readonly inputHandler: CortizoInputHandler;
    readonly persistence: LocalProjectPersistenceManager;
    readonly catalogRegistry: CortizoProfileCatalogRegistry;
    readonly cadKernel: CortizoCadKernelEngine;
  } | null>(null);
  if (!sceneServicesRef.current) {
    const graph = new UnifiedDependencyGraph(
      [
        {
          id: 'params:window',
          kind: 'parameter',
          label: 'Parametry sestavy',
          dependsOn: [],
          payload: {
            widthMm: DEFAULT_WORKFLOW_PARAMS.windowDims.widthMm,
            heightMm: DEFAULT_WORKFLOW_PARAMS.windowDims.heightMm,
            systemCode: DEFAULT_WORKFLOW_PARAMS.windowDims.systemCode,
          },
          approximate: true,
          provenance: {},
        },
        {
          id: 'cam:ops',
          kind: 'result',
          label: '5-osé CAM dráhy',
          dependsOn: ['params:window'],
          payload: {},
          approximate: true,
          provenance: {},
        },
      ],
      'Výchozí scéna viewportu',
    );
    const model = new SceneObjectModel(graph, {
      userParameters: {
        widthMm: DEFAULT_WORKFLOW_PARAMS.windowDims.widthMm,
        heightMm: DEFAULT_WORKFLOW_PARAMS.windowDims.heightMm,
        systemCode: DEFAULT_WORKFLOW_PARAMS.windowDims.systemCode,
      },
    });
    const dispatcher = new CommandDispatcher(model);
    sceneServicesRef.current = {
      dispatcher,
      asyncDispatcher: new AsyncCortizoDispatcher(dispatcher),
      inputHandler: new CortizoInputHandler(dispatcher),
      persistence: new LocalProjectPersistenceManager(),
      catalogRegistry: new CortizoProfileCatalogRegistry(),
      cadKernel: new CortizoCadKernelEngine(
        {
          profileQuery: DEFAULT_WORKFLOW_PARAMS.windowDims.systemCode,
          sirkaMm: DEFAULT_WORKFLOW_PARAMS.windowDims.widthMm,
          delkaMm: DEFAULT_WORKFLOW_PARAMS.windowDims.heightMm,
          tloustkaStenyMm: 2.2,
          posuvKridlaMm: 0,
        },
        dispatcher,
      ),
    };
  }
  const dispatcherRef = sceneServicesRef.current.dispatcher;
  const asyncDispatcherRef = sceneServicesRef.current.asyncDispatcher;
  const cadKernelRef = sceneServicesRef.current.cadKernel;
  useEffect(() => {
    setGraphTxStatus({
      revisionHash: dispatcherRef.model.graph.getActiveRevision().revisionHash,
      canUndo: dispatcherRef.transactions.canUndo(),
      canRedo: dispatcherRef.transactions.canRedo(),
      lastLabel: 'Výchozí revize',
    });
    const unsubDisp = dispatcherRef.subscribe((res) => {
      setAsyncStatusCode(res.ok ? 'SYNCED_SOLVED' : 'ROLLED_BACK');
      setGraphTxStatus({
        revisionHash: res.revisionHash,
        canUndo: res.canUndo,
        canRedo: res.canRedo,
        lastLabel: res.actionLabel,
      });
    });
    const unsubAsync = asyncDispatcherRef.subscribe((rep) => {
      setAsyncStatusCode(rep.statusCode);
    });
    return () => {
      unsubDisp();
      unsubAsync();
    };
  }, [dispatcherRef, asyncDispatcherRef]);

  // Zustand UI store (nezávislý na selectionStore)
  const theme = useUiStore((s) => s.theme);
  const workspace = useUiStore((s) => s.workspace);
  const activeRibbonTab = useUiStore((s) => s.activeRibbonTab);
  const leftPanelWidth = useUiStore((s) => s.leftPanelWidth);
  const leftPanelVisible = useUiStore((s) => s.leftPanelVisible);
  const expandedNodeIds = useUiStore((s) => s.expandedNodeIds);
  const hiddenNodeIds = useUiStore((s) => s.hiddenNodeIds);
  const showGrid = useUiStore((s) => s.showGrid);
  const units = useUiStore((s) => s.units);
  const statusMessage = useUiStore((s) => s.statusMessage);

  const setTheme = useUiStore((s) => s.setTheme);
  const setActiveRibbonTab = useUiStore((s) => s.setActiveRibbonTab);
  const setLeftPanelWidth = useUiStore((s) => s.setLeftPanelWidth);
  const toggleLeftPanel = useUiStore((s) => s.toggleLeftPanel);
  const toggleGrid = useUiStore((s) => s.toggleGrid);
  const toggleNodeExpanded = useUiStore((s) => s.toggleNodeExpanded);
  const toggleNodeVisibility = useUiStore((s) => s.toggleNodeVisibility);
  const setStatusMessage = useUiStore((s) => s.setStatusMessage);

  // Zustand Selection store (nezávislý na uiStore)
  const selectedIds = useSelectionStore((s) => s.selectedIds);
  const hoverId = useSelectionStore((s) => s.hoverId);
  const filter = useSelectionStore((s) => s.filter);

  const selectOnly = useSelectionStore((s) => s.selectOnly);
  const toggleSelected = useSelectionStore((s) => s.toggleSelected);
  const clearSelection = useSelectionStore((s) => s.clearSelection);
  const setHoverId = useSelectionStore((s) => s.setHoverId);
  const setFilter = useSelectionStore((s) => s.setFilter);

  // Zustand Workflow store (KROK 9 — Simulace a Výroba, command pattern)
  const wfParams = useWorkflowStore((s) => s.params);
  const wfHistoryMeta = useWorkflowStore((s) => s.historyMeta);
  const wfWindowErrors = useWorkflowStore((s) => s.windowErrors);
  const wfSimErrors = useWorkflowStore((s) => s.simulationErrors);
  const wfCamErrors = useWorkflowStore((s) => s.camErrors);
  const wfSimState = useWorkflowStore((s) => s.simulationState);
  const wfCamState = useWorkflowStore((s) => s.camState);
  const wfExportDialogOpen = useWorkflowStore((s) => s.exportDialogOpen);

  const updateWindowDims = useWorkflowStore((s) => s.updateWindowDims);
  const setContainsApproximate = useWorkflowStore((s) => s.setContainsApproximate);
  const updateSimulationParams = useWorkflowStore((s) => s.updateSimulationParams);
  const updateCamParams = useWorkflowStore((s) => s.updateCamParams);
  const wfUndo = useWorkflowStore((s) => s.undo);
  const wfRedo = useWorkflowStore((s) => s.redo);
  const runSimulation = useWorkflowStore((s) => s.runSimulation);
  const cancelSimulation = useWorkflowStore((s) => s.cancelSimulation);
  const setDeformationScaleImmediate = useWorkflowStore((s) => s.setDeformationScaleImmediate);
  const generateCamToolpath = useWorkflowStore((s) => s.generateCamToolpath);
  const setBackplotPlaying = useWorkflowStore((s) => s.setBackplotPlaying);
  const setBackplotStep = useWorkflowStore((s) => s.setBackplotStep);
  const setExportDialogOpen = useWorkflowStore((s) => s.setExportDialogOpen);

  const integrityGateReport = useMemo(
    () =>
      runVersionApprovalGate({
        projectId: 'parametric-cad-project',
        revisionHash: wfCamState.revisionHash,
        windowDims: wfParams.windowDims,
        camParams: wfParams.cam,
        postResult: wfCamState.postResult,
        containsApproximate: wfParams.containsApproximateCrossSection,
      }),
    [
      wfCamState.postResult,
      wfCamState.revisionHash,
      wfParams.cam,
      wfParams.containsApproximateCrossSection,
      wfParams.windowDims,
    ],
  );

  const handleNewDocument = () => {
    updateWindowDims(DEFAULT_WORKFLOW_PARAMS.windowDims);
    updateSimulationParams(DEFAULT_WORKFLOW_PARAMS.simulation);
    updateCamParams(DEFAULT_WORKFLOW_PARAMS.cam);
    setContainsApproximate(DEFAULT_WORKFLOW_PARAMS.containsApproximateCrossSection);
    clearSelection();
    setStatusMessage('Projekt obnoven na výchozí čistý stav.');
  };

  const handleSaveDocument = () => {
    const { dispatcher, persistence } = sceneServicesRef.current!;
    const { archive } = persistence.saveProject({
      projectId: 'parametric-cad-project',
      projectName: 'Parametric CAD',
      model: dispatcher.model,
      configuration: {
        theme,
        units,
        activeWorkspace: activeMode,
        showGrid,
        showEdges: true,
        machineName: dispatcher.model.getState().digitalTwin.machine.machineName,
        safeRapidZMm: dispatcher.model.getState().digitalTwin.machine.safeRapidZMm,
        activeProfileSystem: wfParams.windowDims.systemCode,
      },
      operationHistory: wfHistoryMeta.undoLabel
        ? [{ label: wfHistoryMeta.undoLabel, timestampIso: new Date().toISOString() }]
        : [],
    });
    const checksum = computeChecksumHex(archive.envelopeJson);
    if (typeof document !== 'undefined') {
      const blob = new Blob([archive.envelopeJson], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `project-${wfCamState.revisionHash}.pcad.json`;
      a.click();
      URL.revokeObjectURL(url);
    }
    setStatusMessage(`Projekt uložen lokálně i do JSON s CRC32: ${checksum}`);
  };

  const handleGoHome = () => {
    setActiveMode('design');
    clearSelection();
    viewportRef.current?.setCameraPreset('iso');
    setStatusMessage('Návrat do pracovního prostoru Návrh.');
  };

  const handleGlobalUndo = () => {
    const dispRes = sceneServicesRef.current?.dispatcher.undo();
    if (wfHistoryMeta.canUndo) {
      wfUndo();
    }
    setStatusMessage(
      dispRes
        ? `${dispRes.actionLabel} [rev #${dispRes.revisionHash.slice(0, 8)}]`
        : 'Vrácen poslední příkaz',
    );
  };

  const handleGlobalRedo = () => {
    const dispRes = sceneServicesRef.current?.dispatcher.redo();
    if (wfHistoryMeta.canRedo) {
      wfRedo();
    }
    setStatusMessage(
      dispRes
        ? `${dispRes.actionLabel} [rev #${dispRes.revisionHash.slice(0, 8)}]`
        : 'Znovu proveden příkaz',
    );
  };

  const handleAddCurrentToOrder = () => {
    const snap = cadKernelRef.getSnapshot();
    const pos = buildOrderPositionFromSnapshot(
      snap,
      cadKernelRef.getParameters(),
      orderPositions.length,
    );
    updateActiveOrder((ord) => ({
      ...ord,
      positions: [...ord.positions, pos],
    }));
    setStatusMessage(
      `Přidáno do zakázky ${quoteSettings.quoteNumber} jako ${pos.code}: ${pos.label} (${pos.unitPriceExVatCzk.toLocaleString('cs-CZ')} Kč bez DPH).`,
    );
  };

  const handleOpenOrderQuote = (tab: OrderModalTab = 'quote') => {
    setOrderModalTab(tab);
    setOrderModalOpen(true);
  };

  const handleDispatchRibbonCommand = (commandId: string, commandLabel: string) => {
    const { dispatcher } = sceneServicesRef.current!;

    if (commandId === 'preset-window') {
      handleApplyPreset('standard-window');
      return;
    }
    if (commandId === 'preset-balcony') {
      handleApplyPreset('balcony-door');
      return;
    }
    if (commandId === 'preset-double') {
      handleUpdateKernelParams({ sashLayout: 'double-sash' }, 'Uspořádání: Dvoukřídlé');
      return;
    }
    if (commandId === 'preset-fixed-sash') {
      handleUpdateKernelParams({ sashLayout: 'fixed-plus-sash' }, 'Uspořádání: Fix + křídlo');
      return;
    }
    if (commandId === 'preset-sliding') {
      handleApplyPreset('sliding-door');
      return;
    }
    if (commandId === 'preset-triple') {
      handleApplyPreset('triple-bay-window');
      return;
    }
    if (commandId === 'preset-hs-portal') {
      handleApplyPreset('hs-portal');
      return;
    }
    if (commandId === 'preset-corner-90') {
      handleApplyPreset('corner-window');
      return;
    }
    if (commandId === 'toggle-wall') {
      const next = !cadKernelRef.getSnapshot().hierarchy.hlavniRam.showWallOpening;
      handleUpdateKernelParams({ showWallOpening: next }, next ? 'Stavební otvor s parapetem zapnut' : 'Stavební otvor skryt');
      viewportRef.current?.zoomExtents();
      return;
    }
    if (commandId === 'toggle-drip') {
      const next = !cadKernelRef.getSnapshot().hierarchy.hlavniRam.includeDripCap;
      handleUpdateKernelParams({ includeDripCap: next }, next ? 'Venkovní okapnice zapnuta' : 'Venkovní okapnice skryta');
      return;
    }
    if (commandId === 'toggle-blind') {
      const next = !cadKernelRef.getSnapshot().hierarchy.hlavniRam.showVenetianBlind;
      handleUpdateKernelParams({ showVenetianBlind: next }, next ? 'Venkovní žaluzie Z-90 zapnuty' : 'Venkovní žaluzie skryty');
      return;
    }
    if (commandId === 'toggle-screen') {
      const next = !cadKernelRef.getSnapshot().hierarchy.hlavniRam.includeInsectScreen;
      handleUpdateKernelParams({ includeInsectScreen: next }, next ? 'Síť proti hmyzu zapnuta' : 'Síť proti hmyzu skryta');
      return;
    }
    if (commandId === 'toggle-muntins') {
      const cur = cadKernelRef.getSnapshot().hierarchy.hlavniRam.muntinBarsGrid;
      const next = cur === 'none' ? '2x1' : 'none';
      handleUpdateKernelParams({ muntinBarsGrid: next }, next === 'none' ? 'Meziskelní příčky skryty' : 'Meziskelní příčky 2×1 zapnuty');
      return;
    }
    if (commandId === 'toggle-dims') {
      setShowDimensions3D((v) => !v);
      return;
    }
    if (commandId === 'open-drawing') {
      setIsDrawingModalOpen(true);
      return;
    }
    if (commandId === 'open-bom') {
      setLeftTab('bom');
      return;
    }
    if (commandId === 'sash-closed' || commandId === 'sash-open' || commandId === 'sash-tilt' || commandId === 'sash-micro' || commandId === 'sash-slide') {
      const action = commandId.replace('sash-', '') as 'closed' | 'open' | 'tilt' | 'micro' | 'slide';
      handleUpdateKernelParams({ sashAction: action }, `Poloha křídla: ${commandLabel}`);
      return;
    }
    if (commandId === 'handle-standard' || commandId === 'handle-security' || commandId === 'handle-long') {
      const style = commandId === 'handle-security' ? 'security-key' : commandId === 'handle-long' ? 'long-bar' : 'standard';
      handleUpdateKernelParams({ handleStyle: style }, `Klika: ${commandLabel}`);
      return;
    }
    if (commandId === 'compare-variants') {
      setIsCompareModalOpen(true);
      return;
    }
    if (commandId === 'order-add') {
      handleAddCurrentToOrder();
      return;
    }
    if (commandId === 'order-open-orders') {
      handleOpenOrderQuote('orders');
      return;
    }
    if (commandId === 'order-open-quote') {
      handleOpenOrderQuote('quote');
      return;
    }
    if (commandId === 'order-open-cutting') {
      handleOpenOrderQuote('cutting');
      return;
    }
    if (commandId === 'order-open-workshop') {
      handleOpenOrderQuote('workshop');
      return;
    }
    if (commandId === 'order-open-dossier') {
      handleOpenOrderQuote('dossier');
      return;
    }

    const suffix = commandId.split('-').slice(1).join('-');

    if (suffix === 'cut') {
      setActiveMode('manufacture');
      const ok = generateCamToolpath();
      const res = dispatcher.updateSceneParameter(
        'cam:ops',
        'lastCutTriggeredAt',
        new Date().toISOString(),
        `Ribbon CAM: ${commandLabel}`,
      );
      setStatusMessage(
        ok
          ? `${commandLabel}: vygenerovány 5osé CAM dráhy (rev #${res.revisionHash.slice(0, 8)}).`
          : `${commandLabel}: přepnuto do Výroby (rev #${res.revisionHash.slice(0, 8)}).`,
      );
      return;
    }

    if (suffix === 'plane') {
      toggleGrid();
      viewportRef.current?.setCameraPreset('iso');
      const res = dispatcher.updateSceneParameter(
        'params:window',
        'showConstructionGrid',
        !showGrid,
        `Ribbon: ${commandLabel}`,
      );
      setStatusMessage(`${commandLabel}: mřížka a ISO rovina přepnuty (rev #${res.revisionHash.slice(0, 8)}).`);
      return;
    }

    if (suffix === 'measure') {
      const next = !measureModeRef.current;
      setMeasureModeActive(next);
      if (next) {
        setMeasurePointA(null);
        setMeasurePointB(null);
        setStatusMessage('Režim měření 2 bodů zapnut: klikněte na dva body na 3D modelu.');
      } else {
        setStatusMessage('Režim měření ukončen.');
      }
      return;
    }

    if (suffix === 'analysis') {
      setActiveMode('simulation');
      const res = dispatcher.updateSceneParameter(
        'params:window',
        'lastSimulationRequested',
        new Date().toISOString(),
        `Ribbon Simulace: ${commandLabel}`,
      );
      void runSimulation();
      setStatusMessage(`Spuštěna termomechanická analýza (rev #${res.revisionHash.slice(0, 8)}).`);
      return;
    }

    if (suffix === 'import') {
      setIsSurveyModalOpen(true);
      setStatusMessage('Otevřeno rozhraní pro import protokolu laserového zaměření.');
      return;
    }

    if (suffix === 'export') {
      handleSaveDocument();
      return;
    }

    const fallbackRes = dispatcher.updateSceneParameter(
      'params:window',
      'lastRibbonAction',
      commandId,
      `Ribbon: ${commandLabel}`,
    );
    setStatusMessage(`Příkaz „${commandLabel}“ proveden (rev #${fallbackRes.revisionHash.slice(0, 8)}).`);
  };

  useEffect(() => {
    const mountEl = viewportMountRef.current;
    if (!mountEl) return;

    const viewport = new CadViewport(mountEl);
    viewportRef.current = viewport;
    viewport.setTheme(useUiStore.getState().theme);
    viewport.setOptions({
      showGrid: useUiStore.getState().showGrid,
      showEdges: true,
      wireframe: false,
      selectionMode: 'auto',
    });

    const unsubCam = viewport.onCameraDirection((dir) => setCameraDir(dir));
    const unsubPick = viewport.onPick((pick) => {
      if (!pick) {
        if (!measureModeRef.current) {
          clearSelection();
        }
        return;
      }

      if (measureModeRef.current) {
        const pt: readonly [number, number, number] = [
          pick.worldPoint[0],
          pick.worldPoint[1],
          pick.worldPoint[2],
        ];
        if (!measurePointARef.current) {
          setMeasurePointA(pt);
          setMeasurePointB(null);
          setStatusMessage(
            `Měření bod A [${pt.map((v) => Math.round(v)).join(', ')}] mm → klikněte na bod B.`,
          );
        } else {
          const a = measurePointARef.current;
          setMeasurePointB(pt);
          setMeasureModeActive(false);
          const dist = Math.hypot(pt[0] - a[0], pt[1] - a[1], pt[2] - a[2]);
          setStatusMessage(`Naměřená 3D vzdálenost: ${dist.toFixed(1)} mm`);
        }
        return;
      }

      selectOnly(pick.partId);
      const wfState = useWorkflowStore.getState();
      const simRes = wfState.simulationState.result;
      const res = sceneServicesRef.current?.inputHandler.handleRaycastPickAndInspect(pick, {
        profileLengthMm: wfState.params.windowDims.widthMm,
        profileSystemCode: wfState.params.windowDims.systemCode,
        ambientTempC: 35,
        simulatedMaxStressMPa: simRes?.overlay.maxStressMpa,
        simulatedMaxDispMm: simRes?.maxDisplacementMm,
      });
      if (res?.inspection) {
        setProfileInspection(res.inspection);
        setStatusMessage(
          `Vybrán profil ${res.inspection.partName} · von Mises ${res.inspection.vonMisesStressMPa} MPa (SF ${res.inspection.safetyFactor}×)`,
        );
      }
    });

    const unsubKernel = cadKernelRef.subscribeSceneSync((snap) => {
      setKernelSnapshot(snap);
      viewport.setMeshScene(snap.proxyMesh);
    });
    viewport.zoomExtents();

    const unregInputs = sceneServicesRef.current
      ? registerSceneInputListeners(sceneServicesRef.current.inputHandler, {
          onQuickCommand: (cmdId, label) => {
            handleDispatchRibbonCommand(cmdId, label);
          },
        })
      : () => undefined;

    return () => {
      unsubKernel();
      unregInputs();
      unsubPick();
      unsubCam();
      viewport.dispose();
      viewportRef.current = null;
    };
  }, [cadKernelRef, clearSelection, selectOnly, setStatusMessage]);

  useEffect(() => {
    viewportRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    viewportRef.current?.setLightingMood(lightingMood);
  }, [lightingMood]);

  useEffect(() => {
    viewportRef.current?.setEnvironmentMode(envMode);
  }, [envMode]);

  useEffect(() => {
    viewportRef.current?.setOptions({ showGrid });
  }, [showGrid]);

  useEffect(() => {
    viewportRef.current?.setLayerVisibility(layerVisibility);
  }, [layerVisibility]);

  useEffect(() => {
    viewportRef.current?.setMeasurementLine(measurePointA, measurePointB);
  }, [measurePointA, measurePointB]);

  useEffect(() => {
    if (!kernelSnapshot) return;
    viewportRef.current?.setProfileFinish(kernelSnapshot.profileFinish);
    viewportRef.current?.setInteriorFinish(kernelSnapshot.profileFinishInterior);
    viewportRef.current?.setGlassFinish(kernelSnapshot.glassType);
    viewportRef.current?.setSashKinematics(kernelSnapshot.sashAction);
  }, [kernelSnapshot]);

  useEffect(() => {
    viewportRef.current?.setShowDimensions(showDimensions3D);
  }, [showDimensions3D]);

  useEffect(() => {
    viewportRef.current?.setSectionCut(sectionAxis, sectionRatio);
  }, [sectionAxis, sectionRatio]);

  // Synchronizace barevné mapy simulace ve viewportu
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    if (activeMode === 'simulation' && wfSimState.result) {
      const ov = wfSimState.result.overlay;
      vp.setScalarFieldOverlay({
        positions: ov.positions,
        indices: ov.indices,
        displacementVectors: ov.displacementVectorsMm,
        values: ov.stressValuesMpa,
        minValue: ov.minStressMpa,
        maxValue: ov.maxStressMpa,
        deformationScale: wfParams.simulation.deformationScale,
      });
    } else {
      vp.clearScalarFieldOverlay();
    }
  }, [activeMode, wfSimState.result, wfParams.simulation.deformationScale]);

  // Synchronizace backplotu dráhy nástroje ve viewportu
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    if (activeMode === 'manufacture' && wfCamState.toolpathPlan) {
      const segments = wfCamState.toolpathPlan.moves.map((m) => ({
        kind: m.kind,
        from: [m.from[0], m.from[2] + 20, m.from[1]] as const,
        to: [m.to[0], m.to[2] + 20, m.to[1]] as const,
      }));
      vp.setToolpathPreview(segments, wfCamState.backplotStep);
    } else {
      vp.clearToolpathPreview();
    }
  }, [activeMode, wfCamState.toolpathPlan, wfCamState.backplotStep]);

  // Kroková animace backplotu
  useEffect(() => {
    if (!wfCamState.backplotPlaying || !wfCamState.toolpathPlan) return;
    const total = wfCamState.toolpathPlan.moves.length;
    if (total === 0) return;
    const timer = window.setInterval(() => {
      const cur = useWorkflowStore.getState().camState.backplotStep;
      if (cur >= total) {
        setBackplotPlaying(false);
        return;
      }
      setBackplotStep(cur + 1);
    }, 120);
    return () => window.clearInterval(timer);
  }, [wfCamState.backplotPlaying, wfCamState.toolpathPlan, setBackplotPlaying, setBackplotStep]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearSelection();
        setStatusMessage('Výběr zrušen');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clearSelection, setStatusMessage]);

  const startResizeLeft = (event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = leftPanelWidth;
    const onMove = (moveEvt: MouseEvent) => {
      setLeftPanelWidth(startWidth + (moveEvt.clientX - startX));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const activeTabSpec =
    COMMAND_TAB_CATALOG.find((t) => t.id === activeRibbonTab) ?? COMMAND_TAB_CATALOG[0]!;
  const isDark = theme === 'dark';

  const topBarBg = isDark ? 'bg-[#1a1f28] border-[#2c3442] text-slate-200' : 'bg-[#eef1f5] border-slate-300 text-slate-800';
  const ribbonBg = isDark ? 'bg-[#222834] border-[#2c3442] text-slate-200' : 'bg-white border-slate-300 text-slate-800';
  const panelBg = isDark ? 'bg-[#1d232e] border-[#2c3442] text-slate-200' : 'bg-[#f8fafc] border-slate-300 text-slate-800';
  const subBarBg = isDark ? 'bg-[#161b23] border-[#2c3442] text-slate-400' : 'bg-[#eef1f5] border-slate-300 text-slate-600';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const borderLine = isDark ? 'border-[#2c3442]' : 'border-slate-300';
  const iconBtnDisabled = `rounded p-1.5 opacity-45 cursor-not-allowed ${isDark ? 'text-slate-300' : 'text-slate-700'}`;
  const navBtnCls = `cursor-pointer rounded p-1.5 transition-colors ${
    isDark ? 'text-slate-200 hover:bg-slate-700/80' : 'text-slate-700 hover:bg-slate-200'
  }`;

  const renderTreeNode = (node: EmptyDocTreeNode, depth: number) => {
    const isExpanded = expandedNodeIds.includes(node.id);
    const isHidden = hiddenNodeIds.includes(node.id);
    const isSelected = selectedIds.includes(node.id);
    const isHovered = hoverId === node.id;
    const hasChildren = Boolean(node.children && node.children.length > 0);

    return (
      <li key={node.id}>
        <div
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          onMouseEnter={() => setHoverId(node.id)}
          onMouseLeave={() => setHoverId(null)}
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey) {
              toggleSelected(node.id);
            } else {
              selectOnly(node.id);
            }
            setStatusMessage(`Vybráno: ${node.label}`);
          }}
          className={`flex cursor-pointer items-center justify-between gap-1 rounded py-1 pr-1.5 text-xs transition-colors ${
            isSelected
              ? isDark
                ? 'bg-blue-600/35 text-blue-100'
                : 'bg-blue-100 text-blue-950 font-medium'
              : isHovered
                ? isDark
                  ? 'bg-slate-700/60 text-slate-100'
                  : 'bg-slate-200/70 text-slate-900'
                : isDark
                  ? 'text-slate-200'
                  : 'text-slate-700'
          }`}
        >
          <span className="flex min-w-0 items-center gap-1">
            {hasChildren ? (
              <button
                type="button"
                aria-label={isExpanded ? `Sbalit ${node.label}` : `Rozbalit ${node.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleNodeExpanded(node.id);
                }}
                className="cursor-pointer rounded p-0.5 hover:bg-slate-500/20"
              >
                {isExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span className="inline-block w-4 shrink-0" />
            )}
            <span className={`truncate ${isHidden ? 'opacity-45 line-through' : ''}`}>
              {node.label}
            </span>
          </span>

          {node.canToggleVisibility && (
            <button
              type="button"
              aria-label={isHidden ? `Zobrazit ${node.label}` : `Skrýt ${node.label}`}
              title={isHidden ? 'Zobrazit' : 'Skrýt'}
              onClick={(e) => {
                e.stopPropagation();
                toggleNodeVisibility(node.id);
                setStatusMessage(`${node.label}: ${isHidden ? 'zobrazeno' : 'skryto'}`);
              }}
              className="shrink-0 cursor-pointer rounded p-0.5 hover:bg-slate-500/20"
            >
              {isHidden ? (
                <EyeOff className="h-3.5 w-3.5 opacity-55" />
              ) : (
                <Eye className="h-3.5 w-3.5 opacity-80" />
              )}
            </button>
          )}
        </div>

        {hasChildren && isExpanded && (
          <ul className="space-y-0.5">
            {node.children!.map((child) => renderTreeNode(child, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  const activeWorkspaceLabel =
    activeMode === 'simulation'
      ? 'Simulace'
      : activeMode === 'manufacture'
        ? 'Výroba'
        : WORKSPACE_CATALOG.find((w) => w.id === workspace)?.label ?? 'Návrh';

  const handleConfirmExportGcode = () => {
    const post = wfCamState.postResult;
    if (!post) return;
    if (typeof document !== 'undefined') {
      const blob = new Blob([post.gcode], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `program-${wfCamState.revisionHash}.nc`;
      a.click();
      URL.revokeObjectURL(url);
    }
    setExportDialogOpen(false);
    setStatusMessage(`Exportován G-kód revize #${wfCamState.revisionHash} (vyžaduje ověření na stroji)`);
  };

  const handleRequestDxfImport = () => {
    setStatusMessage('CLI import přesných profilů: npm run import:profiles -- --source <cesta>');
  };

  const handleToggleLayer = (layer: keyof CortizoLayerVisibility) => {
    setLayerVisibility((prev) => ({ ...prev, [layer]: !prev[layer] }));
  };

  const handleUpdateKernelParams = (
    patch: Partial<CortizoKernelParameters>,
    labelCs?: string,
  ) => {
    if (patch.sirkaMm !== undefined) {
      updateWindowDims({ widthMm: patch.sirkaMm });
    }
    if (patch.delkaMm !== undefined) {
      updateWindowDims({ heightMm: patch.delkaMm });
    }
    if (patch.glazingThicknessMm !== undefined) {
      setGlazingThicknessMm(patch.glazingThicknessMm);
    }
    if (
      patch.profileQuery === 'COR 2000' ||
      patch.profileQuery === 'COR 60' ||
      patch.profileQuery === 'COR 70'
    ) {
      updateWindowDims({ systemCode: patch.profileQuery });
    }
    const snap = cadKernelRef.updateParameters(patch, labelCs);
    if (!snap.allTolerancesPassed) {
      setStatusMessage(
        `⚠ Překročena výrobní tolerance (${snap.alertPartIds.length} zvýrazněných dílů ve 3D).`,
      );
    } else if (labelCs) {
      setStatusMessage(`${labelCs} (rev #${snap.revision})`);
    }
  };

  const handleApplyPreset = (preset: CortizoAssemblyPreset) => {
    const snap = cadKernelRef.applyPreset(preset);
    updateWindowDims({
      widthMm: snap.hierarchy.hlavniRam.sirkaMm,
      heightMm: snap.hierarchy.hlavniRam.delkaMm,
    });
    if (
      snap.hierarchy.hlavniRam.profileId === 'COR 2000' ||
      snap.hierarchy.hlavniRam.profileId === 'COR 60' ||
      snap.hierarchy.hlavniRam.profileId === 'COR 70'
    ) {
      updateWindowDims({ systemCode: snap.hierarchy.hlavniRam.profileId });
    }
    viewportRef.current?.zoomExtents();
    setStatusMessage(
      `Šablona použita: ${snap.hierarchy.hlavniRam.name} (${snap.hierarchy.hlavniRam.sirkaMm}×${snap.hierarchy.hlavniRam.delkaMm} mm, ${snap.totalMassKg} kg).`,
    );
  };

  return (
    <div
      data-testid="app-shell-6a"
      data-theme={theme}
      data-workspace-mode={activeMode}
      data-ribbon-tab={activeRibbonTab}
      data-left-visible={leftPanelVisible ? 'true' : 'false'}
      data-selected-count={selectedIds.length}
      className={`grid h-full w-full select-none overflow-hidden ${
        isDark ? 'bg-[#12161d] text-slate-100' : 'bg-[#dce3ea] text-slate-900'
      }`}
      style={{
        gridTemplateRows: '38px auto 1fr 34px 24px',
        gridTemplateColumns: '1fr',
      }}
    >
      {/* 1. Horní lišta aplikace */}
      <header className={`flex items-center justify-between border-b px-2 ${topBarBg}`}>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            title="Nový soubor (obnovit výchozí parametry)"
            aria-label="Nový soubor"
            onClick={handleNewDocument}
            className={navBtnCls}
          >
            <FilePlus2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="Uložit projekt s kontrolním součtem CRC32"
            aria-label="Uložit projekt"
            onClick={handleSaveDocument}
            className={navBtnCls}
          >
            <Save className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!(wfHistoryMeta.canUndo || graphTxStatus.canUndo)}
            title={wfHistoryMeta.undoLabel ? `Zpět: ${wfHistoryMeta.undoLabel}` : 'Zpět'}
            aria-label="Zpět"
            onClick={handleGlobalUndo}
            className={wfHistoryMeta.canUndo || graphTxStatus.canUndo ? navBtnCls : iconBtnDisabled}
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!(wfHistoryMeta.canRedo || graphTxStatus.canRedo)}
            title={wfHistoryMeta.redoLabel ? `Vpřed: ${wfHistoryMeta.redoLabel}` : 'Vpřed'}
            aria-label="Vpřed"
            onClick={handleGlobalRedo}
            className={wfHistoryMeta.canRedo || graphTxStatus.canRedo ? navBtnCls : iconBtnDisabled}
          >
            <Redo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="Domů (pracovní prostor Návrh)"
            aria-label="Domů"
            onClick={handleGoHome}
            className={navBtnCls}
          >
            <Home className="h-4 w-4" />
          </button>
        </div>

        {/* Karta dokumentu uprostřed */}
        <div
          className={`flex h-7 items-center gap-2 rounded-t border border-b-0 px-4 text-xs font-medium ${
            isDark
              ? 'border-[#3a4456] bg-[#222834] text-slate-100'
              : 'border-slate-300 bg-white text-slate-900'
          }`}
        >
          <span>Cortizo {wfParams.windowDims.systemCode}</span>
          <span className="text-[10px] font-mono text-emerald-400" title="Aktivní revize DAG grafu">
            #{graphTxStatus.revisionHash.slice(0, 6)}
          </span>
        </div>

        {/* Vpravo: přepínač tématu, nastavení a uživatel */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            title={isDark ? 'Přepnout na světlé téma' : 'Přepnout na tmavé téma'}
            aria-label="Přepnout téma"
            onClick={() => setTheme(isDark ? 'light' : 'dark')}
            className={navBtnCls}
          >
            {isDark ? <Sun className="h-4 w-4 text-amber-300" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            type="button"
            title="Přepnout mřížku a vycentrovat pohled"
            aria-label="Nastavení zobrazení"
            onClick={() => {
              toggleGrid();
              viewportRef.current?.zoomExtents();
              setStatusMessage(`Zobrazení mřížky: ${!showGrid ? 'zapnuto' : 'vypnuto'}`);
            }}
            className={navBtnCls}
          >
            <Settings className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="Stav jádra a revizí"
            aria-label="Stav inženýrské relace"
            onClick={() => {
              setStatusMessage(
                `Relace aktivní · DAG revize #${graphTxStatus.revisionHash.slice(0, 8)} · těles ve scéně: ${sceneServicesRef.current?.dispatcher.model.getState().brepBodies.length ?? 0}`,
              );
            }}
            className={navBtnCls}
          >
            <UserCircle2 className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* 2. Pás příkazů řízený z commandCatalog.ts */}
      <section aria-label="Pás příkazů" className={`border-b ${ribbonBg}`}>
        <div className={`flex h-8 items-center gap-2 border-b px-2.5 ${borderLine}`}>
          <div className="relative">
            <button
              type="button"
              title="Přepnout pracovní prostor"
              aria-label="Přepnout pracovní prostor"
              aria-expanded={workspaceMenuOpen}
              onClick={() => setWorkspaceMenuOpen((v) => !v)}
              className={`flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold ${
                isDark
                  ? 'bg-[#2c3442] text-slate-100 hover:bg-[#384357]'
                  : 'bg-slate-200 text-slate-900 hover:bg-slate-300'
              }`}
            >
              <Compass className="h-3.5 w-3.5 text-blue-400" />
              <span>{activeWorkspaceLabel}</span>
              <ChevronDown className="h-3 w-3 opacity-75" />
            </button>
            {workspaceMenuOpen && (
              <div
                role="menu"
                aria-label="Pracovní prostory"
                className={`absolute top-full left-0 z-40 mt-1 w-36 rounded border py-1 shadow-lg ${
                  isDark
                    ? 'border-[#3a475c] bg-[#1d232e] text-slate-100'
                    : 'border-slate-300 bg-white text-slate-900'
                }`}
              >
                {(
                  [
                    { id: 'design', label: 'Návrh' },
                    { id: 'simulation', label: 'Simulace' },
                    { id: 'manufacture', label: 'Výroba' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveMode(item.id);
                      setWorkspaceMenuOpen(false);
                      setStatusMessage(`Pracovní prostor: ${item.label}`);
                    }}
                    className={`flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-xs ${
                      activeMode === item.id
                        ? isDark
                          ? 'bg-blue-600/35 text-blue-100 font-semibold'
                          : 'bg-blue-100 text-blue-900 font-semibold'
                        : isDark
                          ? 'hover:bg-slate-700/60'
                          : 'hover:bg-slate-100'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 border-r pr-2 mr-1 border-slate-500/30">
            {(
              [
                { id: 'design', label: 'Návrh' },
                { id: 'simulation', label: 'Simulace' },
                { id: 'manufacture', label: 'Výroba' },
              ] as const
            ).map((ws) => (
              <button
                key={ws.id}
                type="button"
                onClick={() => {
                  setActiveMode(ws.id);
                  setStatusMessage(`Pracovní prostor: ${ws.label}`);
                }}
                className={`cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  activeMode === ws.id
                    ? 'bg-blue-600 text-white'
                    : isDark
                      ? 'text-slate-300 hover:bg-slate-700/70'
                      : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                {ws.label}
              </button>
            ))}
          </div>

          <nav aria-label="Karty příkazů" className="flex h-full items-end gap-1 overflow-x-auto">
            {COMMAND_TAB_CATALOG.map((tab) => {
              const active = tab.id === activeRibbonTab;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveRibbonTab(tab.id);
                    setStatusMessage(`Karta: ${tab.label}`);
                  }}
                  className={`cursor-pointer border-b-2 px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? isDark
                        ? 'border-blue-400 text-white'
                        : 'border-blue-600 text-slate-950'
                      : `border-transparent ${mutedText} hover:text-current`
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Skupiny příkazů z commandCatalog.ts */}
        <div className="flex items-stretch gap-1 overflow-x-auto px-2 pt-1.5 pb-2">
          {activeTabSpec.groups.map((group) => (
            <div
              key={group.id}
              className={`flex flex-col justify-between border-r pr-2 mr-1 shrink-0 last:border-r-0 ${borderLine}`}
            >
              <div className="flex items-center gap-0.5">
                {group.commands.map((command) => {
                  const Icon = ICON_MAP[command.icon];
                  return (
                    <button
                      key={command.id}
                      type="button"
                      title={`${command.label} (CommandDispatcher → DAG)`}
                      onClick={() => handleDispatchRibbonCommand(command.id, command.label)}
                      className={`flex cursor-pointer flex-col items-center justify-center rounded px-2 py-1 text-[10px] transition-colors whitespace-nowrap shrink-0 ${
                        isDark ? 'text-slate-200 hover:bg-slate-700/70' : 'text-slate-800 hover:bg-slate-200/80'
                      }`}
                    >
                      <span className="flex items-center gap-0.5">
                        <Icon className="h-4 w-4" />
                        {command.hasDropdown && <ChevronDown className="h-2.5 w-2.5 opacity-70" />}
                      </span>
                      <span className="mt-0.5">{command.label}</span>
                    </button>
                  );
                })}
              </div>
              <span className={`mt-1 pb-0.5 text-center text-[9px] leading-tight uppercase tracking-wider ${mutedText}`}>
                {group.label}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* 3. Prostřední část: levý Prohlížeč + splitter + Viewport + volitelný pravý panel (Simulace / Výroba) */}
      <div
        className="grid min-h-0 overflow-hidden"
        style={{
          gridTemplateColumns:
            activeMode === 'design'
              ? leftPanelVisible
                ? `${leftPanelWidth}px 4px 1fr`
                : '1fr'
              : leftPanelVisible
                ? `${leftPanelWidth}px 4px 1fr 340px`
                : '1fr 340px',
        }}
      >
        {leftPanelVisible && (
          <>
            <aside aria-label="Prohlížeč" className={`flex min-h-0 flex-col border-r ${panelBg}`}>
              <div className={`flex h-8 items-center justify-between border-b px-2.5 ${borderLine}`}>
                <span className="text-xs font-semibold tracking-wide">Prohlížeč</span>
                <button
                  type="button"
                  title="Sbalit prohlížeč"
                  aria-label="Sbalit prohlížeč"
                  onClick={toggleLeftPanel}
                  className={navBtnCls}
                >
                  <PanelLeftClose className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Filtr výběru z selectionStore */}
              <div className={`flex flex-wrap gap-1 border-b px-2 py-1.5 ${borderLine}`}>
                {SELECTION_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      filter === f.id
                        ? 'bg-blue-600 text-white'
                        : isDark
                          ? 'bg-slate-700/60 text-slate-300 hover:bg-slate-600'
                          : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {/* Záložkový panel: Parametry, Katalog (+ JSON extraktor), Kusovník (+ export), Historie */}
              <CortizoLeftTabsPanel
                isDark={isDark}
                activeTab={leftTab}
                onTabChange={setLeftTab}
                dispatcher={dispatcherRef}
                kernelSnapshot={kernelSnapshot}
                widthMm={wfParams.windowDims.widthMm}
                heightMm={wfParams.windowDims.heightMm}
                systemCode={wfParams.windowDims.systemCode}
                glazingThicknessMm={glazingThicknessMm}
                layerVisibility={layerVisibility}
                showDimensions3D={showDimensions3D}
                sectionAxis={sectionAxis}
                sectionRatio={sectionRatio}
                onToggleDimensions3D={() => setShowDimensions3D((v) => !v)}
                onChangeSectionCut={(axis, ratio) => {
                  setSectionAxis(axis);
                  setSectionRatio(ratio);
                }}
                onOpenTechnicalDrawing={() => setIsDrawingModalOpen(true)}
                orderCount={orderPositions.length}
                onAddToOrder={handleAddCurrentToOrder}
                onOpenOrderQuote={handleOpenOrderQuote}
                onOpenVariantCompare={() => setIsCompareModalOpen(true)}
                onToggleLayer={handleToggleLayer}
                onUpdateKernelParams={handleUpdateKernelParams}
                onApplyPreset={handleApplyPreset}
                onInstallCatalogProfile={(template, bimBodyId) => {
                  if (bimBodyId) {
                    selectOnly(bimBodyId);
                  }
                  setGraphTxStatus({
                    revisionHash: dispatcherRef.model.graph.getActiveRevision().revisionHash,
                    canUndo: dispatcherRef.transactions.canUndo(),
                    canRedo: dispatcherRef.transactions.canRedo(),
                    lastLabel: `BIM vložení ${template.name}`,
                  });
                  setStatusMessage(
                    `Katalogový profil ${template.name} (${template.code}) vložen do DAG a BIM struktury.`,
                  );
                  viewportRef.current?.zoomExtents();
                }}
                onNotifyStatus={setStatusMessage}
                documentTreeSlot={
                  <ul className="space-y-0.5">
                    {EMPTY_DOCUMENT_TREE.map((node) => renderTreeNode(node, 0))}
                  </ul>
                }
              />
            </aside>

            {/* Oddělovač pro změnu šířky prohlížeče */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Změnit šířku prohlížeče"
              onMouseDown={startResizeLeft}
              className={`cursor-col-resize transition-colors hover:bg-blue-500/70 ${
                isDark ? 'bg-[#161b23]' : 'bg-slate-300/70'
              }`}
            />
          </>
        )}

        {/* Centrální Three.js viewport s mřížkou, osami a kontextovým menu pravého tlačítka */}
        <main
          ref={viewportMainRef}
          onDragOver={(e) => {
            if (
              e.dataTransfer.types.includes(CORTIZO_CATALOG_DRAG_MIME) ||
              e.dataTransfer.types.includes('text/plain')
            ) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              if (!isCatalogDraggingOver) {
                setIsCatalogDraggingOver(true);
              }
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) {
              setIsCatalogDraggingOver(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsCatalogDraggingOver(false);
            const profileId =
              e.dataTransfer.getData(CORTIZO_CATALOG_DRAG_MIME) ||
              e.dataTransfer.getData('text/plain');
            if (!profileId || !sceneServicesRef.current) return;
            const { catalogRegistry, dispatcher } = sceneServicesRef.current;
            if (!catalogRegistry.get(profileId)) return;
            const rect = viewportMainRef.current?.getBoundingClientRect();
            const relX = rect ? Math.round(e.clientX - rect.left) : 0;
            const relY = rect ? Math.round(e.clientY - rect.top) : 0;
            const dropRes = catalogRegistry.instantiateBimStructureInScene(profileId, dispatcher, {
              lengthMm: wfParams.windowDims.widthMm,
              dropWorldPoint: [relX, 0, relY],
            });
            selectOnly(dropRes.brepBody.bodyId);
            setGraphTxStatus({
              revisionHash: dropRes.revisionHash,
              canUndo: dispatcher.transactions.canUndo(),
              canRedo: dispatcher.transactions.canRedo(),
              lastLabel: `Drop BIM: ${dropRes.template.name}`,
            });
            setStatusMessage(
              `BIM struktura vytvořena přetažením: ${dropRes.template.name} (${dropRes.template.code}) · rev #${dropRes.revisionHash.slice(0, 8)}`,
            );
            viewportRef.current?.zoomExtents();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            const rect = viewportMainRef.current?.getBoundingClientRect();
            const relX = rect ? e.clientX - rect.left : e.clientX;
            const relY = rect ? e.clientY - rect.top : e.clientY;
            const maxX = rect ? Math.max(16, rect.width - 300) : relX;
            const maxY = rect ? Math.max(16, rect.height - 320) : relY;
            setContextMenuPos({
              x: Math.max(12, Math.min(relX, maxX)),
              y: Math.max(12, Math.min(relY, maxY)),
            });
          }}
          className={`relative min-w-0 overflow-hidden ${isCatalogDraggingOver ? 'ring-2 ring-inset ring-blue-500' : ''}`}
        >
          <div ref={viewportMountRef} className="absolute inset-0 h-full w-full" />
          {isCatalogDraggingOver && (
            <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-blue-600/15">
              <div className="rounded-md border border-blue-400 bg-[#161b23]/90 px-4 py-2 text-xs font-medium text-blue-100 shadow-lg">
                Pusťte profil Cortizo pro automatické vytvoření BIM struktury
              </div>
            </div>
          )}

          {!leftPanelVisible && (
            <button
              type="button"
              title="Zobrazit prohlížeč"
              aria-label="Zobrazit prohlížeč"
              onClick={toggleLeftPanel}
              className={`absolute top-3 left-3 z-20 flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-xs shadow ${
                isDark
                  ? 'border-slate-600 bg-[#1d232e]/90 text-slate-200 hover:bg-slate-700'
                  : 'border-slate-300 bg-white/90 text-slate-800 hover:bg-slate-100'
              }`}
            >
              <PanelLeftOpen className="h-3.5 w-3.5" />
              <span>Prohlížeč</span>
            </button>
          )}

          {/* ViewCube v pravém horním rohu */}
          <ViewCube
            cameraDirection={cameraDir}
            theme={theme}
            onSelectDirection={(x, y, z) => viewportRef.current?.setCameraDirection(x, y, z)}
            onRotateStep={(az, pol) => viewportRef.current?.rotateCameraStep(az, pol)}
            onHome={() => viewportRef.current?.setCameraPreset('iso')}
          />

          {/* Navigační lišta dole uprostřed */}
          <div
            aria-label="Navigační lišta viewportu"
            className={`absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-md border px-1.5 py-0.5 shadow-lg backdrop-blur-sm ${
              isDark
                ? 'border-slate-600/80 bg-[#1d232e]/90'
                : 'border-slate-300 bg-white/90'
            }`}
          >
            <button
              type="button"
              title="Orbit (tažení levým / Shift + střední)"
              onClick={() => setStatusMessage('Orbit: táhněte myší ve viewportu')}
              className={navBtnCls}
            >
              <Orbit className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Posun (tažení středním tlačítkem)"
              onClick={() => setStatusMessage('Posun: táhněte středním tlačítkem myši')}
              className={navBtnCls}
            >
              <Hand className="h-3.5 w-3.5" />
            </button>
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
              title="Zoom na vše"
              onClick={() => viewportRef.current?.zoomExtents()}
              className={navBtnCls}
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            <div className="mx-1 h-4 w-px bg-slate-500/40" />
            <button
              type="button"
              title="Zobrazit/skrýt mřížku"
              onClick={toggleGrid}
              className={`${navBtnCls} ${showGrid ? 'text-blue-400' : ''}`}
            >
              <Grid3x3 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Zobrazit/skrýt 3D kóty"
              aria-label="Přepnout 3D kóty"
              onClick={() => setShowDimensions3D((v) => !v)}
              className={`${navBtnCls} ${showDimensions3D ? 'text-blue-400' : ''}`}
            >
              <Ruler className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Otevřít 2D výkres s kótami a tiskem"
              aria-label="Otevřít 2D výkres"
              onClick={() => setIsDrawingModalOpen(true)}
              className={navBtnCls}
            >
              <Sheet className="h-3.5 w-3.5" />
            </button>
            <div className="mx-1 h-4 w-px bg-slate-500/40" />
            {kernelSnapshot?.hierarchy.hlavniRam.slidingTrack ? (
              <button
                type="button"
                title="Plynule posunout křídlo"
                onClick={() =>
                  handleUpdateKernelParams(
                    { sashAction: kernelSnapshot.sashAction === 'slide' ? 'closed' : 'slide' },
                    kernelSnapshot.sashAction === 'slide' ? 'Křídlo zavřeno' : 'Křídlo posunuto',
                  )
                }
                className={`cursor-pointer rounded px-2 py-1 text-[10px] font-semibold whitespace-nowrap ${
                  kernelSnapshot.sashAction === 'slide'
                    ? 'bg-blue-600 text-white'
                    : isDark
                      ? 'text-slate-200 hover:bg-slate-700/80'
                      : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                {kernelSnapshot.sashAction === 'slide' ? 'Zavřít' : 'Posunout'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  title="Plynule otevřít / zavřít křídlo"
                  onClick={() =>
                    handleUpdateKernelParams(
                      { sashAction: kernelSnapshot?.sashAction === 'open' ? 'closed' : 'open' },
                      kernelSnapshot?.sashAction === 'open' ? 'Křídlo zavřeno' : 'Křídlo otevřeno',
                    )
                  }
                  className={`cursor-pointer rounded px-2 py-1 text-[10px] font-semibold whitespace-nowrap ${
                    kernelSnapshot?.sashAction === 'open'
                      ? 'bg-blue-600 text-white'
                      : isDark
                        ? 'text-slate-200 hover:bg-slate-700/80'
                        : 'text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {kernelSnapshot?.sashAction === 'open' ? 'Zavřít' : 'Otevřít'}
                </button>
                <button
                  type="button"
                  title="Sklopná ventilace"
                  onClick={() =>
                    handleUpdateKernelParams(
                      { sashAction: kernelSnapshot?.sashAction === 'tilt' ? 'closed' : 'tilt' },
                      kernelSnapshot?.sashAction === 'tilt' ? 'Křídlo zavřeno' : 'Křídlo sklopeno',
                    )
                  }
                  className={`cursor-pointer rounded px-2 py-1 text-[10px] font-semibold whitespace-nowrap ${
                    kernelSnapshot?.sashAction === 'tilt'
                      ? 'bg-sky-600 text-white'
                      : isDark
                        ? 'text-slate-200 hover:bg-slate-700/80'
                        : 'text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  Sklopit
                </button>
              </>
            )}
            <div className="mx-1 h-4 w-px bg-slate-500/40" />
            <div className="flex items-center gap-0.5" role="group" aria-label="Světelný režim">
              {(
                [
                  { id: 'studio', label: 'Studio' },
                  { id: 'day', label: 'Den' },
                  { id: 'night', label: 'Noc' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  title={`Světelný režim: ${m.label}`}
                  onClick={() => setLightingMood(m.id)}
                  className={`cursor-pointer rounded px-1.5 py-1 text-[10px] font-medium whitespace-nowrap ${
                    lightingMood === m.id
                      ? 'bg-amber-500/90 text-slate-950 font-semibold'
                      : isDark
                        ? 'text-slate-300 hover:bg-slate-700/80'
                        : 'text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="mx-0.5 h-4 w-px bg-slate-500/40" />
            <div className="flex items-center gap-0.5" role="group" aria-label="Prostředí 3D scény">
              {(
                [
                  { id: 'studio', label: 'Studio' },
                  { id: 'house', label: 'Dům' },
                ] as const
              ).map((em) => (
                <button
                  key={em.id}
                  type="button"
                  title={em.id === 'house' ? 'Fasáda domu, terasa a obloha' : 'Čisté CAD studio'}
                  onClick={() => setEnvMode(em.id)}
                  className={`cursor-pointer rounded px-1.5 py-1 text-[10px] font-medium whitespace-nowrap ${
                    envMode === em.id
                      ? 'bg-sky-600 text-white font-semibold'
                      : isDark
                        ? 'text-slate-300 hover:bg-slate-700/80'
                        : 'text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {em.label}
                </button>
              ))}
            </div>
            <div className="mx-0.5 h-4 w-px bg-slate-500/40" />
            <button
              type="button"
              title="Pohled z exteriéru (okapnice, síť, žaluzie)"
              onClick={() => {
                viewportRef.current?.setViewSide('exterior');
                setStatusMessage('Pohled z exteriéru.');
              }}
              className={`cursor-pointer rounded px-1.5 py-1 text-[10px] font-medium whitespace-nowrap ${
                isDark ? 'text-slate-300 hover:bg-slate-700/80' : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              Ext
            </button>
            <button
              type="button"
              title="Pohled z interiéru (klika, zasklívací lišty)"
              onClick={() => {
                viewportRef.current?.setViewSide('interior');
                setStatusMessage('Pohled z interiéru.');
              }}
              className={`cursor-pointer rounded px-1.5 py-1 text-[10px] font-medium whitespace-nowrap ${
                isDark ? 'text-slate-300 hover:bg-slate-700/80' : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              Int
            </button>
            <div className="mx-1 h-4 w-px bg-slate-500/40" />
            <button
              type="button"
              title="Otevřít cenovou nabídku, nářez 6000 mm a výrobní štítky"
              onClick={() => handleOpenOrderQuote('quote')}
              className="cursor-pointer rounded bg-emerald-600/90 px-2 py-1 text-[10px] font-semibold text-white whitespace-nowrap hover:bg-emerald-500"
            >
              Nabídka ({orderPositions.length})
            </button>
          </div>

          {/* Legenda barevné mapy simulace */}
          {activeMode === 'simulation' && wfSimState.result && (
            <SimulationLegendOverlay
              result={wfSimState.result}
              deformationScale={wfParams.simulation.deformationScale}
              isStale={wfSimState.status === 'stale'}
              isDark={isDark}
              onChangeDeformationScale={(scale) => setDeformationScaleImmediate(scale)}
            />
          )}

          {/* Stavově závislá kontextová nabídka pravého tlačítka myši */}
          <ViewportContextMenuOverlay
            isOpen={contextMenuPos !== null}
            isDark={isDark}
            anchorX={contextMenuPos?.x ?? 24}
            anchorY={contextMenuPos?.y ?? 24}
            menu={resolveViewportContextMenu({
              workspaceMode: activeMode,
              selectedIds,
              windowDims: wfParams.windowDims,
              canUndo:
                wfHistoryMeta.canUndo ||
                Boolean(sceneServicesRef.current?.dispatcher.transactions.canUndo()),
              canRedo:
                wfHistoryMeta.canRedo ||
                Boolean(sceneServicesRef.current?.dispatcher.transactions.canRedo()),
              hasToolpath: Boolean(wfCamState.toolpathPlan),
              hasSimulationResult: Boolean(wfSimState.result),
              measureModeActive,
              hasMeasurement: Boolean(measurePointA),
            })}
            onSelectAction={(actionId) => {
              const verificationSteps = wfCamState.toolpathPlan
                ? legacyToolpathToVerificationSteps(wfCamState.toolpathPlan)
                : [];
              executeViewportContextAction(actionId, {
                dispatcher: sceneServicesRef.current?.dispatcher,
                targetParamNodeId: 'params:window',
                windowDims: wfParams.windowDims,
                onUpdateWindowDims: (patch) => {
                  updateWindowDims(patch);
                  cadKernelRef.updateParameters({
                    sirkaMm: patch.widthMm,
                    delkaMm: patch.heightMm,
                    profileQuery: patch.systemCode,
                  });
                },
                onSwitchWorkspace: (mode) => setActiveMode(mode),
                onGenerateCam: () => generateCamToolpath(),
                onRunSimulation: () => void runSimulation(),
                onUndo: () => wfUndo(),
                onRedo: () => wfRedo(),
                onClearSelection: () => clearSelection(),
                onZoomExtents: () => viewportRef.current?.zoomExtents(),
                currentVerificationSteps: verificationSteps,
                onReportCollision: (rep) => setCollisionReport(rep),
                onToggleMeasureMode: () => {
                  setMeasureModeActive((prev) => {
                    const next = !prev;
                    if (next) {
                      setMeasurePointA(null);
                      setMeasurePointB(null);
                    }
                    return next;
                  });
                },
                onClearMeasurement: () => {
                  setMeasurePointA(null);
                  setMeasurePointB(null);
                },
                onOpenBomTab: () => setLeftTab('bom'),
                onToggleLayer: handleToggleLayer,
                onApplyPreset: handleApplyPreset,
                onInspectProfileIntegrity: () => {
                  const targetId = selectedIds[0] ?? 'frame-bottom';
                  const simRes = wfSimState.result;
                  const res = sceneServicesRef.current?.inputHandler.handleRaycastPickAndInspect(
                    {
                      kind: 'face',
                      partId: targetId,
                      partName: targetId,
                      faceId: `${targetId}:face:0`,
                      edgeId: null,
                      worldPoint: [wfParams.windowDims.widthMm * 0.5, 45, 0],
                    },
                    {
                      profileLengthMm: wfParams.windowDims.widthMm,
                      profileSystemCode: wfParams.windowDims.systemCode,
                      ambientTempC: 35,
                      simulatedMaxStressMPa: simRes?.overlay.maxStressMpa,
                      simulatedMaxDispMm: simRes?.maxDisplacementMm,
                    },
                  );
                  if (res?.inspection) {
                    setProfileInspection(res.inspection);
                  }
                },
                onNotifyStatus: (msg) => setStatusMessage(msg),
              });
            }}
            onClose={() => setContextMenuPos(null)}
            collisionReport={collisionReport}
            onDismissReport={() => setCollisionReport(null)}
            profileInspection={profileInspection}
            onDismissInspection={() => setProfileInspection(null)}
            measureModeActive={measureModeActive}
            measurePointA={measurePointA}
            measurePointB={measurePointB}
            onClearMeasurement={() => {
              setMeasurePointA(null);
              setMeasurePointB(null);
            }}
            onExitMeasureMode={() => setMeasureModeActive(false)}
          />
        </main>

        {/* Pravý panel pro Simulaci nebo Výrobu (lazy loading při přechodu do pohledu) */}
        {activeMode === 'simulation' && (
          <aside aria-label="Panel Simulace" className={`min-h-0 border-l ${panelBg}`}>
            <Suspense
              fallback={
                <div className="p-3 text-xs opacity-70">Načítání modulu Simulace…</div>
              }
            >
              <LazySimulationPanel
                isDark={isDark}
                windowDims={wfParams.windowDims}
                windowErrors={wfWindowErrors}
                containsApproximate={wfParams.containsApproximateCrossSection}
                values={wfParams.simulation}
                errors={wfSimErrors}
                simulationState={wfSimState}
                onUpdateWindowDims={(patch) => updateWindowDims(patch)}
                onToggleApproximate={(approx) => setContainsApproximate(approx)}
                onUpdateValues={(patch) => updateSimulationParams(patch)}
                onRun={() => void runSimulation()}
                onCancel={cancelSimulation}
                onRequestDxfImport={handleRequestDxfImport}
              />
            </Suspense>
          </aside>
        )}

        {activeMode === 'manufacture' && (
          <aside aria-label="Panel Výroba" className={`min-h-0 border-l ${panelBg}`}>
            <Suspense
              fallback={
                <div className="p-3 text-xs opacity-70">Načítání modulu Výroba a CAM…</div>
              }
            >
              <LazyManufacturePanel
                isDark={isDark}
                windowDims={wfParams.windowDims}
                windowErrors={wfWindowErrors}
                containsApproximate={wfParams.containsApproximateCrossSection}
                values={wfParams.cam}
                errors={wfCamErrors}
                camState={wfCamState}
                exportDialogOpen={wfExportDialogOpen}
                onUpdateWindowDims={(patch) => updateWindowDims(patch)}
                onUpdateValues={(patch) => updateCamParams(patch)}
                onGenerateToolpath={() => {
                  const ok = generateCamToolpath();
                  setStatusMessage(
                    ok
                      ? 'Dráha nástroje vygenerována a ověřena round-trip kontrolou.'
                      : 'Generování drah selhalo — zkontrolujte varování.',
                  );
                }}
                onTogglePlayBackplot={() => {
                  const total = wfCamState.toolpathPlan?.moves.length ?? 0;
                  if (!wfCamState.backplotPlaying && wfCamState.backplotStep >= total) {
                    setBackplotStep(0);
                  }
                  setBackplotPlaying(!wfCamState.backplotPlaying);
                }}
                onScrubBackplot={(step) => setBackplotStep(step)}
                onOpenExportDialog={(open) => setExportDialogOpen(open)}
                onConfirmExportGcode={handleConfirmExportGcode}
                onRequestDxfImport={handleRequestDxfImport}
                integrityGateReport={integrityGateReport}
                onApproveVersion={() => {
                  setStatusMessage(
                    integrityGateReport.approved
                      ? `Revize #${integrityGateReport.revisionHash} prošla kontrolou integrity a byla schválena.`
                      : `Schválení blokováno (${integrityGateReport.summary.errorCount} chyb).`,
                  );
                }}
              />
            </Suspense>
          </aside>
        )}
      </div>

      {/* 4. Interaktivní časová osa propojená s CommandDispatcherem a backplotem */}
      <div className={`flex items-center gap-2 border-t px-2 ${subBarBg}`}>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            title="Obnovit výchozí stav projektu"
            onClick={handleNewDocument}
            className={navBtnCls}
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!(wfHistoryMeta.canUndo || graphTxStatus.canUndo)}
            title="Krok zpět v historii (Undo)"
            onClick={handleGlobalUndo}
            className={wfHistoryMeta.canUndo || graphTxStatus.canUndo ? navBtnCls : iconBtnDisabled}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={activeMode === 'manufacture' ? 'Přehrát / pozastavit backplot CAM' : 'Spustit simulaci'}
            onClick={() => {
              if (activeMode === 'manufacture') {
                setBackplotPlaying(!wfCamState.backplotPlaying);
              } else {
                setActiveMode('simulation');
                void runSimulation();
              }
            }}
            className={navBtnCls}
          >
            <Play className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!(wfHistoryMeta.canRedo || graphTxStatus.canRedo)}
            title="Krok vpřed v historii (Redo)"
            onClick={handleGlobalRedo}
            className={wfHistoryMeta.canRedo || graphTxStatus.canRedo ? navBtnCls : iconBtnDisabled}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Krok backplotu vpřed / Zoom na vše"
            onClick={() => {
              if (activeMode === 'manufacture' && wfCamState.toolpathPlan) {
                setBackplotStep(
                  Math.min(wfCamState.toolpathPlan.moves.length, wfCamState.backplotStep + 1),
                );
              } else {
                viewportRef.current?.zoomExtents();
              }
            }}
            className={navBtnCls}
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>
        </div>

        <div
          className={`flex h-5 flex-1 items-center justify-between rounded border px-2 text-[10px] font-mono ${
            isDark
              ? 'border-[#333c4d] bg-[#12161d]/80 text-slate-300'
              : 'border-slate-300 bg-white text-slate-700'
          }`}
        >
          <span className="truncate">
            DAG rev #{graphTxStatus.revisionHash.slice(0, 8)} · {graphTxStatus.lastLabel}
          </span>
          <span className="shrink-0 opacity-75">
            {wfParams.windowDims.systemCode} ({wfParams.windowDims.widthMm}×{wfParams.windowDims.heightMm} mm)
          </span>
        </div>

        <button
          type="button"
          title="Vycentrovat kameru na ISO pohled"
          onClick={() => {
            viewportRef.current?.setCameraPreset('iso');
            setStatusMessage('Pohled zarovnán na výchozí ISO.');
          }}
          className={navBtnCls}
        >
          <Settings className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 5. Stavový řádek */}
      <footer className={`flex items-center justify-between border-t px-3 text-[10px] font-mono ${subBarBg}`}>
        <div className="flex items-center gap-3">
          <span className="text-emerald-400 font-semibold">
            {asyncStatusCode === 'READY'
              ? 'Připraveno'
              : asyncStatusCode === 'ROLLED_BACK'
                ? 'Vráceno'
                : 'Synchronizováno'}
          </span>
          <span className={isDark ? 'text-slate-300' : 'text-slate-700'}>
            Jednotky: <strong>{units}</strong>
          </span>
          <span>Filtr: {filter}</span>
          {selectedIds.length > 0 && (
            <span className={isDark ? 'text-blue-300' : 'text-blue-700'}>
              Vybráno: {selectedIds.length} ({selectedIds.join(', ')})
            </span>
          )}
        </div>
        <span className="truncate">{statusMessage}</span>
      </footer>
      <LaserSurveyImportModal
        isOpen={isSurveyModalOpen}
        isDark={isDark}
        dagSession={cortizoDagSession}
        onApplySurveyResult={(res) => {
          updateWindowDims({
            widthMm: res.updatedWidthMm,
            heightMm: res.updatedHeightMm,
          });
          setStatusMessage(`Zaměření aplikováno: nové rozměry ${res.updatedWidthMm}×${res.updatedHeightMm} mm (rev #${res.revisionHash.slice(0, 8)})`);
        }}
        onClose={() => setIsSurveyModalOpen(false)}
      />
      <TechnicalDrawingModal
        isOpen={isDrawingModalOpen}
        isDark={isDark}
        snapshot={kernelSnapshot}
        onClose={() => setIsDrawingModalOpen(false)}
      />
      <VariantCompareModal
        isOpen={isCompareModalOpen}
        isDark={isDark}
        currentParams={cadKernelRef.getParameters()}
        currentSnapshot={kernelSnapshot}
        onApplyParams={(params, labelCs) => handleUpdateKernelParams(params, labelCs)}
        onClose={() => setIsCompareModalOpen(false)}
      />
      <OrderQuoteModal
        key={orderModalTab}
        isOpen={orderModalOpen}
        initialTab={orderModalTab}
        isDark={isDark}
        orders={ordersWorkspace.orders}
        activeOrderId={activeOrder.id}
        activeStatus={activeOrder.status}
        positions={orderPositions}
        settings={quoteSettings}
        onSelectOrder={(id) => {
          commitWorkspace((prev) => ({ ...prev, activeOrderId: id }));
          const chosen = ordersWorkspace.orders.find((o) => o.id === id);
          if (chosen) {
            setStatusMessage(`Aktivní zakázka přepnuta na ${chosen.settings.quoteNumber}.`);
          }
        }}
        onCreateOrder={() => {
          const nextOrd = createNewOrderRecord(ordersWorkspace.orders.length + 1);
          commitWorkspace((prev) => ({
            ...prev,
            activeOrderId: nextOrd.id,
            orders: [nextOrd, ...prev.orders],
          }));
          setStatusMessage(`Vytvořena nová zakázka ${nextOrd.settings.quoteNumber}.`);
        }}
        onDuplicateOrder={(id) => {
          const src = ordersWorkspace.orders.find((o) => o.id === id);
          if (!src) return;
          const now = new Date().toISOString();
          const seq = ordersWorkspace.orders.length + 1;
          const year = new Date().getFullYear();
          const copy: CortizoOrderRecord = {
            ...src,
            id: `ord-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
            status: 'draft',
            settings: {
              ...src.settings,
              quoteNumber: `CN-${year}-${String(seq).padStart(3, '0')}`,
              projectTitle: `${src.settings.projectTitle} (kopie)`,
            },
            createdAtIso: now,
            updatedAtIso: now,
          };
          commitWorkspace((prev) => ({
            ...prev,
            activeOrderId: copy.id,
            orders: [copy, ...prev.orders],
          }));
          setStatusMessage(`Zakázka zkopírována jako ${copy.settings.quoteNumber}.`);
        }}
        onDeleteOrder={(id) => {
          commitWorkspace((prev) => {
            if (prev.orders.length <= 1) return prev;
            const remaining = prev.orders.filter((o) => o.id !== id);
            const activeOrderId =
              prev.activeOrderId === id ? remaining[0]!.id : prev.activeOrderId;
            return { ...prev, activeOrderId, orders: remaining };
          });
        }}
        onUpdateOrderStatus={(id, status: CortizoOrderStatus) => {
          const now = new Date().toISOString();
          commitWorkspace((prev) => ({
            ...prev,
            orders: prev.orders.map((o) =>
              o.id === id ? { ...o, status, updatedAtIso: now } : o,
            ),
          }));
        }}
        onUpdateSettings={(patch) => {
          updateActiveOrder((ord) => ({
            ...ord,
            settings: { ...ord.settings, ...patch },
          }));
        }}
        onAddCurrentPosition={handleAddCurrentToOrder}
        onUpdateQuantity={(id, delta) => {
          updateActiveOrder((ord) => ({
            ...ord,
            positions: ord.positions.map((p) =>
              p.id === id ? { ...p, quantity: Math.max(1, p.quantity + delta) } : p,
            ),
          }));
        }}
        onUpdatePosition={(id, patch) => {
          updateActiveOrder((ord) => ({
            ...ord,
            positions: ord.positions.map((p) => (p.id === id ? { ...p, ...patch } : p)),
          }));
        }}
        onImportOrder={(positions, settings) => {
          updateActiveOrder((ord) => ({
            ...ord,
            positions,
            settings,
          }));
          setStatusMessage(`Importována zakázka ${settings.quoteNumber} (${positions.length} pozic).`);
        }}
        onDuplicatePosition={(id) => {
          updateActiveOrder((ord) => {
            const found = ord.positions.find((p) => p.id === id);
            if (!found) return ord;
            const copy: CortizoOrderPosition = {
              ...found,
              id: `pos-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
              code: `P-${String(ord.positions.length + 1).padStart(2, '0')}`,
              label: `${found.label} (kopie)`,
              createdAtIso: new Date().toISOString(),
            };
            return { ...ord, positions: [...ord.positions, copy] };
          });
        }}
        onDeletePosition={(id) => {
          updateActiveOrder((ord) => ({
            ...ord,
            positions: ord.positions.filter((p) => p.id !== id),
          }));
        }}
        onLoadPosition={(pos) => {
          handleUpdateKernelParams(pos.params, `Načtena pozice ${pos.code}: ${pos.label}`);
          viewportRef.current?.zoomExtents();
        }}
        remnants={remnants}
        onAddRemnants={(items) => {
          setRemnants((prev) => {
            const next = [...items, ...prev];
            saveRemnantsWarehouse(next);
            return next;
          });
          setStatusMessage(`Přidáno ${items.length} odřezků do skladu zbytků.`);
        }}
        onDeleteRemnant={(id) => {
          setRemnants((prev) => {
            const next = prev.filter((r) => r.id !== id);
            saveRemnantsWarehouse(next);
            return next;
          });
        }}
        onAddManualRemnant={(input) => {
          const item = createRemnantRecord({
            profileId: input.profileId,
            finishCode: input.finishCode,
            finishHex: '#475569',
            lengthMm: input.lengthMm,
            sourceQuoteNumber: 'SKLAD',
            note: input.note,
          });
          setRemnants((prev) => {
            const next = [item, ...prev];
            saveRemnantsWarehouse(next);
            return next;
          });
          setStatusMessage(`Ručně přidán zbytek ${item.profileId} ${item.finishCode} (${item.lengthMm} mm).`);
        }}
        onClose={() => setOrderModalOpen(false)}
      />
    </div>
  );
}
