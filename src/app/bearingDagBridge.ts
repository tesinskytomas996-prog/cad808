import {
  computeBearingOperatingThermalClearance,
  detectAndResolveRacewayContactsFromDeformation,
  recomputeBearingGeometryFromThermalField,
  simulateSpecialBearingRotation,
  synchronizeBearingMatricesWithKinematicModel,
  type BearingCatalogEntry,
  type BearingRotationSimulationReport,
  type BearingThermalClearanceInput,
  type DynamicInternalBearingGeometry,
  type FemThermalFieldSample,
  type ParametricRollingBearingSpec,
  type RacewayContactResolutionResult,
  type RacewayDeformationInput,
  type RealTimeBearingTransformSyncResult,
} from '../extensions/assembly/rollingBearingKinematics';
import type { Mat4 } from '../extensions/assembly/kinematics';
import {
  UnifiedDependencyGraph,
  type DagNode,
  type GraphRevisionSnapshot,
} from './state/dependencyGraph';

/**
 * Propojuje parametrickou geometrii speciálních valivých ložisek s uzly
 * sjednoceného DAG solveru (`UnifiedDependencyGraph`) pro simulaci otáčení
 * a asociativní přepočet provozních vůlí při různých teplotách.
 */

export const BEARING_DAG_NODE_IDS = {
  geometry: 'bearing:geometry',
  thermalParams: 'params:bearing_thermal',
  kinematicSetup: 'setup:bearing_kinematics',
  simulationResult: 'result:bearing_rotation_clearance',
} as const;

export interface BearingDagSimulationRequest {
  readonly bearing: ParametricRollingBearingSpec;
  readonly thermalInput: BearingThermalClearanceInput;
  readonly totalShaftRotationDeg: number;
  readonly stepCount: number;
}

export class BearingDagBridge {
  readonly graph: UnifiedDependencyGraph;
  private currentBearing: ParametricRollingBearingSpec;
  private currentThermal: BearingThermalClearanceInput;
  private currentRotationDeg: number;
  private currentStepCount: number;

  constructor(initial: BearingDagSimulationRequest) {
    this.currentBearing = initial.bearing;
    this.currentThermal = initial.thermalInput;
    this.currentRotationDeg = initial.totalShaftRotationDeg;
    this.currentStepCount = initial.stepCount;

    const nodes = this.buildDagNodes();
    this.graph = new UnifiedDependencyGraph(
      nodes,
      `Ložisko ${initial.bearing.designation}`,
    );
  }

  private buildDagNodes(): readonly DagNode[] {
    return [
      {
        id: BEARING_DAG_NODE_IDS.geometry,
        kind: 'source',
        label: `Geometrie ložiska ${this.currentBearing.designation}`,
        dependsOn: [],
        payload: {
          bearingId: this.currentBearing.bearingId,
          designation: this.currentBearing.designation,
          boreDiameterMm: this.currentBearing.boreDiameterMm,
          outerDiameterMm: this.currentBearing.outerDiameterMm,
          pitchDiameterMm: this.currentBearing.pitchDiameterMm,
          contactAngleDeg: this.currentBearing.contactAngleDeg,
          nominalRadialClearanceUm: this.currentBearing.nominalRadialClearanceUm,
        },
        approximate: this.currentBearing.approximate,
        provenance: {
          sourceName: this.currentBearing.sourceFormat,
          engineVersion: 'bearing-kin-1.0',
        },
      },
      {
        id: BEARING_DAG_NODE_IDS.thermalParams,
        kind: 'parameter',
        label: 'Provozní teploty a otáčky ložiska',
        dependsOn: [],
        payload: {
          innerRingTempC: this.currentThermal.innerRingTempC,
          outerRingTempC: this.currentThermal.outerRingTempC,
          housingTempC:
            this.currentThermal.housingTempC ?? this.currentThermal.outerRingTempC,
          shaftRpm: this.currentThermal.shaftRpm,
          axialPreloadN: this.currentThermal.axialPreloadN ?? 0,
        },
        approximate: false,
        provenance: {},
      },
      {
        id: BEARING_DAG_NODE_IDS.kinematicSetup,
        kind: 'setup',
        label: 'Kinematická vazba revolute + klec',
        dependsOn: [BEARING_DAG_NODE_IDS.geometry, BEARING_DAG_NODE_IDS.thermalParams],
        payload: {
          totalShaftRotationDeg: this.currentRotationDeg,
          stepCount: this.currentStepCount,
        },
        approximate: false,
        provenance: { engineVersion: 'bearing-kin-1.0' },
      },
      {
        id: BEARING_DAG_NODE_IDS.simulationResult,
        kind: 'result',
        label: 'Simulace otáčení a provozních tepelných vůlí',
        dependsOn: [
          BEARING_DAG_NODE_IDS.geometry,
          BEARING_DAG_NODE_IDS.thermalParams,
          BEARING_DAG_NODE_IDS.kinematicSetup,
        ],
        payload: {
          bearingId: this.currentBearing.bearingId,
        },
        approximate: false,
        provenance: { engineVersion: 'bearing-kin-1.0' },
      },
    ];
  }

