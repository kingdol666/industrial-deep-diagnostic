"""R34-16 TDD: /inject InjectionMetadata carries confidence_scores/auto_proceed.

RED-first: these reproduce (a) the pydantic ValidationError when the injector
constructs metadata without the two fields, (b) the fixed predicate/score
mapping, and (c) the route returning a structured 4xx instead of a bare 500
when scored payload is malformed.

Run with the engine venv python (stdlib unittest, no pytest required):
    .venv/Scripts/python.exe -m unittest discover -s tests -v
"""
import asyncio
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import HTTPException  # noqa: E402

from engine.models import (  # noqa: E402
    ChunkSource,
    DimensionScores,
    InjectRequest,
    InjectionMetadata,
    ScoredChunk,
    Tier,
)
from engine.injector import KnowledgeInjector  # noqa: E402
from engine.storage import StorageManager  # noqa: E402


def _source():
    return ChunkSource(type="local_reference", path=None, url=None, title=None)


def _scores():
    return DimensionScores(
        D1_semantic=0.8, D2_param_match=0.7, D3_scenario=0.6,
        D4_source=0.5, D5_crossref=0.4,
    )


def _chunk(chunk_id, composite, injectable):
    return ScoredChunk(
        chunk_id=chunk_id,
        content=f"knowledge note {chunk_id}",
        source=_source(),
        scores=_scores(),
        composite_score=composite,
        tier=Tier.ACCEPTED,
        injectable=injectable,
    )


class TestInjectionMetadataDefaults(unittest.TestCase):
    def test_metadata_has_safe_defaults(self):
        # Required fields only; confidence_scores/auto_proceed must default
        # to [] / False instead of raising ValidationError.
        meta = InjectionMetadata(
            total_chunks_injected=0,
            total_columns=2,
            columns_matched=0,
            columns_without_knowledge=[],
            match_rate_pct=0.0,
        )
        self.assertEqual(meta.confidence_scores, [])
        self.assertIs(meta.auto_proceed, False)


class TestInjectorMetadataMapping(unittest.TestCase):
    def _inject(self, chunks, columns=None):
        columns = columns or [{"name": "spindle_vibration_mm_s", "type": "number"}]
        inj = KnowledgeInjector(chunks, columns, scenario="BOPET")
        return inj.inject()

    def test_confidence_scores_mapped_from_composite_score(self):
        chunks = [_chunk("c1", 8.5, injectable=True)]
        draft = self._inject(chunks)
        meta = draft.rag_injection_metadata
        self.assertEqual(meta.confidence_scores, [8.5])
        self.assertIs(meta.auto_proceed, True)

    def test_non_injectable_chunk_excluded_from_scores(self):
        chunks = [
            _chunk("c1", 8.5, injectable=True),
            _chunk("c2", 3.0, injectable=False),
        ]
        draft = self._inject(chunks)
        meta = draft.rag_injection_metadata
        self.assertEqual(meta.confidence_scores, [8.5])
        self.assertEqual(meta.total_chunks_injected, 1)

    def test_empty_chunks_auto_proceed_false(self):
        draft = self._inject([])
        meta = draft.rag_injection_metadata
        self.assertEqual(meta.confidence_scores, [])
        self.assertIs(meta.auto_proceed, False)

    def test_auto_proceed_requires_all_injectable(self):
        # The injector filters injectable chunks, so a surviving chunk is
        # injectable; auto_proceed stays True only when the chunk set is non-empty.
        draft = self._inject([_chunk("c1", 7.0, injectable=True)])
        self.assertIs(draft.rag_injection_metadata.auto_proceed, True)


class TestInjectRouteValidationError(unittest.TestCase):
    def test_malformed_scored_payload_returns_4xx_not_500(self):
        import server  # engine HTTP module (lazy storage; no lifespan startup)

        with tempfile.TemporaryDirectory() as td:
            sm = StorageManager(
                db_path=str(Path(td) / "retrieval_engine.db"),
                results_dir=str(Path(td) / "retrieval_runs"),
            )
            # Malformed scored chunk: scores dict misses every required dimension.
            sm.save_result("run_red", "scoring_result", {
                "chunks": [{
                    "chunk_id": "c1",
                    "source": {"type": "local_reference"},
                    "scores": {},
                    "composite_score": 5.0,
                    "tier": "REJECTED",
                    "injectable": False,
                }],
            })
            original = server.get_storage
            server.get_storage = lambda: sm
            try:
                req = InjectRequest(
                    retrieval_run_id="run_red",
                    column_details=[{"name": "x", "type": "number"}],
                )
                with self.assertRaises(HTTPException) as ctx:
                    asyncio.run(server.inject(req))
                self.assertEqual(ctx.exception.status_code, 422)
                self.assertIn("validation", ctx.exception.detail.lower())
            finally:
                server.get_storage = original


if __name__ == "__main__":
    unittest.main(verbosity=2)
