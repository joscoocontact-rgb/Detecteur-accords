// Reconnaissance d'accords par réseau de neurones (CNN + CRF), entraîné sur des centaines de
// chansons annotées (modèle « chords 2016 » de la bibliothèque madmom, Korzeniowski & Widmer).
// Le réseau écoute l'harmonie complète (60 Hz – 2,6 kHz), pas seulement la basse.
// Entrée : son mono 44,1 kHz. Sortie : une probabilité d'accord toutes les 0,1 s.
(function (root) {
  const SR = 44100, FRAME = 8192, HOP = 4410, NB = FRAME / 2;

  function b64ToBytes(b64) {
    if (typeof atob === "function") {
      const s = atob(b64), u = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
      return u;
    }
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  function halfToFloat(u16) {
    const out = new Float32Array(u16.length);
    for (let i = 0; i < u16.length; i++) {
      const h = u16[i], s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
      out[i] = e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15);
    }
    return out;
  }
  // meta : description des couches ; data : Float32Array de tous les poids.
  function makeModel(meta, data) {
    const get = (ref) => data.subarray(ref[0], ref[0] + ref[1].reduce((a, b) => a * b, 1));
    return { meta, get };
  }
  function loadEmbedded() {
    const meta = root.CHORDNET_META;
    const bytes = b64ToBytes(root.CHORDNET_WEIGHTS);
    const data = meta.fp16 ? halfToFloat(new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)) : new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    return makeModel(meta, data);
  }

  function makeFFT(n) {
    const rev = new Uint32Array(n), bits = Math.log2(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(-2 * Math.PI * i / n); sin[i] = Math.sin(-2 * Math.PI * i / n); }
    return (re, im) => {
      for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) for (let j = 0; j < half; j++) {
          const k = j * step, a = i + j, b = a + half;
          const tr = re[b] * cos[k] - im[b] * sin[k], ti = re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    };
  }

  // Spectrogramme à bandes logarithmiques (24 par octave, 60 Hz – 2,6 kHz), 10 trames par seconde.
  async function spectrogram(y, bands, tick) {
    const T = Math.ceil(y.length / HOP), K = bands.length;
    const out = new Float32Array(T * K);
    const win = new Float64Array(FRAME);
    for (let i = 0; i < FRAME; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FRAME - 1));
    const fft = makeFFT(FRAME), re = new Float64Array(FRAME), im = new Float64Array(FRAME), mag = new Float64Array(NB);
    for (let t = 0; t < T; t++) {
      const start = t * HOP - FRAME / 2;
      for (let i = 0; i < FRAME; i++) { const j = start + i; re[i] = j >= 0 && j < y.length ? y[j] * win[i] : 0; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k < NB; k++) mag[k] = Math.hypot(re[k], im[k]);
      for (let b = 0; b < K; b++) {
        const [s, w] = bands[b];
        let acc = 0;
        for (let i = 0; i < w.length; i++) acc += mag[s + i] * w[i];
        out[t * K + b] = Math.log10(acc + 1);
      }
      if (tick && t % 200 === 0) await tick(t / T);
    }
    return { data: out, T, K };
  }

  // Convolution 2D « valid » (vraie convolution : noyau retourné), données [temps][fréquence][canal].
  function conv(x, T, F, C, w, wShape, bias) {
    const [ci, co, kt, kf] = wShape;
    const To = T - kt + 1, Fo = F - kf + 1;
    const out = new Float32Array(To * Fo * co);
    // Poids réorganisés : [dt][df][c][o] avec le noyau retourné.
    const W = new Float32Array(kt * kf * ci * co);
    for (let c = 0; c < ci; c++) for (let o = 0; o < co; o++) for (let a = 0; a < kt; a++) for (let b = 0; b < kf; b++)
      W[(((kt - 1 - a) * kf + (kf - 1 - b)) * ci + c) * co + o] = w[((c * co + o) * kt + a) * kf + b];
    const acc = new Float32Array(co);
    for (let t = 0; t < To; t++) for (let f = 0; f < Fo; f++) {
      for (let o = 0; o < co; o++) acc[o] = bias[o];
      for (let a = 0; a < kt; a++) for (let b = 0; b < kf; b++) {
        const xi = ((t + a) * F + (f + b)) * C, wi = (a * kf + b) * ci * co;
        for (let c = 0; c < ci; c++) {
          const v = x[xi + c];
          if (v === 0) continue;
          const wb = wi + c * co;
          for (let o = 0; o < co; o++) acc[o] += v * W[wb + o];
        }
      }
      out.set(acc, (t * Fo + f) * co);
    }
    return { x: out, T: To, F: Fo, C: co };
  }

  async function features(model, y, onProgress) {
    const { meta, get } = model;
    const tick = async (p) => { onProgress && onProgress(p); await new Promise((r) => setTimeout(r, 0)); };
    const spec = await spectrogram(y, meta.bands, (p) => tick(0.25 * p));
    // 11 trames de silence de chaque côté.
    const PAD = 11, K = spec.K;
    let cur = { x: new Float32Array((spec.T + 2 * PAD) * K), T: spec.T + 2 * PAD, F: K, C: 1 };
    cur.x.set(spec.data, PAD * K);
    const n = meta.layers.length;
    for (let li = 0; li < n; li++) {
      const L = meta.layers[li];
      if (L.t === "conv") {
        cur = conv(cur.x, cur.T, cur.F, cur.C, get(L.w), L.w[1], get(L.b));
      } else if (L.t === "bn") {
        const mean = get(L.mean), inv = get(L.inv_std), g = get(L.gamma), be = get(L.beta), C = cur.C, x = cur.x;
        for (let i = 0; i < x.length; i++) { const c = i % C; const v = (x[i] - mean[c]) * inv[c] * g[c] + be[c]; x[i] = v > 0 ? v : 0; }
      } else if (L.t === "pool") {
        const Fo = Math.floor(cur.F / 2), C = cur.C, x = cur.x, out = new Float32Array(cur.T * Fo * C);
        for (let t = 0; t < cur.T; t++) for (let f = 0; f < Fo; f++) for (let c = 0; c < C; c++)
          out[(t * Fo + f) * C + c] = Math.max(x[(t * cur.F + 2 * f) * C + c], x[(t * cur.F + 2 * f + 1) * C + c]);
        cur = { x: out, T: cur.T, F: Fo, C };
      }
      await tick(0.25 + 0.7 * (li + 1) / n);
    }
    // Super-trames de 3 et moyenne sur le temps et la fréquence -> 128 valeurs par trame.
    const T = cur.T - 2, C = cur.C, F = cur.F, feat = new Float32Array(T * C);
    for (let t = 0; t < T; t++) for (let d = 0; d < 3; d++) for (let f = 0; f < F; f++) {
      const xi = ((t + d) * F + f) * C;
      for (let c = 0; c < C; c++) feat[t * C + c] += cur.x[xi + c];
    }
    for (let i = 0; i < feat.length; i++) feat[i] /= 3 * F;
    return { feat, T, C };
  }

  // Scores d'accords par trame (avant décodage) : 25 classes, 0-11 majeurs à partir de La, 12-23 mineurs, 24 = pas d'accord.
  function frameScores(model, f) {
    const { get, meta } = model;
    const W = get(meta.crf.W), c = get(meta.crf.c), S = 25;
    const out = new Float32Array(f.T * S);
    for (let t = 0; t < f.T; t++) for (let s = 0; s < S; s++) {
      let v = c[s];
      for (let k = 0; k < f.C; k++) v += f.feat[t * f.C + k] * W[k * S + s];
      out[t * S + s] = v;
    }
    return out;
  }
  // Décodage du CRF (chemin le plus probable), comme madmom.
  function decode(model, scores, T) {
    const { get, meta } = model, S = 25;
    const A = get(meta.crf.A), pi = get(meta.crf.pi), tau = get(meta.crf.tau);
    let v = Float64Array.from(pi);
    const bt = new Uint8Array(T * S), nv = new Float64Array(S);
    for (let t = 0; t < T; t++) {
      for (let j = 0; j < S; j++) {
        let best = -Infinity, arg = 0;
        for (let i = 0; i < S; i++) { const x = A[i * S + j] + v[i]; if (x > best) { best = x; arg = i; } }
        bt[t * S + j] = arg; nv[j] = scores[t * S + j] + best;
      }
      v.set(nv);
    }
    for (let j = 0; j < S; j++) v[j] += tau[j];
    const path = new Uint8Array(T);
    let s = 0; for (let j = 1; j < S; j++) if (v[j] > v[s]) s = j;
    path[T - 1] = s;
    for (let t = T - 1; t > 0; t--) path[t - 1] = bt[t * S + path[t]];
    return path;
  }
  // Classe -> (fondamentale en demi-tons depuis Do, mineur ?)
  function classToChord(k) {
    if (k === 24) return null;
    return { root: ((k % 12) + 9) % 12, minor: k >= 12 };
  }

  let cached = null;
  async function analyze(y44, onProgress) {
    if (!cached) cached = loadEmbedded();
    const f = await features(cached, y44, onProgress);
    const scores = frameScores(cached, f);
    const path = decode(cached, scores, f.T);
    return { fps: 10, T: f.T, scores, path };
  }
  root.ChordNet = { analyze, features, frameScores, decode, classToChord, makeModel, spectrogram };
})(typeof window !== "undefined" ? window : globalThis);
