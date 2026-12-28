(() => {
  let lastUrl = "";
  let gate = null; // { key, state: "checking" | "blocked" | "allowed" }
  let overlay = null;
  let pauseTimer = null;

  const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ error: e.message }));

  // ---------- Overlay ----------

  // Bokeh lights behind the card: [x%, y%, diameter vmin, color, opacity].
  const LIGHTS = [
    [10, 16, 14, "#FF4F8B", 0.55], [26, 80, 18, "#FF3366", 0.5], [84, 20, 16, "#FF7AA8", 0.45],
    [92, 72, 20, "#FF0033", 0.45], [60, 6, 9, "#FFB3CB", 0.32], [70, 90, 12, "#C2185B", 0.6],
    [4, 52, 10, "#FF0033", 0.4], [46, 94, 8, "#FF7AA8", 0.35], [38, 10, 7, "#FF3366", 0.35],
    [76, 46, 8, "#FFB3CB", 0.28], [18, 40, 6, "#FF7AA8", 0.32], [90, 40, 7, "#FF4F8B", 0.35],
    [14, 94, 9, "#C2185B", 0.5],
  ];

  function bokehHtml() {
    return LIGHTS.map(([x, y, s, c, o], i) => {
      // Start further out along the line from the centre, so each light flies in from its edge.
      const dx = ((x - 50) * 0.9).toFixed(1), dy = ((y - 50) * 0.9).toFixed(1);
      return `<div class="ft-light" style="--x:${x}%;--y:${y}%;--s:${s * 2}vmin;--c:${c};--o:${o};` +
        `--dx:${dx}vw;--dy:${dy}vh;--d:${(i * 0.06).toFixed(2)}s;--p:${(4 + (i % 5) * 0.9).toFixed(1)}s"></div>`;
    }).join("");
  }

  function showOverlay(html) {
    // Hide YouTube itself while gated, so nothing can flash through even if the browser
    // skips painting the overlay for a frame.
    document.documentElement.classList.add("ft-gated");
    const fresh = !overlay;
    if (fresh) {
      overlay = document.createElement("div");
      overlay.id = "ft-overlay";
      overlay.innerHTML = `<div class="ft-bokeh">${bokehHtml()}</div><div class="ft-card">` +
        `<img class="ft-logo" alt="" src="${chrome.runtime.getURL("icons/icon128.png")}"><div class="ft-body"></div></div>`;
      document.documentElement.appendChild(overlay);
    }
    const card = overlay.querySelector(".ft-card");
    const from = fresh ? 0 : card.offsetHeight;
    // Swap in a fresh body element so its fade-in replays.
    const body = document.createElement("div");
    body.className = "ft-body";
    body.innerHTML = html;
    overlay.querySelector(".ft-body").replaceWith(body);
    // Animate the card from its old height to the new one instead of snapping.
    card.style.height = "";
    const to = card.offsetHeight;
    if (from && from !== to) {
      card.style.height = `${from}px`;
      card.offsetHeight; // commit the starting height before transitioning
      card.style.height = `${to}px`;
      card.addEventListener("transitionend", () => (card.style.height = ""), { once: true });
    }
  }

  function hideOverlay() {
    document.documentElement.classList.remove("ft-gated");
    overlay?.remove();
    overlay = null;
  }

  // Reveal the page and fade the overlay out instead of cutting it.
  function fadeOutOverlay() {
    document.documentElement.classList.remove("ft-gated");
    if (!overlay) return;
    const el = overlay;
    overlay = null;
    el.classList.add("ft-leaving");
    setTimeout(() => el.remove(), 400);
  }

  // YouTube autoplays and re-plays on its own; keep the player paused while gated.
  function holdPlayback(on) {
    clearInterval(pauseTimer);
    pauseTimer = null;
    if (!on) return;
    pauseTimer = setInterval(() => {
      document.querySelectorAll("video").forEach((v) => { if (!v.paused) v.pause(); });
    }, 250);
  }

  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function renderBlocked(id, reason, { allowAppeal = true, title = "Blocked by FocusTube" } = {}) {
    showOverlay(`
      <h1>${esc(title)}</h1>
      <p class="ft-reason">${esc(reason)}</p>
      <div class="ft-actions">
        <button class="ft-btn ft-primary" data-act="back">Go back</button>
        <button class="ft-btn" data-act="search">New search</button>
      </div>
      ${allowAppeal ? `
      <details class="ft-appeal">
        <summary>I actually need this one</summary>
        <p>Say specifically what you need it for. The AI checks that against the video.</p>
        <textarea id="ft-just" rows="3" placeholder="Be specific, e.g. Thermo homework 4: need the Rankine cycle derivation"></textarea>
        <button class="ft-btn ft-primary" data-act="appeal">Ask again</button>
        <p class="ft-appeal-msg"></p>
      </details>` : ""}
    `);
    overlay.querySelector('[data-act="back"]').onclick = () => (history.length > 1 ? history.back() : (location.href = "https://www.youtube.com/"));
    overlay.querySelector('[data-act="search"]').onclick = () => (location.href = "https://www.youtube.com/");
    const appealBtn = overlay.querySelector('[data-act="appeal"]');
    if (appealBtn) appealBtn.onclick = async () => {
      const text = overlay.querySelector("#ft-just").value.trim();
      const msgEl = overlay.querySelector(".ft-appeal-msg");
      if (text.length < 15) { msgEl.textContent = "Be more specific than that."; return; }
      appealBtn.disabled = true;
      msgEl.textContent = "Checking…";
      const res = await send({ type: "checkVideo", id, justification: text });
      if (gate?.key !== id) return;
      if (res?.allow) allowNow();
      else { appealBtn.disabled = false; msgEl.textContent = res?.reason || res?.error || "Still blocked."; }
    };
  }

  // Resume the video we paused, and only reveal the page once it's actually playing,
  // so the paused thumbnail frame never shows.
  function allowNow() {
    if (gate) gate.state = "allowed";
    holdPlayback(false);
    const key = gate?.key;
    const video = document.querySelector("video.html5-main-video") || document.querySelector("video");
    const wasPaused = !!video?.paused;
    if (wasPaused) video.play().catch(() => {});
    if (!overlay || !wasPaused) return fadeOutOverlay();
    let done = false;
    const reveal = () => {
      if (done) return;
      done = true;
      if (gate?.key === key) fadeOutOverlay();
    };
    video.addEventListener("playing", reveal, { once: true });
    setTimeout(reveal, 1500); // don't wait forever if the player never starts
  }

  // ---------- Watch & Shorts pages ----------

  async function gateWatch(id) {
    gate = { key: id, state: "checking" };
    holdPlayback(true);
    showOverlay(`<p class="ft-status">Checking this video against your preferences…</p>`);
    const res = await send({
      type: "checkVideo", id,
      title: document.title.replace(/ - YouTube$/, ""),
      channel: document.querySelector("ytd-watch-metadata ytd-channel-name a")?.textContent?.trim() || "",
    });
    if (gate?.key !== id) return; // navigated away meanwhile
    if (res?.allow) {
      allowNow();
      if (res.source === "break") toast(res.reason);
      if (res.source === "error") toast(`FocusTube couldn't check this one (let through): ${res.reason}`);
    } else {
      gate.state = "blocked";
      renderBlocked(id, res?.reason || res?.error || "Blocked.", { allowAppeal: res?.source !== "error" });
    }
  }

  async function gateShorts(id) {
    gate = { key: `shorts:${id}`, state: "checking" };
    holdPlayback(true);
    const res = await send({ type: "status" });
    if (gate?.key !== `shorts:${id}`) return;
    if (!res?.settings?.enabled || !res.settings.blockShorts || res.status?.onBreak) return allowNow();
    gate.state = "blocked";
    renderBlocked(id, "Shorts are blocked outside your breaks.", {
      allowAppeal: false, title: "No Shorts right now",
    });
  }

  function toast(text) {
    const t = document.createElement("div");
    t.className = "ft-toast";
    t.textContent = text;
    document.documentElement.appendChild(t);
    setTimeout(() => t.remove(), 4000);
  }

  // ---------- Routing (YouTube is a single-page app) ----------

  function route() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    const url = new URL(location.href);

    const watchId = url.pathname === "/watch" ? url.searchParams.get("v") : null;
    const shortsId = url.pathname.startsWith("/shorts/") ? url.pathname.split("/")[2] : null;

    if (watchId) { if (gate?.key !== watchId) gateWatch(watchId); }
    else if (shortsId) gateShorts(shortsId);
    else { gate = null; holdPlayback(false); hideOverlay(); }
  }

  // Gate a video the moment its link is clicked, before YouTube swaps the page and starts
  // playing; the URL only changes once YouTube's navigation has already begun.
  document.addEventListener("click", (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.('a[href*="/watch?"]');
    if (!a) return;
    const id = new URL(a.href, location.origin).searchParams.get("v");
    if (!id || gate?.key === id) return;
    gateWatch(id);
    // If the click didn't actually open that video, don't leave the screen up.
    setTimeout(() => {
      if (gate?.key === id && new URL(location.href).searchParams.get("v") !== id) {
        gate = null;
        holdPlayback(false);
        hideOverlay();
      }
    }, 3000);
  }, true);

  document.addEventListener("yt-navigate-start", route);
  document.addEventListener("yt-navigate-finish", route);
  window.addEventListener("popstate", route);
  setInterval(route, 200);
  route();
})();
