import type { ProjectModuleTag } from './barrierManager';
import type { ProjectContextSnapshot } from './projectContext';

/**
 * Standardizované exportní rozhraní, které zabalí geometrii sestavy,
 * 5-osé CAM operace / NC programy, asociativní kusovník i tepelně-pevnostní
 * validaci do jediného výrobního balíčku připraveného pro dílnu.
 */

export interface StandardizedGeometryItem {
  readonly componentId: string;
  readonly name: string;
  readonly profileCode: string;
  readonly lengthMm: number;
  readonly sectionWidthMm: number;
  readonly sectionHeightMm: number;
  readonly positionMm: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
  readonly verifiedFromCatalog: boolean;
}

export interface StandardizedCamBundle {
  readonly toleranceClass: string;
  readonly coatingThicknessUm: number;
  readonly totalGrossCutLengthMm: number;
  readonly jointCount: number;
  readonly totalNcLines: number;
  readonly programs: readonly {
    readonly jointId: string;
    readonly profileCode: string;
    readonly compensatedCutOffsetMm: number;
    readonly gcode: string;
    readonly formatNotice: string;
  }[];
}

export interface StandardizedBomBundle {
  readonly ifcWindowClass: 'IfcWindow';
  readonly standardCompliance: readonly string[];
  readonly totalWeightKg: number;
  readonly totalSurfaceAreaM2: number;
  readonly maxThermalExpansionMm: number;
  readonly coupledStiffnessWithinTolerance: boolean;
  readonly nonlinearMaxStressMPa: number;
  readonly nonlinearYielded: boolean;
  readonly items: readonly {
    readonly componentId: string;
    readonly profileCode: string;
    readonly ifcClass: string;
    readonly nominalLengthMm: number;
    readonly effectiveLengthAtTempMm: number;
    readonly weightKg: number;
    readonly surfaceAreaM2: number;
    readonly thermalBreakLabel: string;
    readonly verifiedFromCatalog: boolean;
  }[];
}

export interface ManufacturingReleasePackage {
  readonly schemaVersion: 1;
  readonly packageId: string;
  readonly createdAtIso: string;
  readonly assemblyId: string;
  readonly assemblyName: string;
  readonly activeRevisionId: string;
  readonly versionTags: Readonly<Record<ProjectModuleTag, string>>;
  readonly geometry: {
    readonly componentCount: number;
    readonly items: readonly StandardizedGeometryItem[];
  };
  readonly cam: StandardizedCamBundle;
  readonly bom: StandardizedBomBundle;
  readonly thermalDeformation: {
    readonly bindGroup: 1;
    readonly binding: 0;
    readonly thermalBowMm: number;
    readonly gradientDeltaT: number;
  };
  readonly releaseGate: {
    readonly readyForProduction: boolean;
    readonly blockers_cs: readonly string[];
    readonly warnings_cs: readonly string[];
  };
  readonly checksum: string;
}

function computeDigestHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Sestaví finální standardizovaný výrobní balíček ze sjednoceného `ProjectContextSnapshot`.
 */
