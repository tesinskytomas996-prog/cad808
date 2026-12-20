import fs from 'node:fs';
import path from 'node:path';
import { loadCortizoProfilesFromCsv } from '../src/data/cortizo';
import {
  DEFAULT_MASS_TOLERANCE_PCT,
  computeSectionPropertiesFromCrossSection,
  computeSourceHash,
  detectCadFileExtension,
  detectDxfSplines,
  detectDxfUnits,
  evaluateProfileMassAccuracy,
  extractProfileCodeFromFileName,
  importDxfCrossSections,
  type ProfileSectionProperties,
  type ProfileSourceProvenance,
} from '../src/data/adapters';

/**
 * CLI skript: npm run import:profiles -- --source <cesta> [--db <cortizo.csv>] [--out <vystup.json>] [--tolerance <pct>]
 *
 * Vypíše souhrnnou tabulku (profil, zdroj, počet kontur, plocha, hmotnost z tvaru,
 * hmotnost z databáze, odchylka, výsledek, chyby) a zapíše validovaný JSON.
 */

interface CliArgs {
  source: string;
  dbPath?: string;
  outPath: string;
  tolerancePct: number;
}

function parseArgs(argv: readonly string[]): CliArgs {
  let source = '';
  let dbPath: string | undefined;
  let outPath = 'imported-profiles.json';
  let tolerancePct = DEFAULT_MASS_TOLERANCE_PCT;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source' && argv[i + 1]) {
      source = argv[++i]!;
    } else if (arg === '--db' && argv[i + 1]) {
      dbPath = argv[++i]!;
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = argv[++i]!;
    } else if (arg === '--tolerance' && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isFinite(parsed) && parsed >= 0) {
        tolerancePct = parsed;
      }
    }
  }

  if (!source) {
    throw new Error(
      'Chybí parametr --source. Použití: npm run import:profiles -- --source <soubor-nebo-slozka> [--db <csv>] [--out <json>] [--tolerance <pct>]',
    );
  }
  return { source, dbPath, outPath, tolerancePct };
}

interface ReportRow {
  readonly profileCode: string;
  readonly source: string;
  readonly sourceHash: string;
  readonly loopCount: number;
  readonly areaMm2: number;
  readonly massFromShapeGPerM: number;
  readonly massFromDbGPerM: number | null;
  readonly diffPct: number | null;
  readonly status: 'OK' | 'VAROVÁNÍ (approximate)' | 'CHYBA';
  readonly approximate: boolean;
  readonly errors: readonly string[];
  readonly sectionProps?: ProfileSectionProperties;
  readonly provenance?: ProfileSourceProvenance;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const resolvedSource = path.resolve(args.source);

  const dbMassMap = new Map<string, number>();
  if (args.dbPath) {
    const csvText = fs.readFileSync(path.resolve(args.dbPath), 'utf8');
    const parsedDb = loadCortizoProfilesFromCsv(csvText);
    for (const rec of parsedDb.records) {
      dbMassMap.set(rec.code, rec.weightGPerM);
    }
  }

