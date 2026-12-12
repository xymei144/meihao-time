/* 莓好时光 · WeBox 0.2.1/0.1.20 全量功能对齐模块（第1+2批） */
(function () {
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const api = () => window.__meihao;

  const BROWSE_HISTORY_KEY = "meihao.browseHistory.v1";
  const BROWSE_HISTORY_ENABLED_KEY = "meihao.browseHistoryEnabled";
  const HOME_SECTIONS_KEY = "meihao.homeSections.v1";
  const SOURCE_APPEARANCE_KEY = "meihao.sourceAppearance.v1";
  const LIVE_RECENT_KEY = "meihao.liveRecent.v1";
  const LIVE_AUTO_FULL_KEY = "meihao.liveAutoFullscreen";
  const THEME_KEY = "meihao.themeMode";
  const DENSITY_KEY = "meihao.cardDensity";
  const BUFFER_SEC_KEY = "meihao.bufferSeconds";
  const LAST_AUDIO_KEY = "meihao.lastAudio.v1";
  const LIVE_CHECK_AT_KEY = "meihao.liveSubAutoCheckedAt";
  const FAV_FILTER_KEY = "meihao.favFilterType";
  const FAV_SORT_KEY = "meihao.favSortMode";
  const SEARCH_SCOPE_KEY = "meihao.searchScopeTab";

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

  function fmtBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
    return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  }

  function createModal(title, bodyHtml, width = 560) {
    $("#parityModalBackdrop")?.remove();
    const wrap = document.createElement("div");
    wrap.id = "parityModalBackdrop";
    wrap.className = "parity-modal-backdrop";
    wrap.innerHTML = `
      <div class="parity-modal" style="max-width:${width}px;">
        <div class="parity-modal-head">
          <h3>${esc(title)}</h3>
          <button type="button" class="mini-button" data-close-parity>关闭</button>
        </div>
        <div class="parity-modal-body">${bodyHtml}</div>
      </div>`;
    document.body.appendChild(wrap);
    const close = () => wrap.remove();
    wrap.addEventListener("click", (e) => {
      if (e.target === wrap || e.target.closest("[data-close-parity]")) close();
    });
    return { wrap, body: $(".parity-modal-body", wrap), close };
  }

  // =========================================================================
  // 1. 低调私密空间入口 + 跨空间内容源自动接收
  // =========================================================================
  function initSpaceShell() {
    let info;
    try { info = hostSync("space.info"); } catch { return; }
    if (!info) return;
    document.body.dataset.space = info.space || "primary";
    if (info.isSecond) {
      document.title = "莓好时光 · 第二空间";
    }

    // 启动时接收从另一空间转移/复制过来的内容源
    try {
      const incoming = hostSync("space.consumeIncomingSources") || [];
      if (Array.isArray(incoming) && incoming.length && api()?.state?.sources) {
        const M = api();
        let added = 0;
        for (const src of incoming) {
          if (!src || typeof src !== "object") continue;
          const dup = M.state.sources.some((s) => (src.url && s.url === src.url) || (src.manifest?.id && s.manifest?.id === src.manifest.id));
          if (!dup) {
            M.state.sources.push({ ...src, id: "src_" + Date.now() + "_" + Math.floor(Math.random() * 10000) });
            added++;
          }
        }
        if (added > 0) {
          M.saveSources();
          M.renderSourceList();
          M.notice(`已从另一空间接收 ${added} 个内容源`, false, 3000);
        }
      }
    } catch { }

    // 仅在「关于」最底部低调加入一行私密空间入口
    const aboutCard = $("#group-about .ios-card");
    if (aboutCard && !$("#discreteSpaceRow")) {
      const row = document.createElement("div");
      row.id = "discreteSpaceRow";
      row.className = "setting-row";
      row.innerHTML = `
        <div><b>私密空间</b><span>${info.isSecond ? "当前处于私密空间（数据与主空间完全隔离）" : "独立隔离的内容源与观看历史工作区"}</span></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="mini-button" id="switchSpaceBtn">${info.isSecond ? "返回主空间" : "进入私密空间"}</button>
          <button type="button" class="mini-button" id="openBothSpaceBtn">双开窗口</button>
          ${info.isSecond ? "" : `<button type="button" class="mini-button danger" id="clearSecondSpaceBtn">清理</button>`}
        </div>`;
      aboutCard.appendChild(row);

      $("#switchSpaceBtn")?.addEventListener("click", () => {
        hostSync("space.switch", { target: info.isSecond ? "primary" : "second", keepOpen: false });
      });
      $("#openBothSpaceBtn")?.addEventListener("click", () => {
        hostSync("space.switch", { target: info.isSecond ? "primary" : "second", keepOpen: true });
        api()?.notice(info.isSecond ? "已打开主空间窗口" : "已打开私密空间窗口", false, 2000);
      });
      $("#clearSecondSpaceBtn")?.addEventListener("click", () => {
        if (!confirm("确定清空私密空间的全部内容源、收藏、历史与下载？该操作不可撤销。")) return;
        const res = hostSync("space.clear");
        api()?.notice(res?.message || "操作完成", !res?.ok, 3000);
      });
    }
  }

  // =========================================================================
  // 2. 外观主题（暗夜 / 浅色 / 跟随系统）与卡片密度（标准 / 紧凑）
  // =========================================================================
  function applyAppearancePrefs() {
    const mode = localStorage.getItem(THEME_KEY) || "dark";
    let resolved = mode;
    if (mode === "system") {
      resolved = window.matchMedia?.("(prefers-color-scheme: light)")?.matches ? "light" : "dark";
    }
    document.documentElement.dataset.theme = resolved;
    const density = localStorage.getItem(DENSITY_KEY) || "standard";
    document.body.classList.toggle("density-compact", density === "compact");
  }

  function enhanceGeneralAppearanceCard() {
    const general = $("#group-general .ios-card");
    if (!general || $("#cfgThemeMode")) return;
    const theme = localStorage.getItem(THEME_KEY) || "dark";
    const density = localStorage.getItem(DENSITY_KEY) || "standard";
    const browseOn = localStorage.getItem(BROWSE_HISTORY_ENABLED_KEY) !== "0";
    general.innerHTML = `
      <div class="setting-row">
        <div><b>外观主题</b><span>切换暗夜磨砂、浅色磨砂或跟随 Windows 系统</span></div>
        <select id="cfgThemeMode" class="mini-select">
          <option value="dark">暗夜磨砂</option>
          <option value="light">浅色磨砂</option>
          <option value="system">跟随系统</option>
        </select>
      </div>
      <div class="setting-row">
        <div><b>海报卡片密度</b><span>紧凑模式可在大屏每行展示更多卡片</span></div>
        <select id="cfgCardDensity" class="mini-select">
          <option value="standard">标准</option>
          <option value="compact">紧凑</option>
        </select>
      </div>
      <div class="setting-row">
        <div><b>记录浏览足迹</b><span>记录在发现/详情页看过的影片与频道</span></div>
        <input id="cfgBrowseHistOn" type="checkbox" ${browseOn ? "checked" : ""}>
      </div>`;
    $("#cfgThemeMode").value = theme;
    $("#cfgCardDensity").value = density;
    $("#cfgThemeMode").addEventListener("change", (e) => {
      localStorage.setItem(THEME_KEY, e.target.value);
      applyAppearancePrefs();
    });
    $("#cfgCardDensity").addEventListener("change", (e) => {
      localStorage.setItem(DENSITY_KEY, e.target.value);
      applyAppearancePrefs();
    });
    $("#cfgBrowseHistOn").addEventListener("change", (e) => {
      localStorage.setItem(BROWSE_HISTORY_ENABLED_KEY, e.target.checked ? "1" : "0");
    });
    window.matchMedia?.("(prefers-color-scheme: light)")?.addEventListener?.("change", () => {
      if ((localStorage.getItem(THEME_KEY) || "dark") === "system") applyAppearancePrefs();
    });
  }

  // =========================================================================
  // 3. Xtream Codes 直播登录导入
  // =========================================================================
  function injectXtreamImporter() {
    const srcCard = $("#group-sources .ios-card");
    const anchor = $("#importReport");
    if (!srcCard || !anchor || $("#xtreamImportBox")) return;
    const box = document.createElement("div");
    box.id = "xtreamImportBox";
    box.className = "xtream-import-box";
    box.innerHTML = `
      <div class="xtream-head"><b>Xtream Codes 直播账号绑定</b><span>自动读取直播分类、频道与 XMLTV / 回看配置</span></div>
      <div class="xtream-fields">
        <input id="xtreamServer" type="url" placeholder="服务器地址（如 http://example.com:8080）" autocomplete="off">
        <input id="xtreamUser" type="text" placeholder="用户名" autocomplete="off">
        <input id="xtreamPass" type="password" placeholder="密码" autocomplete="off">
        <input id="xtreamName" type="text" placeholder="订阅名称（选填）" autocomplete="off">
        <button id="xtreamConnectBtn" type="button" class="secondary-button">连接并导入</button>
      </div>`;
    srcCard.insertBefore(box, anchor);

    $("#xtreamConnectBtn")?.addEventListener("click", async () => {
      const server = $("#xtreamServer").value.trim().replace(/\/+$/, "");
      const user = $("#xtreamUser").value.trim();
      const pass = $("#xtreamPass").value.trim();
      const customName = $("#xtreamName").value.trim();
      if (!/^https?:\/\//i.test(server)) { api()?.notice("请填写有效的 http/https 服务器地址", true); return; }
      if (!user || !pass) { api()?.notice("请输入有效的 Xtream 用户名和密码", true); return; }

      const btn = $("#xtreamConnectBtn");
      btn.disabled = true;
      btn.textContent = "验证账号…";
      try {
        const playlist = await fetchXtreamAsM3u(server, user, pass);
        const hostName = new URL(server).hostname;
        const name = customName || `Xtream (${hostName})`;
        const M = api();
        const existing = M.state.sources.find((s) => s.xtreamConfig?.server === server && s.xtreamConfig?.user === user);
        if (existing) {
          existing.playlist = playlist;
          existing.name = name;
          existing.epgUrl = `${server}/xmltv.php?username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`;
          existing.enabled = true;
        } else {
          M.state.sources.push({
            id: "xtream_" + Date.now(),
            name,
            url: "",
            kind: "live",
            playlist,
            epgUrl: `${server}/xmltv.php?username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`,
            xtreamConfig: { server, user, pass },
            enabled: true,
            builtin: false
          });
        }
        M.saveSources();
        M.renderSourceList();
        M.notice(`Xtream 导入成功：${name}`, false, 3000);
        $("#xtreamPass").value = "";
      } catch (err) {
        api()?.notice("Xtream 导入失败：" + (err?.message || err), true, 4500);
      } finally {
        btn.disabled = false;
        btn.textContent = "连接并导入";
      }
    });
  }

  async function fetchXtreamAsM3u(server, user, pass) {
    const M = api();
    const qs = `username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`;
    const authText = await M.fetchText(`${server}/player_api.php?${qs}`, 20);
    const auth = JSON.parse(authText);
    if (!auth?.user_info || String(auth.user_info.auth) === "0") {
      throw new Error("Xtream 账号认证失败");
    }
    const [catsRaw, streamsRaw] = await Promise.all([
      M.fetchText(`${server}/player_api.php?${qs}&action=get_live_categories`, 20).catch(() => "[]"),
      M.fetchText(`${server}/player_api.php?${qs}&action=get_live_streams`, 25)
    ]);
    const catMap = new Map();
    for (const c of JSON.parse(catsRaw || "[]")) {
      catMap.set(String(c.category_id), String(c.category_name || "其他频道"));
    }
    const streams = JSON.parse(streamsRaw || "[]");
    if (!Array.isArray(streams) || !streams.length) throw new Error("该 Xtream 账号没有可用直播频道");
    const epgUrl = `${server}/xmltv.php?${qs}`;
    const lines = [`#EXTM3U x-tvg-url="${epgUrl}"`];
    for (const s of streams) {
      const id = s.stream_id;
      if (!id) continue;
      const name = String(s.name || `频道 ${id}`).replace(/[\r\n,]/g, " ");
      const group = (catMap.get(String(s.category_id)) || "Xtream 直播").replace(/"/g, "'");
      const logo = String(s.stream_icon || "").replace(/"/g, "");
      const tvgId = String(s.epg_channel_id || "").replace(/"/g, "");
      const days = Math.max(0, Number(s.tv_archive_duration || 0) || (s.tv_archive ? 3 : 0));
      const streamUrl = `${server}/live/${encodeURIComponent(user)}/${encodeURIComponent(pass)}/${id}.m3u8`;
      const catchupSource = `${server}/timeshift/${encodeURIComponent(user)}/${encodeURIComponent(pass)}/{duration}/{utc:yyyy-MM-dd:HH-mm}/${id}.ts`;
      const catchupAttr = days > 0 ? ` catchup="default" catchup-days="${days}" catchup-source="${catchupSource}"` : "";
      lines.push(`#EXTINF:-1 tvg-id="${tvgId}" tvg-name="${name.replace(/"/g, "'")}" tvg-logo="${logo}" group-title="${group}"${catchupAttr},${name}`);
      lines.push(streamUrl);
    }
    return lines.join("\n");
  }

  // =========================================================================
  // 4. 来源合集选择导入（多选弹窗）
  // =========================================================================
  window.__meihaoPickCollection = function (descriptors, label) {
    return new Promise((resolve) => {
      const M = api();
      const existingUrls = new Set((M?.state?.sources || []).map((s) => s.url).filter(Boolean));
      const modal = createModal(`来源合集共 ${descriptors.length} 个 · 只导入你选择的来源`, `
        <div class="collection-toolbar">
          <span style="color:var(--muted);font-size:12px;">来自：${esc(label || "配置")}</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="mini-button" id="colSelAll">全选</button>
            <button type="button" class="mini-button" id="colSelNew">仅选新源</button>
            <button type="button" class="mini-button" id="colSelNone">全不选</button>
          </div>
        </div>
        <div class="collection-list" id="collectionList">
          ${descriptors.map((d, i) => {
            const isDup = d.url && existingUrls.has(d.url);
            const title = d.name || d.fileName || d.url || ("内容源 " + (i + 1));
            const kindLabel = String(d.kind || "json").toUpperCase();
            return `<label class="collection-item">
              <input type="checkbox" class="col-chk" data-idx="${i}" ${isDup ? "" : "checked"}>
              <span class="source-kind">${esc(kindLabel)}</span>
              <span class="col-meta">
                <b>${esc(title)}${isDup ? ' <small style="color:var(--muted)">(已存在)</small>' : ""}</b>
                <small>${esc(d.url || d.fileName || "内置脚本")}</small>
              </span>
            </label>`;
          }).join("")}
        </div>
        <div class="parity-modal-foot">
          <button type="button" class="secondary-button" id="colCancel">取消</button>
          <button type="button" class="primary-button" id="colConfirm">导入所选</button>
        </div>`, 640);

      let settled = false;
      const done = (res) => { if (!settled) { settled = true; modal.close(); resolve(res); } };
      const updateBtn = () => {
        const cnt = $$(".col-chk:checked", modal.body).length;
        $("#colConfirm", modal.body).textContent = `导入所选 (${cnt})`;
      };
      updateBtn();
      $$(".col-chk", modal.body).forEach((c) => c.addEventListener("change", updateBtn));
      $("#colSelAll", modal.body).addEventListener("click", () => { $$(".col-chk", modal.body).forEach((c) => { c.checked = true; }); updateBtn(); });
      $("#colSelNone", modal.body).addEventListener("click", () => { $$(".col-chk", modal.body).forEach((c) => { c.checked = false; }); updateBtn(); });
      $("#colSelNew", modal.body).addEventListener("click", () => {
        $$(".col-chk", modal.body).forEach((c) => {
          const d = descriptors[Number(c.dataset.idx)];
          c.checked = !(d?.url && existingUrls.has(d.url));
        });
        updateBtn();
      });
      $("#colCancel", modal.body).addEventListener("click", () => done([]));
      $("#colConfirm", modal.body).addEventListener("click", () => {
        const picked = $$(".col-chk:checked", modal.body).map((c) => descriptors[Number(c.dataset.idx)]).filter(Boolean);
        done(picked);
      });
      modal.wrap.querySelector("[data-close-parity]")?.addEventListener("click", () => done([]));
    });
  };

  // =========================================================================
  // 5. 自定义源名称与图标 + 重置匿名设备 + 源索引检查修复
  // =========================================================================
  function getSourceAppearances() {
    return readJson(SOURCE_APPEARANCE_KEY, {});
  }

  function applySourceAppearances() {
    const M = api();
    if (!M) return;
    const map = getSourceAppearances();
    const listBox = $("#sourceList");
    if (!listBox) return;
    $$(".source-row", listBox).forEach((row) => {
      const btn = $("[data-id]", row);
      const id = btn?.dataset?.id;
      if (!id) return;
      const source = M.findSource(id);
      if (!source) return;
      const app = map[id] || {};
      const nameBox = $(".source-name", row);
      if (nameBox) {
        const iconUrl = app.icon || source.manifest?.icon || (() => {
          try { return source.url ? new URL(source.url).origin + "/favicon.ico" : ""; } catch { return ""; }
        })();
        if (iconUrl && !$(".source-custom-icon", nameBox)) {
          const img = document.createElement("img");
          img.className = "source-custom-icon";
          img.src = iconUrl;
          img.alt = "";
          img.onerror = () => img.remove();
          nameBox.insertBefore(img, nameBox.firstChild);
        }
        if (app.name && nameBox.firstChild?.nodeType === 3) {
          nameBox.firstChild.textContent = app.name;
        }
      }
      const moreBtn = $('[data-action="more-menu"]', row);
      if (moreBtn && !moreBtn.dataset.wiredMenu) {
        moreBtn.dataset.wiredMenu = "1";
        moreBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openSourceActionMenu(source, moreBtn);
        });
      }
    });
  }

  function openSourceActionMenu(source, anchorBtn) {
    $("#sourceMoreMenu")?.remove();
    const M = api();
    const isSecond = document.body.dataset.space === "second";
    const targetSpace = isSecond ? "primary" : "second";
    const targetSpaceName = isSecond ? "主空间" : "私密空间";
    const proxyLabel = source.useProxy === true ? "切换代理（当前：强制代理）"
      : source.useProxy === false ? "切换代理（当前：直连）" : "切换代理（当前：跟随全局）";

    const menu = document.createElement("div");
    menu.id = "sourceMoreMenu";
    menu.className = "pc-menu";
    const rect = anchorBtn.getBoundingClientRect();
    menu.style.top = Math.min(window.innerHeight - 360, rect.bottom + 6) + "px";
    menu.style.right = Math.max(16, window.innerWidth - rect.right) + "px";

    const addItem = (label, onClick, cls = "") => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pc-menu-item " + cls;
      b.textContent = label;
      b.addEventListener("click", async () => { menu.remove(); await onClick(); });
      menu.appendChild(b);
    };
    const addSep = () => {
      const d = document.createElement("div");
      d.className = "pc-menu-sep";
      menu.appendChild(d);
    };

    if (source.enabled) {
      addItem("设为发现首页", () => {
        localStorage.setItem("discovery_source", source.id);
        M.state.homeCache = null;
        M.updateDiscoveryLabel();
        M.loadHome(true);
        M.notice(`已将「${source.name}」设为发现首页`, false, 2000);
      });
    }
    addItem(source.homeVisible === false ? "在首页换源列表显示" : "从首页换源列表隐藏", () => {
      source.homeVisible = source.homeVisible === false;
      M.saveSources();
      M.renderSourceList();
    });
    const idx = M.state.sources.indexOf(source);
    if (idx > 0) {
      addItem("上移优先级", () => {
        [M.state.sources[idx - 1], M.state.sources[idx]] = [M.state.sources[idx], M.state.sources[idx - 1]];
        M.saveSources(); M.renderSourceList();
      });
    }
    if (idx >= 0 && idx < M.state.sources.length - 1) {
      addItem("下移优先级", () => {
        [M.state.sources[idx], M.state.sources[idx + 1]] = [M.state.sources[idx + 1], M.state.sources[idx]];
        M.saveSources(); M.renderSourceList();
      });
    }
    addItem("自定义名称与图标", () => openSourceAppearanceModal(source));
    addItem(proxyLabel, () => {
      source.useProxy = source.useProxy === true ? false : source.useProxy === false ? null : true;
      M.saveSources();
      M.renderSourceList();
      M.notice(source.useProxy === true ? "该源将走代理" : source.useProxy === false ? "该源直连" : "该源跟随全局代理", false, 1800);
    });

    if (M.isJsSource(source)) {
      addSep();
      if (source.url && !source.builtin) {
        addItem("从订阅地址更新脚本", async () => {
          M.notice("正在更新 " + source.name + "…", false, 2000);
          try {
            const text = await M.fetchText(source.url, 20);
            source.previousRevision = { script: source.script || "", enc: source.enc || "", version: source.manifest?.version || "", at: Date.now() };
            if (/^WBXJS1\./.test(text.trim())) { source.enc = text.trim(); source.script = ""; }
            else { source.script = text; source.enc = ""; }
            source.meta = null;
            M.dropJsSandbox(source.id); M.saveSources(); await M.probeSource(source); M.renderSourceList();
            M.notice(source.name + " 已更新", false, 2200);
          } catch (err) { M.notice("更新失败：" + (err?.message || err), true); }
        });
      }
      if (source.previousRevision) {
        addItem("回滚到上一版本", async () => {
          const prev = source.previousRevision;
          source.script = prev.script || ""; source.enc = prev.enc || ""; source.previousRevision = null; source.meta = null;
          M.dropJsSandbox(source.id); M.saveSources(); await M.probeSource(source); M.renderSourceList();
          M.notice(source.name + " 已回滚", false, 2000);
        });
      }
      addItem("清理本地会话 Cookie", () => {
        const count = hostSync("storage.clearPrefix", { prefix: source.id });
        M.dropJsSandbox(source.id);
        M.notice(`已清除 ${source.name} 本地会话 (${count} 项)`, false, 2000);
      });
      addItem("重置匿名设备 ID", () => {
        const res = hostSync("source.resetAnonymousDevice", { prefix: source.id });
        M.dropJsSandbox(source.id);
        M.notice(`匿名设备已重置（${res?.removed || 0} 项），下次使用重新注册`, false, 2400);
      });
      addItem("网页登录 / 同步 Cookie", async () => {
        await openInteractiveSourceLogin(source);
      });
    }

    if (!source.builtin) {
      addSep();
      addItem(`移动到${targetSpaceName}`, () => {
        hostSync("space.transferSource", { targetSpace, source });
        M.removeSource(source.id);
        M.renderSourceList();
        M.state.homeCache = null;
        M.notice(`已将「${source.name}」移动到${targetSpaceName}`, false, 2400);
      });
      addItem(`复制到${targetSpaceName}`, () => {
        hostSync("space.transferSource", { targetSpace, source });
        M.notice(`已复制「${source.name}」到${targetSpaceName}`, false, 2200);
      });
      addSep();
      addItem("删除内容源", () => {
        M.removeSource(source.id);
        M.renderSourceList();
        M.state.homeCache = null;
        M.notice("已删除内容源", false, 1800);
      }, "danger");
    }

    document.body.appendChild(menu);
    setTimeout(() => {
      const closeOut = (e) => {
        if (!menu.contains(e.target) && e.target !== anchorBtn) {
          menu.remove();
          document.removeEventListener("click", closeOut);
        }
      };
      document.addEventListener("click", closeOut);
    }, 10);
  }

  function guessSourceLoginUrl(source) {
    try {
      const cfg = JSON.parse(localStorage.getItem("meihao.sourceSettings." + source.id) || "{}");
      for (const k of ["siteUrl", "baseUrl", "origin", "host", "url", "domain"]) {
        if (typeof cfg[k] === "string" && /^https?:\/\//i.test(cfg[k].trim())) return cfg[k].trim();
      }
    } catch { }
    let code = source.script || "";
    if (!code && source.enc) {
      try { code = hostSync("script.decrypt", { text: source.enc }) || ""; } catch { code = ""; }
    }
    const matches = [...code.matchAll(/https?:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:\/[^\s'"`\\)]*)?/g)].map((m) => m[0]);
    for (const u of matches) {
      if (/github|jsdelivr|cdnjs|unpkg|w3\.org|example\.com|tmdb\.org|themoviedb/i.test(u)) continue;
      try { return new URL(u).origin; } catch { }
    }
    return source.url && /^https?:\/\//i.test(source.url) ? (() => { try { return new URL(source.url).origin; } catch { return ""; } })() : "";
  }

  async function openInteractiveSourceLogin(source, opts = {}) {
    const M = api();
    const initialUrl = guessSourceLoginUrl(source);

    async function runLogin(targetUrl) {
      M?.notice(`正在打开「${source.name}」网页登录窗口…`, false, 2400);
      try {
        const res = await hostAsync("browser.openLogin", { url: targetUrl, sourceId: source.id });
        if (res?.cookiesSynced) {
          // 若脚本在配置项声明了 cookie / userAgent 字段，顺便自动填入对应设置
          try {
            const shell = await M.jsShell(source);
            const meta = JSON.parse(shell.metadata() || "{}");
            const globals = Array.isArray(meta?.globalParams) ? meta.globalParams : [];
            const cfgKey = "meihao.sourceSettings." + source.id;
            const curCfg = readJson(cfgKey, {});
            let updatedCfg = false;
            for (const g of globals) {
              const rawKey = String(g.nativeField?.key || "").trim();
              if (!rawKey) continue;
              if (/cookie/i.test(rawKey) && res.cookieHeader) { curCfg[rawKey] = res.cookieHeader; updatedCfg = true; }
              else if (/user[-_]?agent|^ua$/i.test(rawKey) && res.userAgent) { curCfg[rawKey] = res.userAgent; updatedCfg = true; }
            }
            if (updatedCfg) {
              localStorage.setItem(cfgKey, JSON.stringify(curCfg));
              shell.setSettings(JSON.stringify(curCfg));
            }
          } catch { }
          M.dropJsSandbox(source.id);
          source.enabled = true;
          source.forceAttempt = true;
          M.saveSources();
          M.notice(`已同步 ${res.cookieCount || 0} 条 Cookie，正在重新检测「${source.name}」…`, false, 2800);
          await M.probeSource(source);
          M.renderSourceList();
        }
      } catch (err) {
        M?.notice("网页登录未完成：" + (err?.message || err), true, 3600);
      }
    }

    if (opts?.direct && /^https?:\/\//i.test(initialUrl)) {
      await runLogin(initialUrl);
      return;
    }

    const modal = createModal(`网页登录 / 同步 Cookie · ${source.name}`, `
      <div class="parity-form">
        <p style="margin:0;color:var(--muted);font-size:12.5px;line-height:1.6;">
          适用于需要账号登录、Cloudflare 验证或人工验证的站点。点击下方按钮将弹出内置浏览器窗口（也可切换系统默认浏览器），请由您本人亲自完成登录或验证后点击「已完成验证」。
        </p>
        <label><span>站点登录网址</span><input id="loginUrlInput" type="url" placeholder="https://example.com" value="${esc(initialUrl)}"></label>
      </div>
      <div class="parity-modal-foot">
        <button type="button" class="secondary-button" data-close-parity>取消</button>
        <button type="button" class="primary-button" id="launchLoginWinBtn">打开登录窗口</button>
      </div>`, 500);

    $("#launchLoginWinBtn", modal.body).addEventListener("click", async () => {
      const targetUrl = $("#loginUrlInput", modal.body).value.trim();
      if (!/^https?:\/\//i.test(targetUrl)) {
        M?.notice("请填写有效的 http/https 网址", true);
        return;
      }
      modal.close();
      await runLogin(targetUrl);
    });
  }

  window.__meihaoOpenSourceLogin = openInteractiveSourceLogin;

  function openSourceAppearanceModal(source) {
    const map = getSourceAppearances();
    const cur = map[source.id] || {};
    const modal = createModal(`自定义源外观 · ${source.name}`, `
      <div class="parity-form">
        <label><span>显示名称（留空使用原名）</span><input id="appNameInput" type="text" value="${esc(cur.name || source.name)}"></label>
        <label><span>图标地址（留空自动获取站点 favicon）</span><input id="appIconInput" type="url" placeholder="https://..." value="${esc(cur.icon || "")}"></label>
      </div>
      <div class="parity-modal-foot">
        <button type="button" class="mini-button" id="appResetBtn">恢复默认</button>
        <button type="button" class="primary-button" id="appSaveBtn">保存</button>
      </div>`, 460);
    $("#appResetBtn", modal.body).addEventListener("click", () => {
      delete map[source.id];
      writeJson(SOURCE_APPEARANCE_KEY, map);
      modal.close();
      api()?.renderSourceList();
    });
    $("#appSaveBtn", modal.body).addEventListener("click", () => {
      const nextName = $("#appNameInput", modal.body).value.trim();
      const nextIcon = $("#appIconInput", modal.body).value.trim();
      if (nextName && nextName !== source.name) source.name = nextName;
      map[source.id] = { name: nextName, icon: nextIcon };
      writeJson(SOURCE_APPEARANCE_KEY, map);
      api()?.saveSources();
      api()?.renderSourceList();
      modal.close();
    });
  }

  // =========================================================================
  // 6. 完整数据备份与双向恢复（覆盖 / 合并）+ 缓存统计 + 许可/公告/索引维护
  // =========================================================================
  function sanitizeBackupSources(sources) {
    let strippedHeaders = false;
    const clean = sources.map((s) => {
      const copy = { ...s };
      if (copy.playlist && /cookie|authorization/i.test(copy.playlist)) {
        copy.playlist = copy.playlist.replace(/([|&])(cookie|authorization)=[^&\r\n]*/gi, "");
        strippedHeaders = true;
      }
      return copy;
    });
    return { clean, strippedHeaders };
  }

  function enhanceDiagnosticsBackupAndMaintenance() {
    const diagGroup = $("#diagnosticsGroup");
    if (!diagGroup || $("#restoreBackupBtn")) return;
    const card = $(".ios-card", diagGroup);
    if (!card) return;

    // 替换导出按钮行为 & 增加恢复备份
    const firstRow = $(".setting-row", card);
    if (firstRow) {
      const actions = firstRow.querySelector("div:last-child");
      if (actions) {
        const restoreBtn = document.createElement("button");
        restoreBtn.id = "restoreBackupBtn";
        restoreBtn.type = "button";
        restoreBtn.className = "secondary-button";
        restoreBtn.textContent = "恢复备份";
        const fileInp = document.createElement("input");
        fileInp.id = "restoreBackupInput";
        fileInp.type = "file";
        fileInp.accept = ".json";
        fileInp.hidden = true;
        actions.insertBefore(restoreBtn, actions.firstChild);
        actions.appendChild(fileInp);

        restoreBtn.addEventListener("click", () => fileInp.click());
        fileInp.addEventListener("change", async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const text = await f.text();
            if (text.length > 16 * 1024 * 1024) throw new Error("备份超过 16 MB 限制");
            const data = JSON.parse(text);
            if (!data || !Array.isArray(data.sources)) throw new Error("不支持的备份格式或版本");
            openRestoreChoiceModal(data);
          } catch (err) {
            api()?.notice("读取备份失败：" + (err?.message || err), true, 4000);
          }
        });
      }
    }

    // 重写导出按钮为完整备份
    const oldExport = $("#exportSourcesBtn");
    if (oldExport) {
      const newExport = oldExport.cloneNode(true);
      oldExport.replaceWith(newExport);
      newExport.textContent = "导出完整备份";
      newExport.addEventListener("click", () => {
        const M = api();
        const { clean, strippedHeaders } = sanitizeBackupSources(M.state.sources);
        const payload = {
          app: "MeiHaoTime",
          version: 2,
          exportedAt: new Date().toISOString(),
          sources: clean,
          favorites: M.readJson(M.STORE.favorites, []),
          history: M.readHistory(),
          browseHistory: readJson(BROWSE_HISTORY_KEY, []),
          hiddenFavorites: readJson("meihao.hiddenFavorites", []),
          liveReminders: readJson("meihao.liveReminders", []),
          homeSections: readJson(HOME_SECTIONS_KEY, []),
          sourceAppearance: readJson(SOURCE_APPEARANCE_KEY, {}),
          prefs: {
            discoverySource: localStorage.getItem("discovery_source") || "tmdb",
            blockedGenres: readJson("home_blocked_genres", []),
            tmdbUrl: localStorage.getItem("tmdb_url") || "",
            theme: localStorage.getItem(THEME_KEY) || "dark",
            density: localStorage.getItem(DENSITY_KEY) || "standard",
            bufferSeconds: localStorage.getItem(BUFFER_SEC_KEY) || "120",
            liveAutoFullscreen: localStorage.getItem(LIVE_AUTO_FULL_KEY) || "0",
            danmaku: window.__meihaoDanmaku?.loadSettings?.() || null
          }
        };
        const raw = JSON.stringify(payload, null, 2);
        if (raw.length > 16 * 1024 * 1024) {
          M.notice("备份体积超过 16 MB 限制", true);
          return;
        }
        const blob = new Blob([raw], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `meihao-backup-v2-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
        M.notice(strippedHeaders ? "备份已导出（已自动脱敏 Cookie 头）" : "完整备份已导出", false, 2600);
      });
    }

    // 分级缓存统计与视频缓冲设置
    const pbCard = $("#playbackDanmakuGroup .ios-card");
    if (pbCard && !$("#cacheStatsRow")) {
      const bufSec = localStorage.getItem(BUFFER_SEC_KEY) || "120";
      const extraHtml = document.createElement("div");
      extraHtml.innerHTML = `
        <div class="setting-row">
          <div><b>视频缓冲时长上限（秒）</b><span>HLS 预读缓冲上限（30 ~ 300 秒）</span></div>
          <input id="cfgBufferSec" type="number" min="30" max="300" value="${esc(bufSec)}" style="width:74px;height:32px;border-radius:8px;background:var(--glass-input);border:1px solid var(--line);padding:0 8px;">
        </div>
        <div class="setting-row" id="cacheStatsRow">
          <div><b>磁盘缓存占用与分级清理</b><span id="cacheStatsText">正在计算缓存占用…</span></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="mini-button" id="clrApiCacheBtn">清接口</button>
            <button type="button" class="mini-button" id="clrImgCacheBtn">清图片</button>
            <button type="button" class="mini-button" id="clrVidCacheBtn">清临时切片</button>
          </div>
        </div>`;
      pbCard.appendChild(extraHtml);

      const refreshStats = () => {
        try {
          const st = hostSync("cache.stats");
          $("#cacheStatsText").textContent = `下载目录 ${fmtBytes(st.downloadsBytes)}（临时分片 ${fmtBytes(st.partsBytes)}） · 图片/Web 缓存 ${fmtBytes(st.webViewCacheBytes)} · 状态库 ${fmtBytes(st.storeBytes)}`;
        } catch { }
      };
      refreshStats();

      $("#cfgBufferSec").addEventListener("change", (e) => {
        const val = Math.max(30, Math.min(300, Number(e.target.value) || 120));
        e.target.value = String(val);
        localStorage.setItem(BUFFER_SEC_KEY, String(val));
      });
      $("#clrApiCacheBtn").addEventListener("click", () => {
        hostSync("cache.clearType", { type: "api" });
        localStorage.removeItem("meihao.catalogs.v1");
        api()?.state.catalogs.clear();
        api().state.homeCache = null;
        refreshStats();
        api()?.notice("接口缓存已清理", false, 1800);
      });
      $("#clrImgCacheBtn").addEventListener("click", () => {
        hostSync("cache.clearType", { type: "image" });
        refreshStats();
        api()?.notice("图片磁盘缓存清理任务已发起", false, 2000);
      });
      $("#clrVidCacheBtn").addEventListener("click", () => {
        hostSync("cache.clearType", { type: "video" });
        refreshStats();
        api()?.notice("视频临时分片缓存已清理", false, 1800);
      });
    }

    // 索引检查 + 版本公告 + 开源许可
    const aboutCard = $("#group-about .ios-card");
    if (aboutCard && !$("#appMaintainRow")) {
      const info = (() => { try { return hostSync("app.buildInfo"); } catch { return { version: "0.4.0" }; } })();
      const verSpan = aboutCard.querySelector(".ios-row-value");
      if (verSpan && info?.version) verSpan.textContent = info.version;
      const row = document.createElement("div");
      row.id = "appMaintainRow";
      row.className = "setting-row";
      row.innerHTML = `
        <div><b>索引维护、更新公告与开源许可</b><span>修复重复源索引或查看内置许可说明</span></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="mini-button" id="repairSourceIdxBtn">检查索引</button>
          <button type="button" class="mini-button" id="releaseNoticeBtn">更新公告</button>
          <button type="button" class="mini-button" id="openLicensesBtn">开源许可</button>
        </div>`;
      aboutCard.appendChild(row);

      $("#repairSourceIdxBtn").addEventListener("click", repairSourceIndex);
      $("#releaseNoticeBtn").addEventListener("click", showReleaseNoticeModal);
      $("#openLicensesBtn").addEventListener("click", showLicensesModal);
    }
  }

  function openRestoreChoiceModal(data) {
    const M = api();
    const modal = createModal("恢复数据备份", `
      <p style="margin:0 0 12px;color:var(--muted);">检测到备份包含 <b>${data.sources.length}</b> 个内容源${Array.isArray(data.favorites) ? `、<b>${data.favorites.length}</b> 条收藏` : ""}${Array.isArray(data.history) ? `、<b>${data.history.length}</b> 条历史` : ""}。</p>
      <div class="parity-modal-foot" style="justify-content:space-between;">
        <button type="button" class="secondary-button" id="resCancel">取消</button>
        <div style="display:flex;gap:8px;">
          <button type="button" class="secondary-button" id="resMerge">合并恢复</button>
          <button type="button" class="primary-button" id="resOverwrite">覆盖恢复</button>
        </div>
      </div>`, 460);
    $("#resCancel", modal.body).addEventListener("click", modal.close);
    $("#resMerge", modal.body).addEventListener("click", () => applyBackupData(data, "merge", modal));
    $("#resOverwrite", modal.body).addEventListener("click", () => applyBackupData(data, "overwrite", modal));
  }

  function applyBackupData(data, mode, modal) {
    const M = api();
    if (mode === "overwrite") {
      M.state.sources = data.sources.filter(Boolean);
      if (Array.isArray(data.favorites)) M.writeJson(M.STORE.favorites, data.favorites);
      if (Array.isArray(data.history)) M.writeJson(M.STORE.history, data.history);
      if (Array.isArray(data.browseHistory)) writeJson(BROWSE_HISTORY_KEY, data.browseHistory);
      if (Array.isArray(data.hiddenFavorites)) writeJson("meihao.hiddenFavorites", data.hiddenFavorites);
      if (Array.isArray(data.liveReminders)) writeJson("meihao.liveReminders", data.liveReminders);
      if (Array.isArray(data.homeSections)) writeJson(HOME_SECTIONS_KEY, data.homeSections);
      if (data.sourceAppearance) writeJson(SOURCE_APPEARANCE_KEY, data.sourceAppearance);
    } else {
      const existingKeys = new Set(M.state.sources.map((s) => s.url || s.id));
      for (const s of data.sources) {
        if (s && !existingKeys.has(s.url || s.id)) { M.state.sources.push(s); existingKeys.add(s.url || s.id); }
      }
      if (Array.isArray(data.favorites)) {
        const curFav = M.readJson(M.STORE.favorites, []);
        const favSet = new Set(curFav.map((x) => x.key || x.title));
        for (const f of data.favorites) {
          if (f && !favSet.has(f.key || f.title)) curFav.push(f);
        }
        M.writeJson(M.STORE.favorites, curFav.slice(0, 300));
      }
      if (Array.isArray(data.history)) {
        const curHist = M.readHistory();
        const hSet = new Set(curHist.map((x) => x.title + "|" + (x.year || "")));
        for (const h of data.history) {
          if (h && !hSet.has(h.title + "|" + (h.year || ""))) curHist.push(h);
        }
        M.writeJson(M.STORE.history, curHist.slice(0, 100));
      }
    }
    if (data.prefs) {
      if (data.prefs.discoverySource) localStorage.setItem("discovery_source", data.prefs.discoverySource);
      if (data.prefs.theme) localStorage.setItem(THEME_KEY, data.prefs.theme);
      if (data.prefs.density) localStorage.setItem(DENSITY_KEY, data.prefs.density);
      if (data.prefs.bufferSeconds) localStorage.setItem(BUFFER_SEC_KEY, String(data.prefs.bufferSeconds));
      if (data.prefs.danmaku && window.__meihaoDanmaku) window.__meihaoDanmaku.saveSettings(data.prefs.danmaku);
    }
    M.saveSources();
    M.renderSourceList();
    applyAppearancePrefs();
    M.state.homeCache = null;
    M.loadHome(true);
    modal.close();
    M.notice(mode === "overwrite" ? "已覆盖恢复全部备份数据" : "已合并恢复备份数据", false, 2800);
  }

  function repairSourceIndex() {
    const M = api();
    const seenIds = new Set();
    const seenIdentity = new Set();
    const cleaned = [];
    let fixed = 0;
    for (const raw of M.state.sources) {
      if (!raw || typeof raw !== "object") { fixed++; continue; }
      const copy = { ...raw };
      if (!copy.id || seenIds.has(copy.id)) {
        copy.id = "src_" + Date.now() + "_" + Math.floor(Math.random() * 10000);
        fixed++;
      }
      seenIds.add(copy.id);
      const idKey = copy.manifest?.id ? `id:${copy.manifest.id}` : (copy.url ? `url:${copy.url}` : `local:${copy.id}`);
      if (copy.url || copy.manifest?.id) {
        if (seenIdentity.has(idKey)) { fixed++; continue; }
        seenIdentity.add(idKey);
      }
      cleaned.push(copy);
    }
    M.state.sources = cleaned;
    M.saveSources();
    M.renderSourceList();
    M.notice(fixed ? `索引检查完成：已修复/去重 ${fixed} 条异常记录` : "索引健康：未发现异常或重复源", false, 2600);
  }

  function showReleaseNoticeModal() {
    createModal("版本更新公告 · v0.4.0", `
      <div class="notice-doc">
        <h4>本次原版功能补全更新（第 1+2 批）</h4>
        <ul>
          <li><b>第二空间完整隔离</b>：支持第一/第二空间独立源库、收藏、记录、下载与一键切换或清理。</li>
          <li><b>Xtream & M3U 回看/EPG 升级</b>：支持 Xtream Codes 登录绑定、M3U 属性/请求头/多线路合并、XMLTV <code>.gz</code> 解压与时间回看模板。</li>
          <li><b>合集选择导入 & 旧脚本兼容</b>：订阅/合集支持勾选导入；内置 WidgetMetadata 与 XPTV 兼容垫片；支持自定义源图标与重置匿名设备 ID。</li>
          <li><b>发现首页 & 音频大厅</b>：支持自定义首页分区顺序与显隐、追新周历与院线全排期、播客/电台多分区与续播卡、骨架屏与单分区重试。</li>
          <li><b>搜索、足迹与收藏管理</b>：搜索范围分域与实时源进度、独立浏览足迹记录、收藏分类与排序。</li>
          <li><b>离线下载 & 设置增强</b>：支持暂停/断点续传/找回本地下载/批量选集下载、完整备份双向恢复、浅色/暗夜主题与卡片密度切换、分级磁盘缓存清理。</li>
        </ul>
      </div>`, 580);
  }

  function showLicensesModal() {
    let list = [];
    try { list = hostSync("app.licenses") || []; } catch { }
    createModal("开源许可证", `
      <div class="license-list">
        ${list.map((it) => `<div class="license-item">
          <div class="license-head"><b>${esc(it.name)}</b><span class="source-kind">${esc(it.license)}</span></div>
          <p>${esc(it.desc)}</p>
        </div>`).join("")}
      </div>`, 560);
  }

  // =========================================================================
  // 7. 自定义首页分区 + 内置播客/电台大厅
  // =========================================================================
  const DEFAULT_HOME_SECTIONS = [
    "今日热门 Top 10", "今日趋势", "热门电影", "人气剧集", "高分电影",
    "正在热映", "高分剧集", "即将上线", "华语电影", "动作冒险", "轻松喜剧",
    "今日新番", "明日新番", "本季新番", "中国大陆院线", "今日全球热度"
  ];

  function openHomeSectionsEditor() {
    const M = api();
    const liveTitles = (M?.state?.homeCache?.customRails || []).map((r) => r.title);
    const saved = readJson(HOME_SECTIONS_KEY, []);
    const allTitles = [...new Set([...saved.map((x) => x.title), ...liveTitles, ...DEFAULT_HOME_SECTIONS])];
    const items = allTitles.map((title) => {
      const old = saved.find((x) => x.title === title);
      return { title, enabled: old ? old.enabled !== false : true };
    });

    const modal = createModal("自定义首页分区", `
      <p style="margin:0 0 10px;color:var(--muted);font-size:12px;">调整首页发现货架的显示状态与排列顺序（作用于当前及后续加载）。</p>
      <div class="home-sec-list" id="homeSecList"></div>
      <div class="parity-modal-foot" style="justify-content:space-between;">
        <button type="button" class="mini-button" id="homeSecReset">恢复默认</button>
        <div style="display:flex;gap:8px;">
          <button type="button" class="secondary-button" id="homeSecCancel">取消</button>
          <button type="button" class="primary-button" id="homeSecSave">保存并刷新</button>
        </div>
      </div>`, 520);

    const renderList = () => {
      const box = $("#homeSecList", modal.body);
      box.innerHTML = items.map((it, i) => `
        <div class="home-sec-row" data-idx="${i}">
          <label><input type="checkbox" class="hs-chk" ${it.enabled ? "checked" : ""}> <span>${esc(it.title)}</span></label>
          <div style="display:flex;gap:6px;">
            <button type="button" class="mini-button hs-up" ${i === 0 ? "disabled" : ""}>↑</button>
            <button type="button" class="mini-button hs-dn" ${i === items.length - 1 ? "disabled" : ""}>↓</button>
          </div>
        </div>`).join("");
      $$(".hs-chk", box).forEach((chk, i) => chk.addEventListener("change", () => { items[i].enabled = chk.checked; }));
      $$(".hs-up", box).forEach((b, i) => b.addEventListener("click", () => {
        if (i > 0) { [items[i - 1], items[i]] = [items[i], items[i - 1]]; renderList(); }
      }));
      $$(".hs-dn", box).forEach((b, i) => b.addEventListener("click", () => {
        if (i < items.length - 1) { [items[i], items[i + 1]] = [items[i + 1], items[i]]; renderList(); }
      }));
    };
    renderList();

    $("#homeSecCancel", modal.body).addEventListener("click", modal.close);
    $("#homeSecReset", modal.body).addEventListener("click", () => {
      localStorage.removeItem(HOME_SECTIONS_KEY);
      modal.close();
      M.state.homeCache = null;
      M.loadHome(true);
    });
    $("#homeSecSave", modal.body).addEventListener("click", () => {
      writeJson(HOME_SECTIONS_KEY, items);
      modal.close();
      M.state.homeCache = null;
      M.loadHome(true);
      M.notice("首页分区设置已保存", false, 1800);
    });
  }

  function enhanceBrowseSettingsRow() {
    const browseCard = $("#group-browse .ios-card");
    if (!browseCard) return;

    const firstRow = browseCard.querySelector(".ios-row");
    if (firstRow && !$("#cfgDefaultDiscovery")) {
      const discRow = document.createElement("div");
      discRow.className = "setting-row";
      discRow.innerHTML = `
        <div><b>默认发现首页</b><span>切换首页推荐内容的默认来源</span></div>
        <select id="cfgDefaultDiscovery" class="mini-select"></select>`;
      firstRow.replaceWith(discRow);

      const sel = $("#cfgDefaultDiscovery", discRow);
      const syncDiscoverySelect = () => {
        const M = api();
        const cur = localStorage.getItem("discovery_source") || "tmdb";
        const items = [{ id: "tmdb", name: "TMDB" }, { id: "bangumi", name: "追新" }];
        for (const s of (M?.state?.sources || [])) {
          if ((s.id === "builtin-podcasts" || s.id === "builtin-radio") || (s.enabled && s.kind === "js" && s.homeVisible !== false)) {
            if (!items.some((x) => x.id === s.id)) items.push({ id: s.id, name: s.name || s.id });
          }
        }
        sel.innerHTML = items.map((it) => `<option value="${esc(it.id)}">${esc(it.name)}</option>`).join("");
        sel.value = items.some((x) => x.id === cur) ? cur : "tmdb";
      };
      syncDiscoverySelect();
      sel.addEventListener("change", (e) => {
        const val = e.target.value || "tmdb";
        localStorage.setItem("discovery_source", val);
        const M = api();
        if (M) {
          M.state.homeCache = null;
          M.updateDiscoveryLabel?.();
          M.notice("默认发现源已切换", false, 1800);
        }
      });
    }

    if (!$("#editHomeSectionsBtn")) {
      const row = document.createElement("div");
      row.className = "setting-row";
      row.innerHTML = `
        <div><b>自定义首页分区</b><span>调整推荐货架的开关与排列顺序</span></div>
        <button type="button" class="secondary-button" id="editHomeSectionsBtn">编辑分区</button>`;
      browseCard.insertBefore(row, browseCard.firstChild);
      $("#editHomeSectionsBtn", row).addEventListener("click", openHomeSectionsEditor);
    }

    if (!$("#cfgShowHomeContinue")) {
      const cRow = document.createElement("div");
      cRow.className = "setting-row";
      cRow.innerHTML = `
        <div><b>在首页显示继续观看</b><span>关闭时可通过顶部时钟按钮或左侧「记录」随时续播</span></div>
        <input id="cfgShowHomeContinue" type="checkbox">`;
      browseCard.appendChild(cRow);
      const chk = $("#cfgShowHomeContinue", cRow);
      chk.checked = localStorage.getItem("meihao.showHomeContinue") === "1";
      chk.addEventListener("change", () => {
        localStorage.setItem("meihao.showHomeContinue", chk.checked ? "1" : "0");
        const M = api();
        M?.renderContinueWatching?.();
        M?.notice(chk.checked ? "首页将显示继续观看" : "已隐藏首页继续观看，可通过顶部时钟查看", false, 2200);
      });
    }
  }

  // 在首页「最新上线」标题旁加“编辑分区”入口
  function wireHomeSectionEditButton() {
    const heading = $("#latestRow")?.closest(".home-section")?.querySelector(".section-heading");
    if (!heading || $("#homeEditSecQuick")) return;
    const btn = document.createElement("button");
    btn.id = "homeEditSecQuick";
    btn.type = "button";
    btn.className = "text-button";
    btn.textContent = "自定义分区";
    btn.style.marginLeft = "auto";
    btn.addEventListener("click", openHomeSectionsEditor);
    heading.insertBefore(btn, heading.lastElementChild);
  }

  // 内置播客/电台大厅 __wbHome
  window.__meihaoLoadAudioHome = async function (source) {
    const M = api();
    const shell = await M.jsShell(source);
    const cfg = await M.jsCall(source, "configure", {}, 15000).catch(() => ({ filters: [] }));
    const filters = Array.isArray(cfg?.filters) ? cfg.filters : [];
    const options = [];
    for (const f of filters) {
      if (Array.isArray(f.enumOptions)) {
        for (const opt of f.enumOptions.slice(0, 6)) {
          options.push({ key: f.key, label: opt.label || opt.value, value: opt.value });
        }
      }
    }
    const requests = options.slice(0, 4).map((o) => ({
      filters: { [o.key]: o.value },
      limit: 16
    }));
    let rails = [];
    if (requests.length && typeof shell.home === "function") {
      try {
        const res = await shell.home(requests);
        const sections = Array.isArray(res) ? res : (Array.isArray(res?.sections) ? res.sections : []);
        rails = sections.map((sec, i) => ({
          title: options[i]?.label || `精选推荐 ${i + 1}`,
          items: (sec?.items || []).map((raw) => M.normalizeItem(M.jsItemToLegacy(raw, source), source))
        })).filter((r) => r.items.length);
      } catch { }
    }
    if (!rails.length) {
      const list = await M.jsList(source, { page: 1 });
      const items = (list.items || []).map((raw) => M.normalizeItem(M.jsItemToLegacy(raw, source), source));
      rails = [{ title: source.name || "精选音频", items }];
    }
    const latest = rails.flatMap((r) => r.items).slice(0, 20);
    return { latest, rails: {}, customRails: rails, isAudioHome: true, audioSource: source };
  };

  window.addEventListener("meihao:home-rendered", (e) => {
    wireHomeSectionEditButton();
    $("#audioResumeCard")?.remove();
    if (!e.detail?.home?.isAudioHome) return;
    const last = readJson(LAST_AUDIO_KEY, null);
    if (!last?.item) return;
    const shell = $(".home-rails-shell");
    if (!shell) return;
    const card = document.createElement("div");
    card.id = "audioResumeCard";
    card.className = "audio-resume-card";
    card.innerHTML = `
      <div><b>恢复上次收听</b><span>${esc(last.item.title)}${last.episodeName ? " · " + esc(last.episodeName) : ""}</span></div>
      <button type="button" class="primary-button" id="resumeAudioBtn">继续收听</button>`;
    shell.insertBefore(card, shell.firstChild);
    $("#resumeAudioBtn").addEventListener("click", () => api()?.openDetail(last.item, last.resumeRecord || null, true));
  });

  window.addEventListener("meihao:player-open", (e) => {
    const M = api();
    const d = e.detail || {};
    const isAudio = !!(d.candidate?.detail?._isAudio || M?.state?.detail?.item?.audio);
    if (!isAudio || !M?.state?.detail?.item) return;
    const ep = d.candidate?.lines?.[d.lineIndex]?.episodes?.[d.episodeIndex];
    writeJson(LAST_AUDIO_KEY, {
      item: M.state.detail.item,
      episodeName: ep?.name || "",
      resumeRecord: {
        sourceId: d.candidate.source.id,
        lineIndex: d.lineIndex || 0,
        episodeIndex: d.episodeIndex || 0,
        position: 0
      },
      at: Date.now()
    });
  });

  // =========================================================================
  // 8. 直播大厅增强：最近观看频道、批量测前20条线路、直播全屏开关、订阅更新
  // =========================================================================
  function recordRecentLive(item) {
    if (!item?.isLive && !item?.liveUrl) return;
    const list = readJson(LIVE_RECENT_KEY, []).filter((x) => x.key !== item.key);
    list.unshift({ ...item, watchedAt: Date.now() });
    writeJson(LIVE_RECENT_KEY, list.slice(0, 16));
  }

  function enhanceLiveCategoryPage() {
    const browse = $("#browsePage");
    if (!browse) return;
    const isLiveCat = document.body.dataset.view === "category" && api()?.state?.currentCategory === "直播";
    if (!isLiveCat) {
      $("#liveHubBar")?.remove();
      return;
    }
    if ($("#liveHubBar")) return;
    const bar = document.createElement("div");
    bar.id = "liveHubBar";
    bar.className = "live-hub-bar";
    const recent = readJson(LIVE_RECENT_KEY, []);
    const autoFull = localStorage.getItem(LIVE_AUTO_FULL_KEY) === "1";
    bar.innerHTML = `
      <div class="live-hub-controls">
        <button type="button" class="secondary-button" id="liveBatchProbeBtn">抽查本组前 20 条线路</button>
        <button type="button" class="secondary-button" id="liveUpdateSubsBtn">更新直播订阅</button>
        <label class="live-full-toggle"><input type="checkbox" id="liveAutoFullChk" ${autoFull ? "checked" : ""}> 直播直接全屏</label>
        <span id="liveProbeSummary" style="font-size:12px;color:var(--muted);"></span>
      </div>
      ${recent.length ? `<div class="live-recent-strip"><span>最近观看：</span>${recent.map((c, idx) => `<button type="button" class="filter-chip live-recent-btn" data-idx="${idx}">${esc(c.title)}</button>`).join("")}</div>` : ""}`;
    const grid = $("#grid");
    browse.insertBefore(bar, grid);

    $("#liveAutoFullChk", bar).addEventListener("change", (e) => {
      localStorage.setItem(LIVE_AUTO_FULL_KEY, e.target.checked ? "1" : "0");
    });
    $$(".live-recent-btn", bar).forEach((b) => {
      b.addEventListener("click", () => {
        const item = recent[Number(b.dataset.idx)];
        if (item) api()?.openDetail(item);
      });
    });
    $("#liveUpdateSubsBtn", bar).addEventListener("click", () => refreshLiveSubscriptions(true));
    $("#liveBatchProbeBtn", bar).addEventListener("click", () => batchProbeVisibleLiveChannels());
  }

  async function batchProbeVisibleLiveChannels() {
    const cards = $$("#grid .item").slice(0, 20);
    if (!cards.length) return;
    const M = api();
    const st = $("#liveProbeSummary");
    const items = await M.loadLiveCategory(M.state.currentSubtype || "全部").then((r) => r.items).catch(() => []);
    const urlByTitle = new Map(items.map((x) => [x.title, x.liveUrl || ""]));
    let okCount = 0;
    let done = 0;
    const btn = $("#liveBatchProbeBtn");
    if (btn) btn.disabled = true;

    await Promise.all(cards.map(async (card) => {
      const title = $(".item-title", card)?.textContent?.trim() || "";
      const url = urlByTitle.get(title);
      let badge = $(".live-probe-tag", card);
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "live-probe-tag";
        $(".poster-wrap", card)?.appendChild(badge);
      }
      if (!url) { badge.textContent = "待解析"; badge.dataset.ok = "0"; done++; return; }
      const t0 = performance.now();
      try {
        const res = await hostAsync("request", { url, method: "GET", maxBytes: 2048, timeout: 6 });
        const ms = Math.round(performance.now() - t0);
        const ok = res.statusCode >= 200 && res.statusCode < 400;
        if (ok) okCount++;
        badge.textContent = ok ? `${ms}ms` : `HTTP ${res.statusCode}`;
        badge.dataset.ok = ok ? "1" : "0";
      } catch {
        badge.textContent = "超时";
        badge.dataset.ok = "0";
      }
      done++;
      if (st) st.textContent = `检测中 ${done}/${cards.length} · 可用 ${okCount}`;
    }));
    if (btn) btn.disabled = false;
    if (st) st.textContent = `抽查完成：${okCount}/${cards.length} 条线路可用`;
  }

  async function refreshLiveSubscriptions(manual = false) {
    const M = api();
    const liveSources = M.state.sources.filter((s) => s.kind === "live" && (s.url || s.xtreamConfig));
    if (!liveSources.length) {
      if (manual) M.notice("没有可在线更新的直播订阅", false, 2000);
      return;
    }
    let updated = 0;
    let deltaTotal = 0;
    for (const s of liveSources) {
      const oldCount = s.playlist ? M.parseLivePlaylist(s.playlist, s).length : 0;
      try {
        let nextPl = "";
        if (s.xtreamConfig) {
          nextPl = await fetchXtreamAsM3u(s.xtreamConfig.server, s.xtreamConfig.user, s.xtreamConfig.pass);
        } else if (s.url) {
          nextPl = await M.fetchText(s.url, 20);
        }
        if (nextPl && nextPl.includes("#EXTINF")) {
          const newCount = M.parseLivePlaylist(nextPl, s).length;
          deltaTotal += (newCount - oldCount);
          s.playlist = nextPl;
          updated++;
        }
      } catch { }
    }
    if (updated) {
      M.saveSources();
      if (manual) {
        M.notice(`已更新 ${updated} 个直播订阅（频道变化 ${deltaTotal >= 0 ? "+" + deltaTotal : deltaTotal}）`, false, 3000);
        M.loadBrowse(true);
      }
    } else if (manual) {
      M.notice("直播订阅暂无更新或拉取失败", true, 2400);
    }
    localStorage.setItem(LIVE_CHECK_AT_KEY, String(Date.now()));
  }

  // =========================================================================
  // 9. 搜索分域胶囊 + 浏览足迹 + 收藏分组排序 + 批量选集下载
  // =========================================================================
  function applySearchCardVisibility(el) {
    const hiddenByScope = el.dataset.scopeHidden === "1";
    const hiddenBySource = el.dataset.sourceHidden === "1";
    el.classList.toggle("hidden", hiddenByScope || hiddenBySource);
  }

  const SEARCH_CAT_ORDER = ["电影", "电视剧", "动漫", "综艺", "短剧", "纪录片", "播客", "电台", "直播", "其他"];
  let searchScopeListenerBound = false;

  function enhanceSearchScopePills() {
    if (!searchScopeListenerBound) {
      searchScopeListenerBound = true;
      window.addEventListener("meihao:search-rendered", () => {
        if (document.body.dataset.view === "search") enhanceSearchScopePills();
      });
    }

    if (document.body.dataset.view !== "search") {
      $("#searchScopeTabs")?.remove();
      return;
    }
    const grid = $("#grid");
    if (!grid) return;
    const cards = $$(".item", grid);
    if (!cards.length) {
      $("#searchScopeTabs")?.remove();
      return;
    }

    const counts = new Map();
    cards.forEach((el) => {
      const cat = el.dataset.searchCategory || "其他";
      counts.set(cat, (counts.get(cat) || 0) + 1);
    });
    const orderedCats = [
      ...SEARCH_CAT_ORDER.filter((c) => (counts.get(c) || 0) > 0),
      ...[...counts.keys()].filter((c) => !SEARCH_CAT_ORDER.includes(c))
    ];
    const sig = `${cards.length}|${orderedCats.map((c) => `${c}:${counts.get(c)}`).join(",")}`;

    let tabs = $("#searchScopeTabs");
    if (!tabs) {
      tabs = document.createElement("div");
      tabs.id = "searchScopeTabs";
      tabs.className = "filters search-scope-tabs";
      grid.parentElement.insertBefore(tabs, $("#searchSourceBar") || grid);
    }

    let curScope = localStorage.getItem(SEARCH_SCOPE_KEY) || "all";
    if (curScope !== "all" && !counts.has(curScope)) {
      curScope = "all";
      localStorage.setItem(SEARCH_SCOPE_KEY, "all");
    }

    const applyFilter = (scope) => {
      localStorage.setItem(SEARCH_SCOPE_KEY, scope);
      $$(".filter-chip", tabs).forEach((b) => b.classList.toggle("active", b.dataset.scope === scope));
      $$(".item", grid).forEach((el) => {
        const cat = el.dataset.searchCategory || "其他";
        const show = scope === "all" || cat === scope;
        el.dataset.scopeHidden = show ? "0" : "1";
        applySearchCardVisibility(el);
      });
    };

    if (tabs.dataset.catSig !== sig) {
      tabs.dataset.catSig = sig;
      tabs.innerHTML = `<button type="button" class="filter-chip ${curScope === "all" ? "active" : ""}" data-scope="all">全部 (${cards.length})</button>` +
        orderedCats.map((cat) => `<button type="button" class="filter-chip ${curScope === cat ? "active" : ""}" data-scope="${esc(cat)}">${esc(cat)} (${counts.get(cat)})</button>`).join("");
      tabs.onclick = (e) => {
        const b = e.target.closest(".filter-chip");
        if (!b) return;
        applyFilter(b.dataset.scope);
      };
    }

    applyFilter(curScope);
  }

  // 浏览足迹记录
  function recordBrowseVisit(detailState) {
    if (localStorage.getItem(BROWSE_HISTORY_ENABLED_KEY) === "0") return;
    const item = detailState?.item;
    if (!item?.title) return;
    const key = item.key || (item.title + "|" + (item.year || ""));
    const list = readJson(BROWSE_HISTORY_KEY, []).filter((x) => (x.key || x.title) !== key);
    list.unshift({
      ...item,
      key,
      visitedAt: Date.now()
    });
    writeJson(BROWSE_HISTORY_KEY, list.slice(0, 200));
  }

  function enhanceHistoryWithBrowseFootprints() {
    const browse = $("#browsePage");
    if (!browse) return;
    if (document.body.dataset.view !== "history") {
      $("#historyModeTabs")?.remove();
      return;
    }
    if ($("#historyModeTabs")) return;
    const grid = $("#grid");
    const bar = document.createElement("div");
    bar.id = "historyModeTabs";
    bar.className = "filters history-mode-tabs";
    bar.innerHTML = `
      <button type="button" class="filter-chip active" data-hmode="play">播放记录</button>
      <button type="button" class="filter-chip" data-hmode="browse">浏览足迹</button>
      <button type="button" class="mini-button hidden" id="clearBrowseFootBtn" style="margin-left:auto;">清空足迹</button>`;
    browse.insertBefore(bar, grid);

    bar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-hmode]");
      if (!btn) return;
      const mode = btn.dataset.hmode;
      $$("[data-hmode]", bar).forEach((b) => b.classList.toggle("active", b === btn));
      $("#clearBrowseFootBtn", bar).classList.toggle("hidden", mode !== "browse");
      if (mode === "play") {
        api()?.renderHistory();
      } else {
        const visits = readJson(BROWSE_HISTORY_KEY, []);
        grid.innerHTML = "";
        $("#pageSubtitle").textContent = `共浏览过 ${visits.length} 部内容`;
        $("#resultCount").textContent = visits.length ? `${visits.length} 条足迹` : "";
        if (!visits.length) {
          grid.innerHTML = `<div class="empty"><b>还没有浏览足迹</b>打开影片或频道详情后会自动记录在这里</div>`;
        } else {
          api()?.renderCards(grid, visits);
        }
      }
    });
    $("#clearBrowseFootBtn", bar).addEventListener("click", () => {
      writeJson(BROWSE_HISTORY_KEY, []);
      grid.innerHTML = `<div class="empty"><b>浏览足迹已清空</b></div>`;
      $("#resultCount").textContent = "";
    });
  }

  // 收藏分组与排序
  function enhanceFavoritesControls() {
    if (document.body.dataset.view !== "favorites") {
      $("#favSortBar")?.remove();
      return;
    }
    const grid = $("#grid");
    if (!grid) return;
    let bar = $("#favSortBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "favSortBar";
      bar.className = "filters fav-sort-bar";
      const curType = localStorage.getItem(FAV_FILTER_KEY) || "all";
      const curSort = localStorage.getItem(FAV_SORT_KEY) || "recent";
      bar.innerHTML = `
        <button type="button" class="filter-chip ${curType === "all" ? "active" : ""}" data-ftype="all">全部</button>
        <button type="button" class="filter-chip ${curType === "video" ? "active" : ""}" data-ftype="video">影视</button>
        <button type="button" class="filter-chip ${curType === "live" ? "active" : ""}" data-ftype="live">直播频道</button>
        <button type="button" class="filter-chip ${curType === "audio" ? "active" : ""}" data-ftype="audio">播客电台</button>
        <button type="button" class="filter-chip ${curType === "tmdb" ? "active" : ""}" data-ftype="tmdb">TMDB/追新</button>
        <select id="favSortSelect" class="mini-select" style="margin-left:auto;">
          <option value="recent">按收藏时间</option>
          <option value="title">按名称排序</option>
          <option value="year">按年份排序</option>
        </select>`;
      grid.parentElement.insertBefore(bar, grid);
      $("#favSortSelect", bar).value = curSort;

      bar.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-ftype]");
        if (!btn) return;
        localStorage.setItem(FAV_FILTER_KEY, btn.dataset.ftype);
        $$("[data-ftype]", bar).forEach((b) => b.classList.toggle("active", b === btn));
        applyFavFilterAndSort();
      });
      $("#favSortSelect", bar).addEventListener("change", (e) => {
        localStorage.setItem(FAV_SORT_KEY, e.target.value);
        applyFavFilterAndSort();
      });
    }
    applyFavFilterAndSort();
  }

  function applyFavFilterAndSort() {
    const grid = $("#grid");
    if (!grid || document.body.dataset.view !== "favorites") return;
    const ftype = localStorage.getItem(FAV_FILTER_KEY) || "all";
    const sort = localStorage.getItem(FAV_SORT_KEY) || "recent";
    const cards = $$(".item", grid);
    cards.forEach((el) => {
      const txt = (el.textContent || "").toLowerCase();
      let ok = true;
      if (ftype === "live") ok = txt.includes("直播") || txt.includes("卫视") || txt.includes("cctv");
      else if (ftype === "audio") ok = txt.includes("播客") || txt.includes("电台") || txt.includes("podcast") || txt.includes("radio");
      else if (ftype === "tmdb") ok = txt.includes("tmdb") || txt.includes("追新");
      else if (ftype === "video") ok = !txt.includes("播客") && !txt.includes("电台");
      el.dataset.favTypeHidden = ok ? "0" : "1";
      el.style.display = ok ? "" : "none";
    });
    if (sort === "title") {
      cards.sort((a, b) => ($(".item-title", a)?.textContent || "").localeCompare($(".item-title", b)?.textContent || "", "zh-CN"))
        .forEach((el) => grid.appendChild(el));
    } else if (sort === "year") {
      cards.sort((a, b) => {
        const ya = Number((a.textContent || "").match(/\b(19|20)\d{2}\b/)?.[0] || 0);
        const yb = Number((b.textContent || "").match(/\b(19|20)\d{2}\b/)?.[0] || 0);
        return yb - ya;
      }).forEach((el) => grid.appendChild(el));
    }
  }

  // 详情页批量选集下载
  function wireBatchEpisodeDownload() {
    const actions = $(".detail-actions");
    if (!actions || $("#detailBatchDownload")) return;
    const btn = document.createElement("button");
    btn.id = "detailBatchDownload";
    btn.type = "button";
    btn.className = "secondary-button";
    btn.textContent = "批量下载";
    btn.addEventListener("click", openBatchDownloadModal);
    const dlBtn = $("#detailDownload");
    if (dlBtn) dlBtn.after(btn);
    else actions.appendChild(btn);
  }

  function openBatchDownloadModal() {
    const M = api();
    const detail = M?.state?.detail;
    if (!detail) return;
    const candidate = detail.candidates[detail.candidateIndex];
    const lineIndex = detail.lineIndex || 0;
    const line = candidate?.lines?.[lineIndex];
    const episodes = line?.episodes || [];
    if (!episodes.length) { M.notice("当前线路没有可下载的剧集", true); return; }
    if (candidate?.detail?._isLive || detail.item?.isLive) { M.notice("直播频道不支持批量下载", true); return; }

    const modal = createModal(`批量离线下载 · ${detail.item?.title || ""}（${line.name}）`, `
      <div class="collection-toolbar">
        <span style="color:var(--muted);font-size:12px;">共 ${episodes.length} 集</span>
        <div style="display:flex;gap:8px;">
          <button type="button" class="mini-button" id="bdSelAll">全选</button>
          <button type="button" class="mini-button" id="bdSel10">前 10 集</button>
          <button type="button" class="mini-button" id="bdSelNone">清空</button>
        </div>
      </div>
      <div class="batch-ep-grid">
        ${episodes.map((ep, idx) => `<label class="batch-ep-chip"><input type="checkbox" class="bd-chk" data-idx="${idx}"> ${esc(ep.name)}</label>`).join("")}
      </div>
      <div class="parity-modal-foot">
        <button type="button" class="secondary-button" id="bdCancel">取消</button>
        <button type="button" class="primary-button" id="bdStart">加入下载队列</button>
      </div>`, 600);

    $("#bdSelAll", modal.body).addEventListener("click", () => $$(".bd-chk", modal.body).forEach((c) => { c.checked = true; }));
    $("#bdSelNone", modal.body).addEventListener("click", () => $$(".bd-chk", modal.body).forEach((c) => { c.checked = false; }));
    $("#bdSel10", modal.body).addEventListener("click", () => $$(".bd-chk", modal.body).forEach((c, i) => { c.checked = i < 10; }));
    $("#bdCancel", modal.body).addEventListener("click", modal.close);
    $("#bdStart", modal.body).addEventListener("click", async () => {
      const picked = $$(".bd-chk:checked", modal.body).map((c) => Number(c.dataset.idx));
      if (!picked.length) { M.notice("请至少选择一集", true); return; }
      modal.close();
      M.notice(`正在解析并提交 ${picked.length} 集到下载队列…`, false, 3000);
      let ok = 0;
      for (const idx of picked) {
        const ep = episodes[idx];
        try {
          await M.resolveJsEpisode(candidate.source, ep);
          if (!ep.url || ep.url.startsWith("blob:") || ep.downloadable === false) continue;
          const isHls = ep.hls === true || /\.m3u8(\?|$)/i.test(ep.url);
          const isAudio = !!(candidate?.detail?._isAudio || detail.item?.audio);
          await hostAsync("download.start", {
            title: detail.item?.title || candidate.detail?.vod_name || "未命名",
            episodeName: ep.name || `第${idx + 1}集`,
            poster: detail.item?.poster || "",
            url: ep.url,
            headers: ep.headers || {},
            isHls,
            isAudio
          });
          ok++;
        } catch { }
      }
      M.notice(`批量下载已提交 ${ok}/${picked.length} 集`, ok === 0, 3000);
      if (ok > 0 && typeof window.__meihaoRenderDownloads === "function" && document.body.dataset.view === "downloads") {
        window.__meihaoRenderDownloads();
      }
    });
  }

  // =========================================================================
  // 10. 启动挂载与事件监听
  // =========================================================================
  window.addEventListener("meihao:detail-open", (e) => {
    wireBatchEpisodeDownload();
    const d = e.detail?.detail;
    recordBrowseVisit(d);
    if (d?.item?.isLive || d?.item?.liveUrl) recordRecentLive(d.item);
  });

  window.addEventListener("meihao:view-change", (e) => {
    requestAnimationFrame(() => {
      if (e.detail?.view === "settings") ensureSettingsParityCards();
      enhanceLiveCategoryPage();
      enhanceSearchScopePills();
      enhanceHistoryWithBrowseFootprints();
      enhanceFavoritesControls();
      if (e.detail?.view === "category" && e.detail?.category === "直播") {
        const last = Number(localStorage.getItem(LIVE_CHECK_AT_KEY) || 0);
        if (Date.now() - last > 86400000) refreshLiveSubscriptions(false);
      }
    });
  });

  function injectStoragePathsCard() {
    const net = $("#networkSettings");
    if (!net || $("#storagePathsGroup")) return;
    const p = (() => { try { return hostSync("paths.get"); } catch { return null; } })();
    if (!p) return;

    const aboutEl = $("#group-about #aboutDataDir") || $("#group-about .settings-about");
    if (aboutEl && p.activeDataDir) {
      if (aboutEl.id === "aboutDataDir") {
        aboutEl.textContent = `数据目录：${p.activeDataDir}`;
      } else {
        aboutEl.innerHTML = aboutEl.innerHTML.replace(/数据目录：[^<\n]+/, `数据目录：${esc(p.activeDataDir)}`);
      }
    }

    const modeHint = p.isPortable
      ? "便携模式：默认保存在软件根目录 data/ 下"
      : "安装模式：默认保存在 %LOCALAPPDATA%\\MeiHaoTime";
    const grp = document.createElement("div");
    grp.id = "storagePathsGroup";
    grp.className = "ios-group";
    grp.innerHTML = `
      <div class="ios-group-title">数据与下载路径 <span class="ios-group-note">${esc(modeHint)}</span></div>
      <div class="ios-card">
        <div class="setting-row">
          <div><b>个人数据存储目录（主空间）</b><span class="path-val" id="pathPrimaryTxt">${esc(p.primaryDataDir)}</span></div>
          <div style="display:flex;gap:6px;flex:0 0 auto;">
            <button type="button" class="mini-button" data-pick-path="primary">更改</button>
            <button type="button" class="mini-button" data-open-path="primary">打开</button>
          </div>
        </div>
        <div class="setting-row">
          <div><b>离线下载保存目录</b><span class="path-val" id="pathDownloadsTxt">${esc(p.downloadsDir)}${p.downloadsIsCustom ? "" : "（跟随当前空间）"}</span></div>
          <div style="display:flex;gap:6px;flex:0 0 auto;">
            <button type="button" class="mini-button" data-pick-path="downloads">更改</button>
            <button type="button" class="mini-button" data-open-path="downloads">打开</button>
          </div>
        </div>
        <div class="setting-row">
          <div><b>私密空间存储目录</b><span class="path-val" id="pathSecondTxt">${esc(p.secondSpaceDir)}</span></div>
          <div style="display:flex;gap:6px;flex:0 0 auto;">
            <button type="button" class="mini-button" data-pick-path="second">更改</button>
            <button type="button" class="mini-button" data-open-path="second">打开</button>
          </div>
        </div>
        <div class="setting-row">
          <div><b>恢复默认路径</b><span>${p.isPortable ? "重置为软件根目录 data/ 默认路径" : "重置为系统用户目录默认路径"}</span></div>
          <button type="button" class="mini-button" id="resetPathsBtn">恢复默认</button>
        </div>
      </div>`;
    net.after(grp);

    const refreshPaths = () => {
      try {
        const next = hostSync("paths.get");
        $("#pathPrimaryTxt").textContent = next.primaryDataDir;
        $("#pathDownloadsTxt").textContent = next.downloadsDir + (next.downloadsIsCustom ? "" : "（跟随当前空间）");
        $("#pathSecondTxt").textContent = next.secondSpaceDir;
      } catch { }
    };
    $$("[data-pick-path]", grp).forEach((b) => {
      b.addEventListener("click", () => {
        const res = hostSync("paths.pick", { target: b.dataset.pickPath });
        if (res?.ok) {
          refreshPaths();
          api()?.notice("存储路径已保存，重启软件后生效", false, 3200);
        }
      });
    });
    $$("[data-open-path]", grp).forEach((b) => {
      b.addEventListener("click", () => {
        const cur = hostSync("paths.get");
        const t = b.dataset.openPath;
        const dir = t === "downloads" ? cur.downloadsDir : t === "second" ? cur.secondSpaceDir : cur.primaryDataDir;
        hostSync("paths.open", { path: dir });
      });
    });
    $("#resetPathsBtn", grp).addEventListener("click", () => {
      hostSync("paths.reset");
      refreshPaths();
      api()?.notice("已恢复为软件根目录默认路径，重启软件后生效", false, 3000);
    });
  }

  function enhanceSourceImportTabs() {
    const card = $("#group-sources .ios-card");
    if (!card || $("#sourceImportTabs")) return;
    const rows = [
      $(".source-add:not(.subscription-add):not(.source-filter-add)", card),
      $(".source-add.subscription-add", card),
      $(".source-actions-line", card),
      $("#xtreamImportBox", card)
    ].filter(Boolean);
    if (rows.length < 2) return;

    const labels = ["链接添加", "订阅合集", "本地文件", "Xtream 直播"];
    const bar = document.createElement("div");
    bar.id = "sourceImportTabs";
    bar.className = "source-import-tabs";
    bar.innerHTML = `<span class="sit-label">添加方式</span>` + rows.map((_, i) =>
      `<button type="button" class="mini-button ${i === 0 ? "active" : ""}" data-tab-idx="${i}">${labels[i] || "方式" + (i + 1)}</button>`).join("");
    rows[0].before(bar);

    const activate = (idx) => {
      $$("[data-tab-idx]", bar).forEach((b) => b.classList.toggle("active", Number(b.dataset.tabIdx) === idx));
      rows.forEach((r, i) => r.classList.toggle("hidden", i !== idx));
    };
    activate(0);
    bar.addEventListener("click", (e) => {
      const b = e.target.closest("[data-tab-idx]");
      if (b) activate(Number(b.dataset.tabIdx));
    });
  }

  function enhanceAboutUpdateAndFeedback() {
    const aboutCard = $("#group-about .ios-card");
    if (!aboutCard || $("#appUpdateRow")) return;

    const UPDATE_SOURCE_KEY = "meihao.updateSource";
    const AUTO_CHECK_UPDATE_KEY = "meihao.autoCheckUpdate";
    const FEEDBACK_URL_KEY = "meihao.feedbackUrl";
    const DEFAULT_UPDATE_SOURCE = "xymei144/meihao-time";
    const DEFAULT_FEEDBACK_URL = "https://docs.qq.com/smartsheet/DZWNtbGVSdHFTaFRM";

    const info = (() => {
      try { return hostSync("app.buildInfo"); }
      catch { return { version: "0.4.0", isPortable: false, modeLabel: "安装版" }; }
    })();

    const verEl = $("#aboutVersion", aboutCard) || aboutCard.querySelector(".ios-row-value");
    if (verEl && info?.version) verEl.textContent = "v" + info.version;
    const badgeEl = $("#aboutModeBadge", aboutCard);
    if (badgeEl) {
      badgeEl.textContent = info?.modeLabel || (info?.isPortable ? "便携版" : "安装版");
      badgeEl.classList.add(info?.isPortable ? "json" : "js");
    }

    const savedRepo = (localStorage.getItem(UPDATE_SOURCE_KEY) || "").trim() || DEFAULT_UPDATE_SOURCE;
    const autoCheckOn = localStorage.getItem(AUTO_CHECK_UPDATE_KEY) !== "0";
    const savedFeedbackUrl = (localStorage.getItem(FEEDBACK_URL_KEY) || "").trim() || DEFAULT_FEEDBACK_URL;

    const wrap = document.createElement("div");
    wrap.id = "aboutUpdateFeedbackWrap";
    wrap.innerHTML = `
      <div class="setting-row" id="appUpdateRow">
        <div>
          <b>检查更新</b>
          <span id="updateStatusText">当前版本 v${esc(info?.version || "0.4.0")}（${esc(info?.modeLabel || "便携版")}） · 更新源 ${esc(savedRepo)}</span>
        </div>
        <div style="display:flex;gap:8px;flex:0 0 auto;flex-direction:row;align-items:center;">
          <button type="button" class="mini-button login-btn" id="checkUpdateBtn">检查更新</button>
        </div>
      </div>
      <div id="updateResultCard" class="update-result-card hidden">
        <div class="update-result-head">
          <b id="updateResultTitle">发现新版本</b>
          <span id="updateResultMeta" style="font-size:12px;color:var(--muted);"></span>
        </div>
        <pre id="updateNotesPre" class="update-notes-pre"></pre>
        <div id="updateProgressWrap" class="hidden" style="display:flex;flex-direction:column;gap:6px;">
          <div class="update-progress-track"><div id="updateProgressFill" class="update-progress-fill"></div></div>
          <span id="updateProgressLabel" style="font-size:12px;color:var(--muted);">准备下载...</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;">
          <button type="button" class="mini-button hidden" id="openReleasePageBtn">打开发布页</button>
          <button type="button" class="mini-button login-btn hidden" id="applyUpdateBtn">立即下载并更新</button>
        </div>
      </div>
      <div class="setting-row" id="autoCheckUpdateRow">
        <div><b>启动时自动检查更新</b><span>开启后每次启动软件静默检测新版本</span></div>
        <input id="autoCheckUpdateToggle" type="checkbox" ${autoCheckOn ? "checked" : ""}>
      </div>
      <div class="setting-row" id="updateRepoRow">
        <div><b>更新源（Git 仓库或 latest.json）</b><span>填写 GitHub 用户名/仓库名 或 latest.json 直链</span></div>
        <div style="display:flex;gap:8px;flex:0 0 auto;flex-direction:row;align-items:center;">
          <input id="updateRepoInput" class="setting-inline-input" type="text" value="${esc(savedRepo)}" placeholder="xymei144/meihao-time">
          <button type="button" class="mini-button" id="saveUpdateRepoBtn">保存</button>
        </div>
      </div>
      <div class="setting-row" id="appFeedbackRow">
        <div><b>问题反馈 / 提交 Bug</b><span>已内置腾讯文档反馈跟踪表，也支持替换为其他表单或 GitHub Issues</span></div>
        <div style="display:flex;gap:8px;flex:0 0 auto;flex-direction:row;align-items:center;flex-wrap:wrap;justify-content:flex-end;">
          <input id="feedbackUrlInput" class="setting-inline-input" type="url" value="${esc(savedFeedbackUrl)}" placeholder="https://docs.qq.com/smartsheet/DZWNtbGVSdHFTaFRM">
          <button type="button" class="mini-button" id="saveFeedbackUrlBtn">保存</button>
          <button type="button" class="mini-button" id="copyDiagReportBtn">复制诊断信息</button>
          <button type="button" class="mini-button login-btn" id="openFeedbackBtn">提交问题</button>
        </div>
      </div>`;

    const maintainRow = $("#appMaintainRow", aboutCard);
    if (maintainRow) maintainRow.before(wrap);
    else {
      const spaceRow = $("#discreteSpaceRow", aboutCard);
      if (spaceRow) spaceRow.before(wrap);
      else aboutCard.appendChild(wrap);
    }

    let lastUpdateInfo = null;
    let updating = false;

    const renderUpdateResult = (res, silent = false) => {
      const statusEl = $("#updateStatusText");
      const card = $("#updateResultCard");
      const titleEl = $("#updateResultTitle");
      const metaEl = $("#updateResultMeta");
      const notesEl = $("#updateNotesPre");
      const applyBtn = $("#applyUpdateBtn");
      const pageBtn = $("#openReleasePageBtn");

      if (!res || !res.ok) {
        if (statusEl) statusEl.textContent = res?.error || "检查更新失败";
        if (res?.releasePageUrl && pageBtn) {
          pageBtn.classList.remove("hidden");
          lastUpdateInfo = res;
        }
        if (!silent) api()?.notice(res?.error || "检查更新失败", true, 3200);
        return;
      }

      lastUpdateInfo = res;
      if (!res.hasUpdate) {
        if (statusEl) statusEl.textContent = `已是最新版本 v${res.currentVersion}（${res.modeLabel}）`;
        card?.classList.add("hidden");
        if (!silent) api()?.notice(`当前已是最新版本 v${res.currentVersion}`, false, 2400);
        return;
      }

      if (statusEl) statusEl.textContent = `发现新版本 v${res.latestVersion}（当前 v${res.currentVersion} · ${res.modeLabel}）`;
      card?.classList.remove("hidden");
      if (titleEl) titleEl.textContent = `发现新版本 v${res.latestVersion}`;
      const sizeTxt = res.size ? ` · ${fmtBytes(res.size)}` : "";
      const dateTxt = res.publishedAt ? res.publishedAt.slice(0, 10) : "";
      if (metaEl) metaEl.textContent = `${res.modeLabel}${sizeTxt}${dateTxt ? " · " + dateTxt : ""}`;
      if (notesEl) notesEl.textContent = res.notes?.trim() || "包含常规功能优化与问题修复。";

      applyBtn?.classList.toggle("hidden", !res.downloadUrl);
      pageBtn?.classList.toggle("hidden", !res.releasePageUrl);
      if (silent) {
        api()?.notice(`发现新版本 v${res.latestVersion}，可前往「设置 → 关于」一键更新`, false, 4500);
      }
    };

    const runCheckUpdate = async (silent = false) => {
      const repoVal = ($("#updateRepoInput")?.value || localStorage.getItem(UPDATE_SOURCE_KEY) || DEFAULT_UPDATE_SOURCE).trim();
      if (repoVal) localStorage.setItem(UPDATE_SOURCE_KEY, repoVal);
      const btn = $("#checkUpdateBtn");
      const statusEl = $("#updateStatusText");
      if (btn && !silent) { btn.disabled = true; btn.textContent = "检查中..."; }
      if (statusEl && !silent) statusEl.textContent = "正在连接更新源检查最新版本...";
      try {
        const res = await hostAsync("app.checkUpdate", { source: repoVal });
        renderUpdateResult(res, silent);
      } catch (err) {
        const msg = "检查更新失败：" + (err?.message || err);
        if (statusEl) statusEl.textContent = msg;
        if (!silent) api()?.notice(msg, true, 3200);
      } finally {
        if (btn && !silent) { btn.disabled = false; btn.textContent = "检查更新"; }
      }
    };

    $("#checkUpdateBtn")?.addEventListener("click", () => runCheckUpdate(false));

    $("#autoCheckUpdateToggle")?.addEventListener("change", (e) => {
      localStorage.setItem(AUTO_CHECK_UPDATE_KEY, e.target.checked ? "1" : "0");
    });

    $("#saveUpdateRepoBtn")?.addEventListener("click", () => {
      const val = ($("#updateRepoInput")?.value || "").trim();
      if (!val) {
        localStorage.removeItem(UPDATE_SOURCE_KEY);
        if ($("#updateRepoInput")) $("#updateRepoInput").value = DEFAULT_UPDATE_SOURCE;
        api()?.notice("已恢复默认更新源：" + DEFAULT_UPDATE_SOURCE, false, 2400);
        return;
      }
      localStorage.setItem(UPDATE_SOURCE_KEY, val);
      api()?.notice("更新源已保存，可点击「检查更新」测试连接", false, 2400);
    });

    $("#openReleasePageBtn")?.addEventListener("click", () => {
      const url = lastUpdateInfo?.releasePageUrl;
      if (url) hostSync("shell.openExternal", { url });
    });

    $("#applyUpdateBtn")?.addEventListener("click", async () => {
      if (updating || !lastUpdateInfo?.downloadUrl) return;
      updating = true;
      const btn = $("#applyUpdateBtn");
      const pWrap = $("#updateProgressWrap");
      const pFill = $("#updateProgressFill");
      const pLabel = $("#updateProgressLabel");
      if (btn) { btn.disabled = true; btn.textContent = "更新中..."; }
      pWrap?.classList.remove("hidden");
      if (pFill) pFill.style.width = "4%";
      if (pLabel) pLabel.textContent = "正在启动下载任务...";
      try {
        await hostAsync("app.applyUpdate", {
          downloadUrl: lastUpdateInfo.downloadUrl,
          sha256: lastUpdateInfo.sha256 || "",
          version: lastUpdateInfo.latestVersion || ""
        });
      } catch (err) {
        updating = false;
        if (btn) { btn.disabled = false; btn.textContent = "重试下载并更新"; }
        const msg = err?.message || String(err);
        if (pLabel) pLabel.textContent = msg;
        api()?.notice(msg, true, 4000);
      }
    });

    window.chrome?.webview?.addEventListener("message", (event) => {
      const msg = event?.data;
      if (!msg || msg.type !== "updateProgress") return;
      const pWrap = $("#updateProgressWrap");
      const pFill = $("#updateProgressFill");
      const pLabel = $("#updateProgressLabel");
      pWrap?.classList.remove("hidden");
      if (pFill && typeof msg.percent === "number") pFill.style.width = `${Math.max(0, Math.min(100, msg.percent))}%`;
      if (pLabel && msg.message) pLabel.textContent = msg.message;
    });

    const copyTextFallback = async (text) => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch { }
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.cssText = "position:fixed;left:-9999px;top:0;";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return ok;
      } catch { return false; }
    };

    $("#saveFeedbackUrlBtn")?.addEventListener("click", () => {
      const val = ($("#feedbackUrlInput")?.value || "").trim();
      if (!val) {
        localStorage.removeItem(FEEDBACK_URL_KEY);
        if ($("#feedbackUrlInput")) $("#feedbackUrlInput").value = DEFAULT_FEEDBACK_URL;
        api()?.notice("已恢复默认腾讯文档反馈表", false, 2200);
        return;
      }
      localStorage.setItem(FEEDBACK_URL_KEY, val);
      api()?.notice("问题反馈地址已保存", false, 2200);
    });

    $("#copyDiagReportBtn")?.addEventListener("click", async () => {
      try {
        const res = hostSync("app.diagnosticReport", { sourceCount: api()?.state?.sources?.length ?? -1 });
        const ok = await copyTextFallback(res?.text || "");
        api()?.notice(ok ? "诊断信息已复制（已脱敏源地址），可直接粘贴到反馈表" : "复制失败，请查看诊断日志", !ok, 2800);
      } catch (err) {
        api()?.notice("生成诊断信息失败：" + (err?.message || err), true, 2600);
      }
    });

    $("#openFeedbackBtn")?.addEventListener("click", () => {
      const raw = ($("#feedbackUrlInput")?.value || localStorage.getItem(FEEDBACK_URL_KEY) || DEFAULT_FEEDBACK_URL).trim();
      if (raw) {
        localStorage.setItem(FEEDBACK_URL_KEY, raw);
        try {
          hostSync("shell.openExternal", { url: raw });
        } catch (err) {
          api()?.notice("无法打开链接：" + (err?.message || err), true, 3000);
        }
        return;
      }
      const repoVal = ($("#updateRepoInput")?.value || localStorage.getItem(UPDATE_SOURCE_KEY) || "").trim();
      const repoMatch = repoVal.match(/^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i);
      if (repoMatch) {
        hostSync("shell.openExternal", { url: `https://github.com/${repoMatch[1]}/issues/new` });
        return;
      }
      createModal("配置问题反馈入口（无需 Git 账号）", `
        <div class="notice-doc">
          <p style="margin:0 0 10px;color:var(--text);">你尚未配置「问题反馈链接」。推荐直接使用免登录的在线收集表，用户点按钮就能提交 Bug：</p>
          <ul>
            <li><b>飞书多维表格 → 收集表单（最推荐）</b>：支持截图上传、设备系统/版本字段，自动汇总成看板表格。</li>
            <li><b>腾讯文档 → 收集表 / 问卷</b>：微信即可管理，填写者无需 Git 账号。</li>
            <li><b>腾讯云兔小巢 / 金数据</b>：带状态分类与用户回复通知。</li>
          </ul>
          <p style="margin:10px 0 0;color:var(--muted);">把表单链接粘贴到输入框保存后，「提交问题」即可一键打开；先点「复制诊断信息」还能自动带上系统环境与脱敏日志。</p>
        </div>`, 520);
    });

    if (autoCheckOn && savedRepo) {
      setTimeout(() => runCheckUpdate(true), 2500);
    }
  }

  function ensureSettingsParityCards() {
    enhanceAboutUpdateAndFeedback();
    initSpaceShell();
    enhanceGeneralAppearanceCard();
    enhanceBrowseSettingsRow();
    injectXtreamImporter();
    enhanceSourceImportTabs();
    injectStoragePathsCard();
    enhanceDiagnosticsBackupAndMaintenance();
  }

  function bootParity() {
    applyAppearancePrefs();
    ensureSettingsParityCards();
    wireHomeSectionEditButton();
    applySourceAppearances();

    const srcList = $("#sourceList");
    if (srcList) {
      new MutationObserver(() => applySourceAppearances()).observe(srcList, { childList: true });
    }
    const grid = $("#grid");
    if (grid) {
      new MutationObserver(() => {
        if (document.body.dataset.view === "search") enhanceSearchScopePills();
        if (document.body.dataset.view === "favorites") enhanceFavoritesControls();
      }).observe(grid, { childList: true });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootParity);
  else bootParity();
})();
