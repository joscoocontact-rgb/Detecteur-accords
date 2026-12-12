// Interface : envoi du fichier, lecture et affichage synchronisé des accords.

const $ = (id) => document.getElementById(id);
const fileInput = $("file");
const dropzone = $("dropzone");
let audio = $("audio"); // élément de lecture actif : <audio> ou <video>

var analysis = null;
let bars = [];
let loop = { a: null, b: null };
let selectedFile = null;
let lastBarIndex = -1;

const LATIN = { C: "Do", D: "Ré", E: "Mi", F: "Fa", G: "Sol", A: "La", B: "Si" };

function formatNote(note) {
  const letter = note[0];
  const acc = note.slice(1).replace("#", "♯").replace("b", "♭");
  return ($("notation").value === "latin" ? LATIN[letter] : letter) + acc;
}

function formatChord(label) {
  if (!label || label === "N") return "–";
  const m = label.match(/^([A-G][#b]?)(.*)$/);
  return m ? formatNote(m[1]) + m[2] : label;
}

function formatTime(t) {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

// ---------- Choix du fichier ----------
function selectFile(file) {
  if (!file) return;
  selectedFile = file;
  $("dropText").textContent = `Fichier : ${file.name}`;
  $("analyzeBtn").disabled = false;
}

fileInput.addEventListener("change", () => selectFile(fileInput.files[0]));
["dragenter", "dragover"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add("over"); })
);
["dragleave", "drop"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove("over"); })
);
dropzone.addEventListener("drop", (e) => selectFile(e.dataTransfer.files[0]));

// ---------- Analyse ----------
$("analyzeBtn").addEventListener("click", async () => {
  if (!selectedFile) return;
  $("analyzeBtn").disabled = true;
  $("status").textContent = "Analyse en cours… (quelques secondes à une minute selon la longueur)";
  try {
    // L'analyse se fait dans le navigateur : rien à installer, le fichier ne quitte pas l'ordinateur.
    const buf = await selectedFile.arrayBuffer();
    const data = await window.analyzeAudio(buf, $("vocab").value, (p) => {
      $("status").textContent = `Analyse en cours… ${Math.round(p * 100)} %`;
    });
    analysis = data;
    const isVideo = selectedFile.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(selectedFile.name);
    audio.pause();
    audio = isVideo ? $("video") : $("audio");
    $("video").classList.toggle("hidden", !isVideo);
    $("audio").classList.toggle("hidden", isVideo);
    audio.src = URL.createObjectURL(selectedFile);
    loop = { a: null, b: null };
    buildBars();
    render();
    $("player").classList.remove("hidden");
    $("status").textContent = `Analyse terminée : ${data.chords.length} changements d'accord trouvés.`;
  } catch (err) {
    $("status").textContent = `Oups : ${err.message || "ce fichier n'a pas pu être lu."}`;
  } finally {
    $("analyzeBtn").disabled = false;
  }
});

$("notation").addEventListener("change", () => { if (analysis) render(); });

// ---------- Grille de mesures ----------
function chordsBetween(start, end) {
  const minOverlap = 0.15 * (end - start);
  const labels = [];
  for (const c of analysis.chords) {
    const overlap = Math.min(end, c.end) - Math.max(start, c.start);
    if (overlap > minOverlap && labels[labels.length - 1] !== c.label) labels.push(c.label);
  }
  return labels;
}

function buildBars() {
  const downbeats = analysis.downbeats || analysis.beats.filter((_, i) => i % 4 === 0);
  const times = [];
  if (!downbeats.length || downbeats[0] > 0.5) times.push(0); // intro / levée avant le 1er temps
  times.push(...downbeats);
  bars = times.map((start, i) => {
    const end = i + 1 < times.length ? times[i + 1] : analysis.duration;
    return { start, end, labels: chordsBetween(start, end) };
  }).filter((b) => b.end - b.start > 0.05);
}

function renderGrid() {
  const grid = $("grid");
  grid.innerHTML = "";
  bars.forEach((bar, i) => {
    const el = document.createElement("div");
    el.className = "bar";
    el.dataset.index = i;
    el.innerHTML = `<span class="num">${i + 1}</span>
      <div class="chords">${bar.labels.map(formatChord).join(" · ") || "–"}</div>
      <div class="progress"></div>`;
    el.addEventListener("click", (e) => onBarClick(i, e.shiftKey));
    grid.appendChild(el);
  });
  lastBarIndex = -1;
  updateLoopDisplay();
}

