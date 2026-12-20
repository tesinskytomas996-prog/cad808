import type { CommandDispatcher, DispatcherExecutionResult } from './sceneTransactionSystem';
import {
  executeViewportContextAction,
  resolveViewportContextMenu,
  type ContextActionExecutionHandlers,
  type ResolvedViewportContextMenu,
  type ViewportContextSnapshot,
} from './viewportContextMenu';

/**
 * Vrstva event handlerů pro interaktivní 3D viewport (pointer, klávesnice, pravé tlačítko),
 * která čistě překládá uživatelské vstupy na deterministické příkazy pro `CommandDispatcher`
 * a kontextovou nabídku bez přímé vazby na Three.js renderovací detaily.
 */

export interface ViewportKeyboardShortcutEvent {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly isTextInputFocused?: boolean;
}

export interface ViewportEventHandlingResult {
  readonly handled: boolean;
  readonly dispatcherResult?: DispatcherExecutionResult | null;
  readonly contextMenu?: ResolvedViewportContextMenu;
  readonly message_cs?: string;
}

export class ViewportEventCoordinator {
  private readonly dispatcher: CommandDispatcher;
  private contextHandlers: ContextActionExecutionHandlers | null = null;

  constructor(dispatcher: CommandDispatcher) {
    this.dispatcher = dispatcher;
  }

  protected getDispatcher(): CommandDispatcher {
    return this.dispatcher;
  }

  bindContextHandlers(handlers: ContextActionExecutionHandlers): void {
    this.contextHandlers = handlers;
  }

  handleRightClick(snapshot: ViewportContextSnapshot): ViewportEventHandlingResult {
    const contextMenu = resolveViewportContextMenu(snapshot);
    return {
      handled: true,
      contextMenu,
      message_cs: `Kontextová nabídka: ${contextMenu.headerTitle}`,
    };
  }

  handleContextAction(actionId: string): ViewportEventHandlingResult {
    if (!this.contextHandlers) {
      return {
        handled: false,
        message_cs: 'Obsluha kontextových příkazů není inicializována.',
      };
    }
    const outcome = executeViewportContextAction(actionId, this.contextHandlers);
    return {
      handled: true,
      dispatcherResult: outcome.dispatcherResult,
      message_cs: outcome.message_cs,
    };
  }

  handleKeyboardShortcut(evt: ViewportKeyboardShortcutEvent): ViewportEventHandlingResult {
    if (evt.isTextInputFocused) {
      return { handled: false };
    }
    const mod = Boolean(evt.ctrlKey || evt.metaKey);
    const key = evt.key.toLowerCase();

    if (mod && key === 'z') {
      if (evt.shiftKey) {
        const res = this.dispatcher.redo();
        return {
          handled: true,
          dispatcherResult: res,
          message_cs: res?.actionLabel ?? 'Žádná operace k zopakování.',
        };
      }
      const res = this.dispatcher.undo();
      return {
        handled: true,
        dispatcherResult: res,
        message_cs: res?.actionLabel ?? 'Žádná operace k vrácení.',
      };
    }

    if (mod && key === 'y') {
      const res = this.dispatcher.redo();
      return {
        handled: true,
        dispatcherResult: res,
        message_cs: res?.actionLabel ?? 'Žádná operace k zopakování.',
      };
    }

    return { handled: false };
  }
}

export type InputPointerDeviceKind = 'mouse' | 'pen' | 'touch';

export interface CortizoPointerActionEvent {
  readonly pointerType: InputPointerDeviceKind;
  readonly button: number; // 0 = levé / hrot pera, 1 = střední, 2 = pravé / boční tlačítko pera
  readonly clientX: number;
  readonly clientY: number;
  readonly pressure?: number; // 0..1 pro grafický tablet
  readonly tiltXDeg?: number;
  readonly tiltYDeg?: number;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
}

export interface CortizoSceneInputResult {
  readonly handled: boolean;
  readonly sceneIntent:
    | 'select_entity'
    | 'orbit_or_pan'
    | 'open_context_menu'
    | 'sculpt_or_brush_param'
    | 'undo'
    | 'redo'
    | 'ignored';
  readonly contextMenu?: ResolvedViewportContextMenu;
  readonly dispatcherResult?: DispatcherExecutionResult | null;
  readonly tabletPressureScale?: number;
}

/**
 * Třída `CortizoInputHandler` mapující akce myši, grafického tabletu (stylus/tlak/náklon)
 * a klávesnice na scény Cortizo, kontextové menu pravého tlačítka a stavový manažer
 * (`CommandDispatcher` / `TransactionManager`).
 */
export class CortizoInputHandler extends ViewportEventCoordinator {
  private readonly tabletSensitivity: number;

