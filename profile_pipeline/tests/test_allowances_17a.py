"""Unit a kontraktní testy pro KROK 17a (`profile_pipeline`).

Spustitelné přes `python3 -m unittest discover -s profile_pipeline/tests -v`
i přímo pod `pytest`.
"""

from __future__ import annotations

import json
from pathlib import Path
import unittest

from profile_pipeline.allowance_candidates import extract_allowance_candidates
from profile_pipeline.allowance_parsers import parse_allowance_csv_rows
from profile_pipeline.allowance_review import (
    AutoApprovalForbiddenError,
    SourceExcerptMissingError,
    build_extraction_bundle,
    create_review_queue,
    submit_human_review,
)
from profile_pipeline.allowance_schemas import (
    AllowanceReviewQueueItem,
    load_allowance_json_schema,
    validate_against_json_schema,
    verify_schema_parity_with_files,
)
from profile_pipeline.catalog_index import index_catalog_pages

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
FIXTURE_CATALOG_PATH = REPO_ROOT / "tests" / "fixtures" / "catalogs" / "test_catalog_pages.json"


class AllowancePipeline17aTests(unittest.TestCase):
    def setUp(self) -> None:
        self.fixture_doc = json.loads(FIXTURE_CATALOG_PATH.read_text(encoding="utf-8"))
        self.pages = [(int(p["page"]), str(p["text"])) for p in self.fixture_doc["pages"]]

    def test_catalog_index_coverage_and_damaged_ratio(self) -> None:
        text_index = index_catalog_pages(self.pages)
        self.assertEqual(text_index.totalPages, 5)
        self.assertEqual(text_index.emptyPages, 1)
        self.assertEqual(text_index.damagedPages, 1)
        self.assertEqual(text_index.indexedPages, 3)
        self.assertAlmostEqual(text_index.pageCoverageRatio, 3 / 5, places=6)
        self.assertAlmostEqual(text_index.damagedPageRatio, 1 / 5, places=6)

        by_page = {p.page: p for p in text_index.pages}
        self.assertEqual(by_page[1].status, "ok")
        self.assertEqual(by_page[4].status, "empty")
        self.assertEqual(by_page[5].status, "damaged")

    def test_candidate_extraction_normalization_and_ambiguities(self) -> None:
        text_index = index_catalog_pages(self.pages)
        candidates, unrecognized = extract_allowance_candidates(
            self.fixture_doc["documentId"],
            self.pages,
            text_index,
        )

        # Každý kandidát musí mít sourceExcerpt a autoApprovalBlocked=True
        self.assertGreaterEqual(len(candidates), 9)
        for cand in candidates:
            self.assertTrue(cand.sourceExcerpt.strip())
            self.assertTrue(cand.autoApprovalBlocked)

        # Nepoznané řádky (např. marketingový text a délka profilu bez pojmu vůle)
        self.assertGreaterEqual(len(unrecognized), 2)

        by_raw = {c.rawLine: c for c in candidates}

        c_clear = by_raw["Vůle křídla horní: 3,5 mm ± 0,2 mm"]
        self.assertEqual(c_clear.slotIdHint, "sash.clearance")
        self.assertEqual(c_clear.sideHint, "top")
        self.assertEqual(c_clear.normalizedNominal, 3.5)
        self.assertEqual(c_clear.normalizedUnit, "mm")
        self.assertEqual(c_clear.normalizedTolerance, {"minus": 0.2, "plus": 0.2})
        self.assertIn("decimal_comma_normalized", c_clear.ambiguities)

        c_asym = by_raw["Přesah křídla pantová strana: 8,0 mm +0,3 / -0,1 mm"]
        self.assertEqual(c_asym.slotIdHint, "sash.overlap")
        self.assertEqual(c_asym.sideHint, "hinge_side")
        self.assertEqual(c_asym.normalizedNominal, 8.0)
        self.assertEqual(c_asym.normalizedTolerance, {"minus": 0.1, "plus": 0.3})

        c_range = by_raw["Obvodová vůle zasklení: 4 - 6 mm"]
        self.assertEqual(c_range.slotIdHint, "glazing.edge_clearance")
        self.assertIsNone(c_range.normalizedNominal)
        self.assertEqual(c_range.normalizedTolerance, {"min": 4.0, "max": 6.0})
        self.assertIn("range_without_nominal", c_range.ambiguities)

        c_cm = by_raw["Montážní spára: 1,5 cm"]
        self.assertEqual(c_cm.slotIdHint, "frame.install_gap")
        self.assertEqual(c_cm.normalizedNominal, 15.0)
        self.assertEqual(c_cm.normalizedUnit, "mm")
        self.assertIn("ambiguous_unit", c_cm.ambiguities)

        c_unitless = by_raw["Mezera u prahu spodní: 5"]
        self.assertIsNone(c_unitless.slotIdHint)
        self.assertIsNone(c_unitless.normalizedUnit)
        self.assertIn("ambiguous_term", c_unitless.ambiguities)
        self.assertIn("ambiguous_unit", c_unitless.ambiguities)

        c_ocr_o = by_raw["Zkrácení lišty horní: 2,O mm"]
        self.assertEqual(c_ocr_o.normalizedNominal, 2.0)
        self.assertIn("ocr_o_zero", c_ocr_o.ambiguities)

        c_ocr_l = by_raw["Zapuštění skla levá: 1l,5 mm"]
        self.assertEqual(c_ocr_l.normalizedNominal, 11.5)
        self.assertIn("ocr_l_one", c_ocr_l.ambiguities)

        c_dmg = by_raw["Vůle křídla spodní: 4,0 mm"]
        self.assertIn("damaged_page_source", c_dmg.ambiguities)

    def test_auto_approval_strictly_forbidden_in_review_and_csv(self) -> None:
        text_index = index_catalog_pages(self.pages)
        candidates, _ = extract_allowance_candidates(
            self.fixture_doc["documentId"],
            self.pages,
            text_index,
        )
        queue = create_review_queue(candidates, "cor70evo")
        self.assertEqual(len(queue), len(candidates))

        for item in queue:
            self.assertFalse(item.autoApproved)
            self.assertIn(item.reviewStatus, ("pending", "needs_review"))
            self.assertIsNone(item.reviewedBy)

        first = queue[0]
        for forbidden_actor in ("auto", "automatic", "system", "bot", "parser", "ai", "llm", ""):
            with self.assertRaises(AutoApprovalForbiddenError):
                submit_human_review(
                    first,
                    action="approve",
                    reviewer=forbidden_actor,
                    reviewed_at_iso="2026-02-01T10:00:00Z",
                    decision_note="Pokus o automatické schválení",
                )

        # Položka bez výřezu nesmí projít schválením
        missing_excerpt_item = AllowanceReviewQueueItem(
            reviewId=first.reviewId,
            candidateId=first.candidateId,
            systemId=first.systemId,
            slotId="sash.clearance",
            side="top",
            reviewStatus="pending",
            reviewedBy=None,
            reviewedAt=None,
            decisionNote="chybí výřez",
            autoApproved=False,
            sourceDocument="doc.pdf",
            sourcePage=1,
            sourceExcerpt=" ",
        )
        with self.assertRaises(SourceExcerptMissingError):
            submit_human_review(
                missing_excerpt_item,
                action="approve",
                reviewer="Ing. Petra Svobodová",
                reviewed_at_iso="2026-02-01T10:00:00Z",
                decision_note="kontrola",
            )

        approved = submit_human_review(
            first,
            action="approve",
            reviewer="Ing. Petra Svobodová",
            reviewed_at_iso="2026-02-01T10:00:00Z",
            decision_note="Ověřeno proti tabulce T1 katalogu.",
        )
        self.assertEqual(approved.reviewStatus, "approved")
        self.assertEqual(approved.reviewedBy, "Ing. Petra Svobodová")
        self.assertFalse(approved.autoApproved)

        # CSV parser nesmí povolit autoApprove=true ani status=verified
        bad_csv = (
            "slotId,side,nominal,tol_minus,tol_plus,unit,page,figure_or_table,note,status,autoApprove\n"
            "sash.clearance,all,3.5,0.2,0.2,mm,1,T1,test,verified,true\n"
        )
        with self.assertRaises(AutoApprovalForbiddenError):
            parse_allowance_csv_rows(bad_csv, "TEST_WINDOW", "Test", "TEST_DOC")

        ok_csv = (
            "slotId,side,nominal,tol_minus,tol_plus,unit,page,figure_or_table,note,status,autoApprove\n"
            "sash.clearance,all,3.5,0.2,0.2,mm,1,T1,čeká na revizi,needs_review,false\n"
        )
        parsed_set = parse_allowance_csv_rows(ok_csv, "TEST_WINDOW", "Test", "TEST_DOC", is_fixture=True)
        self.assertEqual(parsed_set["entries"][0]["provenance"]["status"], "needs_review")
        schema_set = load_allowance_json_schema("system_allowance_set.schema.json")
        self.assertEqual(validate_against_json_schema(parsed_set, schema_set), [])

    def test_schema_parity_and_bundle_contract(self) -> None:
        hashes = verify_schema_parity_with_files()
        self.assertEqual(len(hashes), 5)

        text_index = index_catalog_pages(self.pages)
        candidates, unrecognized = extract_allowance_candidates(
            self.fixture_doc["documentId"],
            self.pages,
            text_index,
        )
        queue = create_review_queue(candidates, "cor70evo")
        bundle = build_extraction_bundle(
            document_id=self.fixture_doc["documentId"],
            source_file=self.fixture_doc["sourceFile"],
            file_hash=self.fixture_doc["fileHash"],
            text_index=text_index,
            candidates=candidates,
            unrecognized_lines=unrecognized,
            review_queue=queue,
        )
        self.assertEqual(bundle["schemaVersion"], 1)
        self.assertEqual(len(bundle["reviewQueue"]), len(bundle["candidates"]))


if __name__ == "__main__":
    unittest.main()
