"""Séparation des pistes (basse, batterie, piano, guitare, voix lead, chœurs, autres).

Étape 1 : Demucs 6 pistes (htdemucs_6s) -> basse, batterie, piano, guitare, voix, autres.
Étape 2 : modèle karaoké (UVR MDX-Net Karaoke 2) sur la piste voix -> voix lead / chœurs.

Les modèles sont téléchargés automatiquement au premier usage (environ 200 Mo),
puis gardés dans le dossier des modèles.
"""

from __future__ import annotations

import os
import shutil
import threading
import traceback
import uuid
from dataclasses import dataclass, field
from pathlib import Path

STEMS_MODEL = "htdemucs_6s.yaml"
KARAOKE_MODEL = "UVR_MDXNET_KARA_2.onnx"

# Nom des pistes dans l'appli, dans l'ordre d'affichage.
STEM_LABELS = {
    "bass": "Basse",
    "drums": "Batterie",
    "piano": "Clavier",
    "guitar": "Guitare",
    "lead": "Voix lead",
    "backing": "Chœurs",
    "other": "Autres",
}


def data_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.path.join(Path.home(), ".local", "share")
    d = Path(base) / "DetecteurAccords"
    d.mkdir(parents=True, exist_ok=True)
    return d


@dataclass
class Job:
    id: str
    status: str = "en attente"  # en attente | en cours | terminé | erreur
    progress: float = 0.0
    message: str = ""
    stems: dict[str, str] = field(default_factory=dict)  # clé -> chemin du fichier
    error: str = ""


JOBS: dict[str, Job] = {}
_LOCK = threading.Lock()  # une séparation à la fois (le processeur est déjà bien occupé)


def _find(files: list[str], word: str) -> str | None:
    word = f"({word})".lower()
    return next((f for f in files if word in Path(f).name.lower()), None)


def _run(job: Job, src: Path, out_dir: Path) -> None:
    from audio_separator.separator import Separator  # import lourd : seulement ici

    with _LOCK:
        try:
            job.status = "en cours"
            models = data_dir() / "models"
            sep = Separator(
                model_file_dir=str(models),
                output_dir=str(out_dir),
                output_format="MP3",
                output_bitrate="192k",
                log_level=30,
            )
            job.message = "Chargement du modèle (téléchargé la première fois, ~200 Mo)…"
            job.progress = 0.05
            sep.load_model(STEMS_MODEL)
            job.message = "Séparation des instruments…"
            job.progress = 0.15
            files = [str(out_dir / f) for f in sep.separate(str(src))]
            for key, word in (("bass", "Bass"), ("drums", "Drums"), ("piano", "Piano"),
                              ("guitar", "Guitar"), ("other", "Other")):
                f = _find(files, word)
                if f:
                    job.stems[key] = f
            vocals = _find(files, "Vocals")

            if vocals:
                job.message = "Séparation de la voix lead et des chœurs…"
                job.progress = 0.65
                sep.load_model(KARAOKE_MODEL)
                vfiles = [str(out_dir / f) for f in sep.separate(vocals)]
                lead = _find(vfiles, "Vocals")
                backing = _find(vfiles, "Instrumental")
                if lead:
                    job.stems["lead"] = lead
                if backing:
                    job.stems["backing"] = backing
                if not (lead and backing):
                    job.stems["lead"] = vocals

            job.progress = 1.0
            job.message = "Terminé"
            job.status = "terminé"
        except Exception as exc:  # on remonte l'erreur à l'interface
            job.status = "erreur"
            job.error = f"{exc}"
            job.message = "La séparation a échoué."
            traceback.print_exc()


def start_job(src_path: str) -> Job:
    job = Job(id=uuid.uuid4().hex[:12])
    out_dir = data_dir() / "pistes" / job.id
    out_dir.mkdir(parents=True, exist_ok=True)
    src = out_dir / ("source" + Path(src_path).suffix.lower())
    shutil.copy(src_path, src)
    JOBS[job.id] = job
    threading.Thread(target=_run, args=(job, src, out_dir), daemon=True).start()
    return job


def job_info(job: Job) -> dict:
    return {
        "id": job.id,
        "status": job.status,
        "progress": round(job.progress, 3),
        "message": job.message,
        "error": job.error,
        "stems": [
            {"key": k, "label": STEM_LABELS[k], "url": f"/api/separate/{job.id}/{k}"}
            for k in STEM_LABELS if k in job.stems
        ],
    }
