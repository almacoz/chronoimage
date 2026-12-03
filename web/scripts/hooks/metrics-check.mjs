// Kiro hook B (PostFileSave on web/src/ui/**): report ADDED lines that look like
// a hardcoded metric. The steering rule: every displayed number comes from
// telemetry, from provider-reported usage, or is labeled "derived from recorded
// values". This is a heuristic that lists candidates for a human or the agent to
// judge; it is not a verdict and it cannot know where a number comes from.
//
//   hook mode: reads the PostFileSave JSON on stdin ({ file_path }), looks only
//   at lines added versus git HEAD (the whole file if untracked), writes
//   .kiro/hooks/last-hook-b.log (gitignored: *.log). Always exits 0.
//   --all <files...>: scans every line of the given files (to size the noise).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

/** [name, pattern]. Applied to code lines, not to comments. */
export const PATTERNS = [
  ['number with a unit in text', /\b\d{1,3}(?:,\d{3})*(?:\.\d+)?\s?(?:ms|s|MiB|KiB|GiB|MB|KB|tokens?|%)(?![\w-])/],
  ['metric-named value', /\b\w*(?:ms|bytes|tokens|latency|cost|median|p50|p95|elapsed|duration)\w*\s*[:=]\s*-?\d/i],
  ['number formatted directly', /\b\d+(?:\.\d+)?\.toFixed\(/],
  ['bare number as JSX text', />\s*\d[\d.,]*\s*</],
];

export function candidates(lines) {
  const found = [];
  lines.forEach(({ n, text }) => {
    const code = text.trim();
    if (code === '' || /^(\/\/|\/\*|\*|\{\/\*)/.test(code)) return;
    for (const [name, pattern] of PATTERNS) {
      if (pattern.test(text)) {
        found.push({ n, name, text: code.slice(0, 140) });
        break;
      }
    }
  });
  return found;
}

function addedLines(file) {
  const rel = relative(root, file);
  let tracked = true;
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', rel], { cwd: root, stdio: 'ignore' });
  } catch {
    tracked = false;
  }
  const all = readFileSync(file, 'utf8').split('\n').map((text, i) => ({ n: i + 1, text }));
  if (!tracked) return all;
  const diff = execFileSync('git', ['diff', '-U0', 'HEAD', '--', rel], { cwd: root, encoding: 'utf8' });
  const keep = new Set();
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) keep.add(start + i);
  }
  return all.filter(l => keep.has(l.n));
}

if (process.argv[2] === '--all') {
  let total = 0;
  for (const file of process.argv.slice(3)) {
    const found = candidates(readFileSync(file, 'utf8').split('\n').map((text, i) => ({ n: i + 1, text })));
    total += found.length;
    for (const c of found) console.log(`${relative(root, file)}:${c.n}  [${c.name}]  ${c.text}`);
  }
  console.log(`${total} candidate lines`);
} else {
  let stdin = '';
  for await (const chunk of process.stdin) stdin += chunk;
  let file = '';
  try {
    file = JSON.parse(stdin).file_path ?? '';
  } catch {
    /* no JSON: nothing to check */
  }
  const log = join(root, '.kiro/hooks/last-hook-b.log');
  mkdirSync(dirname(log), { recursive: true });
  let report;
  if (!/\.(tsx?|jsx?)$/.test(file) || /\.test\.[tj]sx?$/.test(file) || !relative(root, file).startsWith('web/src/ui/')) {
    report = `# hook B ${new Date().toISOString()} saved: ${file || 'unknown'}\nRESULT: skipped (not a web/src/ui source file, or a test file where fixed numbers are expected)\n`;
  } else {
    const found = candidates(addedLines(file));
    report = `# hook B ${new Date().toISOString()} saved: ${relative(root, file)}\nRESULT: ${found.length === 0 ? 'CLEAN' : `${found.length} CANDIDATE(S)`} (added lines only; heuristic, judge each)\n`
      + found.map(c => `  line ${c.n} [${c.name}]: ${c.text}`).join('\n') + (found.length ? '\n' : '');
  }
  writeFileSync(log, report);
  console.log(report.split('\n').slice(0, 2).join(' | '));
}
process.exit(0);
