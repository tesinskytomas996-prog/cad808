/* eslint-disable */
// AUTOMATICKY GENEROVÁNO skriptem `scripts/generateAllowanceSchemas.ts`
// ze zdrojových JSON Schema v `schemas/allowances/*.schema.json`. NEUPRAVOVAT RUČNĚ.

import { z } from 'zod';

export const allowanceValidationIssueSchema = z.object({
  "code": z.enum(["E_SLOT_DEAD", "E_SLOT_UNDEFINED", "E_SLOT_DUPLICATE", "E_ALLOWANCE_CONFLICT", "E_ALLOWANCE_MISSING", "E_ALLOWANCE_UNIT_MISMATCH", "E_ALLOWANCE_SIDE_INVALID", "E_ALLOWANCE_SOURCE_MISSING", "E_ALLOWANCE_VERIFIED_WITHOUT_AUTHOR", "E_ALLOWANCE_NEGATIVE_FORBIDDEN", "E_ALLOWANCE_DUPLICATE", "E_ALLOWANCE_UNSATISFIABLE_CONDITION", "E_ALLOWANCE_TOLERANCE_INVALID", "E_ALLOWANCE_EXPRESSION_INVALID", "E_ROUNDING_MISSING", "E_TEST_SYSTEM_IN_PROD", "E_AUTO_APPROVAL_FORBIDDEN", "E_SOURCE_EXCERPT_MISSING", "E_MIGRATION_FAILED", "E_FAMILY_UNKNOWN", "E_YAML_PARSE", "E_SCHEMA_INVALID", "E_CSV_INVALID", "W_ALLOWANCE_EXCEEDS_PROFILE_WIDTH", "W_ALLOWANCE_NEEDS_REVIEW", "W_ROUNDING_UNVERIFIED", "W_TOLERANCE_MISSING"]),
  "severity": z.enum(["error", "warning"]),
  "path": z.string().min(1),
  "message_cs": z.string().min(1),
  "message_en": z.string().min(1),
  "hint": z.string(),
  "slotId": z.string().nullable().optional(),
}).strict();

export const slotSlotKindSchema = z.enum(["clearance", "overlap", "tolerance", "limit", "process_allowance"]);

export const slotSlotUnitSchema = z.enum(["mm", "deg", "kg", "m2", "pct", "pcs"]);

export const slotSlotAxisSchema = z.enum(["width", "height", "both", "none"]);

export const slotSlotSideSchema = z.enum(["top", "bottom", "left", "right", "hinge_side", "lock_side", "all"]);

export const slotOutputTargetSchema = z.enum(["exact_cuts", "glass_order", "cutting_optimization", "simulation", "export_saw"]);

export const slotAllowanceSlotSchema = z.object({
  "schemaVersion": z.number().int().min(1),
  "id": z.string().min(1).regex(new RegExp("^[a-z0-9_]+(\\.[a-z0-9_]+)+$")),
  "kind": slotSlotKindSchema,
  "description_cs": z.string().min(1),
  "unit": slotSlotUnitSchema,
  "axis": slotSlotAxisSchema,
  "sides": z.array(slotSlotSideSchema).min(1),
  "families": z.array(z.string().min(1).regex(new RegExp("^[a-z0-9_]+$"))),
  "dimensionRole": z.string().min(1),
  "consumers": z.array(z.string().min(1)),
  "requiredFor": z.array(slotOutputTargetSchema),
  "allowNegative": z.boolean(),
}).strict();

export const slotAllowanceSlotBundleSchema = z.object({
  "schemaVersion": z.number().int().min(1),
  "slots": z.array(slotAllowanceSlotSchema).min(1),
}).strict();

export const allowanceSlotCatalogFileSchema = z.union([slotAllowanceSlotSchema, slotAllowanceSlotBundleSchema]);

export const setAllowanceSideSchema = z.enum(["top", "bottom", "left", "right", "hinge_side", "lock_side", "all"]);

export const setAllowanceUnitSchema = z.enum(["mm", "deg", "kg", "m2", "pct", "pcs"]);

