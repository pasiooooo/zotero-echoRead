import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export async function readProjectVersion(root = process.cwd()) {
  const [pkg, manifest, lock] = await Promise.all(
    ["package.json", "addon/manifest.json", "package-lock.json"].map(async (file) =>
      JSON.parse(await readFile(resolve(root, file), "utf8")))
  );
  if (typeof pkg.version !== "string" || pkg.version.trim() !== pkg.version || !semver.test(pkg.version)) throw new Error("Invalid package version");
  for (const [label, version] of [
    ["addon/manifest.json", manifest.version],
    ["package-lock.json", lock.version],
    ["lockfile root package", lock.packages?.[""]?.version]
  ]) {
    if (version !== pkg.version) throw new Error(`Version mismatch: ${label} must match package.json (${pkg.version})`);
  }
  return pkg.version;
}

export function extractChangelog(text, version) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const headings = [];
  let fence;
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    const heading = /^ {0,3}##[ \t]+(.*)$/.exec(line);
    if (heading) headings.push({ index, version: /^\[([^\]]+)\](?:\s|$)/.exec(heading[1])?.[1] });
  }
  const matches = headings.filter((heading) => heading.version === version);
  if (matches.length !== 1) throw new Error(`CHANGELOG.md must contain exactly one ## [${version}] section`);
  const start = matches[0].index;
  const end = headings.find((heading) => heading.index > start)?.index ?? lines.length;
  const notes = lines.slice(start + 1, end).join("\n").trim();
  const content = notes.replace(/<!--[\s\S]*?-->/g, "").split("\n").filter((line) =>
    line.trim() && !/^\s*#{1,6}(?:\s|$)/.test(line) && !/^\s*\[[^\]]+\]:/.test(line)
  );
  if (!content.length) throw new Error(`CHANGELOG.md section [${version}] has no release notes`);
  return `${notes}\n`;
}

export async function prepareRelease(tag, root = process.cwd()) {
  const version = typeof tag === "string" && tag.startsWith("v") ? tag.slice(1) : "";
  const match = semver.exec(version);
  if (!match || match[0] !== version) throw new Error("Expected a version tag such as v0.1.0 or v1.0.0-rc.1");
  if (await readProjectVersion(root) !== version) throw new Error("Tag version does not match project versions");
  const notes = extractChangelog(await readFile(resolve(root, "CHANGELOG.md"), "utf8"), version);
  const metadata = { tag, version, prerelease: match[1] === "0" || Boolean(match[4]) };
  await mkdir(resolve(root, "build"), { recursive: true });
  await writeFile(resolve(root, "build/release-notes.md"), notes);
  await writeFile(resolve(root, "build/release-metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`);
  return metadata;
}

if (process.argv[1] === import.meta.filename) {
  try {
    const metadata = await prepareRelease(process.argv[2]);
    console.log(`Prepared ${metadata.tag}${metadata.prerelease ? " (prerelease)" : ""} from CHANGELOG.md`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
