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
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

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
    def test_removing_book_keeps_file_and_clears_its_library_data(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            data_dir = Path(temporary_directory)
            upload_dir = data_dir / "books"
            database_path = data_dir / "luminabook.sqlite3"
            book_id = "book-to-remove"
            stored_file = upload_dir / f"{book_id}.pdf"
            with (
                patch.object(main, "DATA_DIR", data_dir),
                patch.object(main, "UPLOAD_DIR", upload_dir),
                patch.object(main, "DATABASE_PATH", database_path),
            ):
                main.initialize_database()
                stored_file.write_bytes(b"keep this file")
                with main.database() as connection:
                    connection.execute(
                        """
                        INSERT INTO books
                            (id, title, original_filename, stored_filename, total_pages, current_page, file_type, progress_percent, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            book_id,
                            "Book to remove",
                            "original.pdf",
                            stored_file.name,
                            1,
                            1,
                            "pdf",
                            100,
                            "2026-01-01T00:00:00+00:00",
                        ),
                    )
                    connection.execute(
                        """
                        INSERT INTO annotations
                            (id, book_id, page_number, type, text, created_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (
                            "note-to-remove",
                            book_id,
                            1,
                            "note",
                            "A saved note",
                            "2026-01-01T00:00:00+00:00",
                        ),
                    )
                    connection.execute(
                        """
                        INSERT INTO blueprints (book_id, content_json, updated_at)
                        VALUES (?, ?, ?)
                        """,
                        (book_id, "{}", "2026-01-01T00:00:00+00:00"),
                    )
                    connection.execute(
                        """
                        INSERT INTO book_search_indexes (book_id, indexed_at)
                        VALUES (?, ?)
                        """,
                        (book_id, "2026-01-01T00:00:00+00:00"),
                    )
                    connection.execute(
                        """
                        INSERT INTO book_search_content
                            (book_id, anchor_number, content)
                        VALUES (?, ?, ?)
                        """,
                        (book_id, "1", "searchable content"),
                    )

                main.delete_book(book_id)

                with main.database() as connection:
                    self.assertIsNone(
                        connection.execute(
                            "SELECT id FROM books WHERE id = ?", (book_id,)
                        ).fetchone()
                    )
                    for table in (
                        "annotations",
                        "blueprints",
                        "book_search_indexes",
                        "book_search_content",
                    ):
                        self.assertIsNone(
                            connection.execute(
                                f"SELECT 1 FROM {table} WHERE book_id = ?",
                                (book_id,),
                            ).fetchone()
                        )
                self.assertTrue(stored_file.is_file())
                self.assertEqual(stored_file.read_bytes(), b"keep this file")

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

    def test_epub_search_indexes_full_text_and_links_to_its_chapter(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            data_dir = Path(temporary_directory)
            upload_dir = data_dir / "books"
            database_path = data_dir / "luminabook.sqlite3"
            book_id = "epub-search-test"
            book_path = upload_dir / f"{book_id}.epub"
            with (
                patch.object(main, "DATA_DIR", data_dir),
                patch.object(main, "UPLOAD_DIR", upload_dir),
                patch.object(main, "DATABASE_PATH", database_path),
            ):
                main.initialize_database()
                with zipfile.ZipFile(book_path, "w") as archive:
                    archive.writestr(
                        "mimetype",
                        "application/epub+zip",
                        compress_type=zipfile.ZIP_STORED,
                    )
                    archive.writestr(
                        "META-INF/container.xml",
                        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
                    )
                    archive.writestr(
                        "book.opf",
                        '<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>',
                    )
                    archive.writestr(
                        "one.xhtml",
                        "<html><body><p>Agent architecture basics.</p></body></html>",
                    )
                    archive.writestr(
                        "two.xhtml",
                        "<html><body><p>Agent evaluation improves system reliability.</p></body></html>",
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
                            "Searchable EPUB",
                            "searchable.epub",
                            book_path.name,
                            2,
                            1,
                            "epub",
                            0,
                            "2026-01-01T00:00:00+00:00",
                        ),
                    )

                results = main.search_book(book_id, "agent reliability")
                book_path.unlink()
                cached_results = main.search_book(book_id, "agent reliability")
                with self.assertRaises(HTTPException) as error:
                    main.search_book(book_id, "+++")
                self.assertEqual(error.exception.status_code, 422)

        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["chapter_number"], 2)
        self.assertIn("evaluation", results[0]["snippet"])
        self.assertEqual(cached_results, results)

    def test_pdf_search_indexes_text_and_links_to_its_page(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            data_dir = Path(temporary_directory)
            upload_dir = data_dir / "books"
            database_path = data_dir / "luminabook.sqlite3"
            book_id = "pdf-search-test"
            book_path = upload_dir / f"{book_id}.pdf"
            with (
                patch.object(main, "DATA_DIR", data_dir),
                patch.object(main, "UPLOAD_DIR", upload_dir),
                patch.object(main, "DATABASE_PATH", database_path),
            ):
                main.initialize_database()
                writer = PdfWriter()
                for text in (
                    "Agent design foundations.",
                    "Evaluation measures agent reliability.",
                ):
                    page = writer.add_blank_page(width=612, height=792)
                    font = DictionaryObject(
                        {
                            NameObject("/Type"): NameObject("/Font"),
                            NameObject("/Subtype"): NameObject("/Type1"),
                            NameObject("/BaseFont"): NameObject("/Helvetica"),
                        }
                    )
                    font_reference = writer._add_object(font)
                    page[NameObject("/Resources")] = DictionaryObject(
                        {
                            NameObject("/Font"): DictionaryObject(
                                {NameObject("/F1"): font_reference}
                            )
                        }
                    )
                    content = DecodedStreamObject()
                    content.set_data(
                        f"BT /F1 14 Tf 50 700 Td ({text}) Tj ET".encode()
                    )
                    page[NameObject("/Contents")] = writer._add_object(content)
                with book_path.open("wb") as file:
                    writer.write(file)
                with main.database() as connection:
                    connection.execute(
                        """
                        INSERT INTO books
                            (id, title, original_filename, stored_filename, total_pages, current_page, file_type, progress_percent, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            book_id,
                            "Searchable PDF",
                            "searchable.pdf",
                            book_path.name,
                            2,
                            1,
                            "pdf",
                            0,
                            "2026-01-01T00:00:00+00:00",
                        ),
                    )
                results = main.search_book(book_id, "evaluation reliability")

        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["page_number"], 2)
        self.assertIsNone(results[0]["chapter_number"])
        self.assertIn("Evaluation", results[0]["snippet"])


if __name__ == "__main__":
    unittest.main()