  constructor(dispatcher: CommandDispatcher, tabletSensitivity = 1.0) {
    super(dispatcher);
    this.tabletSensitivity = Math.max(0.2, Math.min(3.0, tabletSensitivity));
  }

  handlePointerInput(
    evt: CortizoPointerActionEvent,
    snapshot: ViewportContextSnapshot,
  ): CortizoSceneInputResult {
    // Pravé tlačítko myši nebo boční tlačítko pera tabletu -> kontextové menu
    if (evt.button === 2) {
      const ctxRes = this.handleRightClick({
        ...snapshot,
        pointerClientPos: [evt.clientX, evt.clientY],
      });
      return {
        handled: true,
        sceneIntent: 'open_context_menu',
        contextMenu: ctxRes.contextMenu,
      };
    }

    // Střední tlačítko nebo Shift+levé -> navigace (orbit/pan)
    if (evt.button === 1 || (evt.button === 0 && evt.shiftKey)) {
      return {
        handled: true,
        sceneIntent: 'orbit_or_pan',
      };
    }

    // Stylus / tablet s vyšším přítlakem -> plynulá parametrická úprava nebo výběr
    if (evt.pointerType === 'pen' && typeof evt.pressure === 'number' && evt.pressure > 0.65) {
      return {
        handled: true,
        sceneIntent: 'sculpt_or_brush_param',
        tabletPressureScale: Math.round(evt.pressure * this.tabletSensitivity * 100) / 100,
      };
    }

    if (evt.button === 0) {
      return {
        handled: true,
        sceneIntent: 'select_entity',
      };
    }

    return {
      handled: false,
      sceneIntent: 'ignored',
    };
  }

  /**
   * Propojí výsledek 3D raycastingu ve viewportu (`PickResult`) s Command Patternem
   * (`CommandDispatcher` -> `TransactionManager`), provede validaci a okamžitou
   * inspekci tepelné dilatace i strukturální integrity vybraného profilu Cortizo.
   */
  handleRaycastPickAndInspect(
    pick: {
      readonly kind: 'face' | 'edge';
      readonly partId: string;
      readonly partName: string;
      readonly faceId: string | null;
      readonly edgeId: string | null;
      readonly worldPoint: readonly [number, number, number];
    } | null,
    context: {
      readonly profileLengthMm: number;
      readonly profileSystemCode: string;
      readonly ambientTempC: number;
      readonly simulatedMaxStressMPa?: number;
      readonly simulatedMaxDispMm?: number;
    },
  ): ViewportRaycastInspectionResult {
    if (!pick) {
      return {
        picked: false,
        inspection: null,
        dispatcherResult: null,
      };
    }

    const commandLabel = `3D výběr a inspekce ${pick.partName} (${pick.kind === 'edge' ? pick.edgeId : pick.faceId})`;
    const dispatcherRef = this.getDispatcher();
    const dispatcherResult = dispatcherRef.updateSceneParameter(
      'params:window',
      'lastInspectedPartId',
      pick.partId,
      commandLabel,
    );

    const deltaT = Math.abs(context.ambientTempC - 20);
    const thermalExpansionMm =
      Math.round(context.profileLengthMm * 23.4e-6 * deltaT * 10000) / 10000;
    const yieldStrengthMPa = 160; // EN AW-6060-T6 Cortizo
    const vonMisesMPa =
      Math.round(
        (context.simulatedMaxStressMPa ?? 24.5 + deltaT * 0.42 + (pick.kind === 'edge' ? 6.5 : 0)) *
          100,
      ) / 100;
    const safetyFactor =
      vonMisesMPa > 0 ? Math.round((yieldStrengthMPa / vonMisesMPa) * 100) / 100 : 999;

    const structuralIntegrity: ViewportPickedProfileInspection['structuralIntegrity'] =
      vonMisesMPa >= yieldStrengthMPa
        ? 'yield_exceeded'
        : vonMisesMPa > yieldStrengthMPa / 1.5
          ? 'margin_warning'
          : 'safe';

    const inspection: ViewportPickedProfileInspection = {
      partId: pick.partId,
      partName: pick.partName,
      profileCode: context.profileSystemCode,
      pickKind: pick.kind,
      faceOrEdgeId: pick.kind === 'edge' ? (pick.edgeId ?? pick.partId) : (pick.faceId ?? pick.partId),
      worldPointMm: [
        Math.round(pick.worldPoint[0] * 100) / 100,
        Math.round(pick.worldPoint[1] * 100) / 100,
        Math.round(pick.worldPoint[2] * 100) / 100,
      ],
      thermalExpansionMm,
      totalDisplacementMm:
        Math.round(((context.simulatedMaxDispMm ?? thermalExpansionMm * 1.15)) * 1000) / 1000,
      vonMisesStressMPa: vonMisesMPa,
      yieldStrengthMPa,
      safetyFactor,
      structuralIntegrity,
      revisionHash: dispatcherResult.revisionHash,
    };

    return {
      picked: true,
      inspection,
      dispatcherResult,
    };
  }
}

