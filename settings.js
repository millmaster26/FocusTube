import { DEFAULT_PREFS } from "./preferences.js";

// Must be identical for availability() and create(), per the Prompt API docs.
export const LM_OPTIONS = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};

export const DEFAULTS = {
  enabled: true,
  engine: "chrome", // "chrome" = on-device Gemini Nano (free), "claude" = Anthropic API
  apiKey: "",
  model: "claude-opus-5-5",
  ...DEFAULT_PREFS,
  breakSource: "manual", // "manual", or the calendar the link comes from: "google" | "apple" | "outlook"
  icsUrl: "",
  breakKeywords: "lunch, break, free time, dinner, relax, rest",
  manualBreaks: "",
  blockShorts: true,
  failOpen: false,
};

export async function getSettings() {
  const [sync, local] = await Promise.all([
    chrome.storage.sync.get(null),
    chrome.storage.local.get("apiKey"),
  ]);
  // Merge types so a type added in a later version gets its default instead of undefined.
  // Always on: there is deliberately no off switch. The only way out is removing the extension.
  return { ...DEFAULTS, ...sync, enabled: true, types: { ...DEFAULTS.types, ...sync.types }, apiKey: local.apiKey || "" };
}

export async function saveSettings(s) {
  const { apiKey, ...rest } = s;
  await chrome.storage.sync.set(rest);
  if (apiKey !== undefined) await chrome.storage.local.set({ apiKey });
}
