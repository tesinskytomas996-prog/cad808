import type { AssemblyDocument } from './schema';
import type { MiterJointNodeInput } from '../manufacturing/miterCutGenerator';
import { computeIntersectionFromNormals } from '../manufacturing/miterCutGenerator';

/**
 * Asynchronní validátor vstupů sestavy a výrobních parametrů.
 * Podporuje přerušení (`AbortSignal`) a generační token, aby zastaralá validace
 * nikdy nepřepsala novější výsledek a systém včas zachytil nekonzistentní parametry.
 */

export type AsyncValidationSeverity = 'error' | 'warning';

export interface AsyncValidationIssue {
  readonly code:
    | 'E_DIMENSION_NON_POSITIVE'
    | 'E_DIMENSION_OVERSIZED'
    | 'W_MIN_CLAMP_LENGTH'
    | 'E_DUPLICATE_COMPONENT_ID'
    | 'E_INVALID_NORMAL'
    | 'E_DEGENERATE_JOINT_ANGLE'
    | 'E_NEGATIVE_CLEARANCE'
    | 'E_NEGATIVE_KERF'
    | 'E_OVERSIZED_FOR_STOCK_BAR'
    | 'E_INVALID_FINITE_NUMBER'
    | 'E_UNKNOWN_JOINT_COMPONENT';
  readonly severity: AsyncValidationSeverity;
  readonly path: string;
  readonly message_cs: string;
}

export interface AsyncValidationInput {
  readonly assembly: AssemblyDocument;
  readonly parameters?: Readonly<Record<string, number>>;
  readonly jointNodes?: readonly MiterJointNodeInput[];
  readonly stockBarLengthMm?: number;
  readonly kerfMm?: number;
  readonly minClampLengthMm?: number;
  readonly safetyClearanceMm?: number;
}

export interface AsyncValidationReport {
  readonly valid: boolean;
  readonly cancelled: boolean;
  readonly stale: boolean;
  readonly generation: number;
  readonly checkedCount: number;
  readonly durationMs: number;
  readonly issues: readonly AsyncValidationIssue[];
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Spustí jednorázovou asynchronní validaci vstupů s možností přerušení přes `AbortSignal`.
 */
export async function validateInputsAsync(
  input: AsyncValidationInput,
  options?: {
    readonly signal?: AbortSignal;
    readonly generation?: number;
    readonly yieldEvery?: number;
  },
): Promise<AsyncValidationReport> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const signal = options?.signal;
  const generation = options?.generation ?? 1;
  const yieldEvery = Math.max(4, options?.yieldEvery ?? 8);
  const issues: AsyncValidationIssue[] = [];
  let checkedCount = 0;

