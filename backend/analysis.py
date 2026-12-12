"""Analyse d'un morceau : tempo, temps, tonalité et accords horodatés.

Approche (simple, robuste, sans modèle à télécharger) :
1. On sépare la partie harmonique de la partie percussive (HPSS) pour que
   la batterie ne brouille pas les accords.
2. On repère les temps (beat tracking) : les changements d'accord sont alignés
   sur les temps, comme un musicien les lirait.
3. Pour chaque temps, on calcule le chroma (énergie des 12 notes) et on le
   compare à des gabarits d'accords (majeur, mineur, 7e...).
4. Un lissage (Viterbi / HMM) évite que l'accord « clignote » d'un temps à
   l'autre.
5. La tonalité est estimée avec les profils de Krumhansl.

Le détecteur est isolé dans `detect_chords` pour pouvoir le remplacer plus tard
par un modèle plus précis (BTC, Chordino, madmom...) ou ajouter Demucs.
"""

from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np

SR = 22050
HOP = 512

SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]

# Intervalles (en demi-tons depuis la fondamentale) et poids de chaque note.
# Les accords enrichis ont une petite pénalité pour ne pas être choisis à tort.
CHORD_QUALITIES = {
    "": ({0: 1.0, 4: 1.0, 7: 1.0}, 0.0),          # majeur
    "m": ({0: 1.0, 3: 1.0, 7: 1.0}, 0.0),         # mineur
    "7": ({0: 1.0, 4: 1.0, 7: 1.0, 10: 0.8}, 0.03),
    "maj7": ({0: 1.0, 4: 1.0, 7: 1.0, 11: 0.8}, 0.03),
    "m7": ({0: 1.0, 3: 1.0, 7: 1.0, 10: 0.8}, 0.03),
}
VOCABULARIES = {
    "simple": ["", "m"],
    "full": ["", "m", "7", "maj7", "m7"],
}

# Profils de Krumhansl-Kessler (majeur / mineur), fondamentale = Do.
KK_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
KK_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])

# Tonalités qui s'écrivent avec des bémols.
FLAT_MAJOR_ROOTS = {5, 10, 3, 8, 1, 6}  # F, Bb, Eb, Ab, Db, Gb
FLAT_MINOR_ROOTS = {2, 7, 0, 5, 10, 3}  # Dm, Gm, Cm, Fm, Bbm, Ebm


@dataclass
class ChordTemplate:
    label: str
    root: int | None
    quality: str | None
    vector: np.ndarray
    penalty: float


def build_templates(vocab: str = "simple") -> list[ChordTemplate]:
    qualities = VOCABULARIES.get(vocab, VOCABULARIES["simple"])
    templates = []
    for quality in qualities:
        intervals, penalty = CHORD_QUALITIES[quality]
        for root in range(12):
            vec = np.zeros(12)
            for interval, weight in intervals.items():
                vec[(root + interval) % 12] = weight
            vec /= np.linalg.norm(vec)
            templates.append(ChordTemplate("", root, quality, vec, penalty))
    return templates


def estimate_key(chroma_mean: np.ndarray) -> tuple[int, str]:
    """Retourne (fondamentale 0-11, 'major' | 'minor')."""
    best = (-np.inf, 0, "major")
    for root in range(12):
        for mode, profile in (("major", KK_MAJOR), ("minor", KK_MINOR)):
            corr = np.corrcoef(chroma_mean, np.roll(profile, root))[0, 1]
            if corr > best[0]:
                best = (corr, root, mode)
    return best[1], best[2]


def note_names_for_key(root: int, mode: str) -> list[str]:
    flats = root in (FLAT_MAJOR_ROOTS if mode == "major" else FLAT_MINOR_ROOTS)
    return FLAT_NAMES if flats else SHARP_NAMES


def detect_chords(
    beat_chroma: np.ndarray,
    beat_energy: np.ndarray,
    vocab: str = "simple",
    self_prob: float = 0.85,
) -> list[int]:
    """Retourne l'indice d'état (accord) pour chaque segment.

    Le dernier état (indice len(templates)) représente « pas d'accord » (N).
    """
    templates = build_templates(vocab)
    mat = np.stack([t.vector for t in templates])  # (n_chords, 12)
    penalties = np.array([t.penalty for t in templates])[:, None]

    norms = np.linalg.norm(beat_chroma, axis=0, keepdims=True) + 1e-9
    scores = mat @ (beat_chroma / norms) - penalties  # cosinus, (n_chords, n_beats)

    # Score « pas d'accord » : fort quand le segment est presque silencieux.
    rel_energy = beat_energy / (beat_energy.max() + 1e-9)
    no_chord = np.clip(1.0 - rel_energy / 0.08, 0.0, 1.0)

    all_scores = np.vstack([scores, no_chord[None, :]])
    # Transformation en pseudo-probabilités (softmax « dur »).
    beta = 25.0
    probs = np.exp(beta * (all_scores - all_scores.max(axis=0, keepdims=True)))
    probs /= probs.sum(axis=0, keepdims=True)

    n_states = probs.shape[0]
    transition = librosa.sequence.transition_loop(n_states, self_prob)
    return list(librosa.sequence.viterbi(probs, transition))


