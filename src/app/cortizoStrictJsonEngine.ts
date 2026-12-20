import { z } from 'zod';
import { CORTIZO_BIM_SERIES_DEFAULTS } from '../data/cortizo';
import {
  FASTENER_LIBRARY,
  GASKET_MATERIAL_LIBRARY,
} from '../extensions/assembly/fastenerAndGasketLibrary';
import { CortizoProfileCatalogRegistry } from './cortizoCatalogRegistry';

/**
 * Tvrdá systémová instrukce připravená přímo pro Google AI Studio / externí LLM engine.
 * Vynucuje výhradně strojově zpracovatelný JSON bez jakéhokoliv volného textu,
 * striktní uzemnění na dodané katalogy Cortizo a vrácení chybového kódu při absenci dat.
 */
export const CORTIZO_SYSTEM_INSTRUCTION = `Jsi specializovaný technický engine na systémy Cortizo.
1. ZDROJ DAT: Čerpej výhradně z nahraných katalogů, technické dokumentace a tabulek Cortizo. Pokud požadovaná informace nebo konkrétní hodnota v dodaných datech chybí, nesmíš si ji vymýšlet ani odhadovat.
2. FORMÁT VÝSTUPU: Tvá odpověď musí být výhradně platný JSON objekt. Jakýkoliv volný text před nebo za JSON objektem, vysvětlení, komentáře či markdown bloky (\`\`\`json) jsou přísně zakázány.
3. ÚSPĚŠNÁ ODPOVĚĎ: Musí obsahovat přesně tyto klíče:
   - "status": "ok"
   - "id_profilu": string (přesný katalogový kód/ID profilu)
   - "rada_profilu": string (konkrétní systémová řada Cortizo)
   - "technicke_parametry": { "hloubka_mm": number, "hmotnost_g_na_m": number, "plocha_prurezu_mm2": number, "moment_setrvacnosti_ix_mm4": number, "uf_w_m2k": number }
   - "kovani": string[] (konkrétní spojovací prvky / kování z katalogu)
   - "tesneni": string[] (konkrétní těsnění a materiálová specifikace z katalogu)
   - "postup": string[] (technický postup montáže/zpracování podložený dokumentací)
4. CHYBĚJÍCÍ DATA: Pokud odpověď neznáš nebo požadovaná řada/parametr v nahraných dokumentech chybí, vrať výhradně:
   { "status": "error", "error_code": "ERR_MISSING_CATALOG_DATA", "missing_fields": ["..."] }`.trim();

export const CORTIZO_ERROR_CODES = [
  'ERR_MISSING_CATALOG_DATA',
  'ERR_INVALID_JSON_FORMAT',
  'ERR_FREE_TEXT_FORBIDDEN',
  'ERR_UNKNOWN_PROFILE_ID',
] as const;

export type CortizoEngineErrorCode = (typeof CORTIZO_ERROR_CODES)[number];

export const cortizoTechnicalParamsSchema = z
  .object({
    hloubka_mm: z.number().positive(),
    hmotnost_g_na_m: z.number().positive(),
    plocha_prurezu_mm2: z.number().positive(),
    moment_setrvacnosti_ix_mm4: z.number().positive(),
    uf_w_m2k: z.number().positive(),
  })
  .strict();

