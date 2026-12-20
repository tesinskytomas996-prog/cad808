import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { importDxfCrossSections } from './adapters/dxfContourImport';
import {
  computeSectionPropertiesFromCrossSection,
  evaluateProfileMassAccuracy,
} from './adapters/profileSource';
import { loadCortizoProfilesFromCsv } from './cortizo/csvParser';
import type { ValidationIssue } from './errors';
import { DEFAULT_INTAKE_MASS_TOLERANCE_PCT } from './supplierSpec';

/**
 * KROK 15 — Přejímací ověřovač složky dodaných podkladů (`npm run intake -- <složka>`).
 * Ověří DXF, STEP, CSV/JSON a vzory pro pilu proti `docs/SUPPLIER_DATA_SPEC.md`.
 * Všechny chyby vrací jako strukturovaný Result objekt s ValidationIssue (bez neošetřených výjimek).
 */

export const intakeValidationIssueSchema = z.object({
  path: z.string(),
  message: z.string(),
  code: z.string().optional(),
});

export const intakeInputSchema = z.object({
  folderPath: z
    .string('Cesta ke složce musí být text.')
    .trim()
    .min(1, 'Cesta ke složce podkladů nesmí být prázdná.'),
  tolerancePct: z
    .number('Tolerance hmotnosti musí být číslo.')
    .finite('Tolerance hmotnosti musí být konečné číslo.')
    .positive('Tolerance hmotnosti (%) musí být kladná.'),
});

export const intakeRowResultSchema = z.object({
  file: z.string().min(1),
  profile: z.string().min(1),
  passed: z.boolean(),
  statusLabel: z.enum(['SPLNĚNO', 'NESPLNĚNO']),
  reason: z.string(),
  issues: z.array(intakeValidationIssueSchema).default([]),
});

export const intakeReportSchema = z.object({
  ok: z.boolean(),
  folder: z.string(),
  tolerancePct: z.number().finite().positive(),
  rows: z.array(intakeRowResultSchema),
  issues: z.array(intakeValidationIssueSchema),
});

export type IntakeRowResult = z.infer<typeof intakeRowResultSchema>;
export type IntakeReport = z.infer<typeof intakeReportSchema>;

interface ParsedDxfEntitySummary {
  readonly type: string;
  readonly layer: string;
}

function escapeJsonPointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function makeIssue(code: string, jsonPath: string, message: string): ValidationIssue {
  return {
    code,
    path: jsonPath,
    message,
  };
}

function scanDxfHeaderAndEntities(dxfText: string): {
  readonly insunits: number | null;
  readonly acadVer: string | null;
  readonly layers: Set<string>;
  readonly forbiddenOnGeomLayers: ParsedDxfEntitySummary[];
} {
  const rawLines = dxfText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let insunits: number | null = null;
  let acadVer: string | null = null;
  const layers = new Set<string>();
  const forbiddenOnGeomLayers: ParsedDxfEntitySummary[] = [];

  for (let i = 0; i + 3 < rawLines.length; i += 2) {
    const rawCode = rawLines[i];
    const rawVal = rawLines[i + 1];
    if (rawCode === undefined || rawVal === undefined) continue;
    const code = rawCode.trim();
    const val = rawVal.trim();

    if (code === '9' && val === '$INSUNITS') {
      const nCode = rawLines[i + 2]?.trim();
      const nVal = rawLines[i + 3]?.trim();
      if (nCode === '70' && nVal !== undefined) {
        const num = Number(nVal);
        if (Number.isFinite(num)) insunits = num;
      }
    }
    if (code === '9' && val === '$ACADVER') {
      const vCode = rawLines[i + 2]?.trim();
      const vVal = rawLines[i + 3]?.trim();
      if (vCode === '1' && vVal) {
        acadVer = vVal;
      }
    }
  }

  // Rychlý průchod sekcí ENTITIES pro zjištění zakázaných entit (kóty, šrafy, texty) na OUTER/CAVITY
  let inEntities = false;
  let currentType = '';
  let currentLayer = '0';

  const flushEntity = (): void => {
    if (!currentType) return;
    layers.add(currentLayer);
    const upperLayer = currentLayer.toUpperCase();
    const upperType = currentType.toUpperCase();
    const isGeomLayer = upperLayer === 'OUTER' || upperLayer === 'CAVITY';
    const isForbidden =
      upperType === 'DIMENSION' ||
      upperType === 'HATCH' ||
      upperType === 'TEXT' ||
      upperType === 'MTEXT' ||
      upperType === 'INSERT';
    if (isGeomLayer && isForbidden) {
      forbiddenOnGeomLayers.push({ type: upperType, layer: currentLayer });
    }
  };

  for (let i = 0; i + 1 < rawLines.length; i += 2) {
    const rawCode = rawLines[i];
    const rawVal = rawLines[i + 1];
    if (rawCode === undefined || rawVal === undefined) continue;
    const code = rawCode.trim();
    const val = rawVal.trim();

    if (code === '2' && val.toUpperCase() === 'ENTITIES') {
      inEntities = true;
      continue;
    }
    if (!inEntities) continue;
    if (code === '0') {
      flushEntity();
      if (val.toUpperCase() === 'ENDSEC') {
        inEntities = false;
        currentType = '';
        continue;
      }
      currentType = val;
      currentLayer = '0';
    } else if (code === '8' && currentType) {
      currentLayer = val;
    }
  }
  flushEntity();

  return { insunits, acadVer, layers, forbiddenOnGeomLayers };
}