export function buildManufacturingReleasePackage(
  ctxSnapshot: ProjectContextSnapshot,
  packageId = `PKG-${ctxSnapshot.workspaceState.activeRevisionId}`,
): ManufacturingReleasePackage {
  const { workspaceState, versionTags, deformMatrixRef, cycleFree, activeLockCount } = ctxSnapshot;
  const { assembly, bimBundle, camOutput, docsOutput } = workspaceState.snapshot;

  const geometryItems: StandardizedGeometryItem[] = assembly.components.map((c) => {
    const bimItem = bimBundle.items.find((i) => i.componentId === c.id);
    return {
      componentId: c.id,
      name: c.name,
      profileCode: c.profileCode,
      lengthMm: c.lengthMm,
      sectionWidthMm: c.sectionWidthMm,
      sectionHeightMm: c.sectionHeightMm,
      positionMm: [...c.transform.position] as readonly [number, number, number],
      rotationDeg: [...c.transform.rotationDeg] as readonly [number, number, number],
      verifiedFromCatalog: bimItem?.verifiedFromCatalog ?? false,
    };
  });

  const cam: StandardizedCamBundle = {
    toleranceClass: camOutput.toleranceClass,
    coatingThicknessUm: camOutput.coatingThicknessUm,
    totalGrossCutLengthMm: camOutput.totalGrossCutLengthMm,
    jointCount: camOutput.jointNcPrograms.length,
    totalNcLines: docsOutput.totalNcLines,
    programs: camOutput.jointNcPrograms.map((p) => ({
      jointId: p.jointId,
      profileCode: p.profileCode,
      compensatedCutOffsetMm: p.compensatedCutOffsetMm,
      gcode: p.gcode,
      formatNotice: p.formatNotice,
    })),
  };

  const bom: StandardizedBomBundle = {
    ifcWindowClass: bimBundle.ifcWindowClass,
    standardCompliance: [...bimBundle.standardCompliance],
    totalWeightKg: bimBundle.totalWeightKg,
    totalSurfaceAreaM2: bimBundle.totalSurfaceAreaM2,
    maxThermalExpansionMm: bimBundle.maxThermalExpansionMm,
    coupledStiffnessWithinTolerance: bimBundle.coupledStiffnessWithinTolerance,
    nonlinearMaxStressMPa: bimBundle.nonlinearMaxStressMPa,
    nonlinearYielded: bimBundle.nonlinearYielded,
    items: bimBundle.items.map((i) => ({
      componentId: i.componentId,
      profileCode: i.profileCode,
      ifcClass: i.ifcClass,
      nominalLengthMm: i.nominalLengthMm,
      effectiveLengthAtTempMm: i.effectiveLengthAtTempMm,
      weightKg: i.weightKg,
      surfaceAreaM2: i.surfaceAreaM2,
      thermalBreakLabel: i.thermalBreakLabel,
      verifiedFromCatalog: i.verifiedFromCatalog,
    })),
  };

  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!cycleFree) {
    blockers.push('Graf závislostí obsahuje cyklus — export do výroby je zablokován.');
  }
  if (activeLockCount > 0) {
    blockers.push(`Existují aktivní zámky transakcí (${activeLockCount}) — počkejte na dokončení zápisu.`);
  }
  if (bom.nonlinearYielded) {
    blockers.push('Byla překročena mez kluzu materiálu — upravte průřez nebo zatížení.');
  }
  if (!bom.coupledStiffnessWithinTolerance) {
    warnings.push('Spřažená matice tuhosti (tepelný most + těsnění) hlásí překročení doporučené tolerance.');
  }
  if (!camOutput.allProfilesVerified) {
    warnings.push('Část profilů používá náhradní (equivalent) průřez — před sériovou výrobou doplňte ověřené DXF kontury dodavatele.');
  }
  warnings.push('5-osý G-kód je v obecném formátu — před spuštěním na stroji ověřte strojový postprocesor.');

  const unsignedCore = {
    schemaVersion: 1 as const,
    packageId,
    assemblyId: assembly.id,
    assemblyName: assembly.name,
    activeRevisionId: workspaceState.activeRevisionId,
    versionTags,
    geometry: {
      componentCount: geometryItems.length,
      items: geometryItems,
    },
    cam,
    bom,
    thermalDeformation: {
      bindGroup: deformMatrixRef.bindGroup,
      binding: deformMatrixRef.binding,
      thermalBowMm: deformMatrixRef.thermalBowMm,
      gradientDeltaT: deformMatrixRef.gradientDeltaT,
    },
    releaseGate: {
      readyForProduction: blockers.length === 0,
      blockers_cs: blockers,
      warnings_cs: warnings,
    },
  };

  const checksum = computeDigestHex(JSON.stringify(unsignedCore));
  return {
    ...unsignedCore,
    createdAtIso: new Date().toISOString(),
    checksum,
  };
}

/**
 * Serializuje výrobní balíček do formátovaného JSON souboru.
 */
export function exportReleasePackageToJson(pkg: ManufacturingReleasePackage): string {
  return JSON.stringify(pkg, null, 2);
}

export interface ManufacturingBundleFile {
  readonly path: string;
  readonly mimeType: string;
  readonly content: string;
  readonly byteLength: number;
  readonly checksum: string;
}

export interface GeneratedProductionBundle {
  readonly packageId: string;
  readonly readyForProduction: boolean;
  readonly totalFiles: number;
  readonly totalBytes: number;
  readonly files: readonly ManufacturingBundleFile[];
}

