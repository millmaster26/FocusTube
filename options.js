import { getSettings, saveSettings, LM_OPTIONS } from "./settings.js";
import { TYPES, PRESETS } from "./preferences.js";

const $ = (id) => document.getElementById(id);
const TEXT = ["profile", "topics", "allowChannels", "blockChannels", "notes", "whenUnsure", "engine", "apiKey", "model", "icsUrl", "breakKeywords", "manualBreaks"];
const CHECKS = ["blockShorts", "failOpen"];

const s = await getSettings();

// ---------- Video types ----------

const PROFILES = [...Object.entries(PRESETS).map(([id, p]) => [id, p.label]), ["custom", "Custom"]];
$("profile").innerHTML = PROFILES.map(([id, label]) => `<option value="${id}">${label}</option>`).join("");
$("profiles").innerHTML = PROFILES.map(([id, label]) =>
  `<button type="button" class="chip" role="radio" data-profile="${id}">${label}</button>`).join("");

const esc = (t) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
$("types").innerHTML = TYPES.map((t) =>
  `<label class="chip" title="${esc(t.desc)}"><input type="checkbox" data-type="${t.id}">${esc(t.label)}</label>`).join("");

const typeBoxes = () => [...document.querySelectorAll("[data-type]")];
const setTypes = (types) => typeBoxes().forEach((b) => (b.checked = !!types[b.dataset.type]));

function setProfile(id) {
  $("profile").value = id;
  document.querySelectorAll("[data-profile]").forEach((c) => c.setAttribute("aria-checked", c.dataset.profile === id));
}

$("profiles").onclick = (e) => {
  const id = e.target.closest("[data-profile]")?.dataset.profile;
  if (!id) return;
  setProfile(id);
  if (PRESETS[id]) setTypes(PRESETS[id].types);
};
$("types").onchange = () => setProfile("custom");

for (const k of TEXT) $(k).value = s[k];
for (const k of CHECKS) $(k).checked = s[k];
setTypes(s.types);
setProfile(s.profile);

// ---------- Engine ----------

function setEngine(engine) {
  $("engine").value = engine;
  document.querySelectorAll("[data-engine]").forEach((o) => o.setAttribute("aria-checked", o.dataset.engine === engine));
  $("chromeBox").hidden = engine !== "chrome";
  $("claudeBox").hidden = engine === "chrome";
  updatePill();
}
document.querySelectorAll("[data-engine]").forEach((o) => (o.onclick = () => setEngine(o.dataset.engine)));

const LM_TEXT = {
  available: ["Ready", "Videos are checked on your Mac for free."],
  downloadable: ["Not downloaded yet", "One-time download of a few GB. Keep this tab open until it finishes."],
  downloading: ["Downloading…", "This can take a while. Keep the browser open."],
  unavailable: ["Not supported here", "Needs macOS 13+, 22 GB free disk, and 16 GB RAM or a GPU with 4 GB+. Use Claude instead."],
  missing: ["Not available in this browser", "This browser doesn't include Chrome's built-in AI (Chrome 138+ does). Use Claude instead."],
};
let lmState = "checking";

function showLm(state, detail) {
  lmState = state;
  const [title, text] = LM_TEXT[state] || [state, ""];
  $("lmTitle").textContent = title;
  $("lmStatus").textContent = detail ?? text;
  $("download").hidden = !(state === "downloadable");
  $("progress").hidden = state !== "downloading";
  if (state !== "downloading") $("pct").hidden = true;
  updatePill();
}

function updatePill() {
  const pill = $("aiPill");
  const ready = $("engine").value === "claude" ? !!$("apiKey").value.trim() : lmState === "available";
  pill.textContent = ready ? "AI ready" : "AI needs setup";
  pill.className = `pill ${ready ? "ok" : "warn"}`;
}
$("apiKey").oninput = updatePill;

function showProgress(fraction) {
  const known = typeof fraction === "number";
  $("progress").classList.toggle("indeterminate", !known);
  $("pct").hidden = !known;
  if (!known) return;
  const pct = Math.floor(fraction * 100);
  $("pct").textContent = `${pct}%`;
  $("progressBar").style.width = `${Math.max(pct, 1)}%`;
  $("lmStatus").textContent = pct >= 100 ? "Finishing up…" : "Keep the browser open until it finishes.";
}

const monitor = (m) => m.addEventListener("downloadprogress", (e) => showProgress(e.loaded));

// Wait for the model with progress reporting. create() both starts a download (needs a click)
// and attaches to one that's already running, which is how a reopened page gets the percentage.
async function followDownload() {
  showLm("downloading");
  showProgress();
  try {
    const session = await LanguageModel.create({ ...LM_OPTIONS, monitor });
    session.destroy();
  } catch (e) {
    return false;
  }
  await refreshLm();
  return true;
}

