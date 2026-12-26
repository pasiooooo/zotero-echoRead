// SPDX-License-Identifier: AGPL-3.0-only
import type { SentenceRef, TokenRef } from "./types";

import * as wn from "./wordnet-phrases";

// Pre-group high-confidence expressions when a provider tends to give one
// meaning per key. Only matched source spans travel to the provider. No
// translations or dictionary content are embedded in the expression list.
const expressions = [
  // Academic prose and logical connectives.
  "as a result of", "as a result", "as well as", "as opposed to", "as long as",
  "in terms of", "in contrast to", "in contrast", "in addition to", "in addition",
  "in order to", "in accordance with", "in response to", "in the absence of",
  "in spite of", "in particular", "in other words", "in the long run", "in turn",
  "on the other hand", "on the basis of", "with respect to", "with regard to",
  "at least", "at most", "for example", "for instance", "for the sake of",
  "by means of", "rather than", "such as", "due to", "because of", "according to",
  "prior to", "regardless of", "consistent with", "compared with", "compared to",
  "take into account", "take place", "give rise to", "lead to", "result in",
  "result from", "depend on", "rely on", "account for", "make use of",
  "as a function of", "as a consequence of", "on average", "in situ", "in vitro", "in vivo",
  "by contrast", "in the presence of", "in the case of", "in relation to", "as a whole",
  "in light of", "a range of", "a number of", "in general", "in fact",
  "as far as", "on the order of", "order of magnitude", "in agreement with",
  "by contrast with", "in comparison with", "pay attention to", "play a role in",
  // Terms often broken into misleading literal word meanings.
  "standard deviation", "standard error", "confidence interval", "probability density",
  "time series", "sample size", "linear regression", "null hypothesis", "error bar",
  "boundary condition", "initial condition", "finite element method", "finite element",
  "machine learning", "deep learning", "neural network", "artificial intelligence",
  "data set", "source code", "real time", "case study", "field of view",
  "pore pressure", "pore fluid pressure", "shear stress", "effective stress",
  "stress intensity factor", "fault plane", "fault zone", "slip rate",
  "seismic wave", "seismic activity", "induced seismicity", "hydraulic fracturing",
  "ground motion", "earthquake magnitude", "plate tectonics", "wave velocity",
  "sea level", "climate change", "greenhouse gas", "mass flow rate", "heat transfer",
  "flow rate", "speed of light", "speed of sound", "magnetic field", "electric field",
  "carbon dioxide", "carbon monoxide", "sulfur dioxide", "nitrogen dioxide",
  "sodium chloride", "water vapor", "room temperature", "boiling point", "half life",
  "cell membrane", "gene expression", "immune system", "amino acid", "blood pressure",
  "electron microscope", "electron microscopy", "scanning electron microscope",
  "scanning electron microscopy", "transmission electron microscope", "transmission electron microscopy",
  "optical microscope", "signal to noise ratio", "signal processing", "time domain", "frequency domain",
  "boundary layer", "free surface", "surface area", "cross section", "power law", "power spectrum",
  "random variable", "root mean square", "least squares", "mean square error", "phase transition",
  "heat capacity", "thermal conductivity", "thermal expansion", "partial differential equation",
  "ordinary differential equation", "wave equation", "wave number", "angular velocity", "mass balance",
  "water level", "fluid flow", "ground water", "hydraulic conductivity", "numerical simulation",
  "normal stress", "differential stress", "stress drop", "stress field", "shear wave", "elastic modulus",
  "strike slip", "fault slip", "friction coefficient", "frictional strength", "seismic moment",
  "moment magnitude", "focal mechanism", "source region", "plate boundary", "subduction zone",
  "pressure diffusion", "pore pressure diffusion", "injection rate", "injection well", "slip velocity",
  "rate and state friction", "rate and state", "friction law", "constitutive law", "strain rate",
  "failure criterion", "stress transfer", "coulomb stress", "coulomb stress change",
  "a wide range of", "a large number of", "a series of", "as a rule",
  "as a matter of fact", "by virtue of", "by way of", "in keeping with", "apart from",
  "in view of", "in the light of", "in the context of", "in the vicinity of", "in line with",
  "in the form of", "in the event of", "in preparation for", "on behalf of", "on account of",
  "as a means of", "as shown in", "as indicated by", "be attributed to", "attributed to",
  "associated with", "at the expense of", "along with", "in part", "to some extent",
  "to a lesser extent", "to a great extent", "to the extent that", "as well", "take into consideration",
  "bring into focus", "give way to", "shed light on", "keep track of", "make it possible to",
  "in contrast with", "in conjunction with", "inferred from", "subject to",
  "rise above", "in the course of", "over the course of", "in excess of", "on the one hand",
  "in front of", "on the contrary", "in place of",
  "with the exception of", "with the aid of",
  "statistically significant", "statistical significance", "relative to", "a variety of",
  "finite element analysis", "finite difference method",
  "governing equation", "initial value problem",
  "machine learning model", "training data", "state of the art", "large language model",
  "sensitivity analysis", "stress concentration", "stress distribution",
  "material property", "fluid injection", "fluid pressure",
  "volumetric strain", "slip deficit", "earthquake swarm", "fault reactivation", "fault gouge",
  "fracture toughness", "fluid diffusion", "induced earthquake", "background seismicity",
  "surface deformation", "ground shaking", "stress tensor", "hydraulic diffusivity",
  "fault rupture", "seismic moment release", "focal depth", "stress state", "strain energy",
  "earthquake sequence", "rupture velocity", "fracture network", "earthquake catalog",
  "fracture aperture", "hydraulic aperture", "fracture permeability", "fracture propagation",
  "particle image velocimetry", "digital image correlation", "finite volume method", "boundary element method",
  "moment tensor", "stress inversion", "stress shadow", "stress perturbation", "shear displacement",
  "pressure gradient", "pressure transient", "flow velocity", "hydraulic gradient", "hydraulic head",
  "seismic hazard", "seismic risk", "seismic source", "seismic network", "seismic event", "earthquake rupture",
  "fault geometry", "fault surface", "fault segment", "fault rock", "rupture area", "fault strength",
  "aftershock sequence", "main shock", "shear failure", "return period", "recurrence interval",
  "static stress change", "dynamic triggering", "shear modulus", "fracture energy", "energy release rate",
  "injection pressure", "fluid extraction", "maximum magnitude", "magnitude of completeness",
  "stress corrosion", "effective permeability", "intrinsic permeability", "porous medium", "pore space",
  "pore volume", "frictional sliding", "frictional instability", "relative permeability", "rock mass",
  "frequency distribution", "sampling frequency", "sample size", "confidence level", "control group",
  "mean absolute error", "root mean square error", "probability density function", "time series analysis",
  // Adjacent verb particles only. Never jump across an intervening object.
  "break down", "bring about", "call off", "carry out", "come up with", "cut off",
  "deal with", "figure out", "fill in", "find out", "follow up", "get rid of",
  "give up", "go through", "hold on", "keep up with", "leave out", "look after",
  "look for", "look into", "look up", "make up", "move on", "pick up", "point out",
  "put off", "put together", "rule out", "run out of", "set up", "show up",
  "shut down", "sort out", "speed up", "slow down", "take off", "take over",
  "switch off", "switch on", "bring up", "bring down", "carry on", "come across", "come from",
  "draw on", "end up", "fall apart", "fill out", "get back", "give off",
  "keep in mind", "lay out", "look forward to", "look at", "point to", "put forward",
  "put up with", "run into", "set out", "sum up", "take away", "take part in", "take advantage of",
  "turn down", "turn off", "turn on", "turn out", "wake up", "work out", "write down"
];
const inflections: Record<string, string> = {
  took: "take", taken: "take", gave: "give", given: "give", brought: "bring", came: "come",
  broke: "break", broken: "break", cut: "cut", dealt: "deal", found: "find", got: "get",
  went: "go", gone: "go", held: "hold", kept: "keep", led: "lead", left: "leave", made: "make",
  ran: "run", shown: "show", woke: "wake", woken: "wake", wrote: "write", written: "write",
  rose: "rise", risen: "rise", paid: "pay", fell: "fall", fallen: "fall", drew: "draw", drawn: "draw", laid: "lay",
  summed: "sum", summing: "sum", carried: "carry", carries: "carry", relied: "rely", relies: "rely", putting: "put",
  getting: "get", running: "run", setting: "set", shutting: "shut", cutting: "cut"
};
const verbs = new Set("rise shed switch sum draw end fall lay pay play take give lead result depend rely account make break bring call carry come cut deal figure fill find follow get go hold keep leave look move pick point put rule run set show shut sort speed slow turn wake work write".split(" "));
const forms = new Map(Object.entries(inflections));
for (const verb of verbs) {
  forms.set(verb + (/(?:ch|sh|o)$/u.test(verb) ? "es" : "s"), verb);
  forms.set(verb + (verb.endsWith("e") ? "d" : "ed"), verb);
  forms.set(verb.replace(/e$/u, "") + "ing", verb);
}


