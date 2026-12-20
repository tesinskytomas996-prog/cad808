import type { AssemblyDocument } from './schema';

/**
 * Integrační testovací framework pro automatické ověření geometrické integrity
 * a provádění pádových / fuzz testů sestav (extrémní rozměry, NaN/Infinity,
 * neplatné odkazy, cykly nebo prázdné sestavy nesmí shodit výpočetní jádro).
 */

export interface AssemblyIntegrityIssue {
  readonly code:
    | 'EMPTY_ASSEMBLY'
    | 'DUPLICATE_COMPONENT_ID'
    | 'INVALID_COMPONENT_DIMENSION'
    | 'INVALID_TRANSFORM'
    | 'BROKEN_CONSTRAINT_REF'
    | 'MISSING_ROOT';
  readonly entityId: string;
  readonly message_cs: string;
}

export interface AssemblyIntegrityReport {
  readonly valid: boolean;
  readonly checkedComponents: number;
  readonly checkedConstraints: number;
  readonly issues: readonly AssemblyIntegrityIssue[];
}

export interface CrashTestScenario<TInput> {
  readonly id: string;
  readonly label: string;
  readonly input: TInput;
}

export interface CrashTestCaseResult {
  readonly id: string;
  readonly label: string;
  readonly survived: boolean;
  readonly rejectedGracefully: boolean;
  readonly errorMessage?: string;
  readonly durationMs: number;
}

export interface CrashTestSuiteReport {
  readonly totalScenarios: number;
  readonly survivedCount: number;
  readonly crashedCount: number;
  readonly allSurvived: boolean;
  readonly results: readonly CrashTestCaseResult[];
}

/**
 * Zkontroluje základní geometrickou a referenční integritu sestavy.
 */
export function verifyAssemblyGeometricIntegrity(
  assembly: AssemblyDocument,
): AssemblyIntegrityReport {
  const issues: AssemblyIntegrityIssue[] = [];
  const seenIds = new Set<string>();

  if (!assembly.components || assembly.components.length === 0) {
    issues.push({
      code: 'EMPTY_ASSEMBLY',
      entityId: assembly.id,
      message_cs: `Sestava "${assembly.id}" neobsahuje žádné komponenty.`,
    });
  }

  for (const comp of assembly.components) {
    if (seenIds.has(comp.id)) {
      issues.push({
        code: 'DUPLICATE_COMPONENT_ID',
        entityId: comp.id,
        message_cs: `Duplicitní identifikátor komponenty "${comp.id}".`,
      });
    }
    seenIds.add(comp.id);

    if (
      !Number.isFinite(comp.lengthMm) ||
      comp.lengthMm <= 0 ||
      !Number.isFinite(comp.sectionWidthMm) ||
      comp.sectionWidthMm <= 0 ||
      !Number.isFinite(comp.sectionHeightMm) ||
      comp.sectionHeightMm <= 0 ||
      !Number.isFinite(comp.wallThicknessMm) ||
      comp.wallThicknessMm <= 0
    ) {
      issues.push({
        code: 'INVALID_COMPONENT_DIMENSION',
        entityId: comp.id,
        message_cs: `Komponenta "${comp.id}" má neplatné rozměry (musí být konečná kladná čísla).`,
      });
    }

    const posOk = comp.transform.position.every((n) => Number.isFinite(n));
    const rotOk = comp.transform.rotationDeg.every((n) => Number.isFinite(n));
    if (!posOk || !rotOk) {
      issues.push({
        code: 'INVALID_TRANSFORM',
        entityId: comp.id,
        message_cs: `Komponenta "${comp.id}" má neplatnou transformaci (NaN/Infinity).`,
      });
    }
  }

  if (assembly.components.length > 0 && !seenIds.has(assembly.rootComponentId)) {
    issues.push({
      code: 'MISSING_ROOT',
      entityId: assembly.rootComponentId,
      message_cs: `Kořenová komponenta "${assembly.rootComponentId}" v sestavě chybí.`,
    });
  }

  for (const c of assembly.constraints) {
    if (!seenIds.has(c.entityA.componentId)) {
      issues.push({
        code: 'BROKEN_CONSTRAINT_REF',
        entityId: c.id,
        message_cs: `Vazba "${c.id}" odkazuje na neexistující komponentu A "${c.entityA.componentId}".`,
      });
    }
    if (c.entityB && !seenIds.has(c.entityB.componentId)) {
      issues.push({
        code: 'BROKEN_CONSTRAINT_REF',
        entityId: c.id,
        message_cs: `Vazba "${c.id}" odkazuje na neexistující komponentu B "${c.entityB.componentId}".`,
      });
    }
  }

  return {
    valid: issues.length === 0,
    checkedComponents: assembly.components.length,
    checkedConstraints: assembly.constraints.length,
    issues,
  };
}

/**
 * Spustí sadu pádových / stresových testů a ověří, že testovaná funkce
 * nevyhodí neřízenou výjimku (buď doběhne s výsledkem, nebo vrátí řízené `ok: false`).
 */
export function runAssemblyCrashTestSuite<TInput>(
  scenarios: readonly CrashTestScenario<TInput>[],
  execute: (input: TInput) => { readonly ok: boolean; readonly error?: string },
): CrashTestSuiteReport {
  const results: CrashTestCaseResult[] = [];
  let survivedCount = 0;

  for (const scenario of scenarios) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const res = execute(scenario.input);
      const durationMs =
        Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0) * 100) /
        100;
      survivedCount += 1;
      results.push({
        id: scenario.id,
        label: scenario.label,
        survived: true,
        rejectedGracefully: !res.ok,
        errorMessage: res.error,
        durationMs,
      });
    } catch (err) {
      const durationMs =
        Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0) * 100) /
        100;
      results.push({
        id: scenario.id,
        label: scenario.label,
        survived: false,
        rejectedGracefully: false,
        errorMessage: err instanceof Error ? err.message : String(err),
        durationMs,
      });
    }
  }

  return {
    totalScenarios: scenarios.length,
    survivedCount,
    crashedCount: scenarios.length - survivedCount,
    allSurvived: survivedCount === scenarios.length,
    results,
  };
}