export const cortizoEngineSuccessSchema = z
  .object({
    status: z.literal('ok'),
    id_profilu: z.string().min(1),
    rada_profilu: z.string().min(1),
    technicke_parametry: cortizoTechnicalParamsSchema,
    kovani: z.array(z.string().min(1)).min(1),
    tesneni: z.array(z.string().min(1)).min(1),
    postup: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const cortizoEngineErrorSchema = z
  .object({
    status: z.literal('error'),
    error_code: z.enum(CORTIZO_ERROR_CODES),
    missing_fields: z.array(z.string().min(1)),
  })
  .strict();

export const cortizoEngineResponseSchema = z.discriminatedUnion('status', [
  cortizoEngineSuccessSchema,
  cortizoEngineErrorSchema,
]);

export type CortizoEngineSuccessResponse = z.infer<typeof cortizoEngineSuccessSchema>;
export type CortizoEngineErrorResponse = z.infer<typeof cortizoEngineErrorSchema>;
export type CortizoEngineResponse = z.infer<typeof cortizoEngineResponseSchema>;

export const CORTIZO_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  oneOf: [
    {
      required: [
        'status',
        'id_profilu',
        'rada_profilu',
        'technicke_parametry',
        'kovani',
        'tesneni',
        'postup',
      ],
      properties: {
        status: { const: 'ok' },
        id_profilu: { type: 'string' },
        rada_profilu: { type: 'string' },
        technicke_parametry: {
          type: 'object',
          additionalProperties: false,
          required: [
            'hloubka_mm',
            'hmotnost_g_na_m',
            'plocha_prurezu_mm2',
            'moment_setrvacnosti_ix_mm4',
            'uf_w_m2k',
          ],
          properties: {
            hloubka_mm: { type: 'number' },
            hmotnost_g_na_m: { type: 'number' },
            plocha_prurezu_mm2: { type: 'number' },
            moment_setrvacnosti_ix_mm4: { type: 'number' },
            uf_w_m2k: { type: 'number' },
          },
        },
        kovani: { type: 'array', items: { type: 'string' }, minItems: 1 },
        tesneni: { type: 'array', items: { type: 'string' }, minItems: 1 },
        postup: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
    },
    {
      required: ['status', 'error_code', 'missing_fields'],
      properties: {
        status: { const: 'error' },
        error_code: { type: 'string', enum: [...CORTIZO_ERROR_CODES] },
        missing_fields: { type: 'array', items: { type: 'string' } },
      },
    },
  ],
} as const;

function makeErrorResponse(
  error_code: CortizoEngineErrorCode,
  missing_fields: readonly string[],
): CortizoEngineErrorResponse {
  return {
    status: 'error',
    error_code,
    missing_fields: [...missing_fields],
  };
}

/**
 * Přísně parsuje a validuje výstup z AI Studio / Cortizo enginu.
 * - Zakazuje jakýkoliv volný text mimo čistý JSON objekt (včetně ```json fence).
 * - Ověřuje přesnou shodu klíčů a typů přes Zod `.strict()`.
 * - Křížově kontroluje `id_profilu` proti skutečně nahranému katalogu Cortizo.
 */
export function parseAndValidateCortizoJsonResponse(
  rawText: string,
  registry: CortizoProfileCatalogRegistry = new CortizoProfileCatalogRegistry(),
): CortizoEngineResponse {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return makeErrorResponse('ERR_FREE_TEXT_FORBIDDEN', ['json_object']);
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(trimmed);
  } catch {
    return makeErrorResponse('ERR_INVALID_JSON_FORMAT', ['valid_json']);
  }

  const result = cortizoEngineResponseSchema.safeParse(parsedUnknown);
  if (!result.success) {
    const missing = result.error.issues.map((i) => i.path.join('.') || 'root');
    return makeErrorResponse('ERR_INVALID_JSON_FORMAT', missing);
  }

  const responseData = result.data;
  if (responseData.status === 'error') {
    return responseData;
  }

  const normalizedId = responseData.id_profilu.toLowerCase();
  const known = registry
    .listAll()
    .some(
      (t) =>
        t.id.toLowerCase() === normalizedId ||
        t.code.toLowerCase() === normalizedId,
    );

  if (!known) {
    return makeErrorResponse('ERR_UNKNOWN_PROFILE_ID', [responseData.id_profilu]);
  }

  return responseData;
}

/**
 * Deterministicky vyhledá požadovaný profil striktně v nahraném katalogu Cortizo
 * a vrátí výhradně serializovaný JSON bez volného textu.
 */
export function queryCortizoCatalogStrictJson(
  profileIdOrCode: string,
  registry: CortizoProfileCatalogRegistry = new CortizoProfileCatalogRegistry(),
): string {
  const needle = profileIdOrCode.trim().toLowerCase();
  const template = registry
    .listAll()
    .find(
      (t) =>
        t.id.toLowerCase() === needle ||
        t.code.toLowerCase() === needle ||
        t.name.toLowerCase() === needle,
    );

  if (!template) {
    const err = makeErrorResponse('ERR_MISSING_CATALOG_DATA', [profileIdOrCode || 'id_profilu']);
    return JSON.stringify(err);
  }

  const { entry } = template;
  const isSliding = entry.slidingSpec.supportsLinearSlide;
  const primaryGasket = isSliding
    ? GASKET_MATERIAL_LIBRARY['brush-pile']
    : GASKET_MATERIAL_LIBRARY['epdm-60sha'];
  const screw = isSliding
    ? FASTENER_LIBRARY['metric-screw-m8']
    : FASTENER_LIBRARY['metric-screw-m6'];
  const anchor = FASTENER_LIBRARY['anchor-bolt-m10'];

  const response: CortizoEngineSuccessResponse = {
    status: 'ok',
    id_profilu: template.code,
    rada_profilu: template.name,
    technicke_parametry: {
      hloubka_mm: template.depthMm,
      hmotnost_g_na_m: template.weightGPerM,
      plocha_prurezu_mm2: entry.crossSectionMatrix.areaMm2,
      moment_setrvacnosti_ix_mm4: entry.crossSectionMatrix.inertiaIxMm4,
      uf_w_m2k: entry.crossSectionMatrix.nominalUfWPerM2K,
    },
    kovani: [
      `${screw.labelCs} (M_A = ${screw.recommendedTorqueNm} N·m)`,
      `${anchor.labelCs} (M_A = ${anchor.recommendedTorqueNm} N·m)`,
      `Prahový profil ${entry.thresholdProfileCode}`,
      `Nadsvětlíkový sloupek ${entry.fanlightTransomCode}`,
    ],
    tesneni: [
      `${entry.gasketProfileCode} (nominální stlačení ${entry.gasketNominalCompressionMm} mm)`,
      `${primaryGasket.labelCs} (λ = ${primaryGasket.thermalConductivityWPerMK} W/m·K)`,
    ],
    postup: [
      `Ověřit katalogový řez profilu ${template.name} (${template.code}), hloubka ${template.depthMm} mm.`,
      `Připravit spojovací prvky: ${screw.labelCs} s momentem ${screw.recommendedTorqueNm} N·m.`,
      `Osadit těsnění ${entry.gasketProfileCode} se stlačením ${entry.gasketNominalCompressionMm} mm.`,
      isSliding
        ? `Seřídit ${entry.slidingSpec.defaultTrackCount} kolejnice a koncové dorazy (${entry.slidingSpec.endStopBufferMm} mm).`
        : 'Zkontrolovat rohovou vazbu a utěsnění spáry před kotvením rámu.',
    ],
  };

  return JSON.stringify(response);
}

/**
 * Přesná systémová instrukce ve formátu JSON určená do sekce System Instructions.
 * Vynucuje přesně 3 klíče (`profil_nazev`, `technicka_specifikace`, `postup_montaze`),
 * čerpání výhradně z nahraných dokumentů a hodnotu `0` u každého chybějícího pole.
 */
export const CORTIZO_SYSTEM_INSTRUCTION_JSON = {
  role: 'Technický expert na hliníkové systémy Cortizo',
  instruction:
    'Odpovídej výhradně ve formátu JSON. Používej přesně tyto klíče: profil_nazev, technicka_specifikace, postup_montaze. Data čerpej pouze z nahraných dokumentů. Pokud informace chybí, u pole uveď 0. Jakýkoliv volný text mimo JSON je zakázán.',
} as const;

export const CORTIZO_SYSTEM_INSTRUCTION_JSON_STRING = JSON.stringify(
  CORTIZO_SYSTEM_INSTRUCTION_JSON,
);

export const cortizoFlatResponseSchema = z
  .object({
    profil_nazev: z.union([z.string().min(1), z.literal(0)]),
    technicka_specifikace: z.union([
      z.string().min(1),
      z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
      z.literal(0),
    ]),
    postup_montaze: z.union([
      z.string().min(1),
      z.array(z.string().min(1)).min(1),
      z.literal(0),
    ]),
  })
  .strict();

export type CortizoFlatResponse = z.infer<typeof cortizoFlatResponseSchema>;

export const CORTIZO_FLAT_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['profil_nazev', 'technicka_specifikace', 'postup_montaze'],
  properties: {
    profil_nazev: { anyOf: [{ type: 'string', minLength: 1 }, { const: 0 }] },
    technicka_specifikace: {
      anyOf: [
        { type: 'string', minLength: 1 },
        { type: 'object' },
        { const: 0 },
      ],
    },
    postup_montaze: {
      anyOf: [
        { type: 'string', minLength: 1 },
        { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 },
        { const: 0 },
      ],
    },
  },
} as const;

