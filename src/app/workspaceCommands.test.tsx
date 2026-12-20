import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { ManufacturePanel } from './ui/ManufacturePanel';
import { SimulationLegendOverlay } from './ui/SimulationLegendOverlay';
import { SimulationPanel } from './ui/SimulationPanel';
import { StatusIndicator } from './ui/StatusIndicator';
import { useWorkflowStore } from './stores/workflowStore';
import {
  camInputSchema,
  collectZodFieldErrors,
  computeRevisionHash,
  simulationInputSchema,
} from './workspaceSchemas';

describe('app/workspaceCommands & UI (KROK 9)', () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
  });

  it('validuje vstupy simulace a CAM přes Zod se srozumitelnými českými chybami u pole', () => {
    const badSim = simulationInputSchema.safeParse({
      materialId: 'en-aw-6063-t5',
      fixedSupportRef: '',
      windPressurePa: -50,
      windDirX: 0,
      windDirY: 0,
      windDirZ: 0,
      pointForceN: 100,
      gravityEnabled: true,
      meshElementSizeMm: 1,
      meshOrder: 'linear',
      deformationScale: 10,
    });
    expect(badSim.success).toBe(false);
    if (!badSim.success) {
      const errs = collectZodFieldErrors(badSim.error);
      expect(errs.fixedSupportRef).toBeTruthy();
      expect(errs.windPressurePa).toContain('záporný');
      expect(errs.windDirZ).toContain('nulový');
      expect(errs.meshElementSizeMm).toContain('5 mm');
    }

    const badCam = camInputSchema.safeParse({
      machineId: 'grblMm',
      operationKind: 'contour',
      toolDiameterMm: 6,
      spindleRpm: 12000,
      cutFeedMmMin: 1200,
      plungeFeedMmMin: 1500,
      topZMm: 5,
      safeZMm: 2,
      targetDepthMm: 6,
      stepDownMm: 10,
      stepOverRatio: 0.45,
      compensation: 'outside',
    });
    expect(badCam.success).toBe(false);
    if (!badCam.success) {
      const errs = collectZodFieldErrors(badCam.error);
      expect(errs.safeZMm).toContain('striktně nad');
      expect(errs.stepDownMm).toContain('překročit');
      expect(errs.plungeFeedMmMin).toContain('vyšší');
    }
  });

  it('převádí úpravy na příkazy s Undo/Redo a změna šířky zastará simulaci i CAM', async () => {
    const store = useWorkflowStore.getState();
    expect(store.updateWindowDims({ widthMm: 1400 })).toBe(true);
    expect(useWorkflowStore.getState().params.windowDims.widthMm).toBe(1400);
    expect(useWorkflowStore.getState().historyMeta.canUndo).toBe(true);

    // Vygenerovat CAM dráhu
    expect(useWorkflowStore.getState().generateCamToolpath()).toBe(true);
    expect(useWorkflowStore.getState().camState.status).toBe('current');

    // Spustit simulaci
    await useWorkflowStore.getState().runSimulation();
    expect(useWorkflowStore.getState().simulationState.status).toBe('current');
    expect(useWorkflowStore.getState().simulationState.result?.classification).toBe('orientacni');

    // Změna šířky okna musí zastarat oba výsledky
    expect(useWorkflowStore.getState().updateWindowDims({ widthMm: 1650 })).toBe(true);
    expect(useWorkflowStore.getState().simulationState.status).toBe('stale');
    expect(useWorkflowStore.getState().camState.status).toBe('stale');

    // Undo vrátí šířku zpět na 1400 mm
    useWorkflowStore.getState().undo();
    expect(useWorkflowStore.getState().params.windowDims.widthMm).toBe(1400);
    // Redo vrátí na 1650 mm
    useWorkflowStore.getState().redo();
    expect(useWorkflowStore.getState().params.windowDims.widthMm).toBe(1650);

    // Hash revize je deterministický
    expect(computeRevisionHash({ a: 1, b: 2 })).toBe(computeRevisionHash({ b: 2, a: 1 }));
  });

  it('vykresluje StatusIndicator, štítek ORIENTAČNÍ/PŘIBLIŽNĚ, blokovaný export u zastaralých dat a dialog s hashem revize', async () => {
    expect(renderToStaticMarkup(<StatusIndicator status="current" />)).toContain('Aktuální');
    expect(renderToStaticMarkup(<StatusIndicator status="stale" />)).toContain('Zastaralý');
    expect(renderToStaticMarkup(<StatusIndicator status="running" />)).toContain('Probíhá');
    expect(renderToStaticMarkup(<StatusIndicator status="error" />)).toContain('Chyba');

    await useWorkflowStore.getState().runSimulation();
    useWorkflowStore.getState().generateCamToolpath();
    const s1 = useWorkflowStore.getState();

    const simHtml = renderToStaticMarkup(
      <SimulationPanel
        isDark
        windowDims={s1.params.windowDims}
        windowErrors={{}}
        containsApproximate={s1.params.containsApproximateCrossSection}
        values={s1.params.simulation}
        errors={{}}
        simulationState={s1.simulationState}
        onUpdateWindowDims={() => {}}
        onToggleApproximate={() => {}}
        onUpdateValues={() => {}}
        onRun={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(simHtml).toContain('ORIENTAČNÍ');
    expect(simHtml).toContain('PŘIBLIŽNĚ');

    const legendHtml = renderToStaticMarkup(
      <SimulationLegendOverlay
        result={s1.simulationState.result!}
        deformationScale={10}
        isStale={false}
        isDark
        onChangeDeformationScale={() => {}}
      />,
    );
    expect(legendHtml).toContain('MPa');
    expect(legendHtml).toContain('ORIENTAČNÍ');

    // Zastaralý CAM stav blokuje tlačítko Export G-kódu
    useWorkflowStore.getState().updateWindowDims({ widthMm: 1500 });
    const sStale = useWorkflowStore.getState();
    const camStaleHtml = renderToStaticMarkup(
      <ManufacturePanel
        isDark
        windowDims={sStale.params.windowDims}
        windowErrors={{}}
        containsApproximate={sStale.params.containsApproximateCrossSection}
        values={sStale.params.cam}
        errors={{}}
        camState={sStale.camState}
        exportDialogOpen={false}
        onUpdateWindowDims={() => {}}
        onUpdateValues={() => {}}
        onGenerateToolpath={() => {}}
        onTogglePlayBackplot={() => {}}
        onScrubBackplot={() => {}}
        onOpenExportDialog={() => {}}
        onConfirmExportGcode={() => {}}
      />,
    );
    expect(camStaleHtml).toContain('disabled=""');
    expect(camStaleHtml).toContain('Zastaralý');

    // Po přegenerování lze otevřít dialog s hashem revize
    useWorkflowStore.getState().generateCamToolpath();
    const sReady = useWorkflowStore.getState();
    const dialogHtml = renderToStaticMarkup(
      <ManufacturePanel
        isDark
        windowDims={sReady.params.windowDims}
        windowErrors={{}}
        containsApproximate={sReady.params.containsApproximateCrossSection}
        values={sReady.params.cam}
        errors={{}}
        camState={sReady.camState}
        exportDialogOpen
        onUpdateWindowDims={() => {}}
        onUpdateValues={() => {}}
        onGenerateToolpath={() => {}}
        onTogglePlayBackplot={() => {}}
        onScrubBackplot={() => {}}
        onOpenExportDialog={() => {}}
        onConfirmExportGcode={() => {}}
      />,
    );
    expect(dialogHtml).toContain('Ověření před exportem G-kódu');
    expect(dialogHtml).toContain(`#${sReady.camState.revisionHash}`);
  });
});
