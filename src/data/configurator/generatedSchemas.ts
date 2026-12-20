/* eslint-disable */
// AUTOMATICKY GENEROVÁNO skriptem `scripts/generateConfiguratorSchemas.ts`
// ze zdrojových JSON Schema v `schemas/configurator/*.schema.json`. NEUPRAVOVAT RUČNĚ.

import { z } from 'zod';

export const configuratorValidationIssueSchema = z.object({
  "code": z.enum(["E_SYSTEM_DATA_MISSING", "E_PROFILE_NOT_IN_LIBRARY", "E_PROFILE_ROLE_MISMATCH", "E_PROFILE_NOT_READY", "E_DIMENSION_OUT_OF_RANGE", "E_SASH_TOO_HEAVY", "E_GLASS_TOO_LARGE", "E_JOINT_REF_MISSING", "E_GRID_INVALID", "W_APPROXIMATE_RESULT", "E_YAML_PARSE", "E_SCHEMA_INVALID", "E_MIGRATION_FAILED", "E_SYSTEM_DUPLICATE_ID", "E_TEST_SYSTEM_IN_PROD", "E_EXPRESSION_CYCLE", "E_EXPRESSION_INVALID", "E_SLOT_UNDEFINED", "E_ALLOWANCE_MISSING", "E_FAMILY_UNKNOWN", "W_SYSTEM_SOURCE_UNVERIFIED"]),
  "severity": z.enum(["error", "warning"]),
  "path": z.string().min(1),
  "message_cs": z.string().min(1),
  "message_en": z.string().min(1),
  "hint": z.string(),
}).strict();

export const jointDefinitionSchema = z.union([z.object({
  "kind": z.literal("corner_45"),
  "id": z.string().min(1),
  "roles": z.tuple([z.enum(["frame", "sash", "mullion", "transom", "glazing_bead", "adapter", "threshold", "sill", "coupling", "rail", "guide_rail", "top_rail", "bottom_rail", "interlock", "stop", "brush_seal", "meeting_stile"]), z.enum(["frame", "sash", "mullion", "transom", "glazing_bead", "adapter", "threshold", "sill", "coupling", "rail", "guide_rail", "top_rail", "bottom_rail", "interlock", "stop", "brush_seal", "meeting_stile"])]),
  "angleA_deg": z.number().finite().gt(0).lt(180),
  "angleB_deg": z.number().finite().gt(0).lt(180),
  "referenceFace": z.enum(["REF_MITER_OUTER", "REF_MITER_INNER"]),
  "connectionMethod": z.enum(["mechanical", "glued", "welded", "crimped"]),
  "bomHardwareNote": z.string(),
}).strict(), z.object({
  "kind": z.literal("tee"),
  "id": z.string().min(1),
  "memberRole": z.enum(["mullion", "transom", "threshold", "meeting_stile"]),
  "targetRoles": z.array(z.enum(["frame", "sash", "mullion", "transom", "threshold"])).min(1),
  "endTreatment": z.enum(["cut_90", "profile_contour", "milled"]),
  "bearingFaceRef": z.string().min(1),
}).strict(), z.object({
  "kind": z.literal("sliding"),
  "id": z.string().min(1),
  "guideRole": z.enum(["rail", "guide_rail", "top_rail", "bottom_rail", "frame"]),
  "interlockRole": z.enum(["interlock", "sash", "meeting_stile"]),
  "stopRefs": z.array(z.string().min(1)),
  "note": z.string(),
}).strict()]);

export const sysCatalogSourceSchema = z.object({
  "document": z.string().nullable(),
  "pages": z.array(z.number().int().min(1)),
  "hash": z.string().nullable(),
}).strict();

export const sysSourcedValueSchema = z.object({
  "value": z.number().finite().nullable(),
  "source": sysCatalogSourceSchema,
  "note": z.string(),
}).strict();

export const sysRoleProfileEntrySchema = z.object({
  "code": z.string().nullable(),
  "usage": z.string(),
  "side": z.enum(["outer", "inner", "both"]),
  "cutOrientation": z.string(),
  "requiredFaceRefs": z.array(z.string().min(1)),
  "note": z.string(),
}).strict();

