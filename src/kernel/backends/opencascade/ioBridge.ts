import type { OpenCascadeInstance, TopoDS_Shape } from 'opencascade.js';
import type { PartMeshPacket } from '../../meshTypes';
import { withOcctScope } from './occtScope';
import { tessellateOcctShape } from './tessellator';

function safeUnlink(oc: OpenCascadeInstance, path: string): void {
  try {
    oc.FS.unlink(path);
  } catch {
    // Soubor nemusí existovat po chybě zápisu
  }
}

/**
 * Exportuje B-Rep těleso (nebo složeninu těles) do formátu STEP (ISO 10303-21).
 */
export function exportShapesToStep(
  oc: OpenCascadeInstance,
  shapes: readonly TopoDS_Shape[],
  fileTag = 'export',
): string {
  if (shapes.length === 0) {
    throw new Error('Nelze exportovat prázdný model do STEP.');
  }

  const tmpPath = `/tmp_${fileTag}_${Date.now()}.step`;
  return withOcctScope((scope) => {
    try {
      const writer = scope.track(new oc.STEPControl_Writer_1());
      const progress = scope.track(new oc.Message_ProgressRange_1());
      for (const shape of shapes) {
        writer.Transfer(shape, oc.STEPControl_StepModelType.STEPControl_AsIs as never, true, progress);
      }
      writer.Write(tmpPath);
      return oc.FS.readFile(tmpPath, { encoding: 'utf8' }) as string;
    } finally {
      safeUnlink(oc, tmpPath);
    }
  });
}

/**
 * Načte STEP (ISO 10303-21) soubor do B-Rep tvaru a rovnou jej tesselluje pro renderer.
 */
export function importStepToMesh(
  oc: OpenCascadeInstance,
  stepContent: string,
  partId = 'imported-step',
  name = 'Importovaný STEP',
): { readonly parts: PartMeshPacket[]; readonly volumeMm3: number } {
  const tmpPath = `/tmp_import_${Date.now()}.step`;
  return withOcctScope((scope) => {
    try {
      oc.FS.writeFile(tmpPath, stepContent);
      const reader = scope.track(new oc.STEPControl_Reader_1());
      reader.ReadFile(tmpPath);
      const progress = scope.track(new oc.Message_ProgressRange_1());
      const roots = reader.TransferRoots(progress);
      if (roots <= 0) {
        throw new Error('STEP soubor neobsahuje žádnou přenositelnou B-Rep geometrii.');
      }
      const shape = scope.track(reader.OneShape());
      const part = tessellateOcctShape(oc, shape, partId, name, 'aluminum-brushed', 0.35, 0.35);
      return { parts: [part], volumeMm3: part.volumeMm3 };
    } finally {
      safeUnlink(oc, tmpPath);
    }
  });
}

/**
 * Exportuje B-Rep tělesa do formátu IGES 5.3.
 */
export function exportShapesToIges(
  oc: OpenCascadeInstance,
  shapes: readonly TopoDS_Shape[],
  fileTag = 'export',
): string {
  if (shapes.length === 0) {
    throw new Error('Nelze exportovat prázdný model do IGES.');
  }

  const tmpPath = `/tmp_${fileTag}_${Date.now()}.iges`;
  return withOcctScope((scope) => {
    try {
      const writer = scope.track(new oc.IGESControl_Writer_1());
      const progress = scope.track(new oc.Message_ProgressRange_1());
      for (const shape of shapes) {
        writer.AddShape(shape, progress);
      }
      writer.ComputeModel();
      const ok = writer.Write_2(tmpPath, false);
      if (!ok) {
        throw new Error('Zápis IGES souboru v OpenCascade.js selhal.');
      }
      return oc.FS.readFile(tmpPath, { encoding: 'utf8' }) as string;
    } finally {
      safeUnlink(oc, tmpPath);
    }
  });
}
