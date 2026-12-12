// Interface : choix du fichier, analyse, et bande d'accords qui défile sous une tête de lecture fixe.

const $ = (id) => document.getElementById(id);
const fileInput = $("file");
const dropzone = $("dropzone");

let audio = $("audio"); // élément de lecture actif : <audio> ou <video>
var analysis = null;
let cells = [];      // cases de la bande : { start, end, label, notes, repeat, el }
let bars = [];       // débuts de mesure (secondes)
let loop = { a: null, b: null };
let selectedFile = null;
let pxPerSec = 140;
let activeIdx = -1;

const LATIN = { C: "Do", D: "Ré", E: "Mi", F: "Fa", G: "Sol", A: "La", B: "Si" };

function formatNote(note) {
  const letter = note[0];
  const acc = note.slice(1).replace("#", "♯").replace("b", "♭");
  return ($("notation").value === "latin" ? LATIN[letter] : letter) + acc;
}

// Affichage relatif « comme en Do » : on transpose tout pour que la tonalité devienne Do
// (Do majeur, ou La mineur pour un morceau mineur). Ex. en Ré majeur : Sol s'affiche Fa, La s'affiche Sol.
const REL_NAMES = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
function isRelative() { return $("display").value === "relative"; }
function keyShift() {
  if (!analysis) return 0;
  const root = PC[analysis.key.root];
  return analysis.key.mode === "major" ? root : (root + 3) % 12; // mineur : on se cale sur le relatif majeur
}
function shownNote(note) {
  if (!isRelative()) return note;
  return REL_NAMES[(PC[note] - keyShift() + 12) % 12];
}
function shownLabel(label) {
  const m = label && label.match(/^([A-G][#b]?)(.*)$/);
  return m ? shownNote(m[1]) + m[2] : label;
}

function formatChord(label) {
  if (!label || label === "N") return "–";
  const m = shownLabel(label).match(/^([A-G][#b]?)(.*)$/);
  return m ? formatNote(m[1]) + m[2] : label;
}
function formatChordNotes(notes) { return notes.map((n) => formatNote(shownNote(n))).join(" – "); }

// Une couleur fixe par accord : la fondamentale donne la teinte (Do = vert, Ré = rouge…),
// un accord mineur prend une version plus sombre de la même teinte.
const PC = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };
const ROOT_COLORS = [
  [130, 55, 42], // Do : vert
  [170, 60, 38], // Do♯ / Ré♭ : turquoise
  [0, 72, 52],   // Ré : rouge
  [345, 55, 42], // Ré♯ / Mi♭ : bordeaux
  [50, 90, 52],  // Mi : jaune
  [215, 72, 54], // Fa : bleu
  [192, 75, 42], // Fa♯ / Sol♭ : cyan
  [28, 90, 55],  // Sol : orange
  [245, 50, 58], // Sol♯ / La♭ : indigo
  [275, 55, 56], // La : violet
  [300, 45, 45], // La♯ / Si♭ : magenta
  [325, 72, 60], // Si : rose
];
function chordColor(label) {
  label = shownLabel(label); // la couleur suit le nom affiché
  const m = label && label.match(/^([A-G][#b]?)(.*)$/);
  if (!m) return null;
  const [h, sat, l] = ROOT_COLORS[PC[m[1]]];
  const minor = m[2].startsWith("m") && !m[2].startsWith("maj");
  const light = minor ? l - 16 : l;
  return { bg: `hsl(${h} ${sat}% ${light}%)`, ink: light >= 50 && h >= 20 && h <= 60 ? "#1a1a1a" : "#ffffff" };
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

// Dans la page en ligne (claude.ai), les adresses « blob: » sont détournées et le lecteur
// ne peut pas les lire : on donne alors le fichier au lecteur sous forme d'adresse « data: ».
const IN_ARTIFACT = /claudeusercontent|claude\.ai/.test(location.hostname);
function readAsDataURL(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(file);
  });
}
async function useDataUrl(el, file) {
  const t = el.currentTime || 0;
  el.dataset.fallback = "1";
  el.src = await readAsDataURL(file);
  el.load();
  if (t) el.currentTime = t;
}
function setMediaSource(el, file) {
  if (el.src && el.src.startsWith("blob:")) URL.revokeObjectURL(el.src);
  delete el.dataset.fallback;
  let url = null;
  try { url = URL.createObjectURL(file); } catch (e) { url = null; }
  if (!url || !url.startsWith("blob:") || IN_ARTIFACT) { useDataUrl(el, file).catch(() => {}); return; }
  el.src = url;
  // Si le navigateur refuse l'adresse blob, on retente automatiquement avec la méthode de secours.
  el.addEventListener("error", function once() {
    el.removeEventListener("error", once);
    if (!el.dataset.fallback && selectedFile === file) useDataUrl(el, file).catch(() => {});
  });
}

$("analyzeBtn").addEventListener("click", async () => {
  if (!selectedFile) return;
  $("analyzeBtn").disabled = true;
  $("status").textContent = "Analyse en cours… (tu peux déjà lancer la lecture)";
  // Le lecteur est prêt tout de suite : on peut écouter pendant que l'analyse tourne.
  const isVideo = selectedFile.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(selectedFile.name);
  audio.pause();
  audio = isVideo ? $("video") : $("audio");
  $("video").classList.toggle("hidden", !isVideo);
  $("audio").classList.toggle("hidden", isVideo);
  setMediaSource(audio, selectedFile);
  analysis = null;
  cells = [];
  $("track").innerHTML = "";
  $("nowLine").textContent = "Analyse des accords en cours…";
  $("player").classList.remove("hidden");
  try {
    // L'analyse se fait dans le navigateur : rien à installer, le fichier ne quitte pas l'ordinateur.
    const buf = await selectedFile.arrayBuffer();
    analysis = await window.analyzeAudio(buf, $("vocab").value, (p) => {
      $("status").textContent = `Analyse en cours… ${Math.round(p * 100)} %`;
    });
    loop = { a: null, b: null };
    if (typeof clearStems === "function") { clearStems(); lastStems = null; sepJob = null; $("sepStatus").textContent = ""; $("sepProgress").classList.add("hidden"); }
    undoStack = [];
    autoChords = JSON.parse(JSON.stringify(analysis.chords));
    const saved = loadEdits();
    if (saved) analysis.chords = saved;
    render();
    updateEditButtons();
    $("status").textContent = saved
      ? "Analyse terminée. Tes corrections précédentes pour ce morceau ont été rechargées."
      : "Analyse terminée. Lance la lecture : les accords défilent sous la ligne rouge.";
  } catch (err) {
    $("status").textContent = `Oups : l'analyse a échoué (${err.message || "fichier illisible"}). La lecture reste possible.`;
    $("nowLine").textContent = "";
  } finally {
    $("analyzeBtn").disabled = false;
  }
});

$("notation").addEventListener("change", () => { if (analysis) render(); });
$("display").addEventListener("change", () => { if (analysis) render(); });
$("zoom").addEventListener("change", () => { if (analysis) buildStrip(); });

// ---------- Construction de la bande ----------
// Une case par accord et par mesure : un accord qui dure 2 mesures donne 2 cases.
function buildCells() {
  const downbeats = analysis.downbeats || [];
  bars = downbeats.length && downbeats[0] > 0.3 ? [0, ...downbeats] : [...downbeats];
  if (!bars.length) bars = [0];
  const cuts = [...bars, analysis.duration];
  cells = [];
  for (const c of analysis.chords) {
    const points = [c.start, ...cuts.filter((t) => t > c.start + 0.05 && t < c.end - 0.05), c.end];
    points.slice(0, -1).forEach((start, i) => {
      cells.push({ start, end: points[i + 1], label: c.label, notes: c.notes, repeat: i > 0, edited: c.edited, intro: c.intro });
    });
  }
}

function buildStrip() {
  const secPerBeat = analysis.tempo ? 60 / analysis.tempo : 0.5;
  pxPerSec = parseFloat($("zoom").value) / secPerBeat; // largeur d'un temps = valeur du zoom
  const track = $("track");
  track.innerHTML = "";
  track.style.width = `${analysis.duration * pxPerSec}px`;
  const frag = document.createDocumentFragment();
  const barSet = new Set(bars.map((b) => b.toFixed(3)));
  for (const b of analysis.beats) {
    const t = document.createElement("div");
    t.className = barSet.has(b.toFixed(3)) ? "tick bar" : "tick";
    t.style.left = `${b * pxPerSec}px`;
    frag.appendChild(t);
  }
  cells.forEach((cell, i) => {
    const el = document.createElement("div");
    el.className = "cell" + (cell.label === "N" ? " nochord" : "") + (cell.repeat ? " repeat" : "") + (cell.edited && !cell.repeat ? " edited" : "");
    el.style.left = `${cell.start * pxPerSec + 2}px`;
    el.style.width = `${Math.max(4, (cell.end - cell.start) * pxPerSec - 4)}px`;
    // Nom de l'accord dans la première case seulement ; les cases suivantes gardent sa couleur.
    el.textContent = cell.repeat ? "" : cell.intro ? "Intro" : formatChord(cell.label);
    el.title = formatChord(cell.label);
    const col = chordColor(cell.label);
    if (col) { el.style.background = col.bg; el.style.color = col.ink; el.style.borderColor = col.bg; }
    el.dataset.index = i;
    cell.el = el;
    frag.appendChild(el);
  });
  const zone = document.createElement("div");
  zone.className = "loopzone hidden";
  zone.id = "loopZone";
  frag.appendChild(zone);
  track.appendChild(frag);
  activeIdx = -1;
  updateLoopDisplay();
  tick(true);
}

$("strip").addEventListener("dblclick", (e) => {
  const cellEl = e.target.closest(".cell");
  if (cellEl) openEditor(+cellEl.dataset.index);
});

// Clic sur la bande : aller à cet endroit.
$("strip").addEventListener("click", (e) => {
  if (!analysis) return;
  const cellEl = e.target.closest(".cell");
  if (cellEl) {
    audio.currentTime = cells[cellEl.dataset.index].start;
  } else {
    const rect = $("strip").getBoundingClientRect();
    const t = audio.currentTime + (e.clientX - rect.left - rect.width / 2) / pxPerSec;
    audio.currentTime = Math.max(0, Math.min(analysis.duration, t));
  }
  tick(true);
});

// ---------- Lecture ----------
function togglePlay() {
  if (audio.paused) {
    audio.play().catch((err) => {
      $("status").textContent = `La lecture n'a pas pu démarrer : ${err.message}. Essaie le bouton ▶ du lecteur, ou ouvre le fichier dans Chrome ou Edge.`;
    });
  } else audio.pause();
}
["audio", "video"].forEach((id) => $(id).addEventListener("error", () => {
  if ($(id).src && $(id).dataset.fallback) $("status").textContent = "Ce navigateur n'arrive pas à lire ce fichier. Essaie Chrome ou Edge, ou un MP3 / MP4.";
}));
// En cas d'erreur inattendue, on l'affiche pour pouvoir la signaler.
window.addEventListener("error", (e) => { $("status").textContent = `Erreur : ${e.message}`; });
window.addEventListener("unhandledrejection", (e) => { $("status").textContent = `Erreur : ${e.reason && e.reason.message || e.reason}`; });
$("playBtn").addEventListener("click", togglePlay);
["audio", "video"].forEach((id) => {
  const el = $(id);
  el.addEventListener("play", () => { $("playBtn").textContent = "❚❚ Pause"; });
  el.addEventListener("pause", () => { $("playBtn").textContent = "▶ Lecture"; });
  el.addEventListener("loadedmetadata", (e) => {
    e.target.playbackRate = parseFloat($("speed").value);
    e.target.preservesPitch = true; // ralentir sans changer la hauteur des notes
  });
});

document.addEventListener("keydown", (e) => {
  if (!$("player") || $("player").classList.contains("hidden") || !$("editor").classList.contains("hidden") || ["INPUT", "SELECT", "BUTTON", "AUDIO", "VIDEO"].includes(e.target.tagName)) return;
  if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  if (e.code === "ArrowRight" || e.code === "ArrowLeft") {
    e.preventDefault();
    const t = audio.currentTime;
    const cur = Math.max(0, bars.filter((b) => b <= t + 0.05).length - 1);
    let target;
    if (e.code === "ArrowRight") target = bars[cur + 1];
    else target = t - bars[cur] > 0.5 ? bars[cur] : bars[Math.max(0, cur - 1)];
    if (target !== undefined) audio.currentTime = target;
  }
});

$("speed").addEventListener("change", () => {
  audio.playbackRate = parseFloat($("speed").value);
  audio.preservesPitch = true;
});

// ---------- Boucle ----------
$("loopA").addEventListener("click", () => { loop.a = audio.currentTime; if (loop.b !== null && loop.b <= loop.a) loop.b = null; updateLoopDisplay(); });
$("loopB").addEventListener("click", () => { if (loop.a !== null && audio.currentTime > loop.a) loop.b = audio.currentTime; updateLoopDisplay(); });
$("loopClear").addEventListener("click", () => { loop = { a: null, b: null }; updateLoopDisplay(); });

function updateLoopDisplay() {
  $("loopInfo").textContent = loop.a === null ? "" :
    loop.b === null ? `Boucle à partir de ${formatTime(loop.a)}…` :
    `Boucle : ${formatTime(loop.a)} → ${formatTime(loop.b)}`;
  const zone = $("loopZone");
  if (!zone) return;
  const show = loop.a !== null;
  zone.classList.toggle("hidden", !show);
  if (show) {
    const end = loop.b !== null ? loop.b : loop.a + 0.05;
    zone.style.left = `${loop.a * pxPerSec}px`;
    zone.style.width = `${(end - loop.a) * pxPerSec}px`;
  }
}

// ---------- Affichage synchronisé ----------
function render() {
  const key = analysis.key;
  const mode = key.mode === "major" ? "majeur" : "mineur";
  $("keyInfo").textContent = `${formatNote(key.root)} ${mode}`;
  $("relInfo").textContent = isRelative()
    ? `Affichage comme en ${formatNote(key.mode === "major" ? "C" : "A")} ${mode} : tout est décalé pour que ${formatNote(key.root)} devienne ${formatNote(key.mode === "major" ? "C" : "A")}.`
    : "";
  $("tempoInfo").textContent = analysis.tempo ? `${Math.round(analysis.tempo)} BPM` : "non détecté";
  $("mainChords").textContent = analysis.main_chords.slice(0, 6).map(formatChord).join(", ") || "–";
  buildCells();
  buildStrip();
}

function tick(force = false) {
  if (!analysis || !cells.length) return;
  let t = audio.currentTime;
  if (loop.a !== null && loop.b !== null && t >= loop.b) { audio.currentTime = loop.a; t = loop.a; }

  const stripW = $("strip").clientWidth;
  $("track").style.transform = `translateX(${stripW / 2 - t * pxPerSec}px)`;

  let idx = cells.findIndex((c) => t >= c.start && t < c.end);
  if (idx < 0 && t >= cells[cells.length - 1].end) idx = cells.length - 1;
  if (idx !== activeIdx || force) {
    cells.forEach((c, i) => {
      c.el.classList.toggle("active", i === idx);
      c.el.classList.toggle("past", i < idx);
    });
    activeIdx = idx;
  }

  // Ligne d'aide : accord actuel, ses notes, et le prochain changement.
  const cur = idx >= 0 ? cells[idx] : null;
  let next = null;
  for (let j = idx + 1; j < cells.length; j++) {
    if (cells[j].label !== "N" && (!cur || cells[j].label !== cur.label)) { next = cells[j]; break; }
  }
  let html = "";
  if (cur && cur.label !== "N") {
    html += `Accord : <strong style="color:${chordColor(cur.label).bg}">${formatChord(cur.label)}</strong> (${formatChordNotes(cur.notes)})`;
  }
  if (next) {
    const beatsLeft = analysis.beats.filter((b) => b > t && b < next.start - 0.05).length + 1;
    html += `${html ? "  ·  " : ""}Prochain : <em style="color:${chordColor(next.label).bg}">${formatChord(next.label)}</em> dans ${beatsLeft} temps`;
  }
  if ($("nowLine").innerHTML !== html) $("nowLine").innerHTML = html;
}

function frame() { tick(); requestAnimationFrame(frame); }
requestAnimationFrame(frame);
window.addEventListener("resize", () => tick(true));

// ---------- Correction manuelle d'un accord ----------
const QUAL_LIST = [["", "Majeur"], ["m", "Mineur"], ["7", "7"], ["maj7", "maj7"], ["m7", "m7"]];
const INTERVALS = { "": [0, 4, 7], m: [0, 3, 7], "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10] };
const SHARP_N = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_N = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
let undoStack = [];
let autoChords = null;
let editIdx = -1;
let pick = { root: 0, q: "" }; // racine telle qu'affichée (réelle ou « comme en Do »)

function spelling() {
  const k = analysis.key;
  const flatKeys = k.mode === "major" ? ["F", "Bb", "Eb", "Ab", "Db", "Gb"] : ["D", "G", "C", "F", "Bb", "Eb"];
  return flatKeys.includes(k.root) ? FLAT_N : SHARP_N;
}
function storageKey() { return selectedFile ? `accords:${selectedFile.name}:${selectedFile.size}` : null; }
function loadEdits() {
  try { const v = localStorage.getItem(storageKey()); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}
function saveEdits() {
  try { localStorage.setItem(storageKey(), JSON.stringify(analysis.chords)); } catch (e) { /* stockage indisponible */ }
}
function clearEdits() {
  try { localStorage.removeItem(storageKey()); } catch (e) { /* rien */ }
}
function updateEditButtons() {
  $("undoEdit").disabled = !undoStack.length;
  $("resetEdits").classList.toggle("hidden", !analysis.chords.some((c) => c.edited));
  // Page d'entraînement : les fiches partent directement à Claude (base de données de la page).
const TRAINING_PAGE = !!window.PAGE_ENTRAINEMENT;
if (IN_ARTIFACT) $("trainDownload").classList.add("hidden"); // la page en ligne bloque les téléchargements
let trainDb = null;
if (TRAINING_PAGE) {
  $("trainMode").checked = true;
  $("trainMode").closest("label").classList.add("hidden");
  $("trainSend").classList.remove("hidden");
  $("trainSendBox").classList.remove("hidden");
  $("trainCopy").textContent = "Copier la fiche";
  const li = $("trainBox").querySelectorAll("li")[2];
  if (li) li.textContent = "Clique « Envoyer à Claude » : la fiche m'arrive directement. Si je n'ai pas encore le fichier du morceau, envoie-le-moi aussi dans la discussion.";
  (async () => {
    try { trainDb = window.claude && window.claude.use ? await window.claude.use("db") : null; } catch (e) { trainDb = null; }
    if (!trainDb) { $("trainStatus").textContent = "Envoi direct indisponible ici : utilise « Copier la fiche » puis colle-la dans la discussion."; return; }
    listSent();
  })();
}
async function listSent() {
  if (!trainDb) return;
  try {
    const snap = await trainDb.collection("fiches").orderBy("envoyeLe", "desc").limit(50).get();
    const box = $("trainSent");
    box.textContent = "";
    if (!snap.docs.length) return;
    const title = document.createElement("p");
    title.textContent = `Fiches déjà envoyées (${snap.docs.length}) :`;
    const ul = document.createElement("ul");
    snap.docs.forEach((d) => {
      const f = d.data();
      const li = document.createElement("li");
      const n = (f.juste || []).filter((c) => c.corrige).length;
      li.textContent = `${f.morceau} : ${n} correction${n > 1 ? "s" : ""}${f.verifie ? ", vérifié en entier" : ""} (${new Date(f.envoyeLe).toLocaleString("fr-FR")})`;
      ul.appendChild(li);
    });
    box.append(title, ul);
  } catch (e) { /* liste indisponible */ }
}
$("trainSend").addEventListener("click", async () => {
  if (!analysis) { $("trainStatus").textContent = "Analyse d'abord un morceau."; return; }
  if (!trainDb) { $("trainStatus").textContent = "Envoi direct indisponible : utilise « Copier la fiche »."; return; }
  $("trainSend").disabled = true;
  try {
    const fiche = JSON.parse(trainingSheet());
    fiche.note = $("trainNote").value.trim();
    fiche.envoyeLe = new Date().toISOString();
    const id = (fiche.morceau || "morceau").replace(/[^A-Za-z0-9]+/g, "-").slice(0, 60) + "-" + (selectedFile ? selectedFile.size : 0);
    await trainDb.doc("fiches/" + id).set(fiche);
    $("trainStatus").textContent = "Fiche envoyée à Claude. Si tu corriges encore ce morceau, renvoie-la : elle remplacera l'ancienne.";
    listSent();
  } catch (e) {
    $("trainStatus").textContent = `L'envoi a échoué (${e.message || e}). Utilise « Copier la fiche » et colle-la dans la discussion.`;
  } finally {
    $("trainSend").disabled = false;
  }
});
updateTraining();
}

// ---------- Mode entraînement ----------
// Tu corriges les accords faux, puis tu m'envoies la « fiche » : les accords trouvés par le logiciel
// et les accords justes. Ces fiches servent de référence pour régler la détection.
function trainKey() { return storageKey() ? storageKey() + ":verifie" : null; }
function updateTraining() {
  const on = $("trainMode").checked;
  $("trainBox").classList.toggle("hidden", !on);
  if (!on || !analysis) { $("trainCount").textContent = on ? "Analyse d'abord un morceau." : ""; return; }
  const n = analysis.chords.filter((c) => c.edited).length;
  $("trainCount").textContent = `${n} accord${n > 1 ? "s" : ""} corrigé${n > 1 ? "s" : ""} sur ${analysis.chords.length} dans ce morceau.`;
  try { $("trainVerified").checked = localStorage.getItem(trainKey()) === "1"; } catch (e) { /* rien */ }
}
function trainingSheet() {
  const r = (x) => Math.round(x * 100) / 100;
  const simple = (list) => list.map((c) => ({ debut: r(c.start), fin: r(c.end), accord: c.label, corrige: !!c.edited }));
  return JSON.stringify({
    fiche: "detecteur-accords/entrainement", version: 1,
    morceau: selectedFile ? selectedFile.name : "", taille: selectedFile ? selectedFile.size : 0,
    duree: r(analysis.duration), tempo: Math.round(analysis.tempo),
    tonalite: `${analysis.key.root} ${analysis.key.mode}`, vocabulaire: analysis.vocab,
    verifie: $("trainVerified").checked,
    detection: simple(autoChords || []),
    juste: simple(analysis.chords),
  });
}
try { $("trainMode").checked = localStorage.getItem("accords:modeEntrainement") === "1"; } catch (e) { /* rien */ }
$("trainMode").addEventListener("change", () => {
  try { localStorage.setItem("accords:modeEntrainement", $("trainMode").checked ? "1" : "0"); } catch (e) { /* rien */ }
  updateTraining();
});
$("trainVerified").addEventListener("change", () => {
  try { localStorage.setItem(trainKey(), $("trainVerified").checked ? "1" : "0"); } catch (e) { /* rien */ }
});
$("trainCopy").addEventListener("click", async () => {
  if (!analysis) return;
  const text = trainingSheet();
  try {
    await navigator.clipboard.writeText(text);
    $("trainStatus").textContent = "Fiche copiée. Colle-la dans la discussion (Ctrl+V) et envoie-la-moi.";
  } catch (e) {
    $("trainStatus").textContent = "La copie automatique est bloquée : utilise « Télécharger la fiche », puis envoie-moi le fichier.";
  }
});
$("trainDownload").addEventListener("click", () => {
  if (!analysis) return;
  const name = (selectedFile ? selectedFile.name.replace(/\.[^.]+$/, "") : "morceau") + " - fiche entrainement.json";
  const a = document.createElement("a");
  a.href = "data:application/json;charset=utf-8," + encodeURIComponent(trainingSheet());
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  $("trainStatus").textContent = IN_ARTIFACT
    ? "Dans la page en ligne, le téléchargement peut être bloqué : utilise plutôt « Copier la fiche »."
    : `Fiche enregistrée dans tes Téléchargements (« ${name} »). Envoie-la-moi dans la discussion.`;
});
updateTraining();

function openEditor(i) {
  editIdx = i;
  const cell = cells[i];
  const m = cell.label.match(/^([A-G][#b]?)(.*)$/);
  pick = m ? { root: PC[shownNote(m[1])], q: m[2] } : { root: 0, q: "" };
  $("editorTitle").textContent = `Corriger l'accord à ${formatTime(cell.start)} (actuellement ${formatChord(cell.label)})`;
  drawEditor();
  $("editor").classList.remove("hidden");
}
function closeEditor() { $("editor").classList.add("hidden"); }

function pickedLabel() {
  if (pick.root === null) return "N";
  const realPc = isRelative() ? (pick.root + keyShift()) % 12 : pick.root;
  return spelling()[realPc] + pick.q;
}

function drawEditor() {
  const names = isRelative() ? REL_NAMES : spelling();
  $("rootBtns").innerHTML = names.map((n, pc) => {
    const col = chordColor(isRelative() ? spelling()[(pc + keyShift()) % 12] : n);
    return `<button data-pc="${pc}" class="${pick.root === pc ? "sel" : ""}" style="background:${col.bg};color:${col.ink};border-color:${col.bg}">${formatNote(n)}</button>`;
  }).join("") + `<button data-pc="none" class="${pick.root === null ? "sel" : ""}">Pas d'accord</button>`;
  $("qualBtns").innerHTML = QUAL_LIST.map(([q, txt]) => `<button data-q="${q}" class="${pick.q === q ? "sel" : ""}">${txt}</button>`).join("");
  const label = pickedLabel();
  $("editorPreview").textContent = label === "N" ? "Pas d'accord" : `${formatChord(label)} : ${formatChordNotes(notesFor(label))}`;
}
function notesFor(label) {
  const m = label.match(/^([A-G][#b]?)(.*)$/);
  if (!m) return [];
  const names = spelling();
  return INTERVALS[m[2]].map((i) => names[(PC[m[1]] + i) % 12]);
}

$("rootBtns").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  pick.root = b.dataset.pc === "none" ? null : +b.dataset.pc;
  drawEditor();
});
$("qualBtns").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  pick.q = b.dataset.q;
  if (pick.root === null) pick.root = 0;
  drawEditor();
});

// Remplace l'accord sur [a, b) puis regroupe les accords identiques voisins.
function setChord(a, b, label) {
  undoStack.push(JSON.stringify(analysis.chords));
  const out = [];
  for (const c of analysis.chords) {
    if (c.end <= a || c.start >= b) { out.push(c); continue; }
    if (c.start < a) out.push({ ...c, end: a });
    if (c.end > b) out.push({ ...c, start: b });
  }
  out.push({ start: a, end: b, label, notes: label === "N" ? [] : notesFor(label), edited: true });
  out.sort((x, y) => x.start - y.start);
  const merged = [];
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last && last.label === c.label && Math.abs(last.end - c.start) < 0.01) {
      last.end = c.end; last.edited = last.edited || c.edited;
    } else merged.push({ ...c });
  }
  analysis.chords = merged;
  saveEdits();
  render();
  updateEditButtons();
}

$("applyCell").addEventListener("click", () => {
  const c = cells[editIdx];
  setChord(c.start, c.end, pickedLabel());
  closeEditor();
});
$("applyBlock").addEventListener("click", () => {
  const c = cells[editIdx];
  const block = analysis.chords.find((x) => c.start >= x.start - 0.01 && c.start < x.end);
  setChord(block ? block.start : c.start, block ? block.end : c.end, pickedLabel());
  closeEditor();
});
$("cancelEdit").addEventListener("click", closeEditor);
$("editor").addEventListener("click", (e) => { if (e.target.id === "editor") closeEditor(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeEditor(); });

$("editCurrent").addEventListener("click", () => {
  if (!analysis) return;
  const t = audio.currentTime;
  const i = cells.findIndex((c) => t >= c.start && t < c.end);
  if (i >= 0) openEditor(i);
});
$("undoEdit").addEventListener("click", () => {
  if (!undoStack.length) return;
  analysis.chords = JSON.parse(undoStack.pop());
  saveEdits();
  render();
  updateEditButtons();
});
$("resetEdits").addEventListener("click", () => {
  if (!autoChords) return;
  undoStack.push(JSON.stringify(analysis.chords));
  analysis.chords = JSON.parse(JSON.stringify(autoChords));
  clearEdits();
  render();
  updateEditButtons();
});

// ---------- Pistes séparées (Demucs) ----------
// Logiciel Windows : la séparation passe par son serveur local (plus rapide, chœurs séparés de la voix lead).
// Navigateur seul : la séparation tourne dans la page (separator.js).
let stemEls = [];       // { key, label, el, mute, solo, vol }
let useStems = false;
let sepJob = null;
let serverMode = false;
let lastStems = null;

(async () => {
  if (location.protocol.startsWith("http")) {
    try {
      const r = await fetch("/api/health");
      if (r.ok && (await r.json()).separation) serverMode = true;
    } catch (e) { /* pas de serveur : version navigateur */ }
  }
  if (!serverMode && IN_ARTIFACT) {
    $("sepHint").textContent = "La séparation des pistes ne fonctionne pas dans cette page en ligne (elle doit télécharger le modèle Demucs, ce que la page en ligne interdit). Utilise le fichier detecteur-accords.html téléchargé et ouvert par double-clic dans Chrome ou Edge, ou le logiciel Windows : la séparation y fonctionne.";
    $("separateBtn").classList.add("hidden");
  } else if (!serverMode) {
    $("sepHint").textContent = "Sépare le morceau en basse, batterie, clavier, guitare, voix et autres, puis recalcule les accords à partir de la basse isolée et des instruments sans batterie ni voix. Le premier usage télécharge le modèle (~136 Mo, une seule fois). Compte quelques minutes pour une chanson : laisse la page ouverte.";
  }
})();

$("separateBtn").addEventListener("click", async () => {
  if (!selectedFile) return;
  $("separateBtn").disabled = true;
  $("sepProgress").classList.remove("hidden");
  $("sepBar").style.width = "0%";
  clearStems();
  if (!serverMode) {
    try {
      const stems = await window.browserSeparator.separate(selectedFile, (msg, p) => {
        $("sepStatus").textContent = msg;
        $("sepBar").style.width = `${Math.round(p * 100)}%`;
      });
      $("sepBar").style.width = "100%";
      buildMixer(stems);
    } catch (err) {
      const blocked = /fetch|network|import|load|démarrer|CSP|Content Security/i.test(err.message);
      $("sepStatus").textContent = blocked
        ? `Oups : le modèle n'a pas pu être chargé (${err.message}). Vérifie ta connexion internet. Si tu utilises la page en ligne, télécharge plutôt le fichier detecteur-accords.html et ouvre-le par double-clic : la séparation y fonctionne.`
        : `Oups : ${err.message}`;
    }
    $("separateBtn").disabled = false;
    return;
  }
  $("sepStatus").textContent = "Envoi du morceau au logiciel…";
  try {
    const form = new FormData();
    form.append("file", selectedFile);
    const r = await fetch("/api/separate", { method: "POST", body: form });
    const job = await r.json();
    if (!r.ok) throw new Error(job.detail || "erreur");
    sepJob = job.id;
    pollSeparation(job.id);
  } catch (err) {
    $("sepStatus").textContent = `Oups : ${err.message}`;
    $("separateBtn").disabled = false;
  }
});

async function pollSeparation(id) {
  if (id !== sepJob) return;
  try {
    const job = await (await fetch(`/api/separate/${id}`)).json();
    $("sepBar").style.width = `${Math.round(job.progress * 100)}%`;
    $("sepStatus").textContent = job.status === "erreur" ? `Oups : ${job.message} ${job.error}` : `${job.message} ${Math.round(job.progress * 100)} %`;
    if (job.status === "terminé") { buildMixer(job.stems); $("separateBtn").disabled = false; return; }
    if (job.status === "erreur") { $("separateBtn").disabled = false; return; }
  } catch (e) { /* on réessaie */ }
  setTimeout(() => pollSeparation(id), 1500);
}

function clearStems() {
  stemEls.forEach((s) => { s.el.pause(); s.el.src = ""; });
  stemEls = [];
  useStems = false;
  $("mixer").innerHTML = "";
  audio.muted = false;
}

const STEM_COLORS = { bass: "#f5b942", drums: "#ff7a59", piano: "#5ec2b7", guitar: "#8fd14f", vocals: "#e985c9", lead: "#e985c9", backing: "#b48cf2", other: "#9aa1b1" };

function buildMixer(stems) {
  clearStems();
  lastStems = stems;
  $("sepStatus").textContent = "Pistes prêtes. Coupe ou isole un instrument pendant la lecture.";
  $("mixer").innerHTML = `<div class="mixmode"><button id="reanalyzeBass">Recalculer les accords avec les pistes séparées</button></div><div class="mixmode"><label><input type="checkbox" id="useStems" checked> Écouter les pistes séparées (décoche pour le morceau original)</label></div>` +
    stems.map((st) => `<div class="track-row" data-key="${st.key}">
      <span class="name" style="color:${STEM_COLORS[st.key] || "#fff"}">${st.label}</span>
      <button class="solo" title="Écouter seulement cette piste">Solo</button>
      <button class="mute" title="Couper cette piste">Muet</button>
      <input type="range" min="0" max="1" step="0.05" value="1" aria-label="Volume ${st.label}">
      <a href="${st.url}" download="${st.name || ""}">Télécharger</a>
    </div>`).join("");
  stemEls = stems.map((st) => {
    const el = new Audio(st.url);
    el.preload = "auto";
    el.preservesPitch = true;
    return { key: st.key, label: st.label, el, mute: false, solo: false, vol: 1 };
  });
  const bassStem = stems.find((st) => st.key === "bass");
  $("reanalyzeBass").disabled = !bassStem;
  $("reanalyzeBass").addEventListener("click", () => reanalyzeWithStems());
  $("useStems").addEventListener("change", (e) => { useStems = e.target.checked; applyMix(); syncStems(true); });
  $("mixer").querySelectorAll(".track-row").forEach((row) => {
    const st = stemEls.find((s) => s.key === row.dataset.key);
    row.querySelector(".solo").addEventListener("click", (e) => { st.solo = !st.solo; e.target.classList.toggle("on", st.solo); applyMix(); });
    row.querySelector(".mute").addEventListener("click", (e) => { st.mute = !st.mute; e.target.classList.toggle("on", st.mute); applyMix(); });
    row.querySelector("input").addEventListener("input", (e) => { st.vol = +e.target.value; applyMix(); });
  });
  useStems = true;
  applyMix();
  syncStems(true);
  // Les accords sont recalculés tout de suite, sauf si tu as fait des corrections à la main.
  if (bassStem && analysis && !analysis.chords.some((c) => c.edited)) reanalyzeWithStems();
}

function applyMix() {
  const anySolo = stemEls.some((s) => s.solo);
  audio.muted = useStems && stemEls.length > 0;
  stemEls.forEach((s) => {
    const audible = useStems && !s.mute && (!anySolo || s.solo);
    s.el.volume = audible ? s.vol : 0;
  });
}

// Les pistes suivent la lecture principale (lecture, pause, position, vitesse).
function syncStems(force = false) {
  if (!stemEls.length) return;
  for (const s of stemEls) {
    s.el.playbackRate = audio.playbackRate;
    if (!useStems) { if (!s.el.paused) s.el.pause(); continue; }
    if (force || Math.abs(s.el.currentTime - audio.currentTime) > 0.08) {
      try { s.el.currentTime = audio.currentTime; } catch (e) { /* pas encore chargée */ }
    }
    if (audio.paused && !s.el.paused) s.el.pause();
    if (!audio.paused && s.el.paused) s.el.play().catch(() => {});
  }
}
["audio", "video"].forEach((id) => {
  ["play", "pause", "seeked", "ratechange"].forEach((ev) => $(id).addEventListener(ev, () => syncStems(ev !== "ratechange")));
});
setInterval(() => syncStems(false), 500);

// Mélange mono de plusieurs pistes, au format attendu par l'analyse.
async function mixStemsMono(urls, SR = window.ANALYSIS_SR || 22050) {
  let out = null;
  for (const url of urls) {
    const data = await (await fetch(url)).arrayBuffer();
    const ctx = new OfflineAudioContext(1, 1, SR);
    const buf = await ctx.decodeAudioData(data);
    const off = new OfflineAudioContext(1, Math.ceil(buf.duration * SR), SR);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start();
    const y = (await off.startRendering()).getChannelData(0);
    if (!out) out = new Float32Array(y.length);
    for (let i = 0; i < Math.min(out.length, y.length); i++) out[i] += y[i];
  }
  return out;
}

// Accords recalculés avec les pistes séparées : la fondamentale vient de la basse isolée,
// les notes de l'accord viennent des instruments seuls (clavier, guitare, autres), sans batterie ni voix.
async function reanalyzeWithStems() {
  const stems = lastStems || [];
  const bass = stems.find((st) => st.key === "bass");
  const harm = stems.filter((st) => ["piano", "guitar", "other"].includes(st.key));
  if (!bass) return;
  if (analysis && analysis.chords.some((c) => c.edited) &&
      !document.getElementById("reanalyzeBass").dataset.confirmed) {
    $("sepStatus").textContent = "Attention : tes corrections manuelles seront remplacées. Clique à nouveau pour confirmer.";
    document.getElementById("reanalyzeBass").dataset.confirmed = "1";
    return;
  }
  $("reanalyzeBass").disabled = true;
  try {
    $("sepStatus").textContent = "Recalcul des accords avec les pistes séparées…";
    const [mix, bassBuf, harmSig] = await Promise.all([
      selectedFile.arrayBuffer(),
      fetch(bass.url).then((r) => r.arrayBuffer()),
      harm.length ? mixStemsMono(harm.map((h) => h.url)) : Promise.resolve(null),
    ]);
    // Le réseau de neurones écoute les instruments seuls (sans batterie ni voix), en 44,1 kHz.
    const harm44 = harm.length ? await mixStemsMono(harm.map((h) => h.url), 44100) : null;
    analysis = await window.analyzeAudio(mix, $("vocab").value, (p) => {
      $("sepStatus").textContent = `Recalcul des accords avec les pistes séparées… ${Math.round(p * 100)} %`;
    }, bassBuf, harmSig, harm44);
    autoChords = JSON.parse(JSON.stringify(analysis.chords));
    undoStack = [];
    saveEdits();
    render();
    updateEditButtons();
    $("sepStatus").textContent = "Accords recalculés à partir des pistes séparées (basse isolée + instruments sans batterie ni voix). Coupe ou isole un instrument pendant la lecture.";
  } catch (err) {
    $("sepStatus").textContent = `Oups : ${err.message}`;
  } finally {
    $("reanalyzeBass").disabled = false;
  }
}
