/* 莓好时光 · 弹幕服务匹配、缓存与轨道渲染引擎 */
(function () {
  const SETTINGS_KEY = "meihao.danmaku.settings";
  const MATCH_CACHE_KEY = "meihao.danmaku.matchCache";

  const DEFAULT_SETTINGS = {
    enabled: true,
    serviceUrl: "",
    fontSize: 22,
    opacity: 0.85,
    area: 0.75, // 0.25 | 0.5 | 0.75 | 1.0
    speed: 1.0
  };

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      return { ...DEFAULT_SETTINGS, ...(saved && typeof saved === "object" ? saved : {}) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(next) {
    const merged = { ...loadSettings(), ...next };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
    return merged;
  }

  function loadMatchCache() {
    try { return JSON.parse(localStorage.getItem(MATCH_CACHE_KEY) || "{}") || {}; }
    catch { return {}; }
  }

  function saveMatchCache(key, comments) {
    try {
      const cache = loadMatchCache();
      cache[key] = { at: Date.now(), comments: comments.slice(0, 3000) };
      const keys = Object.keys(cache);
      if (keys.length > 24) {
        keys.sort((a, b) => (cache[a].at || 0) - (cache[b].at || 0));
        for (let i = 0; i < keys.length - 24; i++) delete cache[keys[i]];
      }
      localStorage.setItem(MATCH_CACHE_KEY, JSON.stringify(cache));
    } catch { }
  }

  function clearCache() {
    localStorage.removeItem(MATCH_CACHE_KEY);
  }

  async function hostGet(url) {
    const raw = await window.__nativeAsync(JSON.stringify({
      method: "request",
      params: { url, method: "GET", headers: { Accept: "application/json,text/xml,*/*" }, proxy: "global", timeout: 15 }
    }));
    const resp = JSON.parse(raw);
    if (resp.statusCode < 200 || resp.statusCode >= 400) throw new Error("HTTP " + resp.statusCode);
    return String(resp.data || "");
  }

  function parseComments(rawText) {
    const text = String(rawText || "").trim();
    if (!text) return [];
    // DandanPlay JSON: { comments: [{ p: "time,mode,color,uid", m: "text" }] } or { danmuku: [[time, mode, color, uid, text]] }
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        const data = JSON.parse(text);
        const list = Array.isArray(data) ? data : (data.comments || data.danmuku || data.data || []);
        const out = [];
        for (const item of list) {
          if (Array.isArray(item)) {
            out.push({
              time: Number(item[0]) || 0,
              mode: item[1] === 5 || item[1] === "top" ? "top" : item[1] === 4 || item[1] === "bottom" ? "bottom" : "scroll",
              color: typeof item[2] === "string" ? item[2] : ("#" + (Number(item[2] || 0xffffff) & 0xffffff).toString(16).padStart(6, "0")),
              text: String(item[4] ?? item[1] ?? "")
            });
          } else if (item && typeof item === "object") {
            if (typeof item.p === "string") {
              const parts = item.p.split(",");
              const modeNum = Number(parts[1] || 1);
              const colNum = Number(parts[2] || 16777215);
              out.push({
                time: Number(parts[0]) || 0,
                mode: modeNum === 5 ? "top" : modeNum === 4 ? "bottom" : "scroll",
                color: "#" + (colNum & 0xffffff).toString(16).padStart(6, "0"),
                text: String(item.m || "")
              });
            } else {
              out.push({
                time: Number(item.time || 0),
                mode: item.mode || "scroll",
                color: item.color || "#ffffff",
                text: String(item.text || item.content || "")
              });
            }
          }
        }
        return out.filter((x) => x.text.trim()).sort((a, b) => a.time - b.time);
      } catch { }
    }
    // Bilibili XML <d p="time,mode,size,color,...">text</d>
    if (text.includes("<d ")) {
      try {
        const doc = new DOMParser().parseFromString(text, "text/xml");
        const nodes = [...doc.querySelectorAll("d")];
        return nodes.map((n) => {
          const parts = String(n.getAttribute("p") || "").split(",");
          const modeNum = Number(parts[1] || 1);
          const colNum = Number(parts[3] || 16777215);
          return {
            time: Number(parts[0]) || 0,
            mode: modeNum === 5 ? "top" : modeNum === 4 ? "bottom" : "scroll",
            color: "#" + (colNum & 0xffffff).toString(16).padStart(6, "0"),
            text: n.textContent || ""
          };
        }).filter((x) => x.text.trim()).sort((a, b) => a.time - b.time);
      } catch { }
    }
    return [];
  }

  async function matchAndFetch(title, episodeName) {
    const cfg = loadSettings();
    const base = String(cfg.serviceUrl || "").trim().replace(/\/+$/, "");
    if (!base) return { matched: false, comments: [], reason: "未配置弹幕服务地址" };

    const cacheKey = `${base}|${title}|${episodeName}`;
    const cached = loadMatchCache()[cacheKey];
    if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
      return { matched: true, comments: cached.comments, fromCache: true };
    }

    // DandanPlay compatible search -> comment fetch
    if (base.includes("{title}") || base.includes("{episode}")) {
      const url = base.replace(/\{title\}/g, encodeURIComponent(title)).replace(/\{episode\}/g, encodeURIComponent(episodeName));
      const raw = await hostGet(url);
      const comments = parseComments(raw);
      saveMatchCache(cacheKey, comments);
      return { matched: true, comments };
    }

    const searchUrl = `${base}/api/v2/search/episodes?anime=${encodeURIComponent(title)}&episode=${encodeURIComponent(episodeName || "1")}`;
    const searchRaw = await hostGet(searchUrl);
    let epId = null;
    try {
      const searchJson = JSON.parse(searchRaw);
      const firstAnime = (searchJson.animes || [])[0];
      const epList = firstAnime?.episodes || [];
      const epNumMatch = /\d+/.exec(String(episodeName || ""));
      const picked = epNumMatch
        ? epList.find((e) => String(e.episodeTitle || "").includes(epNumMatch[0])) || epList[0]
        : epList[0];
      epId = picked?.episodeId || null;
    } catch {
      const direct = parseComments(searchRaw);
      if (direct.length) {
        saveMatchCache(cacheKey, direct);
        return { matched: true, comments: direct };
      }
    }

    if (!epId) return { matched: false, comments: [], reason: "未匹配到对应剧集弹幕" };
    const commentRaw = await hostGet(`${base}/api/v2/comment/${encodeURIComponent(epId)}?withRelated=true`);
    const comments = parseComments(commentRaw);
    saveMatchCache(cacheKey, comments);
    return { matched: true, comments, episodeId: epId };
  }

  // ---- Runtime Renderer ----
  let comments = [];
  let cursor = 0;
  let rafId = 0;
  let lastTime = 0;
  let activeNodes = [];
  let lanesScroll = [];
  let lanesStatic = [];

  function layerEl() {
    return document.getElementById("danmakuLayer");
  }

  function clearLayer() {
    const layer = layerEl();
    if (layer) layer.innerHTML = "";
    activeNodes = [];
    lanesScroll = [];
    lanesStatic = [];
  }

  function spawnComment(c) {
    const layer = layerEl();
    const video = document.getElementById("video");
    if (!layer || !video) return;
    const cfg = loadSettings();
    if (!cfg.enabled) return;

    const w = layer.clientWidth || 800;
    const h = Math.max(120, Math.floor((layer.clientHeight || 450) * (Number(cfg.area) || 0.75)));
    const rowHeight = Math.max(24, (Number(cfg.fontSize) || 22) + 8);
    const maxRows = Math.max(2, Math.floor(h / rowHeight));
    const now = performance.now();

    const span = document.createElement("span");
    span.className = "danmaku-item";
    span.textContent = c.text;
    span.style.fontSize = `${Number(cfg.fontSize) || 22}px`;
    span.style.opacity = String(Number(cfg.opacity) || 0.85);
    span.style.color = c.color || "#ffffff";

    if (c.mode === "scroll") {
      let row = 0;
      for (let i = 0; i < maxRows; i++) {
        if (!lanesScroll[i] || lanesScroll[i] < now) { row = i; break; }
        if (i === maxRows - 1) return; // avoid overlap when dense
      }
      const durationMs = Math.max(3500, Math.round(7500 / (Number(cfg.speed) || 1)));
      span.style.top = `${row * rowHeight + 8}px`;
      span.style.left = `${w}px`;
      layer.appendChild(span);
      const width = span.offsetWidth || 120;
      const totalDist = w + width + 40;
      lanesScroll[row] = now + (durationMs * (width + 40) / totalDist);
      activeNodes.push({ el: span, mode: "scroll", start: now, duration: durationMs, startX: w, endX: -width - 20 });
    } else {
      let row = 0;
      for (let i = 0; i < maxRows; i++) {
        if (!lanesStatic[i] || lanesStatic[i] < now) { row = i; break; }
        if (i === maxRows - 1) return;
      }
      lanesStatic[row] = now + 3800;
      span.style.left = "50%";
      span.style.transform = "translateX(-50%)";
      span.style.top = c.mode === "top" ? `${row * rowHeight + 8}px` : `${Math.max(8, h - (row + 1) * rowHeight)}px`;
      layer.appendChild(span);
      activeNodes.push({ el: span, mode: "static", start: now, duration: 3800 });
    }
  }

  function tick(now) {
    const video = document.getElementById("video");
    const player = document.getElementById("player");
    if (!video || !player || player.classList.contains("hidden")) {
      rafId = 0;
      return;
    }
    const cfg = loadSettings();
    if (cfg.enabled && !video.paused && comments.length) {
      const cur = Number(video.currentTime) || 0;
      if (Math.abs(cur - lastTime) > 2.5) {
        clearLayer();
        cursor = comments.findIndex((c) => c.time >= cur);
        if (cursor < 0) cursor = comments.length;
      }
      lastTime = cur;
      while (cursor < comments.length && comments[cursor].time <= cur + 0.15) {
        if (cur - comments[cursor].time < 2.0) spawnComment(comments[cursor]);
        cursor += 1;
      }
    }
    // Advance active nodes
    for (let i = activeNodes.length - 1; i >= 0; i--) {
      const node = activeNodes[i];
      const elapsed = now - node.start;
      if (elapsed >= node.duration) {
        node.el.remove();
        activeNodes.splice(i, 1);
      } else if (node.mode === "scroll") {
        const progress = elapsed / node.duration;
        const x = node.startX + (node.endX - node.startX) * progress;
        node.el.style.transform = `translate3d(${x - node.startX}px, 0, 0)`;
      }
    }
    rafId = requestAnimationFrame(tick);
  }

  function start(list) {
    stop();
    comments = Array.isArray(list) ? list : [];
    const video = document.getElementById("video");
    const cur = Number(video?.currentTime) || 0;
    lastTime = cur;
    cursor = comments.findIndex((c) => c.time >= cur);
    if (cursor < 0) cursor = comments.length;
    if (!rafId) rafId = requestAnimationFrame(tick);
  }

  function stop() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    clearLayer();
    comments = [];
    cursor = 0;
  }

  window.__meihaoDanmaku = {
    loadSettings,
    saveSettings,
    clearCache,
    matchAndFetch,
    start,
    stop,
    getCount: () => comments.length,
    emitTest: () => {
      spawnComment({ time: 0, mode: "scroll", color: "#46d369", text: "莓好时光 · 弹幕渲染测试成功" });
      if (!rafId) rafId = requestAnimationFrame(tick);
    }
  };
})();
