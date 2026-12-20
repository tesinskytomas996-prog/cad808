import { describe, expect, it } from 'vitest';
import {
  CORTIZO_EXTRACTOR_SYSTEM_INSTRUCTION,
  CORTIZO_SYSTEM_INSTRUCTION,
  CORTIZO_SYSTEM_INSTRUCTION_JSON,
  CORTIZO_SYSTEM_INSTRUCTION_JSON_STRING,
  parseAndExtractCortizoParams,
  parseAndValidateCortizoFlatJsonResponse,
  parseAndValidateCortizoJsonResponse,
  queryCortizoCatalogStrictJson,
  queryCortizoExtractorStrictJson,
  queryCortizoFlatStrictJson,
} from './app/cortizoStrictJsonEngine';

describe('Cortizo Strict JSON Engine & System Instruction', () => {
  it('definuje přísnou systémovou instrukci zakazující volný text a halucinace', () => {
    expect(CORTIZO_SYSTEM_INSTRUCTION).toContain('Cortizo');
    expect(CORTIZO_SYSTEM_INSTRUCTION).toContain('JSON');
    expect(CORTIZO_SYSTEM_INSTRUCTION).toContain('ERR_MISSING_CATALOG_DATA');
    expect(CORTIZO_SYSTEM_INSTRUCTION).toContain('id_profilu');
    expect(CORTIZO_SYSTEM_INSTRUCTION).toContain('kovani');
    expect(CORTIZO_SYSTEM_INSTRUCTION).toContain('tesneni');
    expect(CORTIZO_SYSTEM_INSTRUCTION).toContain('postup');
  });

  it('definuje finální extraktor instrukci a extrahuje reálné parametry COR 70 pro CAD/výrobu', () => {
    expect(CORTIZO_EXTRACTOR_SYSTEM_INSTRUCTION).toContain('profil_id');
    expect(CORTIZO_EXTRACTOR_SYSTEM_INSTRUCTION).toContain('nazev');
    expect(CORTIZO_EXTRACTOR_SYSTEM_INSTRUCTION).toContain('technicka_specifikace');
    expect(CORTIZO_EXTRACTOR_SYSTEM_INSTRUCTION).toContain('postup_montaze');
    expect(CORTIZO_EXTRACTOR_SYSTEM_INSTRUCTION).toContain('0');

    const rawJson = queryCortizoExtractorStrictJson('COR 70');
    const extracted = parseAndExtractCortizoParams(rawJson);

    expect(extracted.ok).toBe(true);
    if (extracted.ok) {
      expect(extracted.cadParams.profileId).toBe('COR-70');
      expect(extracted.cadParams.frameDepthMm).toBe(70);
      expect(extracted.cadParams.sashDepthMm).toBe(78);
      expect(extracted.cadParams.ufWPerM2K).toBe(1.2);
      expect(extracted.cadParams.glazingMaxThicknessMm).toBe(55);
      expect(Array.isArray(extracted.cadParams.assemblySteps)).toBe(true);
    }

    // Neznámý profil vrátí 0 u všech polí
    const missingExtracted = parseAndExtractCortizoParams(
      queryCortizoExtractorStrictJson('COR-UNKNOWN-999'),
    );
    expect(missingExtracted.ok).toBe(true);
    if (missingExtracted.ok) {
      expect(missingExtracted.raw).toEqual({
        profil_id: 0,
        nazev: 0,
        technicka_specifikace: 0,
        postup_montaze: 0,
      });
      expect(missingExtracted.cadParams.frameDepthMm).toBe(0);
    }

    // Halucinované profil_id mimo katalogy musí validační vrstva odmítnout
    const fakeRes = parseAndExtractCortizoParams(
      JSON.stringify({
        profil_id: 'COR-HALLUCINATED-555',
        nazev: 'Vymyšlený profil',
        technicka_specifikace: { hloubka_ramu_mm: 99 },
        postup_montaze: ['Krok 1'],
      }),
    );
    expect(fakeRes.ok).toBe(false);
    if (!fakeRes.ok) {
      expect(fakeRes.error_code).toBe('ERR_UNKNOWN_PROFILE_ID');
    }
  });

  it('definuje JSON systémovou instrukci pro 3 přesná pole a fallback 0', () => {
    expect(CORTIZO_SYSTEM_INSTRUCTION_JSON.role).toBe(
      'Technický expert na hliníkové systémy Cortizo',
    );
    expect(CORTIZO_SYSTEM_INSTRUCTION_JSON.instruction).toContain('profil_nazev');
    expect(CORTIZO_SYSTEM_INSTRUCTION_JSON.instruction).toContain('technicka_specifikace');
    expect(CORTIZO_SYSTEM_INSTRUCTION_JSON.instruction).toContain('postup_montaze');
    expect(CORTIZO_SYSTEM_INSTRUCTION_JSON.instruction).toContain('0');
    expect(JSON.parse(CORTIZO_SYSTEM_INSTRUCTION_JSON_STRING)).toEqual(
      CORTIZO_SYSTEM_INSTRUCTION_JSON,
    );
  });

  it('vrací validní 3-klíčový JSON z katalogu nebo 0 pro chybějící data', () => {
    const okRaw = queryCortizoFlatStrictJson('cor-4200');
    const okParsed = parseAndValidateCortizoFlatJsonResponse(okRaw);
    expect(okParsed.ok).toBe(true);
    if (okParsed.ok) {
      expect(okParsed.data.profil_nazev).toBe('COR 4200 (4201)');
      expect(okParsed.data.technicka_specifikace).not.toBe(0);
      expect(Array.isArray(okParsed.data.postup_montaze)).toBe(true);
    }

    const missingRaw = queryCortizoFlatStrictJson('NEEXISTUJICI-PROFIL');
    const missingParsed = parseAndValidateCortizoFlatJsonResponse(missingRaw);
    expect(missingParsed).toEqual({
      ok: true,
      data: {
        profil_nazev: 0,
        technicka_specifikace: 0,
        postup_montaze: 0,
      },
    });

    expect(
      parseAndValidateCortizoFlatJsonResponse('Volný text {"profil_nazev":0,"technicka_specifikace":0,"postup_montaze":0}'),
    ).toEqual({ ok: false, error_code: 'ERR_FREE_TEXT_FORBIDDEN' });
  });

  it('vrací validní JSON z katalogu Cortizo pro existující systém bez volného textu', () => {
    const raw = queryCortizoCatalogStrictJson('cor-vision');
    const parsed = parseAndValidateCortizoJsonResponse(raw);

    expect(parsed.status).toBe('ok');
    if (parsed.status === 'ok') {
      expect(parsed.id_profilu).toBe('7401');
      expect(parsed.rada_profilu).toBe('COR Vision');
      expect(parsed.technicke_parametry.hloubka_mm).toBe(116);
      expect(parsed.kovani.length).toBeGreaterThan(0);
      expect(parsed.tesneni.length).toBeGreaterThan(0);
      expect(parsed.postup.length).toBeGreaterThan(0);
    }
  });

  it('vrací chybový kód ERR_MISSING_CATALOG_DATA pro neznámý profil', () => {
    const raw = queryCortizoCatalogStrictJson('COR-99999-UNKNOWN');
    const parsed = parseAndValidateCortizoJsonResponse(raw);

    expect(parsed).toEqual({
      status: 'error',
      error_code: 'ERR_MISSING_CATALOG_DATA',
      missing_fields: ['COR-99999-UNKNOWN'],
    });
  });

  it('odmítne jakýkoliv volný text mimo JSON objekt a smyšlené ID profilu', () => {
    const withProse = 'Zde je odpověď:\n{"status":"ok"}';
    expect(parseAndValidateCortizoJsonResponse(withProse)).toEqual({
      status: 'error',
      error_code: 'ERR_FREE_TEXT_FORBIDDEN',
      missing_fields: ['json_object'],
    });

    const hallucinated = JSON.stringify({
      status: 'ok',
      id_profilu: 'FAKE-999',
      rada_profilu: 'COR Fake',
      technicke_parametry: {
        hloubka_mm: 50,
        hmotnost_g_na_m: 1000,
        plocha_prurezu_mm2: 350,
        moment_setrvacnosti_ix_mm4: 100000,
        uf_w_m2k: 2.0,
      },
      kovani: ['šroub'],
      tesneni: ['EPDM'],
      postup: ['montáž'],
    });

    expect(parseAndValidateCortizoJsonResponse(hallucinated)).toEqual({
      status: 'error',
      error_code: 'ERR_UNKNOWN_PROFILE_ID',
      missing_fields: ['FAKE-999'],
    });
  });
});
