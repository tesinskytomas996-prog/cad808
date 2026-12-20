import { describe, expect, it } from 'vitest';
import type { ProfileRecord } from './data/cortizo/schema';
import {
  buildManufacturingReleasePackage,
  exportReleasePackageToJson,
  generateProductionBundleFiles,
} from './app/manufacturingReleasePackage';
import { ProjectContext } from './app/projectContext';

function makeProfile(code: string, source: 'contour' | 'equivalent'): ProfileRecord {
  const base: ProfileRecord = {
    schemaVersion: 1,
    code,
    category: 'frame',
    system: 'COR 70 Evolution',
    type: 'outer_frame',
    descriptionCs: `Profil ${code}`,
    descriptionEs: '',
    weightGPerM: 1680,
    surfaceDm2PerM: 4.8,
    depthMm: 70,
    ptmMm: 32,
    note: '',
  };
  if (source === 'equivalent') return base;
  return {
    ...base,
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [70, 0] },
        { kind: 'line', start: [70, 0], end: [70, 48] },
        { kind: 'line', start: [70, 48], end: [0, 48] },
        { kind: 'line', start: [0, 48], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  };
}

describe('Standardized ManufacturingReleasePackage export', () => {
  it('bundles geometry, 5-axis CAM operations, associative BOM, and checksum cleanly', () => {
    const ctx = new ProjectContext({
      profiles: [
        makeProfile('COR-70-FRAME', 'contour'),
        makeProfile('COR-70-TRANSOM', 'contour'),
      ],
      initialParams: {
        widthMm: 1400,
        heightMm: 1500,
        ambientTempC: 35,
        designWindForceN: 120,
        coatingThicknessUm: 100,
      },
    });

    const pkg = buildManufacturingReleasePackage(ctx.getSnapshot());
    expect(pkg.schemaVersion).toBe(1);
    expect(pkg.geometry.componentCount).toBe(5);
    expect(pkg.cam.jointCount).toBeGreaterThan(0);
    expect(pkg.cam.totalNcLines).toBeGreaterThan(0);
    expect(pkg.bom.totalWeightKg).toBeGreaterThan(0);
    expect(pkg.bom.ifcWindowClass).toBe('IfcWindow');
    expect(pkg.checksum).toMatch(/^[0-9a-f]{8}$/);
    expect(pkg.releaseGate.blockers_cs).toEqual([]);
    expect(pkg.releaseGate.readyForProduction).toBe(true);
    expect(pkg.releaseGate.warnings_cs.some((w) => w.includes('postprocesor'))).toBe(true);

    const json = exportReleasePackageToJson(pkg);
    const parsed = JSON.parse(json) as { checksum: string; packageId: string };
    expect(parsed.checksum).toBe(pkg.checksum);
    expect(parsed.packageId).toBe(pkg.packageId);
  });

  it('surfaces honest warning when profiles use equivalent fallback cross-sections', () => {
    const ctx = new ProjectContext({
      profiles: [
        makeProfile('COR-70-FRAME', 'equivalent'),
        makeProfile('COR-70-TRANSOM', 'equivalent'),
      ],
      initialParams: {
        widthMm: 1200,
        heightMm: 1400,
        ambientTempC: 20,
        designWindForceN: 100,
        coatingThicknessUm: 80,
      },
    });

    const pkg = buildManufacturingReleasePackage(ctx.getSnapshot());
    expect(pkg.releaseGate.warnings_cs.some((w) => w.includes('equivalent'))).toBe(true);
  });

  it('generates complete multi-file installable production bundle with BOM CSV, NC files, technical docs, and manifest checksums', () => {
    const ctx = new ProjectContext({
      profiles: [
        makeProfile('COR-70-FRAME', 'contour'),
        makeProfile('COR-70-TRANSOM', 'contour'),
      ],
      initialParams: {
        widthMm: 1300,
        heightMm: 1450,
        ambientTempC: -5,
        designWindForceN: 130,
        coatingThicknessUm: 100,
      },
    });

    const pkg = buildManufacturingReleasePackage(ctx.getSnapshot());
    const bundle = generateProductionBundleFiles(pkg);

    expect(bundle.readyForProduction).toBe(true);
    expect(bundle.totalBytes).toBeGreaterThan(0);

    const paths = bundle.files.map((f) => f.path);
    expect(paths).toContain('bom.csv');
    expect(paths).toContain('docs/technical-documentation.md');
    expect(paths).toContain('README-INSTALL.txt');
    expect(paths).toContain('manifest.json');
    expect(paths.some((p) => p.startsWith('nc/') && p.endsWith('.nc'))).toBe(true);

    const bomFile = bundle.files.find((f) => f.path === 'bom.csv')!;
    expect(bomFile.content).toContain('COR-60-FRAME');
    expect(bomFile.content.split('\n').length).toBe(pkg.bom.items.length + 1);

    const manifestFile = bundle.files.find((f) => f.path === 'manifest.json')!;
    const manifest = JSON.parse(manifestFile.content) as {
      packageChecksum: string;
      files: { path: string; checksum: string }[];
    };
    expect(manifest.packageChecksum).toBe(pkg.checksum);
    expect(manifest.files.length).toBe(bundle.files.length - 1);
  });
});