let pollTimer = null;
async function refreshLm() {
  if (typeof LanguageModel === "undefined") return showLm("missing");
  const a = await LanguageModel.availability(LM_OPTIONS);
  showLm(a);
  clearTimeout(pollTimer);
  if (a === "downloading") {
    showProgress();
    // If the browser won't let this page attach, fall back to checking until it's done.
    followDownload().then((ok) => { if (!ok) pollTimer = setTimeout(refreshLm, 5000); });
  }
}

$("download").onclick = async () => {
  $("download").disabled = true;
  const ok = await followDownload();
  $("download").disabled = false;
  if (!ok) return showLm("downloadable", "The download didn't start. Try again, or use Claude instead.");
  if (lmState === "downloadable") {
    showLm("downloadable", "The browser didn't start the download. Arc may not support Chrome's built-in AI; try Google Chrome, or use Claude.");
  }
};

setEngine(s.engine);
refreshLm();

// ---------- Breaks ----------

const CAL_STEPS = {
  google: [
    "Open <b>Google Calendar</b> on the web and go to <b>Settings</b>.",
    "Under <b>Settings for my calendars</b>, click your calendar, then <b>Integrate calendar</b>.",
    "Copy the <b>Secret address in iCal format</b> and paste it below.",
  ],
  apple: [
    "Open the <b>Calendar</b> app on your Mac.",
    "Right-click your calendar in the sidebar and choose <b>Share Calendar…</b>",
    "Tick <b>Public Calendar</b>, copy the link it shows, and paste it below.",
  ],
  outlook: [
    "Open <b>Outlook</b> on the web and go to <b>Settings → Calendar → Shared calendars</b>.",
    "Under <b>Publish a calendar</b>, pick your calendar and <b>Can view all details</b>, then <b>Publish</b>.",
    "Copy the <b>ICS</b> link and paste it below.",
  ],
};

function setSource(source) {
  document.querySelectorAll("[data-source]").forEach((c) => c.setAttribute("aria-checked", c.dataset.source === source));
  $("manualBox").hidden = source !== "manual";
  $("calendarBox").hidden = source === "manual";
  if (CAL_STEPS[source]) $("calSteps").innerHTML = CAL_STEPS[source].map((t) => `<li>${t}</li>`).join("");
  $("calResult").textContent = "";
}
const currentSource = () => document.querySelector('[data-source][aria-checked="true"]')?.dataset.source || "manual";
$("breakSources").onclick = (e) => {
  const src = e.target.closest("[data-source]")?.dataset.source;
  if (src) setSource(src);
};

