# LuminaBook

A compact, local-first PDF reader for studying AI, Agentic AI, AI Harness, and AI Evaluation. It keeps book files and reading data on your machine.

## Features

- Import PDF and EPUB books up to 50 MB
- Remove books from the library without deleting their files from the computer
- Read PDF pages or reflowable EPUB text in the browser
- Search locally indexed full text and jump to matching PDF pages or EPUB chapters
- Save reading position and see per-book progress
- Attach notes and useful links to PDF pages or EPUB reading locations
- Generate and save a pre-reading guide with a central thesis, linked claims, key questions, and slow-read/skim suggestions
- Keep the library, PDFs, progress, notes, and links in local files and SQLite

## Configure the pre-reading blueprint

The blueprint feature uses a hosted, OpenAI-compatible chat-completions API. Configure these environment variables in the same PowerShell window used to run the API:

```powershell
$env:LUMINABOOK_AI_BASE_URL = "https://your-provider.example/v1"
$env:LUMINABOOK_AI_API_KEY = "<your-api-key>"
$env:LUMINABOOK_AI_MODEL = "<model-name>"
```

Then start FastAPI as usual. The API key remains on the backend. Book text is extracted and sent to the configured provider only when you choose to build or regenerate a blueprint; up to 24 representative pages or EPUB chapters are included. Blueprints are saved locally with the book. PDF references link to pages, and EPUB references link to chapters.

## Run the API

From the project directory in PowerShell:

```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload
```

The API is available at `http://localhost:8000`; interactive API documentation is at `http://localhost:8000/docs`.

## Run the web app

In a second PowerShell window:

```powershell
cd frontend
pnpm install
pnpm start
```

Open `http://localhost:4200`. The Angular development server proxies `/api` requests to the local FastAPI server.
