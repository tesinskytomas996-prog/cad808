import { assemblyDocumentSchema, type AssemblyDocument } from './schema';

export interface WindowFrameParams {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly sectionWidthMm?: number;
  readonly sectionHeightMm?: number;
  readonly wallThicknessMm?: number;
}

/**
 * Ukázková parametrická sestava z Kroku 4:
 * Obdélníkový okenní rám ze 4 profilů s 45° rohy (miter) a jedním vodorovným příčníkem (tee),
 * řízený parametry šířka a výška.
 */
export function createWindowFrameAssembly(params: WindowFrameParams): AssemblyDocument {
  const w = params.widthMm;
  const h = params.heightMm;
  const sw = params.sectionWidthMm ?? 60;
  const sh = params.sectionHeightMm ?? 40;
  const wall = params.wallThicknessMm ?? 2.2;
  const transomLen = Math.max(20, w - 2 * sw);

  return assemblyDocumentSchema.parse({
    schemaVersion: 1,
    id: 'window-frame-45deg',
    name: `Okenní rám ${w}×${h} mm`,
    rootComponentId: 'rail-bottom',
    components: [
      {
        id: 'rail-bottom',
        name: 'Spodní rám',
        profileCode: 'COR-60-FRAME',
        lengthMm: w,
        sectionWidthMm: sw,
        sectionHeightMm: sh,
        wallThicknessMm: wall,
        transform: { position: [0, sw * 0.5, 0], rotationDeg: [0, 0, 90] },
        crossSectionSource: 'equivalent',
        approximate: true,
      },
      {
        id: 'rail-top',
        name: 'Horní rám',
        profileCode: 'COR-60-FRAME',
        lengthMm: w,
        sectionWidthMm: sw,
        sectionHeightMm: sh,
        wallThicknessMm: wall,
        transform: { position: [0, h - sw * 0.5, 0], rotationDeg: [0, 0, 90] },
        crossSectionSource: 'equivalent',
        approximate: true,
      },
      {
        id: 'stile-left',
        name: 'Levý sloupek',
        profileCode: 'COR-60-FRAME',
        lengthMm: h,
        sectionWidthMm: sw,
        sectionHeightMm: sh,
        wallThicknessMm: wall,
        transform: { position: [-w * 0.5 + sw * 0.5, h * 0.5, 0], rotationDeg: [0, 0, 0] },
        crossSectionSource: 'equivalent',
        approximate: true,
      },
      {
        id: 'stile-right',
        name: 'Pravý sloupek',
        profileCode: 'COR-60-FRAME',
        lengthMm: h,
        sectionWidthMm: sw,
        sectionHeightMm: sh,
        wallThicknessMm: wall,
        transform: { position: [w * 0.5 - sw * 0.5, h * 0.5, 0], rotationDeg: [0, 0, 0] },
        crossSectionSource: 'equivalent',
        approximate: true,
      },
      {
        id: 'transom-mid',
        name: 'Středový příčník (T-spoj)',
        profileCode: 'COR-60-TRANSOM',
        lengthMm: transomLen,
        sectionWidthMm: sw * 0.85,
        sectionHeightMm: sh,
        wallThicknessMm: wall,
        transform: { position: [0, h * 0.5, 0], rotationDeg: [0, 0, 90] },
        crossSectionSource: 'equivalent',
        approximate: true,
      },
    ],
    constraints: [
      {
        id: 'fix-root',
        kind: 'fixed',
        entityA: { componentId: 'rail-bottom', geometryRef: { entityId: 'rail-bottom:face:bottom', expectedKind: 'face' } },
      },
      {
        id: 'miter-bl',
        kind: 'miter',
        miterAngleDeg: 45,
        endA: 'start',
        endB: 'start',
        entityA: { componentId: 'rail-bottom', geometryRef: { entityId: 'rail-bottom:edge:left', expectedKind: 'edge' } },
        entityB: { componentId: 'stile-left', geometryRef: { entityId: 'stile-left:edge:bottom', expectedKind: 'edge' } },
      },
      {
        id: 'miter-br',
        kind: 'miter',
        miterAngleDeg: 45,
        endA: 'end',
        endB: 'start',
        entityA: { componentId: 'rail-bottom', geometryRef: { entityId: 'rail-bottom:edge:right', expectedKind: 'edge' } },
        entityB: { componentId: 'stile-right', geometryRef: { entityId: 'stile-right:edge:bottom', expectedKind: 'edge' } },
      },
      {
        id: 'miter-tl',
        kind: 'miter',
        miterAngleDeg: 45,
        endA: 'start',
        endB: 'end',
        entityA: { componentId: 'rail-top', geometryRef: { entityId: 'rail-top:edge:left', expectedKind: 'edge' } },
        entityB: { componentId: 'stile-left', geometryRef: { entityId: 'stile-left:edge:top', expectedKind: 'edge' } },
      },
      {
        id: 'miter-tr',
        kind: 'miter',
        miterAngleDeg: 45,
        endA: 'end',
        endB: 'end',
        entityA: { componentId: 'rail-top', geometryRef: { entityId: 'rail-top:edge:right', expectedKind: 'edge' } },
        entityB: { componentId: 'stile-right', geometryRef: { entityId: 'stile-right:edge:top', expectedKind: 'edge' } },
      },
      {
        id: 'tee-left',
        kind: 'tee',
        cutAngleDeg: 90,
        transomEnd: 'start',
        entityA: { componentId: 'transom-mid', geometryRef: { entityId: 'transom-mid:face:start', expectedKind: 'face' } },
        entityB: { componentId: 'stile-left', geometryRef: { entityId: 'stile-left:face:inner', expectedKind: 'face' } },
      },
      {
        id: 'tee-right',
        kind: 'tee',
        cutAngleDeg: 90,
        transomEnd: 'end',
        entityA: { componentId: 'transom-mid', geometryRef: { entityId: 'transom-mid:face:end', expectedKind: 'face' } },
        entityB: { componentId: 'stile-right', geometryRef: { entityId: 'stile-right:face:inner', expectedKind: 'face' } },
      },
    ],
    subAssemblies: [],
  });
}
