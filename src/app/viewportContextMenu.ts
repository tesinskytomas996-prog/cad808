import {
  createCortizoTwinObstaclesPreset,
  runMultiAxisDigitalTwinCheck,
  type DigitalTwinSceneObstacles,
  type MultiAxisCollisionReport,
} from '../extensions/manufacturing/multiAxisDigitalTwinGuard';
import type { ProfileBoundary } from '../data/cortizo/profileBoundaryParser';
import { buildFiveAxisMiterOperationFromBoundary } from '../extensions/manufacturing/fiveAxisNcContract';
import {
  DEFAULT_5AXIS_PROFILE_MACHINE,
  type NcVerificationStep,
} from '../extensions/manufacturing/ncDigitalTwinVerifier';
import type { WindowDimensionsInput } from './workspaceSchemas';
import type { CommandDispatcher, DispatcherExecutionResult } from './sceneTransactionSystem';
import type { UiGraphCommand } from './uiCommandController';

/**
 * Vrstva stavově závislých kontextových nabídek (pravé tlačítko myši ve 3D viewportu),
 * inspirovaná Fusion 360. Mapuje aktivní pracovní prostor, aktuální výběr a stav grafu
 * na konkrétní příkazové objekty `CommandDispatcher` / DAG grafu.
 */

export type ViewportWorkspaceMode = 'design' | 'simulation' | 'manufacture';

export type ContextMenuCategory =
  | 'parametric'
  | 'cam'
  | 'collision'
  | 'simulation'
  | 'measure'
  | 'view';

export interface ViewportContextSnapshot {
  readonly workspaceMode: ViewportWorkspaceMode;
  readonly selectedIds: readonly string[];
  readonly windowDims: WindowDimensionsInput;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly hasToolpath: boolean;
  readonly hasSimulationResult: boolean;
  readonly measureModeActive?: boolean;
  readonly hasMeasurement?: boolean;
  readonly pointerClientPos?: readonly [number, number];
}

export interface ContextMenuActionItem {
  readonly id: string;
  readonly label: string;
  readonly shortcutHint?: string;
  readonly category: ContextMenuCategory;
  readonly disabled?: boolean;
  readonly graphCommand?: UiGraphCommand;
}

export interface ContextMenuGroup {
  readonly id: string;
  readonly title: string;
  readonly items: readonly ContextMenuActionItem[];
}

export interface ResolvedViewportContextMenu {
  readonly headerTitle: string;
  readonly subtitle: string;
  readonly groups: readonly ContextMenuGroup[];
}

export interface ContextActionExecutionHandlers {
  readonly dispatcher?: CommandDispatcher;
  readonly targetParamNodeId?: string;
  readonly windowDims: WindowDimensionsInput;
  readonly onUpdateWindowDims: (patch: Partial<WindowDimensionsInput>) => void;
  readonly onSwitchWorkspace: (mode: ViewportWorkspaceMode) => void;
  readonly onGenerateCam: () => boolean;
  readonly onRunSimulation: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onClearSelection: () => void;
  readonly onZoomExtents?: () => void;
  readonly currentVerificationSteps: readonly NcVerificationStep[];
  readonly twinScene?: DigitalTwinSceneObstacles;
  readonly onReportCollision?: (report: MultiAxisCollisionReport) => void;
  readonly onInspectProfileIntegrity?: () => void;
  readonly onToggleMeasureMode?: () => void;
  readonly onClearMeasurement?: () => void;
  readonly onOpenBomTab?: () => void;
  readonly onToggleLayer?: (layer: 'glass' | 'handles' | 'gaskets') => void;
  readonly onApplyPreset?: (preset: 'sliding-door' | 'window-with-fanlight') => void;
  readonly onNotifyStatus: (message_cs: string) => void;
}

/**
 * Určí kontextově závislé akce pravého kliku podle pracovního prostoru a výběru.
 */
