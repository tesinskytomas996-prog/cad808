import type { ConfiguratorValidationIssue } from './generatedSchemas';

/**
 * Čistý prohlížečově bezpečný parser YAML podmnožiny pro definice systémů `systems/*.yaml`.
 * Nepoužívá `any`, `eval`, `as unknown as`, ani `!`. Vrací Result typ s českým hlášením a číslem řádku.
 */

export type YamlParseResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly issue: ConfiguratorValidationIssue };

interface TokenizedLine {
  readonly lineNumber: number;
  readonly indent: number;
  readonly content: string;
}

function stripYamlComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(raw[i - 1] ?? ' ')) {
        return raw.slice(0, i);
      }
    }
  }
  return raw;
}

function parseInlineArray(inner: string, lineNumber: number): unknown[] {
  const trimmed = inner.trim();
  if (!trimmed) return [];
  const parts: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let bracketDepth = 0;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
    } else if (!inSingle && !inDouble && (ch === '[' || ch === '{')) {
      bracketDepth += 1;
      cur += ch;
    } else if (!inSingle && !inDouble && (ch === ']' || ch === '}')) {
      bracketDepth -= 1;
      cur += ch;
    } else if (ch === ',' && !inSingle && !inDouble && bracketDepth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) {
    parts.push(cur.trim());
  }
  return parts.map((p) => parseScalarOrInline(p, lineNumber));
}

function parseInlineObject(inner: string, lineNumber: number): Record<string, unknown> {
  const trimmed = inner.trim();
  if (!trimmed) return {};
  const obj: Record<string, unknown> = {};
  const parts: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let depth = 0;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble && (ch === '[' || ch === '{')) depth += 1;
    else if (!inSingle && !inDouble && (ch === ']' || ch === '}')) depth -= 1;
    else if (ch === ',' && !inSingle && !inDouble && depth === 0) {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim().length > 0) parts.push(cur.trim());

  for (const part of parts) {
    const colonIdx = findKeyColonIndex(part);
    if (colonIdx <= 0) {
      throw new Error(`Řádek ${lineNumber}: neplatný prvek inline objektu "${part}".`);
    }
    const key = unquoteString(part.slice(0, colonIdx).trim());
    const valRaw = part.slice(colonIdx + 1).trim();
    obj[key] = parseScalarOrInline(valRaw, lineNumber);
  }
  return obj;
}

function unquoteString(raw: string): string {
  if (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  ) {
    const inner = raw.slice(1, -1);
    return raw.startsWith('"')
      ? inner.replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\')
      : inner.replace(/''/g, "'");
  }
  return raw;
}

function parseScalarOrInline(raw: string, lineNumber: number): unknown {
  const val = raw.trim();
  if (val === '' || val === 'null' || val === '~') return null;
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (val.startsWith('[') && val.endsWith(']')) {
    return parseInlineArray(val.slice(1, -1), lineNumber);
  }
  if (val.startsWith('{') && val.endsWith('}')) {
    return parseInlineObject(val.slice(1, -1), lineNumber);
  }
  if (
    (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
    (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
  ) {
    return unquoteString(val);
  }
  if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(val)) {
    const num = Number(val);
    if (Number.isFinite(num)) return num;
  }
  return val;
}

function findKeyColonIndex(content: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === ':' && !inSingle && !inDouble) {
      const next = content[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        return i;
      }
    }
  }
  return -1;
}

