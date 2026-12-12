"""Tests sur un morceau synthétique : C - G - Am - F à 120 BPM, avec un clic de batterie."""

import io

import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

from backend.analysis import SR, analyze_signal
from backend.app import app

PROGRESSION = [("C", [48, 60, 64, 67]), ("G", [43, 59, 62, 67]), ("Am", [45, 60, 64, 69]), ("F", [41, 60, 65, 69])]
BAR = 2.0  # 1 mesure de 4 temps à 120 BPM


def midi_to_hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def synth_song(repeats=2):
    t = np.arange(int(BAR * SR)) / SR
    env = np.minimum(1, t * 50) * np.exp(-t * 0.6)
    parts = []
    for _ in range(repeats):
        for _, notes in PROGRESSION:
            seg = np.zeros_like(t)
            for m in notes:
                f = midi_to_hz(m)
                for h, a in ((1, 1.0), (2, 0.4), (3, 0.2)):
                    seg += a * np.sin(2 * np.pi * f * h * t)
            parts.append(seg * env)
    y = np.concatenate(parts)
    y /= np.abs(y).max()
    # Clic sur chaque temps (0,5 s) pour que le tempo soit repérable.
    rng = np.random.default_rng(0)
    click = rng.standard_normal(int(0.02 * SR)) * np.exp(-np.linspace(0, 8, int(0.02 * SR)))
    for start in np.arange(0, len(y) / SR, 0.5):
        i = int(start * SR)
        y[i : i + len(click)] += 0.5 * click[: len(y) - i]
    return 0.5 * y / np.abs(y).max()


def chord_at(result, time):
    for c in result["chords"]:
        if c["start"] <= time < c["end"]:
            return c["label"]
    return None


def test_detects_progression_key_and_tempo():
    result = analyze_signal(synth_song(), SR)
    expected = [name for name, _ in PROGRESSION] * 2
    found = [chord_at(result, i * BAR + BAR / 2) for i in range(len(expected))]
    assert found == expected
    assert result["key"] == {"root": "C", "mode": "major"}
    assert 110 <= result["tempo"] <= 130
    assert set(result["main_chords"]) == {"C", "G", "Am", "F"}


def test_chord_notes():
    result = analyze_signal(synth_song(1), SR)
    am = next(c for c in result["chords"] if c["label"] == "Am")
    assert am["notes"] == ["A", "C", "E"]


def test_api_analyze_wav():
    buf = io.BytesIO()
    sf.write(buf, synth_song(1), SR, format="WAV")
    client = TestClient(app)
    resp = client.post("/api/analyze", files={"file": ("song.wav", buf.getvalue(), "audio/wav")})
    assert resp.status_code == 200
    assert resp.json()["chords"]


def test_api_rejects_bad_format():
    client = TestClient(app)
    resp = client.post("/api/analyze", files={"file": ("notes.txt", b"hello", "text/plain")})
    assert resp.status_code == 400


def test_bars_start_on_chord_changes():
    result = analyze_signal(synth_song(), SR)
    starts = {round(c["start"]) for c in result["chords"] if c["start"] > 0}
    assert starts, "il faut des changements d'accord"
    downbeats = [round(d) for d in result["downbeats"]]
    assert starts <= set(downbeats)
