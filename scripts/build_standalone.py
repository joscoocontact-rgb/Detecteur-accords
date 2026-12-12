"""Assemble frontend/ en un seul fichier HTML autonome (dist/detecteur-accords.html).

Ce fichier s'ouvre par double-clic, sans serveur ni installation.
"""
from pathlib import Path

root = Path(__file__).resolve().parent.parent
front = root / "frontend"
html = (front / "index.html").read_text(encoding="utf-8")
css = (front / "style.css").read_text(encoding="utf-8")
html = html.replace('<link rel="stylesheet" href="style.css">', f"<style>\n{css}</style>")
for name in ("chordnet-weights.js", "chordnet.js", "analyzer.js", "separator.js", "app.js"):
    js = (front / name).read_text(encoding="utf-8")
    html = html.replace(f'<script src="{name}"></script>', f"<script>\n{js}</script>")
out = root / "dist" / "detecteur-accords.html"
out.parent.mkdir(exist_ok=True)
out.write_text(html, encoding="utf-8")
print(out)

# Page dédiée à l'entraînement : même outil, mode entraînement ouvert, envoi direct des fiches.
train = html.replace("<title>Détecteur d'accords</title>", "<title>Entraînement du détecteur d'accords</title>")
train = train.replace(
    '<meta name="claude:search" content="',
    '<meta name="claude:search" content="Page d\'entraînement : on corrige les accords détectés d\'un morceau puis on envoie la fiche corrigée pour améliorer la détection. ',
)
train = train.replace("<h1>Détecteur d'accords</h1>", "<h1>Entraînement du détecteur d'accords</h1>")
train = train.replace(
    '<p class="tagline">Charge un morceau ou une vidéo, lance la lecture, et joue en suivant les accords.</p>',
    '<p class="tagline">Charge un morceau, corrige les accords faux, puis clique « Envoyer à Claude ». Chaque fiche m\'aide à rendre la détection plus juste.</p>',
)
train = train.replace("<head>", "<head>\n  <script>window.PAGE_ENTRAINEMENT = true;</script>", 1)
out2 = root / "dist" / "entrainement.html"
out2.write_text(train, encoding="utf-8")
print(out2)