def estimate_bar_phase(change_beats: list[int], beats_per_bar: int = 4) -> int:
    """Indice (0-3) du premier temps de mesure parmi les premiers temps détectés."""
    counts = [0] * beats_per_bar
    for b in change_beats:
        counts[b % beats_per_bar] += 1
    return int(np.argmax(counts)) if any(counts) else 0


def chord_label(state: int, templates: list[ChordTemplate], names: list[str]) -> str:
    if state >= len(templates):
        return "N"
    t = templates[state]
    return f"{names[t.root]}{t.quality}"


def chord_notes(state: int, templates: list[ChordTemplate], names: list[str]) -> list[str]:
    if state >= len(templates):
        return []
    t = templates[state]
    intervals = sorted(CHORD_QUALITIES[t.quality][0])
    return [names[(t.root + i) % 12] for i in intervals]


def analyze_file(path: str, vocab: str = "simple") -> dict:
    y, sr = librosa.load(path, sr=SR, mono=True)
    return analyze_signal(y, sr, vocab=vocab)


def analyze_signal(y: np.ndarray, sr: int = SR, vocab: str = "simple") -> dict:
    duration = float(len(y) / sr)
    if duration < 1.0:
        raise ValueError("Le morceau est trop court (moins d'une seconde).")

    y_harm, y_perc = librosa.effects.hpss(y)

    # Tempo et temps : à partir de la partie percussive si elle existe.
    onset_env = librosa.onset.onset_strength(y=y_perc + 0.5 * y_harm, sr=sr, hop_length=HOP)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr, hop_length=HOP)
    tempo = float(np.atleast_1d(tempo)[0])
    if len(beat_frames) < 2:
        # Pas de pulsation claire : on découpe toutes les 0,5 s.
        beat_frames = librosa.time_to_frames(np.arange(0, duration, 0.5), sr=sr, hop_length=HOP)
        tempo = 0.0

    chroma = librosa.feature.chroma_cqt(y=y_harm, sr=sr, hop_length=HOP)
    rms = librosa.feature.rms(y=y_harm, hop_length=HOP)[0]
    n_frames = chroma.shape[1]
    beat_frames = np.unique(np.clip(beat_frames, 0, n_frames - 1))

    beat_chroma = librosa.util.sync(chroma, beat_frames, aggregate=np.median, pad=True)
    beat_energy = librosa.util.sync(rms[None, :], beat_frames, aggregate=np.mean, pad=True)[0]

    boundaries = np.concatenate(
        [[0.0], librosa.frames_to_time(beat_frames, sr=sr, hop_length=HOP), [duration]]
    )
    # util.sync(pad=True) ajoute un segment au début et un à la fin : on aligne.
    n_seg = beat_chroma.shape[1]
    boundaries = boundaries[: n_seg + 1]

    key_root, key_mode = estimate_key(chroma.mean(axis=1))
    names = note_names_for_key(key_root, key_mode)

    templates = build_templates(vocab)
    states = detect_chords(beat_chroma, beat_energy, vocab=vocab)

    # Regroupement des temps consécutifs avec le même accord.
    chords = []
    for i, state in enumerate(states):
        start, end = float(boundaries[i]), float(boundaries[i + 1])
        if end <= start:
            continue
        label = chord_label(state, templates, names)
        if chords and chords[-1]["label"] == label:
            chords[-1]["end"] = round(end, 3)
        else:
            chords.append(
                {
                    "start": round(start, 3),
                    "end": round(end, 3),
                    "label": label,
                    "notes": chord_notes(state, templates, names),
                }
            )

    beat_times = librosa.frames_to_time(beat_frames, sr=sr, hop_length=HOP)
    beats = [round(float(t), 3) for t in beat_times]

    # Premiers temps de mesure (4/4) : on choisit le décalage qui fait tomber
    # le plus de changements d'accord sur un « 1 ».
    change_beats = [i - 1 for i in range(1, len(states)) if states[i] != states[i - 1] and i - 1 < len(beats)]
    phase = estimate_bar_phase(change_beats)
    downbeats = beats[phase::4]

    # Accords les plus présents (durée cumulée), utile pour un résumé.
    totals: dict[str, float] = {}
    for c in chords:
        if c["label"] != "N":
            totals[c["label"]] = totals.get(c["label"], 0.0) + c["end"] - c["start"]
    main_chords = [k for k, _ in sorted(totals.items(), key=lambda kv: -kv[1])]

    return {
        "duration": round(duration, 3),
        "tempo": round(tempo, 1),
        "key": {"root": names[key_root], "mode": key_mode},
        "beats": beats,
        "downbeats": downbeats,
        "chords": chords,
        "main_chords": main_chords,
        "vocab": vocab if vocab in VOCABULARIES else "simple",
    }
