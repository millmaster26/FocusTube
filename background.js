import { getSettings } from "./settings.js";
import { parseIcs, eventsAt } from "./ics.js";
import { TYPES, ruleDecision, rulesText } from "./preferences.js";

const CACHE_TTL = 7 * 86400000;
const ICS_TTL = 10 * 60000;
const inflight = new Map();

// ---------- Break detection (calendar + manual windows) ----------

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function parseDaySpec(spec) {
  spec = spec.toLowerCase();
  if (spec === "daily" || spec === "every day" || spec === "everyday") return [0, 1, 2, 3, 4, 5, 6];
  if (spec === "weekdays") return [1, 2, 3, 4, 5];
  if (spec === "weekends") return [0, 6];
  const days = new Set();
  for (const part of spec.split(",")) {
    const [a, b] = part.trim().split("-").map((s) => DAY_NAMES.indexOf(s.trim().slice(0, 3)));
    if (a < 0) continue;
    if (b === undefined || b < 0) { days.add(a); continue; }
    for (let d = a; ; d = (d + 1) % 7) { days.add(d); if (d === b) break; }
  }
  return [...days];
}

// Lines like "Mon-Fri 12:00-13:00", "Daily 15:30-15:45", "Sat,Sun 00:00-23:59".
function manualBreakNow(text, now = new Date()) {
  for (const raw of text.split("\n")) {
    const m = raw.trim().match(/^(.+?)\s+(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
    if (!m) continue;
    const days = parseDaySpec(m[1]);
    if (!days.includes(now.getDay())) continue;
    const mins = now.getHours() * 60 + now.getMinutes();
    const start = +m[2] * 60 + +m[3], end = +m[4] * 60 + +m[5];
    if (mins >= start && mins < end) {
      const until = new Date(now); until.setHours(+m[4], +m[5], 0, 0);
      return { label: raw.trim(), until: until.getTime() };
    }
  }
  return null;
}

async function loadCalendar(url, force = false) {
  const { icsCache } = await chrome.storage.session.get("icsCache");
  if (!force && icsCache && icsCache.url === url && Date.now() - icsCache.at < ICS_TTL) return icsCache.text;
  const res = await fetch(url.replace(/^webcal:/i, "https:"), { cache: "no-store" });
  if (!res.ok) throw new Error(`Calendar fetch failed: HTTP ${res.status}`);
  const text = await res.text();
  if (!text.includes("BEGIN:VCALENDAR")) throw new Error("That URL didn't return an iCal (.ics) calendar.");
  await chrome.storage.session.set({ icsCache: { url, at: Date.now(), text } });
  return text;
}

async function currentStatus(settings, { forceCalendar = false } = {}) {
  const status = { onBreak: false, label: "", until: null, currentEvents: [], calendarError: null };

  // Breaks come from one source: the times set in settings, or a calendar.
  const fromCalendar = settings.breakSource !== "manual";
  const manual = fromCalendar ? null : manualBreakNow(settings.manualBreaks);
  if (manual) Object.assign(status, { onBreak: true, label: manual.label, until: manual.until });

  if (fromCalendar && settings.icsUrl) {
    try {
      const events = eventsAt(parseIcs(await loadCalendar(settings.icsUrl, forceCalendar)));
      status.currentEvents = events.map((e) => e.summary).filter(Boolean);
      const keywords = settings.breakKeywords.split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
      const brk = events.find((e) => keywords.some((k) => e.summary.toLowerCase().includes(k)));
      if (brk && !status.onBreak) Object.assign(status, { onBreak: true, label: brk.summary, until: brk.end });
    } catch (e) {
      status.calendarError = e.message;
    }
  }
  return status;
}

// ---------- Video metadata ----------

function extractJsonAfter(html, marker) {
  const i = html.indexOf(marker);
  if (i < 0) return null;
  const start = html.indexOf("{", i);
  let depth = 0, inStr = false, esc = false;
  for (let j = start; j < html.length; j++) {
    const ch = html[j];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try { return JSON.parse(html.slice(start, j + 1)); } catch { return null; }
    }
  }
  return null;
}

async function fetchVideoMeta(id) {
  const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}&hl=en`, { credentials: "omit" });
  const html = await res.text();
  const data = extractJsonAfter(html, "ytInitialPlayerResponse");
  const vd = data?.videoDetails;
  if (!vd) return null;
  const mf = data.microformat?.playerMicroformatRenderer || {};
  return {
    title: vd.title,
    channel: vd.author,
    category: mf.category || "",
    lengthMinutes: Math.round((+vd.lengthSeconds || 0) / 60),
    keywords: (vd.keywords || []).slice(0, 20).join(", "),
    description: (vd.shortDescription || "").slice(0, 800),
  };
}

// ---------- Prompting ----------

const SYSTEM = `You are the gatekeeper inside a browser extension that keeps someone focused on YouTube.
They have chosen which kinds of videos they want to watch and which they don't; their rules are below.
Decide whether each video should be allowed by working out what kind of video it really is and checking that against their rules.
Judge the video's primary purpose, not its topic: a video packaged mainly to entertain is entertainment even if its subject sounds educational.
YouTube's category is a weak hint; title, description and channel matter more.
Keep the reason to one short, plain sentence addressed to the user.`;

const SINGLE_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["allow", "block"] },
    reason: { type: "string" },
  },
  required: ["verdict", "reason"],
  additionalProperties: false,
};

const systemPrompt = (settings) => `${SYSTEM}\n\n<user_rules>\n${rulesText(settings)}\n</user_rules>`;

// ---------- Chrome built-in AI (runs in the offscreen document) ----------

let creatingOffscreen = null;
async function createOffscreen() {
  creatingOffscreen ??= chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: ["DOM_PARSER"],
      justification: "Runs Chrome's on-device language model, which isn't available in service workers.",
    })
    .finally(() => (creatingOffscreen = null));
  await creatingOffscreen;
}

const NO_RECEIVER = /Receiving end does not exist|Could not establish connection/;
const ping = () => chrome.runtime.sendMessage({ target: "offscreen", type: "ping" }).then((r) => !!r?.ok, () => false);

// Make sure the model host page exists and is answering. If it exists but doesn't answer
// (still loading, or the browser closed it), wait briefly and then recreate it.
async function ensureOffscreen() {
  if (!(await chrome.offscreen.hasDocument())) await createOffscreen();
  for (let i = 0; i < 10; i++) {
    if (await ping()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  await chrome.offscreen.closeDocument().catch(() => {});
  await createOffscreen();
  for (let i = 0; i < 10; i++) {
    if (await ping()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("The AI host page didn't start. Try reloading FocusTube in the extensions page.");
}

// Some Chromium browsers (Arc, for one) expose the Prompt API but only echo the request back,
// prefixed with their sampling settings. Nothing useful can come of that, so treat it as no AI.
class EchoError extends Error {}
const isEcho = (raw, system) => /^\s*(CPU|GPU) backend/i.test(raw) || raw.includes(system.slice(0, 40));

async function askChrome(system, text) {
  const msg = { target: "offscreen", type: "prompt", system, text };
  let res;
  for (let attempt = 0; ; attempt++) {
    await ensureOffscreen();
    try {
      res = await chrome.runtime.sendMessage(msg);
      break;
    } catch (e) {
      if (attempt >= 1 || !NO_RECEIVER.test(e.message)) throw e;
    }
  }
  if (!res) throw new Error("Chrome's built-in AI didn't respond.");
  if (res.error) throw new Error(res.error);
  if (isEcho(res.text, system)) throw new EchoError("This browser's built-in AI only echoes requests back; it isn't a working model.");
  return res.text;
}

// The on-device model is small: asked for a verdict it tends to echo the instructions back (and
// "ALLOW or BLOCK" reads as ALLOW). So it only sorts the video into one of the user's types, and
// the user's own switches decide. Answer templates contain no digits or answer words, so an
// echoed template can never parse as an answer.
const NANO_SYSTEM = "You sort YouTube videos into categories. Judge what a video mainly is, not just its subject: " +
  "a video made mainly to entertain counts as entertainment even if its topic sounds educational.";
const CATEGORY_LIST = TYPES.map((t, i) => `C${i + 1}: ${t.label} (${t.desc})`).join("\n");
const lastMatch = (raw, re) => [...raw.matchAll(re)].pop();

function describeVideo(meta) {
  return ["title", "channel", "category", "description"]
    .filter((k) => meta[k])
    .map((k) => `${k}: ${k === "description" ? String(meta[k]).slice(0, 400) : meta[k]}`)
    .join("\n");
}

async function decideWithChrome(settings, meta, justification) {
  if (justification) {
    const raw = await askChrome(NANO_SYSTEM,
      `Video:\n${describeVideo(meta)}\n\nThe user says they need this video for: "${justification}"\n\n` +
      "Is that reason specific, and does it genuinely match what this video is about? " +
      "Reply with one line in the form ANSWER: followed by one word. The word must be YES or NO.");
    const m = lastMatch(raw, /ANSWER\W*(YES|NO)\b/gi);
    if (!m) throw new Error(`The AI gave an unclear answer: "${raw.trim().slice(0, 120)}"`);
    const allow = m[1].toUpperCase() === "YES";
    return { allow, reason: allow ? "Your reason matches this video." : "That reason doesn't match what this video is about." };
  }
  const raw = await askChrome(NANO_SYSTEM,
    `Video:\n${describeVideo(meta)}\n\nCategories:\n${CATEGORY_LIST}\n\n` +
    "Which one category best describes this video? Reply with one line in the form ANSWER: C followed by the category number.");
  const m = lastMatch(raw, /ANSWER\W*C?\s*(\d{1,2})\b/gi);
  const type = m && TYPES[+m[1] - 1];
  if (!type) {
    const allow = settings.whenUnsure === "allow";
    return { allow, reason: `The AI couldn't tell what kind of video this is, so it was ${allow ? "allowed" : "blocked"}.` };
  }
  const allow = !!settings.types[type.id];
  return { allow, reason: `Looks like ${type.label.toLowerCase()}, which you've ${allow ? "allowed" : "blocked"}.` };
}

