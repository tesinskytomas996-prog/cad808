import fs from 'node:fs';
import path from 'node:path';
import { loadCortizoProfilesFromCsv, toProfileGeometryInput } from '../data/cortizo';
import { loadOpenCascade } from './backends/opencascade/occtLoader';
import { buildProfile } from './backends/opencascade/profileBuilder';

/**
 * CLI ověřovací skript pro B-Rep rekonstrukci všech profilů z Cortizo CSV (Krok 3 Cortizo).
 * Spuštění: npx tsx src/kernel/verify.ts [cesta-k-csv]
 */
const defaultPath = path.resolve(process.cwd(), 'Cortizo_profily_COR2000_COR60_COR70.xlsx.csv');
const inputPath = process.argv[2] ? path.resolve(process.cwd(), process.argv[2]) : defaultPath;

if (!fs.existsSync(inputPath)) {
  console.error(`Vstupní soubor nenalezen: ${inputPath}`);
  console.error('Připojte Cortizo_profily_COR2000_COR60_COR70.xlsx.csv nebo zadejte cestu jako argument.');
  process.exit(1);
}

const csvText = fs.readFileSync(inputPath, 'utf8');
const loaded = loadCortizoProfilesFromCsv(csvText);

if (loaded.records.length === 0) {
  console.error('V souboru nebyly nalezeny žádné validní profily.');
  process.exit(1);
}

const oc = await loadOpenCascade();
const lengthMm = 1000;
let succeeded = 0;
let failed = 0;
const failureReasons: Array<{ readonly code: string; readonly reason: string }> = [];

console.log(`=== Ověření B-Rep profilů (délka ${lengthMm} mm) ===`);
for (const rec of loaded.records) {
  const input = toProfileGeometryInput(rec);
  try {
    const built = buildProfile(oc, input, { lengthMm });
    try {
      const m = built.metadata;
      const dims = m.equivalentDimensions
        ? `${m.equivalentDimensions.depthMm.toFixed(1)}×${m.equivalentDimensions.widthMm.toFixed(1)}×${m.equivalentDimensions.wallThicknessMm.toFixed(2)} mm`
        : 'kontura';
      console.log(
        `OK | ${m.code} | ${m.source}${m.approximate ? ' (approx)' : ''} | ${dims} | ` +
          `V=${built.volumeMm3.toFixed(1)} mm³ | m=${m.computedWeightG.toFixed(2)} g | Δ=${m.relativeErrorPct.toFixed(4)} %`,
      );
      succeeded += 1;
    } finally {
      built.scope.dispose();
    }
  } catch (err) {
    failed += 1;
    const reason = err instanceof Error ? err.message : String(err);
    failureReasons.push({ code: rec.code, reason });
    console.log(`ERR | ${rec.code} | ${reason}`);
  }
}

console.log(`\nSouhrn: vytvořeno ${succeeded}, selhalo ${failed} z ${loaded.records.length} profilů.`);
if (failureReasons.length > 0) {
  console.log('Příčiny selhání:');
  for (const f of failureReasons) {
    console.log(`  - ${f.code}: ${f.reason}`);
  }
}
