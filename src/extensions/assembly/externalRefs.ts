import {
  MAT4_IDENTITY,
  multiplyMat4,
  transformToMat4,
  type Mat4,
} from './kinematics';
import type { ComponentTransform } from './schema';

/**
 * Systém externích referencí (XRef) pro vnořené podsestavy s detekcí cyklických závislostí,
 * kontrolou verzí/revizí a topologickým pořadím načítání.
 */

export interface ExternalAssemblyRefNode {
  readonly refId: string;
  readonly assemblyId: string;
  readonly label: string;
  readonly sourceUri: string;
  readonly revisionHash: string;
  readonly localTransform: ComponentTransform;
  readonly children: readonly ExternalAssemblyRefRef[];
}

export interface ExternalAssemblyRefRef {
  readonly edgeId: string;
  readonly targetAssemblyId: string;
  readonly pinnedRevisionHash?: string;
  readonly instanceTransform: ComponentTransform;
  readonly suppressed?: boolean;
}

export interface ResolvedExternalInstance {
  readonly instancePath: string;
  readonly assemblyId: string;
  readonly label: string;
  readonly sourceUri: string;
  readonly revisionHash: string;
  readonly depth: number;
  readonly worldMatrix: Mat4;
  readonly revisionMismatch: boolean;
}

export interface ExternalRefIssue {
  readonly code: 'E_XREF_CYCLE' | 'E_XREF_MISSING' | 'W_XREF_REVISION_MISMATCH' | 'W_XREF_MAX_DEPTH';
  readonly severity: 'error' | 'warning';
  readonly path: string;
  readonly message_cs: string;
}

export interface ExternalRefResolutionReport {
  readonly ok: boolean;
  readonly rootAssemblyId: string;
  readonly hasCycle: boolean;
  readonly cyclePath: readonly string[] | null;
  readonly loadOrder: readonly string[];
  readonly instances: readonly ResolvedExternalInstance[];
  readonly issues: readonly ExternalRefIssue[];
}

/**
 * Vyřeší strom externích referencí vnořených sestav, odhalí cyklické závislosti,
 * chybějící odkazy a nesoulad připnutých revizí.
 */
export function resolveExternalAssemblyRefs(
  rootAssemblyId: string,
  catalog: ReadonlyMap<string, ExternalAssemblyRefNode> | Readonly<Record<string, ExternalAssemblyRefNode>>,
  options?: { readonly maxDepth?: number },
): ExternalRefResolutionReport {
  const maxDepth = options?.maxDepth ?? 16;
  const getNode = (id: string): ExternalAssemblyRefNode | undefined => {
    if (catalog instanceof Map) {
      return catalog.get(id);
    }
    return (catalog as Readonly<Record<string, ExternalAssemblyRefNode>>)[id];
  };

  const issues: ExternalRefIssue[] = [];
  const instances: ResolvedExternalInstance[] = [];
  const loadOrder: string[] = [];
  const loadedSet = new Set<string>();

  const root = getNode(rootAssemblyId);
  if (!root) {
    return {
      ok: false,
      rootAssemblyId,
      hasCycle: false,
      cyclePath: null,
      loadOrder: [],
      instances: [],
      issues: [
        {
          code: 'E_XREF_MISSING',
          severity: 'error',
          path: rootAssemblyId,
          message_cs: `Kořenová sestava "${rootAssemblyId}" nebyla nalezena v katalogu externích referencí.`,
        },
      ],
    };
  }

  let detectedCycle: readonly string[] | null = null;
  const stack: string[] = [];
  const visiting = new Set<string>();

  const visit = (
    assemblyId: string,
    parentWorldMat: Mat4,
    instancePath: string,
    depth: number,
    pinnedHash?: string,
  ): void => {
    if (visiting.has(assemblyId)) {
      const startIdx = stack.indexOf(assemblyId);
      const cycle = [...stack.slice(Math.max(0, startIdx)), assemblyId];
      if (!detectedCycle) {
        detectedCycle = cycle;
      }
      issues.push({
        code: 'E_XREF_CYCLE',
        severity: 'error',
        path: instancePath,
        message_cs: `Detekována cyklická externí reference: ${cycle.join(' → ')}.`,
      });
      return;
    }

    if (depth > maxDepth) {
      issues.push({
        code: 'W_XREF_MAX_DEPTH',
        severity: 'warning',
        path: instancePath,
        message_cs: `Překročena maximální hloubka vnoření sestav (${maxDepth}) u "${assemblyId}".`,
      });
      return;
    }

    const node = getNode(assemblyId);
    if (!node) {
      issues.push({
        code: 'E_XREF_MISSING',
        severity: 'error',
        path: instancePath,
        message_cs: `Chybějící externí reference na podsestavu "${assemblyId}".`,
      });
      return;
    }

    const revisionMismatch = Boolean(pinnedHash && pinnedHash !== node.revisionHash);
    if (revisionMismatch) {
      issues.push({
        code: 'W_XREF_REVISION_MISMATCH',
        severity: 'warning',
        path: instancePath,
        message_cs: `Revize podsestavy "${assemblyId}" neodpovídá připnutému hashi (${pinnedHash} ≠ ${node.revisionHash}).`,
      });
    }

    const localMat = transformToMat4(node.localTransform);
    const worldMat = depth === 0 ? localMat : multiplyMat4(parentWorldMat, localMat);

    instances.push({
      instancePath,
      assemblyId: node.assemblyId,
      label: node.label,
      sourceUri: node.sourceUri,
      revisionHash: node.revisionHash,
      depth,
      worldMatrix: worldMat,
      revisionMismatch,
    });

    visiting.add(assemblyId);
    stack.push(assemblyId);

    for (const ref of node.children) {
      if (ref.suppressed) continue;
      const childTransformMat = transformToMat4(ref.instanceTransform);
      const nextParentMat = multiplyMat4(worldMat, childTransformMat);
      visit(
        ref.targetAssemblyId,
        nextParentMat,
        `${instancePath}/${ref.edgeId}`,
        depth + 1,
        ref.pinnedRevisionHash,
      );
    }

    stack.pop();
    visiting.delete(assemblyId);

    if (!loadedSet.has(assemblyId)) {
      loadedSet.add(assemblyId);
      loadOrder.push(assemblyId);
    }
  };

  visit(rootAssemblyId, MAT4_IDENTITY, rootAssemblyId, 0);

  const hasErrors = issues.some((i) => i.severity === 'error');
  return {
    ok: !hasErrors,
    rootAssemblyId,
    hasCycle: detectedCycle !== null,
    cyclePath: detectedCycle,
    loadOrder,
    instances,
    issues,
  };
}
