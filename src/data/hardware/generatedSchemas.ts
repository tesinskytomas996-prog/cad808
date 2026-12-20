/* eslint-disable */
// AUTOMATICKY GENEROVÁNO pro Krok 17b — Hardware library schema.
import { z } from 'zod';

export const hardwareItemSchema = z.object({
  "schemaVersion": z.number().int().min(1),
  "id": z.string().min(1).regex(new RegExp("^[a-z0-9_]+$")),
  "name_cs": z.string().min(1),
  "name_en": z.string().min(1),
  "kind": z.enum([
    "tilt_turn_gear",
    "hinge",
    "handle",
    "striker",
    "roller_carriage",
    "sliding_lock",
    "sliding_handle",
    "anti_lift_block",
    "door_lock",
    "cylinder",
    "door_hinge",
    "door_handle",
    "striker_plate",
    "other"
  ]),
  "compatibleFamilies": z.array(z.string().min(1)).min(1),
  "weightLimit_kg": z.number().finite().gt(0).nullable().optional(),
  "dimensions_mm": z.object({
    "width": z.number().finite().gt(0),
    "height": z.number().finite().gt(0).nullable().optional(),
    "depth": z.number().finite().gt(0).nullable().optional(),
    "length": z.number().finite().gt(0),
  }).strict(),
  "machiningOps": z.array(z.object({
    "operation": z.string().min(1),
    "diameter_mm": z.number().finite().gt(0).nullable().optional(),
    "width_mm": z.number().finite().gt(0).nullable().optional(),
    "length_mm": z.number().finite().gt(0).nullable().optional(),
    "depth_mm": z.number().finite().gt(0),
    "position_from_bottom_mm": z.number().finite().min(0).nullable().optional(),
  }).strict()),
  "source": z.object({
    "document": z.string().nullable(),
    "pages": z.array(z.number().int().min(1)),
    "hash": z.string().nullable(),
  }).strict(),
}).strict();

export type HardwareItem = z.infer<typeof hardwareItemSchema>;
export type HardwareKind = HardwareItem['kind'];