export const systemDefinitionSchema = z.object({
  "schemaVersion": z.number().int().min(1),
  "id": z.string().min(1),
  "name": z.string().min(1),
  "family": z.string().min(1).regex(new RegExp("^[a-z0-9_]+$")),
  "variant": z.string().nullable(),
  "version": z.string().min(1),
  "isFixture": z.boolean(),
  "catalogStatus": z.enum(["verified", "unverified_awaiting_catalog", "fixture"]),
  "purposeNote": z.string(),
  "source": sysCatalogSourceSchema,
  "frameDepth_mm": z.number().finite().gt(0).nullable(),
  "sashDepth_mm": z.number().finite().gt(0).nullable(),
  "profileRoles": z.object({
  "frame": z.array(sysRoleProfileEntrySchema).optional(),
  "sash": z.array(sysRoleProfileEntrySchema).optional(),
  "mullion": z.array(sysRoleProfileEntrySchema).optional(),
  "transom": z.array(sysRoleProfileEntrySchema).optional(),
  "glazing_bead": z.array(sysRoleProfileEntrySchema).optional(),
  "adapter": z.array(sysRoleProfileEntrySchema).optional(),
  "threshold": z.array(sysRoleProfileEntrySchema).optional(),
  "sill": z.array(sysRoleProfileEntrySchema).optional(),
  "coupling": z.array(sysRoleProfileEntrySchema).optional(),
  "rail": z.array(sysRoleProfileEntrySchema).optional(),
  "guide_rail": z.array(sysRoleProfileEntrySchema).optional(),
  "top_rail": z.array(sysRoleProfileEntrySchema).optional(),
  "bottom_rail": z.array(sysRoleProfileEntrySchema).optional(),
  "interlock": z.array(sysRoleProfileEntrySchema).optional(),
  "stop": z.array(sysRoleProfileEntrySchema).optional(),
  "brush_seal": z.array(sysRoleProfileEntrySchema).optional(),
  "meeting_stile": z.array(sysRoleProfileEntrySchema).optional(),
}).strict(),
  "allowanceSetRef": z.string().min(1),
  "stockLength_mm": sysSourcedValueSchema,
  "sawKerf_mm": sysSourcedValueSchema,
  "constraints": z.object({
  "minWidth_mm": z.number().finite().gt(0).nullable(),
  "maxWidth_mm": z.number().finite().gt(0).nullable(),
  "minHeight_mm": z.number().finite().gt(0).nullable(),
  "maxHeight_mm": z.number().finite().gt(0).nullable(),
  "minSashWidth_mm": z.number().finite().gt(0).nullable(),
  "maxSashWidth_mm": z.number().finite().gt(0).nullable(),
  "minSashHeight_mm": z.number().finite().gt(0).nullable(),
  "maxSashHeight_mm": z.number().finite().gt(0).nullable(),
  "maxSashWeight_kg": z.number().finite().gt(0).nullable(),
  "maxGlassArea_m2": z.number().finite().gt(0).nullable(),
  "maxGlassWidth_mm": z.number().finite().gt(0).nullable(),
  "maxGlassHeight_mm": z.number().finite().gt(0).nullable(),
  "minGlassThickness_mm": z.number().finite().gt(0).nullable(),
  "maxGlassThickness_mm": z.number().finite().gt(0).nullable(),
}).strict(),
  "expressions": z.record(z.string(), z.string().min(1)),
  "joints": z.array(jointDefinitionSchema),
  "meta": z.object({
  "migratedFrom": z.number().int().nullable().optional(),
  "migratedAt": z.string().nullable().optional(),
}).strict(),
}).strict();

export type GridCellNode = {
  readonly kind: 'cell';
  readonly id: string;
  readonly fillingKind: 'fixed' | 'sash';
  readonly openingKind: 'none' | 'turn_left' | 'turn_right' | 'tilt' | 'tilt_turn_left' | 'tilt_turn_right' | 'sliding_left' | 'sliding_right';
  readonly glassThickness_mm?: number | null | undefined;
  readonly glazingDescription?: string | undefined;
};
export type GridSplitNode = {
  readonly kind: 'split';
  readonly orientation: 'vertical' | 'horizontal';
  readonly ratioExpr?: string | null | undefined;
  readonly positionMmExpr?: string | null | undefined;
  readonly children: GridNode[];
};
export type GridNode = GridSplitNode | GridCellNode;

export const winGridNodeSchema: z.ZodType<GridNode> = z.union([z.object({
  "kind": z.literal("split"),
  "orientation": z.enum(["vertical", "horizontal"]),
  "ratioExpr": z.string().nullable().optional(),
  "positionMmExpr": z.string().nullable().optional(),
  "children": z.array(z.lazy(() => winGridNodeSchema)).min(2),
}).strict(), z.object({
  "kind": z.literal("cell"),
  "id": z.string().min(1),
  "fillingKind": z.enum(["fixed", "sash"]),
  "openingKind": z.enum(["none", "turn_left", "turn_right", "tilt", "tilt_turn_left", "tilt_turn_right", "sliding_left", "sliding_right"]),
  "glassThickness_mm": z.number().finite().gt(0).nullable().optional(),
  "glazingDescription": z.string().optional(),
}).strict()]);

