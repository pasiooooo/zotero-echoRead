// SPDX-License-Identifier: AGPL-3.0-only
import type { TranslationConfig, Fetcher } from "./types";
import { apiJSON } from "./discovery";
import { cancelled, chatEndpoint, HttpError } from "./http";

/** Only opt into controls documented for an identified provider/model family. */
function modelFamily(config: TranslationConfig) {
  const host = new URL(config.baseUrl).hostname, model = config.model.toLowerCase().split("/").at(-1)!;
  const deepseek = host === "api.deepseek.com" || /^deepseek-v4-(?:flash|pro)(?:$|[./-])/u.test(model);
  const openai = host === "api.openai.com";
  const reasoning = /^(?:gpt-[56](?:[.-]|$)|o[134](?:[.-]|$))/u.test(model);
  return { model, deepseek, openai, reasoning };
}

function controls({ deepseek, reasoning }: ReturnType<typeof modelFamily>): Record<string, unknown> {
  return deepseek ? { thinking: { type: "disabled" } } : reasoning ? { reasoning_effort: "low" } : {};
}

export const reasoningOptions = (config: TranslationConfig) => controls(modelFamily(config));

export function selectionChatOptions(config: TranslationConfig, tokens: number, json = false): Record<string, unknown> {
  const family = modelFamily(config), { model, deepseek, openai, reasoning } = family;
  const jsonModel = /^(?:gpt-(?:4o|4\.1|[56])|o[134])(?:[.-]|$)/u.test(model);
  const budget = reasoning ? Math.max(tokens, 12_288) : tokens;
  return {
    ...(openai || reasoning && !deepseek ? { max_completion_tokens: budget } : { max_tokens: budget }),
    ...controls(family),
    ...(json && (deepseek || jsonModel) ? { response_format: { type: "json_object" } } : {})
  };
}

export interface SelectionChatState { options: Record<string, unknown>; switchedBudget?: boolean }

/** Remember accepted controls only for this operation; count every actual request. */
export async function selectionChatReply(config: TranslationConfig, signal: AbortSignal, fetcher: Fetcher,
  payload: () => Record<string, unknown>, state: SelectionChatState, beforeRequest: () => void = () => {}): Promise<any> {
  for (let fallback = 0; ; fallback++) {
    cancelled(signal); beforeRequest();
    try { return await apiJSON(chatEndpoint(config.baseUrl), config.key, signal, fetcher,
      { model: config.model, stream: false, ...state.options, ...payload() }, { diagnostics: true }); }
    catch (error) {
      cancelled(signal);
      if (!(error instanceof HttpError) || ![400, 422].includes(error.status) || fallback >= 4) throw error;
      const budgetName = "max_completion_tokens" in state.options ? "max_completion_tokens" : "max_tokens";
      const tokens = Number(state.options[budgetName]), detail = error.message.toLowerCase();
      if (/unsupported|not supported|unrecognized|unknown|不支持|未知/iu.test(detail) && detail.includes(budgetName)) {
        if (state.switchedBudget) throw error;
        state.switchedBudget = true;
        const alternate = budgetName === "max_completion_tokens" ? "max_tokens" : "max_completion_tokens";
        const options = { ...state.options }; delete options[budgetName]; state.options = { ...options, [alternate]: tokens }; continue;
      }
      if (/max[_ -]?(?:completion[_ -]?)?tokens|(?:output|context).{0,25}(?:token|length)|(?:maximum|limit).{0,25}token/iu.test(error.message) && tokens > 2048) {
        state.options = { ...state.options, [budgetName]: Math.max(2048, Math.floor(tokens / 2)) }; continue;
      }
      const controls = ["thinking", "reasoning_effort", "response_format"].filter(name => name in state.options);
      const rejected = controls.filter(name => detail.includes(name));
      if (!rejected.length && /unsupported|unrecognized|unknown (?:field|parameter)|not supported|不支持/iu.test(detail)) rejected.push(...controls);
      if (!rejected.length) throw error;
      for (const name of rejected) delete state.options[name];
    }
  }
}
