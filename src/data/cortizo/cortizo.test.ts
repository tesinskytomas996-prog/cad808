import { describe, expect, it } from 'vitest';
import {
  ALUMINUM_DENSITY_G_PER_CM3,
  loadCortizoProfilesFromCsv,
  parseCzechNumber,
} from './index';

const VALID_SAMPLE_CSV = [
  'Katalog hliníkových profilů Cortizo',
  'Systémy COR 2000, COR 60, COR 70',
  'Export pro parametrický CAD',
  'Kód profilu,Kategorie,Český popis,Originální popis (ES),Hmotnost (g/m),Povrch (dm²/m),Poznámka',
  'COR-6022,COR 60 – Okenní rám,Okenní rám 60 mm,Marco ventana 60,"1 028,70","32,40","Hloubka 60 mm, PTM 24 mm"',
  '770297,COR 70 – Zasklívací lišta,Zasklívací lišta,Junquillo,"245,10","11,20","Hloubka 22 mm"',
  'CELKEM,,2 profily,,"1 273,80","43,60",',
].join('\n');

describe('data/cortizo', () => {
  it('správně parsuje české číslo s mezerou i desetinnou čárkou', () => {
    expect(parseCzechNumber('1 028,70')).toBeCloseTo(1028.7, 6);
    expect(parseCzechNumber('1\u00A0245,5')).toBeCloseTo(1245.5, 6);
    expect(parseCzechNumber('')).toBeNull();
    expect(parseCzechNumber('abc')).toBeNull();
  });

  it('načte platný CSV vstup, odvodí systém/typ a přeskočí souhrnný řádek CELKEM', () => {
    const res = loadCortizoProfilesFromCsv(VALID_SAMPLE_CSV);
    expect(res.ok).toBe(true);
    expect(res.records).toHaveLength(2);

    const first = res.records[0];
    expect(first?.code).toBe('COR-6022');
    expect(first?.system).toBe('COR 60');
    expect(first?.type).toBe('Okenní rám');
    expect(first?.weightGPerM).toBeCloseTo(1028.7, 5);
    expect(first?.surfaceDm2PerM).toBeCloseTo(32.4, 5);
    expect(first?.depthMm).toBe(60);
    expect(first?.ptmMm).toBe(24);
    expect(first?.crossSection).toBeUndefined();
    expect((first?.weightGPerM ?? 0) / ALUMINUM_DENSITY_G_PER_CM3).toBeCloseTo(381.0, 1);

    const second = res.records[1];
    expect(second?.code).toBe('770297');
    expect(second?.system).toBe('COR 70');
    expect(res.records.some((r) => r.code.toUpperCase().includes('CELKEM'))).toBe(false);
  });

  it('odhalí chybějící hmotnost srozumitelnou českou chybou', () => {
    const csv = [
      'Titulek 1',
      'Titulek 2',
      'Titulek 3',
      'Kód profilu,Kategorie,Český popis,Originální popis (ES),Hmotnost (g/m),Povrch (dm²/m),Poznámka',
      'COR-2022,COR 2000 – Rám,Rám,Marco,,"25,00",',
    ].join('\n');

    const res = loadCortizoProfilesFromCsv(csv);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.path.includes('weightGPerM'))).toBe(true);
      expect(res.errors[0]?.message).toContain('hmotnost');
    }
  });

  it('odhalí duplicitní kód profilu', () => {
    const csv = [
      'Titulek 1',
      'Titulek 2',
      'Titulek 3',
      'Kód profilu,Kategorie,Český popis,Originální popis (ES),Hmotnost (g/m),Povrch (dm²/m),Poznámka',
      'COR-6022,COR 60 – Rám,Rám A,Marco A,"900,00","28,00",',
      'COR-6022,COR 60 – Rám,Rám B,Marco B,"950,00","30,00",',
    ].join('\n');

    const res = loadCortizoProfilesFromCsv(csv);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('duplicitní kód'))).toBe(true);
    }
  });

  it('zachytí neplausibilní hmotnost mimo rozsah plochy průřezu', () => {
    const csv = [
      'Titulek 1',
      'Titulek 2',
      'Titulek 3',
      'Kód profilu,Kategorie,Český popis,Originální popis (ES),Hmotnost (g/m),Povrch (dm²/m),Poznámka',
      'COR-9999,COR 70 – Test,Příliš lehký,Test,"10,00","10,00",',
    ].join('\n');

    const res = loadCortizoProfilesFromCsv(csv);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('mimo obvyklý rozsah'))).toBe(true);
    }
  });
});
