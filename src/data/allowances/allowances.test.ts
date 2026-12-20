import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { importAllowanceCsvText } from '../../../scripts/allowancesImport';
import {
  AllowanceResolverCache,
  applyRoundingRule,
  buildSlotCatalog,
  catalogAllowanceExtractionBundleSchema,
  checkAllowanceCompleteness,
  computeStackUp,
  createGlassDimensionChain,
  createGlazingBeadLengthChain,
  createReviewQueueFromCandidates,
  createSashDimensionChain,
  migrateSlotCatalogYamlToLatest,
  migrateSystemAllowanceSetYamlToLatest,
  promoteApprovedCandidatesToAllowanceSet,
  resolveAllowance,
  reviewAllowanceCandidate,
  validateExpressionsAgainstSlotCatalog,
  validateSystemAllowanceSet,
  type SystemAllowanceSet,
} from './index';
import {
  loadFixtureAllowanceSetFromFile,
  loadProductionAllowanceSetFromFile,
  loadSlotCatalogFromDir,
} from './allowancesFsLoader';

const FIXTURES_DIR = path.resolve(process.cwd(), 'tests/fixtures');

describe('allowances/krok17a-partA', () => {
  it('loads all slot YAML files without dead/duplicate errors and migrates v1 slot YAML to v2', () => {
    const slotRes = loadSlotCatalogFromDir();
    expect(slotRes.ok).toBe(true);
    expect(slotRes.issues).toEqual([]);
    expect(slotRes.filesLoaded.length).toBeGreaterThanOrEqual(5);
    expect(slotRes.catalog.slotsById['sash.clearance']).toBeDefined();
    expect(slotRes.catalog.slotsById['sliding.interlock_overlap']).toBeDefined();
    expect(slotRes.catalog.slotsById['door.threshold_clearance']).toBeDefined();

    const v1Yaml = [
      'schemaVersion: 1',
      'slots:',
      '  - id: sash.v1_legacy',
      '    kind: clearance',
      '    description_cs: "Legacy slot v1 bez pole families"',
      '    unit: mm',
      '    axis: width',
      '    sides:',
      '      - all',
      '    dimensionRole: "test"',
      '    consumers:',
      '      - formula.test',
      '    requiredFor:',
      '      - exact_cuts',
      '    allowNegative: false',
    ].join('\n');

    const migrated = migrateSlotCatalogYamlToLatest(v1Yaml, 'legacy_slots.yaml');
    expect(migrated.ok).toBe(true);
    if (migrated.ok) {
      expect(migrated.originalVersion).toBe(1);
      expect(migrated.migrated).toBe(true);
      expect(migrated.data[0]?.schemaVersion).toBe(2);
      expect(migrated.data[0]?.families).toEqual([]);
    }
  });

  it('migrates v1 SystemAllowanceSet YAML to v2 cleanly', () => {
    const v1Set = [
      'schemaVersion: 1',
      'systemId: TEST_V1',
      'systemName: "Test V1"',
      'isFixture: true',
      'rounding:',
      '  cutLength:',
      '    step: 0.5',
      '    mode: nearest',
      '    unit: mm',
      '    source:',
      '      document: null',
      '      page: null',
      '      figure_or_table: null',
      '      fileHash: null',
      '    note: "test"',
      '  cutAngle_deg:',
      '    step: 0.1',
      '    mode: nearest',
      '    unit: deg',
      '    source:',
      '      document: null',
      '      page: null',
      '      figure_or_table: null',
      '      fileHash: null',
      '    note: "test"',
      '  glassSize:',
      '    step: 1',
      '    mode: down',
      '    unit: mm',
      '    source:',
      '      document: null',
      '      page: null',
      '      figure_or_table: null',
      '      fileHash: null',
      '    note: "test"',
      'entries: []',
    ].join('\n');

    const res = migrateSystemAllowanceSetYamlToLatest(v1Set, 'test_v1.yaml');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.originalVersion).toBe(1);
      expect(res.migrated).toBe(true);
      expect(res.data.schemaVersion).toBe(2);
      expect(res.data.meta?.migratedFrom).toBe(1);
    }
  });

  it('resolves specificity correctly, detects conflicts, rejects missing values, and caches deterministically', () => {
    const slotRes = loadSlotCatalogFromDir();
    const allowRes = loadFixtureAllowanceSetFromFile(
      path.join(FIXTURES_DIR, 'systems/test_window_allowances.yaml'),
    );
    expect(allowRes.ok).toBe(true);
    if (!allowRes.ok) return;

    const cache = new AllowanceResolverCache();

    // Specifičtější shoda (openingType=tilt_turn + side=top -> 3.5 mm) vs obecná (4.0 mm)
    const specFirst = resolveAllowance(
      'sash.clearance',
      'top',
      { openingType: 'tilt_turn' },
      slotRes.catalog,
      allowRes.data,
      cache,
    );
    expect(specFirst.ok).toBe(true);
    if (specFirst.ok) {
      expect(specFirst.value).toBe(3.5);
      expect(specFirst.cached).toBe(false);
    }

    const specHit = resolveAllowance(
      'sash.clearance',
      'top',
      { openingType: 'tilt_turn' },
      slotRes.catalog,
      allowRes.data,
      cache,
    );
    expect(specHit.ok).toBe(true);
    if (specHit.ok) {
      expect(specHit.cached).toBe(true);
      expect(specHit.value).toBe(3.5);
    }

    const generalRes = resolveAllowance(
      'sash.clearance',
      'bottom',
      { openingType: 'fixed' },
      slotRes.catalog,
      allowRes.data,
      cache,
    );
    expect(generalRes.ok).toBe(true);
    if (generalRes.ok) {
      expect(generalRes.value).toBe(4.0);
    }

    // Konflikt dvou záznamů shodné specifičnosti -> E_ALLOWANCE_CONFLICT
    const conflictingSet: SystemAllowanceSet = {
      ...allowRes.data,
      entries: [
        ...allowRes.data.entries,
        {
          slotId: 'sash.clearance',
          side: 'all',
          value: { nominal: 5.5, tolerance: null, unit: 'mm', expr: null },
          applicability: {},
          provenance: {
            status: 'verified',
            source: { document: 'TEST', page: 1, figure_or_table: null, fileHash: null },
            enteredBy: 'Ing. Jan Novák',
            enteredAt: '2026-01-10T10:00:00Z',
            overrideBy: null,
            note: 'konfliktní hodnota',
          },
        },
      ],
    };
    const conflictRes = resolveAllowance(
      'sash.clearance',
      'bottom',
      {},
      slotRes.catalog,
      conflictingSet,
    );
    expect(conflictRes.ok).toBe(false);
    if (!conflictRes.ok) {
      expect(conflictRes.issue.code).toBe('E_ALLOWANCE_CONFLICT');
      expect(conflictRes.approximate).toBe(true);
    }

    // Chybějící slot -> E_ALLOWANCE_MISSING
    const emptySet: SystemAllowanceSet = { ...allowRes.data, entries: [] };
    const missingRes = resolveAllowance(
      'sash.clearance',
      'all',
      {},
      slotRes.catalog,
      emptySet,
    );
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.issue.code).toBe('E_ALLOWANCE_MISSING');
    }
  });

  it('computes Worst-Case and RSS stack-ups accurately and returns incomplete when a slot is missing', () => {
    const slotRes = loadSlotCatalogFromDir();
    const allowRes = loadFixtureAllowanceSetFromFile(
      path.join(FIXTURES_DIR, 'systems/test_window_allowances.yaml'),
    );
    expect(allowRes.ok).toBe(true);
    if (!allowRes.ok) return;

    // Křídlo šířka = 1000 (±0.5) + 8.0 (-0.1/+0.3) + 8.0 (-0.1/+0.3) - 4.0 (±0.2) - 4.0 (±0.2) + 0.0 (±0.2)
    // Nominál = 1000 + 16 - 8 = 1008.0 mm
    // WC minus = 0.5 + 0.1 + 0.1 + 0.2 + 0.2 + 0.2 = 1.3 -> min = 1006.7
    // WC plus  = 0.5 + 0.3 + 0.3 + 0.2 + 0.2 + 0.2 = 1.7 -> max = 1009.7
    const sashChain = createSashDimensionChain('width', 1000, { minus: 0.5, plus: 0.5 });
    const stackRes = computeStackUp(sashChain, {}, slotRes.catalog, allowRes.data);
    expect(stackRes.status).toBe('complete');
    expect(stackRes.statusLabel).toBe('úplný');
    expect(stackRes.nominal).toBe(1008);
    expect(stackRes.worstCase?.minus).toBeCloseTo(1.3, 6);
    expect(stackRes.worstCase?.plus).toBeCloseTo(1.7, 6);
    expect(stackRes.worstCase?.min).toBeCloseTo(1006.7, 6);
    expect(stackRes.worstCase?.max).toBeCloseTo(1009.7, 6);

    // Sklo a zasklívací lišta
    const glassChain = createGlassDimensionChain('width', 900, { minus: 0.2, plus: 0.2 });
    const glassStack = computeStackUp(glassChain, {}, slotRes.catalog, allowRes.data);
    // 900 + 2*14 - 2*5 + 0 = 918 mm
    expect(glassStack.nominal).toBe(918);

    const beadChain = createGlazingBeadLengthChain('top', 900, { minus: 0.2, plus: 0.2 });
    const beadStack = computeStackUp(beadChain, {}, slotRes.catalog, allowRes.data);
    expect(beadStack.nominal).toBe(899);

    // Chybějící člen -> status: 'incomplete' ('neúplný')
    const missingSet: SystemAllowanceSet = {
      ...allowRes.data,
      entries: allowRes.data.entries.filter((e) => e.slotId !== 'sash.overlap'),
    };
    const incompleteStack = computeStackUp(sashChain, {}, slotRes.catalog, missingSet);
    expect(incompleteStack.status).toBe('incomplete');
    expect(incompleteStack.statusLabel).toBe('neúplný');
    expect(incompleteStack.nominal).toBeNull();
  });

  it('enforces rounding rules without fallback defaults and validates expression slot references', () => {
    const slotRes = loadSlotCatalogFromDir();

    const missingRule = {
      step: null,
      mode: null,
      unit: 'mm' as const,
      source: { document: null, page: null, figure_or_table: null, fileHash: null },
      note: 'chybí',
    };
    const failRound = applyRoundingRule(1003.4, missingRule, 'cutLength');
    expect(failRound.ok).toBe(false);
    if (!failRound.ok) {
      expect(failRound.issue.code).toBe('E_ROUNDING_MISSING');
    }

    const okRound = applyRoundingRule(
      1003.4,
      { ...missingRule, step: 0.5, mode: 'nearest' },
      'cutLength',
    );
    expect(okRound.ok).toBe(true);
    if (okRound.ok) {
      expect(okRound.roundedValue).toBe(1003.5);
    }

    // Kontrola odkazů ve výrazech
    const exprIssues = validateExpressionsAgainstSlotCatalog(
      {
        valid: 'w - 2 * {sash.clearance.top}',
        undef: 'w - {neexistujici.slot}',
        bad_side: 'w - {door.threshold_clearance.top}',
      },
      slotRes.catalog,
    );
    expect(exprIssues.some((i) => i.code === 'E_SLOT_UNDEFINED')).toBe(true);
    expect(exprIssues.some((i) => i.code === 'E_ALLOWANCE_SIDE_INVALID')).toBe(true);

    // Mrtvý slot bez konzumentů -> E_SLOT_DEAD
    const deadCatalogRes = buildSlotCatalog([
      [
        {
          schemaVersion: 2,
          id: 'dead.slot',
          kind: 'clearance',
          description_cs: 'Mrtvý slot',
          unit: 'mm',
          axis: 'width',
          sides: ['all'],
          families: [],
          dimensionRole: 'test',
          consumers: [],
          requiredFor: [],
          allowNegative: false,
        },
      ],
    ]);
    expect(deadCatalogRes.ok).toBe(false);
    expect(deadCatalogRes.issues.some((i) => i.code === 'E_SLOT_DEAD')).toBe(true);
  });

  it('validates Python extraction bundle parity with Zod schema and enforces human-only review workflow', () => {
    const slotRes = loadSlotCatalogFromDir();
    const pyScript = [
      'import json',
      'from pathlib import Path',
      'from profile_pipeline.catalog_index import index_catalog_pages',
      'from profile_pipeline.allowance_candidates import extract_allowance_candidates',
      'from profile_pipeline.allowance_review import create_review_queue, build_extraction_bundle',
      'doc = json.loads(Path("tests/fixtures/catalogs/test_catalog_pages.json").read_text(encoding="utf-8"))',
      'pages = [(int(p["page"]), str(p["text"])) for p in doc["pages"]]',
      'idx = index_catalog_pages(pages)',
      'cands, unrec = extract_allowance_candidates(doc["documentId"], pages, idx)',
      'queue = create_review_queue(cands, "cor70evo")',
      'bundle = build_extraction_bundle(document_id=doc["documentId"], source_file=doc["sourceFile"], file_hash=doc["fileHash"], text_index=idx, candidates=cands, unrecognized_lines=unrec, review_queue=queue)',
      'print(json.dumps(bundle, ensure_ascii=False))',
    ].join('\n');

    const stdout = execFileSync('python3', ['-c', pyScript], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });

    const parsed = catalogAllowanceExtractionBundleSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    const bundle = parsed.data;
    expect(bundle.textIndex.totalPages).toBe(5);
    expect(bundle.textIndex.damagedPages).toBe(1);
    expect(bundle.candidates.every((c) => c.autoApprovalBlocked === true)).toBe(true);
    expect(bundle.reviewQueue.every((q) => q.autoApproved === false)).toBe(true);

    // TS revizní fronta + zákaz auto-approval
    const tsQueue = createReviewQueueFromCandidates(bundle.candidates, 'cor70evo');
    const firstItem = tsQueue[0];
    expect(firstItem).toBeDefined();
    if (!firstItem) return;

    for (const forbidden of ['auto', 'parser', 'bot', '']) {
      const rejectedAuto = reviewAllowanceCandidate(firstItem, {
        action: 'approve',
        reviewer: forbidden,
        reviewedAtIso: '2026-02-01T10:00:00Z',
        decisionNote: 'pokus',
      });
      expect(rejectedAuto.ok).toBe(false);
      if (!rejectedAuto.ok) {
        expect(rejectedAuto.issue.code).toBe('E_AUTO_APPROVAL_FORBIDDEN');
      }
    }

    const approvedRes = reviewAllowanceCandidate(firstItem, {
      action: 'approve',
      reviewer: 'Ing. Petra Svobodová',
      reviewedAtIso: '2026-02-01T10:00:00Z',
      resolvedSlotId: 'sash.clearance',
      resolvedSide: 'top',
      decisionNote: 'Ověřeno proti fixtuře',
    });
    expect(approvedRes.ok).toBe(true);
    if (!approvedRes.ok) return;

    const candidatesById = Object.fromEntries(bundle.candidates.map((c) => [c.candidateId, c]));
    const blankSetRes = loadProductionAllowanceSetFromFile(
      path.resolve(process.cwd(), 'systems/cor70evo/allowances.yaml'),
    );
    expect(blankSetRes.ok).toBe(true);
    if (!blankSetRes.ok) return;

    const promoted = promoteApprovedCandidatesToAllowanceSet(
      blankSetRes.data,
      [approvedRes.item, ...tsQueue.slice(1)],
      candidatesById,
      slotRes.catalog,
      bundle.fileHash,
    );
    expect(promoted.ok).toBe(true);
    expect(promoted.promotedCount).toBe(1);
    expect(promoted.skippedPendingCount).toBe(tsQueue.length - 1);

    // CSV import musí odmítnout autoApprove=true
    const badCsv = [
      'slotId,side,nominal,tol_minus,tol_plus,unit,page,figure_or_table,note,status,autoApprove',
      'sash.clearance,all,3.5,0.2,0.2,mm,1,T1,test,verified,true',
    ].join('\n');
    const csvBadRes = importAllowanceCsvText({
      csvText: badCsv,
      systemId: 'TEST_CSV',
      systemName: 'Test CSV',
      documentName: 'TEST_DOC',
      catalog: slotRes.catalog,
      isFixture: true,
    });
    expect(csvBadRes.ok).toBe(false);
    expect(csvBadRes.issues.some((i) => i.code === 'E_AUTO_APPROVAL_FORBIDDEN')).toBe(true);
  });

  it('verifies all pilot systems are null/missing templates and rejects fixtures in production directories', () => {
    const slotRes = loadSlotCatalogFromDir();
    const pilotIds = [
      'cor60',
      'cor70evo',
      'cor2000',
      'cor2000_sliding',
      'cor4200',
      'cor4600',
      'cor_door_template',
    ];

    for (const sysId of pilotIds) {
      const filePath = path.resolve(process.cwd(), 'systems', sysId, 'allowances.yaml');
      const loaded = loadProductionAllowanceSetFromFile(filePath);
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) continue;

      expect(loaded.data.isFixture).toBe(false);
      expect(loaded.data.entries.every((e) => e.value === null && e.provenance.status === 'missing')).toBe(true);

      const validation = validateSystemAllowanceSet(loaded.data, slotRes.catalog);
      expect(validation.approximate).toBe(true);
      expect(validation.readiness.readyForExactCuts).toBe(false);
      expect(validation.readiness.readyForGlassOrder).toBe(false);

      const exactCutsRep = checkAllowanceCompleteness(sysId, 'exact_cuts', slotRes.catalog, loaded.data);
      expect(exactCutsRep.ready).toBe(false);
      expect(exactCutsRep.missingSlots.length).toBeGreaterThan(0);
    }

    // Pokus načíst fixturu přes produkční loader musí skončit E_TEST_SYSTEM_IN_PROD
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortizo-fixture-prod-'));
    try {
      const fixtureCopy = path.join(tempDir, 'allowances.yaml');
      fs.copyFileSync(path.join(FIXTURES_DIR, 'systems/test_window_allowances.yaml'), fixtureCopy);
      const blocked = loadProductionAllowanceSetFromFile(fixtureCopy);
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.issues.some((i) => i.code === 'E_TEST_SYSTEM_IN_PROD')).toBe(true);
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