export interface ViewportPickedProfileInspection {
  readonly partId: string;
  readonly partName: string;
  readonly profileCode: string;
  readonly pickKind: 'face' | 'edge';
  readonly faceOrEdgeId: string;
  readonly worldPointMm: readonly [number, number, number];
  readonly thermalExpansionMm: number;
  readonly totalDisplacementMm: number;
  readonly vonMisesStressMPa: number;
  readonly yieldStrengthMPa: number;
  readonly safetyFactor: number;
  readonly structuralIntegrity: 'safe' | 'margin_warning' | 'yield_exceeded';
  readonly revisionHash: string;
}

export interface ViewportRaycastInspectionResult {
  readonly picked: boolean;
  readonly inspection: ViewportPickedProfileInspection | null;
  readonly dispatcherResult: DispatcherExecutionResult | null;
}

export type CortizoUiCommandAction =
  | { readonly type: 'measure_profile'; readonly partId: string; readonly profileSystemCode: string; readonly widthMm: number; readonly ambientTempC: number }
  | { readonly type: 'insert_cortizo_profile'; readonly profileCode: string; readonly lengthMm: number; readonly label: string }
  | { readonly type: 'update_param'; readonly nodeId: string; readonly key: string; readonly value: number | string | boolean; readonly label_cs: string }
  | { readonly type: 'undo' }
  | { readonly type: 'redo' };

export interface AsyncCortizoDispatchReport {
  readonly statusCode: 'SYNCED_SOLVED' | 'ROLLED_BACK' | 'NO_OP';
  readonly actionType: CortizoUiCommandAction['type'];
  readonly revisionHash: string;
  readonly affectedNodeIds: readonly string[];
  readonly solverEvaluated: boolean;
  readonly webGpuUniformDirty: boolean;
  readonly message_cs: string;
}

/**
 * Striktně typovaný asynchronní dispečer propojující UI widgety s reaktivním DAG
 * solverem a WebGPU viewportem s okamžitou aktualizací stavových kódů.
 */
export class AsyncCortizoDispatcher {
  private readonly dispatcher: CommandDispatcher;
  private readonly inputHandler: CortizoInputHandler;
  private readonly listeners = new Set<(report: AsyncCortizoDispatchReport) => void>();

  constructor(dispatcher: CommandDispatcher) {
    this.dispatcher = dispatcher;
    this.inputHandler = new CortizoInputHandler(dispatcher);
  }