// Optional terms are an input-side grouping preference only. Never append
// the user's term list to a prompt or apply it to unrelated source material.
export const normalizeTerm = (text: string) => text.trim().toLowerCase().replace(/[\s‐‑-]+/gu, " ").replace(/[’‘]/gu, "'");
export function preferredPhrases(values?: string[]): string[] {
  if (!Array.isArray(values)) return [];
  const valid = values.filter(value => typeof value === "string" && value.length <= 96).map(normalizeTerm)
    .filter(value => /^[\p{L}\p{N}']+(?: [\p{L}\p{N}']+){1,7}$/u.test(value));
  return [...new Set(valid)].slice(0, 64);
}

// Delay allocation until phrase mode is first used. Inflect only the verb
// head or final noun of a known unit. Never invent translations from a list.
function makeLexicon() {
  const split = (text: string) => text.split("\n");
  const exceptions = (text: string) => {
    const result = new Map<string, string[]>();
    for (const row of split(text)) {
      const [variant, base] = row.split(" ");
      result.set(variant, [...(result.get(variant) || []), base]);
    }
    return result;
  };
  const actions = new Set(split(wn.verb)), objects = new Set(split(wn.noun));
  for (const entry of expressions) (verbs.has(entry.split(" ")[0]) ? actions : objects).add(entry);
  return { actions, objects, other: new Set([...split(wn.adj), ...split(wn.adv)]),
    verbForms: exceptions(wn.verbForms), nounForms: exceptions(wn.nounForms) };
}
let lexicon: ReturnType<typeof makeLexicon> | undefined;