export const setToleranceSpecSchema = z.union([z.object({
  "minus": z.number().finite().min(0),
  "plus": z.number().finite().min(0),
}).strict(), z.object({
  "min": z.number().finite(),
  "max": z.number().finite(),
}).strict()]);

export const setValueSpecSchema = z.object({
  "nominal": z.number().finite(),
  "tolerance": setToleranceSpecSchema.nullable(),
  "unit": setAllowanceUnitSchema,
  "expr": z.string().nullable().optional(),
}).strict();

export const setNumericRangeSchema = z.object({
  "min": z.number().finite().nullable().optional(),
  "max": z.number().finite().nullable().optional(),
}).strict();

export const setApplicabilityConditionSchema = z.object({
  "openingType": z.string().nullable().optional(),
  "sashType": z.string().nullable().optional(),
  "hardwareSystem": z.string().nullable().optional(),
  "glassThickness_mm": setNumericRangeSchema.optional(),
  "sashWidth_mm": setNumericRangeSchema.optional(),
  "sashHeight_mm": setNumericRangeSchema.optional(),
  "finish": z.string().nullable().optional(),
  "systemVariant": z.string().nullable().optional(),
}).strict();

export const setAllowanceSourceSchema = z.object({
  "document": z.string().nullable(),
  "page": z.number().int().min(1).nullable(),
  "figure_or_table": z.string().nullable(),
  "fileHash": z.string().nullable(),
}).strict();

export const setAllowanceProvenanceSchema = z.object({
  "status": z.enum(["verified", "from_catalog", "needs_review", "missing"]),
  "source": setAllowanceSourceSchema,
  "enteredBy": z.string().nullable(),
  "enteredAt": z.string().nullable(),
  "overrideBy": z.string().nullable().optional(),
  "note": z.string(),
}).strict();

export const setSystemAllowanceEntrySchema = z.object({
  "id": z.string().min(1).optional(),
  "slotId": z.string().min(1),
  "side": setAllowanceSideSchema.optional(),
  "value": setValueSpecSchema.nullable(),
  "applicability": setApplicabilityConditionSchema,
  "provenance": setAllowanceProvenanceSchema,
}).strict();

export const setRoundingModeSchema = z.enum(["nearest", "up", "down"]);

export const setRoundingRuleItemSchema = z.object({
  "step": z.number().finite().gt(0).nullable(),
  "mode": setRoundingModeSchema.nullable(),
  "unit": z.enum(["mm", "deg"]),
  "source": setAllowanceSourceSchema,
  "note": z.string(),
}).strict();

export const setRoundingConfigSchema = z.object({
  "cutLength": setRoundingRuleItemSchema,
  "cutAngle_deg": setRoundingRuleItemSchema,
  "glassSize": setRoundingRuleItemSchema,
}).strict();

export const systemAllowanceSetSchema = z.object({
  "schemaVersion": z.number().int().min(1),
  "systemId": z.string().min(1),
  "systemName": z.string().min(1),
  "isFixture": z.boolean(),
  "fixtureWarning": z.string().nullable().optional(),
  "profileMaxWidthHint_mm": z.number().finite().gt(0).nullable().optional(),
  "rounding": setRoundingConfigSchema,
  "entries": z.array(setSystemAllowanceEntrySchema),
  "meta": z.object({
  "migratedFrom": z.number().int().nullable().optional(),
  "migratedAt": z.string().nullable().optional(),
}).strict().optional(),
}).strict();

export const stackAllowanceSideSchema = z.enum(["top", "bottom", "left", "right", "hinge_side", "lock_side", "all"]);

export const stackToleranceSpecSchema = z.union([z.object({
  "minus": z.number().finite().min(0),
  "plus": z.number().finite().min(0),
}).strict(), z.object({
  "min": z.number().finite(),
  "max": z.number().finite(),
}).strict()]);

