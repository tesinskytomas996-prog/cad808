import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateAllowanceCompletenessReport } from '../../../scripts/allowanceCompletenessReport';
import { validateSystemDefinition } from '../configurator/systemValidator';
import { validateMultimodalSystem } from './systemMatrixValidator';
import {
  loadFamilyCatalogFromDir,
  loadFixtureMultimodalSystemFromFiles,
  loadProductionMultimodalSystems,
} from './systemsFsLoader';

const FIXTURES_DIR = path.resolve(process.cwd(), 'tests/fixtures/systems');

describe('systems/krok17b-partA', () => {
  it('loads all 7 system family definitions and reports E_FAMILY_UNKNOWN for unknown family', () => {
    const famRes = loadFamilyCatalogFromDir();
    expect(famRes.ok).toBe(true);
    expect(famRes.issues).toEqual([]);

    const expectedFamilies = [
      'window_fixed',
      'window_turn_tilt',
      'balcony_door',
      'door_hinged',
      'sliding',
      'lift_slide',
      'folding',
    ];
    for (const fid of expectedFamilies) {
      expect(famRes.catalog.familiesById[fid]).toBeDefined();
    }

    const loadedFixed = loadFixtureMultimodalSystemFromFiles(
      path.join(FIXTURES_DIR, 'test_window_system.yaml'),
      path.join(FIXTURES_DIR, 'test_window_allowances.yaml'),
    );
    expect(loadedFixed.system).not.toBeNull();
    if (!loadedFixed.system) return;

    const unknownFamSys = {
      ...loadedFixed.system,
      family: 'non_existent_family',
    };
    const report = validateMultimodalSystem(unknownFamSys, {
      familyCatalog: famRes.catalog,
    });
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === 'E_FAMILY_UNKNOWN')).toBe(true);
  });

  it('validates sliding family roles, joints, and slots distinctly from window_turn_tilt', () => {
    const famRes = loadFamilyCatalogFromDir();
    const slidingLoaded = loadFixtureMultimodalSystemFromFiles(
      path.join(FIXTURES_DIR, 'test_sliding_system.yaml'),
      path.join(FIXTURES_DIR, 'test_sliding_allowances.yaml'),
    );
    expect(slidingLoaded.system).not.toBeNull();
    expect(slidingLoaded.allowanceSet).not.toBeNull();
    expect(slidingLoaded.report).not.toBeNull();
    if (!slidingLoaded.system || !slidingLoaded.report) return;

    expect(slidingLoaded.report.missingRoles).toEqual([]);
    expect(slidingLoaded.report.missingJointKinds).toEqual([]);
    expect(slidingLoaded.report.missingRequiredSlots).toEqual([]);
    expect(slidingLoaded.report.outputs.hardware_prep.ready).toBe(false);

    // Odebrání role guide_rail musí hlásit chybějící roli rodiny sliding
    const withoutRail = {
      ...slidingLoaded.system,
      profileRoles: {
        ...slidingLoaded.system.profileRoles,
        guide_rail: undefined,
      },
    };
    const degradedReport = validateMultimodalSystem(withoutRail, {
      familyCatalog: famRes.catalog,
    });
    expect(degradedReport.missingRoles).toContain('guide_rail');
    expect(degradedReport.issues.some((i) => i.code === 'E_SYSTEM_DATA_MISSING')).toBe(true);
  });

  it('validates door_hinged family threshold role, tee joint, and side-specific door slots', () => {
    const doorLoaded = loadFixtureMultimodalSystemFromFiles(
      path.join(FIXTURES_DIR, 'test_door_system.yaml'),
      path.join(FIXTURES_DIR, 'test_door_allowances.yaml'),
    );
    expect(doorLoaded.system).not.toBeNull();
    expect(doorLoaded.report).not.toBeNull();
    if (!doorLoaded.report) return;

    expect(doorLoaded.report.missingRoles).toEqual([]);
    expect(doorLoaded.report.missingJointKinds).toEqual([]);
    expect(doorLoaded.report.missingRequiredSlots).toEqual([]);
    expect(doorLoaded.report.familyId).toBe('door_hinged');
  });

  it('verifies all pilot production systems remain unverified templates and rejects fixtures in prod directory', () => {
    const prod = loadProductionMultimodalSystems();
    expect(prod.familyCatalogResult.ok).toBe(true);
    expect(prod.systems.length).toBe(7);

    const cor2000 = prod.systemsById.cor2000;
    expect(cor2000?.system?.family).toBe('window_turn_tilt');
    expect(cor2000?.report?.approximate).toBe(true);

    if (cor2000?.system) {
      const fixedReport = validateMultimodalSystem(
        {
          ...cor2000.system,
          family: 'window_fixed',
        },
        {
          familyCatalog: prod.familyCatalogResult.catalog,
          slotCatalog: prod.slotCatalog,
          allowanceSet: cor2000.allowanceSet,
        },
      );
      expect(fixedReport.missingRoles).not.toContain('sash');
      expect(fixedReport.missingRequiredSlots).not.toContain('sash.clearance');
    }

    const report = generateAllowanceCompletenessReport();
    expect(report.rows.length).toBe(7);
    for (const row of report.rows) {
      expect(row.filledOrVerifiedSlotsCount).toBe(0);
      expect(row.approximate).toBe(true);
      expect(row.readyForExactCuts).toBe(false);
    }

    // Zákaz fixtury v produkčním adresáři systémů
    const tempProdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortizo-sys-prod-'));
    try {
      const sub = path.join(tempProdDir, 'test_fixture');
      fs.mkdirSync(sub, { recursive: true });
      fs.copyFileSync(path.join(FIXTURES_DIR, 'test_window_system.yaml'), path.join(sub, 'system.yaml'));
      fs.copyFileSync(
        path.join(FIXTURES_DIR, 'test_window_allowances.yaml'),
        path.join(sub, 'allowances.yaml'),
      );
      const badProd = loadProductionMultimodalSystems({ systemsDir: tempProdDir });
      expect(badProd.directoryIssues.some((i) => i.code === 'E_TEST_SYSTEM_IN_PROD')).toBe(true);
    } finally {
      fs.rmSync(tempProdDir, { recursive: true, force: true });
    }

    // Kontrola, že základní validátor také hlásí chybějící údaje u cor70evo
    const cor70 = prod.systemsById.cor70evo?.system;
    expect(cor70).toBeDefined();
    if (cor70) {
      const baseRes = validateSystemDefinition(cor70);
      expect(baseRes.hasMissingSystemData).toBe(true);
      expect(baseRes.approximate).toBe(true);
    }
  });
});
