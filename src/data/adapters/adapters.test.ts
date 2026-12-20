import { describe, expect, it } from 'vitest';
import {
  exportMeshToObj,
  exportMeshToStlAscii,
  exportMeshToStlBinary,
  exportProjectionToDxf,
  exportProjectionToSvg,
  importMeshFromObj,
  importMeshFromStl,
  validateStepHeader,
  type MeshExportScene,
} from './index';

function makeBoxScene(): MeshExportScene {
  // Jednoduchý kvádr (8 vrcholů, 12 trojúhelníků)
  const positions = new Float32Array([
    0, 0, 0, 10, 0, 0, 10, 5, 0, 0, 5, 0,
    0, 0, 8, 10, 0, 8, 10, 5, 8, 0, 5, 8,
  ]);
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // front
    4, 5, 6, 4, 6, 7, // back
    0, 1, 5, 0, 5, 4, // bottom
    3, 6, 2, 3, 7, 6, // top
    0, 4, 7, 0, 7, 3, // left
    1, 2, 6, 1, 6, 5, // right
  ]);
  return {
    name: 'TestBox',
    parts: [{ partId: 'box1', name: 'Box', positions, normals, indices }],
    edgeSegments: [
      { edgeId: 'e1', points: [[0, 0, 0], [10, 0, 0]] },
      { edgeId: 'e2', points: [[10, 0, 0], [10, 0, 8]] },
      { edgeId: 'e3', points: [[10, 0, 8], [0, 0, 8]] },
      { edgeId: 'e4', points: [[0, 0, 8], [0, 0, 0]] },
    ],
  };
}

describe('data/adapters', () => {
  it('export STL (ASCII) a zpětný import zachová přesný počet trojúhelníků', () => {
    const scene = makeBoxScene();
    const expectedTriangles = 12;

    const ascii = exportMeshToStlAscii(scene);
    expect(ascii.startsWith('solid TestBox')).toBe(true);
    expect(ascii.endsWith('endsolid TestBox')).toBe(true);

    const imported = importMeshFromStl(ascii, 'TestBox');
    expect(imported.triangleCount).toBe(expectedTriangles);
    expect(imported.indices.length).toBe(expectedTriangles * 3);
    expect(imported.positions.length).toBe(expectedTriangles * 9);
  });

  it('export STL (Binary) a zpětný import zachová přesný počet trojúhelníků', () => {
    const scene = makeBoxScene();
    const bin = exportMeshToStlBinary(scene);
    expect(bin.byteLength).toBe(84 + 12 * 50);

    const imported = importMeshFromStl(bin, 'TestBoxBin');
    expect(imported.triangleCount).toBe(12);
  });

  it('export a zpětný import OBJ zachová přesný počet trojúhelníků', () => {
    const scene = makeBoxScene();
    const obj = exportMeshToObj(scene);
    const imported = importMeshFromObj(obj, 'TestBoxObj');
    expect(imported.triangleCount).toBe(12);
  });

  it('generuje validní 2D průměty DXF a SVG', () => {
    const scene = makeBoxScene();
    const dxf = exportProjectionToDxf(scene, 'top');
    expect(dxf).toContain('SECTION');
    expect(dxf).toContain('LINE');
    expect(dxf).toContain('EOF');

    const svg = exportProjectionToSvg(scene, 'top');
    expect(svg).toContain('<svg');
    expect(svg).toContain('<line');
    expect(svg).toContain('</svg>');
  });

  it('validuje hlavičku STEP souboru', () => {
    expect(validateStepHeader('ISO-10303-21;\nDATA;\nEND-ISO-10303-21;').ok).toBe(true);
    expect(validateStepHeader('INVALID FILE').ok).toBe(false);
  });
});
