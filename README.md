# Détecteur d'accords

Charge un morceau, lance la lecture, et joue en suivant les accords qui s'affichent en direct.
Pensé pour les débutants qui veulent savoir « c'est quoi les accords de cette chanson ».

![Capture de l'appli](docs/capture.png)

## Ce que fait la version actuelle (Phase 1)

- **Upload** d'un fichier audio (MP3, WAV, FLAC, OGG, M4A) ou d'une **vidéo** (MP4, MOV, WebM…) : le son est extrait automatiquement et la vidéo s'affiche pendant la lecture.
- **Analyse** : tempo (BPM), tonalité, et accords avec leur moment exact.
- **Bande d'accords qui défile** sous une tête de lecture fixe : une case par mesure, largeur proportionnelle à la durée, petits traits pour chaque temps. Chaque accord a sa couleur (Do = vert, Ré = rouge, Mi = jaune, Fa = bleu, Sol = orange, La = violet, Si = rose ; plus sombre en mineur). Le nom est écrit dans la première case, les cases suivantes du même accord restent vides mais gardent sa couleur. La case sous la ligne rouge est entourée de blanc.
- **Ligne d'aide** : accord en cours avec ses notes, et prochain accord avec le nombre de temps avant le changement. Clic sur une case pour y aller, flèches pour changer de mesure, espace pour lecture / pause.
- **Ralenti** (50 %, 75 %, 90 %) sans changer la hauteur des notes.
- **Boucle A-B** pour travailler un passage.
- **Tonalité et tempo (BPM)** affichés en grand en haut du lecteur.
- **Affichage « comme en Do »** (relatif à la tonalité) : tout est transposé pour que la tonalité devienne Do (ou La pour un morceau mineur). Exemple : un morceau en Ré majeur avec Ré, La, Sim, Sol s'affiche Do, Sol, Lam, Fa. Pratique pour reconnaître les degrés d'une grille.
- **Notation** Do Ré Mi ou C D E, et choix **accords simples** (majeur / mineur) ou **enrichis** (7, maj7, m7).

## L'utiliser sans rien installer (le plus simple)

1. Télécharge le fichier `dist/detecteur-accords.html`.
2. Double-clique dessus : il s'ouvre dans ton navigateur (Chrome, Edge, Firefox).
3. Glisse un morceau, clique sur **Analyser**, puis lance la lecture.

L'analyse se fait entièrement dans le navigateur : le morceau ne quitte jamais ton ordinateur, et ça marche même sans internet.
Pour reconstruire ce fichier après une modification : `python scripts/build_standalone.py`.

## Logiciel Windows (avec séparation des pistes)

Le logiciel Windows contient tout ce qui précède, plus la **séparation des pistes** : basse, batterie, clavier, guitare, voix lead, chœurs et autres, chacune avec Solo, Muet, volume et téléchargement, synchronisées avec la lecture.

- Installation : télécharge `DetecteurAccords-Setup.exe` (onglet *Actions* > *Installateur Windows*, ou *Releases*), double-clique, puis lance « Détecteur d'accords » depuis le bureau.
- La première séparation télécharge les modèles (~200 Mo, une seule fois). Ensuite, compter 2 à 5 minutes par chanson selon l'ordinateur.
- Bouton « Recalculer les accords avec la basse isolée » : une fois les pistes séparées, la note de basse est lue sur la piste de basse seule, ce qui rend les accords encore plus justes.
- Modèles utilisés : Demucs 6 pistes (`htdemucs_6s`) puis UVR MDX-Net Karaoke 2 pour séparer voix lead et chœurs, via [audio-separator](https://github.com/nomadkaraoke/python-audio-separator).
- Code : `desktop/main.py` (fenêtre + serveur local), `backend/separation.py`, `.github/workflows/windows-installer.yml` (fabrication automatique de l'installateur).

## Version serveur (Python, pour les futures fonctions lourdes)

Le dossier `backend/` contient le même moteur en Python, exposé en API (`POST /api/analyze`).
Il servira pour les traitements trop lourds pour le navigateur (séparation des pistes avec Demucs, modèles d'IA).

Il faut **Python 3.10 ou plus récent** et **ffmpeg** (pour lire les MP3).

```bash
git clone https://github.com/joscoocontact-rgb/detecteur-accords.git
cd detecteur-accords
python -m venv .venv
# Mac / Linux :
source .venv/bin/activate
# Windows :
# .venv\Scripts\activate
pip install -r requirements.txt
uvicorn backend.app:app --port 8000
```

Puis ouvre <http://localhost:8000> dans ton navigateur.
L'API répond sur <http://localhost:8000/api/analyze>.

- **Correction manuelle** : double-clic sur une case (ou bouton « Corriger cet accord ») pour choisir la bonne note et le bon type. On peut corriger une seule mesure ou tout le bloc, annuler, ou revenir à l'analyse automatique. Les corrections sont gardées dans le navigateur pour ce morceau.

## Comment ça marche (en bref)

1. On sépare la partie harmonique (instruments, voix) de la partie percussive (batterie).
2. On repère les temps du morceau. Le tempo est choisi pour que les changements d'accords tombent sur des temps entiers (2, 4, 8 temps), ce qui évite de confondre le tempo avec un motif de percussions. Puis on mesure l'énergie de chacune des 12 notes sur chaque temps, en retirant les percussions.
3. On compare ces notes à des « gabarits » d'accords (Do majeur = Do, Mi, Sol…) et on lisse le résultat pour éviter que l'accord change à chaque temps.
4. **La basse pilote la fondamentale** : pour chaque note grave possible, on additionne l'énergie de sa fréquence et de ses harmoniques, après avoir retiré la grosse caisse. La note que la basse tient le plus longtemps sur quelques temps donne la fondamentale (les notes de passage brèves comptent peu, les renversements sont acceptés).
5. Les changements d'accord sont favorisés sur le 1er temps de la mesure (un peu sur le 3e), et un accord doit durer au moins 2 temps : ça évite les accords parasites causés par la mélodie ou les notes de passage.
6. La tonalité combine les notes les plus présentes et les accords trouvés (I, IV, V…).

Le moteur de référence est `frontend/analyzer.js`. `backend/analysis.py` reprend l'ancienne version et n'a pas encore ces améliorations. Pour mesurer la justesse : voir `scripts/benchmark/`.

Le code d'analyse est dans `frontend/analyzer.js` (navigateur) et `backend/analysis.py` (Python), l'interface dans `frontend/`.

## Limites connues

- Très bon sur des morceaux pop, rock, gospel aux accords clairs ; moins précis sur les harmonies jazz complexes, les morceaux très saturés ou sans instrument harmonique.
- La mesure est supposée à 4 temps.

## Prochaines étapes

- **Phase 1+** : séparation des pistes avec Demucs pour plus de précision, modèle de reconnaissance d'accords plus avancé, correction manuelle d'un accord, transposition / capo.
- **Phase 2** : génération de lignes de basse (fondamentales, walking, funk, afro, gospel…), lecture par-dessus le morceau, tablature et export MIDI.
- **Phase 3** : piano, guitare solo, grooves de batterie, et entrée voix (chanter une mélodie pour obtenir une grille).

## Tests

```bash
pip install -r requirements-dev.txt
python -m pytest
```
