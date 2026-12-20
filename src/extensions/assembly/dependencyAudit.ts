import type { AssemblyDocument } from './schema';

/**
 * Audit závislostí a validace vazeb pomocí směrovaného acyklického grafu (DAG).
 * Automaticky označuje ovlivněné komponenty v hierarchii, generuje varování
 * před porušením geometrických vazeb a zastaví propagaci při detekci cyklu.
 */

export interface DagNode {
  readonly id: string;
  readonly kind: 'parameter' | 'component' | 'constraint' | 'hardware';
  readonly label: string;
  readonly dependsOn: readonly string[];
  readonly usedBy: readonly string[];
}

export interface AssemblyDag {
  readonly nodes: Readonly<Record<string, DagNode>>;
  readonly parameterNodes: readonly string[];
  readonly componentNodes: readonly string[];
}

export interface ConstraintAuditIssue {
  readonly constraintId?: string;
  readonly componentId?: string;
  readonly severity: 'warning' | 'error';
  readonly code: 'E_CYCLE' | 'E_MIN_LENGTH' | 'E_CLEARANCE_VIOLATION' | 'E_DIMENSION_LIMIT';
  readonly message_cs: string;
  readonly message_en: string;
}

export interface AssemblyAuditReport {
  readonly valid: boolean;
  readonly hasCycle: boolean;
  readonly cyclePath: readonly string[] | null;
  readonly affectedComponentIds: readonly string[];
  readonly issues: readonly ConstraintAuditIssue[];
}

/**
 * Sestaví směrovaný acyklický graf (DAG) závislostí sestavy.
 */
export function buildAssemblyDag(
  assembly: AssemblyDocument,
  parameterDependencies: Readonly<Record<string, readonly string[]>> = {},
  componentParamMap: Readonly<Record<string, readonly string[]>> = {},
): AssemblyDag {
  const nodes: Record<string, DagNode> = {};
  const depMap = new Map<string, string[]>();
  const usedByMap = new Map<string, string[]>();
  const kinds = new Map<string, DagNode['kind']>();
  const labels = new Map<string, string>();

  const ensure = (id: string, kind: DagNode['kind'], label: string) => {
    if (!depMap.has(id)) depMap.set(id, []);
    if (!usedByMap.has(id)) usedByMap.set(id, []);
    kinds.set(id, kind);
    labels.set(id, label);
  };

  // Parametry
  for (const [pName, deps] of Object.entries(parameterDependencies)) {
    const id = `param:${pName}`;
    ensure(id, 'parameter', `Parametr ${pName}`);
    for (const d of deps) {
      const depId = `param:${d}`;
      ensure(depId, 'parameter', `Parametr ${d}`);
      depMap.get(id)?.push(depId);
      usedByMap.get(depId)?.push(id);
    }
  }

  // Komponenty
  for (const comp of assembly.components) {
    const compId = `comp:${comp.id}`;
    ensure(compId, 'component', comp.name);

    // Provázání s parametry (např. délka řízená parametrem widthMm)
    const linkedParams = componentParamMap[comp.id] ?? [];
    for (const p of linkedParams) {
      const pId = `param:${p}`;
      ensure(pId, 'parameter', `Parametr ${p}`);
      depMap.get(compId)?.push(pId);
      usedByMap.get(pId)?.push(compId);
    }
  }

  // Vazby (constraints)
  for (const c of assembly.constraints) {
    const cId = `constraint:${c.id}`;
    ensure(cId, 'constraint', `Vazba ${c.id} (${c.kind})`);

    const aId = `comp:${c.entityA.componentId}`;
    depMap.get(cId)?.push(aId);
    usedByMap.get(aId)?.push(cId);

    if (c.entityB) {
      const bId = `comp:${c.entityB.componentId}`;
      depMap.get(cId)?.push(bId);
      usedByMap.get(bId)?.push(cId);
    }
  }

  const parameterNodes: string[] = [];
  const componentNodes: string[] = [];

  for (const [id, kind] of kinds.entries()) {
    nodes[id] = {
      id,
      kind,
      label: labels.get(id) ?? id,
      dependsOn: depMap.get(id) ?? [],
      usedBy: usedByMap.get(id) ?? [],
    };
    if (kind === 'parameter') parameterNodes.push(id);
    if (kind === 'component') componentNodes.push(id);
  }

  return {
    nodes,
    parameterNodes,
    componentNodes,
  };
}

/**
 * Detekce cyklických závislostí v DAG pomocí DFS barvení.
 */
