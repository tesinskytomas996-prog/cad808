import type { IExchangeFormatAdapter, ImportedMeshData, MeshExportScene } from './types';

export function exportMeshToObj(scene: MeshExportScene): string {
  const lines: string[] = [`# Parametric CAD Engine — ${scene.name}`];
  let vertexOffset = 1;

  for (const part of scene.parts) {
    lines.push(`o ${part.name.replace(/\s+/g, '_') || part.partId}`);
    const { positions, normals, indices } = part;

    for (let i = 0; i + 2 < positions.length; i += 3) {
      const x = positions[i] ?? 0;
      const y = positions[i + 1] ?? 0;
      const z = positions[i + 2] ?? 0;
      lines.push(`v ${x.toFixed(6)} ${y.toFixed(6)} ${z.toFixed(6)}`);
    }

    for (let i = 0; i + 2 < normals.length; i += 3) {
      const nx = normals[i] ?? 0;
      const ny = normals[i + 1] ?? 0;
      const nz = normals[i + 2] ?? 0;
      lines.push(`vn ${nx.toFixed(6)} ${ny.toFixed(6)} ${nz.toFixed(6)}`);
    }

    for (let i = 0; i + 2 < indices.length; i += 3) {
      const a = (indices[i] ?? 0) + vertexOffset;
      const b = (indices[i + 1] ?? 0) + vertexOffset;
      const c = (indices[i + 2] ?? 0) + vertexOffset;
      lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
    }

    vertexOffset += Math.floor(positions.length / 3);
  }

  return lines.join('\n');
}

export function importMeshFromObj(
  content: string | ArrayBuffer,
  name = 'Imported OBJ',
): ImportedMeshData {
  const text =
    typeof content === 'string'
      ? content
      : new TextDecoder('utf-8').decode(content);

  const verts: number[] = [];
  const norms: number[] = [];
  const positionsList: number[] = [];
  const normalsList: number[] = [];
  const indicesList: number[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const kind = parts[0];

    if (kind === 'v' && parts.length >= 4) {
      verts.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    } else if (kind === 'vn' && parts.length >= 4) {
      norms.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    } else if (kind === 'f' && parts.length >= 4) {
      const faceTokens = parts.slice(1).map((tok) => {
        const [viRaw, , niRaw] = tok.split('/');
        const vi = Number(viRaw) - 1;
        const ni = niRaw ? Number(niRaw) - 1 : -1;
        return { vi, ni };
      });

      // Triangulace polygonu metodou fan (i0, ik, ik+1)
      for (let k = 1; k + 1 < faceTokens.length; k += 1) {
        const tri = [faceTokens[0], faceTokens[k], faceTokens[k + 1]];
        for (const corner of tri) {
          if (!corner) continue;
          const vBase = corner.vi * 3;
          positionsList.push(verts[vBase] ?? 0, verts[vBase + 1] ?? 0, verts[vBase + 2] ?? 0);
          if (corner.ni >= 0 && corner.ni * 3 + 2 < norms.length) {
            const nBase = corner.ni * 3;
            normalsList.push(norms[nBase] ?? 0, norms[nBase + 1] ?? 0, norms[nBase + 2] ?? 0);
          } else {
            normalsList.push(0, 1, 0);
          }
          indicesList.push(indicesList.length);
        }
      }
    }
  }

  const triangleCount = Math.floor(indicesList.length / 3);
  if (triangleCount === 0) {
    throw new Error('OBJ soubor neobsahuje žádné platné plochy.');
  }

  return {
    formatId: 'obj',
    name,
    positions: new Float32Array(positionsList),
    normals: new Float32Array(normalsList),
    indices: new Uint32Array(indicesList),
    triangleCount,
  };
}

export const objAdapter: IExchangeFormatAdapter = {
  formatId: 'obj',
  label: 'Wavefront OBJ',
  fileExtension: '.obj',
  mimeType: 'text/plain',
  supportsExport: true,
  supportsImport: true,
  note: 'Plný import i export trojúhelníkové sítě (v/vn/f).',
  exportMesh: exportMeshToObj,
  importMesh: importMeshFromObj,
};
