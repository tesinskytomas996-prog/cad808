import { describe, expect, it, vi } from 'vitest';
import {
  createWindowFrameAssembly,
  runAssemblyCrashTestSuite,
  verifyAssemblyGeometricIntegrity,
  type AssemblyDocument,
} from './extensions/assembly';
import { ReactiveStateBridge } from './app/reactiveStateBridge';
import { UserParametersEngine } from './app/userParametersEngine';

describe('user parameters, reactive UI bridge & assembly integrity/crash harness', () => {
  it('bezpečně vyhodnocuje skriptované uživatelské parametry, pravidla i detekuje cykly', () => {
    const engine = new UserParametersEngine();
    engine.defineParameter({ id: 'sirka', label: 'Šířka rámu', expression: '1200', unit: 'mm', min: 300, max: 4000 });
    engine.defineParameter({ id: 'ram', label: 'Šířka profilu', expression: '60', unit: 'mm' });
    const res = engine.defineParameter({
      id: 'svetla_sirka',
      label: 'Světlá šířka',
      expression: 'sirka - 2 * ram',
      unit: 'mm',
    });

    expect(res.valid).toBe(true);
    expect(res.values.svetla_sirka).toBe(1080);

    // Geometrické pravidlo: světlá šířka musí být alespoň 500 mm
    const ruleOk = engine.defineRule({
      id: 'min_clear',
      label: 'Minimální průchod',
      expression: 'svetla_sirka',
      operator: '>=',
      threshold: 500,
      message_cs: 'Světlá šířka musí být alespoň 500 mm.',
    });
    expect(ruleOk.valid).toBe(true);

    // Změna šířky okamžitě přepočítá závislou hierarchii a zachytí porušení pravidla
    const ruleFail = engine.setParameterExpression('sirka', '500');
    expect(ruleFail.values.svetla_sirka).toBe(380);
    expect(ruleFail.valid).toBe(false);
    expect(ruleFail.ruleViolations[0]?.ruleId).toBe('min_clear');

    // Cyklická závislost je čistě odmítnuta bez pádu
    const cycle = engine.setParameterExpression('ram', 'svetla_sirka / 2');
    expect(cycle.valid).toBe(false);
    expect(cycle.errors.some((e) => e.includes('cyklus'))).toBe(true);
  });

  it('reaktivní bridge označí jen dotčené uzly, přeskočí čisté větve a okamžitě upozorní UI subscribery', () => {
    const bridge = new ReactiveStateBridge(
      [
        {
          id: 'p_width',
          kind: 'parameter',
          label: 'Šířka',
          dependsOn: [],
          payload: { width: 1200 },
          approximate: false,
          provenance: {},
        },
        {
          id: 'p_color',
          kind: 'parameter',
          label: 'Barva laku',
          dependsOn: [],
          payload: { ral: 9016 },
          approximate: false,
          provenance: {},
        },
        {
          id: 'geom_frame',
          kind: 'feature',
          label: 'Geometrie rámu',
          dependsOn: ['p_width'],
          payload: {},
          approximate: false,
          provenance: {},
        },
        {
          id: 'ui_bom',
          kind: 'result',
          label: 'Kusovník',
          dependsOn: ['geom_frame'],
          payload: {},
          approximate: false,
          provenance: {},
        },
        {
          id: 'ui_paint_badge',
          kind: 'result',
          label: 'Štítek barvy',
          dependsOn: ['p_color'],
          payload: {},
          approximate: false,
          provenance: {},
        },
      ],
      [{ id: 'width', label: 'Šířka', expression: '1200', unit: 'mm', min: 300, max: 4000 }],
    );

    bridge.registerComputeHandler('geom_frame', (_n, _deps, params) => ({
      cutLengthMm: (params.width ?? 1200) - 10,
    }));
    bridge.registerComputeHandler('ui_bom', (_n, deps) => {
      const g = deps.geom_frame as { cutLengthMm: number };
      return { totalCutMm: g.cutLengthMm * 2 };
    });

    // Počáteční plný přepočet
    bridge.recomputeDirty();

    const bomListener = vi.fn();
    const paintListener = vi.fn();
    bridge.subscribeNode('ui_bom', bomListener);
    bridge.subscribeNode('ui_paint_badge', paintListener);

    // Změna šířky z UI smí zneplatnit a přepočítat jen geom_frame + ui_bom (ne ui_paint_badge!)
    const { invalidatedNodeIds } = bridge.updateParameterFromUi('width', '1500', 'p_width');
    expect(invalidatedNodeIds).toContain('geom_frame');
    expect(invalidatedNodeIds).toContain('ui_bom');
    expect(invalidatedNodeIds).not.toContain('ui_paint_badge');

    const diff = bridge.recomputeDirty();
    expect(diff.recomputedNodeIds).toContain('geom_frame');
    expect(diff.recomputedNodeIds).toContain('ui_bom');
    expect(diff.skippedCleanNodeIds).toContain('p_color');
    expect(diff.skippedCleanNodeIds).toContain('ui_paint_badge');

    expect(bridge.getNodeValue<{ totalCutMm: number }>('ui_bom')?.totalCutMm).toBe(2980);
    expect(bomListener).toHaveBeenCalled();
    expect(paintListener).not.toHaveBeenCalled();
  });

  it('integrační testovací framework ověří integritu sestavy a ustojí pádové/extrémní scénáře', () => {
    const validAsm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const okCheck = verifyAssemblyGeometricIntegrity(validAsm);
    expect(okCheck.valid).toBe(true);
    expect(okCheck.issues.length).toBe(0);

    const crashReport = runAssemblyCrashTestSuite<AssemblyDocument>(
      [
        {
          id: 'empty',
          label: 'Prázdná sestava',
          input: { ...validAsm, components: [], constraints: [] },
        },
        {
          id: 'nan_dim',
          label: 'NaN délka komponenty',
          input: {
            ...validAsm,
            components: [{ ...validAsm.components[0]!, lengthMm: Number.NaN }],
            constraints: [],
          },
        },
        {
          id: 'neg_dim',
          label: 'Záporná délka',
          input: {
            ...validAsm,
            components: [{ ...validAsm.components[0]!, lengthMm: -500 }],
            constraints: [],
          },
        },
        {
          id: 'broken_ref',
          label: 'Rozbitý odkaz vazby',
          input: {
            ...validAsm,
            constraints: [
              {
                ...validAsm.constraints[0]!,
                entityA: {
                  ...validAsm.constraints[0]!.entityA,
                  componentId: 'ghost_component',
                },
              },
            ],
          },
        },
      ],
      (asm) => {
        const check = verifyAssemblyGeometricIntegrity(asm);
        return {
          ok: check.valid,
          error: check.issues[0]?.message_cs,
        };
      },
    );

    expect(crashReport.allSurvived).toBe(true);
    expect(crashReport.crashedCount).toBe(0);
    expect(crashReport.results.every((r) => r.rejectedGracefully)).toBe(true);
  });
});
