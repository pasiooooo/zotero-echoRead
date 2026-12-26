// SPDX-License-Identifier: AGPL-3.0-only
import { nounForms, verbForms } from "./wordnet-phrases";

// Reuse the inflections bundled with the phrase list. Its noun exceptions
// cover phrase endings only, so supply common missing plurals separately.
const otherForms = [
  "children child", "men man", "women woman", "mice mouse", "geese goose", "teeth tooth", "oxen ox",
  "lice louse", "people person", "leaves leaf", "lives life", "knives knife", "wolves wolf", "halves half",
  "lying lie", "tying tie", "dying die", "using use", "used use", "analyses analysis",
  "phenomena phenomenon", "criteria criterion", "hypotheses hypothesis", "theses thesis", "crises crisis",
  "better good", "best good", "worse bad", "worst bad", "more much", "most much", "further far", "furthest far"
];
const irregular = new Map<string, string[]>();
for (const row of [...otherForms, ...nounForms.split("\n"), ...verbForms.split("\n")]) {
  const [form, base] = row.split(" ");
  irregular.set(form, [...(irregular.get(form) ?? []), base]);
}

// Generate a few complete, bounded lookup keys, never paths. An MDX redirect
// can confirm ambiguous endings ("larger" vs "teacher"), but cannot authorize
// an arbitrary related headword. Never strip more than one suffix at a time.
export function recordingForms(word: string, linked?: string): string[] {
  if (!/^[a-z]+(?:[-'’‘][a-z]+)*$/iu.test(word) || /^[A-Z]{2,}s?$/u.test(word)) return [];
  const lower = word.toLowerCase().replace(/[’‘]/gu, "'");
  const found = new Set(irregular.get(lower));
  if (found.size && (!linked || found.has(linked))) return linked && found.has(linked) ? [linked] : [...found];
  if (/^(?:during|thing|something|nothing|everything|anything|morning|evening|spring|string|king|wing|ring|sing|bring|red|bed|hundred|need|speed|seed|feed|indeed|yes|his|its|hers|ours|theirs|as|has|was|sometimes|towards|otherwise)$/u.test(lower)) return [];
  const stem = (length: number) => lower.slice(0, -length);
  const add = (s: string) => { if (s.length >= 2 && s !== lower) found.add(s); };
  if (lower.endsWith("'s")) add(stem(2));
  else if (lower.endsWith("s") && !/(?:ss|us|is|ous|ness|news|series|species|physics|means|always|perhaps|this|thus)$/u.test(lower)) {
    if (lower.endsWith("ies") && lower.length > 4) add(stem(3) + "y");
    if (/(?:sh|ch|ss|[oxz])es$/u.test(lower)) add(stem(2));
    add(stem(1));
    if (lower.endsWith("ses")) add(stem(2));
  } else if (/(?:ing|ed|er|est)$/u.test(lower)) {
    const ending = lower.match(/(?:ing|ed|er|est)$/u)![0];
    const root = stem(ending.length);
    if (root.length < 3 && !/^(?:do|go|be|di|li|ti|ag|us|ow|dy|ly|ty|se|ad|ey|id)$/u.test(root)) return [];
    const comparison = ending === "er" || ending === "est";
    if (/[^aeiou]i$/u.test(root) && root.length >= 3) add(root.slice(0, -1) + "y");
    if (root.length > 3 && /([bdgkmnprtz])\1$/u.test(root)) add(root.slice(0, -1));
    if (/^(?:model|travel|cancel|label|control)l$/u.test(root)) add(root.slice(0, -1));
    if (!comparison || linked || /^(?:big|bright|cheap|clean|clear|close?|cold|cool|dark|deep|easy|fast|fine?|great|hard|high|larg|late?|light|long|low|new|old|quick|rare?|short|slow|small|strong|tall|warm|weak|wid|young)$/u.test(root)) {
      if (/[^aeiou][aeiou][bcdfgklmnprstvz]$/u.test(root)) add(root + "e");
      if (root.length > 2 || /^(?:go|do|be)$/u.test(root)) add(root);
      if (!root.endsWith("e") && !/([a-z])\1$/u.test(root)) add(root + "e");
    }
  } else if (lower.endsWith("ly") && lower.length > 5 && !/(?:family|supply|likely|lovely|friendly|lonely)$/u.test(lower)) {
    if (lower.endsWith("ily")) add(stem(3) + "y");
    if (lower.endsWith("ically")) add(stem(4));
    add(stem(2));
  }
  const candidates = [...found].filter(s => /^[a-z]+(?:[-'][a-z]+)*$/u.test(s));
  // Prefer the local dictionary's interpretation over spelling heuristics.
  if (linked && candidates.includes(linked)) return [linked];
  return candidates.slice(0, 3);
}
