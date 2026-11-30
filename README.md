# LuminaBook

A compact, local-first PDF reader for studying AI, Agentic AI, AI Harness, and AI Evaluation. It keeps book files and reading data on your machine.

## Features

- Import PDF books up to 50 MB
- Read pages in the browser and jump between pages
- Save reading position and see per-book progress
- Attach notes and useful links to individual pages
- Keep the library, PDFs, progress, notes, and links in local files and SQLite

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
