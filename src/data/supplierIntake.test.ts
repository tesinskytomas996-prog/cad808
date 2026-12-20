import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runSupplierIntake } from './intake';
import { generateSupplierSpecMarkdown } from './supplierSpec';

describe('data/supplierSpec & intake (KROK 15)', () => {
  it('vygenerovaný soubor docs/SUPPLIER_DATA_SPEC.md přesně odpovídá kódu a schématům', () => {
    const specPath = path.resolve(process.cwd(), 'docs/SUPPLIER_DATA_SPEC.md');
    expect(fs.existsSync(specPath)).toBe(true);
    const disk = fs.readFileSync(specPath, 'utf8');
    expect(disk).toBe(generateSupplierSpecMarkdown());
    expect(disk).toContain('OUTER');
    expect(disk).toContain('CAVITY');
    expect(disk).toContain('EN AW-6063 T5');
    expect(disk).toContain('npm run intake');
  });

  it('přejímací skript ověří složku se správným i chybným DXF souborem', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-intake-'));
    try {
      const validDxf = [
        '0', 'SECTION', '2', 'HEADER',
        '9', '$ACADVER', '1', 'AC1015',
        '9', '$INSUNITS', '70', '4',
        '0', 'ENDSEC',
        '0', 'SECTION', '2', 'ENTITIES',
        '0', 'LWPOLYLINE', '8', 'OUTER', '90', '4', '70', '1',
        '10', '0', '20', '0', '10', '40', '20', '0', '10', '40', '20', '20', '10', '0', '20', '20',
        '0', 'ENDSEC', '0', 'EOF',
      ].join('\n');

      const badDxfNoOuter = [
        '0', 'SECTION', '2', 'HEADER',
        '9', '$INSUNITS', '70', '4',
        '0', 'ENDSEC',
        '0', 'SECTION', '2', 'ENTITIES',
        '0', 'LWPOLYLINE', '8', 'WRONG_LAYER', '90', '4', '70', '1',
        '10', '0', '20', '0', '10', '10', '20', '0', '10', '10', '20', '10', '10', '0', '20', '10',
        '0', 'ENDSEC', '0', 'EOF',
      ].join('\n');

      fs.writeFileSync(path.join(tmpDir, 'COR-GOOD.dxf'), validDxf, 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'COR-NOOUTER.dxf'), badDxfNoOuter, 'utf8');

      const report = runSupplierIntake(tmpDir, 3.0);
      expect(report.ok).toBe(false);
      const good = report.rows.find((r) => r.profile === 'COR-GOOD');
      const bad = report.rows.find((r) => r.profile === 'COR-NOOUTER');
      expect(good?.passed).toBe(true);
      expect(good?.statusLabel).toBe('SPLNĚNO');
      expect(bad?.passed).toBe(false);
      expect(bad?.statusLabel).toBe('NESPLNĚNO');
      expect(bad?.reason).toContain('OUTER');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ošetří neexistující složku, NaN toleranci i prázdné CSV přes ValidationIssue bez vyhození výjimky', () => {
    const missing = runSupplierIntake('/nonexistent-cad-intake-dir-xyz', 3.0);
    expect(missing.ok).toBe(false);
    expect(missing.issues[0]?.code).toBe('E_FOLDER_MISSING');
    expect(missing.issues[0]?.path).toBe('/folder');

    const badTol = runSupplierIntake('.', Number.NaN);
    expect(badTol.ok).toBe(false);
    expect(badTol.issues[0]?.code).toBe('E_INVALID_INPUT');
    expect(badTol.issues[0]?.path).toBe('/tolerancePct');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-intake-emptycsv-'));
    try {
      const emptyCsv = ['Titulek 1', 'Titulek 2', 'Titulek 3', 'Kód;Kategorie;PopisCZ;PopisES;Hmotnost;Povrch;Poznámka'].join('\n');
      fs.writeFileSync(path.join(tmpDir, 'empty.csv'), emptyCsv, 'utf8');
      const report = runSupplierIntake(tmpDir, 3.0);
      expect(report.ok).toBe(false);
      expect(report.issues[0]?.code).toBe('E_CSV_EMPTY');
      expect(report.issues[0]?.path).toContain('/files/empty.csv');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

