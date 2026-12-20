import { describe, expect, it } from 'vitest';
import { exportShapesToStep } from './ioBridge';
import { loadOpenCascade } from './occtLoader';
import { withOcctScope } from './occtScope';
import { extractProfileSectionFromStep } from './profileSectionExtractor';

describe('kernel/profileSectionExtractor (KROK 11 STEP)', () => {
  it('extrahuje vnější obrys i otvor z vysunutého STEP kvádru s otvorem a odmítne kouli', async () => {
    const oc = await loadOpenCascade();

    // 1. Vytvoř STEP kvádru 40×30×200 mm s vnitřním otvorem 20×10 mm
    const stepBoxWithHole = withOcctScope((scope) => {
      const pOuterMin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const pOuterMax = scope.track(new oc.gp_Pnt_3(40, 30, 200));
      const outer = scope.track(new oc.BRepPrimAPI_MakeBox_4(pOuterMin, pOuterMax));
      const pInnerMin = scope.track(new oc.gp_Pnt_3(10, 10, -5));
      const pInnerMax = scope.track(new oc.gp_Pnt_3(30, 20, 205));
      const inner = scope.track(new oc.BRepPrimAPI_MakeBox_4(pInnerMin, pInnerMax));
      const cut = scope.track(
        new oc.BRepAlgoAPI_Cut_3(
          outer.Shape(),
          inner.Shape(),
          scope.track(new oc.Message_ProgressRange_1()),
        ),
      );
      return exportShapesToStep(oc, [cut.Shape()], 'test-hollow');
    });

    const extracted = extractProfileSectionFromStep(oc, stepBoxWithHole, 'hollow-box.step', 'Z');
    expect(extracted.ok).toBe(true);
    expect(extracted.crossSection?.holes.length).toBe(1);
    const expectedArea = 40 * 30 - 20 * 10; // 1000 mm²
    expect(extracted.sectionProps?.areaMm2).toBeCloseTo(expectedArea, 0);
    expect(extracted.provenance?.sourceHash).toHaveLength(8);

    // 2. Koule není vysunutý profil -> musí vrátit srozumitelnou chybu
    const stepSphere = withOcctScope((scope) => {
      const sph = scope.track(new oc.BRepPrimAPI_MakeSphere_1(30));
      return exportShapesToStep(oc, [sph.Shape()], 'test-sphere');
    });
    const sphereRes = extractProfileSectionFromStep(oc, stepSphere, 'sphere.step');
    expect(sphereRes.ok).toBe(false);
    expect(sphereRes.error).toContain('vysunutý profil');
  }, 30000);
});
