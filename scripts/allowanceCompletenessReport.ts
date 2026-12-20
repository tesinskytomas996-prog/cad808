import { pathToFileURL } from 'node:url';
import { loadProductionMultimodalSystems } from '../src/data/systems/systemsFsLoader';

/**
 * KROK 17a(e) — Report úplnosti šablon a matic vůlí pro všechny systémy v `systems/`.
 */

export interface SystemCompletenessSummaryRow {
  readonly systemId: string;
  readonly familyId: string;
  readonly totalSlotsForFamily: number;
  readonly missingSlotsCount: number;
  readonly needsReviewSlotsCount: number;
  readonly filledOrVerifiedSlotsCount: number;
  readonly completenessPct: number;
  readonly readyForExactCuts: boolean;
  readonly readyForGlassOrder: boolean;
  readonly readyForCuttingList: boolean;
  readonly approximate: boolean;
  readonly blockersCount: number;
}

export function generateAllowanceCompletenessReport(): {
  readonly totalSlotsInCatalog: number;
  readonly totalFamilies: number;
  readonly rows: readonly SystemCompletenessSummaryRow[];
  readonly directoryIssuesCount: number;
} {
  const loaded = loadProductionMultimodalSystems();
  const rows: SystemCompletenessSummaryRow[] = [];

  for (const item of loaded.systems) {
    const system = item.system;
    const allowanceSet = item.allowanceSet;
    const report = item.report;
    if (!system) continue;

    const familySlots = loaded.slotCatalog.slots.filter(
      (s) => s.families.length === 0 || s.families.includes(system.family),
    );
    const totalSlots = familySlots.length;

    let filled = 0;
    let needsReview = 0;
    let missing = 0;

    for (const slot of familySlots) {
      const entry = allowanceSet?.entries.find((e) => e.slotId === slot.id);
      if (!entry || entry.value === null || entry.provenance.status === 'missing') {
        missing += 1;
      } else if (entry.provenance.status === 'needs_review') {
        needsReview += 1;
      } else {
        filled += 1;
      }
    }

    const completenessPct = totalSlots > 0 ? Math.round((filled / totalSlots) * 1000) / 10 : 0;

    rows.push({
      systemId: system.id,
      familyId: system.family,
      totalSlotsForFamily: totalSlots,
      missingSlotsCount: missing,
      needsReviewSlotsCount: needsReview,
      filledOrVerifiedSlotsCount: filled,
      completenessPct,
      readyForExactCuts: report?.outputs.cutting_list.ready ?? false,
      readyForGlassOrder: report?.outputs.glass_list.ready ?? false,
      readyForCuttingList: report?.outputs.cutting_list.ready ?? false,
      approximate: report?.approximate ?? true,
      blockersCount: report?.issues.length ?? item.loaderIssues.length,
    });
  }

  return {
    totalSlotsInCatalog: loaded.slotCatalog.slots.length,
    totalFamilies: loaded.familyCatalogResult.catalog.families.length,
    rows,
    directoryIssuesCount: loaded.directoryIssues.length,
  };
}

function main(): void {
  const jsonMode = process.argv.includes('--json');
  const summary = generateAllowanceCompletenessReport();
  if (jsonMode) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log(
    `=== Report úplnosti matice vůlí (katalog slotů: ${summary.totalSlotsInCatalog}, rodin: ${summary.totalFamilies}) ===`,
  );
  console.table(
    summary.rows.map((r) => ({
      system: r.systemId,
      rodina: r.familyId,
      sloty: `${r.filledOrVerifiedSlotsCount}/${r.totalSlotsForFamily}`,
      chybi: r.missingSlotsCount,
      k_revizi: r.needsReviewSlotsCount,
      uplnost_pct: r.completenessPct,
      presny_rez: r.readyForExactCuts,
      sklo: r.readyForGlassOrder,
      priblizne: r.approximate,
    })),
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