export function detectDagCycles(dag: AssemblyDag): readonly string[] | null {
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const stack: string[] = [];

  const dfs = (nodeId: string): readonly string[] | null => {
    visiting.add(nodeId);
    stack.push(nodeId);

    const node = dag.nodes[nodeId];
    if (node) {
      for (const next of node.dependsOn) {
        if (visiting.has(next)) {
          const idx = stack.indexOf(next);
          return [...stack.slice(idx), next];
        }
        if (!visited.has(next)) {
          const found = dfs(next);
          if (found) return found;
        }
      }
    }

    visiting.delete(nodeId);
    stack.pop();
    visited.add(nodeId);
    return null;
  };

  for (const id of Object.keys(dag.nodes)) {
    if (!visited.has(id)) {
      const cycle = dfs(id);
      if (cycle) return cycle;
    }
  }

  return null;
}

/**
 * Vyhledá všechny komponenty a vazby v hierarchii ovlivněné změnou daného parametru.
 */
export function findAffectedComponents(
  changedParamName: string,
  dag: AssemblyDag,
): readonly string[] {
  const startId = `param:${changedParamName}`;
  const affected = new Set<string>();
  const queue = [startId];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const node = dag.nodes[cur];
    if (!node) continue;

    for (const downstream of node.usedBy) {
      if (!affected.has(downstream)) {
        affected.add(downstream);
        queue.push(downstream);
      }
    }
  }

  return Array.from(affected)
    .filter((id) => id.startsWith('comp:'))
    .map((id) => id.replace(/^comp:/, ''));
}

/**
 * Prověří integritu geometrických vazeb a limitů sestavy Cortizo (např. minimální délka řezu,
 * rozměr příčníku, kolizní rozteče) před aplikací změn.
 */
export function auditAssemblyConstraints(
  assembly: AssemblyDocument,
  parameters: Readonly<Record<string, number>>,
  minProfileLengthMm = 60,
): AssemblyAuditReport {
  const issues: ConstraintAuditIssue[] = [];

  // 1. Zkontrolujeme závislosti a detekujeme cykly
  const defaultParamDeps: Record<string, string[]> = {};
  const defaultCompMap: Record<string, string[]> = {
    'rail-bottom': ['widthMm'],
    'rail-top': ['widthMm'],
    'stile-left': ['heightMm'],
    'stile-right': ['heightMm'],
    'transom-mid': ['widthMm'],
  };

  const dag = buildAssemblyDag(assembly, defaultParamDeps, defaultCompMap);
  const cycle = detectDagCycles(dag);

  if (cycle) {
    issues.push({
      severity: 'error',
      code: 'E_CYCLE',
      message_cs: `Cyklická závislost v sestavě: ${cycle.join(' → ')}. Propagace zastavena.`,
      message_en: `Cyclic reference in assembly: ${cycle.join(' → ')}. Propagation halted.`,
    });
    return {
      valid: false,
      hasCycle: true,
      cyclePath: cycle,
      affectedComponentIds: [],
      issues,
    };
  }

  // 2. Kontrola minimálních délek a geometrických vazeb komponent
  const w = parameters.widthMm ?? 1200;
  const h = parameters.heightMm ?? 1500;

  if (w <= 0 || h <= 0) {
    issues.push({
      severity: 'error',
      code: 'E_DIMENSION_LIMIT',
      message_cs: `Rozměry okna musí být kladná čísla (W=${w}, H=${h}).`,
      message_en: `Window dimensions must be positive (W=${w}, H=${h}).`,
    });
  }

  for (const comp of assembly.components) {
    if (comp.lengthMm < minProfileLengthMm) {
      issues.push({
        componentId: comp.id,
        severity: 'warning',
        code: 'E_MIN_LENGTH',
        message_cs: `Komponenta "${comp.name}" má délku ${comp.lengthMm} mm pod minimem pro řezání (${minProfileLengthMm} mm).`,
        message_en: `Component "${comp.name}" length ${comp.lengthMm} mm is below cut limit (${minProfileLengthMm} mm).`,
      });
    }
  }

  // 3. Kontrola specifických vazeb miter / tee
  for (const c of assembly.constraints) {
    if (c.kind === 'tee') {
      const transom = assembly.components.find((comp) => comp.id === c.entityA.componentId);
      if (transom && transom.lengthMm < minProfileLengthMm) {
        issues.push({
          constraintId: c.id,
          componentId: transom.id,
          severity: 'error',
          code: 'E_CLEARANCE_VIOLATION',
          message_cs: `T-spoj "${c.id}": příčník "${transom.name}" je příliš krátký pro frézování čepu.`,
          message_en: `Tee joint "${c.id}": transom "${transom.name}" is too short for coping.`,
        });
      }
    }
  }

  const affected = findAffectedComponents('widthMm', dag);
  const valid = !issues.some((i) => i.severity === 'error');

  return {
    valid,
    hasCycle: false,
    cyclePath: null,
    affectedComponentIds: affected,
    issues,
  };
}
