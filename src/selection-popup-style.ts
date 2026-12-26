// SPDX-License-Identifier: AGPL-3.0-only
export const SELECTION_POPUP_STYLE = `
.l4r-selection-root{z-index:10020;font-family:system-ui,sans-serif}
.l4r-selection-popup,.l4r-selection-popup *{user-select:text!important;-moz-user-select:text!important}
.l4r-selection-popup button,.l4r-selection-popup svg{user-select:none!important;-moz-user-select:none!important}
.l4r-selection-popup{position:fixed;box-sizing:border-box;width:488px;min-width:0;max-width:min(560px,calc(100vw - 24px));max-height:65vh;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;pointer-events:auto;background:var(--l4r-field);color:var(--l4r-ink);border:1px solid var(--l4r-border);border-radius:6px;box-shadow:0 4px 16px #0002;padding:10px 12px;font-size:12px;line-height:1.4;overflow-wrap:anywhere;text-align:start}
.l4r-selection-popup[data-kind=word]{width:196px;max-width:calc(100vw - 24px);padding:7px 10px}
.l4r-selection-popup[data-kind=word]:not([data-wide]):has(.l4r-selection-speech-button){width:232px}
.l4r-selection-popup header{display:flex;flex-wrap:wrap;align-items:center;gap:5px;font-size:11px;color:var(--l4r-muted);margin-bottom:4px;min-height:22px}
.l4r-selection-popup header>span:first-child{flex:1 1 auto;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.l4r-selection-popup:not([data-kind=word]) header>span:first-child{display:none}
.l4r-selection-actions{display:flex;flex-wrap:wrap;max-width:100%;align-items:center;gap:1px;margin-inline-start:auto;flex:none}
.l4r-selection-popup button{font:inherit;color:var(--l4r-ink);border:1px solid var(--l4r-border);border-radius:4px;background:transparent;cursor:pointer;padding:2px 7px}
.l4r-selection-popup button:hover{background:var(--l4r-selected)}
.l4r-selection-popup button:focus-visible{outline:2px solid var(--l4r-accent);outline-offset:2px}
.l4r-selection-popup .l4r-icon-button{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:3px;border-color:transparent;flex:none}
.l4r-selection-source{color:var(--l4r-muted);font-size:12px;max-height:4.2em;overflow:auto;white-space:pre-wrap;margin:0 14px 6px 0}
.l4r-selection-analysis{padding-right:0}
.l4r-selection-analysis:empty{display:none}
/* The source line and the pending message together reserve one role, text and meaning row. */
.l4r-selection-analysis[aria-busy=true]:not(:empty){min-height:2.15em}
.l4r-selection-translation{white-space:pre-wrap;font-size:13px;line-height:1.55;border-top:1px solid var(--l4r-rule);margin-top:8px;padding-top:7px}
.l4r-selection-popup[data-kind=word] .l4r-selection-translation{border:0;margin-top:3px;padding:0;font-size:13px}
.l4r-selection-diagnostic{margin-top:6px;color:var(--l4r-muted);font-size:11px}
.l4r-selection-diagnostic summary{cursor:pointer}
.l4r-selection-diagnostic pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto;margin:5px 0 0;font:11px/1.4 monospace}
.l4r-analysis-blocks{display:flex;flex-wrap:wrap;gap:5px 3px;align-items:flex-start}
.l4r-analysis-block{display:inline-flex;flex-direction:column;align-items:flex-start;max-width:100%;min-width:0;box-sizing:border-box;border:0;padding:0;background:transparent;text-align:start;line-height:1.35}
.l4r-analysis-role{font-size:11px;min-height:1.35em;color:var(--l4r-muted);font-weight:400;padding:0 2px}
.l4r-analysis-text{font-size:12px;white-space:pre-wrap;border-radius:2px;padding:0 2px;background:var(--l4r-role-fill,rgba(153,153,153,.14));color:var(--l4r-ink)}
.l4r-analysis-meaning{font-size:11px;line-height:1.4;color:var(--l4r-muted);padding:2px 2px 0;max-width:100%}
.l4r-analysis-block[data-tone=paragraph]{--l4r-role-lightness:35%;--l4r-role-color:hsl(var(--l4r-role-hue) 52% var(--l4r-role-lightness));--l4r-role-fill:color-mix(in srgb,var(--l4r-role-color) 16%,transparent)}
.l4r-analysis-annotation{font-size:11px;line-height:1.4;color:var(--l4r-muted);padding:2px 2px 0;max-width:100%}
.l4r-analysis-prefix{font-weight:650;color:var(--l4r-role-color,var(--l4r-muted))}
.l4r-analysis-annotation .l4r-analysis-meaning{font-size:inherit;line-height:inherit;padding:0}
@media(prefers-color-scheme:dark){.l4r-analysis-block[data-tone=paragraph]{--l4r-role-lightness:75%}}
.l4r-analysis-block[data-tone=subject]{--l4r-role-fill:rgba(74,140,247,.14)}
.l4r-analysis-block[data-tone=predicate]{--l4r-role-fill:rgba(95,178,54,.16)}
.l4r-analysis-block[data-tone=object]{--l4r-role-fill:rgba(241,152,55,.16)}
.l4r-analysis-block[data-tone=modifier]{--l4r-role-fill:rgba(166,110,238,.14)}
.l4r-analysis-block[data-tone=complement]{--l4r-role-fill:rgba(230,86,238,.14)}
.l4r-analysis-block[data-tone=apposition]{--l4r-role-fill:rgba(68,26,225,.12)}
.l4r-analysis-block[data-tone=punctuation] .l4r-analysis-text{background:transparent;padding:0}
.l4r-analysis-block[data-tone=punctuation] .l4r-analysis-role{visibility:hidden;padding:0}
.l4r-analysis-clause{display:inline-flex;flex-direction:column;gap:5px;max-width:100%;min-width:0;border-inline-start:2px solid var(--l4r-rule);padding-inline-start:6px}
.l4r-analysis-clause-label{font-size:10px;color:var(--l4r-muted)}
.l4r-analysis-clause .l4r-analysis-text{text-decoration:underline wavy var(--l4r-border);text-underline-offset:3px}
.l4r-analysis-notice{font-size:11px;color:var(--l4r-muted);margin-top:7px}
.l4r-selection-pronunciation{font-size:10px;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--l4r-muted)}
.l4r-selection-pronunciation:empty{display:none}
.l4r-selection-popup[data-kind=word]:not([data-dictionary]) header>span:first-child{flex-basis:0}
.l4r-selection-popup[data-kind=word]:not([data-dictionary]) .l4r-selection-pronunciation:not([data-status=error]){max-width:58px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.l4r-selection-pronunciation[data-status=error]{order:1;flex-basis:100%;font-size:11px}
.l4r-selection-popup button:disabled{opacity:.6;cursor:default}
.l4r-selection-popup[data-wide]{width:488px}
.l4r-selection-popup[data-dictionary=true]{display:flex;flex-direction:column}
.l4r-selection-popup[data-dictionary=true] header{margin-bottom:1px;padding-bottom:4px;border-bottom:1px solid var(--l4r-rule)}
.l4r-selection-popup[data-dictionary=true] .l4r-selection-translation{flex:none;border-top:1px solid var(--l4r-rule);max-height:20vh;overflow:auto;overscroll-behavior:contain;margin-top:6px;padding:6px 2px 0}
.l4r-word-dictionary{min-height:0;display:flex;flex-direction:column}
/* Above the text the entry opens upwards. Keep the buttons and translation
   beside the selection, even if the local index took longer to open. */
.l4r-selection-popup[data-dictionary=true][data-edge=bottom] .l4r-word-dictionary{order:-1}
.l4r-selection-popup[data-dictionary=true][data-edge=bottom] header{margin-bottom:4px;padding:4px 0 0;border-top:1px solid var(--l4r-rule);border-bottom:0}
.l4r-selection-popup[data-dictionary=true][data-edge=bottom] .l4r-selection-translation{border-top:0;padding:0;margin:0}
.l4r-selection-popup[data-edge=bottom] .l4r-word-tools button[aria-expanded=true]:before{transform:rotate(-135deg);vertical-align:0}
.l4r-word-tools{display:flex;align-items:center;gap:4px;flex:1 1 125px;min-width:0;max-width:100%}
.l4r-word-tools button{font:12px/1.4 system-ui,sans-serif;border:0;padding:2px 5px;color:var(--l4r-muted)}
.l4r-word-tools button:first-child{font-size:13px;text-align:start;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;margin-inline-end:auto;padding-left:3px;color:var(--l4r-ink)}
.l4r-word-tools button:first-child:before{content:"";display:inline-block;width:5px;height:5px;border:solid var(--l4r-muted);border-width:0 1.5px 1.5px 0;transform:rotate(45deg);vertical-align:3px;margin:0 9px 0 2px}
.l4r-word-tools button[aria-expanded=false]:before{transform:rotate(-45deg);vertical-align:1px}
.l4r-word-tools button[aria-pressed=true]{color:var(--l4r-accent);background:var(--l4r-selected)}
.l4r-word-dictionary iframe{box-sizing:border-box;width:100%;height:min(49vh,500px);border:0;min-height:50px;max-height:min(49vh,500px);display:block;background:var(--l4r-field);color-scheme:inherit;flex:0 1 auto}
.l4r-word-dictionary[data-original-colors] iframe{background:white;color-scheme:light}
.l4r-word-message{font-size:12px;line-height:1.55;padding:6px 3px;white-space:pre-wrap;overflow:auto;color:var(--l4r-muted)}
.l4r-word-dictionary[data-state=text] .l4r-word-message{color:var(--l4r-ink)}
.l4r-word-dictionary.l4r-collapsed,.l4r-word-tools.l4r-collapsed button:not(:first-child){display:none}
.l4r-selection-popup [hidden]{display:none!important}
`;
