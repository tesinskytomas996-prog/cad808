import fs from 'node:fs';
import path from 'node:path';

/**
 * Generátor Zod schémat a typů (`z.infer`) z JSON Schema v `schemas/systems/*.schema.json`.
 * Jediný zdroj pravdy: `src/data/systems/generatedSchemas.ts` se nikdy nepíše ručně.
 */

interface JsonSchemaNode {
  readonly $id?: string;
  readonly $ref?: string;
  readonly $defs?: Record<string, JsonSchemaNode>;
  readonly title?: string;
  readonly type?: string | readonly string[];
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly oneOf?: readonly JsonSchemaNode[];
  readonly pattern?: string;
  readonly properties?: Record<string, JsonSchemaNode>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean | JsonSchemaNode;
  readonly items?: JsonSchemaNode;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
}

const SCHEMAS_DIR = path.resolve(process.cwd(), 'schemas/systems');
const OUTPUT_FILE = path.resolve(process.cwd(), 'src/data/systems/generatedSchemas.ts');

function readSchema(fileName: string): JsonSchemaNode {
  const full = path.join(SCHEMAS_DIR, fileName);
  return JSON.parse(fs.readFileSync(full, 'utf8')) as JsonSchemaNode;
}

function refNameForDef(filePrefix: string, defKey: string): string {
  const capitalized = defKey.charAt(0).toUpperCase() + defKey.slice(1);
  return `${filePrefix}${capitalized}Schema`;
}

function compileNode(node: JsonSchemaNode, filePrefix: string): string {
  if (node.$ref) {
    if (node.$ref.startsWith('#/$defs/')) {
      const defName = node.$ref.slice('#/$defs/'.length);
      return refNameForDef(filePrefix, defName);
    }
    throw new Error(`Neznámý $ref odkaz v JSON Schema: ${node.$ref}`);
  }

  if (node.const !== undefined) {
    return `z.literal(${JSON.stringify(node.const)})`;
  }

  if (node.enum) {
    const allStrings = node.enum.every((v) => typeof v === 'string');
    if (allStrings && node.enum.length > 0) {
      return `z.enum([${node.enum.map((v) => JSON.stringify(v)).join(', ')}])`;
    }
    const literals = node.enum.map((v) => `z.literal(${JSON.stringify(v)})`).join(', ');
    return `z.union([${literals}])`;
  }

  if (node.oneOf) {
    const hasNull = node.oneOf.some((b) => b.type === 'null');
    const nonNull = node.oneOf.filter((b) => b.type !== 'null');
    if (hasNull && nonNull.length === 1 && nonNull[0]) {
      return `${compileNode(nonNull[0], filePrefix)}.nullable()`;
    }
    const branches = node.oneOf.map((b) => compileNode(b, filePrefix));
    return `z.union([${branches.join(', ')}])`;
  }

  const types = Array.isArray(node.type) ? node.type : node.type ? [node.type] : [];
  const isNullable = types.includes('null');
  const nonNullTypes = types.filter((t) => t !== 'null');
  const primaryType = nonNullTypes[0];

  if (primaryType === 'null') {
    return 'z.null()';
  }

  let expr = 'z.unknown()';

  if (primaryType === 'string') {
    expr = 'z.string()';
    if (node.minLength !== undefined) {
      expr += `.min(${node.minLength})`;
    }
    if (node.pattern !== undefined) {
      expr += `.regex(new RegExp(${JSON.stringify(node.pattern)}))`;
    }
  } else if (primaryType === 'number' || primaryType === 'integer') {
    expr = primaryType === 'integer' ? 'z.number().int()' : 'z.number().finite()';
    if (node.minimum !== undefined) {
      expr += `.min(${node.minimum})`;
    }
    if (node.exclusiveMinimum !== undefined) {
      expr += `.gt(${node.exclusiveMinimum})`;
    }
    if (node.maximum !== undefined) {
      expr += `.max(${node.maximum})`;
    }
    if (node.exclusiveMaximum !== undefined) {
      expr += `.lt(${node.exclusiveMaximum})`;
    }
  } else if (primaryType === 'boolean') {
    expr = 'z.boolean()';
  } else if (primaryType === 'array') {
    const itemExpr = node.items ? compileNode(node.items, filePrefix) : 'z.unknown()';
    expr = `z.array(${itemExpr})`;
    if (node.minItems !== undefined) {
      expr += `.min(${node.minItems})`;
    }
    if (node.maxItems !== undefined) {
      expr += `.max(${node.maxItems})`;
    }
  } else if (primaryType === 'object') {
    if (
      !node.properties &&
      typeof node.additionalProperties === 'object' &&
      node.additionalProperties !== null
    ) {
      const valExpr = compileNode(node.additionalProperties, filePrefix);
      expr = `z.record(z.string(), ${valExpr})`;
    } else {
      const req = new Set(node.required ?? []);
      const propLines: string[] = [];
      for (const [key, propSchema] of Object.entries(node.properties ?? {})) {
        const compiled = compileNode(propSchema, filePrefix);
        const finalProp = req.has(key) ? compiled : `${compiled}.optional()`;
        propLines.push(`  ${JSON.stringify(key)}: ${finalProp},`);
      }
      const strictSuffix = node.additionalProperties === false ? '.strict()' : '';
      expr = `z.object({\n${propLines.join('\n')}\n})${strictSuffix}`;
    }
  }

  return isNullable ? `${expr}.nullable()` : expr;
}

function generate(): void {
  const valSchema = readSchema('systems_validation.schema.json');
  const familySchema = readSchema('family_definition.schema.json');

  const chunks: string[] = [
    '/* eslint-disable */',
    '// AUTOMATICKY GENEROVÁNO skriptem `scripts/generateSystemSchemas.ts`',
    '// ze zdrojových JSON Schema v `schemas/systems/*.schema.json`. NEUPRAVOVAT RUČNĚ.',
    '',
    "import { z } from 'zod';",
    '',
  ];

  chunks.push(
    `export const systemMatrixValidationIssueSchema = ${compileNode(valSchema, 'val')};`,
    '',
  );

  for (const [defName, defNode] of Object.entries(familySchema.$defs ?? {})) {
    chunks.push(
      `export const ${refNameForDef('family', defName)} = ${compileNode(defNode, 'family')};`,
      '',
    );
  }
  chunks.push(
    `export const familyDefinitionSchema = ${compileNode(familySchema, 'family')};`,
    '',
  );

  chunks.push(
    '// Typy odvozené výhradně přes z.infer ze schémat výše:',
    "export type SystemMatrixValidationCode = z.infer<typeof systemMatrixValidationIssueSchema>['code'];",
    'export type SystemMatrixValidationIssue = z.infer<typeof systemMatrixValidationIssueSchema>;',
    'export type FamilyProfileRoleKey = z.infer<typeof familyProfileRoleKeySchema>;',
    'export type FamilyDefinition = z.infer<typeof familyDefinitionSchema>;',
    "export type FamilyRequiredOutput = FamilyDefinition['requiredOutputs'][number];",
    "export type FamilyJointKind = FamilyDefinition['requiredJointKinds'][number];",
    '',
  );

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, chunks.join('\n'), 'utf8');
  console.log(`Vygenerováno: ${path.relative(process.cwd(), OUTPUT_FILE)}`);
}

generate();
