/**
 * Veřejné rozhraní modulu `src/data`.
 * Obsahuje Zod schémata, odvozené typy (`z.infer`), česká chybová hlášení,
 * verzované migrace a výstupní kontrakt `ProfileGeometry`.
 * Bez závislostí na Three.js a OpenCascade.js.
 */

export * from './types';
export * from './errors';
export * from './expressions';
export * from './dependencyGraph';
export * from './featureHistory';
export * from './migrations';
export * from './loader';
export * from './sampleModel';
export * from './profileContract';
export {
  cadDocumentSchema,
  cadFeatureSchema,
  boxFeatureSchema,
  cylinderFeatureSchema,
  sphereFeatureSchema,
  extrudeFeatureSchema,
  revolveFeatureSchema,
  booleanFeatureSchema,
  filletFeatureSchema,
  chamferFeatureSchema,
  shellFeatureSchema,
  parameterDefinitionSchema,
  materialIdSchema,
  booleanOperationSchema,
  topoEntityKindSchema,
  topoRefSchema,
  geometricFingerprintSchema,
  surfaceOrCurveTypeSchema,
  scalarParamRefSchema,
  scalarExprSchema,
  vec2ExprSchema,
  vec3ExprSchema,
  vec3NumberSchema,
  SCHEMA_VERSION,
  resolveCadDocument,
  resolveScalarExpr,
  getActiveOutputFeatureIds,
} from './schema';
export * from './cortizo';
export * from './adapters';
export * from './mapping';
export * from './supplierSpec';
export * from './intake';
export * from './configurator';
export * from './allowances';
export * from './systems';
export * from './projectSerializer';