export function resolveViewportContextMenu(
  snapshot: ViewportContextSnapshot,
): ResolvedViewportContextMenu {
  const hasSelection = snapshot.selectedIds.length > 0;
  const primaryId = snapshot.selectedIds[0] ?? null;

  const headerTitle = hasSelection
    ? `Prvek: ${primaryId}`
    : snapshot.workspaceMode === 'manufacture'
      ? 'Výroba · 5-osé CAM prostředí'
      : snapshot.workspaceMode === 'simulation'
        ? 'Simulace · MKP / Tepelná analýza'
        : `Návrh · ${snapshot.windowDims.systemCode}`;

  const subtitle = `${snapshot.windowDims.widthMm} × ${snapshot.windowDims.heightMm} mm · revize aktivní`;

  const parametricItems: ContextMenuActionItem[] = [
    {
      id: 'param-widen-100',
      label: 'Zvětšit šířku rámu (+100 mm)',
      shortcutHint: 'DAG',
      category: 'parametric',
    },
    {
      id: 'param-narrow-100',
      label: 'Zmenšit šířku rámu (−100 mm)',
      category: 'parametric',
      disabled: snapshot.windowDims.widthMm <= 450,
    },
    {
      id: 'param-height-100',
      label: 'Zvýšit rám (+100 mm)',
      category: 'parametric',
    },
    {
      id: 'param-toggle-system',
      label:
        snapshot.windowDims.systemCode === 'COR 60'
          ? 'Přepnout profil na COR 70'
          : 'Přepnout profil na COR 60',
      category: 'parametric',
    },
  ];

  const camItems: ContextMenuActionItem[] = [
    {
      id: 'cam-generate-toolpath',
      label: 'Vygenerovat 5-osou CAM dráhu (45° pokos)',
      shortcutHint: 'CAM',
      category: 'cam',
    },
    {
      id: 'cam-switch-manufacture',
      label: 'Otevřít pracovní prostor Výroba',
      category: 'cam',
      disabled: snapshot.workspaceMode === 'manufacture',
    },
  ];

  const collisionItems: ContextMenuActionItem[] = [
    {
      id: 'collision-run-twin',
      label: 'Spustit multi-osou kontrolu kolizí + singularit',
      shortcutHint: '3D Twin',
      category: 'collision',
    },
  ];

  const simulationItems: ContextMenuActionItem[] = [
    {
      id: 'inspect-profile-integrity',
      label: 'Inspekce napětí a dilatace profilu (Cortizo)',
      shortcutHint: 'Ray-Pick',
      category: 'simulation',
    },
    {
      id: 'sim-run-analysis',
      label: 'Spustit termomechanickou simulaci',
      shortcutHint: 'FEM',
      category: 'simulation',
    },
  ];

  const historyAndViewItems: ContextMenuActionItem[] = [
    {
      id: 'view-undo',
      label: 'Zpět (Memento Undo)',
      shortcutHint: 'Ctrl+Z',
      category: 'view',
      disabled: !snapshot.canUndo,
    },
    {
      id: 'view-redo',
      label: 'Vpřed (Memento Redo)',
      shortcutHint: 'Ctrl+Y',
      category: 'view',
      disabled: !snapshot.canRedo,
    },
    {
      id: 'view-zoom-extents',
      label: 'Přizpůsobit pohled modelu',
      shortcutHint: 'F',
      category: 'view',
    },
    ...(hasSelection
      ? [
          {
            id: 'view-clear-selection',
            label: 'Zrušit výběr',
            shortcutHint: 'Esc',
            category: 'view' as const,
          },
        ]
      : []),
  ];

  const measureAndLayersItems: ContextMenuActionItem[] = [
    {
      id: 'measure-toggle-2pt',
      label: snapshot.measureModeActive
        ? 'Ukončit režim měření (2 body)'
        : 'Měřit vzdálenost (2 body ve 3D)',
      shortcutHint: '2pt',
      category: 'measure',
    },
    ...(snapshot.hasMeasurement
      ? [
          {
            id: 'measure-clear',
            label: 'Vymazat měřicí úsečku',
            category: 'measure' as const,
          },
        ]
      : []),
    {
      id: 'part-open-bom',
      label: 'Otevřít kusovník a nářezový plán',
      category: 'measure',
    },
    {
      id: 'layer-toggle-glass',
      label: 'Zobrazit / skrýt zasklení',
      category: 'view',
    },
    {
      id: 'layer-toggle-handles',
      label: 'Zobrazit / skrýt kliky',
      category: 'view',
    },
    {
      id: 'layer-toggle-gaskets',
      label: 'Zobrazit / skrýt těsnění',
      category: 'view',
    },
  ];

  const presetItems: ContextMenuActionItem[] = [
    {
      id: 'preset-sliding-door',
      label: 'Šablona: Posuvné dveře',
      category: 'parametric',
    },
    {
      id: 'preset-fanlight',
      label: 'Šablona: Okno s nadsvětlíkem',
      category: 'parametric',
    },
  ];

  // Řazení skupin podle aktivního kontextu (Fusion 360 ergonomika)
  const groups: ContextMenuGroup[] = [];
  if (snapshot.workspaceMode === 'manufacture') {
    groups.push({ id: 'grp-collision', title: 'Bezpečnost stroje (Digital Twin)', items: collisionItems });
    groups.push({ id: 'grp-cam', title: '5-osé CAM operace', items: camItems });
    groups.push({ id: 'grp-measure', title: 'Měření a vrstvy', items: measureAndLayersItems });
    groups.push({ id: 'grp-param', title: 'Parametrická geometrie', items: [...parametricItems, ...presetItems] });
  } else if (snapshot.workspaceMode === 'simulation') {
    groups.push({ id: 'grp-sim', title: 'Simulace a napětí', items: simulationItems });
    groups.push({ id: 'grp-measure', title: 'Měření a vrstvy', items: measureAndLayersItems });
    groups.push({ id: 'grp-param', title: 'Parametrické úpravy', items: [...parametricItems, ...presetItems] });
    groups.push({ id: 'grp-collision', title: 'Ověření vyrobitelnosti', items: collisionItems });
  } else {
    groups.push({ id: 'grp-param', title: 'Parametrické úpravy a šablony', items: [...parametricItems, ...presetItems] });
    groups.push({ id: 'grp-measure', title: 'Měření, kusovník a vrstvy', items: measureAndLayersItems });
    groups.push({ id: 'grp-sim', title: 'Inspekce deformací a napětí', items: simulationItems });
    groups.push({ id: 'grp-cam', title: 'CAM a výroba', items: camItems });
    groups.push({ id: 'grp-collision', title: 'Kontrola kolizí', items: collisionItems });
  }

  groups.push({ id: 'grp-view', title: 'Historie a pohled', items: historyAndViewItems });

  return {
    headerTitle,
    subtitle,
    groups,
  };
}

