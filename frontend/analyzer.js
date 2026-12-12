// Analyse des accords directement dans le navigateur (aucune installation).
// Même principe que backend/analysis.py : temps -> chroma par temps ->
// gabarits d'accords -> lissage Viterbi -> tonalité et premiers temps de mesure.
// Expose window.analyzeAudio(arrayBuffer, vocab, onProgress) -> Promise<résultat>.
(function () {
  const SR = 22050, N = 4096, HOP = 512;
  const SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
  const QUALITIES = {
    "": [{ 0: 1, 4: 1, 7: 1 }, 0],
    m: [{ 0: 1, 3: 1, 7: 1 }, 0],
    "7": [{ 0: 1, 4: 1, 7: 1, 10: 0.8 }, 0.03],
    maj7: [{ 0: 1, 4: 1, 7: 1, 11: 0.8 }, 0.03],
    m7: [{ 0: 1, 3: 1, 7: 1, 10: 0.8 }, 0.03],
  };
  const VOCABS = { simple: ["", "m"], full: ["", "m", "7", "maj7", "m7"] };
  const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const FLAT_MAJ = new Set([5, 10, 3, 8, 1, 6]), FLAT_MIN = new Set([2, 7, 0, 5, 10, 3]);

  // Une trame couvre [f*HOP, f*HOP + N] : on la date à son centre, avec un petit
  // décalage car une attaque se voit dès qu'elle entre dans la fenêtre.
  const FRAME_OFFSET = 0.04;
  const frameTime = (f) => Math.max(0, (f * HOP + N / 2) / SR + FRAME_OFFSET);

  const tick = () => new Promise((r) => setTimeout(r, 0));

  async function decode(arrayBuffer) {
    if (arrayBuffer instanceof Float32Array) return arrayBuffer; // signal déjà prêt (mono, SR)
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    let buf;
    try {
      buf = await ctx.decodeAudioData(arrayBuffer);
    } catch (e) {
      throw new Error("ce navigateur ne sait pas lire le son de ce fichier. Essaie avec Chrome ou Edge, ou un autre format (MP4, MP3, WAV).");
    }
    ctx.close && ctx.close();
    const len = Math.ceil(buf.duration * SR);
    const off = new OfflineAudioContext(1, len, SR);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start();
    const out = await off.startRendering();
    return out.getChannelData(0);
  }

  // FFT radix-2 en place (re, im).
  function makeFFT(n) {
    const levels = Math.log2(n), rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let x = i, r = 0;
      for (let j = 0; j < levels; j++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[i] = r;
    }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
    return function (re, im) {
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
      }
      for (let size = 2; size <= n; size *= 2) {
        const half = size / 2, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const l = j + half;
            const tre = re[l] * cos[k] + im[l] * sin[k];
            const tim = -re[l] * sin[k] + im[l] * cos[k];
            re[l] = re[j] - tre; im[l] = im[j] - tim;
            re[j] += tre; im[j] += tim;
          }
        }
      }
    };
  }

  async function features(y, onProgress) {
    const nFrames = Math.max(1, Math.floor((y.length - N) / HOP) + 1);
    const fft = makeFFT(N);
    const win = new Float64Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    // Correspondance case FFT -> classe de note (80 Hz - 2,5 kHz).
    const binPc = new Int8Array(N / 2).fill(-1), binW = new Float64Array(N / 2);
    for (let k = 1; k < N / 2; k++) {
      const f = (k * SR) / N;
      if (f >= 100 && f <= 2500) {
        const midi = 69 + 12 * Math.log2(f / 440);
        binPc[k] = ((Math.round(midi) % 12) + 12) % 12;
        binW[k] = Math.cos(Math.PI * (midi - Math.round(midi))) ** 2; // centre du demi-ton
      }
    }
    const chroma = Array.from({ length: nFrames }, () => new Float64Array(12));
    const chromaLin = Array.from({ length: nFrames }, () => new Float64Array(12)); // pour le tempo
    // Spectre (zone des notes) gardé pour séparer harmonique / percussions.
    let kLo = 0, kHi = 0;
    for (let k = 1; k < N / 2; k++) if (binPc[k] >= 0) { if (!kLo) kLo = k; kHi = k; }
    const K = kHi - kLo + 1, spec = new Float32Array(nFrames * K);
    const onset = new Float64Array(nFrames), rms = new Float64Array(nFrames);
    let prevLog = new Float64Array(N / 2);
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let t = 0; t < nFrames; t++) {
      const off = t * HOP;
      let e = 0;
      for (let i = 0; i < N; i++) { const v = y[off + i] || 0; re[i] = v * win[i]; im[i] = 0; e += v * v; }
      rms[t] = Math.sqrt(e / N);
      fft(re, im);
      let flux = 0;
      const curLog = new Float64Array(N / 2);
      for (let k = 1; k < N / 2; k++) {
        const mag = Math.hypot(re[k], im[k]);
        if (k >= kLo && k <= kHi) spec[t * K + k - kLo] = mag;
        curLog[k] = Math.log1p(10 * mag);
        const d = curLog[k] - prevLog[k];
        if (d > 0 && k < 1200) flux += d;
      }
      onset[t] = t ? flux : 0;
      prevLog = curLog;
      if (t % 400 === 0) { onProgress && onProgress(0.1 + (0.4 * t) / nFrames); await tick(); }
    }
    // Séparation harmonique / percussive (comme HPSS) : un son tenu (note) est stable dans
    // le temps, une percussion est étalée sur toutes les fréquences. On garde la partie tenue.
    const cfg = window.__cfg || {};
    const HW = cfg.hw || 8, PW = cfg.pw || 8; // demi-fenêtres (trames, cases)
    const buf = new Float32Array(2 * Math.max(HW, PW) + 1);
    const med = (n) => { const a = buf.subarray(0, n).sort(); return a[n >> 1]; };
    const harm = new Float32Array(K);
    for (let t = 0; t < nFrames; t++) {
      const t0 = Math.max(0, t - HW), t1 = Math.min(nFrames - 1, t + HW);
      for (let j = 0; j < K; j++) {
        let n = 0;
        for (let u = t0; u <= t1; u++) buf[n++] = spec[u * K + j];
        harm[j] = med(n);
      }
      const c = chroma[t], row = t * K;
      for (let j = 0; j < K; j++) {
        let n = 0;
        for (let v = Math.max(0, j - PW); v <= Math.min(K - 1, j + PW); v++) buf[n++] = spec[row + v];
        const perc = med(n), h = harm[j];
        const mask = cfg.nohpss ? 1 : (h * h) / (h * h + perc * perc + 1e-12);
        const m = spec[row + j] * mask;
        const k = j + kLo;
        c[binPc[k]] += binW[k] * (cfg.compress === "log" ? Math.log1p(m) : cfg.compress === "none" ? m : Math.sqrt(m));
        chromaLin[t][binPc[k]] += binW[k] * m;
      }
      if (t % 300 === 0) { onProgress && onProgress(0.5 + (0.2 * t) / nFrames); await tick(); }
    }
    // Onset : on retire la moyenne locale.
    const w = 16, env = new Float64Array(nFrames);
    for (let t = 0; t < nFrames; t++) {
      let s = 0, n = 0;
      for (let j = Math.max(0, t - w); j <= Math.min(nFrames - 1, t + w); j++) { s += onset[j]; n++; }
      env[t] = Math.max(0, onset[t] - s / n);
    }
    let sd = 0;
    for (const v of env) sd += v * v;
    sd = Math.sqrt(sd / nFrames) || 1;
    for (let t = 0; t < nFrames; t++) env[t] /= sd;
    return { chroma, chromaLin, onset: env, rms, nFrames };
  }

  // Chroma de la basse (30-250 Hz) : la note la plus grave indique souvent la fondamentale de l'accord.
  // Basse : pour chaque note grave possible (Mi1 à Mi3), on additionne l'énergie de sa
  // fréquence et de ses harmoniques (x2, x3, x4). La note qui sonne le plus fort ainsi est
  // la note jouée par la basse. Les sons brefs (grosse caisse) sont retirés avant.
  async function bassFeatures(y) {
    const cfg = window.__cfg || {};
    const NB = cfg.nb || 8192, HB = 1024, fft = makeFFT(NB);
    const n = Math.max(1, Math.floor((y.length - NB) / HB) + 1);
    const win = new Float64Array(NB);
    for (let i = 0; i < NB; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NB);
    const kMax = Math.ceil((4 * 170 * NB) / SR) + 2;
    const mags = [], times = [];
    const re = new Float64Array(NB), im = new Float64Array(NB);
    for (let t = 0; t < n; t++) {
      const off = t * HB;
      for (let i = 0; i < NB; i++) { re[i] = (y[off + i] || 0) * win[i]; im[i] = 0; }
      fft(re, im);
      const m = new Float32Array(kMax + 1);
      for (let k = 0; k <= kMax; k++) m[k] = Math.hypot(re[k], im[k]);
      mags.push(m);
      times.push((off + NB / 2) / SR);
      if (t % 100 === 0) await tick();
    }
    const HW = 4, buf = new Float32Array(2 * HW + 1);
    const H = [1, 0.8, 0.6, 0.4];
    const out = [];
    const clean = new Float32Array(kMax + 1);
    for (let t = 0; t < n; t++) {
      for (let k = 0; k <= kMax; k++) {
        let q = 0;
        for (let u = Math.max(0, t - HW); u <= Math.min(n - 1, t + HW); u++) buf[q++] = mags[u][k];
        clean[k] = Math.min(mags[t][k], buf.subarray(0, q).sort()[q >> 1]);
      }
      const at = (f) => { const x = (f * NB) / SR, k = Math.floor(x), fr = x - k; return (1 - fr) * clean[k] + fr * clean[k + 1]; };
      const c = new Float64Array(12);
      let best = -1, bestV = 0;
      const sal = [];
      for (let midi = 28; midi <= 52; midi++) {
        const f0 = 440 * 2 ** ((midi - 69) / 12);
        let v = 0;
        H.forEach((w, h) => { v += w * at(f0 * (h + 1)); });
        sal.push(v);
        if (v > bestV) { bestV = v; best = midi; }
      }
      // La note gagnante compte pleinement, les autres un peu.
      sal.forEach((v, i) => { const pc = (28 + i) % 12; c[pc] = Math.max(c[pc], (28 + i === best ? 1 : 0.3) * v); });
      out.push(c);
      if (t % 200 === 0) await tick();
    }
    return { bass: out, times };
  }

  // Choix du tempo : parmi plusieurs candidats (tempo trouvé, double, moitié, 3/4, 4/3…),
  // on garde celui dont les temps tombent juste avec le rythme des changements d'accords
  // (un accord dure en général 2, 4 ou 8 temps). Ça évite de prendre un motif rythmique
  // de percussions (ex. en amapiano) pour le tempo.
  function chooseTempo(env, chroma) {
    const fps = SR / HOP;
    const acf = (bpm) => {
      const lag = (60 * fps) / bpm, l0 = Math.floor(lag), fr = lag - l0;
      let ac = 0;
      for (let t = l0 + 1; t < env.length; t++) ac += env[t] * ((1 - fr) * env[t - l0] + fr * env[t - l0 - 1]);
      return ac / (env.length - l0);
    };
    // Courbe de changement harmonique : différence de chroma entre la demi-seconde avant et après.
    const n = chroma.length, w = Math.round(0.25 * fps);
    const norm = chroma.map((c) => { const m = Math.hypot(...c) || 1; return c.map((v) => v / m); });
    const cum = [new Float64Array(12)];
    for (let t = 0; t < n; t++) { const r = cum[t].slice(); for (let p = 0; p < 12; p++) r[p] += norm[t][p]; cum.push(r); }
    const nov = new Float64Array(n);
    for (let t = w; t < n - w; t++) {
      let d = 0;
      for (let p = 0; p < 12; p++) { const a = cum[t][p] - cum[t - w][p], b = cum[t + w][p] - cum[t][p]; d += (a - b) ** 2; }
      nov[t] = Math.sqrt(d) / w;
    }
    const mean = nov.reduce((a, b) => a + b, 0) / n;
    for (let t = 0; t < n; t++) nov[t] = Math.max(0, nov[t] - mean);
    const nacf = (lag) => {
      const l0 = Math.floor(lag), fr = lag - l0;
      let s = 0;
      for (let t = l0 + 1; t < n; t++) s += nov[t] * ((1 - fr) * nov[t - l0] + fr * nov[t - l0 - 1]);
      return s / (n - l0);
    };
    // « Peigne » : avec le bon tempo, les changements d'accords reviennent toutes les
    // 4 temps (une mesure), et aussi toutes les 2 ou 8 temps.
    const comb = (bpm) => {
      const b = (60 * fps) / bpm;
      return 0.5 * nacf(2 * b) + nacf(4 * b) + 0.5 * nacf(8 * b) + 0.25 * nacf(16 * b);
    };

    // Candidats : maximum de l'autocorrélation (avec préférence autour de 110 BPM) et variantes.
    let best = 0, base = 120;
    for (let bpm = 60; bpm <= 200; bpm += 0.5) {
      const v = acf(bpm) * Math.exp(-0.5 * Math.log2(bpm / 110) ** 2 / 0.6 ** 2);
      if (v > best) { best = v; base = bpm; }
    }
    const cands = new Set();
    for (const r of [1, 0.5, 2, 0.75, 4 / 3, 2 / 3, 1.5]) {
      const c = base * r;
      if (c < 60 || c > 180) continue;
      // affiner localement
      let bb = c, bv = -Infinity;
      for (let d = -3; d <= 3; d += 0.5) { const v = acf(c + d); if (v > bv) { bv = v; bb = c + d; } }
      cands.add(bb);
    }
    const acfBase = acf(base) || 1;
    const combs = new Map([...cands].map((c) => [c, Math.max(0, comb(c))]));
    const combMax = Math.max(...combs.values()) || 1;
    // (une valeur négative ou nulle veut dire : ne colle pas du tout)
    let pick = base, pickScore = -Infinity;
    for (const c of cands) {
      const prior = Math.exp(-0.5 * Math.log2(c / 110) ** 2 / 0.8 ** 2);
      const score = Math.sqrt(Math.max(0, acf(c)) / acfBase) * prior * (combs.get(c) / combMax) ** 3;
      if (score > pickScore) { pickScore = score; pick = c; }
    }
    return (60 * fps) / pick;
  }

  // Suivi des temps par programmation dynamique (Ellis 2007).
  function trackBeats(env, period) {
    const n = env.length, score = new Float64Array(n), back = new Int32Array(n).fill(-1);
    const tight = 100;
    for (let t = 0; t < n; t++) {
      let bestV = -Infinity, bestJ = -1;
      for (let j = Math.max(0, Math.floor(t - 2 * period)); j <= t - Math.round(period / 2); j++) {
        const v = score[j] - tight * Math.log((t - j) / period) ** 2;
        if (v > bestV) { bestV = v; bestJ = j; }
      }
      score[t] = env[t] + (bestJ >= 0 ? Math.max(0, bestV) : 0);
      back[t] = bestV > 0 ? bestJ : -1;
    }
    let end = n - 1, bestS = -Infinity;
    for (let t = Math.max(0, Math.floor(n - period)); t < n; t++) if (score[t] > bestS) { bestS = score[t]; end = t; }
    const beats = [];
    for (let t = end; t >= 0; t = back[t]) { beats.push(t); if (back[t] < 0) break; }
    return beats.reverse();
  }

  function median(arr) {
    const s = Array.from(arr).sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function buildTemplates(vocab) {
    const out = [];
    for (const q of VOCABS[vocab] || VOCABS.simple) {
      const [iv, pen] = QUALITIES[q];
      for (let root = 0; root < 12; root++) {
        const v = new Float64Array(12);
        for (const [i, w] of Object.entries(iv)) v[(root + +i) % 12] = w;
        const nrm = Math.hypot(...v);
        out.push({ root, q, v: v.map((x) => x / nrm), pen });
      }
    }
    return out;
  }

  function viterbi(logp, selfProb) {
    const S = logp.length, T = logp[0].length;
    let prev = logp.map((r) => r[0] - Math.log(S));
    const bp = [];
    for (let t = 1; t < T; t++) {
      const sp = typeof selfProb === "number" ? selfProb : selfProb[t];
      const ls = Math.log(sp), lo = Math.log((1 - sp) / (S - 1));
      let mi = 0;
      for (let s = 1; s < S; s++) if (prev[s] > prev[mi]) mi = s;
      const cur = new Float64Array(S), b = new Int32Array(S);
      for (let s = 0; s < S; s++) {
        const stay = prev[s] + ls, move = prev[mi] + lo;
        if (stay >= move) { cur[s] = stay + logp[s][t]; b[s] = s; } else { cur[s] = move + logp[s][t]; b[s] = mi; }
      }
      bp.push(b); prev = cur;
    }
    let s = 0;
    for (let i = 1; i < S; i++) if (prev[i] > prev[s]) s = i;
    const path = [s];
    for (let t = T - 2; t >= 0; t--) { s = bp[t][s]; path.push(s); }
    return path.reverse();
  }

  function corr(a, b) {
    const ma = a.reduce((x, y) => x + y) / a.length, mb = b.reduce((x, y) => x + y) / b.length;
    let n = 0, da = 0, db = 0;
    for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
    return n / Math.sqrt(da * db || 1);
  }

  // bassBuffer (facultatif) : piste de basse isolée par la séparation des pistes.
  // harmBuffer (facultatif) : instruments harmoniques seuls (sans batterie ni voix) ;
  // les notes des accords sont alors lues dessus, le tempo reste calculé sur le morceau complet.
  // Décodage en mono 44,1 kHz pour le réseau de neurones.
  async function decode44(src) {
    if (src instanceof Float32Array) return src;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const buf = await ctx.decodeAudioData(src.slice(0));
    ctx.close && ctx.close();
    const off = new OfflineAudioContext(1, Math.ceil(buf.duration * 44100), 44100);
    const node = off.createBufferSource();
    node.buffer = buf; node.connect(off.destination); node.start();
    return (await off.startRendering()).getChannelData(0);
  }

  // netSource (facultatif) : signal 44,1 kHz mono (ou fichier) que le réseau de neurones écoute ;
  // par défaut le morceau lui-même. Les instruments séparés sans batterie ni voix donnent le meilleur résultat.
  async function analyzeAudio(arrayBuffer, vocab = "simple", onProgress, bassBuffer = null, harmBuffer = null, netSource = null) {
    const cfg = window.__cfg || {};
    const useNet = !!window.ChordNet && cfg.net !== false;
    let netRes = null;
    if (useNet) {
      const y44 = await decode44(netSource || arrayBuffer.slice(0));
      netRes = await window.ChordNet.analyze(y44, (p) => onProgress && onProgress(0.02 + 0.5 * p));
    }
    const prog0 = useNet ? 0.52 : 0, progK = useNet ? 0.48 : 1;
    const op = onProgress;
    onProgress = op ? (p) => op(prog0 + progK * p) : null;
    onProgress && onProgress(0.02);
    const y = await decode(arrayBuffer);
    const duration = y.length / SR;
    if (duration < 1) throw new Error("Le morceau est trop court (moins d'une seconde).");
    onProgress && onProgress(0.1);
    let { chroma, chromaLin, onset, rms, nFrames } = await features(y, onProgress);
    if (harmBuffer) {
      const h = await decode(harmBuffer);
      const hf = await features(h.length >= y.length ? h.subarray(0, y.length) : (() => { const z = new Float32Array(y.length); z.set(h); return z; })());
      chroma = hf.chroma;
    }
    onProgress && onProgress(0.72);
    await tick();
    const bassSignal = bassBuffer ? await decode(bassBuffer) : y;
    const { bass, times: bassTimes } = await bassFeatures(bassSignal);
    onProgress && onProgress(0.8);

    const period = chooseTempo(onset, chromaLin);
    let beatFrames = trackBeats(onset, period);
    let tempo = (60 * SR) / HOP / period;
    if (beatFrames.length > 8) {
      // Tempo affiné à partir de l'écart moyen entre les temps trouvés.
      const mean = (beatFrames[beatFrames.length - 1] - beatFrames[0]) / (beatFrames.length - 1);
      tempo = (60 * SR) / HOP / mean;
    }
    if (beatFrames.length < 2) {
      beatFrames = [];
      for (let t = 0; t < nFrames; t += Math.round((0.5 * SR) / HOP)) beatFrames.push(t);
      tempo = 0;
    }
    onProgress && onProgress(0.85);
    await tick();

    // Segments : [0, b0), [b0, b1), ..., [bn, fin)
    const bounds = [0, ...beatFrames, nFrames];
    const segChroma = [], segEnergy = [], segTimes = [], segBass = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      const a = bounds[i], b = Math.max(bounds[i + 1], a + 1);
      if (a >= nFrames) break;
      const c = new Float64Array(12);
      for (let p = 0; p < 12; p++) {
        const vals = [];
        for (let t = a; t < Math.min(b, nFrames); t++) vals.push(chroma[t][p]);
        c[p] = median(vals);
      }
      let e = 0;
      for (let t = a; t < Math.min(b, nFrames); t++) e += rms[t];
      segChroma.push(c);
      segEnergy.push(e / (Math.min(b, nFrames) - a));
      const st = i === 0 ? 0 : frameTime(a), en = i + 1 < bounds.length - 1 ? frameTime(bounds[i + 1]) : duration;
      segTimes.push([st, en]);
      const bc = new Float64Array(12);
      let nb = 0;
      bassTimes.forEach((bt, j) => { if (bt >= st && bt < en) { nb++; for (let p = 0; p < 12; p++) bc[p] += bass[j][p]; } });
      if (!nb) { // segment très court : trame de basse la plus proche
        let j = 0;
        for (let k = 1; k < bassTimes.length; k++) if (Math.abs(bassTimes[k] - (st + en) / 2) < Math.abs(bassTimes[j] - (st + en) / 2)) j = k;
        if (bass[j]) bc.set(bass[j]);
      }
      const bm = Math.max(...bc) || 1;
      segBass.push(bc.map((v) => v / bm));
    }

    // Accords
    const tpl = buildTemplates(vocab);
    const maxE = Math.max(...segEnergy) || 1;
    const T = segChroma.length, beta = 25;
    // Basse lissée sur plusieurs temps : une note de passage brève compte peu,
    // la note sur laquelle la basse revient (la fondamentale) compte beaucoup.
    const BW = (window.__cfg && window.__cfg.bassWin !== undefined) ? window.__cfg.bassWin : 2;
    const segBassS = segBass.map((_, i) => {
      const acc = new Float64Array(12);
      for (let j = Math.max(0, i - BW); j <= Math.min(segBass.length - 1, i + BW); j++) {
        const w = 1 / (1 + Math.abs(j - i));
        for (let p = 0; p < 12; p++) acc[p] += w * segBass[j][p];
      }
      const m = Math.max(...acc) || 1;
      return acc.map((v) => v / m);
    });
    const BASS_W = (window.__cfg && window.__cfg.bassW !== undefined) ? window.__cfg.bassW : bassBuffer ? 0.7 : 0.4; // basse isolée : on lui fait davantage confiance
    const scores = tpl.map((tp) => segChroma.map((c, i) => {
      const nrm = Math.hypot(...c) || 1e-9;
      let d = 0;
      for (let p = 0; p < 12; p++) d += tp.v[p] * c[p];
      // La basse joue surtout la fondamentale, parfois la tierce ou la quinte (renversements).
      const bs = segBassS[i], third = tp.q.startsWith("m") && !tp.q.startsWith("maj") ? 3 : 4;
      const bassFit = Math.max(bs[tp.root], 0.5 * bs[(tp.root + third) % 12], 0.6 * bs[(tp.root + 7) % 12]);
      return d / nrm - tp.pen + BASS_W * bassFit;
    }));
    scores.push(segEnergy.map((e) => Math.min(1, Math.max(0, 1 - e / maxE / 0.08))));
    const logp = scores.map((r) => new Float64Array(T));
    for (let t = 0; t < T; t++) {
      let mx = -Infinity;
      for (const r of scores) mx = Math.max(mx, r[t]);
      let z = 0;
      for (const r of scores) z += Math.exp(beta * (r[t] - mx));
      scores.forEach((r, s) => { logp[s][t] = beta * (r[t] - mx) - Math.log(z); });
    }
    // Réseau de neurones : il écoute toute l'harmonie. Ses scores par trame (0,1 s) sont moyennés sur
    // chaque temps puis combinés aux scores classiques (notes + basse), qui ne gardent qu'un petit poids.
    const netN = new Float64Array(T).fill(NaN); // probabilité « pas d'accord » selon le réseau, par temps
    if (netRes) {
      const NET_W = cfg.netW !== undefined ? cfg.netW : 0.8, gam = cfg.netGamma !== undefined ? cfg.netGamma : 1;
      const S = 25, sc = netRes.scores;
      for (let t = 0; t < T; t++) {
        const [st, en] = segTimes[t];
        let a = Math.max(0, Math.floor(st * 10)), b = Math.min(netRes.T, Math.ceil(en * 10));
        if (b <= a) { a = Math.min(netRes.T - 1, Math.max(0, Math.round(st * 10))); b = a + 1; }
        const m = new Float64Array(S);
        for (let k = a; k < b; k++) for (let c = 0; c < S; c++) m[c] += sc[k * S + c] / (b - a);
        let mx = -Infinity; for (let c = 0; c < S; c++) mx = Math.max(mx, gam * m[c]);
        let z = 0; for (let c = 0; c < S; c++) z += Math.exp(gam * m[c] - mx);
        const lp = (c) => gam * m[c] - mx - Math.log(z);
        tpl.forEach((tp, i) => {
          const minor = tp.q.startsWith("m") && !tp.q.startsWith("maj");
          const cls = (minor ? 12 : 0) + ((tp.root - 9 + 12) % 12);
          logp[i][t] = NET_W * lp(cls) + (1 - NET_W) * logp[i][t];
        });
        logp[tpl.length][t] = NET_W * lp(24) + (1 - NET_W) * logp[tpl.length][t];
        netN[t] = Math.exp(lp(24));
      }
    }
    // 1er passage : lissage simple, pour trouver où tombent les premiers temps de mesure.
    let states = viterbi(logp, 0.9);
    const counts = [0, 0, 0, 0];
    for (let i = 1; i < states.length; i++) if (states[i] !== states[i - 1]) counts[(i - 1) % 4]++;
    const phase = counts.indexOf(Math.max(...counts));
    // 2e passage : un changement d'accord est probable sur le 1er temps, possible sur le 3e,
    // rare sur les temps 2 et 4. Le segment i commence au temps (i - 1).
    const selfP = new Float64Array(T);
    for (let i = 0; i < T; i++) {
      const pos = (((i - 1 - phase) % 4) + 4) % 4;
      selfP[i] = pos === 0 ? 0.6 : pos === 2 ? 0.9 : 0.985;
    }
    states = viterbi(logp, selfP);

    // Durée minimale : un accord de moins de 2 temps est fondu dans son voisin le plus probable.
    const MIN_BEATS = 2;
    for (let pass = 0; pass < 3; pass++) {
      let i = 0;
      while (i < T) {
        let j = i;
        while (j + 1 < T && states[j + 1] === states[i]) j++;
        const len = j - i + 1;
        if (len < MIN_BEATS && T > MIN_BEATS) {
          const cand = [];
          if (i > 0) cand.push(states[i - 1]);
          if (j + 1 < T) cand.push(states[j + 1]);
          let best = cand[0], bestS = -Infinity;
          for (const c of cand) {
            let sc = 0;
            for (let k = i; k <= j; k++) sc += logp[c][k];
            if (sc > bestS) { bestS = sc; best = c; }
          }
          if (best !== undefined) for (let k = i; k <= j; k++) states[k] = best;
        }
        i = j + 1;
      }
    }

    // Tonalité : on combine le profil des notes (Krumhansl) et les accords trouvés.
    // Un accord qui appartient à la gamme compte pour la tonalité, surtout I, IV et V.
    const mean = new Array(12).fill(0);
    for (const c of chroma) for (let p = 0; p < 12; p++) mean[p] += c[p];
    const DEG_MAJ = { 0: [""], 2: ["m"], 4: ["m"], 5: [""], 7: ["", "7"], 9: ["m"] };
    const W_MAJ = { 0: 1.2, 5: 1, 7: 1, 9: 0.8, 2: 0.7, 4: 0.6 };
    const chordDur = {};
    let firstS = -1, lastS = -1;
    states.forEach((st, i) => {
      if (st >= tpl.length) return;
      chordDur[st] = (chordDur[st] || 0) + segTimes[i][1] - segTimes[i][0];
      if (firstS < 0) firstS = st;
      lastS = st;
    });
    const totalDur = Object.values(chordDur).reduce((a, b) => a + b, 0) || 1;
    let key = { r: 0, mode: "major", s: -Infinity };
    for (let r = 0; r < 12; r++) {
      for (const [mode, prof] of [["major", KK_MAJ], ["minor", KK_MIN]]) {
        const rolled = prof.map((_, i) => prof[(i - r + 12) % 12]);
        let s = 0.5 * corr(mean, rolled);
        const majTonic = mode === "major" ? r : (r + 3) % 12; // gamme majeure relative
        for (const [st, d] of Object.entries(chordDur)) {
          const tp = tpl[st], deg = (tp.root - majTonic + 12) % 12;
          const q = tp.q === "m" || tp.q === "m7" ? "m" : "";
          const fits = DEG_MAJ[deg] && DEG_MAJ[deg].includes(q);
          // en mineur, le V majeur (accord de dominante) est courant
          const minorV = mode === "minor" && (tp.root - r + 12) % 12 === 7 && q === "";
          s += (d / totalDur) * (fits ? W_MAJ[deg] : minorV ? 0.8 : -0.8);
        }
        // l'accord de tonique au début ou à la fin du morceau
        const tonicQ = mode === "major" ? "" : "m";
        for (const st of [firstS, lastS]) {
          if (st >= 0 && tpl[st].root === r && (tpl[st].q === tonicQ || tpl[st].q.startsWith(tonicQ) && tonicQ)) s += 0.15;
        }
        if (mode === "minor") {
          // départager majeur / mineur relatif : qui de I ou vi domine ?
          const dur = (root, q) => Object.entries(chordDur).filter(([st]) => tpl[st].root === root && (q ? tpl[st].q.startsWith("m") && !tpl[st].q.startsWith("maj") : !tpl[st].q.startsWith("m") || tpl[st].q.startsWith("maj"))).reduce((a, [, d]) => a + d, 0);
          s += 0.4 * (dur(r, true) - dur((r + 3) % 12, false)) / totalDur;
        }
        if (s > key.s) key = { r, mode, s };
      }
    }
    const names = (key.mode === "major" ? FLAT_MAJ : FLAT_MIN).has(key.r) ? FLAT : SHARP;

    // Intro : tant que les accords ne sont pas vraiment posés (réseau peu sûr, son faible), on n'affiche
    // pas d'accord. La chanson « commence » au premier temps fort suivi de 4 mesures d'accords nets.
    let introEnd = 0;
    if (netRes && cfg.intro !== false && T > 32) {
      const sortedE = [...segEnergy].sort((a, b) => a - b), medE = sortedE[Math.floor(sortedE.length / 2)] || 0;
      const W = 16;
      for (let i = 0; i + W <= T; i++) {
        let conf = 0, en = 0, head = 0;
        for (let k = i; k < i + W; k++) { conf += 1 - netN[k]; en += segEnergy[k]; if (k < i + 4) head += 1 - netN[k]; }
        if (conf / W > 0.75 && head / 4 > 0.75 && en / W > 0.35 * medE) { introEnd = i; break; }
      }
      // On ignore une « intro » minuscule ou démesurée.
      if (segTimes[introEnd] && (segTimes[introEnd][0] < 2 || segTimes[introEnd][0] > 0.4 * duration)) introEnd = 0;
      for (let i = 0; i < introEnd; i++) states[i] = tpl.length;
    }
    const label = (s) => (s >= tpl.length ? "N" : names[tpl[s].root] + tpl[s].q);
    const notes = (s) => s >= tpl.length ? [] :
      Object.keys(QUALITIES[tpl[s].q][0]).map(Number).sort((a, b) => a - b).map((i) => names[(tpl[s].root + i) % 12]);
    const r3 = (x) => Math.round(x * 1000) / 1000;
    const chords = [];
    states.forEach((s, i) => {
      const [start, end] = segTimes[i];
      if (end <= start) return;
      const l = label(s), last = chords[chords.length - 1];
      if (last && last.label === l) last.end = r3(end);
      else chords.push({ start: r3(start), end: r3(end), label: l, notes: notes(s) });
    });
    if (introEnd > 0 && chords.length && chords[0].label === "N") chords[0].intro = true;

    const beats = beatFrames.map((f) => r3(frameTime(f)));
    const downbeats = beats.filter((_, i) => i % 4 === phase);

    const totals = {};
    for (const c of chords) if (c.label !== "N") totals[c.label] = (totals[c.label] || 0) + c.end - c.start;
    const mainChords = Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([k]) => k);
    onProgress && onProgress(1);

    return {
      duration: r3(duration),
      tempo: Math.round(tempo * 10) / 10,
      key: { root: names[key.r], mode: key.mode },
      beats, downbeats, chords, main_chords: mainChords,
      vocab: VOCABS[vocab] ? vocab : "simple",
      engine: netRes ? "reseau" : "classique",
      songStart: introEnd > 0 ? r3(segTimes[introEnd][0]) : 0,
    };
  }

  window.analyzeAudio = analyzeAudio;
  window.ANALYSIS_SR = SR;
})();
