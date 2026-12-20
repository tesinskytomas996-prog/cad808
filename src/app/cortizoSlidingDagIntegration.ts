import {
  registerCortizoSystemProfilesForDag,
  type CortizoSystemKey,
  type RegisteredCortizoSystemEntry,
} from '../data/cortizo';
import {
  evaluateAssociativeCortizoModules,
  processAndFilterLaserSurvey,
  type AngularJointInput,
  type CortizoAssociativeAssemblyInput,
  type CortizoAssociativeAssemblyResult,
  type LaserSurveyImportInput,
  type LaserSurveyDagSyncResult,
} from '../extensions/assembly';
import {
  UnifiedDependencyGraph,
  type DagNode,
  type GraphRevisionSnapshot,
} from './state/dependencyGraph';
import { computeRevisionHash } from './workspaceSchemas';

/**
 * Integrace registrovaných systémů Cortizo (COR 2000, COR 2000 Corredera,
 * COR Vision, COR 4200), lineárního posuvného uzlu s koncovými dorazy,
 * úhlových vazbové tolerance, laserového zaměření a asociativních modulů
 * přímo do sjednoceného DAG grafu závislostí (`UnifiedDependencyGraph`).
 */

export interface CortizoAssociativeDagSession {
  readonly graph: UnifiedDependencyGraph;
  readonly catalog: Readonly<Record<CortizoSystemKey, RegisteredCortizoSystemEntry>>;
  currentInput: CortizoAssociativeAssemblyInput;
}

function buildAssemblyRootPayload(
  input: CortizoAssociativeAssemblyInput,
): Readonly<Record<string, unknown>> {
  return {
    systemKey: input.systemKey,
    widthMm: input.widthMm,
    heightMm: input.heightMm,
    deltaTempC: input.deltaTempC ?? 15,
    windPressurePa: input.windPressurePa ?? 1200,
    requestedSlideMm: input.requestedSlideMm ?? null,
    includeDoor: input.includeDoor ?? false,
    doorHeightMm: input.doorHeightMm ?? null,
    includeFanlight: input.includeFanlight ?? false,
    fanlightHeightMm: input.fanlightHeightMm ?? null,
    includeThreshold: input.includeThreshold ?? input.includeDoor ?? false,
    gasketSystem: input.gasketSystem ?? 'stepped-epdm-dual',
  };
}

