import { describe, expect, it } from 'vitest';
import { createDefaultBearingBracketDocument } from '../data/sampleModel';
import { resolveCadDocument } from '../data/schema';
import { ReferenceTessellatorKernel } from './referenceTessellator';

describe('kernel/referenceTessellator', () => {
  it('produces valid indexed triangle meshes with unit normals and grounded bounds', async () => {
    const kernel = new ReferenceTessellatorKernel();
    await kernel.init();

    const resolved = resolveCadDocument(createDefaultBearingBracketDocument(), 1);
    const scene = await kernel.buildScene(resolved);

    expect(scene.backend).toBe('reference-tessellator');
    expect(scene.parts.length).toBe(resolved.features.length);
    expect(scene.bounds.min[1]).toBeCloseTo(0, 4);
    expect(scene.totalTriangles).toBeGreaterThan(100);

    for (const part of scene.parts) {
      expect(part.positions.length).toBe(part.vertexCount * 3);
      expect(part.normals.length).toBe(part.vertexCount * 3);
      expect(part.indices.length).toBe(part.triangleCount * 3);

      for (let i = 0; i < part.indices.length; i += 1) {
        const idx = part.indices[i] ?? -1;
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(part.vertexCount);
      }

      for (let v = 0; v < part.vertexCount; v += 1) {
        const nx = part.normals[v * 3] ?? 0;
        const ny = part.normals[v * 3 + 1] ?? 0;
        const nz = part.normals[v * 3 + 2] ?? 0;
        expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);
      }
    }

    kernel.dispose();
  });
});