// ---------- Claude (optional, paid) ----------

// Plain fetch rather than the SDK: the extension ships unbundled, with no build step.
async function askClaude(settings, userText, schema) {
  if (!settings.apiKey) throw new Error("No Anthropic API key set. Add one in FocusTube options, or switch to Chrome's free built-in AI.");
  const headers = {
    "content-type": "application/json",
    "x-api-key": settings.apiKey,
    "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true",
  };
  const body = {
    model: settings.model,
    max_tokens: 4000,
    system: systemPrompt(settings),
    messages: [{ role: "user", content: userText }],
    output_config: { effort: "low", format: { type: "json_schema", schema } },
  };
  // On a safety-classifier decline, let the API retry on another model instead of failing.
  if (settings.model !== "claude-haiku-5-5") {
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
    body.fallbacks = "default";
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${json.error?.message || res.statusText}`);
  if (json.stop_reason === "refusal") throw new Error("Claude declined to classify this video.");
  const text = json.content?.find((b) => b.type === "text")?.text;
  if (!text) throw new Error(`Unexpected Claude response (stop_reason: ${json.stop_reason}).`);
  return JSON.parse(text);
}

function contextLines(status) {
  const now = new Date().toLocaleString([], { weekday: "long", hour: "numeric", minute: "2-digit" });
  const lines = [`Current time: ${now}.`];
  if (status.currentEvents.length) lines.push(`Their calendar right now: ${status.currentEvents.map((e) => `"${e}"`).join(", ")}.`);
  return lines.join("\n");
}

// ---------- Decisions, cache, stats ----------

async function getCache(key) {
  const k = `v:${key}`;
  const { [k]: hit } = await chrome.storage.local.get(k);
  return hit && Date.now() - hit.at < CACHE_TTL ? hit : null;
}
const setCache = (key, val) => chrome.storage.local.set({ [`v:${key}`]: { ...val, at: Date.now() } });

async function record(entry) {
  const today = new Date().toDateString();
  const { stats = {}, log = [] } = await chrome.storage.local.get(["stats", "log"]);
  const s = stats.day === today ? stats : { day: today, allowed: 0, blocked: 0 };
  s[entry.allow ? "allowed" : "blocked"]++;
  log.unshift({ ...entry, at: Date.now() });
  await chrome.storage.local.set({ stats: s, log: log.slice(0, 30) });
}

async function checkVideo({ id, title, channel, justification }) {
  const settings = await getSettings();
  if (!settings.enabled) return { allow: true, source: "disabled" };
  const status = await currentStatus(settings);
  if (status.onBreak) return { allow: true, source: "break", reason: `On break: ${status.label}` };

  if (!justification) {
    const hit = await getCache(id);
    // A video the user marked themselves follows that mark, unless they've won an appeal on it since.
    const marked = hit?.appealed ? null : (await getExamples()).find((e) => e.id === id);
    if (marked) {
      const decision = { allow: marked.allow, reason: `You marked this video as one you ${marked.allow ? "want" : "don't want"}.` };
      await record({ id, title: marked.title || title || id, ...decision });
      return { ...decision, source: "learned" };
    }
    if (hit) return { allow: hit.allow, reason: hit.reason, source: "cache" };
  }

  const meta = (await fetchVideoMeta(id).catch(() => null)) || { title, channel };

  // Channel lists and blocked YouTube categories decide instantly, no model needed.
  const rule = justification ? null : ruleDecision(settings, meta);
  if (rule) {
    await record({ id, title: meta.title || id, ...rule });
    return { ...rule, source: "rule" };
  }

  const learned = justification ? null : await learnedDecision(meta);
  if (learned) {
    await record({ id, title: meta.title || id, ...learned });
    return { ...learned, source: "learned" };
  }

  try {
    let decision;
    if (settings.engine === "claude") decision = await decideWithClaude(settings, meta, status, justification);
    else {
      try {
        decision = await decideWithChrome(settings, meta, justification);
      } catch (e) {
        // No working on-device model: fall back to YouTube's category rather than blocking everything.
        if (!meta.category && !justification) throw e;
        decision = decideWithoutAI(settings, meta, justification);
        decision.reason += " (Built-in AI unavailable.)";
      }
    }
    const { allow, reason } = decision;
    await setCache(id, { allow, reason, appealed: !!justification && allow });
    await record({ id, title: meta.title || title || id, allow, reason, justification: justification || undefined });
    return { allow, reason, source: "ai" };
  } catch (e) {
    const reason = `AI check failed: ${e.message}`;
    await record({ id, title: meta.title || title || id, allow: settings.failOpen, reason });
    return { allow: settings.failOpen, reason, source: "error" };
  }
}

// ---------- Learning from the user's examples ----------
// Videos the user pasted into settings as "shouldn't have been allowed / blocked". The exact
// video always follows its example; other videos follow the most similar example when they share
// its channel or enough distinctive words in the title and tags.

const STOPWORDS = new Set(("this that with from your what have just about video videos will they their there more into " +
  "than when here these which were been make made best most every after before first new official full part").split(" "));
const wordsOf = (text) => new Set((String(text || "").toLowerCase().match(/[a-z0-9]{4,}/g) || []).filter((w) => !STOPWORDS.has(w)));

function similarity(a, b) {
  const sameChannel = a.channel && b.channel && a.channel.toLowerCase() === b.channel.toLowerCase();
  const shared = [...a.words].filter((w) => b.words.has(w)).length;
  const overlap = shared / (Math.min(a.words.size, b.words.size) || 1);
  // One shared word is often coincidence; give word overlap full weight from two shared words on.
  return (sameChannel ? 0.5 : 0) + 0.8 * overlap * Math.min(1, shared / 2);
}

// Option+B on a video: the same as pasting its link under "Shouldn't have been allowed".
async function blockVideo({ id, title, channel }) {
  const meta = (await fetchVideoMeta(id).catch(() => null)) || { title, channel };
  const info = { id, title: meta.title || id, channel: meta.channel || "", category: meta.category || "", keywords: meta.keywords || "" };
  const examples = (await getExamples()).filter((e) => e.id !== id);
  examples.unshift({ ...info, allow: false, addedAt: Date.now() });
  await chrome.storage.local.set({ examples: examples.slice(0, 200) });
  await clearVerdicts();
  await record({ id, title: info.title, allow: false, reason: "You blocked this with Option+B." });
  return { ok: true };
}

const getExamples = async () => (await chrome.storage.local.get("examples")).examples || [];

async function learnedDecision(meta) {
  const examples = await getExamples();
  const me = { channel: meta.channel, words: wordsOf(`${meta.title} ${meta.keywords || ""}`) };
  let best = null;
  for (const e of examples) {
    const score = similarity(me, { channel: e.channel, words: wordsOf(`${e.title} ${e.keywords || ""}`) });
    if (!best || score > best.score) best = { score, e };
  }
  if (!best || best.score < 0.5) return null;
  return { allow: best.e.allow, reason: `Similar to "${best.e.title}", which you said you ${best.e.allow ? "want" : "don't want"}.` };
}

function videoIdFromUrl(text) {
  const t = String(text || "").trim();
  if (/^[\w-]{11}$/.test(t)) return t;
  try {
    const url = new URL(t);
    if (url.hostname.endsWith("youtu.be")) return url.pathname.slice(1).split("/")[0] || null;
    if (url.pathname.startsWith("/shorts/") || url.pathname.startsWith("/live/")) return url.pathname.split("/")[2] || null;
    return url.searchParams.get("v");
  } catch {
    return null;
  }
}

// YouTube's own category for a video, mapped onto the user's types. Used when the AI can't answer.
const CATEGORY_TYPE = {
  "Education": "lectures", "Science & Technology": "tutorials", "Howto & Style": "tutorials",
  "News & Politics": "news", "Nonprofits & Activism": "documentaries", "Autos & Vehicles": "reviews",
  "People & Blogs": "vlogs", "Travel & Events": "vlogs", "Pets & Animals": "vlogs",
  "Film & Animation": "film", "Comedy": "comedy", "Music": "music", "Gaming": "gaming", "Sports": "sports",
};

function decideWithoutAI(settings, meta, justification) {
  if (justification) {
    // Accept a reason that shares real words with the video's title or description.
    const words = (t) => new Set(String(t || "").toLowerCase().match(/[a-z]{5,}/g) || []);
    const videoWords = words(`${meta.title} ${meta.description}`);
    const allow = [...words(justification)].some((w) => videoWords.has(w));
    return { allow, reason: allow ? "Your reason matches this video." : "That reason doesn't match what this video is about." };
  }
  const type = TYPES.find((t) => t.id === CATEGORY_TYPE[meta.category]);
  if (!type) {
    const allow = settings.whenUnsure === "allow";
    return { allow, reason: `YouTube files this under "${meta.category || "no category"}", which FocusTube can't judge without AI, so it was ${allow ? "allowed" : "blocked"}.` };
  }
  const allow = !!settings.types[type.id];
  return { allow, reason: `YouTube files this under "${meta.category}" (${type.label.toLowerCase()}), which you've ${allow ? "allowed" : "blocked"}.` };
}

