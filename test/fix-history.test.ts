// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

// Each number is the 1-based ordinal within that release's Fixed section.
// A plain example, a skipped test or a comment containing the ID doesn't count.
it("each documented fix and regression scenario has an executable fast-check property", () => {
  const fixes = new Map<string, string>();
  let version = "", ordinal = 0, fixed = false;
  for (const line of readFileSync("CHANGELOG.md", "utf8").split(/\r?\n/u)) {
    if (line.startsWith("## ")) {
      version = /^## \[([\d.]+)\]/u.exec(line)?.[1] ?? "";
      fixed = false; ordinal = 0;
    }
    // Older entries put Fixed at level 3. Bilingual entries nest it under English.
    if (/^#{3,4} /u.test(line)) fixed = /^#{3,4} Fixed$/u.test(line.trim());
    if (version && fixed && line.startsWith("- ")) fixes.set(version + "/" + ++ordinal, line.slice(2));
  }
  const scenarios = "case-translation-resilience case-figure-labels case-target-sentence case-startup case-toolbar-overflow case-toolbar-wrap case-branding case-popup-layout case-paragraph-priority case-model-highlight case-model-commit case-current-gloss case-ctrl-click case-word-timing case-reader-lifecycle case-early-translation case-buffering case-pronunciation case-request-limits case-source-mapping case-streaming case-language-filter";
  const properties = new Map<string, string[]>();
  for (const file of readdirSync("test").filter(name => name.endsWith(".test.ts")).sort()) {
    const source = ts.createSourceFile(file, readFileSync("test/" + file, "utf8"), ts.ScriptTarget.Latest);
    function inspect(node: ts.Node) {
      if (ts.isCallExpression(node) && node.expression.getText(source) === "it" && ts.isStringLiteral(node.arguments[0])) {
        const title = node.arguments[0].text, test = node.arguments[1];
        if (!test || !(ts.isArrowFunction(test) || ts.isFunctionExpression(test))) return;
        function property(child: ts.Node): boolean {
          if (ts.isCallExpression(child) && child.expression.getText(source) === "fc.assert") {
            const generator = child.arguments[0];
            return !!generator && ts.isCallExpression(generator)
              && ["fc.property", "fc.asyncProperty"].includes(generator.expression.getText(source));
          }
          return !ts.isFunctionLike(child) && !!ts.forEachChild(child, part => property(part) || undefined);
        }
        if (!property(test.body)) return;
        const location = file + ":" + (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
        for (const id of title.match(/\b(?:\d+\.\d+\.\d+\/\d+|case-[a-z-]+)\b/gu) ?? []) {
          properties.set(id, [...properties.get(id) ?? [], location]);
        }
      } else ts.forEachChild(node, inspect);
    }
    inspect(source);
  }
  const inventory = [...fixes.keys(), ...scenarios.split(" ")];
  expect(fixes.size).toBeGreaterThanOrEqual(56);
  expect(inventory.filter(id => !properties.has(id))).toEqual([]);
  expect([...properties.keys()].filter(id => id.includes("/") && !fixes.has(id))).toEqual([]);
  mkdirSync("build", { recursive: true });
  const rows = inventory.map(id => ({ id, fix: fixes.get(id), properties: properties.get(id) }));
  writeFileSync("build/fix-coverage.json", JSON.stringify(rows, null, 2) + "\n");
});