function bases(word: string, actions: boolean, exceptions: Map<string, string[]>): string[] {
  const found = new Set(exceptions.get(word));
  if (actions && forms.has(word)) found.add(forms.get(word)!);
  if (/ies$/u.test(word)) found.add(word.slice(0, -3) + "y");
  if (/(?:sh|ch|[osxz])es$/u.test(word)) found.add(word.slice(0, -2));
  if (/[^s]s$/u.test(word)) found.add(word.slice(0, -1));
  if (actions && /(?:ing|ed)$/u.test(word)) {
    const stem = word.replace(/(?:ing|ed)$/u, "");
    found.add(stem); found.add(stem + "e");
    if (/(.)\1$/u.test(stem)) found.add(stem.slice(0, -1));
    if (word.endsWith("ied")) found.add(stem.slice(0, -1) + "y");
  }
  return [...found];
}

// Recognize locally defined terms even with a translation-only provider.
// Only a complete initialism match counts, never a generic noun chunk.
// Keep this inside one paragraph. Never store or send the resulting list.
function definedTerms(sentence: SentenceRef) {
  const terms = new Set<string>();
  const paragraph = sentence.paragraphText || sentence.text;
  if (!paragraph.includes("(") && !paragraph.includes("（")) return terms;
  const start = Math.max(0, sentence.paragraphStart - 1800);
  const text = paragraph.slice(start, start + Math.min(sentence.text.length, 5000) + 3600);
  const filler = new Set(["of", "the", "and", "for", "in", "with", "to", "a", "an"]);
  const initials = (words: string[]) => words.filter(w => !filler.has(w)).map(w => w[0]).join("").toUpperCase();
  for (const match of text.matchAll(/[（(]\s*([A-Z]{3,8})s?\s*[)）]/gu)) {
    const left = text.slice(Math.max(0, match.index - 144), match.index).trimEnd().split(/[^a-zA-Z\s‐‑-]/u).at(-1)!;
    const words = normalizeTerm(left).split(" ").slice(-8);
    for (let i = words.length - 1; i >= 0; i--) {
      const part = words.slice(i);
      if (!words[i] || filler.has(words[i])) continue;
      if (initials(part) === match[1]) { terms.add(part.join(" ")); break; }
    }
  }
  for (const match of text.matchAll(/\b([A-Z]{3,8})s?\s*[（(]([a-zA-Z\s‐‑-]{5,120})[)）]/gu)) {
    const phrase = normalizeTerm(match[2]), words = phrase.split(" ");
    if (words.length <= 8 && initials(words) === match[1]) terms.add(phrase);
  }
  return terms;
}