function buildInitialDagNodes(
  input: CortizoAssociativeAssemblyInput,
  catalog: Readonly<Record<CortizoSystemKey, RegisteredCortizoSystemEntry>>,
): readonly DagNode[] {
  const entry = catalog[input.systemKey];
  const systemHash = computeRevisionHash(entry.dagProfile);

  return [
    {
      id: 'cortizo-system-registry',
      kind: 'source',
      label: `Registrace systému ${entry.dagProfile.system}`,
      dependsOn: [],
      payload: {
        systemKey: entry.systemKey,
        code: entry.dagProfile.code,
        depthMm: entry.dagProfile.depthMm,
        areaMm2: entry.dagProfile.areaMm2,
        inertiaIxMm4: entry.crossSectionMatrix.inertiaIxMm4,
        inertiaIyMm4: entry.crossSectionMatrix.inertiaIyMm4,
        ctePerK: entry.crossSectionMatrix.ctePerK,
        supportsLinearSlide: entry.slidingSpec.supportsLinearSlide,
      },
      approximate: entry.dagProfile.approximate,
      provenance: {
        sourceName: `cortizo-${entry.systemKey.toLowerCase()}`,
        sourceHash: systemHash,
      },
    },
    {
      id: 'assembly-root',
      kind: 'parameter',
      label: 'Hlavní uzel sestavy (rozměry a klima)',
      dependsOn: ['cortizo-system-registry'],
      payload: buildAssemblyRootPayload(input),
      approximate: false,
      provenance: {
        paramsHash: computeRevisionHash(buildAssemblyRootPayload(input)),
      },
    },
    {
      id: 'angular-constraints-node',
      kind: 'parameter',
      label: 'Úhlové vazby a tolerance rohových spojů',
      dependsOn: ['assembly-root'],
      payload: {
        angularJoints: (input.angularJoints ?? []) as unknown,
      },
      approximate: false,
      provenance: {
        paramsHash: computeRevisionHash(input.angularJoints ?? []),
      },
    },
    {
      id: 'module-frame',
      kind: 'feature',
      label: 'Asociativní modul obvodového rámu',
      dependsOn: ['assembly-root', 'angular-constraints-node'],
      payload: { moduleKind: 'frame' },
      approximate: false,
      provenance: {},
    },
    {
      id: 'sliding-sash-node',
      kind: 'feature',
      label: `Specializovaný posuvný uzel (${entry.dagProfile.system})`,
      dependsOn: ['assembly-root', 'cortizo-system-registry'],
      payload: {
        supportsLinearSlide: entry.slidingSpec.supportsLinearSlide,
        endStopBufferMm: entry.slidingSpec.endStopBufferMm,
        interlockOverlapMm: entry.slidingSpec.interlockOverlapMm,
      },
      approximate: false,
      provenance: {},
    },
    {
      id: 'module-fanlight',
      kind: 'feature',
      label: 'Asociativní modul nadsvětlíku',
      dependsOn: ['assembly-root', 'angular-constraints-node'],
      payload: {
        enabled: input.includeFanlight ?? false,
        transomCode: entry.fanlightTransomCode,
      },
      approximate: false,
      provenance: {},
    },
    {
      id: 'module-door',
      kind: 'feature',
      label: 'Asociativní dveřní modul',
      dependsOn: ['assembly-root', 'angular-constraints-node'],
      payload: { enabled: input.includeDoor ?? false },
      approximate: false,
      provenance: {},
    },
    {
      id: 'module-threshold',
      kind: 'feature',
      label: 'Asociativní modul prahového profilu',
      dependsOn: ['assembly-root'],
      payload: {
        enabled: input.includeThreshold ?? input.includeDoor ?? false,
        thresholdCode: entry.thresholdProfileCode,
      },
      approximate: false,
      provenance: {},
    },
    {
      id: 'module-stepped-gasket',
      kind: 'feature',
      label: 'Asociativní krokový těsnicí systém EPDM',
      dependsOn: ['assembly-root', 'module-frame', 'module-threshold'],
      payload: {
        gasketCode: entry.gasketProfileCode,
        gasketSystem: input.gasketSystem ?? 'stepped-epdm-dual',
      },
      approximate: false,
      provenance: {},
    },
    {
      id: 'result-associative-bom',
      kind: 'result',
      label: 'Kusovník profilů, prahů a těsnění',
      dependsOn: [
        'module-frame',
        'sliding-sash-node',
        'module-fanlight',
        'module-door',
        'module-threshold',
        'module-stepped-gasket',
      ],
      payload: { resultKind: 'bom' },
      approximate: false,
      provenance: { engineVersion: '2.0.0' },
    },
    {
      id: 'result-cam-milling',
      kind: 'result',
      label: 'Frézovací CAM operace a dorazy',
      dependsOn: [
        'module-frame',
        'sliding-sash-node',
        'module-fanlight',
        'module-door',
        'module-threshold',
        'angular-constraints-node',
      ],
      payload: { resultKind: 'cam-milling' },
      approximate: false,
      provenance: { engineVersion: '2.0.0' },
    },
    {
      id: 'result-thermomechanical-kinematics',
      kind: 'result',
      label: 'Termomechanické vlastnosti a kinematika posuvu',
      dependsOn: [
        'cortizo-system-registry',
        'sliding-sash-node',
        'angular-constraints-node',
        'module-stepped-gasket',
      ],
      payload: { resultKind: 'thermomechanical' },
      approximate: false,
      provenance: { engineVersion: '2.0.0' },
    },
  ];
}

/**
 * Inicializuje DAG relaci se všemi registrovanými systémy Cortizo
 * (COR 2000, COR 2000 Corredera, COR Vision, COR 4200) a provede úvodní přepočet.
 */
export async function createCortizoAssociativeDagSession(
  initialInput: CortizoAssociativeAssemblyInput,
): Promise<{
  readonly session: CortizoAssociativeDagSession;
  readonly evaluation: CortizoAssociativeAssemblyResult;
  readonly revision: GraphRevisionSnapshot;
}> {
  const catalog = registerCortizoSystemProfilesForDag([
    'COR-2000',
    'COR-2000-CORREDERA',
    'COR-VISION',
    'COR-4200',
  ]);
  const graph = new UnifiedDependencyGraph(
    buildInitialDagNodes(initialInput, catalog),
    `Inicializace ${initialInput.systemKey}`,
  );
  const session: CortizoAssociativeDagSession = {
    graph,
    catalog,
    currentInput: initialInput,
  };
  const { evaluation, revision } = await recomputeCortizoAssociativeDag(session);
  return { session, evaluation, revision };
}

/**
 * Přepočítá všechny odvozené výsledkové uzly v DAG (kusovník, frézování, termomechaniku).
 */
export async function recomputeCortizoAssociativeDag(
  session: CortizoAssociativeDagSession,
): Promise<{
  readonly evaluation: CortizoAssociativeAssemblyResult;
  readonly revision: GraphRevisionSnapshot;
  readonly computedNodeIds: readonly string[];
}> {
  const evaluation = evaluateAssociativeCortizoModules(session.currentInput);
  const recomputeRes = await session.graph.recomputeNodes(
    ['result-associative-bom', 'result-cam-milling', 'result-thermomechanical-kinematics'],
    async (node: DagNode) => {
      if (node.id === 'result-associative-bom') {
        return evaluation.bomItems;
      }
      if (node.id === 'result-cam-milling') {
        return evaluation.millingOperations;
      }
      return {
        thermomechanical: evaluation.thermomechanical,
        slidingKinematics: evaluation.slidingKinematics,
        angularEvaluations: evaluation.angularEvaluations,
      };
    },
  );

  return {
    evaluation,
    revision: recomputeRes.revision,
    computedNodeIds: recomputeRes.computedNodeIds,
  };
}