export const stackStackUpTermSchema = z.union([z.object({
  "kind": z.literal("slot"),
  "label": z.string().optional(),
  "slotId": z.string().min(1),
  "side": stackAllowanceSideSchema.optional(),
  "sign": z.union([z.literal(1), z.literal(-1)]),
  "multiplier": z.number().finite().gt(0),
}).strict(), z.object({
  "kind": z.literal("constant"),
  "label": z.string().min(1),
  "nominal": z.number().finite(),
  "tolerance": stackToleranceSpecSchema.nullable(),
  "sign": z.union([z.literal(1), z.literal(-1)]),
  "multiplier": z.number().finite().gt(0),
}).strict()]);

export const allowanceStackUpSchema = z.object({
  "chainId": z.string().min(1),
  "label_cs": z.string().min(1),
  "unit": z.enum(["mm", "deg"]),
  "terms": z.array(stackStackUpTermSchema).min(1),
}).strict();

export const extractAmbiguityReasonSchema = z.enum(["ocr_o_zero", "ocr_l_one", "decimal_comma_normalized", "ambiguous_unit", "ambiguous_term", "tolerance_format_ambiguous", "range_without_nominal", "missing_side_context", "damaged_page_source"]);

export const extractPageQualityStatusSchema = z.enum(["ok", "low_quality", "damaged", "empty"]);

export const extractPageIndexEntrySchema = z.object({
  "page": z.number().int().min(1),
  "charCount": z.number().int().min(0),
  "lineCount": z.number().int().min(0),
  "nonEmptyLineCount": z.number().int().min(0),
  "printableRatio": z.number().finite().min(0).max(1),
  "garbledTokenRatio": z.number().finite().min(0).max(1),
  "qualityScore": z.number().finite().min(0).max(1),
  "status": extractPageQualityStatusSchema,
  "reasons": z.array(z.string().min(1)),
}).strict();

export const extractCatalogTextIndexSchema = z.object({
  "totalPages": z.number().int().min(0),
  "indexedPages": z.number().int().min(0),
  "emptyPages": z.number().int().min(0),
  "damagedPages": z.number().int().min(0),
  "pageCoverageRatio": z.number().finite().min(0).max(1),
  "damagedPageRatio": z.number().finite().min(0).max(1),
  "pages": z.array(extractPageIndexEntrySchema),
}).strict();

export const extractCandidateToleranceSchema = z.union([z.object({
  "minus": z.number().finite().min(0),
  "plus": z.number().finite().min(0),
}).strict(), z.object({
  "min": z.number().finite(),
  "max": z.number().finite(),
}).strict(), z.unknown().nullable()]);

export const extractAllowanceCandidateSchema = z.object({
  "candidateId": z.string().min(1),
  "systemHint": z.string().nullable(),
  "slotIdHint": z.string().nullable(),
  "sideHint": z.string().nullable(),
  "document": z.string().min(1),
  "page": z.number().int().min(1),
  "lineNumber": z.number().int().min(1),
  "rawLine": z.string().min(1),
  "sourceExcerpt": z.string().min(1),
  "rawValueText": z.string(),
  "rawUnitText": z.string().nullable(),
  "normalizedNominal": z.number().finite().nullable(),
  "normalizedUnit": z.string().nullable(),
  "normalizedTolerance": extractCandidateToleranceSchema,
  "parserConfidence": z.enum(["high", "medium", "low"]),
  "ambiguities": z.array(extractAmbiguityReasonSchema),
  "autoApprovalBlocked": z.literal(true),
}).strict();

export const extractUnrecognizedLineSchema = z.object({
  "page": z.number().int().min(1),
  "lineNumber": z.number().int().min(1),
  "rawLine": z.string().min(1),
  "reason": z.string().min(1),
}).strict();

export const extractReviewStatusSchema = z.enum(["pending", "needs_review", "approved", "rejected"]);

