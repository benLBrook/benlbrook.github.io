#!/bin/sh
# Rebuild the engine and put it into ../creatures.js.
# Needs any clang with the wasm32 target, and python3.
cd "$(dirname "$0")" || exit 1
clang --target=wasm32 -Os -msimd128 -mbulk-memory -ffreestanding -fno-builtin -ffast-math \
  -fvisibility=hidden -c menagerie.c -o menagerie.o &&
python3 link.py menagerie.o menagerie.wasm 95 && rm menagerie.o &&
python3 - <<'PY'
import base64, re
code = base64.b64encode(open('menagerie.wasm', 'rb').read()).decode()
text = open('../creatures.js').read()
open('../creatures.js', 'w').write(re.sub(r"const WASM = '[^']*'", "const WASM = '%s'" % code, text))
PY
