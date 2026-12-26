import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Bundle the TypeScript benchmark, then run it with an exposed collector so retained memory can be measured.
const folder = await mkdtemp(join(tmpdir(), "echoread-bench-"));
try {
  const outfile = join(folder, "bench.mjs");
  await build({ entryPoints: ["test/bench/main.ts"], outfile, bundle: true, format: "esm", platform: "node", target: "node22", logLevel: "warning" });
  const run = spawnSync(process.execPath, ["--expose-gc", outfile, ...process.argv.slice(2)], { stdio: "inherit" });
  process.exitCode = run.status ?? 1;
} finally { await rm(folder, { recursive: true, force: true }); }