  /**
   * Aktualizuje provozní teplotní / otáčkové podmínky v DAGu (zastará závislé uzly)
   * a vrátí novou revizi.
   */
  updateOperatingConditions(
    nextThermal: Partial<BearingThermalClearanceInput>,
    nextRotationDeg?: number,
    label_cs?: string,
  ): GraphRevisionSnapshot {
    this.currentThermal = { ...this.currentThermal, ...nextThermal };
    if (nextRotationDeg !== undefined) {
      this.currentRotationDeg = nextRotationDeg;
    }

    const thermalNode = this.buildDagNodes()[1]!;
    this.graph.updateNode(
      thermalNode,
      label_cs ?? `Teplota ložiska ${this.currentThermal.innerRingTempC}/${this.currentThermal.outerRingTempC} °C`,
    );

    const setupNode = this.buildDagNodes()[2]!;
    const res = this.graph.updateNode(
      setupNode,
      label_cs ?? `Úhel rotace ${this.currentRotationDeg}°`,
    );
    return res.revision;
  }

  /**
   * Přepočítá kinematiku otáčení ložiska a tepelné vůle přes DAG solver (`recomputeNodes`).
   */
  async solveThroughDag(): Promise<{
    readonly report: BearingRotationSimulationReport;
    readonly revision: GraphRevisionSnapshot;
    readonly cacheHit: boolean;
  }> {
    const recompute = await this.graph.recomputeNodes<BearingRotationSimulationReport>(
      [BEARING_DAG_NODE_IDS.simulationResult],
      async () =>
        simulateSpecialBearingRotation(this.currentBearing, this.currentThermal, {
          totalShaftRotationDeg: this.currentRotationDeg,
          stepCount: this.currentStepCount,
        }),
    );
    const cached = this.graph.getCachedResult<BearingRotationSimulationReport>(
      BEARING_DAG_NODE_IDS.simulationResult,
    );
    if (!cached.hit || !cached.entry) {
      throw new Error('DAG přepočet valivého ložiska neuložil výsledný snímek.');
    }
    return {
      report: cached.entry.value,
      revision: recompute.revision,
      cacheHit: recompute.cacheHits.includes(BEARING_DAG_NODE_IDS.simulationResult),
    };
  }
}

export interface AssemblyComponentMatrixUpdate {
  readonly componentId: string;
  readonly matrix: Mat4;
}

/**
 * Třída reprezentující ložiskový uzel v grafu závislostí (DAG), která zapouzdří
 * katalogové rozměry ložiska, vazby kinematického solveru a dynamicky přepočítává
 * vnitřní geometrii i 4×4 transformační matice v mechanických sestavách Cortizo
 * podle teplotního pole z MKP analýzy.
 */
export class BearingGraphNode {
  readonly nodeId: string;
  readonly catalog: BearingCatalogEntry;
  readonly parentComponentId: string;
  readonly attachedProfileComponentId: string;
  private seatTransform: {
    readonly position: readonly [number, number, number];
    readonly rotationDeg: readonly [number, number, number];
  };
  private lastComputedGeometry: DynamicInternalBearingGeometry | null = null;

  constructor(input: {
    readonly nodeId?: string;
    readonly catalog: BearingCatalogEntry;
    readonly parentComponentId: string;
    readonly attachedProfileComponentId: string;
    readonly seatTransform?: {
      readonly position: readonly [number, number, number];
      readonly rotationDeg: readonly [number, number, number];
    };
  }) {
    this.nodeId = input.nodeId ?? `bearing:${input.catalog.catalogCode}`;
    this.catalog = input.catalog;
    this.parentComponentId = input.parentComponentId;
    this.attachedProfileComponentId = input.attachedProfileComponentId;
    this.seatTransform = input.seatTransform ?? {
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
    };
  }

