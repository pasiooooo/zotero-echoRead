import { build } from "esbuild";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { readProjectVersion } from "./release.mjs";

const assets = ["manifest.json", "bootstrap.js", "_locales/en/messages.json", "_locales/zh/messages.json",
  "content/icon.svg", "content/preferences.css", "content/preferences.xhtml", "content/preferences.js"];
const notices = ["LICENSE", "THIRD_PARTY.md"];
const digest = data => createHash("sha256").update(data).digest("hex");
const json = data => JSON.stringify(data, null, 2) + "\n";

// Both archive paths and native filenames must reject directory metadata.
export const packageFile = file => !/(?:^|[\\/])\.DS_Store(?:$|[\\/])/u.test(file);

async function projectFile(file) {
  if (!packageFile(file) || !/^[\w./-]+$/u.test(file) || file.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error(`Invalid release path: ${file}`);
  }
  const path = resolve(file);
  if (!(await lstat(path)).isFile() || await realpath(path) !== resolve(await realpath("."), file)) {
    throw new Error(`Expected a regular project file: ${file}`);
  }
  return readFile(path);
}

export async function buildAddon(destination = "build/addon", native = false) {
  for (const name of [...assets, ...notices]) {
    const output = resolve(destination, name);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, await projectFile(notices.includes(name) ? name : "addon/" + name));
  }
  await build({
    entryPoints: [native ? "test/native/entry.ts" : "src/main.ts"],
    outfile: resolve(destination, "content/main.js"),
    bundle: true,
    format: "iife",
    globalName: "Listening4Reading",
    platform: "browser",
    target: "es2022",
    legalComments: "inline"
  });
  return resolve(destination);
}

// Use fixed ZIP headers. Store XPI files without zlib so the feed hash is
// independent of the machine, compression library and checkout timestamps.
function add(zip, name, data, store = false) {
  const entry = zip.addFile(name, data);
  entry.header.made = 0x0314;
  entry.header.time = new Date(2000, 0, 1);
  if (store) entry.header.method = 0;
}

if (process.argv[1] === import.meta.filename) {
  const version = await readProjectVersion();
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  const manifest = JSON.parse(await readFile("addon/manifest.json", "utf8"));
  const { id, update_url, strict_min_version, strict_max_version } = manifest.applications.zotero;
  const repo = pkg.homepage;
  const feed = repo.replace("https://github.com/", "https://raw.githubusercontent.com/") + "/main/updates.json";
  if (id !== "listening4reading@local" || manifest.author !== pkg.author || manifest.homepage_url !== repo
      || pkg.repository.url !== `git+${repo}.git` || update_url !== feed) {
    throw new Error("Check add-on identity, repository and update URL");
  }
  const prefix = `Zotero-EchoRead-${version}`;
  const xpi = prefix + ".xpi", sourceName = prefix + "-source.zip";
  const folder = await buildAddon();
  const zip = new AdmZip();
  for (const name of [...assets, ...notices, "content/main.js"]) {
    add(zip, name, await readFile(resolve(folder, name)), true);
  }
  const bytes = zip.toBuffer();
  const hash = digest(bytes);
  await writeFile("build/" + xpi, bytes);
  const update = {
    version,
    update_link: `${repo}/releases/download/v${version}/${xpi}`,
    update_hash: "sha256:" + hash,
    applications: { zotero: { strict_min_version, strict_max_version } }
  };
  await writeFile("updates.json", json({ addons: { [id]: { updates: [update] } } }));

  // Never recurse through a working directory. The reviewed list also works
  // in a source ZIP without access to Git or any developer's local files.
  const source = new AdmZip();
  const files = (await readFile("scripts/source-files.txt", "utf8")).trim().split(/\r?\n/u);
  for (const name of files) add(source, name, await projectFile(name));
  const sources = source.toBuffer();
  await writeFile("build/" + sourceName, sources);
  await writeFile("build/SHA256SUMS.txt", `${hash}  ${xpi}\n${digest(sources)}  ${sourceName}\n`);
  console.log(`Built ${xpi}, ${sourceName}, SHA256SUMS.txt and updates.json`);
}
