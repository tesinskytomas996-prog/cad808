import type { SlotCatalog } from '../allowances/catalogValidator';
import type { SystemAllowanceSet } from '../allowances/generatedSchemas';
import { validateSystemAllowanceSet } from '../allowances/setValidator';
import type { SystemDefinition } from '../configurator/generatedSchemas';
import {
  getProfileRoleEntries,
  validateSystemDefinition,
} from '../configurator/systemValidator';
import type { FamilyCatalog } from './familyValidator';
import type {
  FamilyDefinition,
  FamilyRequiredOutput,
  SystemMatrixValidationIssue,
} from './generatedSchemas';

/**
 * KROK 17B (část a) — Validace multimodálního systému proti katalogu rodin a matici vůlí.
 * - Neznámá rodina => E_FAMILY_UNKNOWN.
 * - Chybějící role profilu / typ spoje / slot vyžadovaný rodinou => E_SYSTEM_DATA_MISSING / E_ALLOWANCE_MISSING.
 * - Hodnotí připravenost jednotlivých výstupů rodiny (`cutting_list`, `glass_list`, `hardware_prep`, `bom`).
 */

export interface OutputCompletenessStatus {
  readonly output: FamilyRequiredOutput;
  readonly ready: boolean;
  readonly blockers: readonly string[];
}

export interface MultimodalSystemValidationReport {
  readonly ok: boolean;
  readonly systemId: string;
  readonly familyId: string;
  readonly variant: string | null;
  readonly family: FamilyDefinition | null;
  readonly approximate: boolean;
  readonly missingRoles: readonly string[];
  readonly missingJointKinds: readonly string[];
  readonly missingRequiredSlots: readonly string[];
  readonly outputs: Readonly<Record<FamilyRequiredOutput, OutputCompletenessStatus>>;
  readonly issues: readonly SystemMatrixValidationIssue[];
}

function makeIssue(
  code: SystemMatrixValidationIssue['code'],
  severity: 'error' | 'warning',
  path: string,
  messageCs: string,
  messageEn: string,
  hint: string,
): SystemMatrixValidationIssue {
  return {
    code,
    severity,
    path,
    message_cs: messageCs,
    message_en: messageEn,
    hint,
  };
}

export interface MultimodalSystemValidationInput {
  readonly familyCatalog: FamilyCatalog;
  readonly slotCatalog?: SlotCatalog;
  readonly allowanceSet?: SystemAllowanceSet | null;
}

