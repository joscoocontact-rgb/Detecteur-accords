"""Serveur web : reçoit un fichier audio, renvoie l'analyse, sert l'interface."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.staticfiles import StaticFiles

from .analysis import analyze_file

try:  # la séparation demande des paquets lourds (audio-separator) : optionnelle
    from .separation_api import router as separation_router
except ImportError:  # pragma: no cover
    separation_router = None

MAX_BYTES = 50 * 1024 * 1024  # 50 Mo
ALLOWED_EXT = {".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".mp4", ".mov", ".m4v", ".webm", ".mkv"}
FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"

app = FastAPI(title="Détecteur d'accords")


@app.post("/api/analyze")
async def analyze(file: UploadFile = File(...), vocab: str = Form("simple")):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(400, f"Format non pris en charge ({ext or 'inconnu'}).")
    data = await file.read()
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "Fichier trop gros (50 Mo maximum).")

    fd, tmp_path = tempfile.mkstemp(suffix=ext)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        try:
            return analyze_file(tmp_path, vocab=vocab)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except Exception as exc:  # fichier illisible, codec manquant...
            raise HTTPException(422, f"Impossible de lire ce fichier audio : {exc}") from exc
    finally:
        os.unlink(tmp_path)


if separation_router is not None:
    app.include_router(separation_router)

app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
