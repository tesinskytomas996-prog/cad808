import { describe, expect, it } from 'vitest';
import { formatValidationErrors } from './errors';
import rawBlockWithHole from './examples/blockWithHole.json';
import { loadModelFromJson, validateCadDocument } from './loader';
import { migrateDocumentToLatest } from './migrations';

describe('data/migrations & loader error messages', () => {
  it('loads valid v2 input without migration', () => {
    const result = loadModelFromJson(JSON.stringify(rawBlockWithHole));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.originalVersion).toBe(2);
    expect(result.migrated).toBe(false);
    expect(result.migrationSteps).toEqual([]);
    expect(result.data.schemaVersion).toBe(2);
  });

  it('migrates legacy v1 document to v2 and fills missing defaults', () => {
    const legacyV1 = {
      schemaVersion: 1,
      id: 'stary-blok',
      name: 'Starý blok v1',
      units: 'mm',
      parameters: {
        w: { label: 'Šířka', value: 60, min: 10, max: 120 },
      },
      features: [
        {
          id: 'blok-1',
          name: 'Základní kvádr',
          kind: 'box',
          width: { param: 'w', scale: 1, offset: 0 },
          height: 20,
          depth: 40,
        },
        {
          id: 'cepy-1',
          name: 'Čep',
          kind: 'cylinder',
          radius: 8,
          height: 30,
        },
      ],
    };

    const result = loadModelFromJson(JSON.stringify(legacyV1));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.originalVersion).toBe(1);
    expect(result.migrated).toBe(true);
    expect(result.migrationSteps.length).toBe(1);
    expect(result.migrationSteps[0]?.fromVersion).toBe(1);
    expect(result.migrationSteps[0]?.toVersion).toBe(2);
    expect(result.data.schemaVersion).toBe(2);
    expect(result.data.parameters['w']?.step).toBe(1);
    expect(result.data.parameters['w']?.unit).toBe('mm');

    const box = result.data.features[0];
    expect(box?.kind).toBe('box');
    if (box?.kind === 'box') {
      expect(box.position).toEqual([0, 0, 0]);
      expect(box.rotationDeg).toEqual([0, 0, 0]);
      expect(box.material).toBe('aluminum-brushed');
    }

    const cyl = result.data.features[1];
    expect(cyl?.kind).toBe('cylinder');
    if (cyl?.kind === 'cylinder') {
      expect(cyl.radialSegments).toBe(36);
    }
  });

  it('rejects old v1 document when validated strictly against v2 without migration', () => {
    const legacyV1 = {
      ...rawBlockWithHole,
      schemaVersion: 1,
    };
    const strictResult = validateCadDocument(legacyV1);
    expect(strictResult.ok).toBe(false);
    if (strictResult.ok) return;

    expect(formatValidationErrors(strictResult.errors)).toContain('schemaVersion');
  });

  it('reports readable Czech errors for missing required fields', () => {
    const missingSchema = {
      id: 'bez-verze',
      name: 'Bez verze',
      units: 'mm',
      parameters: {},
      features: [],
    };
    const res1 = loadModelFromJson(JSON.stringify(missingSchema));
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.errors[0]?.path).toBe('schemaVersion');
      expect(res1.errors[0]?.message).toContain('Chybí povinné pole');
    }

    const missingParams = {
      schemaVersion: 2,
      id: 'bez-parametru',
      name: 'Bez parametrů',
      units: 'mm',
      features: [rawBlockWithHole.features[0]],
    };
    const res2 = loadModelFromJson(JSON.stringify(missingParams));
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.errors.some((e) => e.path === 'parameters')).toBe(true);
      expect(res2.errors.some((e) => e.message.includes('parameters'))).toBe(true);
    }
  });

  it('reports readable Czech errors for wrong field types', () => {
    const wrongTypes = {
      schemaVersion: '2',
      id: 123,
      name: 'Špatné typy',
      units: 'mm',
      parameters: [],
      features: [],
    };
    const resVersion = loadModelFromJson(JSON.stringify(wrongTypes));
    expect(resVersion.ok).toBe(false);
    if (!resVersion.ok) {
      expect(resVersion.errors[0]?.path).toBe('schemaVersion');
      expect(resVersion.errors[0]?.message).toContain('celé číslo');
    }

    const wrongDim = {
      schemaVersion: 2,
      id: 'bad-dim',
      name: 'Špatný rozměr',
      units: 'mm',
      parameters: {
        w: { label: 'Šířka', value: 'osmdesát', min: 10, max: 100 },
      },
      features: [
        {
          id: 'b1',
          name: 'Kvádr',
          kind: 'box',
          width: 20,
          height: 20,
          depth: 20,
        },
      ],
    };
    const resDim = loadModelFromJson(JSON.stringify(wrongDim));
    expect(resDim.ok).toBe(false);
    if (!resDim.ok) {
      expect(resDim.errors.some((e) => e.path.includes('parameters.w.value'))).toBe(true);
      expect(resDim.errors.some((e) => e.message.includes('Špatný typ'))).toBe(true);
    }
  });

  it('rejects unsupported old/future schema versions and non-object JSON', () => {
    expect(loadModelFromJson('"jen text"').ok).toBe(false);
    expect(loadModelFromJson('[]').ok).toBe(false);

    const v0 = migrateDocumentToLatest({ ...rawBlockWithHole, schemaVersion: 0 });
    expect(v0.ok).toBe(false);
    if (!v0.ok) {
      expect(v0.errors[0]?.message).toContain('v0');
    }

    const v99 = loadModelFromJson(JSON.stringify({ ...rawBlockWithHole, schemaVersion: 99 }));
    expect(v99.ok).toBe(false);
    if (!v99.ok) {
      expect(v99.errors[0]?.message).toContain('v99');
    }
  });

  it('fails cleanly when a v1 document contains unknown parameter references', () => {
    const brokenV1 = {
      schemaVersion: 1,
      id: 'broken-v1',
      name: 'Rozbité v1',
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'b1',
          name: 'Kvádr',
          kind: 'box',
          width: { param: 'chybi', scale: 1, offset: 0 },
          height: 10,
          depth: 10,
        },
      ],
    };
    const res = loadModelFromJson(JSON.stringify(brokenV1));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('chybi'))).toBe(true);
    }
  });
});
