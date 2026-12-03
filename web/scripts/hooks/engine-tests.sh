#!/bin/sh
# Kiro hook A (PostFileSave on guest/**, web/src/engine/** and web/src/runtime/**):
# run the engine tests, the frozen-module test and the image, runtime and autosave
# tests, and write the verdict to .kiro/hooks/last-hook-a.log (gitignored: *.log).
# Every run also appends one line to .kiro/hooks/hook-a-history.log, so that "did it
# really fire" can be answered by counting lines. A PostFileSave hook's stdout
# does not reach the model, so the agent reads that log after editing.
# Exit code is always 0: the hook reports, it never blocks.
root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
file=$(sed -n 's/.*"file_path":"\([^"]*\)".*/\1/p' | head -1)
log="$root/.kiro/hooks/last-hook-a.log"
cd "$root/web" || exit 0
started=$(date '+%F %T')
t0=$(date +%s)
# src/engine alone passes with a wrong CHUNK_SIZE (measured Dec 2: the engine tests use the
# constant symbolically); image.test.ts and runtime.test.ts exercise the engine through the
# real wasm and do fail.
out=$(npx vitest run src/engine src/runtime/defaults.test.ts src/runtime/image.test.ts src/runtime/runtime.test.ts src/runtime/autosave.test.ts --reporter=dot 2>&1)
code=$?
verdict=PASS
[ "$code" -ne 0 ] && verdict=FAIL
{
  echo "# hook A $started saved: ${file:-unknown}"
  echo "RESULT: $verdict (vitest exit $code)"
  echo "$out" | tail -30
} > "$log"
echo "$started $verdict $(( $(date +%s) - t0 ))s ${file:-unknown}" >> "$root/.kiro/hooks/hook-a-history.log"
# A FAIL keeps the last 15 lines of vitest's output, so "what failed" is a record and not a guess
# (the history line only has the verdict; an unexplained FAIL on Dec 3 at 02:20:31 could not be investigated).
if [ "$verdict" = FAIL ]; then
  {
    echo "# $started FAIL saved: ${file:-unknown} (vitest exit $code)"
    echo "$out" | tail -15
    echo
  } >> "$root/.kiro/hooks/hook-a-failures.log"
fi
echo "hook A: $verdict (saved ${file:-unknown})"
exit 0
