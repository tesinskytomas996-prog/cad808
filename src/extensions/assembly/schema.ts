import { z } from 'zod';
import { topoRefSchema } from '../../data/schema';

/**
 * Zod schémata pro vazební model a sestavy (Krok 4 — src/extensions/assembly).
 * Odkazy na geometrii používají výhradně persistentní identifikátory z Kroku 9 (TopoRef),
 * nikoliv křehké numerické indexy.
 */

export const ASSEMBLY_SCHEMA_VERSION = 1 as const;

const idSchema = z
  .string()
  .min(1, 'Identifikátor nesmí být prázdný')
  .regex(/^[a-zA-Z0-9_-]+$/, 'ID smí obsahovat pouze písmena, číslice, - a _');

export const assemblyVec3Schema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

export const componentTransformSchema = z.object({
  position: assemblyVec3Schema,
  rotationDeg: assemblyVec3Schema,
});

export const assemblyComponentSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  profileCode: z.string().min(1, 'Kód profilu z databáze nesmí být prázdný'),
  lengthMm: z.number().finite().positive('Délka komponenty musí být kladná'),
  sectionWidthMm: z.number().finite().positive().default(60),
  sectionHeightMm: z.number().finite().positive().default(40),
  wallThicknessMm: z.number().finite().positive().default(2),
  transform: componentTransformSchema,
  crossSectionSource: z.enum(['contour', 'equivalent']).default('equivalent'),
  approximate: z.boolean().default(true),
  materialId: z.string().min(1).default('EN-AW-6063-T5'),
});

export const constraintEntityRefSchema = z.object({
  componentId: idSchema,
  geometryRef: topoRefSchema,
});

export const constraintStatusSchema = z.enum(['satisfied', 'conflicting', 'redundant']);

const baseConstraintSchema = z.object({
  id: idSchema,
  entityA: constraintEntityRefSchema,
  entityB: constraintEntityRefSchema,
  status: constraintStatusSchema.default('satisfied'),
  parameterName: z.string().min(1).optional(),
});

export const assemblyConstraintSchema = z.discriminatedUnion('kind', [
  z.object({
    id: idSchema,
    kind: z.literal('fixed'),
    entityA: constraintEntityRefSchema,
    entityB: constraintEntityRefSchema.optional(),
    status: constraintStatusSchema.default('satisfied'),
  }),
  baseConstraintSchema.extend({
    kind: z.literal('coincident'),
  }),
  baseConstraintSchema.extend({
    kind: z.literal('parallel'),
  }),
  baseConstraintSchema.extend({
    kind: z.literal('perpendicular'),
  }),
  baseConstraintSchema.extend({
    kind: z.literal('distance'),
    distanceMm: z.number().finite().nonnegative('Vzdálenost musí být nezáporná'),
  }),
  baseConstraintSchema.extend({
    kind: z.literal('angle'),
    angleDeg: z.number().finite().min(0).max(180),
  }),
  baseConstraintSchema.extend({
    kind: z.literal('miter'),
    miterAngleDeg: z.number().finite().min(15).max(75).default(45),
    endA: z.enum(['start', 'end']).default('end'),
    endB: z.enum(['start', 'end']).default('start'),
  }),
  baseConstraintSchema.extend({
    kind: z.literal('tee'),
    cutAngleDeg: z.number().finite().min(45).max(135).default(90),
    transomEnd: z.enum(['start', 'end']).default('start'),
    coped: z.boolean().default(false),
  }),
]);

export const subAssemblySchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  componentIds: z.array(idSchema).default([]),
  subAssemblyIds: z.array(idSchema).default([]),
});

export const assemblyDocumentSchema = z
  .object({
    schemaVersion: z.literal(ASSEMBLY_SCHEMA_VERSION).default(ASSEMBLY_SCHEMA_VERSION),
    id: idSchema,
    name: z.string().min(1),
    rootComponentId: idSchema,
    components: z.array(assemblyComponentSchema).min(1, 'Sestava musí mít alespoň jednu komponentu'),
    constraints: z.array(assemblyConstraintSchema).default([]),
    subAssemblies: z.array(subAssemblySchema).default([]),
  })
  .superRefine((asm, ctx) => {
    const compIds = new Set<string>();
    asm.components.forEach((comp, idx) => {
      if (compIds.has(comp.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['components', idx, 'id'],
          message: `Duplicitní ID komponenty "${comp.id}".`,
        });
      }
      compIds.add(comp.id);
    });

    if (!compIds.has(asm.rootComponentId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['rootComponentId'],
        message: `Kořenová komponenta "${asm.rootComponentId}" neexistuje v seznamu komponent.`,
      });
    }

    const constraintIds = new Set<string>();
    asm.constraints.forEach((c, idx) => {
      if (constraintIds.has(c.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['constraints', idx, 'id'],
          message: `Duplicitní ID vazby "${c.id}".`,
        });
      }
      constraintIds.add(c.id);

      if (!compIds.has(c.entityA.componentId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['constraints', idx, 'entityA', 'componentId'],
          message: `Vazba "${c.id}" odkazuje na neexistující komponentu "${c.entityA.componentId}".`,
        });
      }
      if (c.entityB && !compIds.has(c.entityB.componentId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['constraints', idx, 'entityB', 'componentId'],
          message: `Vazba "${c.id}" odkazuje na neexistující komponentu "${c.entityB.componentId}".`,
        });
      }
    });

    const subMap = new Map<string, (typeof asm.subAssemblies)[number]>();
    asm.subAssemblies.forEach((sub, idx) => {
      if (subMap.has(sub.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['subAssemblies', idx, 'id'],
          message: `Duplicitní ID podsestavy "${sub.id}".`,
        });
      }
      subMap.set(sub.id, sub);

      sub.componentIds.forEach((cid, cIdx) => {
        if (!compIds.has(cid)) {
          ctx.addIssue({
            code: 'custom',
            path: ['subAssemblies', idx, 'componentIds', cIdx],
            message: `Podsestava "${sub.id}" odkazuje na neexistující komponentu "${cid}".`,
          });
        }
      });
    });

    // Detekce cyklických podsestav (DFS)
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (id: string): boolean => {
      if (visiting.has(id)) return true;
      if (visited.has(id)) return false;
      visiting.add(id);
      const sub = subMap.get(id);
      if (sub) {
        for (const child of sub.subAssemblyIds) {
          if (hasCycle(child)) return true;
        }
      }
      visiting.delete(id);
      visited.add(id);
      return false;
    };

    for (const sub of asm.subAssemblies) {
      if (hasCycle(sub.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['subAssemblies'],
          message: `Detekována cyklická závislost podsestav obsahující "${sub.id}".`,
        });
        break;
      }
    }
  });

export type ComponentTransform = z.infer<typeof componentTransformSchema>;
export type AssemblyComponent = z.infer<typeof assemblyComponentSchema>;
export type AssemblyConstraint = z.infer<typeof assemblyConstraintSchema>;
export type AssemblyDocument = z.infer<typeof assemblyDocumentSchema>;
export type SubAssembly = z.infer<typeof subAssemblySchema>;
export type ConstraintStatus = z.infer<typeof constraintStatusSchema>;
