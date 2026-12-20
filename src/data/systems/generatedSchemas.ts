/* eslint-disable */
// AUTOMATICKY GENEROVÁNO skriptem `scripts/generateSystemSchemas.ts`
// ze zdrojových JSON Schema v `schemas/systems/*.schema.json`. NEUPRAVOVAT RUČNĚ.

import { z } from 'zod';

export const systemMatrixValidationIssueSchema = z.object({
  "code": z.enum(["E_FAMILY_UNKNOWN", "E_FAMILY_DUPLICATE", "E_PROFILE_INTERFACE_MISSING", "E_GROOVE_STANDARD_UNKNOWN", "E_HARDWARE_INCOMPATIBLE", "E_HARDWARE_WEIGHT_LIMIT", "E_HARDWARE_RANGE", "E_PREPARATION_POSITION_UNRESOLVED", "E_SYSTEM_DATA_MISSING", "E_SYSTEM_DUPLICATE_ID", "E_TEST_SYSTEM_IN_PROD", "E_JOINT_REF_MISSING", "E_SLOT_UNDEFINED", "E_ALLOWANCE_MISSING", "E_EXPRESSION_INVALID", "E_YAML_PARSE", "E_SCHEMA_INVALID", "E_MIGRATION_FAILED", "W_COMPATIBILITY_UNKNOWN", "W_HARDWARE_UNVERIFIED", "W_APPROXIMATE_RESULT", "W_SYSTEM_SOURCE_UNVERIFIED"]),
  "severity": z.enum(["error", "warning"]),
  "path": z.string().min(1),
  "message_cs": z.string().min(1),
  "message_en": z.string().min(1),
  "hint": z.string(),
}).strict();

export const familyProfileRoleKeySchema = z.enum(["frame", "sash", "mullion", "transom", "glazing_bead", "adapter", "threshold", "sill", "coupling", "rail", "guide_rail", "top_rail", "bottom_rail", "interlock", "stop", "brush_seal", "meeting_stile"]);

export const familyDefinitionSchema = z.object({
  "schemaVersion": z.number().int().min(1),
  "id": z.string().min(1).regex(new RegExp("^[a-z0-9_]+$")),
  "name_cs": z.string().min(1),
  "name_en": z.string().min(1),
  "description_cs": z.string().min(1),
  "kinematics": z.array(z.string().min(1)).min(1),
  "requiredProfileRoles": z.array(familyProfileRoleKeySchema).min(1),
  "optionalProfileRoles": z.array(familyProfileRoleKeySchema),
  "requiredJointKinds": z.array(z.enum(["corner_45", "tee", "sliding"])).min(1),
  "requiredSlots": z.array(z.string().min(1).regex(new RegExp("^[a-z0-9_]+(\\.[a-z0-9_]+)+$"))),
  "applicableSlots": z.array(z.string().min(1).regex(new RegExp("^[a-z0-9_]+(\\.[a-z0-9_]+)+$"))),
  "requiredOutputs": z.array(z.enum(["cutting_list", "glass_list", "hardware_prep", "bom"])).min(1),
  "requiredHardwareTypes": z.array(z.string().min(1)),
}).strict();

// Typy odvozené výhradně přes z.infer ze schémat výše:
export type SystemMatrixValidationCode = z.infer<typeof systemMatrixValidationIssueSchema>['code'];
export type SystemMatrixValidationIssue = z.infer<typeof systemMatrixValidationIssueSchema>;
export type FamilyProfileRoleKey = z.infer<typeof familyProfileRoleKeySchema>;
export type FamilyDefinition = z.infer<typeof familyDefinitionSchema>;
export type FamilyRequiredOutput = FamilyDefinition['requiredOutputs'][number];
export type FamilyJointKind = FamilyDefinition['requiredJointKinds'][number];
