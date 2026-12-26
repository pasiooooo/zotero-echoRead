// SPDX-License-Identifier: AGPL-3.0-only
import { darkPalette } from "./ui";

const base = `
  :root{background:white;color:#121a2a;color-scheme:light dark;overflow-wrap:anywhere;scrollbar-width:thin;overscroll-behavior:contain}
  body{margin:0;padding:6px 2px 8px;display:flow-root;font:14px/1.5 system-ui,sans-serif}
  img,table{max-width:100%}img{height:auto}pre{white-space:pre-wrap}a{color:inherit}
  [role=button],[role=link],summary{cursor:pointer} :focus-visible{outline:2px solid #2368be;outline-offset:1px}
`;
// The original stylesheet supplies the layout and type. These rules replace
// the initial visibility changes normally made by the LDOCE desktop script.
const longman = `
  .lm5ppbody .speaker.fa,.lm5ppbody a.speaker,.lm5ppbody .lm5pp_popup,
  .lm5ppbody .lm5ppMenu_title,.lm5ppbody .lm5ppMenu .bussdictegg,
  .lm5ppbody .BoxHide .BoxPanel,.lm5ppbody .corpus:not(.echo-open),
  .lm5ppbody.Wordfamily_disable .wordfams,.lm5ppbody.Etymology_disable .etym{
    display:none!important}
  .lm5ppbody .lm5ppMenu{display:flex;align-items:center}
  .lm5ppbody .entry_content .dictionary{margin-bottom:0}
  @media(min-width:380px) {
    .lm5ppbody .related_topics,.lm5ppbody .landscape{display:inline}
    .lm5ppbody .portrait{display:none}
    .lm5ppbody .lm5ppMenu .asset_intro{max-width:none;align-self:center;line-height:1.25}
  }
  .lm5ppbody #lm5ppMenu_logo{order:2;margin-left:auto;display:flex;align-items:center;justify-content:flex-end}
  .lm5ppbody #lm5ppMenu_logo #longman_logo{position:static;transform:none;opacity:1}
  .lm5ppbody .corpusegg,.lm5ppbody a.PronCodes[role=button]{cursor:pointer}
  .lm5ppbody a.PronCodes[role=button]:hover{color:#2165a9}
  .lm5ppbody img.ldoce-show-image{cursor:zoom-in}
  .echo-picture{display:grid;place-items:center;position:fixed;z-index:2147483646;inset:0;background:rgba(255,255,255,.96);cursor:zoom-out!important}
  .echo-picture img{width:auto;max-width:98vw;height:auto;max-height:98vh;object-fit:contain;cursor:zoom-out}
  .lm5ppbody .LDOCE5pp_sensefold,.lm5ppbody .LDOCE_switch_lang,.lm5ppbody .HWD:has(.HYP){cursor:pointer}
  .lm5ppbody .corpus.echo-open{display:block!important}
  .lm5ppbody .Sense.echo-folded>:not(.LDOCE5pp_sensefold):not(.SIGNPOST):not(.GRAM){display:none!important}
  .lm5ppbody .lm5ppMenu .corpusegg[aria-expanded=true]{text-decoration:underline}
  .lm5ppbody a[role=link]:hover{text-decoration:underline}
  .lm5ppbody .LDOCE_word_family.echo-open{display:inline!important}
  .lm5ppbody .HWD.echo-open .HYP{display:inline}
  .lm5ppbody .lm5ppBox:not(.BoxHide)>.BoxPanel{display:block}
  .lm5ppbody .cn_txt.echo-short{white-space:nowrap}
  .lm5ppbody .cn_txt.echo-hide,body[data-chinese="off"] .lm5ppbody .cn_txt:not(.echo-show){display:none!important}
  .lm5ppbody .cn_txt.echo-show,body[data-chinese="on"] .lm5ppbody .cn_txt:not(.echo-hide){display:inline!important}
  .lm5ppbody .EXAMPLE .cn_txt.echo-show,body[data-chinese="on"] .lm5ppbody .EXAMPLE .cn_txt:not(.echo-hide){display:block!important}
`;

// The isolated about:blank document gets prefers-color-scheme from its
// embedding iframe. Following the reader (or opting out) therefore needs no
// preference observer, new lookup, DOM replacement or scroll restoration.
const dark = `
  :root { ${darkPalette} }
  :root, :root body { color:var(--l4r-ink)!important; background-color:var(--l4r-field)!important }
  :focus-visible { outline-color:var(--l4r-accent) }
  ::selection { background:#385e89; color:#fff }
  .echo-picture { background:rgba(40,42,46,.97)!important }
`;

