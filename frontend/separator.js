// Séparation des pistes directement dans le navigateur (modèle Demucs 6 pistes, format ONNX).
// Le modèle (~136 Mo) est téléchargé une fois puis gardé en cache par le navigateur.
// Le calcul tourne dans un « worker » pour que la page reste fluide pendant la séparation.
(function () {
  const ORT_VER = "1.31.1";
  const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VER}/dist/`;
  const MODEL_URL = "https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/main/htdemucs_6s_fp16weights.onnx";
  const SR = 44100;
  // Ordre des pistes en sortie du modèle htdemucs_6s.
  const SOURCES = ["drums", "bass", "other", "vocals", "guitar", "piano"];
  const LABELS = { bass: "Basse", drums: "Batterie", piano: "Clavier", guitar: "Guitare", vocals: "Voix (lead + chœurs)", other: "Autres" };
  const SHOW_ORDER = ["bass", "drums", "piano", "guitar", "vocals", "other"];

  // Code du worker. Il reçoit le morceau en stéréo 44,1 kHz et renvoie les 6 pistes.
  function workerMain() {
    let session = null;
    const post = (m, t) => self.postMessage(m, t || []);

    async function loadModel(url) {
      let cache = null;
      try { cache = await caches.open("detecteur-accords-modeles"); } catch (e) { cache = null; }
      if (cache) {
        const hit = await cache.match(url);
        if (hit) { post({ type: "progress", phase: "model", p: 1, cached: true }); return new Uint8Array(await hit.arrayBuffer()); }
      }
      const r = await fetch(url);
      if (!r.ok) throw new Error(`téléchargement du modèle impossible (${r.status})`);
      const total = +r.headers.get("content-length") || 136e6;
      const reader = r.body.getReader();
      const parts = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        post({ type: "progress", phase: "model", p: Math.min(1, got / total) });
      }
      const buf = new Uint8Array(got);
      let o = 0;
      for (const p of parts) { buf.set(p, o); o += p.length; }
      if (cache) { try { await cache.put(url, new Response(new Blob([buf]), { headers: { "content-type": "application/octet-stream" } })); } catch (e) { /* cache plein : tant pis */ } }
      return buf;
    }

    self.onmessage = async (ev) => {
      const { ortBase, modelUrl, left, right, nSources } = ev.data;
      try {
        if (!self.ort) {
          importScripts(ortBase + "ort.wasm.min.js");
          ort.env.wasm.wasmPaths = ortBase;
          ort.env.wasm.numThreads = 1;
        }
        if (!session) {
          let model = await loadModel(modelUrl);
          post({ type: "progress", phase: "init", p: 0 });
          // Réglages économes en mémoire : le navigateur limite la mémoire de calcul à 4 Go.
          session = await ort.InferenceSession.create(model, {
            executionProviders: ["wasm"], graphOptimizationLevel: "disabled", // l'optimisation du graphe ferait exploser la mémoire (> 4 Go)
            enableCpuMemArena: false, enableMemPattern: false,
          });
          model = null;
        }
        const N = 343980;               // longueur fixe d'un bloc (7,8 s)
        const overlap = Math.floor(N / 4);
        const stride = N - overlap;
        const len = left.length;
        const nChunks = Math.max(1, Math.ceil(len / stride));
        const win = new Float32Array(N).fill(1);
        for (let i = 0; i < overlap; i++) { const v = i / (overlap - 1); win[i] = v; win[N - 1 - i] = v; }
        const out = [];
        for (let s = 0; s < nSources; s++) out.push([new Float32Array(len), new Float32Array(len)]);
        const weight = new Float32Array(len);
        const x = new Float32Array(2 * N);
        const t0 = Date.now();
        for (let c = 0; c < nChunks; c++) {
          const start = c * stride;
          const end = Math.min(start + N, len);
          const cl = end - start;
          x.fill(0);
          x.set(left.subarray(start, end), 0);
          x.set(right.subarray(start, end), N);
          const res = await session.run({ mix: new ort.Tensor("float32", x, [1, 2, N]) });
          const y = res.stems.data; // (1, S, 2, N)
          for (let s = 0; s < nSources; s++) {
            for (let ch = 0; ch < 2; ch++) {
              const base = (s * 2 + ch) * N;
              const dst = out[s][ch];
              for (let i = 0; i < cl; i++) dst[start + i] += y[base + i] * win[i];
            }
          }
          for (let i = 0; i < cl; i++) weight[start + i] += win[i];
          res.stems.dispose && res.stems.dispose();
          const el = (Date.now() - t0) / 1000;
          post({ type: "progress", phase: "sep", p: (c + 1) / nChunks, eta: el / (c + 1) * (nChunks - c - 1) });
        }
        for (let i = 0; i < len; i++) weight[i] = 1 / Math.max(weight[i], 1e-8);
        const transfer = [];
        for (const pair of out) for (const ch of pair) { for (let i = 0; i < len; i++) ch[i] *= weight[i]; transfer.push(ch.buffer); }
        post({ type: "done", stems: out }, transfer);
      } catch (err) {
        post({ type: "error", message: String((err && err.message) || err) });
      }
    };
  }

  let worker = null;
  function getWorker() {
    if (!worker) {
      const src = `(${workerMain.toString()})();`;
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
    }
    return worker;
  }

  // Décode le fichier (audio ou vidéo) en stéréo 44,1 kHz.
  async function decodeStereo(arrayBuffer) {
    const ctx = new OfflineAudioContext(2, 1, SR);
    const ab = await ctx.decodeAudioData(arrayBuffer);
    const left = new Float32Array(ab.getChannelData(0));
    const right = ab.numberOfChannels > 1 ? new Float32Array(ab.getChannelData(1)) : new Float32Array(left);
    return { left, right };
  }

  // Fichier WAV 16 bits stéréo, lisible partout.
  function toWav(l, r) {
    const n = l.length;
    const buf = new ArrayBuffer(44 + n * 4);
    const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + n * 4, true); w(8, "WAVE"); w(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
    v.setUint32(24, SR, true); v.setUint32(28, SR * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
    w(36, "data"); v.setUint32(40, n * 4, true);
    const pcm = new Int16Array(buf, 44);
    for (let i = 0; i < n; i++) {
      const a = Math.max(-1, Math.min(1, l[i])), b = Math.max(-1, Math.min(1, r[i]));
      pcm[2 * i] = a < 0 ? a * 32768 : a * 32767;
      pcm[2 * i + 1] = b < 0 ? b * 32768 : b * 32767;
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  // onProgress(message, fraction 0..1). Renvoie [{ key, label, url, name }].
  async function separate(file, onProgress) {
    onProgress("Lecture du morceau…", 0);
    const { left, right } = await decodeStereo(await file.arrayBuffer());
    const w = getWorker();
    const stems = await new Promise((resolve, reject) => {
      w.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === "progress") {
          if (m.phase === "model") onProgress(m.cached ? "Modèle déjà téléchargé." : `Téléchargement du modèle (une seule fois, ~136 Mo)… ${Math.round(m.p * 100)} %`, m.p * 0.15);
          else if (m.phase === "init") onProgress("Préparation du modèle…", 0.15);
          else {
            const min = Math.ceil(m.eta / 60);
            onProgress(`Séparation en cours… ${Math.round(m.p * 100)} % (encore ~${min} min)`, 0.15 + m.p * 0.8);
          }
        } else if (m.type === "done") resolve(m.stems);
        else if (m.type === "error") reject(new Error(m.message));
      };
      w.onerror = (e) => reject(new Error(e.message || "le moteur de séparation n'a pas pu démarrer"));
      w.postMessage({ ortBase: ORT_BASE, modelUrl: MODEL_URL, left, right, nSources: SOURCES.length }, [left.buffer, right.buffer]);
    });
    onProgress("Création des pistes…", 0.97);
    const base = file.name.replace(/\.[^.]+$/, "");
    return SHOW_ORDER.map((key) => {
      const [l, r] = stems[SOURCES.indexOf(key)];
      return { key, label: LABELS[key], url: URL.createObjectURL(toWav(l, r)), name: `${base} - ${LABELS[key]}.wav` };
    });
  }

  window.browserSeparator = { separate, MODEL_URL, ORT_BASE };
})();