function buildFallbackBoundary(systemCode: string): ProfileBoundary {
  const depth = systemCode === 'COR 70' ? 70 : systemCode === 'COR 2000' ? 50 : 60;
  return {
    profileCode: systemCode,
    system: systemCode,
    widthMm: depth,
    heightMm: 45,
    depthMm: depth,
    ptmMm: 24,
    hasThermalBreak: true,
    thermalBreakStartMm: depth * 0.35,
    thermalBreakEndMm: depth * 0.65,
    thermalBreakMaterial: 'PA66 GF25',
    conductivityWPerMK: 0.3,
    outerVertices: [
      [0, 0],
      [depth, 0],
      [depth, 45],
      [0, 45],
    ],
    sourceKind: 'equivalent',
    verifiedFromCatalog: false,
    approximate: true,
  };
}

export interface ContextActionOutcome {
  readonly ok: boolean;
  readonly message_cs: string;
  readonly dispatcherResult?: DispatcherExecutionResult;
  readonly collisionReport?: MultiAxisCollisionReport;
}

/**
 * Vykoná vybranou položku kontextového menu a propojí ji přímo s `CommandDispatcher`
 * (Memento transakce + DAG graf) i UI workflow storem.
 */
export function executeViewportContextAction(
  actionId: string,
  ctx: ContextActionExecutionHandlers,
): ContextActionOutcome {
  const paramNodeId = ctx.targetParamNodeId ?? 'params:window';

  switch (actionId) {
    case 'param-widen-100': {
      const nextWidth = ctx.windowDims.widthMm + 100;
      ctx.onUpdateWindowDims({ widthMm: nextWidth });
      const dispatcherResult = ctx.dispatcher?.updateSceneParameter(
        paramNodeId,
        'widthMm',
        nextWidth,
        `Kontextová úprava šířky na ${nextWidth} mm`,
      );
      const msg = `Šířka okna zvýšena na ${nextWidth} mm (parametry i vazby aktualizovány).`;
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg, dispatcherResult };
    }

    case 'param-narrow-100': {
      const nextWidth = Math.max(350, ctx.windowDims.widthMm - 100);
      ctx.onUpdateWindowDims({ widthMm: nextWidth });
      const dispatcherResult = ctx.dispatcher?.updateSceneParameter(
        paramNodeId,
        'widthMm',
        nextWidth,
        `Kontextová úprava šířky na ${nextWidth} mm`,
      );
      const msg = `Šířka okna snížena na ${nextWidth} mm.`;
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg, dispatcherResult };
    }

    case 'param-height-100': {
      const nextHeight = ctx.windowDims.heightMm + 100;
      ctx.onUpdateWindowDims({ heightMm: nextHeight });
      const dispatcherResult = ctx.dispatcher?.updateSceneParameter(
        paramNodeId,
        'heightMm',
        nextHeight,
        `Kontextová úprava výšky na ${nextHeight} mm`,
      );
      const msg = `Výška okna zvýšena na ${nextHeight} mm.`;
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg, dispatcherResult };
    }

    case 'param-toggle-system': {
      const nextSys = ctx.windowDims.systemCode === 'COR 60' ? 'COR 70' : 'COR 60';
      ctx.onUpdateWindowDims({ systemCode: nextSys });
      const dispatcherResult = ctx.dispatcher?.updateSceneParameter(
        paramNodeId,
        'systemCode',
        nextSys,
        `Přepnutí systému na ${nextSys}`,
      );
      const msg = `Profilový systém přepnut na ${nextSys}.`;
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg, dispatcherResult };
    }

    case 'cam-generate-toolpath': {
      ctx.onSwitchWorkspace('manufacture');
      const generated = ctx.onGenerateCam();
      const op = buildFiveAxisMiterOperationFromBoundary({
        operationId: `OP-CTX-${Date.now() % 10000}`,
        jointId: 'J-CTX-MITER',
        kind: 'miter_45',
        boundary: buildFallbackBoundary(ctx.windowDims.systemCode),
        isotherms: [],
        miterAngleDeg: 45,
        originMm: [250, 0, 0],
      });
      const dispatcherResult = ctx.dispatcher?.commitCamOperationAndCheckCollisions(op);
      const msg = generated
        ? `5-osá CAM dráha vygenerována (${dispatcherResult?.collisionReport?.summary_cs ?? 'připraveno'}).`
        : 'CAM dráha zkontrolována s varováními — ověřte panel Výroba.';
      ctx.onNotifyStatus(msg);
      return {
        ok: generated,
        message_cs: msg,
        dispatcherResult,
        collisionReport: dispatcherResult?.collisionReport ?? undefined,
      };
    }

    case 'cam-switch-manufacture': {
      ctx.onSwitchWorkspace('manufacture');
      const msg = 'Přepnuto do pracovního prostoru Výroba (CAM).';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'collision-run-twin': {
      const twin =
        ctx.twinScene ??
        createCortizoTwinObstaclesPreset(
          ctx.windowDims.widthMm,
          DEFAULT_5AXIS_PROFILE_MACHINE,
        );
      const steps =
        ctx.currentVerificationSteps.length > 0
          ? ctx.currentVerificationSteps
          : [
              {
                lineOrOpId: 'SAFE-CHK#1',
                kind: 'rapid' as const,
                x: 240,
                y: 0,
                z: 65,
                aDeg: 45,
                cDeg: 45,
                feedMmMin: 2400,
              },
              {
                lineOrOpId: 'SAFE-CHK#2',
                kind: 'plunge' as const,
                x: 240,
                y: 0,
                z: 5,
                aDeg: 45,
                cDeg: 45,
                feedMmMin: 600,
              },
              {
                lineOrOpId: 'SAFE-CHK#3',
                kind: 'cut' as const,
                x: 310,
                y: 45,
                z: -18,
                aDeg: 45,
                cDeg: 45,
                feedMmMin: 1200,
              },
              {
                lineOrOpId: 'SAFE-CHK#4',
                kind: 'retract' as const,
                x: 310,
                y: 45,
                z: 65,
                aDeg: 45,
                cDeg: 45,
                feedMmMin: 2400,
              },
            ];
      const report = runMultiAxisDigitalTwinCheck(steps, twin);
      ctx.onReportCollision?.(report);
      ctx.onNotifyStatus(report.summary_cs);
      return { ok: report.safeToRun, message_cs: report.summary_cs, collisionReport: report };
    }

    case 'inspect-profile-integrity': {
      ctx.onInspectProfileIntegrity?.();
      const msg = 'Vyhodnocena strukturální integrita a tepelná dilatace vybraného profilu Cortizo.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'sim-run-analysis': {
      ctx.onSwitchWorkspace('simulation');
      ctx.onRunSimulation();
      const msg = 'Spuštěna termomechanická analýza rámu.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'view-undo': {
      ctx.onUndo();
      ctx.dispatcher?.undo();
      const msg = 'Operace vrácena zpět (Memento Undo).';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'view-redo': {
      ctx.onRedo();
      ctx.dispatcher?.redo();
      const msg = 'Operace znovu provedena (Memento Redo).';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'view-zoom-extents': {
      ctx.onZoomExtents?.();
      const msg = 'Pohled přizpůsoben celé sestavě.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'view-clear-selection': {
      ctx.onClearSelection();
      const msg = 'Výběr zrušen.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'measure-toggle-2pt': {
      ctx.onToggleMeasureMode?.();
      const msg = 'Přepnut režim měření 2 bodů ve 3D (klikněte postupně na dva body modelu).';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'measure-clear': {
      ctx.onClearMeasurement?.();
      const msg = 'Měřicí úsečka vymazána.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'part-open-bom': {
      ctx.onOpenBomTab?.();
      const msg = 'Otevřena záložka Kusovník a nářezový plán.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'layer-toggle-glass': {
      ctx.onToggleLayer?.('glass');
      const msg = 'Přepnuta viditelnost zasklení.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'layer-toggle-handles': {
      ctx.onToggleLayer?.('handles');
      const msg = 'Přepnuta viditelnost klik.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'layer-toggle-gaskets': {
      ctx.onToggleLayer?.('gaskets');
      const msg = 'Přepnuta viditelnost těsnění.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'preset-sliding-door': {
      ctx.onApplyPreset?.('sliding-door');
      const msg = 'Použita šablona Posuvné dveře.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    case 'preset-fanlight': {
      ctx.onApplyPreset?.('window-with-fanlight');
      const msg = 'Použita šablona Okno s nadsvětlíkem.';
      ctx.onNotifyStatus(msg);
      return { ok: true, message_cs: msg };
    }

    default: {
      const msg = `Neznámý kontextový příkaz "${actionId}".`;
      ctx.onNotifyStatus(msg);
      return { ok: false, message_cs: msg };
    }
  }
}