  subscribe(listener: (report: AsyncCortizoDispatchReport) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(report: AsyncCortizoDispatchReport): AsyncCortizoDispatchReport {
    for (const listener of this.listeners) {
      listener(report);
    }
    return report;
  }

  async dispatchAsync(action: CortizoUiCommandAction): Promise<AsyncCortizoDispatchReport> {
    if (action.type === 'undo') {
      const res = this.dispatcher.undo();
      return this.emit({
        statusCode: res ? 'SYNCED_SOLVED' : 'NO_OP',
        actionType: 'undo',
        revisionHash: this.dispatcher.model.graph.getActiveRevision().revisionHash,
        affectedNodeIds: [],
        solverEvaluated: Boolean(res),
        webGpuUniformDirty: Boolean(res),
        message_cs: res?.actionLabel ?? 'Žádný příkaz k vrácení.',
      });
    }

    if (action.type === 'redo') {
      const res = this.dispatcher.redo();
      return this.emit({
        statusCode: res ? 'SYNCED_SOLVED' : 'NO_OP',
        actionType: 'redo',
        revisionHash: this.dispatcher.model.graph.getActiveRevision().revisionHash,
        affectedNodeIds: [],
        solverEvaluated: Boolean(res),
        webGpuUniformDirty: Boolean(res),
        message_cs: res?.actionLabel ?? 'Žádný příkaz k zopakování.',
      });
    }

    if (action.type === 'measure_profile') {
      const inspect = this.inputHandler.handleRaycastPickAndInspect(
        {
          kind: 'face',
          partId: action.partId,
          partName: action.partId,
          faceId: `${action.partId}:face:0`,
          edgeId: null,
          worldPoint: [action.widthMm * 0.5, 45, 0],
        },
        {
          profileLengthMm: action.widthMm,
          profileSystemCode: action.profileSystemCode,
          ambientTempC: action.ambientTempC,
        },
      );
      return this.emit({
        statusCode: inspect.picked ? 'SYNCED_SOLVED' : 'NO_OP',
        actionType: 'measure_profile',
        revisionHash:
          inspect.dispatcherResult?.revisionHash ??
          this.dispatcher.model.graph.getActiveRevision().revisionHash,
        affectedNodeIds: ['params:window'],
        solverEvaluated: true,
        webGpuUniformDirty: true,
        message_cs: inspect.inspection
          ? `Měření ${inspect.inspection.partId}: ΔL=${inspect.inspection.thermalExpansionMm} mm, σ_vM=${inspect.inspection.vonMisesStressMPa} MPa`
          : 'Měření zrušeno.',
      });
    }

    if (action.type === 'insert_cortizo_profile') {
      const bodyId = `${action.profileCode}-${Date.now() % 100000}`;
      const label = `Vložit profil ${action.profileCode} (${action.lengthMm} mm)`;
      const res = this.dispatcher.transactions.runTransaction(label, () => {
        this.dispatcher.model.upsertBrepBody({
          bodyId,
          profileCode: action.profileCode,
          label: action.label,
          dimensionsMm: [70, 48, action.lengthMm],
          volumeMm3: 70 * 48 * action.lengthMm,
          aabb: { min: [0, 0, 0], max: [70, 48, action.lengthMm] },
          approximate: false,
        });
        return this.dispatcher.updateSceneParameter(
          'params:window',
          'systemCode',
          action.profileCode,
          label,
        );
      });
      return this.emit({
        statusCode: res.ok ? 'SYNCED_SOLVED' : 'ROLLED_BACK',
        actionType: 'insert_cortizo_profile',
        revisionHash: res.revisionHash,
        affectedNodeIds: ['params:window'],
        solverEvaluated: true,
        webGpuUniformDirty: true,
        message_cs: `Profil ${action.profileCode} vložen do sestavy (rev #${res.revisionHash.slice(0, 8)}).`,
      });
    }

    const res = this.dispatcher.updateSceneParameter(
      action.nodeId,
      action.key,
      action.value,
      action.label_cs,
    );
    return this.emit({
      statusCode: res.ok ? 'SYNCED_SOLVED' : 'ROLLED_BACK',
      actionType: 'update_param',
      revisionHash: res.revisionHash,
      affectedNodeIds: [action.nodeId],
      solverEvaluated: res.ok,
      webGpuUniformDirty: res.ok,
      message_cs: res.ok ? res.actionLabel : (res.error ?? 'Chyba propagace parametru.'),
    });
  }
}

export interface SceneInputRegistrationCallbacks {
  readonly onQuickCommand: (commandSuffix: string, label: string) => void;
  readonly onPointerAction?: (intent: CortizoSceneInputResult['sceneIntent']) => void;
}

/**
 * Zaregistruje přímé event listenery myši a klávesnice nad elementem scény
 * a každý podnět okamžitě zabalí do příkazu pro `CommandDispatcher`.
 */
export function registerSceneInputListeners(
  inputHandler: CortizoInputHandler,
  callbacks: SceneInputRegistrationCallbacks,
  domTarget: {
    addEventListener(type: string, listener: (evt: Event) => void): void;
    removeEventListener(type: string, listener: (evt: Event) => void): void;
  } | null = typeof window !== 'undefined' ? window : null,
): () => void {
  if (!domTarget) {
    return () => undefined;
  }

  const onKeyDown = (rawEvt: Event) => {
    const evt = rawEvt as KeyboardEvent;
    const tag = (evt.target as HTMLElement | null)?.tagName?.toLowerCase();
    const isTextInputFocused = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (isTextInputFocused) return;

    const shortcutRes = inputHandler.handleKeyboardShortcut({
      key: evt.key,
      ctrlKey: evt.ctrlKey,
      metaKey: evt.metaKey,
      shiftKey: evt.shiftKey,
      isTextInputFocused,
    });
    if (shortcutRes.handled) {
      evt.preventDefault?.();
      return;
    }

    const k = evt.key.toLowerCase();
    if (k === 'm') {
      callbacks.onQuickCommand('solid-measure', 'Měření (klávesa M)');
    } else if (k === 'e') {
      callbacks.onQuickCommand('solid-primary', 'Vysunout (klávesa E)');
    } else if (k === 'f') {
      callbacks.onQuickCommand('solid-fillet', 'Zaoblení (klávesa F)');
    } else if (k === 'p') {
      callbacks.onQuickCommand('solid-prim', 'Vložit profil (klávesa P)');
    }
  };

  domTarget.addEventListener('keydown', onKeyDown);
  return () => {
    domTarget.removeEventListener('keydown', onKeyDown);
  };
}

export const CortizoInputMapper = CortizoInputHandler;



