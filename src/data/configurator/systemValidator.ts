import { computeSourceHash } from '../adapters/profileSource';
import type { SlotCatalog } from '../allowances/catalogValidator';
import { validateExpressionsAgainstSlotCatalog } from '../allowances/catalogValidator';
import { parseExpression } from '../expressions';
import {
  type ConfiguratorValidationIssue,
  type RoleProfileEntry,
  type SystemDefinition,
} from './generatedSchemas';
import { migrateSystemDefinitionToLatest } from './migrations';
import { parseSystemYaml } from './yamlParser';

/**
 * KROK 17 + 17B (část a) — Validátor multimodální definice systému Cortizo.
 * - Nikdy nedoplňuje chybějící číselné hodnoty katalogu z paměti.
 * - Každé `null` katalogové pole hlásí jako `E_SYSTEM_DATA_MISSING` s JSON Pointer cestou.
 * - Vůle a tolerance jsou napojeny přes `allowanceSetRef` na matici vůlí (`src/data/allowances`).
 * - Označuje systém s chybějícími údaji jako `approximate: true` / `hasMissingSystemData: true`.
 */

export interface SystemValidationOutcome {
  readonly ok: boolean;
  readonly validSchema: boolean;
  readonly system: SystemDefinition | null;
  readonly approximate: boolean;
  readonly hasMissingSystemData: boolean;
  readonly missingFieldPaths: readonly string[];
  readonly systemHash: string | null;
  readonly issues: readonly ConfiguratorValidationIssue[];
}

export interface SystemValidationOptions {
  readonly slotCatalog?: SlotCatalog;
}

function makeIssue(
  code: ConfiguratorValidationIssue['code'],
  severity: 'error' | 'warning',
  path: string,
  messageCs: string,
  messageEn: string,
  hint: string,
): ConfiguratorValidationIssue {
  return {
    code,
    severity,
    path,
    message_cs: messageCs,
    message_en: messageEn,
    hint,
  };
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
}

export function computeSystemDefinitionHash(system: SystemDefinition): string {
  return computeSourceHash(canonicalStringify(system));
}

export function getProfileRoleEntries(
  profileRoles: SystemDefinition['profileRoles'],
  roleName: string,
): readonly RoleProfileEntry[] | undefined {
  switch (roleName) {
    case 'frame':
      return profileRoles.frame;
    case 'sash':
      return profileRoles.sash;
    case 'mullion':
      return profileRoles.mullion;
    case 'transom':
      return profileRoles.transom;
    case 'glazing_bead':
      return profileRoles.glazing_bead;
    case 'adapter':
      return profileRoles.adapter;
    case 'threshold':
      return profileRoles.threshold;
    case 'sill':
      return profileRoles.sill;
    case 'coupling':
      return profileRoles.coupling;
    case 'rail':
      return profileRoles.rail;
    case 'guide_rail':
      return profileRoles.guide_rail;
    case 'top_rail':
      return profileRoles.top_rail;
    case 'bottom_rail':
      return profileRoles.bottom_rail;
    case 'interlock':
      return profileRoles.interlock;
    case 'stop':
      return profileRoles.stop;
    case 'brush_seal':
      return profileRoles.brush_seal;
    case 'meeting_stile':
      return profileRoles.meeting_stile;
    default:
      return undefined;
  }
}

