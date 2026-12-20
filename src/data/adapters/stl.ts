import type { IExchangeFormatAdapter, ImportedMeshData, MeshExportScene } from './types';

function computeFaceNormal(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): readonly [number, number, number] {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

export function exportMeshToStlAscii(scene: MeshExportScene): string {
  const safeName = scene.name.replace(/[^\w-]+/g, '_') || 'cad_model';
  const lines: string[] = [`solid ${safeName}`];

  for (const part of scene.parts) {
    const { positions, indices } = part;
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const ia = (indices[i] ?? 0) * 3;
      const ib = (indices[i + 1] ?? 0) * 3;
      const ic = (indices[i + 2] ?? 0) * 3;

      const ax = positions[ia] ?? 0;
      const ay = positions[ia + 1] ?? 0;
      const az = positions[ia + 2] ?? 0;
      const bx = positions[ib] ?? 0;
      const by = positions[ib + 1] ?? 0;
      const bz = positions[ib + 2] ?? 0;
      const cx = positions[ic] ?? 0;
      const cy = positions[ic + 1] ?? 0;
      const cz = positions[ic + 2] ?? 0;

      const [nx, ny, nz] = computeFaceNormal(ax, ay, az, bx, by, bz, cx, cy, cz);
      lines.push(`  facet normal ${nx.toExponential(6)} ${ny.toExponential(6)} ${nz.toExponential(6)}`);
      lines.push('    outer loop');
      lines.push(`      vertex ${ax.toFixed(6)} ${ay.toFixed(6)} ${az.toFixed(6)}`);
      lines.push(`      vertex ${bx.toFixed(6)} ${by.toFixed(6)} ${bz.toFixed(6)}`);
      lines.push(`      vertex ${cx.toFixed(6)} ${cy.toFixed(6)} ${cz.toFixed(6)}`);
      lines.push('    endloop');
      lines.push('  endfacet');
    }
  }

  lines.push(`endsolid ${safeName}`);
  return lines.join('\n');
}

export function exportMeshToStlBinary(scene: MeshExportScene): ArrayBuffer {
  let triangleCount = 0;
  for (const part of scene.parts) {
    triangleCount += Math.floor(part.indices.length / 3);
  }

  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  const header = `Parametric CAD STL (${scene.name})`.slice(0, 80);
  for (let i = 0; i < header.length; i += 1) {
    view.setUint8(i, header.charCodeAt(i));
  }
  view.setUint32(80, triangleCount, true);

  let offset = 84;
  for (const part of scene.parts) {
    const { positions, indices } = part;
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const ia = (indices[i] ?? 0) * 3;
      const ib = (indices[i + 1] ?? 0) * 3;
      const ic = (indices[i + 2] ?? 0) * 3;

      const ax = positions[ia] ?? 0;
      const ay = positions[ia + 1] ?? 0;
      const az = positions[ia + 2] ?? 0;
      const bx = positions[ib] ?? 0;
      const by = positions[ib + 1] ?? 0;
      const bz = positions[ib + 2] ?? 0;
      const cx = positions[ic] ?? 0;
      const cy = positions[ic + 1] ?? 0;
      const cz = positions[ic + 2] ?? 0;

      const [nx, ny, nz] = computeFaceNormal(ax, ay, az, bx, by, bz, cx, cy, cz);
      view.setFloat32(offset, nx, true);
      view.setFloat32(offset + 4, ny, true);
      view.setFloat32(offset + 8, nz, true);
      view.setFloat32(offset + 12, ax, true);
      view.setFloat32(offset + 16, ay, true);
      view.setFloat32(offset + 20, az, true);
      view.setFloat32(offset + 24, bx, true);
      view.setFloat32(offset + 28, by, true);
      view.setFloat32(offset + 32, bz, true);
      view.setFloat32(offset + 36, cx, true);
      view.setFloat32(offset + 40, cy, true);
      view.setFloat32(offset + 44, cz, true);
      view.setUint16(offset + 48, 0, true);
      offset += 50;
    }
  }

  return buffer;
}

function isLikelyBinaryStl(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 84) return false;
  const view = new DataView(buffer);
  const triCount = view.getUint32(80, true);
  return 84 + triCount * 50 === buffer.byteLength;
}

export function importMeshFromStl(
  content: string | ArrayBuffer,
  name = 'Imported STL',
): ImportedMeshData {
  if (content instanceof ArrayBuffer && isLikelyBinaryStl(content)) {
    const view = new DataView(content);
    const triCount = view.getUint32(80, true);
    const positions = new Float32Array(triCount * 9);
    const normals = new Float32Array(triCount * 9);
    const indices = new Uint32Array(triCount * 3);

    let offset = 84;
    for (let t = 0; t < triCount; t += 1) {
      const nx = view.getFloat32(offset, true);
      const ny = view.getFloat32(offset + 4, true);
      const nz = view.getFloat32(offset + 8, true);

      const vBase = t * 9;
      for (let v = 0; v < 3; v += 1) {
        const pOff = offset + 12 + v * 12;
        positions[vBase + v * 3] = view.getFloat32(pOff, true);
        positions[vBase + v * 3 + 1] = view.getFloat32(pOff + 4, true);
        positions[vBase + v * 3 + 2] = view.getFloat32(pOff + 8, true);
        normals[vBase + v * 3] = nx;
        normals[vBase + v * 3 + 1] = ny;
        normals[vBase + v * 3 + 2] = nz;
        indices[t * 3 + v] = t * 3 + v;
      }
      offset += 50;
    }

    return {
      formatId: 'stl',
      name,
      positions,
      normals,
      indices,
      triangleCount: triCount,
    };
  }

  const text =
    typeof content === 'string'
      ? content
      : new TextDecoder('utf-8').decode(content);

  const positionsList: number[] = [];
  const normalsList: number[] = [];
  const indicesList: number[] = [];
  let currentNormal: readonly [number, number, number] = [0, 1, 0];

  const vertexRegex = /vertex\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)/;
  const normalRegex = /facet\s+normal\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)/;

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const nm = normalRegex.exec(line);
    if (nm) {
      currentNormal = [Number(nm[1]), Number(nm[2]), Number(nm[3])];
      continue;
    }
    const vm = vertexRegex.exec(line);
    if (vm) {
      const idx = positionsList.length / 3;
      positionsList.push(Number(vm[1]), Number(vm[2]), Number(vm[3]));
      normalsList.push(currentNormal[0], currentNormal[1], currentNormal[2]);
      indicesList.push(idx);
    }
  }

  const triangleCount = Math.floor(indicesList.length / 3);
  if (triangleCount === 0) {
    throw new Error('STL soubor neobsahuje žádné platné trojúhelníky.');
  }

  return {
    formatId: 'stl',
    name,
    positions: new Float32Array(positionsList.slice(0, triangleCount * 9)),
    normals: new Float32Array(normalsList.slice(0, triangleCount * 9)),
    indices: new Uint32Array(indicesList.slice(0, triangleCount * 3)),
    triangleCount,
  };
}

export const stlAdapter: IExchangeFormatAdapter = {
  formatId: 'stl',
  label: 'STL (ASCII/Binary)',
  fileExtension: '.stl',
  mimeType: 'model/stl',
  supportsExport: true,
  supportsImport: true,
  note: 'Plný import i export trojúhelníkové sítě (zachovává počet trojúhelníků).',
  exportMesh: exportMeshToStlAscii,
  importMesh: importMeshFromStl,
};
