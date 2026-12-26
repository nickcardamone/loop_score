#!/bin/bash
# Installs the Loop Score macro on a Mac, links Strava, and shows a preview. Nothing is posted until you run "start".
set -euo pipefail
cd "$(dirname "$0")"
DEST="$HOME/Library/Application Support/LoopScore/app"   # macOS blocks background jobs from Documents and Downloads
command -v python3 >/dev/null || { echo "Python 3 is needed. Get it from https://www.python.org/downloads/"; exit 1; }
python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || { echo "Python 3.9 or newer is needed."; exit 1; }
mkdir -p "$DEST"
cp loop_score.py strava_macro.py requirements.txt "$DEST/"
[ -f "$DEST/settings.json" ] || cp settings.json "$DEST/"
[ -d "$DEST/venv" ] || python3 -m venv "$DEST/venv"
"$DEST/venv/bin/pip" install --quiet --upgrade pip
"$DEST/venv/bin/pip" install --quiet -r "$DEST/requirements.txt"
printf '#!/bin/bash\nexec "%s/venv/bin/python" "%s/strava_macro.py" "$@"\n' "$DEST" "$DEST" > "$DEST/loopscore"
chmod +x "$DEST/loopscore"
ln -sf "$DEST/loopscore" ./loopscore
[ -f "$DEST/../auth.json" ] || ./loopscore connect
./loopscore preview
echo; echo 'Happy with that? Turn it on with:  ./loopscore start'
