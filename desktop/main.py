"""Logiciel Windows « Détecteur d'accords ».

Lance un petit serveur local (rien n'est envoyé sur internet, à part le téléchargement
des modèles de séparation la première fois) et ouvre l'appli dans une fenêtre.
"""

from __future__ import annotations

import socket
import sys
import threading
import time
from pathlib import Path


def resource_dir() -> Path:
    # Avec PyInstaller, les fichiers sont décompressés dans sys._MEIPASS.
    return Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent))


def prepare_environment() -> None:
    """Fenêtre sans console : on redirige les messages vers un fichier journal,
    et on fournit ffmpeg (pour lire les MP3 / MP4) sans installation séparée."""
    import os

    log_dir = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "DetecteurAccords"
    log_dir.mkdir(parents=True, exist_ok=True)
    if sys.stdout is None or sys.stderr is None:
        log = open(log_dir / "journal.txt", "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stdout or log
        sys.stderr = sys.stderr or log
    try:
        import shutil

        import imageio_ffmpeg

        exe = Path(imageio_ffmpeg.get_ffmpeg_exe())
        bin_dir = log_dir / "ffmpeg"
        bin_dir.mkdir(exist_ok=True)
        target = bin_dir / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        if not target.exists():
            shutil.copy(exe, target)
        os.environ["PATH"] = f"{bin_dir}{os.pathsep}{os.environ.get('PATH', '')}"
    except Exception as exc:  # ffmpeg déjà installé, ou paquet absent
        print(f"ffmpeg intégré indisponible : {exc}")


def make_app():
    from fastapi import FastAPI
    from fastapi.staticfiles import StaticFiles

    root = resource_dir()
    sys.path.insert(0, str(root))
    from backend.separation_api import router

    app = FastAPI(title="Détecteur d'accords")
    app.include_router(router)
    app.mount("/", StaticFiles(directory=root / "frontend", html=True), name="frontend")
    return app


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def selftest(full: bool) -> int:
    """Vérification utilisée par la fabrication de l'installateur.
    --selftest-full lance une vraie séparation sur 8 secondes de son synthétique."""
    from fastapi.testclient import TestClient

    client = TestClient(make_app())
    assert client.get("/api/health").json()["ok"]
    assert "Détecteur" in client.get("/").text
    if full:
        import io
        import math
        import struct
        import wave

        sr, buf = 44100, io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(sr)
            frames = b"".join(
                struct.pack("<h", int(8000 * (math.sin(2 * math.pi * 110 * i / sr) + math.sin(2 * math.pi * 440 * i / sr))))
                for i in range(sr * 8)
            )
            w.writeframes(frames)
        job = client.post("/api/separate", files={"file": ("test.wav", buf.getvalue(), "audio/wav")}).json()
        for _ in range(1200):
            info = client.get(f"/api/separate/{job['id']}").json()
            if info["status"] in ("terminé", "erreur"):
                break
            if _ % 30 == 0:
                print(f"[{_} s] {info.get('message')} {info.get('progress')}", flush=True)
            time.sleep(1)
        print(info)
        assert info["status"] == "terminé", info
        keys = {s["key"] for s in info["stems"]}
        assert {"bass", "drums", "lead"} <= keys, keys
        assert client.get(info["stems"][0]["url"]).status_code == 200
    print("selftest ok")
    return 0


def main() -> int:
    prepare_environment()
    if "--selftest" in sys.argv or "--selftest-full" in sys.argv:
        return selftest("--selftest-full" in sys.argv)

    import uvicorn

    port = free_port()
    server = uvicorn.Server(uvicorn.Config(make_app(), host="127.0.0.1", port=port, log_level="warning", log_config=None))
    threading.Thread(target=server.run, daemon=True).start()
    while not server.started:
        time.sleep(0.05)
    url = f"http://127.0.0.1:{port}/"

    try:
        import webview  # fenêtre native (Edge WebView2, déjà présent sur Windows 10/11)

        webview.create_window("Détecteur d'accords", url, width=1200, height=900, min_size=(800, 600))
        webview.start()
    except Exception:
        import webbrowser

        webbrowser.open(url)
        print(f"Détecteur d'accords ouvert dans le navigateur : {url}")
        print("Ferme cette fenêtre pour quitter.")
        while True:
            time.sleep(3600)
    return 0


if __name__ == "__main__":
    # Indispensable dans un .exe PyInstaller : sinon chaque sous-processus de calcul
    # relance le logiciel entier au lieu de faire son travail (blocage).
    import multiprocessing

    multiprocessing.freeze_support()
    sys.exit(main())