/**
 * Změní rozměry, teplotu nebo úhlové vazby na hlavním uzlu sestavy (`assembly-root`),
 * automaticky zastará závislé potomky v DAG a přepočítá kusovník, frézování i termomechaniku.
 */
export async function updateCortizoAssemblyAndPropagate(
  session: CortizoAssociativeDagSession,
  patch: Partial<CortizoAssociativeAssemblyInput>,
  angularJointsOverride?: readonly AngularJointInput[],
): Promise<{
  readonly staledNodeIds: readonly string[];
  readonly computedNodeIds: readonly string[];
  readonly evaluation: CortizoAssociativeAssemblyResult;
  readonly revision: GraphRevisionSnapshot;
}> {
  const nextInput: CortizoAssociativeAssemblyInput = {
    ...session.currentInput,
    ...patch,
    ...(angularJointsOverride ? { angularJoints: angularJointsOverride } : {}),
  };
  session.currentInput = nextInput;

  const active = session.graph.getActiveRevision();

  if (patch.systemKey && patch.systemKey !== active.nodes['cortizo-system-registry']?.payload['systemKey']) {
    const entry = session.catalog[patch.systemKey];
    const sysNode = active.nodes['cortizo-system-registry']!;
    session.graph.updateNode(
      {
        ...sysNode,
        label: `Registrace systému ${entry.dagProfile.system}`,
        payload: {
          systemKey: entry.systemKey,
          code: entry.dagProfile.code,
          depthMm: entry.dagProfile.depthMm,
          areaMm2: entry.dagProfile.areaMm2,
          inertiaIxMm4: entry.crossSectionMatrix.inertiaIxMm4,
          inertiaIyMm4: entry.crossSectionMatrix.inertiaIyMm4,
          ctePerK: entry.crossSectionMatrix.ctePerK,
          supportsLinearSlide: entry.slidingSpec.supportsLinearSlide,
        },
        provenance: {
          sourceName: `cortizo-${entry.systemKey.toLowerCase()}`,
          sourceHash: computeRevisionHash(entry.dagProfile),
        },
      },
      `Přepnutí systému na ${entry.dagProfile.system}`,
    );
  }

  const rootPayload = buildAssemblyRootPayload(nextInput);
  const rootNode = session.graph.getActiveRevision().nodes['assembly-root']!;
  const updateRes = session.graph.updateNode(
    {
      ...rootNode,
      payload: rootPayload,
      provenance: {
        paramsHash: computeRevisionHash(rootPayload),
      },
    },
    `Změna rozměrů ${nextInput.widthMm}×${nextInput.heightMm} mm`,
  );

  if (angularJointsOverride) {
    const angNode = session.graph.getActiveRevision().nodes['angular-constraints-node']!;
    session.graph.updateNode(
      {
        ...angNode,
        payload: { angularJoints: angularJointsOverride as unknown },
        provenance: { paramsHash: computeRevisionHash(angularJointsOverride) },
      },
      'Aktualizace úhlových vazeb',
    );
  }

  const recomputed = await recomputeCortizoAssociativeDag(session);
  return {
    staledNodeIds: updateRes.staledNodeIds,
    computedNodeIds: recomputed.computedNodeIds,
    evaluation: recomputed.evaluation,
    revision: recomputed.revision,
  };
}

/**
 * Aplikuje terénní laserové měření přímo v app vrstvě (vyhovuje architektonickým pravidlům).
 */
export async function applyLaserSurveyToDagSession(
  session: CortizoAssociativeDagSession,
  surveyInput: LaserSurveyImportInput,
): Promise<LaserSurveyDagSyncResult> {
  const auditResult = processAndFilterLaserSurvey(surveyInput);
  if (!auditResult.auditPassed) {
    throw new Error(
      `Laser survey audit selhal: maximální naměřená odchylka ${auditResult.maxObservedDeviationMm} mm překračuje povolený limit.`,
    );
  }

  const curWidth = session.currentInput.widthMm;
  const curHeight = session.currentInput.heightMm;
  const targetWidthMm = Math.round((curWidth + auditResult.suggestedWidthDeltaMm) * 10) / 10;
  const targetHeightMm = Math.round((curHeight + auditResult.suggestedHeightDeltaMm) * 10) / 10;

  const propagateRes = await updateCortizoAssemblyAndPropagate(session, {
    widthMm: targetWidthMm,
    heightMm: targetHeightMm,
  });

  return {
    auditResult,
    updatedWidthMm: targetWidthMm,
    updatedHeightMm: targetHeightMm,
    bomAudited: propagateRes.evaluation.bomItems.length > 0,
    revisionHash: propagateRes.revision.revisionHash,
  };
}