function collectFilesRecursive(dir: string, baseDir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full, baseDir));
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full));
    }
  }
  return out.sort();
}

function readUtf8Safe(
  absFile: string,
  relPath: string,
): { readonly ok: true; readonly content: string } | { readonly ok: false; readonly issue: ValidationIssue } {
  try {
    const content = fs.readFileSync(absFile, 'utf8');
    return { ok: true, content };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'neznámá chyba čtení souboru';
    return {
      ok: false,
      issue: makeIssue(
        'E_IO_READ',
        `/files/${escapeJsonPointerSegment(relPath)}`,
        `Soubor "${relPath}" nelze přečíst: ${detail}.`,
      ),
    };
  }
}

export function runSupplierIntake(
  folderPath: string,
  tolerancePct = DEFAULT_INTAKE_MASS_TOLERANCE_PCT,
): IntakeReport {
  const inputValidation = intakeInputSchema.safeParse({ folderPath, tolerancePct });
  if (!inputValidation.success) {
    const inputIssues: ValidationIssue[] = inputValidation.error.issues.map((iss) => ({
      code: 'E_INVALID_INPUT',
      path: iss.path.length > 0 ? `/${iss.path.map((p) => String(p)).join('/')}` : '/root',
      message: iss.message,
    }));
    const safeFolder = typeof folderPath === 'string' && folderPath.trim() ? path.resolve(folderPath) : '(neplatná cesta)';
    const safeTol =
      typeof tolerancePct === 'number' && Number.isFinite(tolerancePct) && tolerancePct > 0
        ? tolerancePct
        : DEFAULT_INTAKE_MASS_TOLERANCE_PCT;
    return {
      ok: false,
      folder: safeFolder,
      tolerancePct: safeTol,
      rows: [
        {
          file: safeFolder,
          profile: '—',
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: inputIssues.map((i) => i.message).join(' '),
          issues: inputIssues,
        },
      ],
      issues: inputIssues,
    };
  }

  const validatedInput = inputValidation.data;
  const absFolder = path.resolve(validatedInput.folderPath);
  const effectiveTol = validatedInput.tolerancePct;

  let folderStat: fs.Stats;
  try {
    if (!fs.existsSync(absFolder)) {
      const issue = makeIssue(
        'E_FOLDER_MISSING',
        '/folder',
        `Složka neexistuje: ${absFolder}`,
      );
      return {
        ok: false,
        folder: absFolder,
        tolerancePct: effectiveTol,
        rows: [
          {
            file: path.basename(absFolder) || absFolder,
            profile: '—',
            passed: false,
            statusLabel: 'NESPLNĚNO',
            reason: issue.message,
            issues: [issue],
          },
        ],
        issues: [issue],
      };
    }
    folderStat = fs.statSync(absFolder);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'chyba přístupu ke složce';
    const issue = makeIssue('E_IO_READ', '/folder', `Nelze ověřit složku "${absFolder}": ${detail}.`);
    return {
      ok: false,
      folder: absFolder,
      tolerancePct: effectiveTol,
      rows: [
        {
          file: path.basename(absFolder) || absFolder,
          profile: '—',
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: issue.message,
          issues: [issue],
        },
      ],
      issues: [issue],
    };
  }

  if (!folderStat.isDirectory()) {
    const issue = makeIssue(
      'E_NOT_DIRECTORY',
      '/folder',
      `Zadaná cesta není složka: ${absFolder}`,
    );
    return {
      ok: false,
      folder: absFolder,
      tolerancePct: effectiveTol,
      rows: [
        {
          file: path.basename(absFolder) || absFolder,
          profile: '—',
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: issue.message,
          issues: [issue],
        },
      ],
      issues: [issue],
    };
  }

  let files: string[];
  try {
    files = collectFilesRecursive(absFolder, absFolder);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'chyba čtení obsahu složky';
    const issue = makeIssue('E_IO_READ', '/folder', `Nelze načíst soubory ve složce "${absFolder}": ${detail}.`);
    return {
      ok: false,
      folder: absFolder,
      tolerancePct: effectiveTol,
      rows: [
        {
          file: path.basename(absFolder) || absFolder,
          profile: '—',
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: issue.message,
          issues: [issue],
        },
      ],
      issues: [issue],
    };
  }

  if (files.length === 0) {
    const issue = makeIssue(
      'E_EMPTY_FOLDER',
      '/files',
      'Ve složce nejsou žádné dodané soubory k přejímce.',
    );
    return {
      ok: false,
      folder: absFolder,
      tolerancePct: effectiveTol,
      rows: [
        {
          file: '(prázdná složka)',
          profile: '—',
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: issue.message,
          issues: [issue],
        },
      ],
      issues: [issue],
    };
  }

  const dbWeights = new Map<string, number>();
  const rows: IntakeRowResult[] = [];
  const allIssues: ValidationIssue[] = [];

  // 1. Nejprve načteme případnou CSV databázi hmotností
  for (const rel of files) {
    if (rel.toLowerCase().endsWith('.csv') && !rel.toLowerCase().includes('saw')) {
      const filePtr = `/files/${escapeJsonPointerSegment(rel)}`;
      const readRes = readUtf8Safe(path.join(absFolder, rel), rel);
      if (!readRes.ok) {
        allIssues.push(readRes.issue);
        rows.push({
          file: rel,
          profile: 'CSV katalog',
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: readRes.issue.message,
          issues: [readRes.issue],
        });
        continue;
      }

      const parsed = loadCortizoProfilesFromCsv(readRes.content);
      for (const rec of parsed.records) {
        dbWeights.set(rec.code.toUpperCase(), rec.weightGPerM);
      }

      if (!parsed.ok) {
        const csvIssues: ValidationIssue[] =
          parsed.errors.length > 0
            ? parsed.errors.map((err) => ({
                code: err.code ?? 'E_CSV_INVALID',
                path: `${filePtr}/${escapeJsonPointerSegment(err.path)}`,
                message: err.message,
              }))
            : [makeIssue('E_CSV_INVALID', filePtr, 'CSV obsahuje validační chyby.')];
        allIssues.push(...csvIssues);
        rows.push({
          file: rel,
          profile: `${parsed.records.length} profilů`,
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: csvIssues[0]?.message ?? 'CSV neobsahuje validní záznamy profilů.',
          issues: csvIssues,
        });
        continue;
      }

      if (parsed.records.length === 0) {
        const emptyIssue = makeIssue(
          'E_CSV_EMPTY',
          filePtr,
          'CSV neobsahuje žádné validní záznamy profilů.',
        );
        allIssues.push(emptyIssue);
        rows.push({
          file: rel,
          profile: '0 profilů',
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: emptyIssue.message,
          issues: [emptyIssue],
        });
        continue;
      }

      rows.push({
        file: rel,
        profile: `${parsed.records.length} profilů`,
        passed: true,
        statusLabel: 'SPLNĚNO',
        reason: `Validní CSV katalog (${parsed.records.length} záznamů).`,
        issues: [],
      });
    }
  }

  // 2. Zpracování DXF, STEP a vzorů pro pilu
  for (const rel of files) {
    const lower = rel.toLowerCase();
    const absFile = path.join(absFolder, rel);
    const filePtr = `/files/${escapeJsonPointerSegment(rel)}`;

    if (lower.endsWith('.dxf')) {
      const profileCode = path.basename(rel, path.extname(rel)) || rel;
      const readRes = readUtf8Safe(absFile, rel);
      if (!readRes.ok) {
        allIssues.push(readRes.issue);
        rows.push({
          file: rel,
          profile: profileCode,
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: readRes.issue.message,
          issues: [readRes.issue],
        });
        continue;
      }

      const dxfText = readRes.content;
      if (dxfText.startsWith('AutoCAD Binary DXF') || dxfText.includes('\u0000')) {
        const issue = makeIssue(
          'E_DXF_BINARY',
          filePtr,
          'DXF je binární nebo poškozený; specifikace vyžaduje DXF ASCII (R2000 nebo novější).',
        );
        allIssues.push(issue);
        rows.push({
          file: rel,
          profile: profileCode,
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: issue.message,
          issues: [issue],
        });
        continue;
      }

      const scan = scanDxfHeaderAndEntities(dxfText);
      const dxfIssues: ValidationIssue[] = [];

      if (scan.insunits !== null && scan.insunits !== 4) {
        dxfIssues.push(
          makeIssue(
            'E_UNIT_MISMATCH',
            `${filePtr}/header/INSUNITS`,
            `DXF jednotky $INSUNITS=${scan.insunits} nejsou mm (očekáváno 4).`,
          ),
        );
      } else if (scan.insunits === null) {
        dxfIssues.push(
          makeIssue(
            'E_DXF_UNITS_UNKNOWN',
            `${filePtr}/header/INSUNITS`,
            'V DXF chybí $INSUNITS=4 (mm).',
          ),
        );
      }

      if (scan.forbiddenOnGeomLayers.length > 0) {
        const firstForbidden = scan.forbiddenOnGeomLayers[0];
        if (firstForbidden) {
          dxfIssues.push(
            makeIssue(
              'E_FORBIDDEN_ENTITY',
              `${filePtr}/layers/${escapeJsonPointerSegment(firstForbidden.layer)}`,
              `Zakázaná entita ${firstForbidden.type} ve vrstvě ${firstForbidden.layer} (bez kót/šraf/textů).`,
            ),
          );
        }
      }

      const hasOuterLayer = [...scan.layers].some((l) => l.toUpperCase() === 'OUTER');
      if (!hasOuterLayer) {
        dxfIssues.push(
          makeIssue(
            'E_LAYER_MISSING',
            `${filePtr}/layers/OUTER`,
            'Chybí povinná vrstva OUTER.',
          ),
        );
      }

      const imported = importDxfCrossSections(dxfText, {
        fileName: path.basename(rel),
        knownProfileCodes: [profileCode],
      });

      const firstContour = imported.contours[0];
      if (!imported.ok || !firstContour) {
        if (imported.errors.length > 0) {
          for (const err of imported.errors) {
            dxfIssues.push(
              makeIssue(
                err.code,
                `${filePtr}/geometry/${escapeJsonPointerSegment(err.location.layer || 'OUTER')}`,
                err.message,
              ),
            );
          }
        } else {
          dxfIssues.push(
            makeIssue(
              'E_CONTOUR_OPEN',
              `${filePtr}/geometry`,
              'Konturu nelze uzavřít nebo obsahuje samoprotnutí.',
            ),
          );
        }
      } else if (dxfIssues.length === 0) {
        const props = computeSectionPropertiesFromCrossSection(firstContour.crossSection);
        if (
          !Number.isFinite(props.areaMm2) ||
          props.areaMm2 <= 0 ||
          !Number.isFinite(props.massGPerM) ||
          props.massGPerM <= 0
        ) {
          dxfIssues.push(
            makeIssue(
              'E_CONTOUR_DEGENERATE',
              `${filePtr}/geometry`,
              'Odvozená plocha nebo hmotnost průřezu z DXF není kladné konečné číslo.',
            ),
          );
        } else {
          const dbWeight = dbWeights.get(profileCode.toUpperCase()) ?? null;
          const acc = evaluateProfileMassAccuracy(props, dbWeight, effectiveTol);
          if (!acc.withinTolerance) {
            dxfIssues.push(
              makeIssue(
                'E_WEIGHT_MISMATCH',
                `${filePtr}/check/weightDeviation_pct`,
                acc.warning ??
                  `Hmotnost z tvaru ${props.massGPerM.toFixed(1)} g/m překračuje toleranci ±${effectiveTol} %.`,
              ),
            );
          }
        }
      }

      allIssues.push(...dxfIssues);
      rows.push({
        file: rel,
        profile: profileCode,
        passed: dxfIssues.length === 0,
        statusLabel: dxfIssues.length === 0 ? 'SPLNĚNO' : 'NESPLNĚNO',
        reason:
          dxfIssues.length === 0
            ? 'DXF splňuje specifikaci (OUTER/CAVITY, mm, uzavřená kontura).'
            : dxfIssues.map((i) => i.message).join(' '),
        issues: dxfIssues,
      });
      continue;
    }

    if (lower.endsWith('.step') || lower.endsWith('.stp')) {
      const profileCode = path.basename(rel, path.extname(rel)) || rel;
      const readRes = readUtf8Safe(absFile, rel);
      if (!readRes.ok) {
        allIssues.push(readRes.issue);
        rows.push({
          file: rel,
          profile: profileCode,
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: readRes.issue.message,
          issues: [readRes.issue],
        });
        continue;
      }

      const text = readRes.content;
      const stepIssues: ValidationIssue[] = [];
      if (!text.includes('ISO-10303-21')) {
        stepIssues.push(
          makeIssue('E_STEP_INVALID', `${filePtr}/header`, 'Neplatná hlavička ISO-10303-21.'),
        );
      }
      if (!text.includes('AUTOMOTIVE_DESIGN')) {
        stepIssues.push(
          makeIssue(
            'E_STEP_AP214',
            `${filePtr}/header`,
            'STEP neodpovídá aplikačnímu protokolu AP214.',
          ),
        );
      }

      allIssues.push(...stepIssues);
      rows.push({
        file: rel,
        profile: profileCode,
        passed: stepIssues.length === 0,
        statusLabel: stepIssues.length === 0 ? 'SPLNĚNO' : 'NESPLNĚNO',
        reason:
          stepIssues.length === 0
            ? 'STEP AP214 hlavička ověřena (extrakce průřezu přes kernel).'
            : stepIssues.map((i) => i.message).join(' '),
        issues: stepIssues,
      });
      continue;
    }

    if (lower.endsWith('.xml') || (lower.endsWith('.csv') && lower.includes('saw'))) {
      const readRes = readUtf8Safe(absFile, rel);
      if (!readRes.ok) {
        allIssues.push(readRes.issue);
        rows.push({
          file: rel,
          profile: 'pila / CNC',
          passed: false,
          statusLabel: 'NESPLNĚNO',
          reason: readRes.issue.message,
          issues: [readRes.issue],
        });
        continue;
      }

      const text = readRes.content;
      const nonEmptyLines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
      const validSyntax = lower.endsWith('.xml')
        ? text.includes('<') && text.includes('>')
        : nonEmptyLines.length >= 2;
      const sawIssues: ValidationIssue[] = validSyntax
        ? []
        : [
            makeIssue(
              'E_SAW_INVALID',
              filePtr,
              'Neplatná nebo prázdná struktura souboru pro pilu.',
            ),
          ];
      allIssues.push(...sawIssues);
      rows.push({
        file: rel,
        profile: 'pila / CNC',
        passed: validSyntax,
        statusLabel: validSyntax ? 'SPLNĚNO' : 'NESPLNĚNO',
        reason: validSyntax
          ? 'Vzorový výrobní soubor pily rozpoznán.'
          : 'Neplatná nebo prázdná struktura souboru pro pilu.',
        issues: sawIssues,
      });
    }
  }

  if (rows.length === 0) {
    const issue = makeIssue(
      'E_NO_SUPPORTED_FILES',
      '/files',
      'Ve složce nebyly nalezeny žádné podporované soubory (.dxf, .step/.stp, .csv, .xml).',
    );
    allIssues.push(issue);
    rows.push({
      file: '(žádné podporované soubory)',
      profile: '—',
      passed: false,
      statusLabel: 'NESPLNĚNO',
      reason: issue.message,
      issues: [issue],
    });
  }

  return {
    ok: rows.length > 0 && rows.every((r) => r.passed),
    folder: absFolder,
    tolerancePct: effectiveTol,
    rows,
    issues: allIssues,
  };
}