// Break rows <-> the "Weekdays 12:00-13:00" lines background.js understands.
const DAY_OPTIONS = ["Daily", "Weekdays", "Weekends", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_ALIASES = { "mon-fri": "Weekdays", "sat,sun": "Weekends", "sat-sun": "Weekends", "every day": "Daily", "everyday": "Daily" };

function addBreakRow(day = "Weekdays", start = "12:00", end = "13:00") {
  const row = document.createElement("div");
  row.className = "break-row";
  row.innerHTML = `
    <select aria-label="Days">${DAY_OPTIONS.map((d) => `<option${d === day ? " selected" : ""}>${d}</option>`).join("")}</select>
    <input type="time" aria-label="Start" value="${start}">
    <span class="to">to</span>
    <input type="time" aria-label="End" value="${end}">
    <button type="button" class="icon-btn" aria-label="Remove break">×</button>`;
  row.querySelector("button").onclick = () => { row.remove(); showEmpty(); };
  $("breakRows").appendChild(row);
  showEmpty();
}
function showEmpty() {
  const empty = $("breakRows").querySelector(".empty");
  const hasRows = !!$("breakRows").querySelector(".break-row");
  if (!hasRows && !empty) $("breakRows").innerHTML = `<p class="empty">No breaks yet.</p>`;
  if (hasRows && empty) empty.remove();
}
$("addBreak").onclick = () => addBreakRow();

function loadBreakRows(text) {
  for (const line of text.split("\n")) {
    const m = line.trim().match(/^(.+?)\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/);
    if (!m) continue;
    const spec = m[1].trim();
    const day = DAY_ALIASES[spec.toLowerCase()] || DAY_OPTIONS.find((d) => d.toLowerCase() === spec.toLowerCase().slice(0, d.length)) || "Daily";
    addBreakRow(day, m[2].padStart(5, "0"), m[3].padStart(5, "0"));
  }
  showEmpty();
}
const breakRowsText = () => [...document.querySelectorAll(".break-row")]
  .map((r) => { const [day, start, end] = [r.querySelector("select").value, ...[...r.querySelectorAll("input")].map((i) => i.value)];
    return start && end ? `${day} ${start}-${end}` : ""; })
  .filter(Boolean).join("\n");

loadBreakRows(s.manualBreaks);
setSource(s.breakSource);

// ---------- Teach FocusTube ----------
// Corrections are saved as soon as they're added or removed; no need to press Save.

async function loadExamples() {
  return (await chrome.storage.local.get("examples")).examples || [];
}

async function renderExamples() {
  const examples = await loadExamples();
  for (const list of document.querySelectorAll("[data-list]")) {
    const allow = list.dataset.list === "true";
    list.innerHTML = "";
    for (const ex of examples.filter((e) => e.allow === allow)) {
      const li = document.createElement("li");
      li.innerHTML = `<img alt="" src="https://i.ytimg.com/vi/${encodeURIComponent(ex.id)}/mqdefault.jpg">
        <div class="ex-text"><div class="ex-title"></div><div class="ex-channel"></div></div>
        <button type="button" class="icon-btn" aria-label="Remove">×</button>`;
      li.querySelector(".ex-title").textContent = ex.title;
      li.querySelector(".ex-channel").textContent = ex.channel || "";
      li.querySelector("button").onclick = async () => {
        await chrome.storage.local.set({ examples: (await loadExamples()).filter((e) => e.id !== ex.id) });
        await chrome.runtime.sendMessage({ type: "clearCache" });
        renderExamples();
      };
      list.appendChild(li);
    }
  }
}

document.querySelectorAll(".teach-add").forEach((form) => {
  form.onsubmit = async (e) => {
    e.preventDefault();
    const input = form.querySelector("input");
    const msg = form.nextElementSibling;
    const button = form.querySelector("button");
    if (!input.value.trim()) return;
    button.disabled = true;
    msg.textContent = "Looking up the video…";
    const info = await chrome.runtime.sendMessage({ type: "videoInfo", url: input.value });
    button.disabled = false;
    // No answer at all means the background is still the old version from before an update.
    if (!info) return (msg.textContent = "FocusTube needs a reload: open arc://extensions and click the reload arrow on FocusTube.");
    if (info.error) return (msg.textContent = info.error);
    const allow = form.dataset.allow === "true";
    // A video can only be in one list; adding it again moves it.
    const examples = (await loadExamples()).filter((ex) => ex.id !== info.id);
    examples.unshift({ ...info, allow, addedAt: Date.now() });
    await chrome.storage.local.set({ examples: examples.slice(0, 200) });
    // Verdicts made before this correction may now be wrong.
    await chrome.runtime.sendMessage({ type: "clearCache" });
    input.value = "";
    msg.textContent = `Got it. "${info.title}" and similar videos will be ${allow ? "allowed" : "blocked"}.`;
    renderExamples();
  };
});
renderExamples();

function originPattern(url) {
  try {
    const u = new URL(url.trim().replace(/^webcal:/i, "https:"));
    return `https://${u.host}/*`;
  } catch { return null; }
}

$("save").onclick = async () => {
  const source = currentSource();
  const icsUrl = $("icsUrl").value.trim().replace(/^webcal:/i, "https:");
  $("manualBreaks").value = breakRowsText();
  // Must run before any other await so Chrome still counts this as a user gesture.
  if (source !== "manual" && icsUrl) {
    const origin = originPattern(icsUrl);
    const granted = origin && (await chrome.permissions.request({ origins: [origin] }));
    if (!granted) { $("saveMsg").textContent = "Calendar access wasn't granted, so the calendar won't be checked."; }
  }
  const next = {};
  for (const k of TEXT) next[k] = $(k).value.trim();
  next.icsUrl = icsUrl;
  next.breakSource = source;
  for (const k of CHECKS) next[k] = $(k).checked;
  next.types = Object.fromEntries(typeBoxes().map((b) => [b.dataset.type, b.checked]));
  await saveSettings(next);
  // Old verdicts were made under the old preferences.
  await chrome.runtime.sendMessage({ type: "clearCache" });
  await chrome.storage.session.remove("icsCache");
  if (!$("saveMsg").textContent) $("saveMsg").textContent = "Saved.";
  setTimeout(() => ($("saveMsg").textContent = ""), 3000);
};

$("testCal").onclick = async () => {
  const icsUrl = $("icsUrl").value.trim().replace(/^webcal:/i, "https:");
  if (!icsUrl) return ($("calResult").textContent = "Paste your calendar link first.");
  const origin = originPattern(icsUrl);
  if (!origin || !(await chrome.permissions.request({ origins: [origin] }))) {
    return ($("calResult").textContent = "FocusTube needs permission to read that calendar.");
  }
  $("calResult").textContent = "Checking…";
  const res = await chrome.runtime.sendMessage({
    type: "status", forceCalendar: true,
    override: { breakSource: currentSource(), icsUrl, breakKeywords: $("breakKeywords").value },
  });
  const st = res.status;
  if (st.calendarError) return ($("calResult").textContent = `Couldn't read it: ${st.calendarError}`);
  const events = st.currentEvents.length ? `Connected. Happening now: ${st.currentEvents.join(", ")}.` : "Connected. Nothing on your calendar right now.";
  $("calResult").textContent = events + (st.onBreak ? " That counts as a break." : "");
};

$("clearCache").onclick = async () => {
  await chrome.runtime.sendMessage({ type: "clearCache" });
  $("saveMsg").textContent = "Past verdicts cleared.";
};