export const extractReviewQueueItemSchema = z.object({
  "reviewId": z.string().min(1),
  "candidateId": z.string().min(1),
  "systemId": z.string().min(1),
  "slotId": z.string().nullable(),
  "side": z.string().min(1),
  "reviewStatus": extractReviewStatusSchema,
  "reviewedBy": z.string().nullable(),
  "reviewedAt": z.string().nullable(),
  "decisionNote": z.string(),
  "autoApproved": z.literal(false),
  "sourceDocument": z.string().min(1),
  "sourcePage": z.number().int().min(1),
  "sourceExcerpt": z.string().min(1),
}).strict();

export const catalogAllowanceExtractionBundleSchema = z.object({
  "schemaVersion": z.number().int().min(1),
  "documentId": z.string().min(1),
  "sourceFile": z.string().min(1),
  "fileHash": z.string().min(1),
  "textIndex": extractCatalogTextIndexSchema,
  "candidates": z.array(extractAllowanceCandidateSchema),
  "unrecognizedLines": z.array(extractUnrecognizedLineSchema),
  "reviewQueue": z.array(extractReviewQueueItemSchema),
}).strict();

// Typy odvozené výhradně přes z.infer ze schémat výše:
export type AllowanceValidationCode = z.infer<typeof allowanceValidationIssueSchema>['code'];
export type AllowanceValidationIssue = z.infer<typeof allowanceValidationIssueSchema>;
export type AllowanceSlotKind = z.infer<typeof slotSlotKindSchema>;
export type AllowanceUnit = z.infer<typeof slotSlotUnitSchema>;
export type AllowanceAxis = z.infer<typeof slotSlotAxisSchema>;
export type AllowanceSide = z.infer<typeof slotSlotSideSchema>;
export type AllowanceOutputTarget = z.infer<typeof slotOutputTargetSchema>;
export type AllowanceSlot = z.infer<typeof slotAllowanceSlotSchema>;
export type AllowanceSlotBundle = z.infer<typeof slotAllowanceSlotBundleSchema>;
export type AllowanceSlotCatalogFile = z.infer<typeof allowanceSlotCatalogFileSchema>;
export type AllowanceToleranceSpec = z.infer<typeof setToleranceSpecSchema>;
export type AllowanceValueSpec = z.infer<typeof setValueSpecSchema>;
export type AllowanceNumericRange = z.infer<typeof setNumericRangeSchema>;
export type AllowanceApplicability = z.infer<typeof setApplicabilityConditionSchema>;
export type AllowanceSource = z.infer<typeof setAllowanceSourceSchema>;
export type AllowanceProvenanceStatus = z.infer<typeof setAllowanceProvenanceSchema>['status'];
export type AllowanceProvenance = z.infer<typeof setAllowanceProvenanceSchema>;
export type SystemAllowanceEntry = z.infer<typeof setSystemAllowanceEntrySchema>;
export type RoundingMode = z.infer<typeof setRoundingModeSchema>;
export type RoundingRuleItem = z.infer<typeof setRoundingRuleItemSchema>;
export type RoundingConfig = z.infer<typeof setRoundingConfigSchema>;
export type SystemAllowanceSet = z.infer<typeof systemAllowanceSetSchema>;
export type StackUpTerm = z.infer<typeof stackStackUpTermSchema>;
export type AllowanceStackUpChain = z.infer<typeof allowanceStackUpSchema>;
export type CatalogAmbiguityReason = z.infer<typeof extractAmbiguityReasonSchema>;
export type CatalogPageQualityStatus = z.infer<typeof extractPageQualityStatusSchema>;
export type CatalogPageIndexEntry = z.infer<typeof extractPageIndexEntrySchema>;
export type CatalogTextIndex = z.infer<typeof extractCatalogTextIndexSchema>;
export type AllowanceCandidate = z.infer<typeof extractAllowanceCandidateSchema>;
export type UnrecognizedCatalogLine = z.infer<typeof extractUnrecognizedLineSchema>;
export type AllowanceReviewStatus = z.infer<typeof extractReviewStatusSchema>;
export type AllowanceReviewQueueItem = z.infer<typeof extractReviewQueueItemSchema>;
export type CatalogAllowanceExtractionBundle = z.infer<typeof catalogAllowanceExtractionBundleSchema>;
