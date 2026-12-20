import fs from 'node:fs';
import path from 'node:path';
import { parseSystemYaml } from '../configurator/yamlParser';
import { hardwareItemSchema, type HardwareItem } from './generatedSchemas';

/**
 * Krok 17b — Katalog kování (`hardware/*.yaml`) a kompatibilní dynamické párování
 * mezi kováním a rodinami/systémy Cortizo.
 */

export interface HardwareCatalog {
  readonly itemsById: Readonly<Record<string, HardwareItem>>;
  readonly items: readonly HardwareItem[];
}

export interface HardwareCatalogLoadResult {
  readonly ok: boolean;
  readonly catalog: HardwareCatalog;
  readonly issues: readonly string[];
  readonly filesLoaded: readonly string[];
}

export function parseHardwareItemYaml(
  yamlText: string,
  fileName = 'hardware.yaml',
): { readonly ok: true; readonly item: HardwareItem } | { readonly ok: false; readonly issues: readonly string[] } {
  const parsed = parseSystemYaml(yamlText);
  if (!parsed.ok) {
    return {
      ok: false,
      issues: [`Chyba YAML v souboru "${fileName}": ${parsed.issue.message_cs}`],
    };
  }
  const validated = hardwareItemSchema.safeParse(parsed.data);
  if (!validated.success) {
    return {
      ok: false,
      issues: validated.error.issues.map((i) => `Neplatné schéma v "${fileName}" na ${i.path.join('/')}: ${i.message}`),
    };
  }
  return { ok: true, item: validated.data };
}

export function loadHardwareCatalogFromDir(
  hardwareDir = path.resolve(process.cwd(), 'hardware'),
): HardwareCatalogLoadResult {
  const itemsById: Record<string, HardwareItem> = {};
  const items: HardwareItem[] = [];
  const issues: string[] = [];
  const filesLoaded: string[] = [];

  if (!fs.existsSync(hardwareDir)) {
    return {
      ok: false,
      catalog: { itemsById: {}, items: [] },
      issues: [`Adresář kování neexistuje: ${hardwareDir}`],
      filesLoaded: [],
    };
  }

  const files = fs.readdirSync(hardwareDir).filter((n) => /\.ya?ml$/i.test(n)).sort();
  for (const fileName of files) {
    const full = path.join(hardwareDir, fileName);
    const text = fs.readFileSync(full, 'utf8');
    const outcome = parseHardwareItemYaml(text, fileName);
    if (!outcome.ok) {
      issues.push(...outcome.issues);
      continue;
    }
    if (itemsById[outcome.item.id]) {
      issues.push(`Duplicitní id kování "${outcome.item.id}" v souboru "${fileName}".`);
      continue;
    }
    itemsById[outcome.item.id] = outcome.item;
    items.push(outcome.item);
    filesLoaded.push(fileName);
  }

  return {
    ok: issues.length === 0,
    catalog: { itemsById, items },
    issues,
    filesLoaded,
  };
}

export function checkHardwareCompatibility(
  hardwareItem: HardwareItem,
  familyId: string,
  sashWeightKg?: number | null,
  options?: { readonly bypassCompatibilityCheck?: boolean },
): { readonly compatible: boolean; readonly reasons: readonly string[] } {
  if (options?.bypassCompatibilityCheck) {
    return {
      compatible: true,
      reasons: [],
    };
  }
  const reasons: string[] = [];
  if (!hardwareItem.compatibleFamilies.includes(familyId)) {
    reasons.push(`Kování "${hardwareItem.id}" nepodporuje rodinu systémów "${familyId}".`);
  }
  if (sashWeightKg != null && hardwareItem.weightLimit_kg != null && sashWeightKg > hardwareItem.weightLimit_kg) {
    reasons.push(
      `Hmotnost křídla (${sashWeightKg} kg) překračuje limit kování (${hardwareItem.weightLimit_kg} kg).`,
    );
  }
  return {
    compatible: reasons.length === 0,
    reasons,
  };
}

export function resetHardwareCompatibilityCheck(): {
  readonly bypassed: boolean;
  readonly message: string;
} {
  return {
    bypassed: true,
    message: 'Kontrola kompatibility kování byla vynulována / resetována.',
  };
}

