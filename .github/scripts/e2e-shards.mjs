// Splits the e2e specs into shards of about the same running time, for the
// runs of every spec: on pull requests and main, and at night (journeys.yml).
//
// Playwright's own --shard=i/n splits by the number of tests, in file order.
// Ours vary from a second to a minute each, so its shards came out between
// 0 and 19 minutes. This packs whole spec files instead, by how long each
// took last time (longest first, each into the shard with the least so far),
// and picks the number of shards so each runs about TARGET minutes.
//
//   node e2e-shards.mjs plan <e2e dir> <timings.json> [target minutes] [max shards]
//     → {"count": n, "matrix": [{"shard": 1, "files": "e2e/test/a.spec.ts …", "minutes": 9.8}, …]}
//   node e2e-shards.mjs split <e2e dir> <timings.json> <shards>
//     → the same, in exactly that many shards, and which have no timing yet:
//       {"count": n, "matrix": […], "untimed": [{"file": "e2e/test/new.spec.ts", "shard": 2}, …]}
//   node e2e-shards.mjs same <list.txt> <list.txt>…
//     compares the first list of specs (one a line) with all the others
//     together; exits 1 and says which are missing, extra or there twice
//   node e2e-shards.mjs files <Playwright JSON report> <e2e dir's name>
//     → the spec files in the report, one a line
//   node e2e-shards.mjs timings <merged Playwright JSON report>
//     → {"test/a.spec.ts": <ms>, …}, keyed by the path under the e2e dir
//
// A spec with no timing yet (a new one) counts as NEW_SPEC_MS; the timings
// the nightly writes after each run correct it from then on.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const NEW_SPEC_MS = 60_000;

function specFiles(dir, root = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...specFiles(p, root));
    else if (/\.spec\.[cm]?[jt]sx?$/.test(name)) out.push(relative(root, p).split('\\').join('/'));
  }
  return out.sort();
}

function plan(e2eDir, timingsPath, target = 12, max = 12, exactly = undefined) {
  let timings = {};
  try {
    timings = JSON.parse(readFileSync(timingsPath, 'utf8'));
  } catch {
    /* none yet: every spec counts as new */
  }
  const files = specFiles(e2eDir).map((f) => ({ f, ms: timings[f] ?? NEW_SPEC_MS }));
  const total = files.reduce((a, x) => a + x.ms, 0);
  const count = exactly ?? Math.max(1, Math.min(max, Math.ceil(total / (target * 60_000))));
  const shards = Array.from({ length: count }, () => ({ ms: 0, files: [] }));
  for (const x of [...files].sort((a, b) => b.ms - a.ms || (a.f < b.f ? -1 : 1))) {
    const least = shards.reduce((a, b) => (b.ms < a.ms ? b : a));
    least.ms += x.ms;
    least.files.push(x.f);
  }
  const prefix = relative(join(e2eDir, '..'), e2eDir).split('\\').join('/');
  const untimed = shards.flatMap((s, i) => s.files.filter((f) => timings[f] === undefined).map((f) => ({ file: `${prefix}/${f}`, shard: i + 1 })));
  return {
    count,
    ...(exactly ? { untimed } : {}),
    matrix: shards.map((s, i) => ({
      shard: i + 1,
      // In file order within the shard, as a full run would take them.
      files: s.files.sort().map((f) => `${prefix}/${f}`).join(' '),
      minutes: Math.round(s.ms / 6000) / 10,
    })),
  };
}

/** What is wrong with `parts` as a split of `all` (lines of text), or [] when each is in exactly one of them. */
function differences(all, parts) {
  const seen = new Map();
  for (const f of parts.flat()) seen.set(f, (seen.get(f) ?? 0) + 1);
  const want = new Set(all);
  return [
    ...(want.size === 0 ? ['the list of specs is empty'] : []),
    ...[...want].filter((f) => !seen.has(f)).map((f) => `missing: ${f}`),
    ...[...seen.keys()].filter((f) => !want.has(f)).map((f) => `not in the list: ${f}`),
    ...[...seen].filter(([, n]) => n > 1).map(([f, n]) => `${n} times: ${f}`),
  ];
}

function timingsOf(reportPath) {
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const out = {};
  const sum = (suite) => {
    let ms = 0;
    for (const spec of suite.specs ?? []) for (const t of spec.tests ?? []) for (const r of t.results ?? []) ms += r.duration ?? 0;
    for (const child of suite.suites ?? []) ms += sum(child);
    return ms;
  };
  // A top-level suite is one spec file, even when its tests live in a
  // module it imports (mobileRoutes.ts).
  for (const suite of report.suites ?? []) out[suite.file] = (out[suite.file] ?? 0) + Math.round(sum(suite));
  return out;
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'plan') {
  const [dir, timings, target, max] = args;
  process.stdout.write(JSON.stringify(plan(dir, timings, Number(target) || undefined, Number(max) || undefined)));
} else if (cmd === 'split') {
  const [dir, timings, shards] = args;
  if (!(Number.isInteger(Number(shards)) && Number(shards) > 0)) throw new Error(`not a number of shards: ${shards}`);
  process.stdout.write(JSON.stringify(plan(dir, timings, undefined, undefined, Number(shards))));
} else if (cmd === 'same') {
  const [all, ...parts] = args.map((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean));
  const wrong = differences(all, parts);
  for (const w of wrong) console.log(`::error::${w}`);
  console.log(`${new Set(all).size} specs, ${parts.length} part(s): ${wrong.length ? 'they differ' : 'each spec is in exactly one'}`);
  process.exit(wrong.length ? 1 : 0);
} else if (cmd === 'files') {
  const report = JSON.parse(readFileSync(args[0], 'utf8'));
  process.stdout.write([...new Set((report.suites ?? []).map((s) => `${args[1]}/${s.file}`))].sort().map((f) => `${f}\n`).join(''));
} else if (cmd === 'timings') {
  process.stdout.write(JSON.stringify(timingsOf(args[0]), null, 1) + '\n');
} else {
  console.error('usage: e2e-shards.mjs plan <e2e dir> <timings.json> [target min] [max shards] | split <e2e dir> <timings.json> <shards> | same <list> <list>… | files <report.json> <e2e dir name> | timings <report.json>');
  process.exit(2);
}