// Keep the edition's typography, line breaks, pictures and disclosure
// controls. Badges need a darker fill than links of the same hue.
const longmanDark = `
  .lm5ppbody {
    --entry-blue:#72bcff; --entry-heading:#afc8ff; --entry-note:#b8c9df;
    --entry-red:#ff999d; --entry-green:#93d9b7; --entry-rule:#677e9f;
    color:var(--l4r-ink)!important; background-color:transparent!important
  }
  .lm5ppbody :is(.HWD,.HYPHENATION,.PHRVBHWD,.REFHWD,.RELATEDWD,.HOMOPHONE,.LEVEL,.FREQ,.SYN,.AMEQUIV,.BREQUIV,
    .Crossrefto,.wordfams .rootword,.brefile) { color:var(--entry-blue)!important }
  .lm5ppbody :is(.Thesref,.REFLEX,.heading,.HEADING,.keycollo,.Gramref,.COLLOC.key,.LEXUNIT,.REGISTERLAB,.sensenum,
    .Hint,.LINKWORD,.STRONG,.italic,.infllab,.lm5ppMenu,.related_topics,.foldsign) { color:var(--entry-heading)!important }
  .lm5ppbody :is(.POS,.pos,.lm5pp_POS,.warning,.OPP,.amefile,.spokensectheader,.BADEXA,.BADCOLLO,.CROSS .neutral,
    .EXPL .cross,.EXPL .dont_say) { color:var(--entry-red)!important }
  .lm5ppbody :is(.GEO,.geo,.AC) { color:var(--entry-green)!important }
  .lm5ppbody :is(.neutral,.exaGroup .title,.AMEQUIV>.normal,.BREQUIV>.normal,.Sense.cross_sense .LEXUNIT) { color:var(--l4r-ink)!important }
  .lm5ppbody :is(.EXAMPLE,.COLLEXA,.THESEXA,.exaGroup .exa,.exafile,.PronCodes) { color:#c3c7cf!important }
  .lm5ppbody :is(.EXAMPLE,.Error,.Hint) .cn_txt, .lm5ppbody.Example_blue :is(.EXAMPLE,.exaGroup .exa) { color:var(--entry-note)!important }
  .lm5ppbody :is(.EXAMPLE,.COLLEXA,.THESEXA) { border-left-color:#596b82!important }
  .lm5ppbody :is(.defRef,.wordfams .crossRef) { border-bottom-color:#8794a5!important }
  .lm5ppbody :is(.lm5ppBox,.ThesBox,.ColloBox) { border-color:var(--entry-rule)!important }
  .lm5ppbody :is(.GRAM,.GEO,.geo,.REGISTERLAB,.AC,.lm5pp_POS,.FREQ) { border-color:currentColor!important }
  .lm5ppbody :is(.foldsignbar1,.foldsignbar2) { background-color:#d0d7e5!important }
  .lm5ppbody :is(.topics_container,.Crossref,.Thesref,.ORIGIN .crossRef,.corpus>.exaGroup,.Hint) { background-color:#303a49!important }
  .lm5ppbody :is(.assets_intro,.asset_intro,.SECHEADING,.subheading,.SIGNPOST,.boxheader,.dictentry.bussdict .dictionary_intro,
    .synopp,.sensecorpus,.LDOCEVERSIONLOGO_5) { background-color:#496188!important; border-color:#627fac!important; color:#fff!important }
  .lm5ppbody :is(.LDOCEVERSIONLOGO_new,.OPP .synopp,.ErrorBox .SECHEADING) {
    background-color:#b53144!important; border-color:#da5363!important; color:#fff!important
  }
  .lm5ppbody .Error { background-color:#462e36!important }
  .lm5ppbody #longman_logo :is(g,path) { fill:#a4bae6!important }
  .lm5ppbody :is(a.PronCodes[role=button],a[role=link],.Entry .topic):hover { color:#c7e5ff!important }
  .lm5ppbody .Entry .topic:before { color:var(--entry-blue)!important }
`;

// A dictionary that already defines a night palette should keep its own.
// For fixed light sheets, prevent hard-coded white boxes and dark text from
// obscuring one another. Keep layout, type, decoration and image pixels.
const fallbackDark = `
  :root body * { color:inherit!important; background-color:transparent!important; border-color:var(--l4r-border)!important }
  :root body :is(h1,h2,h3,h4,dt,.headword,.HWD,[role=link],a[role=button]) { color:var(--l4r-accent)!important }
  :root body :is(.pos,.POS) { color:#ff999d!important }
  :root body :is(small,blockquote,figcaption,.example,.pron,.phonetic) { color:var(--l4r-muted)!important }
  :root body mark { color:var(--l4r-ink)!important; background-color:var(--l4r-selected)!important }
`;

export function entryStyles(sheets: string[], isLongman: boolean): string[] {
  const themed = sheets.some(css => /prefers-color-scheme\s*:\s*dark\b|\blight-dark\s*\(/iu.test(css));
  if (!isLongman && themed) {
    // Put neutral defaults before the author's own dark rules.
    return [base, `@media (prefers-color-scheme:dark){:root { ${darkPalette}; color:var(--l4r-ink); background:var(--l4r-field) }}`, ...sheets];
  }
  const adaptation = isLongman ? longmanDark : fallbackDark;
  return [base, ...sheets, ...(isLongman ? [longman] : []),
    `@media (prefers-color-scheme:dark){${dark}${adaptation}}`];
}
