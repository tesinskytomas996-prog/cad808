import { describe, expect, it } from 'vitest';
import { jsonV1Adapter } from './adapters';
import { loadModelFromJson, serializeModelToJson, updateParameterValue } from './loader';
import { createDefaultBearingBracketDocument } from './sampleModel';
import { resolveCadDocument } from './schema';

describe('data/loader', () => {
  it('validates and round-trips the default bearing bracket document', () => {
    const doc = createDefaultBearingBracketDocument();
    const json = serializeModelToJson(doc);
    const result = loadModelFromJson(json);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.name).toBe(doc.name);
    expect(result.data.features.length).toBe(9);
  });

  it('rejects malformed JSON with a clear json error', () => {
    const result = loadModelFromJson('{ invalid json');
    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.errors[0]?.path).toBe('json');
  });

  it('rejects unknown parameter references in features', () => {
    const doc = createDefaultBearingBracketDocument();
    const broken = {
      ...doc,
      features: [
        {
          id: 'bad-box',
          name: 'Chybný kvádr',
          kind: 'box',
          position: [0, 5, 0],
          rotationDeg: [0, 0, 0],
          material: 'aluminum-brushed',
          width: { param: 'neexistuje', scale: 1, offset: 0 },
          height: 10,
          depth: 10,
        },
      ],
    };

    const result = jsonV1Adapter.parse(JSON.stringify(broken));
    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.errors.some((issue) => issue.message.includes('neexistuje'))).toBe(true);
  });

  it('enforces parameter min/max bounds when updating a value', () => {
    const doc = createDefaultBearingBracketDocument();
    const invalid = updateParameterValue(doc, 'baseWidth', 500);
    expect(invalid.ok).toBe(false);

    const valid = updateParameterValue(doc, 'baseWidth', 160);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;

    const resolved = resolveCadDocument(valid.data, 2);
    const boltRight = resolved.features.find((f) => f.id === 'bolt-right');
    expect(boltRight?.kind === 'cylinder' ? boltRight.position[0] : null).toBe(66);
  });

  it('rejects duplicate feature IDs', () => {
    const doc = createDefaultBearingBracketDocument();
    const duplicated = {
      ...doc,
      features: [doc.features[0], doc.features[0]],
    };
    const result = loadModelFromJson(JSON.stringify(duplicated));
    expect(result.ok).toBe(false);
  });
});
