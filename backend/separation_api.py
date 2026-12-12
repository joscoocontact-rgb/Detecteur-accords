"""Routes web de la séparation des pistes (utilisées par le logiciel Windows)."""

from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import FileResponse

from . import separation

MAX_BYTES = 500 * 1024 * 1024  # 500 Mo (les clips vidéo sont lourds)
ALLOWED_EXT = {".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".mp4", ".mov", ".m4v", ".webm", ".mkv"}

router = APIRouter(prefix="/api")


@router.get("/health")
def health():
    return {"ok": True, "separation": True}


@router.post("/separate")
async def separate(file: UploadFile = File(...)):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(400, f"Format non pris en charge ({ext or 'inconnu'}).")
    fd, tmp = tempfile.mkstemp(suffix=ext)
    size = 0
    try:
        with os.fdopen(fd, "wb") as out:
            while chunk := await file.read(1 << 20):
                size += len(chunk)
                if size > MAX_BYTES:
                    raise HTTPException(413, "Fichier trop gros (500 Mo maximum).")
                out.write(chunk)
        job = separation.start_job(tmp)
    finally:
        os.unlink(tmp)
    return separation.job_info(job)


@router.get("/separate/{job_id}")
def status(job_id: str):
    job = separation.JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Séparation introuvable.")
    return separation.job_info(job)


@router.get("/separate/{job_id}/{stem}")
def stem_file(job_id: str, stem: str):
    job = separation.JOBS.get(job_id)
    if not job or stem not in job.stems:
        raise HTTPException(404, "Piste introuvable.")
    path = job.stems[stem]
    name = f"{separation.STEM_LABELS[stem]}{Path(path).suffix}"
    return FileResponse(path, filename=name)
