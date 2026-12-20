import fs from 'node:fs';
import path from 'node:path';
import { ALUMINUM_DENSITY_G_PER_CM3, loadCortizoProfilesFromCsv } from './cortizo';

/**
 * CLI ověřovací skript pro reálný soubor Cortizo_profily_COR2000_COR60_COR70.xlsx.csv (Krok 2).
 * Spuštění: npx tsx src/data/verify.ts [cesta-k-csv]
 */
const defaultPath = path.resolve(process.cwd(), 'Cortizo_profily_COR2000_COR60_COR70.xlsx.csv');
const inputPath = process.argv[2] ? path.resolve(process.cwd(), process.argv[2]) : defaultPath;

if (!fs.existsSync(inputPath)) {
  console.error(`Vstupní soubor nenalezen: ${inputPath}`);
  console.error('Připojte soubor Cortizo_profily_COR2000_COR60_COR70.xlsx.csv do kořene projektu nebo zadejte cestu jako argument.');
  process.exit(1);
}

const csvText = fs.readFileSync(inputPath, 'utf8');
const result = loadCortizoProfilesFromCsv(csvText);

const bySystem = new Map<string, number>();
const byType = new Map<string, number>();

for (const rec of result.records) {
  bySystem.set(rec.system, (bySystem.get(rec.system) ?? 0) + 1);
  byType.set(rec.type, (byType.get(rec.type) ?? 0) + 1);
}

console.log(`=== Ověření Cortizo CSV: ${path.basename(inputPath)} ===`);
console.log(`Validních profilů: ${result.records.length}`);
console.log(`Přeskočených řádků (titulek/hlavička/CELKEM/prázdné): ${result.skippedRows}`);
console.log(`Chyb validace: ${result.ok ? 0 : result.errors.length}`);

console.log('\nPočty podle systému:');
for (const [system, count] of bySystem.entries()) {
  console.log(`  - ${system}: ${count}`);
}

console.log('\nPočty podle typu:');
for (const [type, count] of byType.entries()) {
  console.log(`  - ${type}: ${count}`);
}

const suspicious = result.records.filter((r) => {
  const area = r.weightGPerM / ALUMINUM_DENSITY_G_PER_CM3;
  return area < 80 || area > 2500 || !r.depthMm;
});

if (suspicious.length > 0) {
  console.log(`\nPodezřelé / neúplné záznamy (${suspicious.length}):`);
  console.table(
    suspicious.slice(0, 25).map((r) => ({
      code: r.code,
      system: r.system,
      weightGPerM: r.weightGPerM,
      areaMm2: Math.round((r.weightGPerM / ALUMINUM_DENSITY_G_PER_CM3) * 10) / 10,
      surfaceDm2PerM: r.surfaceDm2PerM,
      depthMm: r.depthMm ?? 'chybí',
    })),
  );
}

if (!result.ok) {
  console.log('\nNalezené chyby:');
  for (const err of result.errors) {
    console.log(`  [${err.path}] ${err.message}`);
  }
  process.exit(1);
}