/**
 * Přísně parsuje a validuje výstup ve 3-klíčovém JSON formátu
 * (`profil_nazev`, `technicka_specifikace`, `postup_montaze`).
 * Zakazuje jakýkoliv volný text mimo čistý JSON objekt a cizí klíče.
 */
export function parseAndValidateCortizoFlatJsonResponse(
  rawText: string,
): { readonly ok: true; readonly data: CortizoFlatResponse } | { readonly ok: false; readonly error_code: CortizoEngineErrorCode } {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return { ok: false, error_code: 'ERR_FREE_TEXT_FORBIDDEN' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error_code: 'ERR_INVALID_JSON_FORMAT' };
  }

  const res = cortizoFlatResponseSchema.safeParse(parsed);
  if (!res.success) {
    return { ok: false, error_code: 'ERR_INVALID_JSON_FORMAT' };
  }

  return { ok: true, data: res.data };
}

/**
 * Vrátí výhradně serializovaný JSON se 3 klíči (`profil_nazev`, `technicka_specifikace`,
 * `postup_montaze`). Pokud profil v nahraném katalogu chybí, u všech polí uvede `0`.
 */
export function queryCortizoFlatStrictJson(
  profileIdOrCode: string,
  registry: CortizoProfileCatalogRegistry = new CortizoProfileCatalogRegistry(),
): string {
  const needle = profileIdOrCode.trim().toLowerCase();
  const template = registry
    .listAll()
    .find(
      (t) =>
        t.id.toLowerCase() === needle ||
        t.code.toLowerCase() === needle ||
        t.name.toLowerCase() === needle,
    );

  if (!template) {
    const empty: CortizoFlatResponse = {
      profil_nazev: 0,
      technicka_specifikace: 0,
      postup_montaze: 0,
    };
    return JSON.stringify(empty);
  }

  const { entry } = template;
  const isSliding = entry.slidingSpec.supportsLinearSlide;
  const screw = isSliding
    ? FASTENER_LIBRARY['metric-screw-m8']
    : FASTENER_LIBRARY['metric-screw-m6'];

  const response: CortizoFlatResponse = {
    profil_nazev: `${template.name} (${template.code})`,
    technicka_specifikace: {
      kod_profilu: template.code,
      hloubka_mm: template.depthMm,
      hmotnost_g_na_m: template.weightGPerM,
      plocha_prurezu_mm2: entry.crossSectionMatrix.areaMm2,
      moment_setrvacnosti_ix_mm4: entry.crossSectionMatrix.inertiaIxMm4,
      uf_w_m2k: entry.crossSectionMatrix.nominalUfWPerM2K,
      tesneni_kod: entry.gasketProfileCode,
      prah_kod: entry.thresholdProfileCode,
    },
    postup_montaze: [
      `Ověřit řez profilu ${template.name} (${template.code}), hloubka ${template.depthMm} mm.`,
      `Spojit prvky pomocí ${screw.labelCs} (M_A = ${screw.recommendedTorqueNm} N·m).`,
      `Osadit těsnění ${entry.gasketProfileCode} (stlačení ${entry.gasketNominalCompressionMm} mm).`,
      isSliding
        ? `Seřídit ${entry.slidingSpec.defaultTrackCount} kolejnice a koncové dorazy (${entry.slidingSpec.endStopBufferMm} mm).`
        : 'Zkontrolovat rohovou vazbu a těsnost před kotvením.',
    ],
  };

  return JSON.stringify(response);
}

