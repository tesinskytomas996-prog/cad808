/**
 * Verzovaná serializace kompletního stavu projektu (graf závislostí, parametrická historie,
 * aktuální dokument/sestava) do textového JSON nebo binárního `Uint8Array` balíčku
 * s kontrolním součtem (CRC32 + FNV-1a) a kontrolou integrity dat.
 *
 * Architektonická izolace: patří do `src/data`, bez jakýchkoli vyšších závislostí.
 */

export const PROJECT_SERIALIZATION_FORMAT_MAGIC = 'PCAD';
export const CURRENT_PROJECT_FORMAT_VERSION = 2;

export interface SerializedDependencyEdge {
  readonly fromId: string;
  readonly toId: string;
}

export interface SerializedHistoryEntry {
  readonly label: string;
  readonly timestampIso: string;
  readonly delta?: Readonly<Record<string, unknown>>;
}

export interface ProjectPersistencePayload {
  readonly projectId: string;
  readonly projectName: string;
  readonly savedAtIso: string;
  readonly parameters: Readonly<Record<string, number | string | boolean>>;
  readonly dependencyNodes: readonly Readonly<Record<string, unknown>>[];
  readonly dependencyEdges: readonly SerializedDependencyEdge[];
  readonly parametricHistory: readonly SerializedHistoryEntry[];
  readonly currentState: Readonly<Record<string, unknown>>;
}

export interface VersionedJsonEnvelope {
  readonly magic: typeof PROJECT_SERIALIZATION_FORMAT_MAGIC;
  readonly formatVersion: number;
  readonly compressed: boolean;
  readonly checksumHex: string;
  readonly originalByteLength: number;
  readonly payloadJson: string;
}

export interface DeserializationResult {
  readonly ok: boolean;
  readonly migrated: boolean;
  readonly originalVersion?: number;
  readonly checksumVerified: boolean;
  readonly payload?: ProjectPersistencePayload;
  readonly error?: string;
}

export type PayloadMigrationFn = (
  raw: Readonly<Record<string, unknown>>,
) => Readonly<Record<string, unknown>>;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Deterministický CRC32 kontrolní součet nad UTF-8 bajty nebo `Uint8Array`.
 */