  const cancelledReport = (): AsyncValidationReport => ({
    valid: false,
    cancelled: true,
    stale: false,
    generation,
    checkedCount,
    durationMs: Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) / 100,
    issues,
  });

  if (signal?.aborted) {
    return cancelledReport();
  }

  const stockBarLengthMm = input.stockBarLengthMm ?? 6000;
  const kerfMm = input.kerfMm ?? 3.2;
  const minClampLengthMm = input.minClampLengthMm ?? 220;
  const safetyClearanceMm = input.safetyClearanceMm ?? 1.5;

  // 1. Globální výrobní parametry
  if (!Number.isFinite(stockBarLengthMm) || stockBarLengthMm <= 0) {
    issues.push({
      code: 'E_INVALID_FINITE_NUMBER',
      severity: 'error',
      path: 'stockBarLengthMm',
      message_cs: `Délka surové tyče musí být kladné konečné číslo (zadáno ${stockBarLengthMm}).`,
    });
  }
  if (!Number.isFinite(kerfMm) || kerfMm < 0) {
    issues.push({
      code: 'E_NEGATIVE_KERF',
      severity: 'error',
      path: 'kerfMm',
      message_cs: `Šířka řezu (kerf) nesmí být záporná (zadáno ${kerfMm} mm).`,
    });
  }
  if (!Number.isFinite(safetyClearanceMm) || safetyClearanceMm < 0) {
    issues.push({
      code: 'E_NEGATIVE_CLEARANCE',
      severity: 'error',
      path: 'safetyClearanceMm',
      message_cs: `Bezpečnostní vůle pro predikci kolizí nesmí být záporná (zadáno ${safetyClearanceMm} mm).`,
    });
  }
  checkedCount += 3;

  // 2. Parametry sestavy
  if (input.parameters) {
    for (const [key, value] of Object.entries(input.parameters)) {
      if (!Number.isFinite(value)) {
        issues.push({
          code: 'E_INVALID_FINITE_NUMBER',
          severity: 'error',
          path: `parameters.${key}`,
          message_cs: `Parametr "${key}" musí být konečné číslo.`,
        });
      } else if ((key === 'widthMm' || key === 'heightMm') && value <= 0) {
        issues.push({
          code: 'E_DIMENSION_NON_POSITIVE',
          severity: 'error',
          path: `parameters.${key}`,
          message_cs: `Rozměr "${key}" musí být kladný (zadáno ${value} mm).`,
        });
      }
      checkedCount += 1;
    }
  }

  await yieldTick();
  if (signal?.aborted) {
    return cancelledReport();
  }

  // 3. Kontrola komponent sestavy (duplicity, délky, průřez, limity tyče)
  const seenIds = new Set<string>();
  for (let i = 0; i < input.assembly.components.length; i += 1) {
    const comp = input.assembly.components[i]!;
    if (seenIds.has(comp.id)) {
      issues.push({
        code: 'E_DUPLICATE_COMPONENT_ID',
        severity: 'error',
        path: `assembly.components[${i}].id`,
        message_cs: `Duplicitní ID komponenty "${comp.id}".`,
      });
    }
    seenIds.add(comp.id);

    if (!Number.isFinite(comp.lengthMm) || comp.lengthMm <= 0) {
      issues.push({
        code: 'E_DIMENSION_NON_POSITIVE',
        severity: 'error',
        path: `assembly.components[${i}].lengthMm`,
        message_cs: `Komponenta "${comp.id}" musí mít kladnou délku (zadáno ${comp.lengthMm} mm).`,
      });
    } else if (comp.lengthMm + kerfMm > stockBarLengthMm) {
      issues.push({
        code: 'E_OVERSIZED_FOR_STOCK_BAR',
        severity: 'error',
        path: `assembly.components[${i}].lengthMm`,
        message_cs: `Komponenta "${comp.id}" (${comp.lengthMm} mm + kerf ${kerfMm} mm) přesahuje délku surové tyče (${stockBarLengthMm} mm).`,
      });
    } else if (comp.lengthMm < minClampLengthMm) {
      issues.push({
        code: 'W_MIN_CLAMP_LENGTH',
        severity: 'warning',
        path: `assembly.components[${i}].lengthMm`,
        message_cs: `Komponenta "${comp.id}" (${comp.lengthMm} mm) je pod doporučeným minimem upnutí na pile (${minClampLengthMm} mm).`,
      });
    }

    if (!Number.isFinite(comp.sectionWidthMm) || comp.sectionWidthMm <= 0) {
      issues.push({
        code: 'E_DIMENSION_NON_POSITIVE',
        severity: 'error',
        path: `assembly.components[${i}].sectionWidthMm`,
        message_cs: `Šířka průřezu komponenty "${comp.id}" musí být kladná.`,
      });
    }

    checkedCount += 1;
    if (i > 0 && i % yieldEvery === 0) {
      await yieldTick();
      if (signal?.aborted) {
        return cancelledReport();
      }
    }
  }

  // 4. Kontrola normálových vektorů a odkazů uzlů pokosových spojů
  if (input.jointNodes) {
    for (let i = 0; i < input.jointNodes.length; i += 1) {
      const node = input.jointNodes[i]!;
      if (!seenIds.has(node.componentAId) || !seenIds.has(node.componentBId)) {
        issues.push({
          code: 'E_UNKNOWN_JOINT_COMPONENT',
          severity: 'error',
          path: `jointNodes[${i}]`,
          message_cs: `Uzel "${node.nodeId}" odkazuje na neznámou komponentu (${node.componentAId}, ${node.componentBId}).`,
        });
      } else {
        const geom = computeIntersectionFromNormals(node.normalA, node.normalB);
        if (!geom.valid) {
          issues.push({
            code: geom.error?.includes('nulovou') ? 'E_INVALID_NORMAL' : 'E_DEGENERATE_JOINT_ANGLE',
            severity: 'error',
            path: `jointNodes[${i}]`,
            message_cs: `Uzel "${node.nodeId}": ${geom.error ?? 'Neplatná geometrie spoje.'}`,
          });
        }
      }
      checkedCount += 1;
    }
  }

  const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const hasErrors = issues.some((item) => item.severity === 'error');
  return {
    valid: !hasErrors,
    cancelled: false,
    stale: false,
    generation,
    checkedCount,
    durationMs: Math.round((endedAt - startedAt) * 100) / 100,
    issues,
  };
}

/**
 * Správce průběžné asynchronní validace: nová validace automaticky zruší předchozí
 * a označí případný pozdě vrácený výsledek jako `stale`.
 */
export class AsyncInputValidator {
  private currentAbort: AbortController | null = null;
  private generation = 0;
  private lastReport: AsyncValidationReport | null = null;

  async validate(input: AsyncValidationInput): Promise<AsyncValidationReport> {
    if (this.currentAbort) {
      this.currentAbort.abort();
    }
    const controller = new AbortController();
    this.currentAbort = controller;
    this.generation += 1;
    const myGen = this.generation;

    const report = await validateInputsAsync(input, {
      signal: controller.signal,
      generation: myGen,
    });

    if (myGen !== this.generation) {
      return { ...report, stale: true, cancelled: true };
    }

    if (this.currentAbort === controller) {
      this.currentAbort = null;
    }
    this.lastReport = report;
    return report;
  }

  cancelPending(): void {
    if (this.currentAbort) {
      this.currentAbort.abort();
      this.currentAbort = null;
    }
    this.generation += 1;
  }

  getLastReport(): AsyncValidationReport | null {
    return this.lastReport;
  }

  getGeneration(): number {
    return this.generation;
  }
}