/**
 * Finální systémová instrukce pro režim čistého datového extraktoru s validačními
 * pravidly proti halucinacím mimo nahrané katalogy Cortizo.
 */
export const CORTIZO_EXTRACTOR_SYSTEM_INSTRUCTION = `Jsi technický expert na hliníkové systémy Cortizo.
Tvá odpověď musí být striktně ve formátu JSON s těmito klíči: profil_id, nazev, technicka_specifikace, postup_montaze.
VALIDAČNÍ PRAVIDLA:
1. Data ber výhradně z nahraných dokumentů a katalogů Cortizo. Nesmíš si vymýšlet ani doplňovat parametry mimo poskytnutý kontext.
2. Pokud požadovaná informace v datech chybí, u daného pole uveď přesně 0.
3. Jakýkoliv volný text mimo JSON objekt (komentáře, vysvětlení, markdown bloky) je zakázán.`.trim();

export const cortizoExtractorResponseSchema = z
  .object({
    profil_id: z.union([z.string().min(1), z.literal(0)]),
    nazev: z.union([z.string().min(1), z.literal(0)]),
    technicka_specifikace: z.union([
      z.string().min(1),
      z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
      z.literal(0),
    ]),
    postup_montaze: z.union([
      z.string().min(1),
      z.array(z.string().min(1)).min(1),
      z.literal(0),
    ]),
  })
  .strict();

