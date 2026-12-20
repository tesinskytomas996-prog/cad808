import type { CadDocument } from '../data/schema';

/**
 * Rozhraní rozšiřujících modulů (pluginů) — Krok 11.
 *
 * CO JE IMPLEMENTOVÁNO:
 * - pluginApi.ts (registrace pluginů, PluginContext)
 * - constraintSolver2d.ts (2D řešič vazeb: distance a parallel)
 * - samplePlugin.ts (ukázkový plugin využívající PluginContext)
 *
 * CO JE VÝHRADNĚ KONTRAKT (BEZ IMPLEMENTACE):
 * - IAssemblyBackend (sestavy: komponenty, transformace, vazby)
 * - ISimulationPlugin / ISimulationBackend (FEM síť, okrajové podmínky, barevná mapa výsledků)
 * - ICamPostProcessorPlugin / ICamBackend (CAM dráhy nástroje, G-code)
 */

export interface ExtensionMetadata {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly kind: 'constraint-solver' | 'assembly' | 'simulation' | 'cam' | 'diagnostic';
  readonly implemented: boolean;
}

/* =========================================================================
 * 1. 2D SKETCH & CONSTRAINT SOLVER (IMPLEMENTOVÁNO v constraintSolver2d.ts)
 * ========================================================================= */

export interface SketchPoint2D {
  readonly id: string;
  x: number;
  y: number;
  readonly fixed?: boolean;
}

export interface SketchLine2D {
  readonly id: string;
  readonly p1: string;
  readonly p2: string;
}

export type SketchConstraint2D =
  | {
      readonly id: string;
      readonly kind: 'distance';
      readonly p1: string;
      readonly p2: string;
      readonly targetDistance: number;
    }
  | {
      readonly id: string;
      readonly kind: 'parallel';
      readonly lineA: string;
      readonly lineB: string;
    };

export interface Sketch2DSystem {
  readonly points: readonly SketchPoint2D[];
  readonly lines: readonly SketchLine2D[];
  readonly constraints: readonly SketchConstraint2D[];
}

export interface ConstraintSolveInput {
  readonly documentId: string;
  readonly parameterValues: Readonly<Record<string, number>>;
  readonly constraintPayload: Sketch2DSystem | unknown;
}

export interface ConstraintSolveResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly residualError: number;
  readonly updatedParameters: Readonly<Record<string, number>>;
  readonly solvedPoints?: Readonly<Record<string, readonly [number, number]>>;
  readonly diagnostics: readonly string[];
}

export interface IConstraintSolverPlugin extends ExtensionMetadata {
  readonly kind: 'constraint-solver';
  solve(input: ConstraintSolveInput): Promise<ConstraintSolveResult>;
}

/* =========================================================================
 * 2. ASSEMBLY (POUZE KONTRAKT — BEZ IMPLEMENTACE)
 * ========================================================================= */

export interface AssemblyTransform {
  readonly position: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
}

export interface AssemblyComponent {
  readonly id: string;
  readonly documentId: string;
  readonly name: string;
  readonly transform: AssemblyTransform;
  readonly grounded: boolean;
}

export type AssemblyMateKind = 'coincident' | 'concentric' | 'distance' | 'angle' | 'parallel';

export interface AssemblyMate {
  readonly id: string;
  readonly kind: AssemblyMateKind;
  readonly componentA: string;
  readonly refA: string;
  readonly componentB: string;
  readonly refB: string;
  readonly value?: number;
}

export interface AssemblyDefinition {
  readonly id: string;
  readonly name: string;
  readonly components: readonly AssemblyComponent[];
  readonly mates: readonly AssemblyMate[];
}

export interface IAssemblyBackend extends ExtensionMetadata {
  readonly kind: 'assembly';
  readonly implemented: false;
  solveAssembly(assembly: AssemblyDefinition): Promise<{
    readonly converged: boolean;
    readonly transforms: Readonly<Record<string, AssemblyTransform>>;
    readonly dofRemaining: number;
  }>;
}

/* =========================================================================
 * 3. SIMULATION / FEM (POUZE KONTRAKT — BEZ IMPLEMENTACE)
 * ========================================================================= */

export interface SimulationMeshPreparation {
  readonly elementSizeMm: number;
  readonly elementOrder: 'linear' | 'quadratic';
  readonly nodeCount: number;
  readonly elementCount: number;
}

export interface SimulationBoundaryCondition {
  readonly id: string;
  readonly kind: 'fixed-support' | 'force-load' | 'pressure' | 'temperature';
  readonly faceRef: string;
  readonly magnitude?: number;
  readonly direction?: readonly [number, number, number];
}

export interface SimulationColorMapResult {
  readonly fieldName: string;
  readonly unit: string;
  readonly minValue: number;
  readonly maxValue: number;
  /** Normalizovaná skalární pole [0..1] po uzlech pro barevnou mapu v rendereru. */
  readonly normalizedValues: Float32Array;
}

export interface SimulationRunRequest {
  readonly documentId: string;
  readonly analysisType: 'static-structural' | 'modal' | 'thermal';
  readonly meshHandle: unknown;
  readonly boundaryConditions: readonly SimulationBoundaryCondition[] | unknown;
}

export interface SimulationRunResult {
  readonly maxStressMpa?: number;
  readonly maxDisplacementMm?: number;
  readonly colorMap?: SimulationColorMapResult;
  readonly summary: string;
}

export interface ISimulationPlugin extends ExtensionMetadata {
  readonly kind: 'simulation';
  prepareMesh?(document: CadDocument, elementSizeMm: number): Promise<SimulationMeshPreparation>;
  run(request: SimulationRunRequest): Promise<SimulationRunResult>;
}

/* =========================================================================
 * 4. CAM / TOOLPATH (POUZE KONTRAKT — BEZ IMPLEMENTACE)
 * ========================================================================= */

export interface CamToolpathSegment {
  readonly motion: 'rapid' | 'linear' | 'arc-cw' | 'arc-ccw';
  readonly to: readonly [number, number, number];
  readonly feedRateMmMin?: number;
}

export interface CamToolpathRequest {
  readonly documentId: string;
  readonly stockMarginMm: number;
  readonly toolDiameterMm: number;
  readonly spindleRpm?: number;
  readonly brepHandle: unknown;
}

export interface CamToolpathResult {
  readonly postProcessor: string;
  readonly segments?: readonly CamToolpathSegment[];
  readonly gcode: string;
  readonly estimatedDurationSec: number;
}

export interface ICamPostProcessorPlugin extends ExtensionMetadata {
  readonly kind: 'cam';
  generateToolpath(request: CamToolpathRequest): Promise<CamToolpathResult>;
}

export interface ExtensionRegistry {
  readonly constraintSolvers: readonly IConstraintSolverPlugin[];
  readonly assemblies: readonly IAssemblyBackend[];
  readonly simulations: readonly ISimulationPlugin[];
  readonly camPostProcessors: readonly ICamPostProcessorPlugin[];
}
