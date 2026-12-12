"""Assemble frontend/ en un seul fichier HTML autonome (dist/detecteur-accords.html).

Ce fichier s'ouvre par double-clic, sans serveur ni installation.
"""
from pathlib import Path

root = Path(__file__).resolve().parent.parent
front = root / "frontend"
html = (front / "index.html").read_text(encoding="utf-8")
css = (front / "style.css").read_text(encoding="utf-8")
html = html.replace('<link rel="stylesheet" href="style.css">', f"<style>\n{css}</style>")
for name in ("analyzer.js", "separator.js", "app.js"):
    js = (front / name).read_text(encoding="utf-8")
    html = html.replace(f'<script src="{name}"></script>', f"<script>\n{js}</script>")
out = root / "dist" / "detecteur-accords.html"
out.parent.mkdir(exist_ok=True)
out.write_text(html, encoding="utf-8")
print(out)