async function decideWithClaude(settings, meta, status, justification) {
  const examples = await getExamples();
  const exampleLines = (allow) => examples.filter((e) => e.allow === allow).slice(0, 15).map((e) => `- "${e.title}" (${e.channel})`).join("\n");
  const guidance = examples.length
    ? `\n\nThe user has corrected earlier decisions. Treat similar videos the same way.\n` +
      `Videos they do NOT want:\n${exampleLines(false) || "- (none)"}\nVideos they DO want:\n${exampleLines(true) || "- (none)"}`
    : "";
  let prompt = `${contextLines(status)}${guidance}\n\nVideo:\n` +
    Object.entries(meta).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n");
  if (justification) {
    prompt += `\n\nThis video was already blocked once. The user says they need it for: "${justification}"\n` +
      "Allow it only if that reason is specific and genuinely consistent with what the video is about. " +
      "Reject vague, generic, or mismatched reasons (e.g. \"for school\" on a gaming video).";
  }
  const out = await askClaude(settings, prompt, SINGLE_SCHEMA);
  const verdict = String(out?.verdict || "").toLowerCase();
  if (verdict !== "allow" && verdict !== "block") throw new Error("The AI gave an unclear answer.");
  return { allow: verdict === "allow", reason: out.reason || (verdict === "allow" ? "Fits what you've allowed." : "Doesn't fit what you've allowed.") };
}

