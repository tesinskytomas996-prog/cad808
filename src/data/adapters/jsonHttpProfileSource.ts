import { z } from 'zod';
import {
  ALUMINUM_DENSITY_G_PER_CM3,
  profileRecordSchema,
  type ProfileRecord,
} from '../cortizo/schema';

/**
 * Obecný konfigurovatelný JSON/HTTP adaptér pro API výrobce (KROK 11).
 *
 * VÝSLOVNĚ OZNAČENO:
 * - Toto je pouze obecný adaptér bez jakýchkoli vymyšlených endpointů nebo přihlašovacích údajů.
 * - URL, způsob autentizace (pouze název hlavičky / Bearer token dodaný volajícím)
 *   i mapování polí dodává uživatel v konfiguračním souboru.
 */

export const jsonHttpSourceConfigSchema = z.object({
  id: z.string().min(1),
  url: z.string().url('URL musí být platná HTTP/HTTPS adresa.'),
  method: z.enum(['GET', 'POST']).default('GET'),
  auth: z
    .object({
      kind: z.enum(['none', 'bearer', 'api-key-header']),
      headerName: z.string().min(1).optional(),
      tokenEnvVar: z.string().min(1).optional(),
    })
    .default({ kind: 'none' }),
  itemsPath: z.string().default(''),
  fieldMapping: z.object({
    code: z.string().min(1),
    category: z.string().min(1).optional(),
    system: z.string().min(1).optional(),
    type: z.string().min(1).optional(),
    descriptionCs: z.string().min(1).optional(),
    weightGPerM: z.string().min(1),
    surfaceDm2PerM: z.string().min(1).optional(),
    depthMm: z.string().min(1).optional(),
  }),
});

export type JsonHttpSourceConfig = z.infer<typeof jsonHttpSourceConfigSchema>;

function readByPath(obj: unknown, path: string): unknown {
  if (!path.trim()) return obj;
  const parts = path.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/**
 * Zparsuje libovolnou JSON odpověď podle mapování polí z konfigurace do validovaných `ProfileRecord`.
 */
export function mapJsonPayloadToProfiles(
  payload: unknown,
  config: JsonHttpSourceConfig,
): {
  readonly ok: boolean;
  readonly records: readonly ProfileRecord[];
  readonly errors: readonly string[];
} {
  const rawItems = readByPath(payload, config.itemsPath);
  if (!Array.isArray(rawItems)) {
    return {
      ok: false,
      records: [],
      errors: [`JSON odpověď na cestě "${config.itemsPath || '<root>'}" není pole položek.`],
    };
  }

  const records: ProfileRecord[] = [];
  const errors: string[] = [];
  const m = config.fieldMapping;

  rawItems.forEach((item, idx) => {
    const code = String(readByPath(item, m.code) ?? '').trim();
    const weight = Number(readByPath(item, m.weightGPerM));
    const surface = m.surfaceDm2PerM ? Number(readByPath(item, m.surfaceDm2PerM)) : 10;
    const depth = m.depthMm ? Number(readByPath(item, m.depthMm)) : undefined;

    const candidate = {
      schemaVersion: 1 as const,
      code,
      category: m.category ? String(readByPath(item, m.category) ?? 'Import') : 'Import',
      system: m.system ? String(readByPath(item, m.system) ?? 'Neuvedeno') : 'Neuvedeno',
      type: m.type ? String(readByPath(item, m.type) ?? 'Profil') : 'Profil',
      descriptionCs: m.descriptionCs
        ? String(readByPath(item, m.descriptionCs) ?? code)
        : `Profil ${code}`,
      descriptionEs: '',
      weightGPerM: weight,
      surfaceDm2PerM: Number.isFinite(surface) && surface > 0 ? surface : 10,
      depthMm: depth !== undefined && Number.isFinite(depth) && depth > 0 ? depth : undefined,
      note: `Importováno přes JSON adaptér (${config.id}, hustota ${ALUMINUM_DENSITY_G_PER_CM3} g/cm³).`,
      approximate: true,
    };

    const parsed = profileRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      errors.push(
        `Položka #${idx + 1} (${code || 'bez kódu'}): ${parsed.error.issues.map((i) => i.message).join('; ')}`,
      );
      return;
    }
    records.push(parsed.data);
  });

  return { ok: errors.length === 0, records, errors };
}

/**
 * Načte profily z uživatelem zadaného JSON/HTTP endpointu (token se čte jen ze zadané env proměnné).
 */
export async function fetchProfilesFromJsonHttpSource(
  rawConfig: JsonHttpSourceConfig,
  options?: {
    readonly fetchImpl?: typeof fetch;
    readonly env?: Readonly<Record<string, string | undefined>>;
  },
): Promise<{
  readonly ok: boolean;
  readonly records: readonly ProfileRecord[];
  readonly errors: readonly string[];
}> {
  const cfgParsed = jsonHttpSourceConfigSchema.safeParse(rawConfig);
  if (!cfgParsed.success) {
    return {
      ok: false,
      records: [],
      errors: cfgParsed.error.issues.map((i) => i.message),
    };
  }
  const cfg = cfgParsed.data;
  const headers: Record<string, string> = { Accept: 'application/json' };
  const env = options?.env ?? (typeof process !== 'undefined' ? process.env : {});

  if (cfg.auth.kind !== 'none' && cfg.auth.tokenEnvVar) {
    const token = env[cfg.auth.tokenEnvVar];
    if (!token) {
      return {
        ok: false,
        records: [],
        errors: [`Chybí přístupový token v proměnné prostředí "${cfg.auth.tokenEnvVar}".`],
      };
    }
    if (cfg.auth.kind === 'bearer') {
      headers.Authorization = `Bearer ${token}`;
    } else if (cfg.auth.kind === 'api-key-header') {
      headers[cfg.auth.headerName ?? 'X-API-Key'] = token;
    }
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(cfg.url, { method: cfg.method, headers });
    if (!res.ok) {
      return {
        ok: false,
        records: [],
        errors: [`HTTP chyba ${res.status} při čtení "${cfg.url}".`],
      };
    }
    const json: unknown = await res.json();
    return mapJsonPayloadToProfiles(json, cfg);
  } catch (err) {
    return {
      ok: false,
      records: [],
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }
}
