"""Exporte le réseau de reconnaissance d'accords de madmom (CNN + CRF « chords 2016 »)
vers frontend/chordnet-weights.js (poids en float16, base64).

    pip install cython numpy scipy setuptools && pip install --no-build-isolation git+https://github.com/CPJKU/madmom.git
    python scripts/export_chordnet.py

Licence des modèles madmom : CC BY-NC-SA 4.0 (usage non commercial).
"""
import base64, json, os
import numpy as np
import madmom
from madmom.audio.spectrogram import LogarithmicFilterbank
from madmom.audio.stft import fft_frequencies
from madmom.ml.nn import NeuralNetwork
from madmom.ml.crf import ConditionalRandomField

M = os.path.join(os.path.dirname(madmom.__file__), "models", "chords", "2016")
fb = LogarithmicFilterbank(fft_frequencies(4096, 44100), num_bands=24, fmin=60, fmax=2600, unique_filters=True)
bands = []
for j in range(fb.shape[1]):
    nz = np.nonzero(fb[:, j])[0]
    bands.append([int(nz[0]), [float(v) for v in fb[nz[0]:nz[-1] + 1, j]]])
blobs, off = [], 0
def add(a):
    global off
    a = np.ascontiguousarray(a, dtype=np.float32); blobs.append(a); o = off; off += a.size
    return [o, list(a.shape)]
layers = []
for l in NeuralNetwork.load(os.path.join(M, "chords_cnnfeat.pkl")).layers:
    n = type(l).__name__
    if n == "ConvolutionalLayer":
        layers.append({"t": "conv", "w": add(l.weights), "b": add(np.broadcast_to(l.bias, (l.weights.shape[1],)))})
    elif n == "BatchNormLayer":
        layers.append({"t": "bn", "mean": add(l.mean), "inv_std": add(l.inv_std), "gamma": add(l.gamma), "beta": add(l.beta)})
    elif n == "MaxPoolLayer":
        layers.append({"t": "pool", "size": list(l.size)})
crf = ConditionalRandomField.load(os.path.join(M, "chords_cnncrf.pkl"))
meta = {"bands": bands, "layers": layers, "crf": {k: add(getattr(crf, k)) for k in ["pi", "tau", "c", "A", "W"]}, "n": off, "fp16": True}
w16 = np.concatenate([b.ravel() for b in blobs]).astype(np.float16)
out = os.path.join(os.path.dirname(__file__), "..", "frontend", "chordnet-weights.js")
with open(out, "w") as f:
    f.write("// Poids du réseau de reconnaissance d'accords (madmom « chords 2016 », F. Korzeniowski & G. Widmer).\n")
    f.write("// Licence des modèles madmom : CC BY-NC-SA 4.0 (usage non commercial). Généré par scripts/export_chordnet.py.\n")
    f.write("window.CHORDNET_META = " + json.dumps(meta, separators=(",", ":")) + ";\n")
    f.write('window.CHORDNET_WEIGHTS = "' + base64.b64encode(w16.tobytes()).decode() + '";\n')
print(out)
