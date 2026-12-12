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
    const onset = new Float64Array(nFrames), rms = new Float64Array(nFrames);
    let prevLog = new Float64Array(N / 2);
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let t = 0; t < nFrames; t++) {
      const off = t * HOP;
      let e = 0;
      for (let i = 0; i < N; i++) { const v = y[off + i] || 0; re[i] = v * win[i]; im[i] = 0; e += v * v; }
      rms[t] = Math.sqrt(e / N);
      fft(re, im);
      const c = chroma[t];
      let flux = 0;
      const curLog = new Float64Array(N / 2);
      for (let k = 1; k < N / 2; k++) {
        const mag = Math.hypot(re[k], im[k]);
        if (binPc[k] >= 0) c[binPc[k]] += binW[k] * Math.log1p(mag);
        curLog[k] = Math.log1p(10 * mag);
        const d = curLog[k] - prevLog[k];
        if (d > 0 && k < 1200) flux += d;
      }
      onset[t] = t ? flux : 0;
      prevLog = curLog;
      if (t % 400 === 0) { onProgress && onProgress(0.1 + (0.6 * t) / nFrames); await tick(); }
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
    return { chroma, onset: env, rms, nFrames };
  }

  // Chroma de la basse (30-250 Hz) : la note la plus grave indique souvent la fondamentale de l'accord.
  async function bassFeatures(y) {
    const NB = 16384, HB = 2048, fft = makeFFT(NB);
    const n = Math.max(1, Math.floor((y.length - NB) / HB) + 1);
    const win = new Float64Array(NB);
    for (let i = 0; i < NB; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NB);
    const kMax = Math.ceil((260 * NB) / SR), pcs = [], ws = [];
    for (let k = 0; k <= kMax; k++) {
      const f = (k * SR) / NB;
      if (f < 30 || f > 250) { pcs.push(-1); ws.push(0); continue; }
      const midi = 69 + 12 * Math.log2(f / 440);
      pcs.push(((Math.round(midi) % 12) + 12) % 12);
      ws.push(Math.cos(Math.PI * (midi - Math.round(midi))) ** 2);
    }
    const out = [], times = [];
    const re = new Float64Array(NB), im = new Float64Array(NB);
    for (let t = 0; t < n; t++) {
      const off = t * HB;
      for (let i = 0; i < NB; i++) { re[i] = (y[off + i] || 0) * win[i]; im[i] = 0; }
      fft(re, im);
      const c = new Float64Array(12);
      for (let k = 0; k <= kMax; k++) if (pcs[k] >= 0) c[pcs[k]] += ws[k] * Math.hypot(re[k], im[k]);
      out.push(c);
      times.push((off + NB / 2) / SR);
      if (t % 100 === 0) await tick();
    }
    return { bass: out, times };
  }

  function estimateTempo(env) {
    const fps = SR / HOP;
    const acf = (bpm) => {
      const lag = (60 * fps) / bpm, l0 = Math.floor(lag), fr = lag - l0;
      let ac = 0;
      for (let t = l0 + 1; t < env.length; t++) ac += env[t] * ((1 - fr) * env[t - l0] + fr * env[t - l0 - 1]);
      return ac / (env.length - l0);
    };
    let best = 0, bestBpm = 120;
    for (let bpm = 60; bpm <= 200; bpm += 0.5) {
      const prior = Math.exp(-0.5 * Math.log2(bpm / 120) ** 2 / 0.6 ** 2);
      const v = acf(bpm) * prior;
      if (v > best) { best = v; bestBpm = bpm; }
    }
    // Tempo rapide : si la moitié est presque aussi nette, c'est souvent le vrai tempo
    // (on compte les croches au lieu des noires).
    if (bestBpm > 140) {
      let hb = bestBpm / 2, hv = -Infinity;
      for (let d = -2; d <= 2; d += 0.5) { const v = acf(bestBpm / 2 + d); if (v > hv) { hv = v; hb = bestBpm / 2 + d; } }
      if (hv >= 0.6 * acf(bestBpm)) bestBpm = hb;
    }
    return (60 * fps) / bestBpm; // en trames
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

  async function analyzeAudio(arrayBuffer, vocab = "simple", onProgress) {
    onProgress && onProgress(0.02);
    const y = await decode(arrayBuffer);
    const duration = y.length / SR;
    if (duration < 1) throw new Error("Le morceau est trop court (moins d'une seconde).");
    onProgress && onProgress(0.1);
    const { chroma, onset, rms, nFrames } = await features(y, onProgress);
    onProgress && onProgress(0.72);
    await tick();
    const { bass, times: bassTimes } = await bassFeatures(y);
    onProgress && onProgress(0.8);

    const period = estimateTempo(onset);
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
    const BASS_W = 0.3;
    const scores = tpl.map((tp) => segChroma.map((c, i) => {
      const nrm = Math.hypot(...c) || 1e-9;
      let d = 0;
      for (let p = 0; p < 12; p++) d += tp.v[p] * c[p];
      return d / nrm - tp.pen + BASS_W * segBass[i][tp.root];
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
    };
  }

  window.analyzeAudio = analyzeAudio;
})();