function onBarClick(i, shift) {
  const bar = bars[i];
  if (shift) {
    if (loop.a === null || loop.b !== null) { loop = { a: bar.start, b: null }; }
    else {
      const first = Math.min(loop.a, bar.start);
      const lastBar = bars.find((b) => b.start === Math.max(loop.a, bar.start));
      loop = { a: first, b: lastBar.end };
      audio.currentTime = first;
    }
    updateLoopDisplay();
  } else {
    audio.currentTime = bar.start;
  }
}

// ---------- Boucle ----------
$("loopA").addEventListener("click", () => { loop.a = audio.currentTime; if (loop.b !== null && loop.b <= loop.a) loop.b = null; updateLoopDisplay(); });
$("loopB").addEventListener("click", () => { if (loop.a !== null && audio.currentTime > loop.a) loop.b = audio.currentTime; updateLoopDisplay(); });
$("loopClear").addEventListener("click", () => { loop = { a: null, b: null }; updateLoopDisplay(); });

function updateLoopDisplay() {
  const info = loop.a === null ? "" :
    loop.b === null ? `Boucle à partir de ${formatTime(loop.a)}…` :
    `Boucle : ${formatTime(loop.a)} → ${formatTime(loop.b)}`;
  $("loopInfo").textContent = info;
  document.querySelectorAll(".bar").forEach((el) => {
    const bar = bars[el.dataset.index];
    const inLoop = loop.a !== null && loop.b !== null && bar.start >= loop.a - 0.01 && bar.end <= loop.b + 0.01;
    el.classList.toggle("in-loop", inLoop);
  });
}

// ---------- Vitesse ----------
$("speed").addEventListener("change", () => {
  audio.playbackRate = parseFloat($("speed").value);
  audio.preservesPitch = true; // ralentir sans changer la hauteur des notes
});
["audio", "video"].forEach((id) => $(id).addEventListener("loadedmetadata", (e) => {
  e.target.playbackRate = parseFloat($("speed").value);
  e.target.preservesPitch = true;
}));

// ---------- Affichage synchronisé ----------
function render() {
  const key = analysis.key;
  $("keyInfo").textContent = `${formatNote(key.root)} ${key.mode === "major" ? "majeur" : "mineur"}`;
  $("tempoInfo").textContent = analysis.tempo ? `${Math.round(analysis.tempo)} BPM` : "non détecté";
  $("mainChords").textContent = analysis.main_chords.slice(0, 6).map(formatChord).join(", ") || "–";
  renderGrid();
  tick(true);
}

function tick(force = false) {
  if (!analysis) return;
  const t = audio.currentTime;

  if (loop.a !== null && loop.b !== null && t >= loop.b) audio.currentTime = loop.a;

  const idx = analysis.chords.findIndex((c) => t >= c.start && t < c.end);
  const cur = analysis.chords[idx];
  let next = null;
  for (let j = idx + 1; j < analysis.chords.length; j++) {
    if (analysis.chords[j].label !== "N") { next = analysis.chords[j]; break; }
  }

  $("currentChord").textContent = cur ? formatChord(cur.label) : "–";
  $("currentNotes").textContent = cur && cur.notes.length ? "Notes : " + cur.notes.map(formatNote).join(" – ") : "";
  $("nextChord").textContent = next ? formatChord(next.label) : "–";
  if (next) {
    const beatsLeft = analysis.beats.filter((b) => b > t && b < next.start - 0.05).length + 1;
    $("nextIn").textContent = `dans ${beatsLeft} temps`;
  } else {
    $("nextIn").textContent = "";
  }

  const barIdx = bars.findIndex((b) => t >= b.start && t < b.end);
  const barEls = document.querySelectorAll(".bar");
  if (barIdx !== lastBarIndex || force) {
    barEls.forEach((el) => { el.classList.remove("current"); el.querySelector(".progress").style.width = "0"; });
    if (barIdx >= 0) {
      barEls[barIdx].classList.add("current");
      if (!audio.paused) barEls[barIdx].scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
    lastBarIndex = barIdx;
  }
  if (barIdx >= 0) {
    const b = bars[barIdx];
    barEls[barIdx].querySelector(".progress").style.width = `${(100 * (t - b.start)) / (b.end - b.start)}%`;
  }
}

function loopFrame() { tick(); requestAnimationFrame(loopFrame); }
requestAnimationFrame(loopFrame);
