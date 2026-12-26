import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = resolve("scripts/release.mjs");
const changelog = `# Changelog

## [Unreleased]
- Not released yet.

## [0.1.0] - 2026-11-02
### Added
- Sentence-centered listening.

### Known Limitations
- Live paid APIs remain unverified.

## [0.0.1] - 2026-11-01
- Older notes.
`;

describe("tagged release contract", () => {
  let root: string;

  function versions(version = "0.1.0") {
    writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
    writeFileSync(join(root, "addon/manifest.json"), JSON.stringify({ version }));
    writeFileSync(join(root, "package-lock.json"), JSON.stringify({ version, packages: { "": { version } } }));
  }

  function run(tag = "v0.1.0") {
    return spawnSync(process.execPath, [script, tag], { cwd: root, encoding: "utf8" });
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "listening4reading-release-"));
    mkdirSync(join(root, "addon"));
    versions();
    writeFileSync(join(root, "CHANGELOG.md"), changelog);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("uses only the exact version's curated notes, not Unreleased or older versions", () => {
    expect(run().status).toBe(0);
    const notes = readFileSync(join(root, "build/release-notes.md"), "utf8");
    expect(notes).toBe("### Added\n- Sentence-centered listening.\n\n### Known Limitations\n- Live paid APIs remain unverified.\n");
    expect(JSON.parse(readFileSync(join(root, "build/release-metadata.json"), "utf8"))).toEqual({
      tag: "v0.1.0", version: "0.1.0", prerelease: true
    });
  });

  it("accepts CRLF changelogs", () => {
    writeFileSync(join(root, "CHANGELOG.md"), changelog.replace(/\n/g, "\r\n"));
    expect(run().status).toBe(0);
    expect(readFileSync(join(root, "build/release-notes.md"), "utf8")).not.toContain("\r");
  });

  it("does not interpret headings inside fenced code as version boundaries", () => {
    writeFileSync(join(root, "CHANGELOG.md"), changelog.replace("- Sentence-centered listening.", "- Sentence-centered listening.\n```md\n## [0.1.0]\nexample\n```"));
    expect(run().status).toBe(0);
    expect(readFileSync(join(root, "build/release-notes.md"), "utf8")).toContain("## [0.1.0]\nexample");
  });

  it.each(["0.1.0", "v01.1.0", "v0.1", "v0.1.0-01", "v0.1.0;echo bad", "v0.1.0\nextra", "v0.1.0\n"])("rejects malformed tag %j", (tag) => {
    expect(run(tag).status).not.toBe(0);
  });

  it.each(["package.json", "addon/manifest.json", "package-lock.json", "lockfile root package"])("rejects mismatched %s", (file) => {
    if (file === "lockfile root package") {
      writeFileSync(join(root, "package-lock.json"), JSON.stringify({ version: "0.1.0", packages: { "": { version: "0.2.0" } } }));
    } else {
      writeFileSync(join(root, file), JSON.stringify({ version: "0.2.0" }));
    }
    expect(run().status).not.toBe(0);
  });

  it("rejects a valid tag that disagrees with project versions", () => {
    expect(run("v0.2.0").status).not.toBe(0);
  });

  it.each([
    "## [Unreleased]\n- Nothing released.\n",
    "## [0.1.0]\n\n## [0.0.1]\n- Older notes.\n",
    "## [0.1.0]\n### Added\n<!-- Pending -->\n",
    "## [0.1.0]\n- First.\n## [0.1.0]\n- Duplicate.\n"
  ])("rejects missing, empty or duplicate release sections", (text) => {
    writeFileSync(join(root, "CHANGELOG.md"), text);
    expect(run().status).not.toBe(0);
  });

  it.each([["1.0.0", false], ["1.2.3", false], ["1.2.3-rc.1", true]])("marks %s appropriately", (version, prerelease) => {
    versions(String(version));
    writeFileSync(join(root, "CHANGELOG.md"), changelog.replace("[0.1.0]", `[${version}]`));
    expect(run(`v${version}`).status).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "build/release-metadata.json"), "utf8")).prerelease).toBe(prerelease);
  });
});