export const windowConfigSchema = z.object({
  "schemaVersion": z.number().int().min(1),
  "id": z.string().min(1),
  "systemId": z.string().min(1),
  "windowType": z.enum(["fixed", "casement", "tilt", "tilt_turn", "double_casement", "balcony_door", "sliding", "lift_slide", "folding"]),
  "width_mm": z.union([z.number().finite().gt(0), z.string().min(1)]),
  "height_mm": z.union([z.number().finite().gt(0), z.string().min(1)]),
  "frameDepthOverride_mm": z.number().finite().gt(0).nullable().optional(),
  "sashDepthOverride_mm": z.number().finite().gt(0).nullable().optional(),
  "glassThickness_mm": z.number().finite().gt(0),
  "parameters": z.record(z.string(), z.number().finite()),
  "grid": z.lazy(() => winGridNodeSchema),
  "meta": z.object({
  "migratedFrom": z.number().int().nullable().optional(),
  "migratedAt": z.string().nullable().optional(),
}).strict().optional(),
}).strict();

export const configuredAssemblySchema = z.object({
  "schemaVersion": z.number().int().min(1),
  "configId": z.string().min(1),
  "systemId": z.string().min(1),
  "derivedDimensions": z.object({
  "frameOuterWidth_mm": z.number().finite().gt(0),
  "frameOuterHeight_mm": z.number().finite().gt(0),
  "frameInnerWidth_mm": z.number().finite().min(0),
  "frameInnerHeight_mm": z.number().finite().min(0),
  "totalWeight_g": z.number().finite().min(0),
  "totalWeight_kg": z.number().finite().min(0),
}).strict(),
  "components": z.array(z.object({
  "id": z.string().min(1),
  "role": z.string().min(1),
  "profileCode": z.string().min(1),
  "length_mm": z.number().finite().min(0),
  "outerLength_mm": z.number().finite().min(0),
  "innerLength_mm": z.number().finite().min(0),
  "refLengthFace": z.string(),
  "position_mm": z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  "rotation_deg": z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  "weight_g": z.number().finite().min(0),
  "approximate": z.boolean(),
  "approximateReasons": z.array(z.string()),
}).strict()),
  "joints": z.array(z.object({
  "id": z.string().min(1),
  "kind": z.enum(["corner_45", "tee", "sliding"]),
  "componentIds": z.array(z.string()),
  "cutAngleStart_deg": z.number().finite(),
  "cutAngleEnd_deg": z.number().finite(),
  "refFace": z.string(),
  "connectionMethod": z.string(),
}).strict()),
  "cells": z.array(z.object({
  "id": z.string().min(1),
  "x_mm": z.number().finite(),
  "y_mm": z.number().finite(),
  "width_mm": z.number().finite().min(0),
  "height_mm": z.number().finite().min(0),
  "fillingKind": z.enum(["fixed", "sash"]),
  "openingKind": z.string(),
  "glassWidth_mm": z.number().finite().nullable(),
  "glassHeight_mm": z.number().finite().nullable(),
  "glazingBeadWidth_mm": z.number().finite().nullable(),
  "glazingBeadHeight_mm": z.number().finite().nullable(),
}).strict()),
  "collisions": z.array(z.object({
  "componentA": z.string(),
  "componentB": z.string(),
  "overlapDescription": z.string(),
}).strict()),
  "readiness": z.object({
  "readyForAssembly": z.boolean(),
  "readyForExactCuts": z.boolean(),
  "readyForGlassOrder": z.boolean(),
  "readyForExportSaw": z.boolean(),
  "readyForBom": z.boolean(),
  "blockers": z.array(z.string()),
}).strict(),
  "approximate": z.boolean(),
  "provenance": z.object({
  "systemId": z.string(),
  "systemVersion": z.string(),
  "systemHash": z.string(),
  "libraryHash": z.string(),
  "configHash": z.string(),
  "evaluatedAtIso": z.string(),
  "allowancesUsed": z.array(z.object({
  "slotId": z.string(),
  "side": z.string(),
  "value": z.number().finite().nullable(),
  "status": z.enum(["verified", "from_catalog", "needs_review", "missing"]),
  "entryHash": z.string().nullable(),
  "sourceDocument": z.string().nullable(),
  "sourcePage": z.number().int().nullable(),
}).strict()),
}).strict(),
  "issues": z.array(configuratorValidationIssueSchema),
}).strict();

// Typy odvozené výhradně přes z.infer ze schémat výše:
export type ConfiguratorValidationIssueCode = z.infer<typeof configuratorValidationIssueSchema>['code'];
export type ConfiguratorValidationIssue = z.infer<typeof configuratorValidationIssueSchema>;
export type JointDefinition = z.infer<typeof jointDefinitionSchema>;
export type CatalogSource = z.infer<typeof sysCatalogSourceSchema>;
export type SourcedValue = z.infer<typeof sysSourcedValueSchema>;
export type RoleProfileEntry = z.infer<typeof sysRoleProfileEntrySchema>;
export type SystemDefinition = z.infer<typeof systemDefinitionSchema>;
export type ProfileRoleName = keyof SystemDefinition['profileRoles'];
export type WindowConfig = z.infer<typeof windowConfigSchema>;
export type ConfiguredAssembly = z.infer<typeof configuredAssemblySchema>;
