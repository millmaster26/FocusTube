// Hosts Chrome's on-device model (Gemini Nano). The Prompt API isn't exposed to extension
// service workers, so background.js sends prompts here. Kept as a plain script with no imports
// so the message listener is registered the instant the page starts.

// Must match LM_OPTIONS in settings.js (availability() and create() need identical options).
const LM_OPTIONS = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};

let base = null; // { system, session, withSystem }: reused so the system prompt is processed once

async function checkAvailable() {
  if (typeof LanguageModel === "undefined") throw new Error("This browser doesn't expose Chrome's built-in AI to extensions.");
  const availability = await LanguageModel.availability(LM_OPTIONS);
  if (availability === "available") return;
  throw new Error(
    availability === "unavailable"
      ? "Chrome's built-in AI isn't supported on this device."
      : "Chrome's built-in AI model isn't downloaded yet. Open FocusTube settings and click \"Download model\"."
  );
}

async function baseSession(system) {
  if (base?.system === system) return base;
  base?.session.destroy();
  base = null;
  await checkAvailable();
  try {
    base = { system, withSystem: true, session: await LanguageModel.create({ ...LM_OPTIONS, initialPrompts: [{ role: "system", content: system }] }) };
  } catch {
    // Some builds reject a system prompt here; send it with each request instead.
    base = { system, withSystem: false, session: await LanguageModel.create(LM_OPTIONS) };
  }
  return base;
}

// Plain-text prompt; background.js parses the answer. Each request gets a fresh copy of the
// base conversation, and a bare default session is the fallback if this build rejects that.
async function prompt({ system, text }) {
  let firstError;
  let session = null;
  try {
    const b = await baseSession(system);
    session = await b.session.clone();
    return await session.prompt(b.withSystem ? text : `${system}\n\n${text}`);
  } catch (e) {
    firstError = e;
  } finally {
    session?.destroy();
  }
  session = null;
  try {
    await checkAvailable();
    session = await LanguageModel.create();
    return await session.prompt(`${system}\n\n${text}`);
  } catch (e) {
    throw new Error(firstError?.message || e.message);
  } finally {
    session?.destroy();
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target !== "offscreen") return false;
  if (msg.type === "ping") {
    reply({ ok: true });
    return false;
  }
  if (msg.type !== "prompt") return false;
  prompt(msg).then((text) => reply({ text }), (e) => reply({ error: e.message }));
  return true;
});