export function validateSystemDefinition(
  system: SystemDefinition,
  options: SystemValidationOptions = {},
): SystemValidationOutcome {
  const issues: ConfiguratorValidationIssue[] = [];
  const missingFieldPaths: string[] = [];

  const recordMissing = (path: string, labelCs: string, labelEn: string): void => {
    missingFieldPaths.push(path);
    issues.push(
      makeIssue(
        'E_SYSTEM_DATA_MISSING',
        'error',
        path,
        `Chybí katalogový údaj systému "${system.name}": ${labelCs}. Hodnota je null a systém je označen jako přibližný.`,
        `Missing catalog datum for "${system.name}": ${labelEn}. Field is null; result stays approximate.`,
        'Doplň ověřenou hodnotu z originálního katalogu Cortizo včetně odkazu na dokument a stranu.',
      ),
    );
  };

  if (!system.isFixture && !system.source.document) {
    recordMissing('/source/document', 'zdrojový katalogový dokument', 'source catalog document');
  }

  if (system.frameDepth_mm === null) {
    recordMissing('/frameDepth_mm', 'stavební hloubka rámu frameDepth_mm [mm]', 'frame depth frameDepth_mm [mm]');
  }
  if (system.sashDepth_mm === null) {
    recordMissing('/sashDepth_mm', 'stavební hloubka křídla sashDepth_mm [mm]', 'sash depth sashDepth_mm [mm]');
  }

  if (system.stockLength_mm.value === null) {
    recordMissing('/stockLength_mm/value', 'délka skladové tyče stockLength_mm [mm]', 'stock bar length stockLength_mm [mm]');
  } else if (!system.isFixture && !system.stockLength_mm.source.document) {
    issues.push(
      makeIssue(
        'W_SYSTEM_SOURCE_UNVERIFIED',
        'warning',
        '/stockLength_mm/source/document',
        `Hodnota stockLength_mm (${system.stockLength_mm.value} mm) nemá uveden zdrojový katalog/dokument.`,
        `stockLength_mm (${system.stockLength_mm.value} mm) lacks a source document reference.`,
        'Doplň název dokumentu a číslo strany do source.',
      ),
    );
  }

  if (system.sawKerf_mm.value === null) {
    recordMissing('/sawKerf_mm/value', 'šířka řezu pily sawKerf_mm [mm]', 'saw blade kerf sawKerf_mm [mm]');
  }

  for (const [key, val] of Object.entries(system.constraints)) {
    if (val === null) {
      recordMissing(`/constraints/${key}`, `katalogový limit ${key}`, `constraint ${key}`);
    }
  }

  const definedRoles = Object.entries(system.profileRoles).filter(
    (entry): entry is [string, RoleProfileEntry[]] =>
      Array.isArray(entry[1]) && entry[1].length > 0,
  );
  if (definedRoles.length === 0) {
    recordMissing('/profileRoles', 'mapování rolí na kódy profilů', 'profileRoles mapping');
  } else {
    for (const [role, roleEntries] of definedRoles) {
      for (let idx = 0; idx < roleEntries.length; idx += 1) {
        const item = roleEntries[idx];
        if (!item) continue;
        if (!item.code || item.code.trim() === '') {
          recordMissing(
            `/profileRoles/${role}/${idx}/code`,
            `kód profilu pro roli "${role}"`,
            `profile code for role "${role}"`,
          );
        }
      }
    }
  }

  for (let jIdx = 0; jIdx < system.joints.length; jIdx += 1) {
    const joint = system.joints[jIdx];
    if (!joint) continue;
    const rolesToCheck: readonly string[] =
      joint.kind === 'corner_45'
        ? joint.roles
        : joint.kind === 'tee'
          ? [joint.memberRole, ...joint.targetRoles]
          : [joint.guideRole, joint.interlockRole];

    for (const role of rolesToCheck) {
      const entries = getProfileRoleEntries(system.profileRoles, role);
      if (!entries || entries.length === 0) {
        issues.push(
          makeIssue(
            'E_JOINT_REF_MISSING',
            'error',
            `/joints/${jIdx}`,
            `Spoj "${joint.id}" se odkazuje na roli "${role}", která není definována v profileRoles systému "${system.id}".`,
            `Joint "${joint.id}" references role "${role}" missing in profileRoles of system "${system.id}".`,
            `Doplň definici role "${role}" do profileRoles nebo oprav definici spoje.`,
          ),
        );
      }
    }
  }

  if (options.slotCatalog) {
    const slotIssues = validateExpressionsAgainstSlotCatalog(
      system.expressions,
      options.slotCatalog,
    );
    for (const sIss of slotIssues) {
      const mappedCode: ConfiguratorValidationIssue['code'] =
        sIss.code === 'E_SLOT_UNDEFINED' ? 'E_SLOT_UNDEFINED' : 'E_EXPRESSION_INVALID';
      issues.push(
        makeIssue(
          mappedCode,
          sIss.severity,
          sIss.path,
          sIss.message_cs,
          sIss.message_en,
          sIss.hint,
        ),
      );
    }
  } else {
    for (const [exprName, exprText] of Object.entries(system.expressions)) {
      try {
        parseExpression(exprText);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'neplatná syntaxe výrazu';
        issues.push(
          makeIssue(
            'E_EXPRESSION_INVALID',
            'error',
            `/expressions/${exprName}`,
            `Neplatný výraz "${exprName}": ${msg}`,
            `Invalid expression "${exprName}": ${msg}`,
            'Použij pouze čísla, názvy proměnných, odkazy {slot.id}, operátory + - * / ^ a funkce min/max/abs.',
          ),
        );
      }
    }
  }

  const hasMissingSystemData = missingFieldPaths.length > 0;
  const approximate = hasMissingSystemData || system.catalogStatus !== 'verified';
  if (hasMissingSystemData) {
    issues.push(
      makeIssue(
        'W_APPROXIMATE_RESULT',
        'warning',
        '/catalogStatus',
        `Systém "${system.name}" nemá kompletní katalogové hodnoty (${missingFieldPaths.length} chybějících polí); výpočet zůstává přibližný.`,
        `System "${system.name}" is missing ${missingFieldPaths.length} catalog values; calculations remain approximate.`,
        'Nahraj PDF katalog Cortizo a doplň hodnoty s čísly stran.',
      ),
    );
  }

  const hasErrors = issues.some((iss) => iss.severity === 'error');
  return {
    ok: !hasErrors,
    validSchema: true,
    system,
    approximate,
    hasMissingSystemData,
    missingFieldPaths,
    systemHash: computeSystemDefinitionHash(system),
    issues,
  };
}

export function loadSystemDefinitionFromYamlText(
  yamlText: string,
  options: SystemValidationOptions = {},
): SystemValidationOutcome {
  const parsedYaml = parseSystemYaml(yamlText);
  if (!parsedYaml.ok) {
    return {
      ok: false,
      validSchema: false,
      system: null,
      approximate: true,
      hasMissingSystemData: true,
      missingFieldPaths: [],
      systemHash: null,
      issues: [parsedYaml.issue],
    };
  }

  const migrated = migrateSystemDefinitionToLatest(parsedYaml.data);
  if (!migrated.ok) {
    return {
      ok: false,
      validSchema: false,
      system: null,
      approximate: true,
      hasMissingSystemData: true,
      missingFieldPaths: [],
      systemHash: null,
      issues: migrated.issues,
    };
  }

  return validateSystemDefinition(migrated.data, options);
}
