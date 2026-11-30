from __future__ import annotations

import io
import sqlite3
import uuid
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, Literal
from urllib.parse import urlparse

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from pypdf import PdfReader
from pypdf.errors import PdfReadError

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"
UPLOAD_DIR = DATA_DIR / "books"
DATABASE_PATH = DATA_DIR / "luminabook.sqlite3"
MAX_UPLOAD_BYTES = 50 * 1024 * 1024


@contextmanager
def database() -> Iterator[sqlite3.Connection]:
    connection = sqlite3.connect(DATABASE_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_database() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    with database() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS books (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                original_filename TEXT NOT NULL,
                stored_filename TEXT NOT NULL,
                total_pages INTEGER NOT NULL CHECK (total_pages > 0),
                current_page INTEGER NOT NULL DEFAULT 1 CHECK (current_page > 0),
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS annotations (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                page_number INTEGER NOT NULL CHECK (page_number > 0),
                type TEXT NOT NULL CHECK (type IN ('note', 'link')),
                text TEXT NOT NULL,
                url TEXT,
                created_at TEXT NOT NULL
            );
            """
        )


@asynccontextmanager
async def lifespan(_: FastAPI):
    initialize_database()
    yield


app = FastAPI(title="LuminaBook API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:4200", "http://127.0.0.1:4200"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class ProgressUpdate(BaseModel):
    page_number: int = Field(ge=1)


class AnnotationCreate(BaseModel):
    page_number: int = Field(ge=1)
    type: Literal["note", "link"]
    text: str = Field(min_length=1, max_length=5000)
    url: str | None = Field(default=None, max_length=2048)


def get_book(book_id: str) -> sqlite3.Row:
    with database() as connection:
        book = connection.execute(
            "SELECT * FROM books WHERE id = ?", (book_id,)
        ).fetchone()
    if book is None:
        raise HTTPException(status_code=404, detail="Book not found")
    return book


def serialize_book(book: sqlite3.Row) -> dict[str, object]:
    return {
        "id": book["id"],
        "title": book["title"],
        "original_filename": book["original_filename"],
        "total_pages": book["total_pages"],
        "current_page": book["current_page"],
        "created_at": book["created_at"],
    }


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/books")
def list_books() -> list[dict[str, object]]:
    with database() as connection:
        books = connection.execute(
            "SELECT * FROM books ORDER BY created_at DESC"
        ).fetchall()
    return [serialize_book(book) for book in books]


@app.post("/api/books", status_code=201)
async def upload_book(file: UploadFile = File(...)) -> dict[str, object]:
    original_filename = Path(file.filename or "book.pdf").name
    if Path(original_filename).suffix.lower() != ".pdf":
        raise HTTPException(status_code=415, detail="Only PDF files are supported")

    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="PDF must be 50 MB or smaller")
    if not content.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="The uploaded file is not a valid PDF")

    try:
        reader = PdfReader(io.BytesIO(content), strict=False)
        total_pages = len(reader.pages)
    except (PdfReadError, ValueError, OSError) as exc:
        raise HTTPException(status_code=400, detail="The uploaded PDF could not be read") from exc
    if total_pages < 1:
        raise HTTPException(status_code=400, detail="The PDF contains no pages")

    book_id = uuid.uuid4().hex
    stored_filename = f"{book_id}.pdf"
    title = Path(original_filename).stem.strip() or "Untitled book"
    created_at = datetime.now(timezone.utc).isoformat()
    stored_path = UPLOAD_DIR / stored_filename
    stored_path.write_bytes(content)
    try:
        with database() as connection:
            connection.execute(
                """
                INSERT INTO books
                    (id, title, original_filename, stored_filename, total_pages, current_page, created_at)
                VALUES (?, ?, ?, ?, ?, 1, ?)
                """,
                (book_id, title, original_filename, stored_filename, total_pages, created_at),
            )
    except Exception:
        stored_path.unlink(missing_ok=True)
        raise

    return {
        "id": book_id,
        "title": title,
        "original_filename": original_filename,
        "total_pages": total_pages,
        "current_page": 1,
        "created_at": created_at,
    }


@app.get("/api/books/{book_id}/pdf")
def get_pdf(book_id: str) -> FileResponse:
    book = get_book(book_id)
    pdf_path = UPLOAD_DIR / book["stored_filename"]
    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="Stored PDF file is missing")
    return FileResponse(
        pdf_path,
        media_type="application/pdf",
        filename=book["original_filename"],
        content_disposition_type="inline",
    )


@app.put("/api/books/{book_id}/progress")
def update_progress(book_id: str, progress: ProgressUpdate) -> dict[str, int]:
    book = get_book(book_id)
    if progress.page_number > book["total_pages"]:
        raise HTTPException(status_code=422, detail="Page number exceeds the book length")
    with database() as connection:
        connection.execute(
            "UPDATE books SET current_page = ? WHERE id = ?",
            (progress.page_number, book_id),
        )
    return {"current_page": progress.page_number}


@app.get("/api/books/{book_id}/annotations")
def list_annotations(
    book_id: str, page_number: int | None = None
) -> list[dict[str, object]]:
    book = get_book(book_id)
    if page_number is not None and not 1 <= page_number <= book["total_pages"]:
        raise HTTPException(status_code=422, detail="Page number is outside the book")
    query = "SELECT * FROM annotations WHERE book_id = ?"
    parameters: tuple[object, ...] = (book_id,)
    if page_number is not None:
        query += " AND page_number = ?"
        parameters += (page_number,)
    query += " ORDER BY created_at DESC"
    with database() as connection:
        annotations = connection.execute(query, parameters).fetchall()
    return [dict(annotation) for annotation in annotations]


@app.post("/api/books/{book_id}/annotations", status_code=201)
def create_annotation(book_id: str, annotation: AnnotationCreate) -> dict[str, object]:
    book = get_book(book_id)
    if annotation.page_number > book["total_pages"]:
        raise HTTPException(status_code=422, detail="Page number exceeds the book length")
    text = annotation.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Annotation text cannot be blank")
    url = annotation.url.strip() if annotation.url else None
    if annotation.type == "link":
        parsed_url = urlparse(url or "")
        if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc:
            raise HTTPException(status_code=422, detail="Links must use a valid http or https URL")
    else:
        url = None

    annotation_id = uuid.uuid4().hex
    created_at = datetime.now(timezone.utc).isoformat()
    with database() as connection:
        connection.execute(
            """
            INSERT INTO annotations (id, book_id, page_number, type, text, url, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                annotation_id,
                book_id,
                annotation.page_number,
                annotation.type,
                text,
                url,
                created_at,
            ),
        )
    return {
        "id": annotation_id,
        "book_id": book_id,
        "page_number": annotation.page_number,
        "type": annotation.type,
        "text": text,
        "url": url,
        "created_at": created_at,
    }


@app.delete("/api/annotations/{annotation_id}", status_code=204)
def delete_annotation(annotation_id: str) -> None:
    with database() as connection:
        result = connection.execute(
            "DELETE FROM annotations WHERE id = ?", (annotation_id,)
        )
    if result.rowcount == 0:
        raise HTTPException(status_code=404, detail="Annotation not found")