function groupedLengths(sentence: SentenceRef, preferred?: string[], allowWhole = false): number[] {
  const { text, tokens } = sentence;
  const words = tokens.map(t => normalizeTerm(t.text));
  const extra = new Set(preferredPhrases(preferred)), defined = definedTerms(sentence);
  const dict = lexicon ??= makeLexicon();
  const lengths: number[] = [];
  // Match a custom expression before any overlapping built-in expression,
  // even when its first word comes later. A comma can end a shorter match.
  const custom: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    let end = i + 1;
    while (end < tokens.length && end - i < 8 &&
      /^[\s‐‑-]+$/u.test(text.slice(tokens[end - 1].end, tokens[end].start))) end++;
    lengths[i] = allowWhole ? end - i : Math.min(end - i, tokens.length - 1);
    if (extra.size) {
      for (let n = lengths[i]; n >= 2; n--) {
        if (extra.has(words.slice(i, i + n).join(" "))) { custom[i] = n; break; }
      }
    }
  }
  const plurals = new Map<string, string[]>();
  for (let i = 0; i < tokens.length; i++) {
    if (custom[i]) { lengths[i] = custom[i]; continue; }
    let limit = Math.min(defined.size ? 8 : 6, lengths[i]);
    for (let n = 1; n < limit; n++) if (custom[i + n]) { limit = n; break; }
    lengths[i] = 1;
    if (limit < 2) continue;
    const verbs = bases(words[i], true, dict.verbForms);
    for (let n = limit; n >= 2; n--) {
      const part = words.slice(i, i + n), phrase = part.join(" ");
      if (defined.has(phrase) || dict.actions.has(phrase) || dict.objects.has(phrase) || dict.other.has(phrase)) { lengths[i] = n; break; }
      const rest = phrase.slice(part[0].length);
      if (verbs.some(lemma => dict.actions.has(lemma + rest))) { lengths[i] = n; break; }
      const last = part[n - 1], prefix = phrase.slice(0, -last.length);
      if (!plurals.has(last)) plurals.set(last, bases(last, false, dict.nounForms));
      if (plurals.get(last)!.some(lemma => dict.objects.has(prefix + lemma))) { lengths[i] = n; break; }
    }
  }
  return lengths;
}

export function glossUnits(sentence: SentenceRef, phrases: boolean, preferred?: string[], allowWhole = false): { token: TokenRef; ids: string[] }[] {
  const { text, tokens } = sentence;
  const lengths = phrases && tokens.length > (allowWhole ? 1 : 2) ? groupedLengths(sentence, preferred, allowWhole) : [];
  const units = [];
  for (let i = 0; i < tokens.length;) {
    const first = tokens[i], length = lengths[i] || 1;
    const end = tokens[i + length - 1].end;
    const token = length === 1 ? first : { ...first, text: text.slice(first.start, end), end };
    units.push({ token, ids: tokens.slice(i, i + length).map(t => t.id) });
    i += length;
  }
  return units;
}

// Anchor meanings to the source itself. A dropped article must never shift
// every following meaning by one position. Suffix only exact repeats.
export function phraseKeys(tokens: TokenRef[]): string[] {
  const counts = new Map<string, number>(), seen = new Map<string, number>();
  for (const { text } of tokens) counts.set(text, (counts.get(text) ?? 0) + 1);
  return tokens.map(({ text }) => {
    const n = (seen.get(text) ?? 0) + 1; seen.set(text, n);
    return counts.get(text)! === 1 ? text : text + "#" + n;
  });
}
const normalizeKey = (value: string) => value.trim().replace(/\s+/gu, " ").replace(/[’‘]/gu, "'");

/** Index exact spans and their unambiguous case-insensitive forms. Reusing
 * the index across streamed fragments keeps processing linear in text size. */
export function phraseIndex(sentence: SentenceRef) {
  const { tokens } = sentence, keys = phraseKeys(tokens);
  type Span = [number, number];
  const exact = new Map<string, Span | null>(), folded = new Map<string, Span | null>();
  const add = (map: Map<string, Span | null>, key: string, span: Span) => {
    const known = map.get(key);
    if (known === undefined) map.set(key, span);
    else if (known && (known[0] !== span[0] || known[1] !== span[1])) map.set(key, null);
  };
  for (let i = 0; i < tokens.length; i++) {
    let key = "", literal = "";
    for (let j = i; j < tokens.length && j < i + 8; j++) {
      if (j > i && !/^\s+$/u.test(sentence.text.slice(tokens[j - 1].end, tokens[j].start))) break;
      key += (j > i ? " " : "") + normalizeKey(keys[j]);
      if (key.length > 256) break;
      literal += (j > i ? " " : "") + normalizeKey(tokens[j].text);
      for (const name of key === literal ? [key] : [key, literal]) {
        add(exact, name, [i, j]); add(folded, name.toLowerCase(), [i, j]);
      }
    }
  }
  return (value: string) => {
    if (value.length > 256) return;
    const key = normalizeKey(value), span = exact.has(key) ? exact.get(key) : folded.get(key.toLowerCase());
    if (span) return tokens.slice(span[0], span[1] + 1).map(t => t.id);
  };
}