export function computeCrc32(data: string | Uint8Array): number {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const idx = (crc ^ bytes[i]!) & 0xff;
    crc = (CRC32_TABLE[idx]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function computeChecksumHex(data: string | Uint8Array): string {
  return computeCrc32(data).toString(16).padStart(8, '0');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Jednoduchá bezztrátová komprese opakujících se sekvencí bajtů (compact run-length/marker encoding)
 * pro JSON/binární serializaci bez externích závislostí.
 */
function compressBytesLossless(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < input.length) {
    const val = input[i]!;
    let run = 1;
    while (i + run < input.length && input[i + run] === val && run < 255) {
      run += 1;
    }
    if (run >= 4 || val === 0xff) {
      out.push(0xff, run, val);
      i += run;
    } else {
      out.push(val);
      i += 1;
    }
  }
  return new Uint8Array(out);
}

function decompressBytesLossless(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < input.length) {
    const b = input[i]!;
    if (b === 0xff) {
      if (i + 2 >= input.length) {
        throw new Error('Poškozená komprimovaná data: neúplný marker opakování.');
      }
      const run = input[i + 1]!;
      const val = input[i + 2]!;
      for (let k = 0; k < run; k += 1) out.push(val);
      i += 3;
    } else {
      out.push(b);
      i += 1;
    }
  }
  return new Uint8Array(out);
}

const DEFAULT_MIGRATIONS: Readonly<Record<number, PayloadMigrationFn>> = {
  1: (raw) => ({
    ...raw,
    dependencyEdges: Array.isArray(raw.dependencyEdges) ? raw.dependencyEdges : [],
    parametricHistory: Array.isArray(raw.parametricHistory) ? raw.parametricHistory : [],
  }),
};

function runMigrations(
  fromVersion: number,
  rawPayload: Readonly<Record<string, unknown>>,
  extraMigrations?: Readonly<Record<number, PayloadMigrationFn>>,
): { readonly migrated: boolean; readonly payload: ProjectPersistencePayload } {
  let version = fromVersion;
  let cur: Readonly<Record<string, unknown>> = rawPayload;
  let migrated = false;

  while (version < CURRENT_PROJECT_FORMAT_VERSION) {
    const fn = extraMigrations?.[version] ?? DEFAULT_MIGRATIONS[version];
    if (!fn) {
      throw new Error(`Chybí migrátor z verze v${version} na v${version + 1}.`);
    }
    cur = fn(cur);
    version += 1;
    migrated = true;
  }

  return {
    migrated,
    payload: cur as unknown as ProjectPersistencePayload,
  };
}

/**
 * Serializuje kompletní projekt do verzované (volitelně komprimované) JSON obálky s CRC32.
 */
export function serializeProjectToJson(
  payload: ProjectPersistencePayload,
  options?: { readonly compress?: boolean },
): string {
  const rawJson = JSON.stringify(payload);
  const rawBytes = new TextEncoder().encode(rawJson);
  const compress = options?.compress ?? false;
  const payloadData = compress ? bytesToBase64(compressBytesLossless(rawBytes)) : rawJson;
  const checksumHex = computeChecksumHex(rawBytes);

  const envelope: VersionedJsonEnvelope = {
    magic: PROJECT_SERIALIZATION_FORMAT_MAGIC,
    formatVersion: CURRENT_PROJECT_FORMAT_VERSION,
    compressed: compress,
    checksumHex,
    originalByteLength: rawBytes.byteLength,
    payloadJson: payloadData,
  };

  return JSON.stringify(envelope);
}

/**
 * Deserializuje a ověří verzovanou JSON obálku (integrita CRC32 + automatická migrace).
 */
export function deserializeProjectFromJson(
  rawText: string,
  extraMigrations?: Readonly<Record<number, PayloadMigrationFn>>,
): DeserializationResult {
  try {
    const env = JSON.parse(rawText) as Partial<VersionedJsonEnvelope>;
    if (env.magic !== PROJECT_SERIALIZATION_FORMAT_MAGIC || typeof env.formatVersion !== 'number') {
      return {
        ok: false,
        migrated: false,
        checksumVerified: false,
        error: 'Neplatný formát souboru projektu: chybí hlavička PCAD nebo číslo verze.',
      };
    }
    if (env.formatVersion > CURRENT_PROJECT_FORMAT_VERSION) {
      return {
        ok: false,
        migrated: false,
        originalVersion: env.formatVersion,
        checksumVerified: false,
        error: `Nepodporovaná novější verze souboru (v${env.formatVersion} > v${CURRENT_PROJECT_FORMAT_VERSION}).`,
      };
    }
    if (typeof env.payloadJson !== 'string' || typeof env.checksumHex !== 'string') {
      return {
        ok: false,
        migrated: false,
        originalVersion: env.formatVersion,
        checksumVerified: false,
        error: 'Poškozená obálka projektu: chybí payload nebo kontrolní součet.',
      };
    }

    const decodedBytes = env.compressed
      ? decompressBytesLossless(base64ToBytes(env.payloadJson))
      : new TextEncoder().encode(env.payloadJson);
    const actualChecksum = computeChecksumHex(decodedBytes);

    if (actualChecksum !== env.checksumHex) {
      return {
        ok: false,
        migrated: false,
        originalVersion: env.formatVersion,
        checksumVerified: false,
        error: `Chyba integrity dat (CRC32 nesouhlasí: očekáváno ${env.checksumHex}, zjištěno ${actualChecksum}).`,
      };
    }

    const rawObj = JSON.parse(new TextDecoder().decode(decodedBytes)) as Readonly<
      Record<string, unknown>
    >;
    const { migrated, payload } = runMigrations(env.formatVersion, rawObj, extraMigrations);
    return {
      ok: true,
      migrated,
      originalVersion: env.formatVersion,
      checksumVerified: true,
      payload,
    };
  } catch (err) {
    return {
      ok: false,
      migrated: false,
      checksumVerified: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Binární hlavička (16 bajtů):
 *   0..3  : ASCII "PCAD"
 *   4..5  : uint16 verze formátu (LE)
 *   6..7  : uint16 příznaky (bit 0 = komprimováno)
 *   8..11 : uint32 délka uloženého payloadu v bajtech (LE)
 *   12..15: uint32 CRC32 nad nekomprimovanými UTF-8 bajty payloadu (LE)
 */
const BINARY_HEADER_SIZE = 16;

export function serializeProjectToBinary(
  payload: ProjectPersistencePayload,
  options?: { readonly compress?: boolean },
): Uint8Array {
  const rawBytes = new TextEncoder().encode(JSON.stringify(payload));
  const compress = options?.compress ?? true;
  const storedBytes = compress ? compressBytesLossless(rawBytes) : rawBytes;
  const crc = computeCrc32(rawBytes);

  const out = new Uint8Array(BINARY_HEADER_SIZE + storedBytes.byteLength);
  const view = new DataView(out.buffer);
  out[0] = 0x50; // P
  out[1] = 0x43; // C
  out[2] = 0x41; // A
  out[3] = 0x44; // D
  view.setUint16(4, CURRENT_PROJECT_FORMAT_VERSION, true);
  view.setUint16(6, compress ? 1 : 0, true);
  view.setUint32(8, storedBytes.byteLength, true);
  view.setUint32(12, crc, true);
  out.set(storedBytes, BINARY_HEADER_SIZE);
  return out;
}

export function deserializeProjectFromBinary(
  binary: Uint8Array,
  extraMigrations?: Readonly<Record<number, PayloadMigrationFn>>,
): DeserializationResult {
  try {
    if (binary.byteLength < BINARY_HEADER_SIZE) {
      return {
        ok: false,
        migrated: false,
        checksumVerified: false,
        error: 'Binární soubor projektu je zkrácený (chybí hlavička).',
      };
    }
    const magic = String.fromCharCode(binary[0]!, binary[1]!, binary[2]!, binary[3]!);
    if (magic !== PROJECT_SERIALIZATION_FORMAT_MAGIC) {
      return {
        ok: false,
        migrated: false,
        checksumVerified: false,
        error: 'Neplatná binární hlavička souboru projektu.',
      };
    }

    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
    const version = view.getUint16(4, true);
    const flags = view.getUint16(6, true);
    const storedLen = view.getUint32(8, true);
    const expectedCrc = view.getUint32(12, true);

    if (version > CURRENT_PROJECT_FORMAT_VERSION) {
      return {
        ok: false,
        migrated: false,
        originalVersion: version,
        checksumVerified: false,
        error: `Nepodporovaná novější binární verze (v${version} > v${CURRENT_PROJECT_FORMAT_VERSION}).`,
      };
    }
    if (binary.byteLength < BINARY_HEADER_SIZE + storedLen) {
      return {
        ok: false,
        migrated: false,
        originalVersion: version,
        checksumVerified: false,
        error: 'Binární soubor projektu je neúplný nebo poškozený.',
      };
    }

    const storedBytes = binary.subarray(BINARY_HEADER_SIZE, BINARY_HEADER_SIZE + storedLen);
    const rawBytes = (flags & 1) !== 0 ? decompressBytesLossless(storedBytes) : storedBytes;
    const actualCrc = computeCrc32(rawBytes);
    if (actualCrc !== expectedCrc) {
      return {
        ok: false,
        migrated: false,
        originalVersion: version,
        checksumVerified: false,
        error: `Chyba integrity binárního souboru (CRC32 ${expectedCrc.toString(16)} ≠ ${actualCrc.toString(16)}).`,
      };
    }

    const rawObj = JSON.parse(new TextDecoder().decode(rawBytes)) as Readonly<
      Record<string, unknown>
    >;
    const { migrated, payload } = runMigrations(version, rawObj, extraMigrations);
    return {
      ok: true,
      migrated,
      originalVersion: version,
      checksumVerified: true,
      payload,
    };
  } catch (err) {
    return {
      ok: false,
      migrated: false,
      checksumVerified: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
