"""Génère des morceaux de test réalistes + vérité terrain (JSON)."""
import json, sys
import numpy as np, soundfile as sf
import os
OUT = os.environ.get("BENCH_DIR", "bench_data"); os.makedirs(OUT, exist_ok=True)
SR = 22050
rng = np.random.default_rng(int(sys.argv[2]) if len(sys.argv) > 2 else 0)
NAMES = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"]
def hz(m): return 440 * 2 ** ((m - 69) / 12)
def tone(f, dur, amps=(1, .5, .3, .2, .1), decay=1.5):
    t = np.arange(int(dur * SR)) / SR
    y = sum(a * np.sin(2*np.pi*f*(h+1)*t + rng.uniform(0, 6)) for h, a in enumerate(amps) if f*(h+1) < SR/2)
    env = np.minimum(1, t * 80) * np.exp(-t * decay)
    rel = np.minimum(1, (dur - t) * 40)
    return y * env * rel
def add(buf, start, sig, g):
    i = int(start * SR); j = min(len(buf), i + len(sig)); buf[i:j] += g * sig[: j - i]
QUAL = {"": [0, 4, 7], "m": [0, 3, 7]}
def song(prog, bpm, key_scale_root, out):
    beat = 60 / bpm
    total_beats = sum(b for _, _, b in prog)
    n = int((total_beats * beat + 1) * SR)
    pad, bass, mel, drums = (np.zeros(n) for _ in range(4))
    t = 0.0; truth = []
    scale = [(key_scale_root + i) % 12 for i in (0, 2, 4, 5, 7, 9, 11)]
    for root, q, beats in prog:
        truth.append({"start": round(t, 3), "end": round(t + beats*beat, 3), "label": NAMES[root] + q})
        tones = [root + i for i in QUAL[q]]
        for b in range(beats):
            bt = t + b * beat
            # piano : accord rythmé (temps 1 et 3, + contretemps)
            if b % 2 == 0 or rng.random() < .3:
                for m in tones:
                    add(pad, bt, tone(hz(60 + (m - 60) % 12), beat * 1.8, decay=1.2), .25)
            # basse : fondamentale, quinte, et note d'approche sur le dernier temps
            if b == beats - 1 and beats > 1 and rng.random() < .6:
                bm = 36 + (root + rng.choice([2, -1, 5])) % 12
            else:
                bm = 36 + (root + (7 if b % 4 == 2 and rng.random() < .4 else 0)) % 12
            add(bass, bt, tone(hz(bm), beat * .95, amps=(1, .6, .3), decay=2), .6)
            # mélodie (voix) : notes de la gamme, souvent hors accord, croches
            for e in range(2):
                if rng.random() < .75:
                    m = 72 + rng.choice(scale)
                    add(mel, bt + e * beat / 2, tone(hz(m), beat / 2, amps=(1, .3, .1), decay=1), .45)
            # batterie
            k = np.exp(-np.arange(int(.15*SR))/SR*30) * np.sin(2*np.pi*60*np.arange(int(.15*SR))/SR)
            hh = rng.standard_normal(int(.04*SR)) * np.exp(-np.arange(int(.04*SR))/SR*120)
            sn = rng.standard_normal(int(.12*SR)) * np.exp(-np.arange(int(.12*SR))/SR*35)
            if b % 2 == 0: add(drums, bt, k, .9)
            else: add(drums, bt, sn, .5)
            add(drums, bt, hh, .2); add(drums, bt + beat/2, hh, .15)
        t += beats * beat
    y = pad + bass + mel + drums
    y = .9 * y / np.abs(y).max()
    sf.write(out + ".wav", y, SR)
    json.dump({"bpm": bpm, "chords": truth, "beat": beat}, open(out + ".json", "w"))
P = lambda s: [(NAMES.index(r), q, b) for r, q, b in s]
songs = {
  "pop_G": (P([("G","",4),("D","",4),("E","m",4),("C","",4)] * 6), 100, 7),
  "ballad_D": (P([("D","",8),("B","m",4),("G","",4),("A","",8),("D","",4),("G","",2),("A","",2)] * 4), 76, 2),
  "gospel_Eb": (P([("D#","",4),("C","m",4),("G#","",2),("A#","",2),("D#","",4),("F","m",4),("A#","",4)] * 4), 92, 3),
  "minor_Am": (P([("A","m",4),("F","",4),("C","",4),("G","",4),("A","m",8),("E","",8)] * 3), 120, 0),
}
for name, (prog, bpm, kr) in songs.items():
    song(prog, bpm, kr, f"{OUT}/{name}")
print("ok")