  /**
   * Vrátí serializovatelný uzel pro sjednocený acyklický graf (`UnifiedDependencyGraph`).
   */
  toDagNode(dependsOn: readonly string[] = []): DagNode {
    const geom = this.lastComputedGeometry;
    return {
      id: this.nodeId,
      kind: 'setup',
      label: `Ložiskový uzel ${this.catalog.catalogCode}`,
      dependsOn,
      payload: {
        catalogCode: this.catalog.catalogCode,
        manufacturerSeries: this.catalog.manufacturerSeries,
        boreDiameterMm: this.catalog.spec.boreDiameterMm,
        outerDiameterMm: this.catalog.spec.outerDiameterMm,
        widthMm: this.catalog.spec.widthMm,
        rollingElementCount: this.catalog.spec.rollingElementCount,
        nominalRadialClearanceUm: this.catalog.spec.nominalRadialClearanceUm,
        dynamicLoadRatingC_N: this.catalog.dynamicLoadRatingC_N,
        parentComponentId: this.parentComponentId,
        attachedProfileComponentId: this.attachedProfileComponentId,
        effectiveRadialClearanceUm:
          geom?.clearance.effectiveRadialClearanceUm ??
          this.catalog.spec.nominalRadialClearanceUm,
        effectiveContactAngleDeg:
          geom?.effectiveContactAngleDeg ?? this.catalog.spec.contactAngleDeg,
      },
      approximate: this.catalog.spec.approximate,
      provenance: {
        sourceName: this.catalog.catalogCode,
        engineVersion: 'bearing-dag-node-1.0',
      },
    };
  }

  getLastComputedGeometry(): DynamicInternalBearingGeometry | null {
    return this.lastComputedGeometry;
  }

  /**
   * Přepočítá vnitřní geometrii, provozní vůle i kontaktní body na základě teplotního
   * pole z MKP analýzy a dynamicky upraví transformační matice 4×4 v zadaném slovníku
   * komponent mechanické sestavy Cortizo.
   */
  recomputeInternalGeometryFromThermalField(
    thermalField: FemThermalFieldSample,
    assemblyMatricesRegistry?: Record<string, Mat4>,
  ): {
    readonly internalGeometry: DynamicInternalBearingGeometry;
    readonly updatedMatrices: readonly AssemblyComponentMatrixUpdate[];
  } {
    const internalGeometry = recomputeBearingGeometryFromThermalField(
      this.catalog,
      thermalField,
      this.seatTransform,
    );
    this.lastComputedGeometry = internalGeometry;

    const updates: AssemblyComponentMatrixUpdate[] = [
      {
        componentId: this.parentComponentId,
        matrix: internalGeometry.assemblyMatrices.outerHousingMatrix,
      },
      {
        componentId: this.attachedProfileComponentId,
        matrix: internalGeometry.assemblyMatrices.innerRingMatrix,
      },
      {
        componentId: `${this.nodeId}:load-transfer-frame`,
        matrix: internalGeometry.assemblyMatrices.loadTransferFrameMatrix,
      },
    ];

    if (assemblyMatricesRegistry) {
      for (const upd of updates) {
        assemblyMatricesRegistry[upd.componentId] = upd.matrix;
      }
    }

    return {
      internalGeometry,
      updatedMatrices: updates,
    };
  }

  /**
   * Aktualizuje transformační matice ložiska podle vypočtené tepelné vůle
   * a v reálném čase je synchronizuje s obecným kinematickým modelem sestavy.
   */
  updateTransformMatricesFromThermalClearance(
    thermalInput: BearingThermalClearanceInput,
    kinematicState: {
      readonly innerRingAngleDeg: number;
      readonly cageOrbitalAngleDeg: number;
    },
    assemblyMatricesRegistry?: Record<string, Mat4>,
  ): RealTimeBearingTransformSyncResult {
    const clearance = computeBearingOperatingThermalClearance(
      this.catalog.spec,
      thermalInput,
    );
    const sync = synchronizeBearingMatricesWithKinematicModel(
      this.catalog.spec,
      clearance,
      {
        innerRingAngleDeg: kinematicState.innerRingAngleDeg,
        cageOrbitalAngleDeg: kinematicState.cageOrbitalAngleDeg,
        assemblyRootTransform: this.seatTransform,
      },
    );

    if (assemblyMatricesRegistry) {
      assemblyMatricesRegistry[this.parentComponentId] = sync.outerHousingMatrix;
      assemblyMatricesRegistry[this.attachedProfileComponentId] = sync.innerRingMatrix;
      assemblyMatricesRegistry[`${this.nodeId}:cage`] = sync.cageMatrix;
      assemblyMatricesRegistry[`${this.nodeId}:load-transfer-frame`] =
        sync.loadTransferFrameMatrix;
    }

    return sync;
  }

  /**
   * Detekuje a vyřeší kontakty mezi valivými elementy a oběžnými drahami
   * v závislosti na mechanické deformaci a extrémních teplotních výkyvech.
   */
  resolveRacewayContactsFromDeformation(
    thermalInput: BearingThermalClearanceInput,
    deformation: RacewayDeformationInput,
  ): RacewayContactResolutionResult {
    const clearance = computeBearingOperatingThermalClearance(
      this.catalog.spec,
      thermalInput,
    );
    return detectAndResolveRacewayContactsFromDeformation(
      this.catalog.spec,
      clearance,
      deformation,
    );
  }
}


