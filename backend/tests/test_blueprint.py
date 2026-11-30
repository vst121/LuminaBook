import asyncio
import io
import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

from app import main
from app.main import (
    ReadingBlueprint,
    request_reading_blueprint,
    select_blueprint_excerpts,
    validate_blueprint_anchors,
)


def valid_blueprint(anchor: dict[str, int]) -> dict[str, object]:
    return {
        "thesis": "The book explains how to build reliable AI systems.",
        "claims": [
            {"text": f"Claim {number}", "anchors": [anchor]}
            for number in range(1, 4)
        ],
        "questions": ["Question one?", "Question two?", "Question three?"],
        "slow_read": [
            {"title": "The framework", "reason": "It carries the main argument.", "anchors": [anchor]}
        ],
        "skim": [
            {"title": "Background", "reason": "It reviews familiar material.", "anchors": [anchor]}
        ],
    }


class ReadingBlueprintTests(unittest.TestCase):
    def test_excerpt_sampling_is_bounded_and_keeps_book_endpoints(self) -> None:
        sources = [
            {"page_number": page, "text": "x" * 2000}
            for page in range(1, 101)
        ]

        excerpts = select_blueprint_excerpts(sources)

        self.assertLessEqual(len(excerpts), 24)
        self.assertGreaterEqual(len(excerpts), 20)
        self.assertEqual(excerpts[0]["page_number"], 1)
        self.assertEqual(excerpts[-1]["page_number"], 100)
        self.assertLessEqual(sum(len(str(item["text"])) for item in excerpts), 32_000)

    def test_citations_must_match_supplied_pdf_pages(self) -> None:
        blueprint = ReadingBlueprint.model_validate(valid_blueprint({"page_number": 5}))

        with self.assertRaises(HTTPException) as error:
            validate_blueprint_anchors(
                blueprint,
                "pdf",
                [{"page_number": 2, "text": "Evidence"}],
            )

        self.assertEqual(error.exception.status_code, 502)

    def test_epub_chapter_references_are_validated(self) -> None:
        blueprint = ReadingBlueprint.model_validate(valid_blueprint({"chapter_number": 2}))

        validate_blueprint_anchors(
            blueprint,
            "epub",
            [{"chapter_number": 2, "text": "Evidence"}],
        )

        with self.assertRaises(HTTPException):
            validate_blueprint_anchors(
                blueprint,
                "epub",
                [{"chapter_number": 1, "text": "Evidence"}],
            )

    def test_provider_request_returns_validated_blueprint(self) -> None:
        response_body = json.dumps(
            {"choices": [{"message": {"content": json.dumps(valid_blueprint({"page_number": 1}))}}]}
        ).encode()
        with (
            patch.dict(
                os.environ,
                {
                    "LUMINABOOK_AI_BASE_URL": "https://ai.example/v1",
                    "LUMINABOOK_AI_API_KEY": "test-key",
                    "LUMINABOOK_AI_MODEL": "test-model",
                },
            ),
            patch("app.main.urlopen", return_value=io.BytesIO(response_body)) as urlopen,
        ):
            blueprint = request_reading_blueprint(
                "Test book",
                "pdf",
                [{"page_number": 1, "text": "Evidence"}],
            )

        self.assertEqual(len(blueprint.claims), 3)
        self.assertEqual(blueprint.claims[0].anchors[0].page_number, 1)
        self.assertTrue(urlopen.called)

    def test_epub_blueprint_is_generated_and_persisted(self) -> None:
        response_body = json.dumps(
            {
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(valid_blueprint({"chapter_number": 1}))
                        }
                    }
                ]
            }
        ).encode()
        with tempfile.TemporaryDirectory() as temporary_directory:
            data_dir = Path(temporary_directory)
            upload_dir = data_dir / "books"
            database_path = data_dir / "luminabook.sqlite3"
            with (
                patch.object(main, "DATA_DIR", data_dir),
                patch.object(main, "UPLOAD_DIR", upload_dir),
                patch.object(main, "DATABASE_PATH", database_path),
            ):
                main.initialize_database()
                book_id = "epub-blueprint-test"
                with zipfile.ZipFile(upload_dir / f"{book_id}.epub", "w") as archive:
                    archive.writestr(
                        "META-INF/container.xml",
                        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
                    )
                    archive.writestr(
                        "book.opf",
                        '<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>',
                    )
                    archive.writestr(
                        "chapter.xhtml",
                        "<html><body><h1>Reliable AI</h1><p>Evidence from this chapter.</p></body></html>",
                    )
                with main.database() as connection:
                    connection.execute(
                        """
                        INSERT INTO books
                            (id, title, original_filename, stored_filename, total_pages, current_page, file_type, progress_percent, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            book_id,
                            "Reliable AI",
                            "reliable.epub",
                            f"{book_id}.epub",
                            1,
                            1,
                            "epub",
                            0,
                            "2026-01-01T00:00:00+00:00",
                        ),
                    )
                with (
                    patch.dict(
                        os.environ,
                        {
                            "LUMINABOOK_AI_BASE_URL": "https://ai.example/v1",
                            "LUMINABOOK_AI_API_KEY": "test-key",
                            "LUMINABOOK_AI_MODEL": "test-model",
                        },
                    ),
                    patch("app.main.urlopen", return_value=io.BytesIO(response_body)),
                ):
                    generated = asyncio.run(main.generate_reading_blueprint(book_id))

                saved = main.get_reading_blueprint(book_id)

        self.assertEqual(generated["claims"][0]["anchors"][0]["chapter_number"], 1)
        self.assertEqual(saved["thesis"], generated["thesis"])
        self.assertIn("updated_at", saved)


if __name__ == "__main__":
    unittest.main()
