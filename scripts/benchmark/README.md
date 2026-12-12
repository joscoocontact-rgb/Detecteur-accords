# Banc d'essai de la détection d'accords

Génère des morceaux de test réalistes (batterie, basse avec notes d'approche,
piano, mélodie avec notes hors accord) dont on connaît les accords exacts,
puis mesure la justesse de `dist/detecteur-accords.html`.

```bash
pip install numpy soundfile playwright
python scripts/build_standalone.py
python scripts/benchmark/generate_songs.py
python scripts/benchmark/run_benchmark.py file://$PWD/dist/detecteur-accords.html
```

Résultats au 12/12/2026 : 99,1 % du temps avec le bon accord sur 8 morceaux, aucun accord parasite,
tonalité et tempo justes sur les 4 morceaux (contre 84,4 % avant l'amélioration).

Au 12/12/2026 (après) : réseau de neurones de reconnaissance d'accords (madmom, CNN + CRF) combiné aux temps et mesures :
98,7 % et 99,9 % sur les deux séries synthétiques ; 97,8 % sur « Fitè » (VANO BABY) contre la fiche corrigée par Josca
(ancien moteur : 74,9 %, ou 85,5 % avec les pistes séparées).