function parseYamlBlock(
  lines: readonly TokenizedLine[],
  startIndex: number,
  expectedIndent: number,
): { readonly value: unknown; readonly nextIndex: number } {
  const first = lines[startIndex];
  if (!first || first.indent < expectedIndent) {
    return { value: {}, nextIndex: startIndex };
  }

  if (first.content === '-' || first.content.startsWith('- ')) {
    const arr: unknown[] = [];
    let idx = startIndex;
    while (idx < lines.length) {
      const line = lines[idx];
      if (!line || line.indent < expectedIndent) break;
      if (line.indent > expectedIndent) {
        throw new Error(`Řádek ${line.lineNumber}: nečekané odsazení položky seznamu.`);
      }
      if (line.content !== '-' && !line.content.startsWith('- ')) break;

      const rest = line.content.slice(1).trim();
      if (rest === '') {
        const nextLine = lines[idx + 1];
        if (!nextLine || nextLine.indent <= expectedIndent) {
          arr.push(null);
          idx += 1;
        } else {
          const sub = parseYamlBlock(lines, idx + 1, nextLine.indent);
          arr.push(sub.value);
          idx = sub.nextIndex;
        }
        continue;
      }

      const colonIdx = findKeyColonIndex(rest);
      if (colonIdx > 0) {
        // Položka seznamu je mapa začínající na stejném řádku jako "- key: val"
        const itemMap: Record<string, unknown> = {};
        const key = unquoteString(rest.slice(0, colonIdx).trim());
        const valRaw = rest.slice(colonIdx + 1).trim();
        const itemIndent = expectedIndent + 2;
        if (valRaw === '') {
          const nextLine = lines[idx + 1];
          if (nextLine && nextLine.indent > itemIndent) {
            const sub = parseYamlBlock(lines, idx + 1, nextLine.indent);
            itemMap[key] = sub.value;
            idx = sub.nextIndex;
          } else {
            itemMap[key] = null;
            idx += 1;
          }
        } else {
          itemMap[key] = parseScalarOrInline(valRaw, line.lineNumber);
          idx += 1;
        }

        const nextLine = lines[idx];
        if (nextLine && nextLine.indent >= itemIndent && !nextLine.content.startsWith('- ')) {
          const restMap = parseYamlBlock(lines, idx, nextLine.indent);
          if (
            typeof restMap.value === 'object' &&
            restMap.value !== null &&
            !Array.isArray(restMap.value)
          ) {
            Object.assign(itemMap, restMap.value);
          }
          idx = restMap.nextIndex;
        }
        arr.push(itemMap);
        continue;
      }

      arr.push(parseScalarOrInline(rest, line.lineNumber));
      idx += 1;
    }
    return { value: arr, nextIndex: idx };
  }

  // Mapa klíč -> hodnota
  const map: Record<string, unknown> = {};
  let idx = startIndex;
  while (idx < lines.length) {
    const line = lines[idx];
    if (!line || line.indent < expectedIndent) break;
    if (line.indent > expectedIndent) {
      throw new Error(`Řádek ${line.lineNumber}: nečekané odsazení (${line.indent} vs ${expectedIndent}).`);
    }
    if (line.content === '-' || line.content.startsWith('- ')) break;

    const colonIdx = findKeyColonIndex(line.content);
    if (colonIdx <= 0) {
      throw new Error(`Řádek ${line.lineNumber}: očekáván pár "klíč: hodnota", nalezeno "${line.content}".`);
    }

    const key = unquoteString(line.content.slice(0, colonIdx).trim());
    const valRaw = line.content.slice(colonIdx + 1).trim();

    if (valRaw === '') {
      const nextLine = lines[idx + 1];
      if (!nextLine || nextLine.indent <= expectedIndent) {
        map[key] = null;
        idx += 1;
      } else {
        const sub = parseYamlBlock(lines, idx + 1, nextLine.indent);
        map[key] = sub.value;
        idx = sub.nextIndex;
      }
    } else {
      map[key] = parseScalarOrInline(valRaw, line.lineNumber);
      idx += 1;
    }
  }
  return { value: map, nextIndex: idx };
}

export function parseSystemYaml(yamlText: string): YamlParseResult {
  try {
    const rawLines = yamlText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const tokens: TokenizedLine[] = [];

    for (let i = 0; i < rawLines.length; i += 1) {
      const rawLine = rawLines[i];
      if (rawLine === undefined) continue;
      if (rawLine.includes('\t')) {
        return {
          ok: false,
          issue: {
            code: 'E_YAML_PARSE',
            severity: 'error',
            path: `/line/${i + 1}`,
            message_cs: `Řádek ${i + 1}: YAML nesmí obsahovat tabulátory pro odsazení; použij mezery.`,
            message_en: `Line ${i + 1}: YAML must not use tabs for indentation; use spaces.`,
            hint: 'Nahraď tabulátory mezerami.',
          },
        };
      }
      const noComment = stripYamlComment(rawLine).replace(/\s+$/, '');
      if (noComment.trim() === '' || noComment.trim() === '---') {
        continue;
      }
      const indentMatch = /^( *)/.exec(noComment);
      const indent = indentMatch?.[1]?.length ?? 0;
      tokens.push({
        lineNumber: i + 1,
        indent,
        content: noComment.slice(indent),
      });
    }

    if (tokens.length === 0) {
      return {
        ok: false,
        issue: {
          code: 'E_YAML_PARSE',
          severity: 'error',
          path: '/root',
          message_cs: 'Soubor YAML je prázdný.',
          message_en: 'YAML file is empty.',
          hint: 'Doplň definici systému.',
        },
      };
    }

    const firstToken = tokens[0];
    if (!firstToken) {
      return {
        ok: false,
        issue: {
          code: 'E_YAML_PARSE',
          severity: 'error',
          path: '/root',
          message_cs: 'Soubor YAML neobsahuje platné řádky.',
          message_en: 'YAML file contains no valid lines.',
          hint: 'Doplň definici systému.',
        },
      };
    }

    const parsed = parseYamlBlock(tokens, 0, firstToken.indent);
    if (parsed.nextIndex < tokens.length) {
      const leftover = tokens[parsed.nextIndex];
      return {
        ok: false,
        issue: {
          code: 'E_YAML_PARSE',
          severity: 'error',
          path: `/line/${leftover?.lineNumber ?? 1}`,
          message_cs: `Řádek ${leftover?.lineNumber ?? 1}: neočekávaný obsah na konci YAML.`,
          message_en: `Line ${leftover?.lineNumber ?? 1}: unexpected trailing YAML content.`,
          hint: 'Zkontroluj odsazení v souboru YAML.',
        },
      };
    }

    return { ok: true, data: parsed.value };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'neznámá chyba syntaxe YAML';
    return {
      ok: false,
      issue: {
        code: 'E_YAML_PARSE',
        severity: 'error',
        path: '/root',
        message_cs: `Chyba při parsování YAML: ${detail}`,
        message_en: `YAML parsing error: ${detail}`,
        hint: 'Ověř syntaxi YAML (mezery, uvozovky, dvojtečky).',
      },
    };
  }
}
