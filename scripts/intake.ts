import { runSupplierIntake } from '../src/data/intake';
import { DEFAULT_INTAKE_MASS_TOLERANCE_PCT } from '../src/data/supplierSpec';

const args = process.argv.slice(2);
const targetFolder = args.find((a) => !a.startsWith('--'));
const tolArgIdx = args.indexOf('--tolerance');
const rawTolArg = tolArgIdx >= 0 ? args[tolArgIdx + 1] : undefined;
const tolerancePct =
  rawTolArg !== undefined ? Number(rawTolArg) : DEFAULT_INTAKE_MASS_TOLERANCE_PCT;

if (!targetFolder) {
  console.error('Použití: npm run intake -- <složka> [--tolerance 3.0]');
  process.exit(2);
}

const report = runSupplierIntake(targetFolder, tolerancePct);
console.log(
  `=== Přejímka podkladů: ${report.folder} (tolerance ±${report.tolerancePct.toFixed(1)} %) ===`,
);
console.table(
  report.rows.map((r) => ({
    soubor: r.file,
    profil: r.profile,
    stav: r.statusLabel,
    duvod: r.reason,
  })),
);

if (report.issues.length > 0) {
  console.error('Validační hlášení:');
  for (const issue of report.issues) {
    console.error(`  [${issue.code ?? 'ISSUE'}] ${issue.path}: ${issue.message}`);
  }
}

if (!report.ok) {
  process.exit(1);
}
