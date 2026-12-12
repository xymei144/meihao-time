/* 莓好时光 · WeBox 原版全功能对齐扩展模块 */
(function () {
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const api = () => window.__meihao;

  const SEARCH_HISTORY_KEY = "meihao.searchHistory";
  const HIDDEN_FAV_KEY = "meihao.hiddenFavorites";
  const LIVE_REMINDERS_KEY = "meihao.liveReminders";
  const ASPECT_KEY = "meihao.aspectMode";
  const AUTO_ADVANCE_KEY = "meihao.autoAdvance";
  const VOD_AD_KEY = "meihao.vodAdFilter";
  const API_CACHE_MIN_KEY = "meihao.apiCacheMinutes";

  const scrollPositions = new Map();
  let lastViewKey = "home";
  let sleepDeadline = 0;
  let sleepAfterEp = false;
  let sleepTimerId = 0;
  let downloadPollId = 0;
  let audioMinimized = false;

  function hostSync(method, params = {}) {
    return JSON.parse(window.__nativeSync(JSON.stringify({ method, params })));
  }

  function hostAsync(method, params = {}) {
    return window.__nativeAsync(JSON.stringify({ method, params })).then((raw) => {
      if (typeof raw !== "string") return raw;
      try { return JSON.parse(raw); } catch { return raw; }
    });
  }

  function esc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function readJson(k, fb) {
    try { return JSON.parse(localStorage.getItem(k) || "null") ?? fb; } catch { return fb; }
  }

  function writeJson(k, v) {
    localStorage.setItem(k, JSON.stringify(v));
  }

  // =========================================================================
  // 1. 源管理增强（已收编至「更多 ▾」统一菜单，此处保持行内简洁）
  // =========================================================================
  function injectSourceRowExtras() {
    // 源操作按钮统一收编至 webox-parity.js 的「更多 ▾」磨玻璃菜单
  }

  // =========================================================================
  // 2. 搜索历史与搜索结果按源筛选
  // =========================================================================
  function recordSearchHistory(kw) {
    const q = String(kw || "").trim();
    if (!q) return;
    const list = readJson(SEARCH_HISTORY_KEY, []).filter((x) => x !== q);
    list.unshift(q);
    writeJson(SEARCH_HISTORY_KEY, list.slice(0, 15));
  }

  function setupSearchHistory() {
    const form = $("#searchForm");
    const input = $("#q");
    if (!form || !input || form.dataset.historyReady) return;
    form.dataset.historyReady = "1";
    form.style.position = "relative";

    const pop = document.createElement("div");
    pop.id = "searchHistoryPop";
    pop.className = "search-history-pop hidden";
    form.appendChild(pop);

    const renderPop = () => {
      const list = readJson(SEARCH_HISTORY_KEY, []);
      if (!list.length || document.body.dataset.view === "history" || document.body.dataset.view === "favorites") {
        pop.classList.add("hidden");
        return;
      }
      pop.innerHTML = `<div class="sh-head"><span>搜索历史</span><button type="button" class="text-button" id="shClear">清空</button></div>
        <div class="sh-chips">${list.map((w) => `<button type="button" class="sh-chip">${esc(w)}</button>`).join("")}</div>`;
      pop.classList.remove("hidden");
      $("#shClear", pop)?.addEventListener("click", (e) => {
        e.stopPropagation();
        writeJson(SEARCH_HISTORY_KEY, []);
        pop.classList.add("hidden");
      });
      $$(".sh-chip", pop).forEach((b) => {
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          input.value = b.textContent;
          pop.classList.add("hidden");
          recordSearchHistory(b.textContent);
          api()?.runSearch(b.textContent);
        });
      });
    };

    input.addEventListener("focus", renderPop);
    form.addEventListener("submit", () => {
      if (!["history", "favorites", "settings"].includes(document.body.dataset.view || "")) {
        recordSearchHistory(input.value);
      }
      pop.classList.add("hidden");
    });
    document.addEventListener("click", (e) => {
      if (!form.contains(e.target)) pop.classList.add("hidden");
    });
  }

  function applySearchSourceCardVisibility(el) {
    const hiddenByScope = el.dataset.scopeHidden === "1";
    const hiddenBySource = el.dataset.sourceHidden === "1";
    el.classList.toggle("hidden", hiddenByScope || hiddenBySource);
  }

  function cardSourceList(el) {
    const raw = el.dataset.sourceNames || el.dataset.sourceName || "";
    const list = raw.split("|").map((s) => s.trim()).filter(Boolean);
    return list.length ? list : ["其他"];
  }

  let searchSourceListenerBound = false;

  function enhanceSearchResultsFilter() {
    if (!searchSourceListenerBound) {
      searchSourceListenerBound = true;
      window.addEventListener("meihao:search-rendered", () => enhanceSearchResultsFilter());
      window.addEventListener("meihao:view-change", () => {
        if (document.body.dataset.view !== "search") $("#searchSourceBar")?.remove();
      });
    }

    const grid = $("#grid");
    if (!grid || document.body.dataset.view !== "search") {
      $("#searchSourceBar")?.remove();
      return;
    }
    const cards = $$(".item", grid);
    if (!cards.length) {
      $("#searchSourceBar")?.remove();
      return;
    }

    const counts = new Map();
    cards.forEach((el) => {
      for (const srcName of cardSourceList(el)) {
        counts.set(srcName, (counts.get(srcName) || 0) + 1);
      }
    });
    if (counts.size <= 1) {
      $("#searchSourceBar")?.remove();
      cards.forEach((el) => {
        el.dataset.sourceHidden = "0";
        applySearchSourceCardVisibility(el);
      });
      return;
    }

    const topEntries = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12);
    const sig = `${cards.length}|${topEntries.map(([n, c]) => `${n}:${c}`).join(",")}`;

    let bar = $("#searchSourceBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "searchSourceBar";
      bar.className = "filters search-source-bar";
      grid.parentElement.insertBefore(bar, grid);
    }
    if (bar.dataset.countSig === sig) return;
    const prevPick = $(".filter-chip.active", bar)?.dataset.src || "__all";
    const activePick = prevPick === "__all" || topEntries.some(([n]) => n === prevPick) ? prevPick : "__all";
    bar.dataset.countSig = sig;
    bar.innerHTML = `<button type="button" class="filter-chip ${activePick === "__all" ? "active" : ""}" data-src="__all">全部 (${cards.length})</button>` +
      topEntries.map(([name, cnt]) => `<button type="button" class="filter-chip ${activePick === name ? "active" : ""}" data-src="${esc(name)}">${esc(name)} (${cnt})</button>`).join("");

    const applySourcePick = (pick) => {
      $$(".filter-chip", bar).forEach((c) => c.classList.toggle("active", c.dataset.src === pick));
      $$(".item", grid).forEach((el) => {
        const sources = cardSourceList(el);
        const match = pick === "__all" || sources.includes(pick);
        el.dataset.sourceHidden = match ? "0" : "1";
        applySearchSourceCardVisibility(el);
      });
    };

    bar.onclick = (e) => {
      const btn = e.target.closest(".filter-chip");
      if (!btn) return;
      applySourcePick(btn.dataset.src);
    };
    applySourcePick(activePick);
  }

  // =========================================================================
  // 3. 隐藏收藏与浏览位置记忆
  // =========================================================================
  function hiddenFavSet() {
    return new Set(readJson(HIDDEN_FAV_KEY, []));
  }

  function decorateFavoritesView() {
    if (document.body.dataset.view !== "favorites") {
      $("#favHiddenToggle")?.remove();
      return;
    }
    const actions = $(".page-heading-actions");
    if (actions && !$("#favHiddenToggle")) {
      const showHidden = localStorage.getItem("meihao.showHiddenFav") === "1";
      const btn = document.createElement("button");
      btn.id = "favHiddenToggle";
      btn.type = "button";
      btn.className = "secondary-button";
      btn.textContent = showHidden ? "隐藏已折叠项" : "显示已隐藏收藏";
      btn.addEventListener("click", () => {
        const next = localStorage.getItem("meihao.showHiddenFav") === "1" ? "0" : "1";
        localStorage.setItem("meihao.showHiddenFav", next);
        btn.textContent = next === "1" ? "隐藏已折叠项" : "显示已隐藏收藏";
        api()?.renderFavorites();
      });
      actions.insertBefore(btn, actions.firstChild);
    }

    const hiddenSet = hiddenFavSet();
    const showHidden = localStorage.getItem("meihao.showHiddenFav") === "1";
    $$("#grid .item").forEach((el) => {
      const title = $(".item-title", el)?.textContent?.trim() || "";
      const isHidden = hiddenSet.has(title);
      el.classList.toggle("hidden", isHidden && !showHidden);
      if (!$(".fav-hide-btn", el)) {
        const hb = document.createElement("button");
        hb.type = "button";
        hb.className = "mini-button fav-hide-btn";
        hb.textContent = isHidden ? "取消隐藏" : "隐藏";
        hb.title = "隐藏/恢复此收藏条目";
        hb.addEventListener("click", (e) => {
          e.stopPropagation();
          const set = hiddenFavSet();
          if (set.has(title)) set.delete(title);
          else set.add(title);
          writeJson(HIDDEN_FAV_KEY, [...set]);
          decorateFavoritesView();
        });
        el.appendChild(hb);
      }
    });
  }

  window.addEventListener("meihao:view-change", (e) => {
    const main = $("#main");
    if (main) scrollPositions.set(lastViewKey, main.scrollTop);
    const d = e.detail || {};
    lastViewKey = d.view === "category" ? `cat:${d.category || ""}` : String(d.view || "home");
    requestAnimationFrame(() => {
      if (d.view !== "downloads") {
        $("#scanLocalDownloadsBtn")?.remove();
        $("#openDownloadsFolderBtn")?.remove();
      }
      const saved = scrollPositions.get(lastViewKey) || 0;
      if (main && saved > 0) main.scrollTop = saved;
      decorateFavoritesView();
      enhanceSearchResultsFilter();
    });
  });

  // =========================================================================
  // 4. 详情页增强（找片源、打开原网页、下载、海报大图灯箱）
  // =========================================================================
  function wireDetailExtras() {
    const poster = $("#detailPoster");
    if (poster && !poster.dataset.lightboxReady) {
      poster.dataset.lightboxReady = "1";
      poster.style.cursor = "zoom-in";
      poster.title = "点击查看大图";
      poster.addEventListener("click", () => {
        if (!poster.src) return;
        const lb = $("#posterLightbox");
        const img = $("#posterLightboxImg");
        if (!lb || !img) return;
        img.src = poster.src;
        lb.classList.remove("hidden");
      });
    }

    $("#posterLightbox")?.addEventListener("click", (e) => {
      if (e.target.id === "posterLightbox" || e.target.closest("[data-close-lightbox]")) {
        $("#posterLightbox").classList.add("hidden");
      }
    });

    const actions = $(".detail-actions");
    if (actions && !$("#detailResolveSource")) {
      const resolveBtn = document.createElement("button");
      resolveBtn.id = "detailResolveSource";
      resolveBtn.type = "button";
      resolveBtn.className = "secondary-button";
      resolveBtn.textContent = "找片源";
      resolveBtn.addEventListener("click", async () => {
        const M = api();
        const item = M?.state?.detail?.item;
        if (!item?.title) return;
        M.notice("正在跨源检索「" + item.title + "」…", false, 2200);
        await M.runSearch(item.title);
        $("#detail").classList.add("hidden");
      });
      actions.appendChild(resolveBtn);

      const extBtn = document.createElement("button");
      extBtn.id = "detailOpenExternal";
      extBtn.type = "button";
      extBtn.className = "secondary-button hidden";
      extBtn.textContent = "打开原网页";
      extBtn.addEventListener("click", () => {
        const M = api();
        const url = M?.state?.detail?.item?.externalUrl || M?.state?.detail?.candidates?.[M?.state?.detail?.candidateIndex || 0]?.detail?._externalUrl;
        if (!url) return;
        try { hostSync("shell.openExternal", { url }); } catch (err) { M?.notice("打开失败：" + (err?.message || err), true); }
      });
      actions.appendChild(extBtn);
    }

    // 详情下载按钮
    const dlBtn = $("#detailDownload");
    if (dlBtn && !dlBtn.dataset.wired) {
      dlBtn.dataset.wired = "1";
      dlBtn.disabled = false;
      dlBtn.addEventListener("click", () => triggerCurrentDownload());
    }
  }

  window.addEventListener("meihao:detail-open", (e) => {
    wireDetailExtras();
    const detail = e.detail?.detail;
    const url = detail?.item?.externalUrl || detail?.candidates?.[detail?.candidateIndex || 0]?.detail?._externalUrl;
    $("#detailOpenExternal")?.classList.toggle("hidden", !url);
  });

  async function triggerCurrentDownload() {
    const M = api();
    const detail = M?.state?.detail;
    if (!detail) return;
    const candidate = detail.candidates[detail.candidateIndex];
    const lineIndex = M.state.play ? M.state.play.lineIndex : (detail.lineIndex || 0);
    const epIndex = M.state.play ? M.state.play.episodeIndex : 0;
    const episode = candidate?.lines?.[lineIndex]?.episodes?.[epIndex];
    if (!episode) { M.notice("没有可下载的剧集", true); return; }
    if (candidate?.detail?._isLive || detail.item?.isLive) { M.notice("直播频道不支持离线下载", true); return; }

    try {
      M.notice("正在解析下载地址…", false, 2000);
      await M.resolveJsEpisode(candidate.source, episode);
      if (!episode.url || episode.url.startsWith("blob:")) {
        M.notice("当前源仅支持内存流播放，暂不支持直接下载", true, 3200);
        return;
      }
      if (episode.downloadable === false) {
        M.notice("内容源声明此片源不允许下载", true, 3000);
        return;
      }
      const isHls = episode.hls === true || /\.m3u8(\?|$)/i.test(episode.url);
      await hostAsync("download.start", {
        title: detail.item?.title || candidate.detail?.vod_name || "未命名",
        episodeName: episode.name || `第${epIndex + 1}集`,
        poster: detail.item?.poster || "",
        url: episode.url,
        headers: episode.headers || {},
        isHls
      });
      M.notice("已加入离线下载队列", false, 2400);
      pollDownloadsIfNeeded();
    } catch (err) {
      M.notice("下载启动失败：" + (err?.message || err), true, 3600);
    }
  }

  // =========================================================================
  // 5. 播放器增强（画面比例、截图、定时关闭、音轨字幕、弹幕、下载）
  // =========================================================================
  const ASPECT_MODES = [
    { key: "contain", label: "适应" },
    { key: "cover", label: "裁剪" },
    { key: "fill", label: "拉伸" }
  ];

  function applyAspect(mode) {
    const video = $("#video");
    const btn = $("#aspectBtn");
    const picked = ASPECT_MODES.find((m) => m.key === mode) || ASPECT_MODES[0];
    if (video) video.style.objectFit = picked.key;
    if (btn) btn.textContent = "比例:" + picked.label;
    localStorage.setItem(ASPECT_KEY, picked.key);
  }

  function wirePlayerExtras() {
    applyAspect(localStorage.getItem(ASPECT_KEY) || "contain");

    $("#aspectBtn")?.addEventListener("click", () => {
      const cur = localStorage.getItem(ASPECT_KEY) || "contain";
      const next = ASPECT_MODES[(ASPECT_MODES.findIndex((m) => m.key === cur) + 1) % ASPECT_MODES.length];
      applyAspect(next.key);
      api()?.notice("画面比例：" + next.label, false, 1500);
    });

    $("#screenshotBtn")?.addEventListener("click", () => {
      const video = $("#video");
      const M = api();
      if (!video || !video.videoWidth) { M?.notice("画面尚未就绪", true); return; }
      try {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/png");
        const title = M?.state?.detail?.item?.title || "MeiHaoTime";
        const saved = hostSync("screenshot.save", { dataUrl, title });
        M?.notice("已保存截图：" + saved, false, 3200);
      } catch (err) {
        M?.notice("截图失败（可能受跨域画面限制）：" + (err?.message || err), true, 3200);
      }
    });

    $("#sleepSelect")?.addEventListener("change", (e) => {
      const val = e.target.value;
      clearInterval(sleepTimerId);
      sleepDeadline = 0;
      sleepAfterEp = false;
      if (val === "episode") {
        sleepAfterEp = true;
        api()?.notice("已设为播完本集自动暂停", false, 2000);
      } else if (Number(val) > 0) {
        sleepDeadline = Date.now() + Number(val) * 60 * 1000;
        sleepTimerId = setInterval(() => {
          if (sleepDeadline && Date.now() >= sleepDeadline) {
            clearInterval(sleepTimerId);
            sleepDeadline = 0;
            $("#video")?.pause();
            if ($("#sleepSelect")) $("#sleepSelect").value = "0";
            api()?.notice("定时关闭时间已到，已暂停播放", false, 3200);
          }
        }, 1000);
        api()?.notice(`已设置 ${val} 分钟后暂停播放`, false, 2000);
      }
    });

    $("#playerDownload")?.addEventListener("click", () => triggerCurrentDownload());

    $("#audioTrackSelect")?.addEventListener("change", (e) => {
      const hls = api()?.state?.hls;
      if (hls) hls.audioTrack = Number(e.target.value);
    });
    $("#subtitleTrackSelect")?.addEventListener("change", (e) => {
      const hls = api()?.state?.hls;
      if (hls) hls.subtitleTrack = Number(e.target.value);
    });

    $("#danmakuToggle")?.addEventListener("click", async () => {
      const dm = window.__meihaoDanmaku;
      if (!dm) return;
      const cfg = dm.loadSettings();
      const next = dm.saveSettings({ enabled: !cfg.enabled });
      $("#danmakuToggle").classList.toggle("active", next.enabled);
      $("#danmakuToggle").textContent = next.enabled ? "弹幕:开" : "弹幕:关";
      if (!next.enabled) dm.stop();
      else await loadPlayerDanmaku();
    });

    $("#audioMinBtn")?.addEventListener("click", () => minimizeAudioPlayer());

    $("#playerCopyDiag")?.addEventListener("click", async () => {
      const M = api();
      const d = M?.state?.detail;
      const p = M?.state?.play;
      const cand = d?.candidates?.[d?.candidateIndex || 0];
      const line = cand?.lines?.[p?.lineIndex || 0];
      const ep = line?.episodes?.[p?.episodeIndex || 0];
      const logs = (() => { try { return hostSync("diagnostics.read") || ""; } catch { return ""; } })();
      const summary = [
        `影片: ${d?.item?.title || ""}`,
        `播放源: ${cand?.source?.name || "未知"}`,
        `线路: ${line?.name || "未知"}`,
        `剧集: ${ep?.name || ""}`,
        `地址: ${p?.currentUrl || ep?.url || ""}`,
        logs ? `\n最近日志:\n${logs.split(/\r?\n/).slice(-30).join("\n")}` : ""
      ].filter(Boolean).join("\n");
      try {
        await navigator.clipboard.writeText(summary);
        M?.notice("已复制当前播放诊断信息", false, 2000);
      } catch {
        M?.notice("复制诊断信息失败", true, 2000);
      }
    });
  }

  async function loadPlayerDanmaku() {
    const dm = window.__meihaoDanmaku;
    const M = api();
    if (!dm || !M?.state?.detail || !M?.state?.play) return;
    const cfg = dm.loadSettings();
    const btn = $("#danmakuToggle");
    if (btn) {
      btn.classList.toggle("active", cfg.enabled);
      btn.textContent = cfg.enabled ? "弹幕:开" : "弹幕:关";
    }
    if (!cfg.enabled || !cfg.serviceUrl) { dm.stop(); return; }
    const candidate = M.state.detail.candidates[M.state.detail.candidateIndex];
    const ep = candidate?.lines?.[M.state.play.lineIndex]?.episodes?.[M.state.play.episodeIndex];
    const title = M.state.detail.item?.title || candidate?.detail?.vod_name || "";
    try {
      const res = await dm.matchAndFetch(title, ep?.name || "");
      if (res.matched && res.comments.length) {
        dm.start(res.comments);
        M.notice(`已加载 ${res.comments.length} 条弹幕`, false, 1800);
      }
    } catch { }
  }

  window.addEventListener("meihao:hls-tracks", (e) => {
    const hls = e.detail?.hls;
    if (!hls) return;
    const aSel = $("#audioTrackSelect");
    const sSel = $("#subtitleTrackSelect");
    if (aSel) {
      const tracks = hls.audioTracks || [];
      aSel.classList.toggle("hidden", tracks.length <= 1);
      aSel.innerHTML = tracks.map((t, i) => `<option value="${i}">${esc(t.name || t.lang || ("音轨 " + (i + 1)))}</option>`).join("");
      if (tracks.length) aSel.value = String(Math.max(0, hls.audioTrack));
    }
    if (sSel) {
      const subs = hls.subtitleTracks || [];
      sSel.classList.toggle("hidden", !subs.length);
      sSel.innerHTML = `<option value="-1">关闭字幕</option>` + subs.map((t, i) => `<option value="${i}">${esc(t.name || t.lang || ("字幕 " + (i + 1)))}</option>`).join("");
      if (subs.length) sSel.value = String(hls.subtitleTrack);
    }
  });

  window.addEventListener("meihao:video-ended", () => {
    if (sleepAfterEp) {
      sleepAfterEp = false;
      if ($("#sleepSelect")) $("#sleepSelect").value = "0";
      $("#video")?.pause();
      api()?.notice("本集已播完，定时关闭生效", false, 3000);
    }
  });

  // =========================================================================
  // 6. 直播 EPG 节目单、回看、预约提醒与线路检查
  // =========================================================================
  function checkLiveReminders() {
    const list = readJson(LIVE_REMINDERS_KEY, []);
    const now = Math.floor(Date.now() / 1000);
    const keep = [];
    let changed = false;
    for (const r of list) {
      if (r.startTime <= now && now - r.startTime < 180) {
        api()?.notice(`直播预约提醒：「${r.channel}」${r.title} 即将开始`, false, 6000);
        changed = true;
      } else if (r.startTime > now) {
        keep.push(r);
      } else {
        changed = true;
      }
    }
    if (changed) writeJson(LIVE_REMINDERS_KEY, keep);
  }
  setInterval(checkLiveReminders, 30000);

  async function loadLiveEpg(candidate, lineIndex, episodeIndex) {
    const panel = $("#liveEpgBox");
    const tabLabel = $('label[for="asideTabEpg"]');
    const source = candidate?.source;
    const item = api()?.state?.detail?.item || {};

    if (source && api()?.isJsSource?.(source) && typeof source.meta?.liveProgrammes !== "boolean" && typeof api()?.jsMetadata === "function") {
      try {
        const meta = await api().jsMetadata(source);
        source.meta = {
          ...(source.meta || {}),
          id: String(meta.id || source.meta?.id || ""),
          title: String(meta.title || source.name || ""),
          version: String(meta.version || source.meta?.version || ""),
          icon: String(meta.icon || source.meta?.icon || ""),
          sourceCategory: String(meta.sourceCategory || source.manifest?.category || source.meta?.sourceCategory || ""),
          liveGuideUrl: String(meta.liveGuideUrl || ""),
          liveCatchupDays: Number(meta.liveCatchupDays || 0),
          liveProgrammes: !!meta.liveProgrammes
        };
        if (source.manifest && source.meta.sourceCategory && !source.manifest.category) {
          source.manifest.category = source.meta.sourceCategory;
        }
        api().saveSources?.();
      } catch { }
    }

    const isLive = !!(
      candidate?.detail?._isLive
      || item.isLive
      || source?.kind === "live"
      || source?.meta?.sourceCategory === "live"
      || source?.manifest?.category === "live"
    );
    if (tabLabel) tabLabel.classList.toggle("hidden", !isLive);
    if (!panel) return;
    if (!isLive) { panel.innerHTML = ""; return; }

    const ep = candidate?.lines?.[lineIndex]?.episodes?.[episodeIndex];
    const catchupDays = Number(candidate?.detail?._catchupDays || item.catchupDays || source?.meta?.liveCatchupDays || 0);

    panel.innerHTML = `<div class="epg-toolbar">
      <button type="button" class="mini-button" id="epgCheckLineBtn">线路测速</button>
      <span id="epgCheckStatus" style="font-size:12px;color:var(--muted);"></span>
    </div><div id="epgList" class="epg-list"><div class="loading">正在获取节目单…</div></div>`;

    $("#epgCheckLineBtn")?.addEventListener("click", async () => {
      const st = $("#epgCheckStatus");
      if (st) st.textContent = "检测中…";
      const t0 = performance.now();
      try {
        if (!ep?.url) await api()?.resolveJsEpisode(source, ep);
        const raw = await hostAsync("request", { url: ep.url, method: "GET", headers: ep.headers || {}, maxBytes: 4096, timeout: 8 });
        const ms = Math.round(performance.now() - t0);
        if (st) st.textContent = raw.statusCode >= 200 && raw.statusCode < 400 ? `可用 · ${ms}ms` : `HTTP ${raw.statusCode}`;
      } catch {
        if (st) st.textContent = "不可用";
      }
    });

    const listEl = $("#epgList");
    try {
      let programmes = [];
      if (api().isJsSource(source) && source.meta?.liveProgrammes) {
        const cid = String(item.vodId || candidate.detail?.vod_id || "").replace(/^webox:content:/, "");
        const decodedId = (() => { try { return decodeURIComponent(cid); } catch { return cid; } })();
        programmes = await api().jsCall(source, "programmes", { contentId: decodedId, refresh: false }, 15000);
      } else {
        const epgUrl = item.epgUrl || source?.epgUrl || source?.meta?.liveGuideUrl || "";
        if (epgUrl) {
          const urls = String(epgUrl).split(",").map((u) => u.trim()).filter(Boolean);
          for (const u of urls) {
            try {
              const xml = await api().fetchText(u, 18);
              const doc = new DOMParser().parseFromString(xml, "text/xml");
              const chIds = new Set();
              const targets = [item.tvgId, item.epgName, item.title].filter(Boolean).map((s) => String(s).toLowerCase());
              for (const ch of doc.querySelectorAll("channel")) {
                const cid = (ch.getAttribute("id") || "").toLowerCase();
                const names = [...ch.querySelectorAll("display-name")].map((n) => (n.textContent || "").trim().toLowerCase());
                if (targets.some((t) => cid === t || names.includes(t) || names.some((n) => n.includes(t)))) {
                  chIds.add(ch.getAttribute("id") || "");
                }
              }
              const parseXmltvDate = (s) => {
                const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?/.exec(String(s || "").trim());
                if (!m) return 0;
                const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] ? m[7].slice(0, 3) + ":" + m[7].slice(3) : "Z"}`;
                return Math.floor(Date.parse(iso) / 1000) || 0;
              };
              const nodes = [...doc.querySelectorAll("programme")].filter((n) => {
                const ch = n.getAttribute("channel") || "";
                if (chIds.size) return chIds.has(ch);
                return targets.some((t) => ch.toLowerCase().includes(t));
              }).slice(0, 80);
              if (nodes.length) {
                programmes = nodes.map((n, i) => ({
                  id: "xml-" + i + "-" + (n.getAttribute("start") || ""),
                  title: n.querySelector("title")?.textContent || "节目",
                  startTime: parseXmltvDate(n.getAttribute("start")),
                  endTime: parseXmltvDate(n.getAttribute("stop")),
                  catchup: catchupDays > 0
                })).filter((p) => p.startTime > 0);
                break;
              }
            } catch { }
          }
        }
      }
      if (!Array.isArray(programmes) || !programmes.length) {
        listEl.innerHTML = `<div class="aside-empty"><b>暂无节目单</b>当前频道未提供 EPG 数据</div>`;
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      const reminders = readJson(LIVE_REMINDERS_KEY, []);
      const weekNames = ["日", "一", "二", "三", "四", "五", "六"];
      const fmtDayKey = (ts) => {
        const d = new Date(ts * 1000);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      };
      const todayKey = fmtDayKey(now);
      const yesterdayKey = fmtDayKey(now - 86400);
      const fmtDayLabel = (ts, key) => {
        const d = new Date(ts * 1000);
        const md = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
        if (key === todayKey) return `今天 (${md})`;
        if (key === yesterdayKey) return `昨天 (${md})`;
        return `${md} 周${weekNames[d.getDay()]}`;
      };

      const groups = new Map();
      for (const p of programmes) {
        const key = fmtDayKey(p.startTime);
        if (!groups.has(key)) groups.set(key, { key, label: fmtDayLabel(p.startTime, key), list: [] });
        groups.get(key).list.push(p);
      }

      const dayList = [...groups.values()];
      const hasToday = dayList.some((g) => g.key === todayKey);
      listEl.innerHTML = "";

      dayList.forEach((group, gIdx) => {
        const details = document.createElement("details");
        details.className = "epg-day-group";
        if (group.key === todayKey || (!hasToday && gIdx === dayList.length - 1)) {
          details.open = true;
        }
        const summary = document.createElement("summary");
        summary.className = "epg-day-summary";
        summary.textContent = `${group.label} · ${group.list.length} 档`;
        details.appendChild(summary);

        const body = document.createElement("div");
        body.className = "epg-day-body";

        for (const p of group.list) {
          const st = new Date(p.startTime * 1000);
          const hhmm = String(st.getHours()).padStart(2, "0") + ":" + String(st.getMinutes()).padStart(2, "0");
          const isNow = p.startTime <= now && p.endTime > now;
          const m3uCatchupUrl = (!ep?.jsLink && ep?.catchup && p.endTime <= now && catchupDays > 0)
            ? (api().resolveM3uCatchupUrl?.(ep.url, ep.catchup, p.startTime, p.endTime) || "") : "";
          const canCatchup = catchupDays > 0 && p.endTime <= now && (ep?.jsLink || m3uCatchupUrl) && (p.catchup !== false);
          const isFuture = p.startTime > now;
          const reminded = reminders.some((r) => r.id === p.id);
          const row = document.createElement("div");
          row.className = "epg-row" + (isNow ? " live-now" : "");
          row.innerHTML = `<span class="epg-time">${hhmm}</span><span class="epg-title">${esc(p.title)}</span>`;
          if (canCatchup) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "mini-button";
            b.textContent = "回看";
            b.addEventListener("click", async () => {
              try {
                api().notice("正在加载回看流…", false, 2000);
                const curEp = candidate.lines[lineIndex].episodes[episodeIndex] || ep;
                const liveEpOrigin = curEp._liveOrigin || { ...curEp };
                let playUrl = m3uCatchupUrl;
                let headers = liveEpOrigin.headers || null;
                let processor = null;
                let mime = "";
                let allStreams = liveEpOrigin.allStreams || [];
                let isHlsStream = /\.m3u8(\?|$)/i.test(playUrl);
                let isCenc = false;
                let rawUrl = "";

                if (liveEpOrigin?.jsLink) {
                  const res = await api().jsCall(source, "play", { link: liveEpOrigin.jsLink, __wbStartTime: p.startTime, __wbEndTime: p.endTime, __wbPurpose: "playback" }, 30000);
                  const list = Array.isArray(res) ? res : [];
                  const pick = list.find((x) => x && typeof x.url === "string" && /^https?:\/\//i.test(x.url))
                    || list.find((x) => x && typeof x.manifest === "string" && x.manifest.startsWith("#EXTM3U"));
                  if (!pick) throw new Error("回看地址不可用");
                  allStreams = list;
                  headers = pick.headers && typeof pick.headers === "object" ? pick.headers : null;
                  processor = pick.processor && typeof pick.processor === "object" ? pick.processor : null;
                  mime = pick.mime || pick.mimeType || "";
                  if (pick.cenc && pick.url) {
                    const reg = window.__hostCall("media.registerCenc", {
                      url: pick.url,
                      headers: headers || {},
                      cenc: pick.cenc
                    });
                    rawUrl = pick.url;
                    playUrl = reg.url;
                    mime = "video/mp4";
                    isHlsStream = false;
                    isCenc = true;
                  } else if (pick.url) {
                    playUrl = pick.url;
                    isHlsStream = /\.m3u8(\?|$)/i.test(playUrl) || /mpegurl/i.test(mime);
                  } else if (pick.manifest) {
                    playUrl = api().manifestToBlobUrl(pick.manifest, pick.baseUrl);
                    isHlsStream = true;
                  }
                }
                if (!playUrl) throw new Error("回看地址不可用");
                const catchupDur = Math.max(0, (p.endTime || 0) - (p.startTime || 0));
                const playEpisodeCopy = {
                  ...liveEpOrigin,
                  _liveOrigin: liveEpOrigin,
                  url: playUrl,
                  rawUrl,
                  headers,
                  processor,
                  mime,
                  allStreams,
                  hls: isHlsStream,
                  isCenc,
                  isLive: false,
                  catchupDuration: catchupDur,
                  catchupStart: p.startTime,
                  catchupEnd: p.endTime
                };
                candidate.lines[lineIndex].episodes[episodeIndex] = playEpisodeCopy;
                if (api().state?.play) {
                  api().state.play.autoEngineFallbackTried = false;
                  api().state.play.failoverCount = 0;
                  api().state.play.virtualDuration = catchupDur;
                  api().state.play.seekOffset = 0;
                }
                api().playUrl(playUrl, 0, candidate, lineIndex, episodeIndex);
                let backBtn = $("#epgBackToLiveBtn");
                if (!backBtn) {
                  backBtn = document.createElement("button");
                  backBtn.id = "epgBackToLiveBtn";
                  backBtn.type = "button";
                  backBtn.className = "mini-button";
                  backBtn.textContent = "回直播";
                  panel.querySelector(".epg-toolbar")?.appendChild(backBtn);
                }
                backBtn.onclick = () => {
                  const restoredLive = { ...liveEpOrigin, isLive: true, catchupDuration: 0 };
                  candidate.lines[lineIndex].episodes[episodeIndex] = restoredLive;
                  if (api().state?.play) {
                    api().state.play.autoEngineFallbackTried = false;
                    api().state.play.failoverCount = 0;
                    api().state.play.virtualDuration = 0;
                    api().state.play.seekOffset = 0;
                  }
                  api().playUrl(restoredLive.url, 0, candidate, lineIndex, episodeIndex);
                  backBtn.remove();
                };
              } catch (err) {
                api().notice("回看失败：" + (err?.message || err), true);
              }
            });
            row.appendChild(b);
          } else if (isFuture) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "mini-button";
            b.textContent = reminded ? "已预约" : "预约";
            b.addEventListener("click", () => {
              const cur = readJson(LIVE_REMINDERS_KEY, []);
              const exists = cur.findIndex((r) => r.id === p.id);
              if (exists >= 0) {
                cur.splice(exists, 1);
                b.textContent = "预约";
              } else {
                if (cur.length >= 50) cur.shift();
                cur.push({ id: p.id, title: p.title, channel: item.title || source.name, startTime: p.startTime });
                b.textContent = "已预约";
              }
              writeJson(LIVE_REMINDERS_KEY, cur);
            });
            row.appendChild(b);
          } else if (isNow) {
            const tag = document.createElement("span");
            tag.className = "epg-now-tag";
            tag.textContent = "直播中";
            row.appendChild(tag);
          }
          body.appendChild(row);
        }
        details.appendChild(body);
        listEl.appendChild(details);
      });
      requestAnimationFrame(() => listEl.querySelector(".epg-row.live-now")?.scrollIntoView({ block: "center", behavior: "instant" }));
      const epgTab = $("#asideTabEpg");
      if (epgTab && !epgTab.dataset.epgScrollBound) {
        epgTab.dataset.epgScrollBound = "1";
        epgTab.addEventListener("change", () => {
          if (epgTab.checked) {
            requestAnimationFrame(() => $("#epgList .epg-row.live-now")?.scrollIntoView({ block: "center", behavior: "instant" }));
          }
        });
      }
    } catch {
      listEl.innerHTML = `<div class="aside-empty"><b>节目单加载失败</b>请稍后再试</div>`;
    }
  }

  // =========================================================================
  // 7. 音频后台迷你播放器
  // =========================================================================
  function minimizeAudioPlayer() {
    const M = api();
    if (!M?.state?.play) return;
    audioMinimized = true;
    $("#player").classList.add("hidden");
    document.body.classList.remove("player-mode");
    const dock = $("#audioMiniPlayer");
    if (!dock) return;
    dock.classList.remove("hidden");
    const item = M.state.detail?.item || {};
    $("#miniAudioTitle").textContent = item.title || "正在播放音频";
    $("#miniAudioSub").textContent = $("#playerSourceLabel")?.textContent || "";
    const img = $("#miniAudioCover");
    if (img) {
      if (item.poster) { img.src = item.poster; img.classList.remove("hidden"); }
      else img.classList.add("hidden");
    }
  }

  function wireMiniAudioPlayer() {
    $("#miniAudioPlay")?.addEventListener("click", () => {
      const v = $("#video");
      if (!v) return;
      if (v.paused) v.play().catch(() => { });
      else v.pause();
    });
    $("#miniAudioExpand")?.addEventListener("click", () => {
      audioMinimized = false;
      $("#audioMiniPlayer")?.classList.add("hidden");
      document.body.classList.add("player-mode");
      $("#player")?.classList.remove("hidden");
    });
    $("#miniAudioClose")?.addEventListener("click", () => {
      audioMinimized = false;
      $("#audioMiniPlayer")?.classList.add("hidden");
      api()?.closePlayer();
    });
    $("#video")?.addEventListener("timeupdate", () => {
      if (!audioMinimized) return;
      const v = $("#video");
      const dur = Number.isFinite(v.duration) ? v.duration : 0;
      const pct = dur > 0 ? Math.min(100, v.currentTime / dur * 100) : 0;
      const bar = $("#miniAudioBar");
      if (bar) bar.style.width = pct + "%";
      const btn = $("#miniAudioPlay");
      if (btn) btn.textContent = v.paused ? "▶" : "❚❚";
    });
  }

  async function renderAsideRecommendations(candidate) {
    const panel = $(".aside-panel-reco");
    const M = api();
    if (!panel || !M) return;
    const item = M.state?.detail?.item || {};
    const isLive = !!(candidate?.detail?._isLive || item.isLive);
    panel.innerHTML = "";

    let recs = [];
    if (isLive) {
      const sourceId = candidate?.source?.id || item.sourceId || "";
      let list = Array.isArray(M.state.liveChannelList) ? M.state.liveChannelList : [];
      if (!list.length && typeof M.loadLiveCategory === "function") {
        try {
          const loaded = await M.loadLiveCategory("全部");
          list = loaded?.items || [];
        } catch { }
      }
      const sameSource = sourceId ? list.filter((c) => c.sourceId === sourceId) : list;
      const pool = sameSource.length > 1 ? sameSource : list;
      recs = pool.filter((c) => c.title && c.title !== item.title).slice(0, 30);
    } else {
      if (candidate?.source && candidate.source.kind !== "tmdb" && typeof M.collectSameSourcePool === "function") {
        try {
          recs = (await M.collectSameSourcePool(candidate.source, item, candidate.detail)).slice(0, 12);
        } catch { }
      }
      if (!recs.length) {
        const tmdbRecs = item?._enrichedTmdb?.recommendations?.results;
        if (Array.isArray(tmdbRecs) && tmdbRecs.length) {
          const pseudo = { id: "tmdb", name: "TMDB", kind: "tmdb" };
          recs = tmdbRecs.slice(0, 12).map((r) => M.normalizeItem({
            vod_id: (r.media_type === "tv" ? "tv:" : "movie:") + r.id,
            vod_name: r.title || r.name || "未命名",
            vod_pic: r.poster_path ? `https://image.tmdb.org/t/p/w342${r.poster_path}` : "",
            vod_year: String(r.release_date || r.first_air_date || "").slice(0, 4),
            type_name: r.media_type === "tv" ? "电视剧" : "电影"
          }, pseudo));
        }
      }
      if (!recs.length) {
        const home = M.state?.homeCache;
        const pool = [
          ...(home?.latest || []),
          ...((home?.customRails || []).flatMap((r) => r.items || []))
        ];
        const targetCat = typeof M.classifySearchCategory === "function"
          ? M.classifySearchCategory({ ...item, typeName: candidate?.detail?.type_name || item?.typeName || "" })
          : "";
        const targetType = String(item?.typeName || "");
        const seen = new Set();
        const exactCat = [];
        const sameGenre = [];
        const other = [];
        for (const it of pool) {
          if (!it?.title || it.title === item.title || seen.has(it.title)) continue;
          seen.add(it.title);
          const itCat = typeof M.classifySearchCategory === "function" ? M.classifySearchCategory(it) : "";
          if (targetCat && targetCat !== "其他" && itCat === targetCat) exactCat.push(it);
          else if (targetType && String(it.typeName || "").includes(targetType)) sameGenre.push(it);
          else if (!targetCat || targetCat === "其他" || itCat === "其他") other.push(it);
        }
        recs = (exactCat.length ? exactCat : sameGenre.length ? sameGenre : other).slice(0, 12);
      }
    }

    if (!recs.length) {
      panel.innerHTML = `<div class="aside-empty"><b>暂无更多推荐</b>${isLive ? "同源下暂无其他直播频道" : "浏览更多分类或片源后会自动推荐"}</div>`;
      return;
    }

    const grid = document.createElement("div");
    grid.className = "reco-aside-list";
    for (const rec of recs) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "reco-aside-card";
      const thumb = rec.poster
        ? `<img alt="" loading="lazy">`
        : `<div class="reco-aside-ph">${esc((rec.title || "?").slice(0, 2))}</div>`;
      card.innerHTML = `${thumb}<b>${esc(rec.title || "未命名")}</b><span>${esc(rec.sourceName || rec.typeName || rec.year || "")}</span>`;
      const img = $("img", card);
      if (img && typeof M.bindPosterImage === "function") {
        M.bindPosterImage(img, rec, 0, null, () => {
          img.replaceWith(Object.assign(document.createElement("div"), {
            className: "reco-aside-ph",
            textContent: (rec.title || "?").slice(0, 2)
          }));
        });
      } else if (img && rec.poster) {
        img.src = rec.poster;
      }
      card.addEventListener("click", () => {
        if (isLive) {
          M.openDetail(rec, null, true);
        } else {
          M.closePlayer();
          M.openDetail(rec);
        }
      });
      grid.appendChild(card);
    }
    panel.appendChild(grid);
  }

  window.addEventListener("meihao:player-open", (e) => {
    audioMinimized = false;
    $("#audioMiniPlayer")?.classList.add("hidden");
    const d = e.detail || {};
    const isAudio = !!(d.candidate?.detail?._isAudio || api()?.state?.detail?.item?.audio);
    $("#audioMinBtn")?.classList.toggle("hidden", !isAudio);
    loadPlayerDanmaku();
    loadLiveEpg(d.candidate, d.lineIndex, d.episodeIndex);
    renderAsideRecommendations(d.candidate);
  });

  window.addEventListener("meihao:player-close", () => {
    audioMinimized = false;
    $("#audioMiniPlayer")?.classList.add("hidden");
    window.__meihaoDanmaku?.stop();
  });

  // =========================================================================
  // 8. 真实离线下载管理页
  // =========================================================================
  function fmtBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
    return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  }

  async function renderDownloadsView() {
    const M = api();
    if (!M) return;
    $("#pageTitle").textContent = "下载";
    $("#pageSubtitle").textContent = "离线缓存到本地的视频与音频";
    $("#typeFilters").innerHTML = "";
    $("#more").classList.add("hidden");

    const actions = $(".page-heading-actions");
    if (actions && !$("#openDownloadsFolderBtn")) {
      const scanBtn = document.createElement("button");
      scanBtn.id = "scanLocalDownloadsBtn";
      scanBtn.type = "button";
      scanBtn.className = "secondary-button";
      scanBtn.textContent = "找回本地下载";
      scanBtn.addEventListener("click", () => {
        const res = hostSync("download.scanLocal");
        const count = res?.recovered || 0;
        M.notice(count ? `已找回 ${count} 个本地离线文件` : "未发现新增本地文件", false, 2200);
        renderDownloadsView();
      });
      actions.appendChild(scanBtn);

      const btn = document.createElement("button");
      btn.id = "openDownloadsFolderBtn";
      btn.type = "button";
      btn.className = "secondary-button";
      btn.textContent = "打开下载目录";
      btn.addEventListener("click", () => hostSync("download.openFolder"));
      actions.appendChild(btn);
    }

    const list = hostSync("download.list") || [];
    $("#resultCount").textContent = `共 ${list.length} 项`;
    const grid = $("#grid");
    if (!list.length) {
      grid.innerHTML = `<div class="empty"><b>还没有离线下载任务</b>在影片详情页或播放器点击「下载」即可离线缓存，或点击右上角「找回本地下载」</div>`;
      return;
    }

    grid.innerHTML = `<div class="downloads-list">${list.map((t) => {
      const statusText = t.status === "completed" ? "已完成"
        : t.status === "downloading" ? `下载中 ${t.progress}%`
          : t.status === "paused" ? `已暂停 ${t.progress}%`
            : t.status === "failed" ? ("失败: " + (t.error || "错误"))
              : "已取消";
      const sizeText = t.totalBytes > 0 ? `${fmtBytes(t.downloadedBytes)} / ${fmtBytes(t.totalBytes)}` : fmtBytes(t.downloadedBytes);
      return `<div class="download-card" data-dl-id="${esc(t.id)}">
        <div class="dl-main">
          <div class="dl-title">${esc(t.title)} · ${esc(t.episodeName)}${t.isAudio ? ' <span class="source-kind">音频</span>' : ""}</div>
          <div class="dl-meta">${esc(statusText)} · ${esc(sizeText)}</div>
          <div class="progress-line"><span style="width:${t.status === "completed" ? 100 : t.progress}%"></span></div>
        </div>
        <div class="dl-actions">
          ${t.status === "completed" ? `<button type="button" class="primary-button dl-play" data-id="${esc(t.id)}">${t.isAudio ? "离线收听" : "离线播放"}</button>` : ""}
          ${t.status === "downloading" ? `<button type="button" class="mini-button dl-pause" data-id="${esc(t.id)}">暂停</button>` : ""}
          ${(t.status === "paused" || t.status === "failed" || t.status === "cancelled") ? `<button type="button" class="mini-button dl-resume" data-id="${esc(t.id)}">继续下载</button>` : ""}
          ${t.status === "downloading" ? `<button type="button" class="mini-button dl-cancel" data-id="${esc(t.id)}">取消</button>` : ""}
          <button type="button" class="mini-button danger dl-remove" data-id="${esc(t.id)}">删除</button>
        </div>
      </div>`;
    }).join("")}</div>`;

    $$(".dl-play", grid).forEach((b) => {
      b.addEventListener("click", () => {
        const task = list.find((x) => x.id === b.dataset.id);
        if (!task?.localUrl) return;
        const isAudio = !!task.isAudio || /\.(mp3|m4a|aac)(\?|$)/i.test(task.fileName || "");
        const candidate = {
          source: { id: "offline", name: "本地离线", kind: "json" },
          detail: { vod_name: task.title, vod_pic: task.poster || "", _isAudio: isAudio },
          lines: [{ name: "离线文件", episodes: [{ name: task.episodeName, url: task.localUrl, hls: false }] }],
          score: 100, stream: { ok: true, ms: 1 }
        };
        M.state.detail = { item: { key: "dl:" + task.id, title: task.title, poster: task.poster || "", audio: isAudio }, candidates: [candidate], candidateIndex: 0 };
        M.beginPlayback(0, 0, 0);
      });
    });
    $$(".dl-pause", grid).forEach((b) => {
      b.addEventListener("click", () => { hostSync("download.pause", { id: b.dataset.id }); renderDownloadsView(); });
    });
    $$(".dl-resume", grid).forEach((b) => {
      b.addEventListener("click", () => {
        hostSync("download.resume", { id: b.dataset.id });
        renderDownloadsView();
        pollDownloadsIfNeeded();
      });
    });
    $$(".dl-cancel", grid).forEach((b) => {
      b.addEventListener("click", () => { hostSync("download.cancel", { id: b.dataset.id }); renderDownloadsView(); });
    });
    $$(".dl-remove", grid).forEach((b) => {
      b.addEventListener("click", () => { hostSync("download.remove", { id: b.dataset.id, deleteFile: true }); renderDownloadsView(); });
    });
  }

  function pollDownloadsIfNeeded() {
    if (downloadPollId) return;
    downloadPollId = setInterval(() => {
      const list = hostSync("download.list") || [];
      const active = list.some((t) => t.status === "downloading" || t.status === "queued");
      if (document.body.dataset.view === "downloads") renderDownloadsView();
      if (!active && document.body.dataset.view !== "downloads") {
        clearInterval(downloadPollId);
        downloadPollId = 0;
      }
    }, 1500);
  }

  window.__meihaoRenderDownloads = () => {
    renderDownloadsView();
    pollDownloadsIfNeeded();
  };

  // =========================================================================
  // 9. 设置页扩展（播放/弹幕/缓存/诊断日志/配置导出）
  // =========================================================================
  function injectSettingsCards() {
    const settings = $("#settings");
    if (!settings || $("#playbackDanmakuGroup")) return;

    const dm = window.__meihaoDanmaku;
    const dmCfg = dm ? dm.loadSettings() : { enabled: true, serviceUrl: "", fontSize: 22, opacity: 0.85, area: 0.75 };
    const autoAdv = localStorage.getItem(AUTO_ADVANCE_KEY) !== "0";
    const vodAd = localStorage.getItem(VOD_AD_KEY) === "1";
    const cacheMin = localStorage.getItem(API_CACHE_MIN_KEY) || "15";

    const pbGroup = document.createElement("div");
    pbGroup.id = "playbackDanmakuGroup";
    pbGroup.className = "ios-group";
    pbGroup.innerHTML = `
      <div class="ios-group-title">播放、弹幕与缓存</div>
      <div class="ios-card">
        <div class="setting-row"><div><b>自动连播下一集</b><span>当前集播完后自动续播下一集</span></div><input id="cfgAutoAdvance" type="checkbox" ${autoAdv ? "checked" : ""}></div>
        <div class="setting-row"><div><b>VOD 自动去广告（实验性）</b><span>过滤 HLS 切片中的异常跳变插播广告</span></div><input id="cfgVodAd" type="checkbox" ${vodAd ? "checked" : ""}></div>
        <div class="setting-row"><div><b>开启弹幕</b><span>播放视频时同步显示弹幕</span></div><input id="cfgDmEnabled" type="checkbox" ${dmCfg.enabled ? "checked" : ""}></div>
        <div class="source-add"><input id="cfgDmService" type="url" placeholder="弹幕服务地址（如 DandanPlay 接口或含 {title} 模板）" value="${esc(dmCfg.serviceUrl)}"><button id="cfgDmSave" class="secondary-button" type="button">保存弹幕</button><button id="cfgDmTest" class="mini-button" type="button">测试</button></div>
        <div class="setting-row"><div><b>弹幕字号 / 透明度 / 区域</b><span>实时作用于播放器画面</span></div>
          <div style="display:flex;gap:8px;flex:0 0 auto;flex-direction:row;">
            <select id="cfgDmSize" class="mini-select"><option value="18">小(18px)</option><option value="22">中(22px)</option><option value="26">大(26px)</option></select>
            <select id="cfgDmOpacity" class="mini-select"><option value="0.6">60%</option><option value="0.85">85%</option><option value="1">100%</option></select>
            <select id="cfgDmArea" class="mini-select"><option value="0.25">1/4屏</option><option value="0.5">半屏</option><option value="0.75">3/4屏</option><option value="1">全屏</option></select>
          </div>
        </div>
        <div class="setting-row"><div><b>接口缓存时效（分钟）</b><span>控制目录与列表缓存刷新周期，默认 15 分钟</span></div>
          <div style="display:flex;gap:8px;flex:0 0 auto;flex-direction:row;">
            <input id="cfgCacheMin" type="number" min="0" max="1440" value="${esc(cacheMin)}" style="width:74px;height:32px;border-radius:8px;background:var(--glass-input);border:1px solid var(--line);padding:0 8px;">
            <button id="cfgClearCacheBtn" class="secondary-button" type="button">清空缓存</button>
          </div>
        </div>
      </div>`;

    const diagGroup = document.createElement("div");
    diagGroup.id = "diagnosticsGroup";
    diagGroup.className = "ios-group";
    diagGroup.innerHTML = `
      <div class="ios-group-title">诊断日志与备份</div>
      <div class="ios-card">
        <div class="setting-row"><div><b>内容源配置备份</b><span>导出全部播放源为 JSON 或清理已停用源</span></div>
          <div style="display:flex;gap:8px;flex:0 0 auto;flex-direction:row;">
            <button id="exportSourcesBtn" class="secondary-button" type="button">导出备份</button>
            <button id="pruneDisabledBtn" class="mini-button danger" type="button">移除停用源</button>
          </div>
        </div>
        <div class="setting-row"><div><b>运行诊断日志</b><span>查看与排查播放器及 JS 源运行问题</span></div>
          <div style="display:flex;gap:8px;flex:0 0 auto;flex-direction:row;">
            <button id="diagRefreshBtn" class="mini-button" type="button">查看日志</button>
            <button id="diagCopyBtn" class="mini-button" type="button">复制</button>
            <button id="diagClearBtn" class="mini-button" type="button">清空</button>
            <button id="diagOpenDirBtn" class="mini-button" type="button">打开目录</button>
          </div>
        </div>
        <pre id="diagLogBox" class="diag-log-box hidden"></pre>
      </div>`;

    const aboutGroup = $("#group-about");
    settings.insertBefore(pbGroup, aboutGroup);
    settings.insertBefore(diagGroup, aboutGroup);

    $("#cfgDmSize").value = String(dmCfg.fontSize || 22);
    $("#cfgDmOpacity").value = String(dmCfg.opacity || 0.85);
    $("#cfgDmArea").value = String(dmCfg.area || 0.75);

    $("#cfgAutoAdvance").addEventListener("change", (e) => {
      localStorage.setItem(AUTO_ADVANCE_KEY, e.target.checked ? "1" : "0");
    });
    $("#cfgVodAd").addEventListener("change", (e) => {
      localStorage.setItem(VOD_AD_KEY, e.target.checked ? "1" : "0");
      api()?.notice("VOD 去广告将在下次播放生效", false, 1800);
    });
    const saveDmUi = () => {
      dm?.saveSettings({
        enabled: $("#cfgDmEnabled").checked,
        serviceUrl: $("#cfgDmService").value.trim(),
        fontSize: Number($("#cfgDmSize").value) || 22,
        opacity: Number($("#cfgDmOpacity").value) || 0.85,
        area: Number($("#cfgDmArea").value) || 0.75
      });
    };
    $("#cfgDmEnabled").addEventListener("change", saveDmUi);
    $("#cfgDmSize").addEventListener("change", saveDmUi);
    $("#cfgDmOpacity").addEventListener("change", saveDmUi);
    $("#cfgDmArea").addEventListener("change", saveDmUi);
    $("#cfgDmSave").addEventListener("click", () => { saveDmUi(); api()?.notice("弹幕配置已保存", false, 1800); });
    $("#cfgDmTest").addEventListener("click", () => { saveDmUi(); dm?.emitTest(); api()?.notice("已发送测试弹幕（播放页可见）", false, 2000); });

    $("#cfgCacheMin").addEventListener("change", (e) => {
      localStorage.setItem(API_CACHE_MIN_KEY, String(Math.max(0, Number(e.target.value) || 15)));
    });
    $("#cfgClearCacheBtn").addEventListener("click", () => {
      localStorage.removeItem("meihao.catalogs.v1");
      dm?.clearCache();
      api().state.catalogs.clear();
      api().state.homeCache = null;
      api().notice("接口与弹幕缓存已清空", false, 2000);
    });

    $("#exportSourcesBtn").addEventListener("click", () => {
      const data = {
        name: "MeiHaoTime Backup",
        exportedAt: new Date().toISOString(),
        sources: api().state.sources.map((s) => ({ name: s.name, type: s.kind === "json" ? "vod" : s.kind, url: s.url || "", enabled: s.enabled }))
      };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `meihao-sources-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
    $("#pruneDisabledBtn").addEventListener("click", () => {
      const M = api();
      const before = M.state.sources.length;
      M.state.sources = M.state.sources.filter((s) => s.enabled || s.builtin);
      M.saveSources();
      M.renderSourceList();
      M.notice(`已移除 ${before - M.state.sources.length} 个停用源`, false, 2000);
    });

    $("#diagRefreshBtn").addEventListener("click", () => {
      const box = $("#diagLogBox");
      box.textContent = hostSync("diagnostics.read") || "(日志为空)";
      box.classList.remove("hidden");
      box.scrollTop = box.scrollHeight;
    });
    $("#diagCopyBtn").addEventListener("click", async () => {
      const text = hostSync("diagnostics.read") || "";
      try { await navigator.clipboard.writeText(text); api()?.notice("已复制诊断日志", false, 1800); }
      catch { api()?.notice("复制失败", true); }
    });
    $("#diagClearBtn").addEventListener("click", () => {
      hostSync("diagnostics.clear");
      const box = $("#diagLogBox");
      if (box) box.textContent = "(日志已清空)";
      api()?.notice("诊断日志已清空", false, 1800);
    });
    $("#diagOpenDirBtn").addEventListener("click", () => hostSync("diagnostics.openDir"));
  }

  // =========================================================================
  // 10. 启动挂载与 DOM 观察
  // =========================================================================
  function bootWeBoxFeatures() {
    setupSearchHistory();
    wirePlayerExtras();
    wireMiniAudioPlayer();
    injectSettingsCards();
    injectSourceRowExtras();

    const obs = new MutationObserver(() => {
      injectSourceRowExtras();
      decorateFavoritesView();
      enhanceSearchResultsFilter();
    });
    if ($("#sourceList")) obs.observe($("#sourceList"), { childList: true });
    if ($("#grid")) obs.observe($("#grid"), { childList: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootWeBoxFeatures);
  else bootWeBoxFeatures();
})();