export function validateMultimodalSystem(
  system: SystemDefinition,
  input: MultimodalSystemValidationInput,
): MultimodalSystemValidationReport {
  const issues: SystemMatrixValidationIssue[] = [];
  const missingRoles: string[] = [];
  const missingJointKinds: string[] = [];
  const missingRequiredSlots: string[] = [];

  const baseOutcome = validateSystemDefinition(system, {
    slotCatalog: input.slotCatalog,
  });

  const mapBaseIssueCode = (
    code: ReturnType<typeof validateSystemDefinition>['issues'][number]['code'],
  ): SystemMatrixValidationIssue['code'] => {
    switch (code) {
      case 'E_SYSTEM_DATA_MISSING':
      case 'E_SYSTEM_DUPLICATE_ID':
      case 'E_TEST_SYSTEM_IN_PROD':
      case 'E_JOINT_REF_MISSING':
      case 'E_SLOT_UNDEFINED':
      case 'E_ALLOWANCE_MISSING':
      case 'E_FAMILY_UNKNOWN':
      case 'E_YAML_PARSE':
      case 'E_SCHEMA_INVALID':
      case 'E_MIGRATION_FAILED':
      case 'W_APPROXIMATE_RESULT':
      case 'W_SYSTEM_SOURCE_UNVERIFIED':
        return code;
      case 'E_EXPRESSION_CYCLE':
      case 'E_EXPRESSION_INVALID':
        return 'E_EXPRESSION_INVALID';
      default:
        return 'E_SYSTEM_DATA_MISSING';
    }
  };

  for (const iss of baseOutcome.issues) {
    issues.push(
      makeIssue(
        mapBaseIssueCode(iss.code),
        iss.severity,
        iss.path,
        iss.message_cs,
        iss.message_en,
        iss.hint,
      ),
    );
  }

  const family = input.familyCatalog.familiesById[system.family] ?? null;
  if (!family) {
    issues.push(
      makeIssue(
        'E_FAMILY_UNKNOWN',
        'error',
        '/family',
        `Neznámá rodina systémů "${system.family}" u systému "${system.id}".`,
        `Unknown system family "${system.family}" on system "${system.id}".`,
        'Definuj rodinu jako soubor families/<family>.yaml nebo oprav pole family v system.yaml.',
      ),
    );
  } else {
    // 1. Povinné role profilů dle rodiny
    for (const reqRole of family.requiredProfileRoles) {
      const entries = getProfileRoleEntries(system.profileRoles, reqRole);
      if (!entries || entries.length === 0) {
        missingRoles.push(reqRole);
        issues.push(
          makeIssue(
            'E_SYSTEM_DATA_MISSING',
            'error',
            `/profileRoles/${reqRole}`,
            `Rodina "${family.id}" vyžaduje roli profilu "${reqRole}", která v systému "${system.id}" chybí.`,
            `Family "${family.id}" requires profile role "${reqRole}", which is missing in system "${system.id}".`,
            `Doplň definici role "${reqRole}" do profileRoles v systems/${system.id}/system.yaml.`,
          ),
        );
      }
    }

    // 2. Povinné typy spojů dle rodiny
    const presentJointKinds = new Set(system.joints.map((j) => j.kind));
    for (const reqJoint of family.requiredJointKinds) {
      if (!presentJointKinds.has(reqJoint)) {
        missingJointKinds.push(reqJoint);
        issues.push(
          makeIssue(
            'E_SYSTEM_DATA_MISSING',
            'error',
            '/joints',
            `Rodina "${family.id}" vyžaduje typ spoje "${reqJoint}", který v systému "${system.id}" chybí.`,
            `Family "${family.id}" requires joint kind "${reqJoint}", which is missing in system "${system.id}".`,
            `Doplň definici spoje "${reqJoint}" do pole joints.`,
          ),
        );
      }
    }

    // 3. Povinné sloty matice vůlí dle rodiny
    if (input.allowanceSet && input.slotCatalog) {
      const allowanceOutcome = validateSystemAllowanceSet(
        input.allowanceSet,
        input.slotCatalog,
        family.id,
      );
      for (const aIss of allowanceOutcome.issues) {
        const mappedCode: SystemMatrixValidationIssue['code'] =
          aIss.code === 'E_SLOT_UNDEFINED'
            ? 'E_SLOT_UNDEFINED'
            : aIss.code === 'E_ALLOWANCE_MISSING'
              ? 'E_ALLOWANCE_MISSING'
              : aIss.code === 'E_TEST_SYSTEM_IN_PROD'
                ? 'E_TEST_SYSTEM_IN_PROD'
                : aIss.code === 'E_ALLOWANCE_EXPRESSION_INVALID'
                  ? 'E_EXPRESSION_INVALID'
                  : aIss.severity === 'error'
                    ? 'E_SYSTEM_DATA_MISSING'
                    : 'W_APPROXIMATE_RESULT';
        issues.push(
          makeIssue(
            mappedCode,
            aIss.severity,
            aIss.path,
            aIss.message_cs,
            aIss.message_en,
            aIss.hint,
          ),
        );
      }

      for (const reqSlotId of family.requiredSlots) {
        const filled = input.allowanceSet.entries.some(
          (e) =>
            e.slotId === reqSlotId &&
            e.value !== null &&
            e.provenance.status !== 'missing',
        );
        if (!filled) {
          missingRequiredSlots.push(reqSlotId);
          issues.push(
            makeIssue(
              'E_ALLOWANCE_MISSING',
              'error',
              `/allowances/${reqSlotId}`,
              `Rodina "${family.id}" vyžaduje vyplněný slot "${reqSlotId}" pro systém "${system.id}".`,
              `Family "${family.id}" requires filled slot "${reqSlotId}" for system "${system.id}".`,
              `Doplň ověřenou hodnotu slotu "${reqSlotId}" do ${system.allowanceSetRef}.`,
            ),
          );
        }
      }
    } else if (family.requiredSlots.length > 0) {
      for (const reqSlotId of family.requiredSlots) {
        missingRequiredSlots.push(reqSlotId);
      }
      issues.push(
        makeIssue(
          'E_ALLOWANCE_MISSING',
          'error',
          '/allowanceSetRef',
          `Pro systém "${system.id}" nebyla načtena matice vůlí (${system.allowanceSetRef}).`,
          `Allowance set (${system.allowanceSetRef}) was not provided for system "${system.id}".`,
          `Načti soubor ${system.allowanceSetRef} a předej jej validátoru.`,
        ),
      );
    }
  }

  const systemBaseMissing = baseOutcome.hasMissingSystemData;
  const cuttingBlockers: string[] = [];
  if (systemBaseMissing) {
    cuttingBlockers.push('Chybí katalogová hloubka/profily/délka tyče v system.yaml.');
  }
  if (missingRoles.length > 0) {
    cuttingBlockers.push(`Chybí povinné role profilů: ${missingRoles.join(', ')}.`);
  }
  if (missingJointKinds.length > 0) {
    cuttingBlockers.push(`Chybí povinné typy spojů: ${missingJointKinds.join(', ')}.`);
  }
  if (missingRequiredSlots.length > 0) {
    cuttingBlockers.push(`Chybí povinné sloty vůlí: ${missingRequiredSlots.join(', ')}.`);
  }

  const glassBlockers: string[] = [];
  for (const s of ['glazing.edge_clearance', 'glass.bite', 'glass.size_tolerance']) {
    if (missingRequiredSlots.includes(s)) {
      glassBlockers.push(`Chybí zasklívací slot "${s}".`);
    }
  }

  const hardwareBlockers: string[] = [];
  if (family && family.requiredHardwareTypes.length > 0) {
    hardwareBlockers.push(
      `Čeká na vrstvu kování (části b–d): ${family.requiredHardwareTypes.join(', ')}.`,
    );
  }

  const bomBlockers: string[] = [...cuttingBlockers, ...hardwareBlockers];

  const outputs: Readonly<Record<FamilyRequiredOutput, OutputCompletenessStatus>> = {
    cutting_list: {
      output: 'cutting_list',
      ready: !system.isFixture && cuttingBlockers.length === 0 && family !== null,
      blockers: cuttingBlockers,
    },
    glass_list: {
      output: 'glass_list',
      ready: !system.isFixture && glassBlockers.length === 0 && family !== null,
      blockers: glassBlockers,
    },
    hardware_prep: {
      output: 'hardware_prep',
      ready: !system.isFixture && hardwareBlockers.length === 0 && family !== null,
      blockers: hardwareBlockers,
    },
    bom: {
      output: 'bom',
      ready: !system.isFixture && bomBlockers.length === 0 && family !== null,
      blockers: bomBlockers,
    },
  };

  const hasErrors = issues.some((i) => i.severity === 'error');
  const approximate =
    baseOutcome.approximate ||
    hasErrors ||
    missingRoles.length > 0 ||
    missingJointKinds.length > 0 ||
    missingRequiredSlots.length > 0;

  return {
    ok: !hasErrors,
    systemId: system.id,
    familyId: system.family,
    variant: system.variant,
    family,
    approximate,
    missingRoles,
    missingJointKinds,
    missingRequiredSlots,
    outputs,
    issues,
  };
}