export type CortizoExtractorResponse = z.infer<typeof cortizoExtractorResponseSchema>;

export interface ExtractedCortizoCadParameters {
  readonly profileId: string | 0;
  readonly name: string | 0;
  readonly frameDepthMm: number | 0;
  readonly sashDepthMm: number | 0;
  readonly ufWPerM2K: number | 0;
  readonly glazingMaxThicknessMm: number | 0;
  readonly assemblySteps: readonly string[] | 0;
}

export type CortizoExtractionOutcome =
  | {
      readonly ok: true;
      readonly raw: CortizoExtractorResponse;
      readonly cadParams: ExtractedCortizoCadParameters;
    }
  | {
      readonly ok: false;
      readonly error_code: CortizoEngineErrorCode;
      readonly details: string;
    };

function findBimSeriesByQuery(query: string) {
  const needle = query.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const [key, spec] of Object.entries(CORTIZO_BIM_SERIES_DEFAULTS)) {
    const keyLower = key.toLowerCase();
    const compactKey = keyLower.replace(/[^a-z0-9]/g, '');
    const compactNeedle = needle.replace(/[^a-z0-9]/g, '');
    if (
      keyLower === needle ||
      keyLower.startsWith(needle) ||
      (compactNeedle.length >= 4 && compactKey.startsWith(compactNeedle)) ||
      spec.seriesName.toLowerCase() === needle
    ) {
      return { key, spec };
    }
  }
  return null;
}

/**
 * Deterministicky vyhledá profil v nahraném katalogu i BIM knihovně Cortizo
 * (včetně COR 70 / COR 70 Evolution) a vrátí striktní JSON se 4 klíči.
 * Pro neznámý profil vrátí 0 u všech polí.
 */
export function queryCortizoExtractorStrictJson(
  profileIdOrQuery: string,
  registry: CortizoProfileCatalogRegistry = new CortizoProfileCatalogRegistry(),
): string {
  const needle = profileIdOrQuery.trim().toLowerCase();
  const catalogMatch = registry
    .listAll()
    .find(
      (t) =>
        t.id.toLowerCase() === needle ||
        t.code.toLowerCase() === needle ||
        t.name.toLowerCase() === needle,
    );

  if (catalogMatch) {
    const { entry } = catalogMatch;
    const isSliding = entry.slidingSpec.supportsLinearSlide;
    const screw = isSliding
      ? FASTENER_LIBRARY['metric-screw-m8']
      : FASTENER_LIBRARY['metric-screw-m6'];
    const payload: CortizoExtractorResponse = {
      profil_id: catalogMatch.systemKey,
      nazev: `Cortizo ${catalogMatch.name} (${catalogMatch.code})`,
      technicka_specifikace: {
        hloubka_ramu_mm: catalogMatch.depthMm,
        hmotnost_g_na_m: catalogMatch.weightGPerM,
        plocha_prurezu_mm2: entry.crossSectionMatrix.areaMm2,
        uf_w_m2k: entry.crossSectionMatrix.nominalUfWPerM2K,
        tesneni_kod: entry.gasketProfileCode,
      },
      postup_montaze: [
        `Ověřit řez profilu ${catalogMatch.name} (${catalogMatch.code}), hloubka ${catalogMatch.depthMm} mm.`,
        `Spojit prvky pomocí ${screw.labelCs} (M_A = ${screw.recommendedTorqueNm} N·m).`,
        `Osadit těsnění ${entry.gasketProfileCode} (stlačení ${entry.gasketNominalCompressionMm} mm).`,
      ],
    };
    return JSON.stringify(payload);
  }

  const bimMatch = findBimSeriesByQuery(profileIdOrQuery);
  if (bimMatch) {
    const { key, spec } = bimMatch;
    const idSlug = key.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/-EVOLUTION$/, '');
    const payload: CortizoExtractorResponse = {
      profil_id: idSlug,
      nazev: `Cortizo ${spec.seriesName}`,
      technicka_specifikace: {
        hloubka_ramu_mm: spec.frameDepthMm,
        hloubka_kridla_mm: spec.sashDepthMm,
        max_tloustka_skla_mm: spec.glazingMaxThicknessMm,
        ptm_mm: spec.thermalBreak.stripWidthMm,
        uf_w_m2k: spec.thermalBreak.ufValueWPerM2K,
        slitina: `${spec.material.alloy} ${spec.material.temper}`,
        tesneni_stredove: spec.gaskets.centralGasketType,
        tesneni_zasklivaci: spec.gaskets.glazingGasketType,
      },
      postup_montaze: [
        `Připravit obvodový rám řady ${key} (hloubka rámu ${spec.frameDepthMm} mm, křídlo ${spec.sashDepthMm} mm).`,
        `Ověřit tepelný most ${spec.thermalBreak.stripMaterial} (${spec.thermalBreak.stripWidthMm} mm) a počet komor (${spec.bRepAttributes.chamberCount}).`,
        `Osadit těsnění (${spec.gaskets.centralGasketType} / ${spec.gaskets.glazingGasketType}) a zasklít do max. tloušťky ${spec.glazingMaxThicknessMm} mm.`,
      ],
    };
    return JSON.stringify(payload);
  }

  const empty: CortizoExtractorResponse = {
    profil_id: 0,
    nazev: 0,
    technicka_specifikace: 0,
    postup_montaze: 0,
  };
  return JSON.stringify(empty);
}

