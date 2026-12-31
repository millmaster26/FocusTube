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
    if (overlay?.querySelector(".ft-stage")) { overlay.remove(); overlay = null; } // left mid-animation
    const fresh = !overlay;
    if (fresh) {
      // Only a modal dialog can cover a fullscreen player and still take clicks.
      overlay = document.createElement(document.fullscreenElement ? "dialog" : "div");
      overlay.oncancel = (e) => e.preventDefault(); // Esc must not close the block screen
      overlay.id = "ft-overlay";
      overlay.innerHTML = `<div class="ft-bokeh">${bokehHtml()}</div><div class="ft-card">` +
        `<img class="ft-logo" alt="" src="${chrome.runtime.getURL("icons/icon128.png")}"><div class="ft-body"></div></div>`;
      document.documentElement.appendChild(overlay);
      overlay.showModal?.();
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

  // ---------- Option+B: block the video on screen ----------

  const channelName = () => document.querySelector("ytd-watch-metadata ytd-channel-name a")?.textContent?.trim() || "";

  // Ask first. `gate` marks the video as being confirmed, so navigating away drops the question.
  function confirmBlock(id) {
    const video = document.querySelector("video.html5-main-video") || document.querySelector("video");
    const wasPlaying = !!video && !video.paused;
    const channel = channelName();
    const mine = (gate = { key: id, state: "confirming" });
    video?.pause();
    holdPlayback(true);
    showOverlay(`
      <h1>Block this video?</h1>
      <p class="ft-reason">Similar videos${channel ? `, including most from ${esc(channel)},` : ""} will be blocked too.</p>
      <div class="ft-actions">
        <button class="ft-btn ft-primary" data-act="yes">Block it <kbd>return</kbd></button>
        <button class="ft-btn" data-act="no">Cancel <kbd>esc</kbd></button>
      </div>`);
    mine.cancel = () => {
      if (gate !== mine) return;
      gate.state = "allowed";
      holdPlayback(false);
      if (wasPlaying) video.play().catch(() => {});
      fadeOutOverlay();
    };
    mine.confirm = async () => {
      if (gate !== mine || mine.state !== "confirming") return;
      mine.state = "blocked";
      const saved = send({ type: "blockVideo", id, title: document.title.replace(/ - YouTube$/, ""), channel });
      await morphToCheck().catch(() => {}); // the animation must never get in the way of the block
      if (gate === mine) {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        renderBlocked(id, "You blocked this video. Similar ones will be blocked too.");
      }
      const res = await saved;
      if (!res?.ok) toast(`FocusTube couldn't save that block: ${res?.error || "reload FocusTube, then this page"}`);
    };
    overlay.querySelector('[data-act="yes"]').onclick = mine.confirm;
    overlay.querySelector('[data-act="no"]').onclick = mine.cancel;
    overlay.querySelector('[data-act="yes"]').focus({ preventScroll: true });
  }

  // The background lights spiral into a ring, the ring morphs into a check mark, and the check
  // bursts back into lights behind the next screen.
  const CHECK = "M-46 4 L-14 36 L48 -36";
  const DOT = 24; // px: both the finished dot size and the check's stroke width

  async function morphToCheck() {
    const { animate, spring } = FTMotion;
    const root = overlay;
    const card = root.querySelector(".ft-card");
    const lights = [...root.querySelectorAll(".ft-light")];
    const stage = document.createElement("div");
    stage.className = "ft-stage";
    stage.innerHTML = `<div class="ft-ring"></div><div class="ft-swarm"></div>` +
      `<svg class="ft-check" viewBox="-100 -100 200 200"><path d="${CHECK}"/></svg>`;
    root.appendChild(stage);
    const swarm = stage.querySelector(".ft-swarm");
    const svg = stage.querySelector(".ft-check");
    const path = svg.querySelector("path");
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    if (calm) {
      card.style.visibility = "hidden";
      svg.style.opacity = 1;
      await wait(700);
    } else {
      // Swap each light for a dot that starts exactly where the light is.
      const cx = innerWidth / 2, cy = innerHeight / 2;
      const at = (x, y, s) => `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${s.toFixed(3)})`;
      const dots = lights.map((light) => {
        const r = light.getBoundingClientRect();
        const x = r.left + r.width / 2 - cx, y = r.top + r.height / 2 - cy;
        const el = document.createElement("div");
        el.className = "ft-dot";
        el.style.cssText = `--c:${light.style.getPropertyValue("--c")};opacity:${getComputedStyle(light).opacity}`;
        el.style.transform = at(x, y, r.width / DOT);
        el.innerHTML = "<i></i><b></b>";
        swarm.appendChild(el);
        return { el, from: el.style.transform, angle: Math.atan2(y, x) };
      }).sort((a, b) => a.angle - b.angle);
      root.querySelector(".ft-bokeh").style.visibility = "hidden";

      animate(card, { opacity: 0, transform: "scale(0.86)" }, { duration: 0.28, ease: "easeIn" });
      animate(swarm, { transform: ["rotate(0deg)", "rotate(360deg)"] }, { duration: 1.05, ease: [0.45, 0, 0.2, 1] });
      const n = dots.length;
      await Promise.all(dots.map(({ el, from }, i) => {
        const a = -Math.PI + (i / n) * 2 * Math.PI;
        const o = { duration: 0.8, delay: i * 0.02, ease: [0.5, 0, 0.1, 1] };
        animate(el, { opacity: 1 }, o);
        animate(el.firstChild, { opacity: 0 }, { ...o, delay: o.delay + 0.3, duration: 0.5 });
        animate(el.lastChild, { opacity: 1 }, { ...o, delay: o.delay + 0.3, duration: 0.5 });
        return animate(el, { transform: [from, at(Math.cos(a) * 62, Math.sin(a) * 62, 1)] }, o);
      }));

      // Ring -> check. Dots sit evenly along the stroke, close enough to read as one line.
      const len = path.getTotalLength();
      animate(svg, { opacity: [0, 1] }, { duration: 0.2, delay: 0.5 }); // the smooth stroke takes over from the dots
      await Promise.all(dots.map(({ el }, i) => {
        const p = path.getPointAtLength((i / (n - 1)) * len);
        animate(el.lastChild, { backgroundColor: "#ff2d5f" }, { duration: 0.35 });
        return animate(el, { transform: at(p.x, p.y, 1) }, { type: spring, bounce: 0.25, duration: 0.6, delay: i * 0.018 });
      }));
      svg.style.opacity = 1;
      swarm.remove();
      animate(stage.querySelector(".ft-ring"), { transform: ["scale(0.3)", "scale(1.7)"], opacity: [0.7, 0] }, { duration: 0.7, ease: "easeOut" });
      await animate(svg, { transform: ["scale(1)", "scale(1.16)", "scale(1)"] }, { duration: 0.4, ease: "easeOut" });
      await wait(260);
      await animate(svg, { opacity: 0, transform: "scale(1.5)" }, { duration: 0.2, ease: "easeIn" });
    }

    // Hand over to a fresh card, with the lights flying out from the middle this time.
    stage.remove();
    card.getAnimations().forEach((x) => x.cancel());
    card.style.cssText = "";
    card.classList.add("ft-pop");
    const bokeh = root.querySelector(".ft-bokeh");
    bokeh.style.visibility = "";
    bokeh.innerHTML = bokehHtml();
    bokeh.querySelectorAll(".ft-light").forEach((l, i) => {
      l.style.setProperty("--dx", `${50 - LIGHTS[i][0]}vw`);
      l.style.setProperty("--dy", `${50 - LIGHTS[i][1]}vh`);
      l.style.setProperty("--d", "0s");
    });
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
    (overlay?.open ? overlay : document.documentElement).appendChild(t);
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

  window.addEventListener("keydown", (e) => {
    if (gate?.state === "confirming") {
      e.stopImmediatePropagation(); // keep YouTube's own shortcuts out of the question
      if (e.repeat) return e.preventDefault();
      const onCancel = document.activeElement?.dataset?.act === "no";
      if (e.key === "Escape" || (e.key === "Enter" && onCancel)) { e.preventDefault(); gate.cancel(); }
      else if (e.key === "Enter") { e.preventDefault(); gate.confirm(); }
      return;
    }
    // Match the physical key: on a Mac, Option+B types "∫", so e.key isn't "b".
    if (e.code !== "KeyB" || !e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.repeat) return;
    if (e.target.closest?.("input, textarea, [contenteditable='true']")) return; // typing
    const url = new URL(location.href);
    const id = url.pathname === "/watch" ? url.searchParams.get("v") : null;
    if (!id || gate?.key !== id || gate.state !== "allowed") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    confirmBlock(id);
  }, true);

  document.addEventListener("yt-navigate-start", route);
  document.addEventListener("yt-navigate-finish", route);
  window.addEventListener("popstate", route);
  setInterval(route, 200);
  route();
})();