function escapeCsvCell(value: string | number | boolean): string {
  const s = String(value);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toBundleFile(
  path: string,
  mimeType: string,
  content: string,
): ManufacturingBundleFile {
  const encoder = new TextEncoder();
  return {
    path,
    mimeType,
    content,
    byteLength: encoder.encode(content).byteLength,
    checksum: computeDigestHex(content),
  };
}

/**
 * Vygeneruje kompletní souborovou strukturu finálního výrobního/instalačního
 * balíčku připravenou k archivaci (ZIP) nebo předání do výroby:
 * - `bom.csv` (asociativní kusovník)
 * - `nc/<jointId>.nc` (jednotlivé 5-osé NC programy)
 * - `docs/technical-documentation.md` (technická dokumentace)
 * - `README-INSTALL.txt` (kontrolní seznam pro nasazení/dílnu)
 * - `manifest.json` (souhrn včetně kontrolních součtů všech souborů)
 */
export function generateProductionBundleFiles(
  pkg: ManufacturingReleasePackage,
): GeneratedProductionBundle {
  const files: ManufacturingBundleFile[] = [];

  // 1. Asociativní kusovník (CSV)
  const bomHeader = [
    'componentId',
    'profileCode',
    'ifcClass',
    'nominalLengthMm',
    'effectiveLengthAtTempMm',
    'weightKg',
    'surfaceAreaM2',
    'thermalBreakLabel',
    'verifiedFromCatalog',
  ].join(',');
  const bomRows = pkg.bom.items.map((item) =>
    [
      item.componentId,
      item.profileCode,
      item.ifcClass,
      item.nominalLengthMm,
      item.effectiveLengthAtTempMm,
      item.weightKg,
      item.surfaceAreaM2,
      item.thermalBreakLabel,
      item.verifiedFromCatalog,
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  files.push(
    toBundleFile('bom.csv', 'text/csv;charset=utf-8', [bomHeader, ...bomRows].join('\n')),
  );

  // 2. Jednotlivé NC programy pro 5-osé CNC spoje
  for (const prog of pkg.cam.programs) {
    const safeJoint = prog.jointId.replace(/[^a-zA-Z0-9_-]/g, '_');
    files.push(
      toBundleFile(`nc/${safeJoint}.nc`, 'text/plain;charset=utf-8', prog.gcode),
    );
  }

  // 3. Technická dokumentace (Markdown)
  const docLines = [
    `# Technická dokumentace – ${pkg.assemblyName}`,
    '',
    `- Balíček: \`${pkg.packageId}\``,
    `- Revize: \`${pkg.activeRevisionId}\``,
    `- Normy: ${pkg.bom.standardCompliance.join(', ')}`,
    `- Celková hmotnost: **${pkg.bom.totalWeightKg} kg**`,
    `- Celkový povrch: **${pkg.bom.totalSurfaceAreaM2} m²**`,
    `- Max. tepelná dilatace: **${pkg.bom.maxThermalExpansionMm} mm**`,
    `- Tepelný průhyb (gradient ${pkg.thermalDeformation.gradientDeltaT} K): **${pkg.thermalDeformation.thermalBowMm} mm**`,
    `- Max. nelineární napětí: **${pkg.bom.nonlinearMaxStressMPa} MPa** (mez kluzu překročena: ${pkg.bom.nonlinearYielded ? 'ANO' : 'NE'})`,
    `- Toleranční třída CAM: \`${pkg.cam.toleranceClass}\`, kompenzace laku: \`${pkg.cam.coatingThicknessUm} µm\``,
    `- Připraveno pro výrobu: **${pkg.releaseGate.readyForProduction ? 'ANO' : 'NE'}**`,
    '',
    '## Blokátory',
    ...(pkg.releaseGate.blockers_cs.length > 0
      ? pkg.releaseGate.blockers_cs.map((b) => `- ${b}`)
      : ['- Žádné blokátory.']),
    '',
    '## Upozornění před spuštěním výroby',
    ...pkg.releaseGate.warnings_cs.map((w) => `- ${w}`),
  ];
  files.push(
    toBundleFile(
      'docs/technical-documentation.md',
      'text/markdown;charset=utf-8',
      docLines.join('\n'),
    ),
  );

  // 4. Instalační / dílenský checklist
  const readmeLines = [
    `VÝROBNÍ BALÍČEK ${pkg.packageId}`,
    `Sestava: ${pkg.assemblyName} (${pkg.assemblyId})`,
    `Integritní podpis balíčku: ${pkg.checksum}`,
    '',
    'Obsah:',
    '- bom.csv: Asociativní kusovník profilů a tepelných mostů',
    '- nc/*.nc: 5-osé NC/G-kódy pro jednotlivé spoje (obecný formát)',
    '- docs/technical-documentation.md: Souhrn parametrů, norem a varování',
    '- manifest.json: Verzovaný manifest a kontrolní součty souborů',
  ];
  files.push(
    toBundleFile('README-INSTALL.txt', 'text/plain;charset=utf-8', readmeLines.join('\n')),
  );

  // 5. Manifest se seznamem a kontrolními součty souborů
  const manifest = {
    schemaVersion: 1,
    packageId: pkg.packageId,
    packageChecksum: pkg.checksum,
    activeRevisionId: pkg.activeRevisionId,
    readyForProduction: pkg.releaseGate.readyForProduction,
    versionTags: pkg.versionTags,
    files: files.map((f) => ({
      path: f.path,
      mimeType: f.mimeType,
      byteLength: f.byteLength,
      checksum: f.checksum,
    })),
  };
  files.push(
    toBundleFile('manifest.json', 'application/json;charset=utf-8', JSON.stringify(manifest, null, 2)),
  );

  const totalBytes = files.reduce((s, f) => s + f.byteLength, 0);
  return {
    packageId: pkg.packageId,
    readyForProduction: pkg.releaseGate.readyForProduction,
    totalFiles: files.length,
    totalBytes,
    files,
  };
}

export interface PortableAssemblyArchiveInput {
  readonly ctxSnapshot: ProjectContextSnapshot;
  readonly dagNodes: readonly Readonly<Record<string, unknown>>[];
  readonly brepTopologyCount: number;
  readonly camParamsSummary: Readonly<Record<string, number | string | boolean>>;
  readonly projectName: string;
}

export interface PortableVersionedAssemblyArchive {
  readonly schemaVersion: 1;
  readonly archiveId: string;
  readonly projectName: string;
  readonly activeRevisionId: string;
  readonly releasePackage: ManufacturingReleasePackage;
  readonly productionFiles: GeneratedProductionBundle;
  readonly portableEnvelope: {
    readonly dagNodeCount: number;
    readonly brepTopologyCount: number;
    readonly bimItemCount: number;
    readonly camParamsSummary: Readonly<Record<string, number | string | boolean>>;
    readonly archiveJson: string;
    readonly archiveChecksum: string;
  };
}

/**
 * Sjednotí kompletní export sestavy: spojí geometrická data z DAGu, B-rep topologii,
 * CAM parametry, asociativní kusovník (BoM), BIM vazby, NC programy i technickou
 * dokumentaci do jednoho přenositelného a archivovatelného verzovaného balíku.
 */
export function exportCompleteAssemblyManufacturingBundle(
  input: PortableAssemblyArchiveInput,
): PortableVersionedAssemblyArchive {
  const releasePackage = buildManufacturingReleasePackage(input.ctxSnapshot);
  const productionFiles = generateProductionBundleFiles(releasePackage);
  const archivePayload = {
    schemaVersion: 1,
    projectName: input.projectName,
    activeRevisionId: releasePackage.activeRevisionId,
    dagNodes: input.dagNodes,
    brepTopologyCount: input.brepTopologyCount,
    camParamsSummary: input.camParamsSummary,
    bom: releasePackage.bom,
    cam: releasePackage.cam,
    files: productionFiles.files.map((f) => ({
      path: f.path,
      checksum: f.checksum,
      byteLength: f.byteLength,
    })),
  };
  const archiveJson = JSON.stringify(archivePayload, null, 2);
  return {
    schemaVersion: 1,
    archiveId: `ARCH-${releasePackage.packageId}`,
    projectName: input.projectName,
    activeRevisionId: releasePackage.activeRevisionId,
    releasePackage,
    productionFiles,
    portableEnvelope: {
      dagNodeCount: input.dagNodes.length,
      brepTopologyCount: input.brepTopologyCount,
      bimItemCount: releasePackage.bom.items.length,
      camParamsSummary: { ...input.camParamsSummary },
      archiveJson,
      archiveChecksum: computeDigestHex(archiveJson),
    },
  };
}