/**
 * Validuje JSON výstup z AI Studio / extraktoru proti katalogům Cortizo
 * (ochrana proti halucinacím) a rovnou vytáhne typované parametry pro CAD / výrobu.
 */
export function parseAndExtractCortizoParams(
  rawText: string,
  registry: CortizoProfileCatalogRegistry = new CortizoProfileCatalogRegistry(),
): CortizoExtractionOutcome {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return {
      ok: false,
      error_code: 'ERR_FREE_TEXT_FORBIDDEN',
      details: 'Výstup obsahuje volný text mimo čistý JSON objekt.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      error_code: 'ERR_INVALID_JSON_FORMAT',
      details: 'Výstup není validní JSON.',
    };
  }

  const check = cortizoExtractorResponseSchema.safeParse(parsed);
  if (!check.success) {
    return {
      ok: false,
      error_code: 'ERR_INVALID_JSON_FORMAT',
      details: check.error.issues.map((i) => i.path.join('.') || 'root').join(', '),
    };
  }

  const raw = check.data;
  if (raw.profil_id !== 0) {
    const pid = raw.profil_id.toLowerCase();
    const inCatalog = registry
      .listAll()
      .some(
        (t) =>
          t.id.toLowerCase() === pid ||
          t.code.toLowerCase() === pid ||
          t.systemKey.toLowerCase() === pid,
      );
    const inBim = findBimSeriesByQuery(raw.profil_id) !== null;
    if (!inCatalog && !inBim) {
      return {
        ok: false,
        error_code: 'ERR_UNKNOWN_PROFILE_ID',
        details: `Profil "${raw.profil_id}" nebyl nalezen v katalogu ani BIM knihovně Cortizo.`,
      };
    }
  }

  const specObj =
    typeof raw.technicka_specifikace === 'object' && raw.technicka_specifikace !== null
      ? raw.technicka_specifikace
      : null;

  const numField = (key: string): number | 0 => {
    const v = specObj?.[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  };

  const steps: readonly string[] | 0 = Array.isArray(raw.postup_montaze)
    ? raw.postup_montaze
    : typeof raw.postup_montaze === 'string'
      ? [raw.postup_montaze]
      : 0;

  return {
    ok: true,
    raw,
    cadParams: {
      profileId: raw.profil_id,
      name: raw.nazev,
      frameDepthMm: numField('hloubka_ramu_mm'),
      sashDepthMm: numField('hloubka_kridla_mm'),
      ufWPerM2K: numField('uf_w_m2k'),
      glazingMaxThicknessMm: numField('max_tloustka_skla_mm'),
      assemblySteps: steps,
    },
  };
}