function dedupe(key, fn) {
  if (!inflight.has(key)) inflight.set(key, fn().finally(() => inflight.delete(key)));
  return inflight.get(key);
}

async function clearVerdicts() {
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith("v:")));
}

// The toolbar icon opens settings directly; there's no popup.
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// A new version may decide differently, so don't keep verdicts made by the old one.
chrome.runtime.onInstalled.addListener(clearVerdicts);

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target === "offscreen") return false;
  const handlers = {
    checkVideo: () => (msg.justification ? checkVideo(msg) : dedupe(msg.id, () => checkVideo(msg))),
    blockVideo: () => blockVideo(msg),
    status: async () => {
      // Settings can pass unsaved calendar fields so "Check calendar" works before saving.
      const settings = { ...(await getSettings()), ...(msg.override || {}) };
      const [status, store] = await Promise.all([
        currentStatus(settings, { forceCalendar: !!msg.forceCalendar }),
        chrome.storage.local.get(["stats", "log"]),
      ]);
      return { settings: { enabled: settings.enabled, engine: settings.engine, hasKey: !!settings.apiKey, blockShorts: settings.blockShorts, hasCalendar: !!settings.icsUrl }, status, stats: store.stats, log: store.log || [] };
    },
    videoInfo: async () => {
      const id = videoIdFromUrl(msg.url);
      if (!id) throw new Error("That doesn't look like a YouTube video link.");
      const meta = await fetchVideoMeta(id);
      if (!meta?.title) throw new Error("Couldn't load that video. Check the link and try again.");
      return { id, title: meta.title, channel: meta.channel, category: meta.category, keywords: meta.keywords };
    },
    clearCache: async () => {
      await clearVerdicts();
      return true;
    },
  };
  const h = handlers[msg.type];
  if (!h) return false;
  h().then(reply, (e) => reply({ error: e.message }));
  return true;
});