  const files: string[] = [];
  const stat = fs.statSync(resolvedSource);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(resolvedSource)) {
      const full = path.join(resolvedSource, entry);
      if (fs.statSync(full).isFile() && detectCadFileExtension(entry)) {
        files.push(full);
      }
    }
  } else {
    files.push(resolvedSource);
  }

  const rows: ReportRow[] = [];

  for (const filePath of files) {
    const fileName = path.basename(filePath);
    const ext = detectCadFileExtension(fileName);
    const raw = fs.readFileSync(filePath, 'utf8');
    const hash = computeSourceHash(raw);
    const inferredCode = extractProfileCodeFromFileName(fileName) ?? fileName;

    if (ext === 'csv') {
      const csvRes = loadCortizoProfilesFromCsv(raw);
      for (const rec of csvRes.records) {
        dbMassMap.set(rec.code, rec.weightGPerM);
      }
      rows.push({
        profileCode: `CSV (${csvRes.records.length} profilů)`,
        source: fileName,
        sourceHash: hash,
        loopCount: 0,
        areaMm2: 0,
        massFromShapeGPerM: 0,
        massFromDbGPerM: null,
        diffPct: null,
        status: csvRes.ok ? 'OK' : 'CHYBA',
        approximate: true,
        errors: csvRes.ok ? [] : csvRes.errors.map((e) => e.message),
      });
      continue;
    }

    if (ext === 'dxf') {
      const unitsInfo = detectDxfUnits(raw);
      const splineInfo = detectDxfSplines(raw);
      const res = importDxfCrossSections(raw, {
        fileName,
        knownProfileCodes: [...dbMassMap.keys()],
      });

      if (!res.ok || res.contours.length === 0) {
        rows.push({
          profileCode: inferredCode,
          source: fileName,
          sourceHash: hash,
          loopCount: 0,
          areaMm2: 0,
          massFromShapeGPerM: 0,
          massFromDbGPerM: dbMassMap.get(inferredCode) ?? null,
          diffPct: null,
          status: 'CHYBA',
          approximate: true,
          errors: [
            ...res.errors.map((e) => `${e.message} [${e.location.layer}]`),
            ...(splineInfo.note ? [splineInfo.note] : []),
          ],
        });
        continue;
      }

      for (const c of res.contours) {
        const code = c.profileCode ?? inferredCode;
        const props = computeSectionPropertiesFromCrossSection(c.crossSection);
        const dbMass = dbMassMap.get(code) ?? null;
        const acc = evaluateProfileMassAccuracy(props, dbMass, args.tolerancePct);
        rows.push({
          profileCode: code,
          source: fileName,
          sourceHash: hash,
          loopCount: c.loopCount,
          areaMm2: props.areaMm2,
          massFromShapeGPerM: props.massGPerM,
          massFromDbGPerM: dbMass,
          diffPct: acc.diffPct,
          status: acc.withinTolerance ? 'OK' : 'VAROVÁNÍ (approximate)',
          approximate: !acc.withinTolerance,
          errors: [
            ...(acc.warning ? [acc.warning] : []),
            ...(splineInfo.note ? [splineInfo.note] : []),
          ],
          sectionProps: props,
          provenance: {
            sourceKind: 'dxf',
            sourceName: fileName,
            sourceHash: hash,
            importedAtIso: new Date().toISOString(),
            unitsDetected: unitsInfo.units,
          },
        });
      }
      continue;
    }

    if (ext === 'step' || ext === 'stp' || ext === 'iges' || ext === 'igs') {
      const { loadOpenCascade } = await import('../src/kernel/backends/opencascade/occtLoader');
      const {
        extractProfileSectionFromIges,
        extractProfileSectionFromStep,
      } = await import('../src/kernel/backends/opencascade/profileSectionExtractor');
      const oc = await loadOpenCascade();
      const extracted =
        ext === 'step' || ext === 'stp'
          ? extractProfileSectionFromStep(oc, raw, fileName)
          : extractProfileSectionFromIges(oc, raw, fileName);

      if (!extracted.ok || !extracted.crossSection || !extracted.sectionProps) {
        rows.push({
          profileCode: inferredCode,
          source: fileName,
          sourceHash: hash,
          loopCount: 0,
          areaMm2: 0,
          massFromShapeGPerM: 0,
          massFromDbGPerM: dbMassMap.get(inferredCode) ?? null,
          diffPct: null,
          status: 'CHYBA',
          approximate: true,
          errors: [extracted.error ?? 'Extrakce průřezu selhala.'],
        });
        continue;
      }

      const dbMass = dbMassMap.get(inferredCode) ?? null;
      const acc = evaluateProfileMassAccuracy(extracted.sectionProps, dbMass, args.tolerancePct);
      rows.push({
        profileCode: inferredCode,
        source: fileName,
        sourceHash: hash,
        loopCount: 1 + extracted.crossSection.holes.length,
        areaMm2: extracted.sectionProps.areaMm2,
        massFromShapeGPerM: extracted.sectionProps.massGPerM,
        massFromDbGPerM: dbMass,
        diffPct: acc.diffPct,
        status: acc.withinTolerance ? 'OK' : 'VAROVÁNÍ (approximate)',
        approximate: !acc.withinTolerance,
        errors: acc.warning ? [acc.warning] : [],
        sectionProps: extracted.sectionProps,
        provenance: extracted.provenance,
      });
    }
  }

  console.table(
    rows.map((r) => ({
      Profil: r.profileCode,
      Zdroj: `${r.source} (#${r.sourceHash})`,
      Kontury: r.loopCount,
      'Plocha (mm²)': Number(r.areaMm2.toFixed(2)),
      'Hmotnost tvar (g/m)': Number(r.massFromShapeGPerM.toFixed(1)),
      'Hmotnost DB (g/m)': r.massFromDbGPerM !== null ? Number(r.massFromDbGPerM.toFixed(1)) : '—',
      'Odchylka (%)': r.diffPct !== null ? Number(r.diffPct.toFixed(2)) : '—',
      Výsledek: r.status,
      Chyby: r.errors.join(' | '),
    })),
  );

  const outResolved = path.resolve(args.outPath);
  fs.writeFileSync(
    outResolved,
    JSON.stringify(
      {
        schemaVersion: 1,
        tolerancePct: args.tolerancePct,
        generatedAtIso: new Date().toISOString(),
        profiles: rows,
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`Zapsán validovaný JSON: ${outResolved}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
