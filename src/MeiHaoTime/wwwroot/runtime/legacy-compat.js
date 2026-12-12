/* 旧版 WidgetMetadata (Forward/Widget) 与 XPTV 脚本兼容垫片 */
(function () {
  function safeStr(v, fb = "") { return v == null ? fb : String(v); }

  if (typeof globalThis.argsify !== "function") {
    globalThis.argsify = function (input) {
      if (typeof input === "string") {
        try { return JSON.parse(input); } catch { return {}; }
      }
      return input && typeof input === "object" ? input : {};
    };
  }
  if (typeof globalThis.jsonify !== "function") {
    globalThis.jsonify = function (obj) {
      try { return typeof obj === "string" ? obj : JSON.stringify(obj ?? {}); } catch { return "{}"; }
    };
  }
  if (typeof globalThis.$print !== "function") {
    globalThis.$print = function () {
      try { if (typeof window.__nativeLog === "function") window.__nativeLog([...arguments].map(String).join(" ")); } catch { }
    };
  }
  if (typeof globalThis.$fetch === "undefined" && typeof globalThis.Widget !== "undefined") {
    globalThis.$fetch = {
      get: function (url, opts = {}) {
        return Widget.http.get(url, opts).then((res) => ({
          data: res.data ?? res.body ?? "",
          statusCode: res.statusCode ?? 200,
          headers: res.headers || {}
        }));
      },
      post: function (url, data, opts = {}) {
        return Widget.http.post(url, data, opts).then((res) => ({
          data: res.data ?? res.body ?? "",
          statusCode: res.statusCode ?? 200,
          headers: res.headers || {}
        }));
      }
    };
  }

  function mapLegacyItem(raw, fallbackTitle = "未命名") {
    if (!raw || typeof raw !== "object") return null;
    const id = safeStr(raw.vod_id ?? raw.id ?? raw.link ?? raw.url ?? raw.name ?? raw.title);
    const title = safeStr(raw.vod_name ?? raw.title ?? raw.name, fallbackTitle);
    const poster = safeStr(raw.vod_pic ?? raw.poster ?? raw.pic ?? raw.cover ?? raw.posterUrl);
    const subtitle = safeStr(raw.vod_remarks ?? raw.remarks ?? raw.subtitle ?? raw.rating ?? "");
    const summary = safeStr(raw.vod_content ?? raw.description ?? raw.overview ?? "");
    if (!id && !title) return null;
    return {
      id: id || title,
      title,
      poster,
      backdrop: safeStr(raw.backdrop ?? raw.backdropUrl ?? ""),
      subtitle,
      summary,
      kind: raw.mediaType === "movie" ? "movie" : (raw.mediaType === "tv" ? "series" : "unknown"),
      _raw: raw
    };
  }

  function tryAdaptWidget() {
    const meta = globalThis.WidgetMetadata;
    if (!meta || typeof meta !== "object") return false;
    const modules = Array.isArray(meta.modules) ? meta.modules : [];
    const listMods = modules.filter((m) => m && m.functionName && typeof globalThis[m.functionName] === "function");
    if (!listMods.length) return false;

    const searchMod = listMods.find((m) => /search/i.test(safeStr(m.id || m.functionName || m.title))) || null;
    const browseMods = listMods.filter((m) => m !== searchMod);
    const defaultMod = browseMods[0] || listMods[0];
    const cacheMap = new Map();

    const spec = {
      api: "1.3",
      id: safeStr(meta.id, "legacy.widget." + Date.now()),
      name: safeStr(meta.title || meta.name, "Widget 兼容源"),
      version: safeStr(meta.version, "1.0.0"),
      allowHttp: true,
      filters: async () => {
        if (browseMods.length <= 1) return [];
        return [{
          key: "module",
          label: "栏目",
          type: "select",
          default: defaultMod.functionName,
          options: browseMods.map((m) => ({
            label: safeStr(m.title || m.functionName),
            value: safeStr(m.functionName),
            home: true
          }))
        }];
      },
      list: async (_ctx, req = {}) => {
        const fnName = (req.filters && req.filters.module) || defaultMod.functionName;
        const fn = globalThis[fnName] || globalThis[defaultMod.functionName];
        const page = Number(req.cursor || 1) || 1;
        const raw = await fn({ page });
        const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : []);
        const items = arr.map((x) => {
          const item = mapLegacyItem(x);
          if (item) cacheMap.set(item.id, x);
          return item;
        }).filter(Boolean);
        return { items, nextCursor: items.length >= 10 ? String(page + 1) : null };
      },
      search: searchMod ? async (_ctx, req = {}) => {
        const fn = globalThis[searchMod.functionName];
        const page = Number(req.cursor || 1) || 1;
        const raw = await fn({ keyword: req.query || "", query: req.query || "", page });
        const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : []);
        const items = arr.map((x) => {
          const item = mapLegacyItem(x);
          if (item) cacheMap.set(item.id, x);
          return item;
        }).filter(Boolean);
        return { items, nextCursor: null };
      } : undefined,
      detail: async (_ctx, req = {}) => {
        const id = safeStr(req.id);
        let raw = cacheMap.get(id) || {};
        if (typeof globalThis.loadDetail === "function") {
          try {
            const loaded = await globalThis.loadDetail(raw.link || raw.url || id);
            if (loaded && typeof loaded === "object") raw = { ...raw, ...loaded };
          } catch { }
        }
        const epsRaw = Array.isArray(raw.episodes) ? raw.episodes
          : (Array.isArray(raw.childItems) ? raw.childItems : []);
        const episodes = epsRaw.length
          ? epsRaw.map((ep, idx) => ({
              id: safeStr(ep.link || ep.url || ep.id || idx),
              name: safeStr(ep.title || ep.name, `第 ${idx + 1} 集`)
            }))
          : [{ id: safeStr(raw.videoUrl || raw.url || raw.link || id), name: "正片" }];
        cacheMap.set(id, raw);
        return {
          id,
          title: safeStr(raw.vod_name || raw.title || raw.name, "未命名"),
          poster: safeStr(raw.vod_pic || raw.poster || raw.posterUrl),
          summary: safeStr(raw.vod_content || raw.description || ""),
          groups: [{ id: "default", name: "默认线路", episodes }]
        };
      },
      play: async (_ctx, req = {}) => {
        const epId = safeStr(req.episodeId || req.contentId);
        let playUrl = /^https?:\/\//i.test(epId) ? epId : "";
        let headers = {};
        if (!playUrl && typeof globalThis.loadDetail === "function") {
          try {
            const d = await globalThis.loadDetail(epId);
            if (d && (d.videoUrl || d.url)) playUrl = d.videoUrl || d.url;
            if (d && d.customHeaders) headers = d.customHeaders;
          } catch { }
        }
        if (!playUrl) throw new Error("旧版 Widget 未返回可播放地址");
        return { sources: [{ id: "legacy-1", name: "Widget 线路", url: playUrl, headers }] };
      }
    };
    globalThis.WeBox.define(spec);
    return true;
  }

  function tryAdaptXptv() {
    if (typeof globalThis.getCards !== "function" && typeof globalThis.getPlayinfo !== "function") return false;
    let cfg = {};
    if (typeof globalThis.getConfig === "function") {
      try {
        const res = globalThis.getConfig();
        if (res && typeof res.then !== "function") {
          cfg = typeof res === "string" ? JSON.parse(res) : (res || {});
        }
      } catch { }
    }
    const cacheMap = new Map();

    globalThis.WeBox.define({
      api: "1.3",
      id: safeStr(cfg.id, "legacy.xptv." + safeStr(cfg.title, "source").replace(/\s+/g, "_")),
      name: safeStr(cfg.title || cfg.name, "XPTV 兼容源"),
      version: safeStr(cfg.version, "1.0.0"),
      allowHttp: true,
      filters: async () => {
        if (typeof globalThis.getConfig === "function") {
          try {
            const r = await globalThis.getConfig();
            cfg = typeof r === "string" ? JSON.parse(r) : (r || {});
          } catch { }
        }
        const tabs = Array.isArray(cfg.tabs) ? cfg.tabs : [];
        if (!tabs.length) return [];
        return [{
          key: "tab",
          label: "频道",
          type: "select",
          default: safeStr(tabs[0]?.ext ? JSON.stringify(tabs[0].ext) : tabs[0]?.name),
          options: tabs.map((t) => ({
            label: safeStr(t.name || t.title),
            value: safeStr(t.ext ? JSON.stringify(t.ext) : (t.id || t.name)),
            home: true
          }))
        }];
      },
      list: async (_ctx, req = {}) => {
        const page = Number(req.cursor || 1) || 1;
        let ext = {};
        if (req.filters && req.filters.tab) {
          try { ext = JSON.parse(req.filters.tab); } catch { ext = { id: req.filters.tab }; }
        } else if (Array.isArray(cfg.tabs) && cfg.tabs[0]) {
          ext = cfg.tabs[0].ext || {};
        }
        const raw = await globalThis.getCards(JSON.stringify({ page, ...ext }));
        const parsed = typeof raw === "string" ? JSON.parse(raw) : (raw || {});
        const arr = Array.isArray(parsed.list) ? parsed.list : (Array.isArray(parsed) ? parsed : []);
        const items = arr.map((x) => {
          const item = mapLegacyItem(x);
          if (item) cacheMap.set(item.id, x);
          return item;
        }).filter(Boolean);
        return { items, nextCursor: items.length >= 10 ? String(page + 1) : null };
      },
      search: typeof globalThis.search === "function" ? async (_ctx, req = {}) => {
        const raw = await globalThis.search(JSON.stringify({ text: req.query || "", page: Number(req.cursor || 1) || 1 }));
        const parsed = typeof raw === "string" ? JSON.parse(raw) : (raw || {});
        const arr = Array.isArray(parsed.list) ? parsed.list : (Array.isArray(parsed) ? parsed : []);
        const items = arr.map((x) => {
          const item = mapLegacyItem(x);
          if (item) cacheMap.set(item.id, x);
          return item;
        }).filter(Boolean);
        return { items, nextCursor: null };
      } : undefined,
      detail: async (_ctx, req = {}) => {
        const id = safeStr(req.id);
        const cached = cacheMap.get(id) || {};
        let tracks = [];
        if (typeof globalThis.getTracks === "function") {
          const raw = await globalThis.getTracks(JSON.stringify({ ext: cached.ext || { id } }));
          const parsed = typeof raw === "string" ? JSON.parse(raw) : (raw || {});
          tracks = Array.isArray(parsed.list) ? parsed.list : (Array.isArray(parsed) ? parsed : []);
        }
        const groups = tracks.length ? tracks.map((g, gi) => ({
          id: "g_" + gi,
          name: safeStr(g.title || g.name, "线路 " + (gi + 1)),
          episodes: (Array.isArray(g.tracks) ? g.tracks : []).map((t, ti) => ({
            id: JSON.stringify(t.ext || t.pan || t.url || (gi + "_" + ti)),
            name: safeStr(t.name || t.title, "第 " + (ti + 1) + " 集")
          }))
        })) : [{ id: "default", name: "默认线路", episodes: [{ id: JSON.stringify(cached.ext || { id }), name: "正片" }] }];
        return {
          id,
          title: safeStr(cached.vod_name || cached.title || cached.name, "未命名"),
          poster: safeStr(cached.vod_pic || cached.poster),
          summary: safeStr(cached.vod_content || cached.description || ""),
          groups
        };
      },
      play: async (_ctx, req = {}) => {
        let ext = req.episodeId;
        try { ext = JSON.parse(req.episodeId); } catch { }
        const raw = await globalThis.getPlayinfo(JSON.stringify({ ext }));
        const parsed = typeof raw === "string" ? JSON.parse(raw) : (raw || {});
        const urls = Array.isArray(parsed.urls) ? parsed.urls : (parsed.url ? [parsed.url] : []);
        const sources = urls.filter(Boolean).map((u, idx) => ({
          id: "xptv-" + idx,
          name: "XPTV 线路 " + (idx + 1),
          url: typeof u === "string" ? u : safeStr(u.url),
          headers: parsed.headers || (typeof u === "object" ? u.headers : {}) || {}
        })).filter((s) => s.url);
        if (!sources.length) throw new Error("XPTV 未返回可播放地址");
        return { sources };
      }
    });
    return true;
  }

  window.__wbTryAdaptLegacy = function () {
    if (window.__wbHasSource && window.__wbHasSource()) return true;
    try {
      if (tryAdaptWidget()) return true;
    } catch { }
    try {
      if (tryAdaptXptv()) return true;
    } catch { }
    return false;
  };
})();
