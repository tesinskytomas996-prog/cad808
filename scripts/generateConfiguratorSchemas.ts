import fs from 'node:fs';
import path from 'node:path';

/**
 * Generátor Zod schémat a typů (`z.infer`) z JSON Schema v `schemas/configurator/*.schema.json`.
 * Jediný zdroj pravdy: schémata v `src/data/configurator/generatedSchemas.ts` se nikdy nepíší ručně.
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
  readonly properties?: Record<string, JsonSchemaNode>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean | JsonSchemaNode;
  readonly items?: JsonSchemaNode;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minLength?: number;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
}

const SCHEMAS_DIR = path.resolve(process.cwd(), 'schemas/configurator');
const OUTPUT_FILE = path.resolve(process.cwd(), 'src/data/configurator/generatedSchemas.ts');

function readSchema(fileName: string): JsonSchemaNode {
  const full = path.join(SCHEMAS_DIR, fileName);
  return JSON.parse(fs.readFileSync(full, 'utf8')) as JsonSchemaNode;
}

function refNameForDef(filePrefix: string, defKey: string): string {
  const capitalized = defKey.charAt(0).toUpperCase() + defKey.slice(1);
  return `${filePrefix}${capitalized}Schema`;
}

function compileNode(
  node: JsonSchemaNode,
  rootSchema: JsonSchemaNode,
  filePrefix: string,
  externalMap: Readonly<Record<string, string>>,
  recursiveDefs: ReadonlySet<string>,
): string {
  if (node.$ref) {
    if (node.$ref.startsWith('#/$defs/')) {
      const defName = node.$ref.slice('#/$defs/'.length);
      const varName = refNameForDef(filePrefix, defName);
      return recursiveDefs.has(defName) ? `z.lazy(() => ${varName})` : varName;
    }
    const extTarget = externalMap[node.$ref];
    if (extTarget) {
      return extTarget;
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
    const branches = node.oneOf.map((b) =>
      compileNode(b, rootSchema, filePrefix, externalMap, recursiveDefs),
    );
    return `z.union([${branches.join(', ')}])`;
  }

  const types = Array.isArray(node.type)
    ? node.type
    : node.type
      ? [node.type]
      : [];

  const isNullable = types.includes('null');
  const nonNullTypes = types.filter((t) => t !== 'null');
  const primaryType = nonNullTypes[0];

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
    const itemExpr = node.items
      ? compileNode(node.items, rootSchema, filePrefix, externalMap, recursiveDefs)
      : 'z.unknown()';
    if (node.minItems !== undefined && node.maxItems !== undefined && node.minItems === node.maxItems) {
      // Fixní tuple (např. [x, y, z] nebo [roleA, roleB])
      const tupleItems = Array.from({ length: node.minItems }, () => itemExpr).join(', ');
      expr = `z.tuple([${tupleItems}])`;
    } else {
      expr = `z.array(${itemExpr})`;
      if (node.minItems !== undefined) {
        expr += `.min(${node.minItems})`;
      }
      if (node.maxItems !== undefined) {
        expr += `.max(${node.maxItems})`;
      }
    }
  } else if (primaryType === 'object') {
    if (
      !node.properties &&
      typeof node.additionalProperties === 'object' &&
      node.additionalProperties !== null
    ) {
      const valExpr = compileNode(
        node.additionalProperties,
        rootSchema,
        filePrefix,
        externalMap,
        recursiveDefs,
      );
      expr = `z.record(z.string(), ${valExpr})`;
    } else {
      const req = new Set(node.required ?? []);
      const propLines: string[] = [];
      for (const [key, propSchema] of Object.entries(node.properties ?? {})) {
        const compiled = compileNode(propSchema, rootSchema, filePrefix, externalMap, recursiveDefs);
        const finalProp = req.has(key) ? compiled : `${compiled}.optional()`;
        propLines.push(`  ${JSON.stringify(key)}: ${finalProp},`);
      }
      const strictSuffix = node.additionalProperties === false ? '.strict()' : '';
      expr = `z.object({\n${propLines.join('\n')}\n})${strictSuffix}`;
    }
  }

  return isNullable ? `${expr}.nullable()` : expr;
}

function detectRecursiveDefs(schema: JsonSchemaNode): Set<string> {
  const rec = new Set<string>();
  const defs = schema.$defs ?? {};
  for (const [defName, defNode] of Object.entries(defs)) {
    const serialized = JSON.stringify(defNode);
    if (serialized.includes(`"#/$defs/${defName}"`)) {
      rec.add(defName);
    }
  }
  return rec;
}

function generate(): void {
  const issueSchema = readSchema('validation_issue.schema.json');
  const jointSchema = readSchema('joint_definition.schema.json');
  const systemSchema = readSchema('system_definition.schema.json');
  const windowSchema = readSchema('window_config.schema.json');
  const assemblySchema = readSchema('configured_assembly.schema.json');

  const externalMap: Record<string, string> = {
    './joint_definition.schema.json': 'jointDefinitionSchema',
    './validation_issue.schema.json': 'configuratorValidationIssueSchema',
  };

  const chunks: string[] = [
    '/* eslint-disable */',
    '// AUTOMATICKY GENEROVÁNO skriptem `scripts/generateConfiguratorSchemas.ts`',
    '// ze zdrojových JSON Schema v `schemas/configurator/*.schema.json`. NEUPRAVOVAT RUČNĚ.',
    '',
    "import { z } from 'zod';",
    '',
  ];

  // 1. ValidationIssue
  chunks.push(
    `export const configuratorValidationIssueSchema = ${compileNode(issueSchema, issueSchema, 'issue', externalMap, new Set())};`,
    '',
  );

  // 2. JointDefinition
  chunks.push(
    `export const jointDefinitionSchema = ${compileNode(jointSchema, jointSchema, 'joint', externalMap, new Set())};`,
    '',
  );

  // 3. SystemDefinition ($defs + root)
  const sysRec = detectRecursiveDefs(systemSchema);
  for (const [defName, defNode] of Object.entries(systemSchema.$defs ?? {})) {
    chunks.push(
      `export const ${refNameForDef('sys', defName)} = ${compileNode(defNode, systemSchema, 'sys', externalMap, sysRec)};`,
      '',
    );
  }
  chunks.push(
    `export const systemDefinitionSchema = ${compileNode(systemSchema, systemSchema, 'sys', externalMap, sysRec)};`,
    '',
  );

  // 4. WindowConfig ($defs + root) - podporuje rekurzivní gridNode
  const winRec = detectRecursiveDefs(windowSchema);
  if (winRec.has('gridNode')) {
    chunks.push(
      `export type GridCellNode = {`,
      `  readonly kind: 'cell';`,
      `  readonly id: string;`,
      `  readonly fillingKind: 'fixed' | 'sash';`,
      `  readonly openingKind: 'none' | 'turn_left' | 'turn_right' | 'tilt' | 'tilt_turn_left' | 'tilt_turn_right' | 'sliding_left' | 'sliding_right';`,
      `  readonly glassThickness_mm?: number | null | undefined;`,
      `  readonly glazingDescription?: string | undefined;`,
      `};`,
      `export type GridSplitNode = {`,
      `  readonly kind: 'split';`,
      `  readonly orientation: 'vertical' | 'horizontal';`,
      `  readonly ratioExpr?: string | null | undefined;`,
      `  readonly positionMmExpr?: string | null | undefined;`,
      `  readonly children: GridNode[];`,
      `};`,
      `export type GridNode = GridSplitNode | GridCellNode;`,
      '',
    );
  }
  for (const [defName, defNode] of Object.entries(windowSchema.$defs ?? {})) {
    const compiled = compileNode(defNode, windowSchema, 'win', externalMap, winRec);
    if (winRec.has(defName) && defName === 'gridNode') {
      chunks.push(
        `export const ${refNameForDef('win', defName)}: z.ZodType<GridNode> = ${compiled};`,
        '',
      );
    } else {
      chunks.push(`export const ${refNameForDef('win', defName)} = ${compiled};`, '');
    }
  }
  chunks.push(
    `export const windowConfigSchema = ${compileNode(windowSchema, windowSchema, 'win', externalMap, winRec)};`,
    '',
  );

  // 5. ConfiguredAssembly
  chunks.push(
    `export const configuredAssemblySchema = ${compileNode(assemblySchema, assemblySchema, 'asm', externalMap, new Set())};`,
    '',
  );

  // Export typů výhradně přes z.infer
  chunks.push(
    '// Typy odvozené výhradně přes z.infer ze schémat výše:',
    "export type ConfiguratorValidationIssueCode = z.infer<typeof configuratorValidationIssueSchema>['code'];",
    'export type ConfiguratorValidationIssue = z.infer<typeof configuratorValidationIssueSchema>;',
    'export type JointDefinition = z.infer<typeof jointDefinitionSchema>;',
    'export type CatalogSource = z.infer<typeof sysCatalogSourceSchema>;',
    'export type SourcedValue = z.infer<typeof sysSourcedValueSchema>;',
    'export type RoleProfileEntry = z.infer<typeof sysRoleProfileEntrySchema>;',
    'export type SystemDefinition = z.infer<typeof systemDefinitionSchema>;',
    'export type ProfileRoleName = keyof SystemDefinition[\'profileRoles\'];',
    'export type WindowConfig = z.infer<typeof windowConfigSchema>;',
    'export type ConfiguredAssembly = z.infer<typeof configuredAssemblySchema>;',
    '',
  );

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, chunks.join('\n'), 'utf8');
  console.log(`Vygenerováno: ${path.relative(process.cwd(), OUTPUT_FILE)}`);
}

generate();
