const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const STORE = {
  sources: "meihao.sources.v1",
  history: "meihao.history.v1",
  favorites: "meihao.favorites.v1",
  speed: "meihao.speed.v1"
};
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const MAX_HISTORY = 100;

const BUILTIN_SOURCES = [];
const MAIN_NAV = ["电影", "电视剧", "综艺", "动漫", "短剧"];

const state = {
  sources: [],
  catalogs: new Map(),
  health: new Map(),
  homeCache: null,
  homeTimer: null,
  currentView: "home",
  currentCategory: "电影",
  currentSubtype: "全部",
  browsePage: 0,
  browseHasMore: false,
  browseKeys: new Set(),
  browseToken: 0,
  detail: null,
  play: null,
  hls: null,
  pendingResume: null,
  searchKeyword: "",
  localFilter: "",
  sourceFilter: "",
  detailToken: 0,
  batchMode: false,
  batchKeys: [],
  selectedKeys: new Set(),
  discoveryFilters: { sourceId: "", defs: [], values: {}, page: 1, hasMore: false }
};

/* ---------------- basics ---------------- */

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function stripHtml(value) {
  return String(value ?? "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

function posterUrl(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (text.startsWith("//")) return "https:" + text;
  return /^https?:\/\//i.test(text) ? text : "";
}

function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { }
}

function confirmDialog(title, message, confirmText = "删除") {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "confirm-dialog";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.innerHTML = `<div class="confirm-panel"><h3 class="confirm-title">${escapeHtml(title)}</h3><p class="confirm-body">${escapeHtml(message)}</p><div class="confirm-actions"><button type="button" class="confirm-cancel">取消</button><button type="button" class="confirm-ok">${escapeHtml(confirmText)}</button></div></div>`;
    const close = (value) => {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      resolve(value);
    };
    const onKey = (event) => { if (event.key === "Escape") { event.preventDefault(); close(false); } };
    overlay.querySelector(".confirm-cancel").addEventListener("click", () => close(false));
    overlay.querySelector(".confirm-ok").addEventListener("click", () => close(true));
    overlay.addEventListener("click", (event) => { if (event.target === overlay) close(false); });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(overlay);
    overlay.querySelector(".confirm-ok").focus();
  });
}

function notice(text, isError = false, ms = 4000) {
  const el = $("#notice");
  el.textContent = String(text || "");
  el.classList.toggle("error", isError);
  el.classList.add("show");
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => el.classList.remove("show"), ms);
}

function logStep(message) {
  try { window.__hostCall("app.log", { message: String(message) }); } catch { }
}

function normalizeUrl(text) {
  let value = String(text || "").trim().replace(/^["'<]+|["'>]+$/g, "");
  if (!value) return "";
  if (!/^https?:\/\//i.test(value)) value = "https://" + value;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return "";
    return url.toString();
  } catch { return ""; }
}

const SOURCE_NAME_HINTS = {
  "apibfzy.com": "暴风资源",
  "api.wsyzy.net": "无水印资源",
  "api.ffzyapi.com": "非凡资源"
};

function sourceNameFromUrl(url, fallback = "") {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return fallback || SOURCE_NAME_HINTS[host] || host;
  } catch { return fallback || "播放源"; }
}

/* ---------------- source storage ---------------- */

function normalizeSourceKind(kind) {
  return ["js", "xml", "tmdb", "bangumi", "live"].includes(kind) ? kind : "json";
}

function loadSources() {
  const saved = readJson(STORE.sources, null);
  if (Array.isArray(saved)) {
    state.sources = saved.filter((s) => s && (s.url || s.script || s.enc || s.playlist || s.kind === "tmdb")).map((s) => {
      const url = s.url ? normalizeUrl(s.url) : "";
      const kind = normalizeSourceKind(s.kind);
      let name = String(s.name || sourceNameFromUrl(url));
      if (url) {
        const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } })();
        if (name === host && SOURCE_NAME_HINTS[host]) name = SOURCE_NAME_HINTS[host];
        if (!name) name = sourceNameFromUrl(url);
      }
      return {
        id: String(s.id || "src-" + Math.random().toString(36).slice(2)),
        name: name || "播放源",
        url,
        kind,
        script: typeof s.script === "string" ? s.script : "",
        playlist: typeof s.playlist === "string" ? s.playlist : "",
        enc: typeof s.enc === "string" ? s.enc : "",
        meta: s.meta && typeof s.meta === "object"
          ? {
              id: String(s.meta.id || ""),
              title: String(s.meta.title || ""),
              version: String(s.meta.version || ""),
              icon: String(s.meta.icon || ""),
              sourceCategory: String(s.meta.sourceCategory || ""),
              liveGuideUrl: String(s.meta.liveGuideUrl || ""),
              liveCatchupDays: Number(s.meta.liveCatchupDays || 0),
              liveProgrammes: typeof s.meta.liveProgrammes === "boolean" ? s.meta.liveProgrammes : undefined
            }
          : null,
        manifest: s.manifest && typeof s.manifest === "object"
          ? {
              id: String(s.manifest.id || ""),
              name: String(s.manifest.name || ""),
              version: String(s.manifest.version || ""),
              api: String(s.manifest.api || ""),
              category: String(s.manifest.category || ""),
              requires: Array.isArray(s.manifest.requires) ? s.manifest.requires.map(String) : []
            }
          : null,
        lastCheck: s.lastCheck && typeof s.lastCheck === "object"
          ? { status: String(s.lastCheck.status || ""), label: String(s.lastCheck.label || ""), message: String(s.lastCheck.message || ""), detail: String(s.lastCheck.detail || ""), at: Number(s.lastCheck.at) || 0 }
          : null,
        forceAttempt: !!s.forceAttempt,
        autoDisabled: !!s.autoDisabled,
        importedFrom: String(s.importedFrom || ""),
        importedAt: Number(s.importedAt) || 0,
        fileName: typeof s.fileName === "string" ? s.fileName : "",
        autoName: !!s.autoName,
        enabled: s.enabled !== false,
        builtin: !!s.builtin,
        audio: !!s.audio,
        homeVisible: s.homeVisible !== false,
        previousRevision: s.previousRevision || null,
        useProxy: s.useProxy === true ? true : s.useProxy === false ? false : null
      };
    }).filter((s) => s.url || s.script || s.enc || s.playlist || s.kind === "tmdb");
  } else {
    state.sources = BUILTIN_SOURCES.map((s) => ({ ...s, kind: "json" }));
    saveSources();
  }
}

function saveSources() {
  writeJson(STORE.sources, state.sources);
}

const BUILTIN_JS_SOURCES = [
  { id: "builtin-podcasts", name: "播客", path: "sources/podcasts.webox.js" },
  { id: "builtin-radio", name: "电台", path: "sources/radio.webox.js" }
];

async function ensureBuiltinJsSources() {
  let changed = false;
  for (const def of BUILTIN_JS_SOURCES) {
    let source = state.sources.find((s) => s.id === def.id)
      || state.sources.find((s) => s.builtin && s.kind === "js" && s.name === def.name);
    if (!source) {
      source = {
        id: def.id, name: def.name, url: "", kind: "js", script: "", enc: "",
        enabled: true, builtin: true, autoName: false, importedFrom: "builtin", importedAt: Date.now()
      };
      state.sources.push(source);
      changed = true;
    }
    if (!source.script) {
      try {
        const response = await fetch(def.path);
        if (!response.ok) throw new Error("HTTP " + response.status);
        const code = await response.text();
        const manifest = parseWeBoxManifest(code);
        if (!manifest) throw new Error("脚本无效");
        source.script = code;
        source.manifest = { id: manifest.id, name: manifest.name, version: manifest.version, api: manifest.api, requires: manifest.requires };
        source.name = manifest.name || source.name;
        source.audio = (manifest.requires || []).includes("audio");
        source.enabled = true;
        changed = true;
      } catch (error) {
        logStep("builtin source failed " + def.name + ": " + (error?.message || error));
      }
    }
  }
  if (changed) saveSources();
}

function enabledSources() {
  return state.sources.filter((s) => s.enabled);
}

function findSource(id) {
  return state.sources.find((s) => s.id === id);
}

function isJsSource(source) {
  return source?.kind === "js";
}

function canonicalUrl(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  try {
    const url = new URL(text);
    url.hash = "";
    const path = url.pathname.replace(/\/+$/, "") || "/";
    return url.protocol.toLowerCase() + "//" + url.host.toLowerCase() + path + (url.search || "");
  } catch { return text.toLowerCase(); }
}

const SUPPORTED_WEBOX_API = ["1.0", "1.1", "1.2", "1.3", "1.4", "1.5"];
const UNSUPPORTED_CAPABILITIES = ["cencDash"];
const PLAY_ONLY_CAPABILITIES = ["cencDash"];
const CAPABILITY_LABELS = {
  dom: "缺 DOM",
  browserSession: "缺浏览器会话",
  binary: "缺二进制能力",
  cencMp4: "缺 CENC",
  cencDash: "缺 DASH CENC",
  mediaProcessor: "缺媒体处理",
  imageDecoder: "缺图片解码"
};
const CAPABILITY_NAMES = {
  dom: "DOM 验证",
  browserSession: "浏览器会话",
  binary: "二进制读写",
  cencMp4: "CENC 加密",
  cencDash: "DASH CENC 加密",
  mediaProcessor: "媒体处理",
  imageDecoder: "图片解码"
};

function parseWeBoxManifest(code) {
  const text = String(code || "");
  const at = text.indexOf("WeBox.define");
  if (at < 0) return null;
  const head = text.slice(at, at + 6000);
  const field = (name) => {
    const match = new RegExp("\\b" + name + "\\s*:\\s*['\"]([^'\"]+)['\"]").exec(head);
    return match ? match[1] : "";
  };
  const requiresRaw = (/\brequires\s*:\s*\[([\s\S]*?)\](?=\s*[,}])/.exec(head) || [])[1] || "";
  const staticRequiresRaw = requiresRaw
    .replace(/\.\.\.\([^)]*\)/g, "")
    .replace(/[^,\[]*\?[^,\]]*:[^,\]]*/g, "");
  const requires = [...staticRequiresRaw.matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1]);
  let version = field("version");
  if (!version) {
    const constant = /(?:SOURCE_VERSION|VERSION)\s*=\s*['"]([^'"]+)['"]/.exec(text);
    if (constant) version = constant[1];
  }
  return { id: field("id"), name: field("name"), version, api: field("api"), category: field("category"), requires };
}

function manifestIssue(manifest) {
  if (!manifest) return null;
  if (manifest.api && !SUPPORTED_WEBOX_API.includes(manifest.api)) {
    return { group: "incompatible", label: "版本不兼容", message: `脚本要求 WeBox 原生接口 ${manifest.api}，当前最高支持 1.5` };
  }
  const requires = Array.isArray(manifest.requires) ? manifest.requires : [];
  const missing = requires.filter((item) => UNSUPPORTED_CAPABILITIES.includes(item));
  if (!missing.length) return null;
  const playOnly = missing.every((item) => PLAY_ONLY_CAPABILITIES.includes(item));
  const labels = missing.map((item) => CAPABILITY_LABELS[item] || item);
  const names = missing.map((item) => CAPABILITY_NAMES[item] || item);
  return {
    group: "capability",
    playOnly,
    label: playOnly ? "仅目录可用" : labels.join("、"),
    message: playOnly
      ? `脚本播放阶段需要 ${names.join("、")}，目录与搜索可正常使用`
      : `脚本声明需要 ${names.join("、")}，当前版本不支持`
  };
}

function sourceManifest(source) {
  if (!isJsSource(source)) return null;
  if (source.manifest && (source.manifest.id || source.manifest.name)) return source.manifest;
  if (source.meta?.id) {
    return { id: source.meta.id, name: source.meta.title || "", version: source.meta.version || "", api: "", requires: [] };
  }
  let code = source.script;
  if (!code && source.enc) {
    try { code = window.__hostCall("script.decrypt", { text: source.enc }); } catch { code = ""; }
  }
  const manifest = parseWeBoxManifest(code);
  if (manifest) source.manifest = manifest;
  return manifest;
}

function sourceIdentity(source) {
  if (isJsSource(source)) {
    const manifest = sourceManifest(source) || {};
    return {
      id: String(manifest.id || source.meta?.id || ""),
      name: String(manifest.name || source.meta?.title || source.name || ""),
      version: String(manifest.version || source.meta?.version || ""),
      url: source.url || ""
    };
  }
  return { id: "", name: source.name || "", version: "", url: source.url || "" };
}

function identitiesMatch(a, b) {
  if (a.id && b.id) return a.id === b.id;
  if (a.name && b.name && a.name === b.name) {
    if (a.version && b.version) return a.version === b.version;
    if (a.url && b.url) return canonicalUrl(a.url) === canonicalUrl(b.url);
    return true;
  }
  if (a.url && b.url) return canonicalUrl(a.url) === canonicalUrl(b.url);
  return false;
}

function compareVersions(a, b) {
  const pa = String(a || "").split(/[^\d]+/).filter(Boolean).map(Number);
  const pb = String(b || "").split(/[^\d]+/).filter(Boolean).map(Number);
  const length = Math.max(pa.length, pb.length);
  for (let index = 0; index < length; index += 1) {
    const left = pa[index] || 0;
    const right = pb[index] || 0;
    if (left !== right) return left - right;
  }
  return 0;
}

function classifyFailure(source, error, stage = "") {
  const raw = String(error?.message || error || "");
  let code = "";
  let message = raw;
  const jsonMatch = raw.match(/WBX_ERROR:(\{[\s\S]*\})/);
  if (jsonMatch) {
    try {
      const data = JSON.parse(jsonMatch[1]);
      code = String(data.code || "");
      message = String(data.message || raw);
    } catch { }
  }
  const all = (code + " " + message + " " + raw).toLowerCase();
  const label = (status, text) => ({ status, label: SOURCE_STATUS_LABELS[status] || text, message: message || text, detail: raw });
  if (code === "AUTH_REQUIRED" || /登录|认证失败|auth_required/.test(all)) return label("auth");
  if (message.includes("缺少独立计算") || message.includes("计算能力") || /缺少.*compute|compute.*缺少/.test(all)) return label("compute");
  if (message.includes("缺少 DOM") || message.includes("DOM 验证") || /dom.*缺少|缺少.*dom/.test(all)) return label("dom");
  if (message.includes("网页会话") || all.includes("browsersession")) return label("browser");
  if (message.includes("需要更新的 WeBox 原生接口") || message.includes("原生接口")) return label("incompatible");
  if (/not valid json|unexpected token.*json|json.*unexpected token|重复返回同一页/.test(all)) return label("format");
  if (stage === "load" && /syntaxerror|unexpected token|referenceerror|typeerror|is not defined|is not a function/.test(all)) return label("syntax");
  if (code === "UNSUPPORTED" || message.includes("不支持")) return label("unsupported");
  if (source.kind !== "js" && /HTTP 401/.test(raw)) return label("auth");
  if (code === "NETWORK" || code === "TIMEOUT" || /超时|timed?\s*out|network|网络请求失败|无法连接|积极拒绝|HTTP [45]\d\d/.test(all)) return label("network");
  if (code === "INVALID_RESPONSE" || /格式|解析失败|不是有效|无效|为空|播放源返回错误/.test(message)) return label("format");
  return label("error");
}

const SOURCE_STATUS_LABELS = {
  pending: "已导入",
  enabled: "已启用",
  ok: "可加载",
  auth: "需登录",
  dom: "缺 DOM",
  compute: "缺计算",
  browser: "缺浏览器会话",
  capability: "当前版本不支持",
  unsupported: "当前版本不支持",
  incompatible: "版本不兼容",
  syntax: "语法错误",
  format: "格式错误",
  network: "网络错误",
  error: "加载失败",
  disabled: "已停用"
};

function sourceStatusInfo(source) {
  const health = state.health.get(source.id);
  if (health) {
    if (health.ok) {
      return {
        status: "ok",
        label: SOURCE_STATUS_LABELS.ok,
        message: health.message || "",
        latency: source.kind === "js" ? null : health.latency
      };
    }
    return {
      status: health.status || "error",
      label: health.label || SOURCE_STATUS_LABELS[health.status] || SOURCE_STATUS_LABELS.error,
      message: health.message || ""
    };
  }
  if (source.lastCheck) {
    return {
      status: source.lastCheck.status || "error",
      label: source.lastCheck.label || SOURCE_STATUS_LABELS[source.lastCheck.status] || SOURCE_STATUS_LABELS.error,
      message: source.lastCheck.message || ""
    };
  }
  return source.enabled
    ? { status: "enabled", label: SOURCE_STATUS_LABELS.enabled, message: "" }
    : { status: "pending", label: SOURCE_STATUS_LABELS.pending, message: "" };
}

function setProbeSuccess(source, extra = {}) {
  state.health.set(source.id, {
    ...extra,
    ok: true,
    latency: Math.round(extra.latency || 0),
    checkedAt: Date.now(),
    status: "ok",
    label: SOURCE_STATUS_LABELS.ok,
    message: extra.message || "可加载"
  });
  source.lastCheck = null;
  source.autoDisabled = false;
  source.forceAttempt = false;
  saveSources();
}

function setProbeFailure(source, error, stage = "") {
  const info = classifyFailure(source, error, stage);
  state.health.set(source.id, {
    ok: false,
    latency: 0,
    checkedAt: Date.now(),
    status: info.status,
    label: info.label,
    message: info.message,
    detail: info.detail
  });
  source.lastCheck = { status: info.status, label: info.label, message: info.message, detail: info.detail, at: Date.now() };
  const hardFailure = ["syntax", "incompatible", "unsupported", "capability"].includes(info.status);
  if (hardFailure && !source.forceAttempt) {
    source.enabled = false;
    source.autoDisabled = true;
  }
  saveSources();
  return info;
}

function sourceStatusBadge(source) {
  const info = sourceStatusInfo(source);
  const latency = info.status === "ok" && info.latency ? ` ${info.latency}ms` : "";
  const label = info.status === "ok" && !source.enabled ? `${info.label} · 已停用${latency}` : info.label + latency;
  return `<span class="source-status ${escapeHtml(info.status)}" title="${escapeHtml(info.message || info.label)}">${escapeHtml(label)}</span>`;
}

function storedIdentityMatch(a, b) {
  if (a.id && b.id) return a.id === b.id;
  if (a.name && b.name && a.name === b.name && a.version && b.version) return a.version === b.version;
  return !!(a.url && b.url && canonicalUrl(a.url) === canonicalUrl(b.url));
}

function betterStoredSource(a, b) {
  const aLocal = !!a.fileName;
  const bLocal = !!b.fileName;
  if (aLocal !== bLocal) return aLocal;
  const aVersion = a.manifest?.version || a.meta?.version || "";
  const bVersion = b.manifest?.version || b.meta?.version || "";
  return compareVersions(aVersion, bVersion) > 0;
}

function remapRecordVariants(record, idMap) {
  const variants = Array.isArray(record.variants) ? record.variants : [];
  const seen = new Set();
  record.variants = variants.map((variant) => ({
    ...variant,
    sourceId: idMap.get(variant.sourceId) || variant.sourceId,
    sourceName: (idMap.get(variant.sourceId) ? state.sources.find((s) => s.id === idMap.get(variant.sourceId))?.name : variant.sourceName) || variant.sourceName
  })).filter((variant) => {
    const key = variant.sourceId + ":" + variant.vodId;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (record.sourceId && idMap.has(record.sourceId)) record.sourceId = idMap.get(record.sourceId);
  if (record.candidateKey) {
    const parts = String(record.candidateKey).split(":");
    if (idMap.has(parts[0])) {
      parts[0] = idMap.get(parts[0]);
      record.candidateKey = parts.join(":");
    }
  }
  return record;
}

function dedupeStoredSources() {
  const kept = [];
  const idMap = new Map();
  for (const source of state.sources) {
    const identity = sourceIdentity(source);
    const match = kept.find((item) => storedIdentityMatch(sourceIdentity(item), identity));
    if (!match) { kept.push(source); continue; }
    let winner = match;
    let loser = source;
    if (betterStoredSource(source, match)) {
      winner = source;
      loser = match;
      kept[kept.indexOf(match)] = source;
    }
    idMap.set(loser.id, winner.id);
    if (!winner.meta && loser.meta) winner.meta = loser.meta;
    if (!winner.script && !winner.enc && (loser.script || loser.enc)) {
      winner.script = loser.script;
      winner.enc = loser.enc;
      winner.fileName = winner.fileName || loser.fileName;
    }
    if (!winner.manifest && loser.manifest) winner.manifest = loser.manifest;
  }
  if (!idMap.size) return 0;
  state.sources = kept;
  const history = readHistory();
  if (history.length) writeJson(STORE.history, history.map((record) => remapRecordVariants(record, idMap)).slice(0, MAX_HISTORY));
  const favorites = readJson(STORE.favorites, []);
  if (favorites.length) writeJson(STORE.favorites, favorites.map((record) => remapRecordVariants(record, idMap)));
  saveSources();
  logStep("dedupe sources removed " + idMap.size);
  return idMap.size;
}

function addSource(url, name = "", kind = "json") {
  const normalized = normalizeUrl(url);
  if (!normalized) throw new Error("播放源地址格式不正确");
  const canonical = canonicalUrl(normalized);
  if (state.sources.some((s) => !isJsSource(s) && canonicalUrl(s.url) === canonical)) throw new Error("这个播放源已经添加过了");
  const source = {
    id: "src-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: sourceNameFromUrl(normalized, name),
    url: normalized,
    kind: normalizeSourceKind(kind),
    script: "",
    enc: "",
    meta: null,
    manifest: null,
    lastCheck: null,
    forceAttempt: false,
    autoDisabled: false,
    importedFrom: "url",
    importedAt: Date.now(),
    fileName: "",
    enabled: true,
    builtin: false
  };
  state.sources.push(source);
  saveSources();
  return source;
}

function removeSource(id) {
  state.sources = state.sources.filter((s) => s.id !== id);
  state.catalogs.delete(id);
  state.health.delete(id);
  dropJsSandbox(id);
  saveSources();
}

/* ---------------- VOD protocol: JSON / XML ---------------- */

const XML_ACCEPT = "application/xml,text/xml,text/plain,*/*";

function textOfXml(node) {
  return stripHtml(node?.textContent || "");
}

function parseMacCmsXml(text) {
  let doc;
  try { doc = new DOMParser().parseFromString(String(text || ""), "application/xml"); }
  catch { throw new Error("播放源返回的 XML 无法解析"); }
  if (doc.querySelector("parsererror")) throw new Error("播放源返回的 XML 格式有误");
  const listEl = doc.querySelector("list");
  if (!listEl) throw new Error("播放源返回内容不是影视 XML 接口");
  const videos = [...doc.querySelectorAll("list > video")];
  const classes = [];
  const seenClasses = new Set();
  for (const ty of doc.querySelectorAll("class > ty")) {
    const id = ty.getAttribute("id") || ty.getAttribute("tid") || "";
    const name = textOfXml(ty);
    if (!id || !name || seenClasses.has(id)) continue;
    seenClasses.add(id);
    classes.push({ type_id: id, type_pid: ty.getAttribute("pid") || "0", type_name: name });
  }
  const list = videos.map((video) => {
    const pick = (tag) => textOfXml(video.querySelector(tag));
    const dds = [...video.querySelectorAll("dl > dd")];
    const dt = pick("dt");
    const tid = pick("tid");
    const typeName = pick("type");
    if (tid && typeName && !seenClasses.has(tid)) {
      seenClasses.add(tid);
      classes.push({ type_id: tid, type_pid: "0", type_name: typeName });
    }
    const groups = dds.map((dd, index) => ({
      flag: dd.getAttribute("flag") || dt || `线路 ${index + 1}`,
      playing: String(dd.textContent || "").trim()
    })).filter((group) => group.playing);
    return {
      vod_id: pick("id"),
      vod_name: pick("name"),
      vod_pic: pick("pic"),
      vod_year: pick("year"),
      type_name: typeName,
      vod_remarks: pick("note") || pick("state"),
      vod_area: pick("area"),
      vod_lang: pick("lang"),
      vod_score: pick("score"),
      vod_actor: pick("actor"),
      vod_director: pick("director"),
      vod_content: pick("des"),
      vod_play_from: groups.length ? groups.map((group) => group.flag).join("$$$") : dt,
      vod_play_url: groups.map((group) => group.playing).join("$$$")
    };
  });
  return {
    code: "1",
    list,
    class: classes,
    page: Number(listEl.getAttribute("page")) || 1,
    pagecount: Number(listEl.getAttribute("pagecount")) || 1,
    total: Number(listEl.getAttribute("recordcount")) || list.length
  };
}

function proxyModeFor(source) {
  return source?.useProxy === true ? "proxy" : source?.useProxy === false ? "direct" : "global";
}

function ensureTmdbSource() {
  if (state.sources.some((source) => source.kind === "tmdb")) return;
  state.sources.push({
    id: "builtin-tmdb", name: "TMDB", url: "", kind: "tmdb", script: "", enc: "",
    enabled: true, builtin: true, autoName: false, importedFrom: "builtin", importedAt: Date.now()
  });
  saveSources();
}

function tmdbBase() {
  return (localStorage.getItem("tmdb_url") || "https://tmdb.quswer.com").replace(/\/+$/, "");
}

async function tmdbGet(path, params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  const apiKey = localStorage.getItem("tmdb_key") || "";
  if (apiKey) query.set("api_key", apiKey);
  const url = tmdbBase() + path + (query.toString() ? "?" + query.toString() : "");
  const raw = await window.__nativeAsync(JSON.stringify({
    method: "request",
    params: { url, method: "GET", headers: { "User-Agent": UA, "Accept": "application/json" }, proxy: "global", timeout: 18 }
  }));
  const response = JSON.parse(raw);
  if (response.statusCode < 200 || response.statusCode >= 400) throw new Error("TMDB HTTP " + response.statusCode);
  try { return JSON.parse(response.data); } catch { throw new Error("TMDB 返回内容无效"); }
}

const TMDB_GENRES = {
  28: "动作", 12: "冒险", 16: "动画", 35: "喜剧", 80: "犯罪", 99: "纪录", 18: "剧情",
  10751: "家庭", 14: "奇幻", 36: "历史", 27: "恐怖", 10402: "音乐", 9648: "悬疑",
  10749: "爱情", 878: "科幻", 10770: "电视电影", 53: "惊悚", 10752: "战争", 37: "西部",
  10759: "动作冒险", 10762: "儿童", 10763: "新闻", 10764: "真人秀", 10765: "科幻奇幻",
  10766: "肥皂剧", 10767: "脱口秀", 10768: "战争政治"
};

function tmdbItem(raw, fallbackKind = "") {
  const kind = (raw.media_type === "tv" || (!raw.media_type && fallbackKind === "tv")) ? "tv" : "movie";
  const date = raw.release_date || raw.first_air_date || "";
  const genreNames = (raw.genre_ids || []).map((id) => TMDB_GENRES[id]).filter(Boolean);
  const isAnime = (raw.genre_ids || []).includes(16) || genreNames.some((g) => /动画|动漫/.test(g));
  return {
    vod_id: kind + ":" + raw.id,
    vod_name: raw.title || raw.name || "未命名",
    vod_pic: raw.poster_path ? "https://image.tmdb.org/t/p/w500" + raw.poster_path : "",
    vod_year: date ? date.slice(0, 4) : "",
    type_name: isAnime ? "动漫" : (kind === "tv" ? "电视剧" : "电影"),
    vod_remarks: "TMDB",
    vod_score: raw.vote_average ? String(Math.round(raw.vote_average * 10) / 10) : "",
    vod_content: raw.overview || "",
    popularity: Number(raw.popularity) || 0,
    _genres: genreNames,
    vod_play_from: "",
    vod_play_url: "",
    _backdrop: raw.backdrop_path ? "https://image.tmdb.org/t/p/original" + raw.backdrop_path : ""
  };
}

async function tmdbRequest(query) {
  const params = new URLSearchParams(String(query || ""));
  const page = Math.max(1, Number(params.get("pg")) || 1);
  let path = "/trending/all/day";
  let extra = {};
  if (params.get("wd")) {
    path = "/search/multi";
    extra.query = params.get("wd");
  } else {
    const type = params.get("t") || params.get("type") || "";
    const AREA_CODES = { "中国大陆": "CN", "中国香港": "HK", "中国台湾": "TW", "美国": "US", "日本": "JP", "韩国": "KR", "英国": "GB", "法国": "FR", "德国": "DE", "印度": "IN", "泰国": "TH", "加拿大": "CA", "澳大利亚": "AU", "西班牙": "ES", "意大利": "IT" };
    const LANG_CODES = { "国语": "zh", "粤语": "zh", "英语": "en", "日语": "ja", "韩语": "ko", "法语": "fr", "德语": "de", "西班牙语": "es", "意大利语": "it", "泰语": "th" };
    const areaRaw = params.get("area") || "";
    const langRaw = params.get("lang") || "";
    const area = AREA_CODES[areaRaw] || areaRaw;
    const lang = LANG_CODES[langRaw] || langRaw;
    const year = params.get("year") || "";
    const sort = params.get("sort") || "";
    const genreName = params.get("genre") || "";
    const genreId = Object.entries(TMDB_GENRES).find(([, name]) => name === genreName)?.[0] || "";
    if (type === "anime") {
      path = "/discover/tv";
      extra.with_genres = genreId && genreId !== "16" ? "16," + genreId : "16";
      if (area) extra.with_origin_country = area;
      if (lang) extra.with_original_language = lang;
      if (year) {
        const range = /^(\d{4})-(\d{4})$/.exec(year);
        if (range) { extra["first_air_date.gte"] = range[1] + "-01-01"; extra["first_air_date.lte"] = range[2] + "-12-31"; }
        else if (year === "更早") extra["first_air_date.lte"] = "2009-12-31";
        else extra.first_air_date_year = year;
      }
      extra.sort_by = ["最热", "多源优先", "综合推荐"].includes(sort) ? "popularity.desc" : ["评分", "高分优先"].includes(sort) ? "vote_average.desc" : "first_air_date.desc";
    } else if (area || lang || year || sort || genreId) {
      path = type === "tv" ? "/discover/tv" : "/discover/movie";
      if (area) extra.with_origin_country = area;
      if (lang) extra.with_original_language = lang;
      if (year) {
        const range = /^(\d{4})-(\d{4})$/.exec(year);
        if (range) {
          extra["primary_release_date.gte"] = range[1] + "-01-01";
          extra["primary_release_date.lte"] = range[2] + "-12-31";
        } else if (year === "更早") {
          extra["primary_release_date.lte"] = "2009-12-31";
        } else {
          extra.primary_release_year = year;
        }
      }
      if (genreId) extra.with_genres = genreId;
      extra.sort_by = ["最热", "多源优先", "综合推荐"].includes(sort) ? "popularity.desc" : ["评分", "高分优先"].includes(sort) ? "vote_average.desc" : sort === "最新上线" ? "primary_release_date.desc" : "popularity.desc";
    } else if (type === "movie") path = "/movie/popular";
    else if (type === "tv") path = "/tv/popular";
    else if (type === "top") path = "/movie/top_rated";
    else if (type === "discover") path = "/discover/movie";
    else if (type === "theater") { path = "/movie/now_playing"; extra.region = "CN"; }
  }
  const inferredKind = path.includes("/tv") ? "tv" : (path.includes("/movie") ? "movie" : "");
  const data = await tmdbGet(path, { ...extra, page, language: "zh-CN" });
  const list = (data.results || []).filter((raw) => raw && raw.id && (raw.media_type !== "person")).map((raw) => tmdbItem(raw, inferredKind));
  return { code: "1", list, page: data.page || page, pagecount: data.total_pages || 1, total: data.total_results || list.length, class: [] };
}

async function requestSource(source, query, timeout = 18) {
  if (source.kind === "tmdb") return tmdbRequest(query);
  const url = source.url + (source.url.includes("?") ? "&" : "?") + query;
  const asXml = source.kind === "xml";
  let raw;
  try {
    raw = await window.__nativeAsync(JSON.stringify({
      method: "request",
      params: {
        url,
        method: "GET",
        headers: { "User-Agent": UA, "Accept": asXml ? XML_ACCEPT : "application/json,text/plain,*/*" },
        proxy: proxyModeFor(source),
        timeout
      }
    }));
  } catch (error) {
    throw new Error("网络请求失败");
  }
  const response = JSON.parse(raw);
  if (response.statusCode !== 200) throw new Error("HTTP " + response.statusCode);
  const body = String(response.data || "");
  if (asXml) {
    const trimmed = body.trim();
    if (trimmed.startsWith("{")) {
      try {
        const data = JSON.parse(trimmed);
        if (String(data.code) === "1") return data;
      } catch { }
    }
    return parseMacCmsXml(body);
  }
  let data;
  try { data = JSON.parse(body); }
  catch { throw new Error("返回内容不是有效的影视接口"); }
  if (String(data.code) !== "1") throw new Error(data.msg || "播放源返回错误");
  return data;
}

/* ---------------- WeBox JS sandbox ---------------- */

const JS_SANDBOX_LOAD_TIMEOUT = 25000;
const JS_CALL_TIMEOUT = 45000;
const jsSandboxes = new Map();

function jsScriptKey(source) {
  const text = source.script || source.enc || "";
  return text.length + ":" + text.slice(0, 64);
}

function dropJsSandbox(sourceId) {
  const record = jsSandboxes.get(sourceId);
  if (!record) return;
  jsSandboxes.delete(sourceId);
  try { record.frame.remove(); } catch { }
}

async function jsSourceCode(source) {
  if (source.script) return source.script;
  if (source.enc) {
    const code = window.__hostCall("script.decrypt", { text: source.enc });
    if (typeof code !== "string" || !code.trim()) throw new Error("加密脚本解密失败");
    return code;
  }
  throw new Error("JS 源缺少脚本内容");
}

function createJsSandbox(source) {
  const frame = document.createElement("iframe");
  frame.className = "js-source-frame";
  frame.title = "WeBox JS 源沙箱";
  frame.src = "js-source.html";
  frame.setAttribute("aria-hidden", "true");
  document.body.appendChild(frame);
  const record = { frame, key: jsScriptKey(source), shell: null };
  record.ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("JS 沙箱加载超时")), JS_SANDBOX_LOAD_TIMEOUT);
    frame.addEventListener("load", async () => {
      try {
        const win = frame.contentWindow;
        if (!win || !win.__jsShell) throw new Error("JS 沙箱桥未就绪");
        win.__jsShell.setNamespace(source.id);
        const code = await jsSourceCode(source);
        if (!win.__jsShell.load(code)) throw new Error("脚本没有注册 WeBox 内容源");
        win.__jsShell.setSettings(localStorage.getItem("meihao.sourceSettings." + source.id) || "{}");
        clearTimeout(timer);
        record.shell = win.__jsShell;
        resolve(record.shell);
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    }, { once: true });
    frame.addEventListener("error", () => { clearTimeout(timer); reject(new Error("JS 沙箱页面加载失败")); }, { once: true });
  });
  record.ready.catch(() => {
    if (jsSandboxes.get(source.id) === record) {
      jsSandboxes.delete(source.id);
      try { frame.remove(); } catch { }
    }
  });
  jsSandboxes.set(source.id, record);
  return record;
}

function jsShell(source) {
  let record = jsSandboxes.get(source.id);
  if (record && record.key !== jsScriptKey(source)) {
    dropJsSandbox(source.id);
    record = null;
  }
  if (!record) record = createJsSandbox(source);
  return record.ready;
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message || "操作超时")), ms); })
  ]);
}

const JS_ACTION_LABELS = {
  list: "列表", search: "搜索", detail: "详情", play: "播放地址", metadata: "元数据",
  mediaRequest: "请求处理", mediaResponse: "响应处理", mediaPlaylist: "列表处理",
  programmes: "节目单", home: "首页批量"
};

async function jsCall(source, action, args, timeout = JS_CALL_TIMEOUT) {
  const shell = await jsShell(source);
  const label = JS_ACTION_LABELS[action] || "响应";
  return withTimeout(shell[action](args), timeout, "JS 源" + label + "超时");
}

async function jsMetadata(source) {
  const shell = await jsShell(source);
  const raw = await withTimeout(Promise.resolve(shell.metadata()), 15000, "读取 JS 源元数据超时");
  const meta = JSON.parse(raw || "{}");
  if (!meta || !meta.id) throw new Error("脚本元数据无效");
  return meta;
}

function jsClassesFromParams(params) {
  const classes = [];
  for (const param of Array.isArray(params) ? params : []) {
    if (!param || param.name === "__wb_page" || !Array.isArray(param.enumOptions)) continue;
    for (const option of param.enumOptions) {
      const label = stripHtml(option.title ?? option.label ?? "");
      const value = option.value === undefined ? option.label : option.value;
      if (!label || value === undefined || value === "") continue;
      classes.push({ type_id: String(value), type_pid: "0", type_name: label, filter_key: param.name });
    }
  }
  return classes;
}

function jsCatalogClasses(meta) {
  const modules = Array.isArray(meta?.modules) ? meta.modules : [];
  const params = modules.find((m) => m.id === "native-list")?.params || [];
  return jsClassesFromParams(params);
}

async function jsList(source, { page = 1, filters = {} } = {}) {
  const data = await jsCall(source, "list", { __wb_page: page, ...filters });
  return data || { items: [], hasMore: false };
}

async function jsSearch(source, keyword, page = 1) {
  const data = await jsCall(source, "search", { keyword: String(keyword), __wb_page: page });
  return data || { items: [], hasMore: false };
}

function jsImageRef(value) {
  const text = String(value || "");
  if (!text.startsWith("webox:image:")) return { url: text, fallbacks: [], headers: null, decode: null };
  try {
    const data = JSON.parse(text.slice("webox:image:".length));
    const urls = [data.url, ...(Array.isArray(data.fallbacks) ? data.fallbacks : [])]
      .map((item) => String(item || "")).filter((item) => /^https?:\/\//i.test(item));
    return {
      url: urls[0] || "",
      fallbacks: urls.slice(1, 4),
      headers: data.headers && typeof data.headers === "object" ? data.headers : null,
      decode: data.decode && typeof data.decode === "object" ? data.decode : null
    };
  } catch { return { url: "", fallbacks: [], headers: null, decode: null }; }
}

function jsPosterPath(value) {
  return jsImageRef(value).url;
}

function jsItemToLegacy(raw, source) {
  const image = jsImageRef(raw?.posterPath);
  const isAudio = !!(source?.audio || raw?.isAudio || raw?.mediaType === "audio");
  const isRadio = isAudio && (
    String(source?.id || "").toLowerCase().includes("radio") ||
    String(source?.manifest?.category || "").toLowerCase() === "radio" ||
    String(raw?.type || "").toLowerCase() === "radio"
  );
  const isLive = !!(raw?.isLive || raw?.kind === "live");
  const typeName = isRadio
    ? "电台"
    : isAudio
      ? "播客"
      : isLive
        ? "直播"
        : raw?.mediaType === "movie"
          ? "电影"
          : raw?.mediaType === "tv"
            ? "电视剧"
            : "";
  return {
    vod_id: raw?.link || (raw?.id ? "webox:content:" + encodeURIComponent(raw.id) : ""),
    vod_name: stripHtml(raw?.title),
    vod_pic: image.url,
    _posterFallbacks: image.fallbacks,
    _posterHeaders: image.headers,
    _posterDecode: image.decode,
    _isAudio: isAudio,
    _isLive: isLive,
    _epgName: raw?.liveEpgName || "",
    _catchupDays: Number(raw?.liveCatchupDays || 0),
    _externalUrl: raw?.externalUrl || "",
    vod_year: "",
    type_name: typeName,
    vod_remarks: stripHtml(raw?.description),
    vod_content: stripHtml(raw?.overview || raw?.description),
    vod_score: String(raw?.rating || ""),
    vod_play_from: "",
    vod_play_url: ""
  };
}

function manifestToBlobUrl(manifest, baseUrl) {
  const absolute = (value) => {
    try { return new URL(value, baseUrl || undefined).toString(); } catch { return value; }
  };
  const text = String(manifest || "").split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith("#")) return trimmed.replace(/URI="([^"]*)"/g, (match, uri) => `URI="${absolute(uri)}"`);
    return absolute(trimmed);
  }).join("\n");
  return URL.createObjectURL(new Blob([text], { type: "application/vnd.apple.mpegurl" }));
}

async function resolveJsEpisode(source, episode) {
  if (episode.url) return episode;
  if (!episode.jsLink) throw new Error("缺少播放标识");
  const results = await jsCall(source, "play", { link: episode.jsLink, __wbPurpose: "playback" }, 45000);
  const list = Array.isArray(results) ? results : [];
  const pick = list.find((item) => item && typeof item.url === "string" && /^https?:\/\//i.test(item.url))
    || list.find((item) => item && typeof item.manifest === "string" && item.manifest.startsWith("#EXTM3U"));
  if (!pick) throw new Error("源没有返回可播放地址");
  episode.allStreams = list;
  episode.headers = pick.headers && typeof pick.headers === "object" ? pick.headers : null;
  episode.processor = pick.processor && typeof pick.processor === "object" ? pick.processor : null;
  episode.downloadable = pick.downloadable !== false;
  episode.audioSummary = pick.audioSummary || "";
  if (pick.cenc && pick.url) {
    const reg = window.__hostCall("media.registerCenc", {
      url: pick.url,
      headers: episode.headers || {},
      cenc: pick.cenc
    });
    episode.rawUrl = pick.url;
    episode.url = reg.url;
    episode.mime = "video/mp4";
    episode.hls = false;
    episode.isCenc = true;
  } else if (pick.url) {
    episode.url = pick.url;
    episode.mime = pick.mime || "";
    if (pick.isLive) episode.isLive = true;
    if (pick.isAudio) episode.isAudio = true;
    if (/mpegurl/i.test(episode.mime)) episode.hls = true;
  } else {
    episode.url = manifestToBlobUrl(pick.manifest, pick.baseUrl);
    episode.hls = true;
  }
  return episode;
}

async function jsCandidateFromDetail(source, link, timeout = 45) {
  const started = performance.now();
  const detail = await jsCall(source, "detail", link, timeout * 1000);
  const groups = new Map();
  const children = Array.isArray(detail?.childItems) ? detail.childItems : [];
  for (const child of children) {
    const name = stripHtml(child?.episodeGroup) || "线路 1";
    if (!groups.has(name)) groups.set(name, []);
    const episodes = groups.get(name);
    episodes.push({
      name: stripHtml(child?.title) || `第${episodes.length + 1}集`,
      url: "",
      jsLink: child?.link || ""
    });
  }
  const lines = [...groups.entries()]
    .filter(([, episodes]) => episodes.length)
    .map(([name, episodes]) => ({ name, episodes }));
  const image = jsImageRef(detail?.posterPath);
  const raw = {
    vod_id: link,
    vod_name: stripHtml(detail?.title) || source.name,
    vod_pic: image.url,
    _posterFallbacks: image.fallbacks,
    _posterHeaders: image.headers,
    _posterDecode: image.decode,
    _isAudio: !!(source?.audio || detail?.isAudio || detail?.mediaType === "audio"),
    _isLive: !!(detail?.isLive || detail?.kind === "live"),
    _epgName: detail?.liveEpgName || "",
    _catchupDays: Number(detail?.liveCatchupDays || 0),
    _externalUrl: detail?.externalUrl || "",
    vod_year: "",
    type_name: "",
    vod_remarks: stripHtml(detail?.description),
    vod_content: stripHtml(detail?.overview || detail?.description),
    vod_play_from: lines.map((line) => line.name).join("$$$"),
    vod_play_url: lines.map((line) => line.episodes.map((episode) => episode.name + "$").join("#")).join("$$$"),
    _jsDetail: true
  };
  let stream = { ok: false, ms: 0, reason: "没有播放地址" };
  const first = lines[0]?.episodes[0];
  if (first) {
    try {
      const resolved = await resolveJsEpisode(source, first);
      stream = await probeStreamUrl(resolved.url, 5, resolved.headers);
    } catch (error) {
      stream = { ok: false, ms: 0, reason: error?.message || "播放地址解析失败" };
    }
  }
  return { source, detail: raw, lines, score: lineScore(lines), elapsed: Math.round(performance.now() - started), stream };
}

async function probeJsSource(source, { metadataOnly = false } = {}) {
  const started = performance.now();
  let stage = "load";
  try {
    const meta = await jsMetadata(source);
    stage = "list";
    source.meta = {
      id: String(meta.id || ""),
      title: String(meta.title || source.name),
      version: String(meta.version || ""),
      icon: String(meta.icon || ""),
      sourceCategory: String(meta.sourceCategory || source.manifest?.category || ""),
      liveGuideUrl: String(meta.liveGuideUrl || ""),
      liveCatchupDays: Number(meta.liveCatchupDays || 0),
      liveProgrammes: !!meta.liveProgrammes
    };
    source.manifest = {
      id: source.meta.id,
      name: source.meta.title,
      version: source.meta.version,
      api: String(meta.nativeApi || source.manifest?.api || ""),
      category: String(source.meta.sourceCategory || source.manifest?.category || ""),
      requires: Array.isArray(meta.requires) ? meta.requires : (source.manifest?.requires || [])
    };
    source.audio = (source.manifest.requires || []).includes("audio");
    if (source.autoName && meta.title) {
      source.name = String(meta.title);
      source.autoName = false;
    }
    if (metadataOnly) {
      const classes = jsCatalogClasses(meta);
      state.catalogs.set(source.id, classes);
      setProbeSuccess(source, {
        latency: performance.now() - started,
        total: 0,
        classes: classes.length,
        message: `${source.meta.title || source.name}${source.meta.version ? " v" + source.meta.version : ""} · 已就绪（使用时按需网页验证）`
      });
      return true;
    }
    const data = await jsList(source, { page: 1 });
    const classes = data.filters ? jsClassesFromParams(data.filters) : jsCatalogClasses(meta);
    state.catalogs.set(source.id, classes);
    setProbeSuccess(source, {
      latency: performance.now() - started,
      total: Array.isArray(data.items) ? data.items.length : 0,
      classes: classes.length,
      message: `${source.meta.title || source.name}${source.meta.version ? " v" + source.meta.version : ""}`
    });
    return true;
  } catch (error) {
    setProbeFailure(source, error, stage);
    return false;
  }
}

async function probeSource(source, options = {}) {
  if (isJsSource(source)) return probeJsSource(source, options);
  const started = performance.now();
  if (source.kind === "live") {
    try {
      const text = source.playlist || await fetchText(source.url, 15);
      if (!/#EXTM3U|^https?:\/\//m.test(text)) throw new Error("直播列表为空");
      setProbeSuccess(source, { latency: performance.now() - started, message: "直播列表可读取" });
      return true;
    } catch (error) {
      setProbeFailure(source, error);
      return false;
    }
  }
  try {
    const data = await requestSource(source, "ac=list", 14);
    const classes = Array.isArray(data.class) ? data.class : [];
    state.catalogs.set(source.id, classes);
    setProbeSuccess(source, {
      latency: performance.now() - started,
      total: Number(data.total) || 0,
      classes: classes.length,
      message: classes.length ? "正常" : "接口可用，无分类"
    });
    return true;
  } catch (error) {
    setProbeFailure(source, error);
    return false;
  }
}

const CATALOG_CACHE_KEY = "meihao.catalogs.v1";
const CATALOG_TTL = 24 * 60 * 60 * 1000;

function readCatalogCache() {
  try { return JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY) || "{}") || {}; }
  catch { return {}; }
}

function saveCatalogCache(sourceId, classes) {
  if (!sourceId) return;
  try {
    const cache = readCatalogCache();
    cache[sourceId] = { at: Date.now(), classes };
    localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(cache));
  } catch { }
}

async function ensureCatalog(source) {
  if (state.catalogs.has(source.id)) return state.catalogs.get(source.id);
  const cached = readCatalogCache()[source.id];
  if (cached && Date.now() - Number(cached.at || 0) < CATALOG_TTL && Array.isArray(cached.classes)) {
    state.catalogs.set(source.id, cached.classes);
    return cached.classes;
  }
  try {
    await withTimeout(probeSource(source), 15000, "目录超时");
  } catch (error) {
    logStep("catalog timeout " + source.name + ": " + (error?.message || error));
  }
  const classes = state.catalogs.get(source.id) || [];
  saveCatalogCache(source.id, classes);
  return classes;
}

async function ensureAllCatalogs() {
  await Promise.all(enabledSources().map((s) => ensureCatalog(s)));
  renderSourceList();
}

function categoryFromTypeName(name) {
  const text = String(name || "");
  if (/短剧/.test(text)) return "短剧";
  if (/动漫|动画/.test(text)) return "动漫";
  if (/综艺/.test(text)) return "综艺";
  if (/电视剧|连续剧|国产剧|欧美剧|日韩剧|港台剧|剧$/.test(text)) return "电视剧";
  if (/电影|片/.test(text)) return "电影";
  return "";
}

function classifySearchCategory(item) {
  if (item?.isLive) return "直播";
  if (item?.audio) return item.typeName === "电台" ? "电台" : "播客";
  const t = [
    item?.typeName,
    ...(Array.isArray(item?.genres) ? item.genres : []),
    ...((item?.variants || []).map((v) => v.typeName))
  ].filter(Boolean).join(" ");
  if (/短剧|微剧|爽剧/.test(t)) return "短剧";
  if (/动漫|动画|番剧/.test(t)) return "动漫";
  if (/综艺|真人秀/.test(t)) return "综艺";
  if (/纪录|记录/.test(t)) return "纪录片";
  if (/电视剧|连续剧|剧集|国产剧|欧美剧|日剧|韩剧|港剧|台剧|泰剧|日韩剧|港台剧|海外剧|剧(\s|$)/.test(t)) return "电视剧";
  if (/电影|剧场版|片(\s|$)/.test(t)) return "电影";
  const mapped = categoryFromTypeName(t);
  return mapped || "其他";
}

function classRoot(classList, item) {
  if (!item || item.type_pid === undefined || Number(item.type_pid) === 0) return item;
  let parent = classList.find((x) => String(x.type_id) === String(item.type_pid));
  const seen = new Set();
  while (parent && parent.type_pid && Number(parent.type_pid) !== 0 && !seen.has(parent.type_id)) {
    seen.add(parent.type_id);
    const next = classList.find((x) => String(x.type_id) === String(parent.type_pid));
    if (!next) break;
    parent = next;
  }
  return parent || item;
}

function resolveType(source, category, subtype = "全部") {
  const classes = state.catalogs.get(source.id) || [];
  if (!classes.length) return null;
  if (subtype && subtype !== "全部") {
    const direct = classes.find((x) => String(x.type_name || "").trim() === subtype);
    if (direct) return direct;
    const fuzzy = classes.find((x) => String(x.type_name || "").includes(subtype));
    return fuzzy || null;
  }
  const roots = classes.filter((x) => categoryFromTypeName(classRoot(classes, x)?.type_name) === category);
  if (!roots.length) return null;
  roots.sort((a, b) => {
    const aRoot = classRoot(classes, a);
    const bRoot = classRoot(classes, b);
    const aRootScore = aRoot === a ? 0 : 1;
    const bRootScore = bRoot === b ? 0 : 1;
    return aRootScore - bRootScore;
  });
  return classRoot(classes, roots[0]);
}

function subtypesFor(category) {
  const counts = new Map();
  for (const source of enabledSources()) {
    const classes = state.catalogs.get(source.id) || [];
    if (!classes.length) continue;
    for (const item of classes) {
      const root = classRoot(classes, item);
      if (categoryFromTypeName(root?.type_name) !== category) continue;
      if (root === item || !item.type_name) continue;
      const name = String(item.type_name).trim();
      if (!name || name === root.type_name) continue;
      counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh")).slice(0, 14).map(([name]) => name);
}

/* ---------------- item normalize / merge ---------------- */

const PIC_FIELD_PRIORITY = ["vod_pic_original", "vod_pic_slide", "vod_pic", "vod_pic_thumb"];
const PIC_UPSCALE_PARAM = /(x-oss-process=[^&]*|imageMogr2|imageView2|[?&](w|h|width|height)=\d+)/i;

function bestPicUrl(raw) {
  let best = "";
  for (const field of PIC_FIELD_PRIORITY) {
    const value = posterUrl(raw[field]);
    if (!value) continue;
    if (!best || PIC_UPSCALE_PARAM.test(best) && !PIC_UPSCALE_PARAM.test(value)) best = value;
    if (!best) best = value;
  }
  return best || posterUrl(raw.vod_pic);
}

function upscalePicUrl(url, target = 1200) {
  try {
    const parsed = new URL(url);
    if (/x-oss-process=/i.test(parsed.search)) {
      parsed.searchParams.delete("x-oss-process");
      return parsed.toString();
    }
    if (/imageMogr2|imageView2/i.test(parsed.search)) {
      parsed.search = parsed.search.replace(/([?&])(imageMogr2|imageView2)[^&]*/gi, "");
      return parsed.toString();
    }
    if (/([?&])(w|width)=\d+/i.test(parsed.search) && Number(new URLSearchParams(parsed.search).get("w") || new URLSearchParams(parsed.search).get("width")) < target) {
      for (const key of ["w", "width", "h", "height"]) parsed.searchParams.delete(key);
      return parsed.toString();
    }
  } catch { }
  return url;
}

function normalizeTitleKey(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[\[\(（【][^\]\)）】]{0,16}(hd|bd|ts|tc|4k|1080p|720p|抢先|高清|蓝光|中字|国语|粤语|未删减|修复)[^\]\)）】]{0,16}[\]\)）】]/gi, "")
    .replace(/(hd|bd|tc|4k|1080p|720p|抢先版|高清版|蓝光版|中字|国语|粤语|未删减)$/gi, "")
    .replace(/[·\-—_.:：!！?？'",，。]/g, "");
}

function normalizeItem(raw, source) {
  const title = stripHtml(raw.vod_name) || "未命名";
  const norm = normalizeTitleKey(title) || title;
  const year = String(raw.vod_year || "").trim();
  const poster = bestPicUrl(raw);
  const rawTime = raw.vod_time || raw.vod_pubdate || "";
  const parsedTime = typeof rawTime === "number" ? rawTime : (Date.parse(String(rawTime || "").replace(/\s+/, "T")) || 0);
  return {
    key: raw._isLive ? `${norm}|live|${source?.id || ""}` : `${norm}|${year}`,
    title,
    year,
    updatedAt: Number.isFinite(parsedTime) ? parsedTime : 0,
    poster,
    posterFallbacks: Array.isArray(raw._posterFallbacks) ? raw._posterFallbacks.slice(0, 3) : [],
    posterHeaders: raw._posterHeaders && typeof raw._posterHeaders === "object" ? raw._posterHeaders : null,
    posterDecode: raw._posterDecode && typeof raw._posterDecode === "object" ? raw._posterDecode : null,
    audio: !!(raw._isAudio || source?.audio),
    isLive: !!raw._isLive,
    epgName: raw._epgName || "",
    catchupDays: Number(raw._catchupDays || 0),
    externalUrl: raw._externalUrl || "",
    genres: Array.isArray(raw._genres) && raw._genres.length ? raw._genres.slice(0, 4) : (stripHtml(raw.type_name) ? [stripHtml(raw.type_name)] : []),
    backdrop: String(raw._backdrop || "").trim() || upscalePicUrl(poster, 1400),
    rating: (() => { const score = Number(raw.vod_score); return Number.isFinite(score) && score > 0 ? String(raw.vod_score) : ""; })(),
    popularity: Number(raw.popularity) || 0,
    typeName: stripHtml(raw.type_name),
    area: stripHtml(raw.vod_area || raw.area || ""),
    language: stripHtml(raw.vod_lang || raw.language || raw.original_language || ""),
    overview: stripHtml(raw.vod_blurb || raw.vod_content),
    remarks: stripHtml(raw.vod_remarks),
    sourceId: source.id,
    sourceName: source.name,
    kind: normalizeSourceKind(source.kind),
    vodId: String(raw.vod_id)
  };
}

function itemMergeIdentity(item) {
  if (item.isLive) return item.key;
  const norm = normalizeTitleKey(item.title) || String(item.title || "").trim().toLowerCase();
  const mediaKind = item.audio ? "audio" : "vod";
  return `${norm}|${mediaKind}`;
}

function collectVariantPosters(existing, item) {
  const rawList = [
    existing?.poster,
    ...(Array.isArray(existing?.posterFallbacks) ? existing.posterFallbacks : []),
    item?.poster,
    ...(Array.isArray(item?.posterFallbacks) ? item.posterFallbacks : [])
  ].filter((url) => typeof url === "string" && /^https?:\/\//i.test(url));
  const unique = [...new Set(rawList)];
  if (!unique.length) return { poster: "", fallbacks: [] };
  return { poster: unique[0], fallbacks: unique.slice(1, 6) };
}

function mergeItems(lists) {
  const map = new Map();
  for (const list of lists) {
    for (const item of list) {
      const id = itemMergeIdentity(item);
      const existing = map.get(id);
      const variant = { sourceId: item.sourceId, sourceName: item.sourceName, vodId: item.vodId, typeName: item.typeName, kind: item.kind || "json" };
      if (!existing) {
        map.set(id, { ...item, variants: [variant], sourceCount: 1 });
        continue;
      }
      if (!existing.variants.some((v) => v.sourceId === variant.sourceId && v.vodId === variant.vodId)) {
        existing.variants.push(variant);
      }
      existing.sourceCount = existing.variants.length;
      if (!existing.year && item.year) existing.year = item.year;
      if (!existing.typeName && item.typeName) existing.typeName = item.typeName;
      if ((item.updatedAt || 0) > (existing.updatedAt || 0)) existing.updatedAt = item.updatedAt;
      if (item.audio) existing.audio = true;
      if (item.isLive) existing.isLive = true;
      const mergedPics = collectVariantPosters(existing, item);
      if (!existing.poster && mergedPics.poster) {
        existing.poster = mergedPics.poster;
        existing.posterFallbacks = mergedPics.fallbacks;
        existing.posterHeaders = item.posterHeaders || existing.posterHeaders || null;
      } else {
        existing.posterFallbacks = mergedPics.fallbacks;
        if (!existing.posterHeaders && item.posterHeaders) existing.posterHeaders = item.posterHeaders;
      }
      if (!existing.rating && item.rating) existing.rating = item.rating;
      if (!existing.overview && item.overview) existing.overview = item.overview;
      if (!existing.remarks && item.remarks) existing.remarks = item.remarks;
    }
  }
  return [...map.values()];
}

/* ---------------- poster fallbacks ---------------- */

function escSvgText(value) {
  return String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function buildLiveChannelCoverDataUri(title, sourceName = "") {
  const raw = String(title || "直播频道").trim();
  const cctvMatch = raw.match(/(CCTV[-\s]*\d+\+?|CCTV[-\s]*4K|CCTV[-\s]*8K|CGTN[^\s]*)/i);
  let mainLabel = "";
  let subLabel = "";
  let bgTop = "#1b2845";
  let bgBot = "#0b111e";
  let accent = "#e50914";

  if (cctvMatch) {
    const code = cctvMatch[1].toUpperCase().replace(/\s+/g, "").replace(/^CCTV-?/, "CCTV ");
    mainLabel = code;
    subLabel = raw.replace(cctvMatch[0], "").replace(/^[\s\-·•:：]+/, "").trim() || String(sourceName || "中央电视台");
    bgTop = "#5c1120";
    bgBot = "#140910";
    accent = "#ff3b4e";
  } else {
    const clean = raw.replace(/\s*\[[^\]]*\]/g, "").trim();
    mainLabel = clean.slice(0, 6);
    subLabel = clean.length > 6 ? clean.slice(6, 12) : String(sourceName || "直播频道");
    if (/卫视/.test(clean)) { bgTop = "#1e2e4f"; bgBot = "#0c1220"; accent = "#38bdf8"; }
    else if (/体育|足球|NBA|高尔夫/i.test(clean)) { bgTop = "#14382b"; bgBot = "#091712"; accent = "#22c55e"; }
    else if (/电影|影院|剧场/.test(clean)) { bgTop = "#3a1f3d"; bgBot = "#140b18"; accent = "#f59e0b"; }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360" width="240" height="360">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="${bgTop}"/>
      <stop offset="100%" stop-color="${bgBot}"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="38%" r="55%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="240" height="360" fill="url(#g)"/>
  <rect width="240" height="360" fill="url(#glow)"/>
  <rect x="18" y="20" width="54" height="22" rx="11" fill="${accent}" fill-opacity="0.9"/>
  <circle cx="30" cy="31" r="3.5" fill="#ffffff"/>
  <text x="39" y="35" fill="#ffffff" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="11" font-weight="700">LIVE</text>
  <text x="120" y="176" text-anchor="middle" fill="#ffffff" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="${mainLabel.length > 5 ? 28 : 34}" font-weight="900" letter-spacing="0.5">${escSvgText(mainLabel)}</text>
  <rect x="74" y="192" width="92" height="2" rx="1" fill="${accent}" fill-opacity="0.75"/>
  <text x="120" y="220" text-anchor="middle" fill="#e2e8f0" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="16" font-weight="600">${escSvgText(subLabel.slice(0, 10))}</text>
  <text x="120" y="330" text-anchor="middle" fill="#94a3b8" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="11">${escSvgText(String(sourceName || "实时直播").slice(0, 14))}</text>
</svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}

function posterCandidates(item, target = 0) {
  const urls = [item?.poster, ...(Array.isArray(item?.posterFallbacks) ? item.posterFallbacks : [])]
    .filter((url) => typeof url === "string" && (/^https?:\/\//i.test(url) || /^data:image\//i.test(url)));
  return [...new Set(urls)].map((url) => (target && /^https?:\/\//i.test(url)) ? upscalePicUrl(url, target) : url);
}

function showPosterPlaceholder(img, item) {
  if (item?.isLive) {
    img.onerror = null;
    img.style.display = "";
    img.src = buildLiveChannelCoverDataUri(item.title, item.sourceName);
    return;
  }
  img.style.display = "none";
  const box = img.parentElement;
  if (!box || box.querySelector(".poster-fallback")) return;
  const fallback = document.createElement("div");
  fallback.className = "placeholder poster-fallback";
  fallback.textContent = String(item?.title || "?").slice(0, 1);
  img.after(fallback);
  box.classList.add("poster-fallback-box");
}

const posterProxyCache = new Map();

function proxyPoster(url, headers) {
  const key = url + "\n" + JSON.stringify(headers || {});
  if (posterProxyCache.has(key)) return posterProxyCache.get(key);
  const task = (async () => {
    const raw = await window.__nativeAsync(JSON.stringify({
      method: "request",
      params: { url, method: "GET", headers: { ...headers }, timeout: 15, decodable: false }
    }));
    const response = JSON.parse(raw);
    if (response.statusCode < 200 || response.statusCode >= 400) throw new Error("HTTP " + response.statusCode);
    if (Number(response.size) > 8 * 1024 * 1024) throw new Error("图片过大");
    const type = String(response.headers?.["content-type"] || "image/jpeg").split(";")[0].trim() || "image/jpeg";
    return `data:${type};base64,${response.data}`;
  })();
  posterProxyCache.set(key, task);
  task.catch(() => posterProxyCache.delete(key));
  return task;
}

function bindPosterImage(img, item, target = 0, onLoad = null, onFail = null) {
  const urls = posterCandidates(item, target);
  if (!urls.length) {
    if (onFail) onFail(); else showPosterPlaceholder(img, item);
    return;
  }
  const run = (list) => {
    if (!list.length) {
      if (onFail) onFail(); else showPosterPlaceholder(img, item);
      return;
    }
    let index = 0;
    const proxyQueue = urls.filter((u) => /^https?:\/\//i.test(u)).slice(0, 2);
    const failOut = () => {
      img.onerror = null;
      img.removeAttribute("src");
      if (onFail) onFail(); else showPosterPlaceholder(img, item);
    };
    const tryProxyQueue = (qIdx = 0) => {
      if (qIdx >= proxyQueue.length || typeof window.__nativeAsync !== "function") {
        failOut();
        return;
      }
      const targetUrl = proxyQueue[qIdx];
      let originRef = "";
      try { originRef = new URL(targetUrl).origin + "/"; } catch { }
      proxyPoster(targetUrl, { ...(originRef ? { Referer: originRef } : {}), "User-Agent": UA })
        .then((dataUrl) => {
          if (!img.isConnected) return;
          if (!dataUrl || !dataUrl.startsWith("data:image/")) {
            tryProxyQueue(qIdx + 1);
            return;
          }
          img.onerror = () => tryProxyQueue(qIdx + 1);
          img.src = dataUrl;
        })
        .catch(() => tryProxyQueue(qIdx + 1));
    };
    img.onload = () => { if (onLoad) onLoad(img); };
    img.onerror = () => {
      index += 1;
      if (index < list.length) {
        img.src = list[index];
        return;
      }
      if (!img.dataset.proxyRetried) {
        img.dataset.proxyRetried = "1";
        tryProxyQueue(0);
        return;
      }
      failOut();
    };
    img.src = list[0];
  };
  const headers = item?.posterHeaders;
  const decode = item?.posterDecode;
  if (decode && typeof decode === "object" && urls[0]) {
    const key = urls[0] + "\n" + JSON.stringify({ headers: headers || {}, decode });
    const cached = posterProxyCache.get(key) || (() => {
      const task = window.__nativeAsync(JSON.stringify({
        method: "image.fetchAndDecode",
        params: { url: urls[0], headers: { ...(headers || {}) }, decode, proxy: "global" }
      }));
      posterProxyCache.set(key, task);
      task.catch(() => posterProxyCache.delete(key));
      return task;
    })();
    cached
      .then((primary) => run([primary, ...urls.slice(1)]))
      .catch(() => run(urls.slice(1)));
    return;
  }
  if (headers && typeof headers === "object" && Object.keys(headers).length) {
    proxyPoster(urls[0], headers)
      .then((primary) => run([primary, ...urls.slice(1)]))
      .catch(() => run(urls.slice(1)));
    return;
  }
  run(urls);
}

function applyPosterBackdrop(el, item) {
  const urls = posterCandidates(item, 1400);
  if (!urls.length || !el) return;
  let index = 0;
  const tryNext = () => {
    if (index >= urls.length) {
      if (urls[0] && /^https?:\/\//i.test(urls[0]) && typeof window.__nativeAsync === "function") {
        let originRef = "";
        try { originRef = new URL(urls[0]).origin + "/"; } catch { }
        proxyPoster(urls[0], { ...(originRef ? { Referer: originRef } : {}), "User-Agent": UA })
          .then((dataUrl) => { el.style.backgroundImage = dataUrl ? `url("${dataUrl}")` : "none"; })
          .catch(() => { el.style.backgroundImage = "none"; });
        return;
      }
      el.style.backgroundImage = "none";
      return;
    }
    const probe = new Image();
    probe.onload = () => { el.style.backgroundImage = `url("${urls[index].replace(/"/g, '\\"')}")`; };
    probe.onerror = () => { index += 1; tryNext(); };
    probe.src = urls[index];
  };
  tryNext();
}

function isHistoryRecordLive(record) {
  if (!record) return false;
  if (record.isLive) return true;
  if (record.typeName === "直播") return true;
  if (/(?:^|\|)live(?:\||$)/i.test(String(record.key || ""))) return true;
  const src = typeof findSource === "function" && record.sourceId ? findSource(record.sourceId) : null;
  if (src && (src.kind === "live" || src.meta?.sourceCategory === "live" || src.manifest?.category === "live")) return true;
  const title = String(record.title || "").trim();
  if (/^(?:CCTV|CGTN)\b/i.test(title) || /卫视$/.test(title)) return true;
  return false;
}

function historyProgressPercent(record) {
  const pos = Number(record?.position) || 0;
  const dur = Number(record?.duration) || 0;
  if (pos <= 0 || dur <= 0) return 0;
  const pct = Math.min(100, Math.round((pos / dur) * 100));
  return pct === 0 ? 1 : pct;
}

function itemFromHistory(record) {
  return {
    key: record.key,
    title: record.title,
    year: record.year || "",
    poster: record.poster || "",
    rating: "",
    typeName: record.typeName || "",
    isLive: isHistoryRecordLive(record),
    epgName: record.epgName || "",
    catchupDays: Number(record.catchupDays || 0),
    overview: "",
    remarks: "",
    variants: record.variants || (record.sourceId ? [{ sourceId: record.sourceId, sourceName: record.sourceName, vodId: record.vodId }] : [])
  };
}

/* ---------------- views ---------------- */

function setActiveNav(view, category) {
  $$(".nav-item").forEach((el) => {
    const matches = el.dataset.view === view && (view !== "category" || el.dataset.category === category);
    el.classList.toggle("active", matches);
  });
}

function showPage(name) {
  $("#homePage").classList.toggle("hidden", name !== "home");
  $("#browsePage").classList.toggle("hidden", name === "home" || name === "settings");
  $("#settings").classList.toggle("hidden", name !== "settings");
  $("#main").scrollTop = 0;
}

function setView(view, category = "") {
  if (view !== "history" && view !== "favorites") hideBatchUi();
  if (view !== state.currentView) clearLocalFilter();
  state.currentView = view;
  document.body.dataset.view = view;
  if (view === "home") {
    state.homeFilter = category || "";
    setActiveNav("home");
    showPage("home");
    if (!state.homeCache) loadHome();
    else renderHome(state.homeCache);
  } else if (view === "category") {
    const nextCategory = category || "电影";
    const bp = $("#browsePage");
    if (bp) {
      bp.classList.remove("source-browse-mode");
      bp.classList.toggle("has-filter-matrix", nextCategory !== "直播");
    }
    if (nextCategory !== state.currentCategory) {
      state.currentSubtype = "全部";
      state.browseFilters = { 形式: "不限", 频道: "不限", 类型: "不限", 地区: "不限", 语言: "不限", 年份: "不限", 排序: "最新" };
      window.__browseFilters = state.browseFilters;
      state.browseRawItems = [];
      state.browseRawCategory = nextCategory;
    }
    state.currentCategory = nextCategory;
    setActiveNav("category", state.currentCategory);
    showPage("browse");
    loadBrowse(true);
  } else if (view === "search" || view === "history" || view === "favorites" || view === "downloads") {
    $("#browsePage")?.classList.remove("source-browse-mode", "has-filter-matrix");
    if (view === "search") {
      setActiveNav("");
      showPage("browse");
    } else if (view === "history") {
      setActiveNav("history");
      showPage("browse");
      renderHistory();
    } else if (view === "favorites") {
      setActiveNav("favorites");
      showPage("browse");
      renderFavorites();
    } else if (view === "downloads") {
      setActiveNav("downloads");
      showPage("browse");
      renderDownloads();
    }
  } else if (view === "settings") {
    setActiveNav("settings");
    showPage("settings");
    openSettings();
  }
  updateSearchScope();
  try { window.dispatchEvent(new CustomEvent("meihao:view-change", { detail: { view, category: state.currentCategory } })); } catch { }
}

/* ---------------- home ---------------- */

async function fetchSourceList(source, query = "ac=videolist&pg=1") {
  if (isJsSource(source)) {
    const data = await jsList(source, { page: 1 });
    const list = (data.items || []).map((raw) => jsItemToLegacy(raw, source));
    return { list, pagecount: data.hasMore ? 2 : 1, total: list.length };
  }
  return requestSource(source, query);
}

const HOME_SECTIONS = [
  ["电影", "热门电影"],
  ["电视剧", "热播剧集"],
  ["综艺", "综艺精选"],
  ["动漫", "热门动漫"],
  ["短剧", "短剧推荐"]
];

function discoverySourceId() {
  return localStorage.getItem("discovery_source") || "tmdb";
}

function blockedHomeGenres() {
  try {
    const list = JSON.parse(localStorage.getItem("home_blocked_genres") || "[]");
    return Array.isArray(list) ? list.map(String).filter(Boolean) : [];
  } catch { return []; }
}

function itemIsBlocked(item) {
  const blocked = blockedHomeGenres();
  if (!blocked.length) return false;
  const names = [...(item.genres || []), item.typeName || ""].filter(Boolean).map(String);
  return names.some((name) => blocked.some((word) => name.includes(word) || word.includes(name)));
}

function discoverySourceItems() {
  const options = [
    { id: "tmdb", name: "TMDB", icon: "🎬" },
    { id: "bangumi", name: "追新", icon: "🆕" }
  ];
  for (const id of ["builtin-podcasts", "builtin-radio"]) {
    const source = state.sources.find((s) => s.id === id);
    if (source) options.push({ id, name: source.name, icon: id === "builtin-podcasts" ? "🎙" : "📻" });
  }
  for (const source of enabledSources()) {
    if (source.kind === "js" && !["builtin-podcasts", "builtin-radio"].includes(source.id)) {
      options.push({ id: source.id, name: source.name, icon: "▶" });
    }
  }
  return options;
}

function ensureDiscoverySwitch() {
  if ($("#discoverySwitch")) return;
  const home = $("#homePage") || $("#home");
  const hero = $("#hero");
  if (!home || !hero) return;
  const button = document.createElement("button");
  button.id = "discoverySwitch";
  button.type = "button";
  button.className = "nav-item ios-chip";
  button.style.cssText = "cursor:pointer";
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleDiscoveryMenu(button);
  });
  const chipRow = $(".ios-chip-row", home);
  if (chipRow) {
    chipRow.insertBefore(button, chipRow.firstChild);
  } else {
    const bar = document.createElement("div");
    bar.id = "discoveryBar";
    bar.style.cssText = "display:flex;justify-content:flex-start;padding:8px 16px 0;position:relative;z-index:3";
    bar.appendChild(button);
    home.insertBefore(bar, hero);
  }
  updateDiscoveryLabel();
}

function updateDiscoveryLabel() {
  const button = $("#discoverySwitch");
  if (!button) return;
  const current = discoverySourceId();
  const option = discoverySourceItems().find((item) => item.id === current);
  button.textContent = (option?.icon || "📚") + " " + (option?.name || current) + " ▾";
}

function toggleDiscoveryMenu(anchor) {
  const existing = $("#discoveryMenu");
  if (existing) { existing.remove(); return; }
  const menu = document.createElement("div");
  menu.id = "discoveryMenu";
  menu.style.cssText = "position:absolute;top:calc(100% + 6px);left:16px;z-index:190;min-width:210px;max-height:min(68vh,540px);overflow-y:auto;overscroll-behavior:contain;background:#121714;border:1px solid rgba(255,255,255,.18);border-radius:12px;padding:6px;box-shadow:0 12px 30px rgba(0,0,0,.45)";
  const closeMenu = () => {
    menu.remove();
    document.removeEventListener("click", onDocClick);
    document.removeEventListener("keydown", onKeyDown);
  };
  const onDocClick = (e) => {
    if (!menu.contains(e.target) && !anchor.contains(e.target)) closeMenu();
  };
  const onKeyDown = (e) => {
    if (e.key === "Escape") closeMenu();
  };
  const items = discoverySourceItems();
  const listWrap = document.createElement("div");
  listWrap.className = "discovery-menu-list";
  const rows = [];
  if (items.length > 10) {
    const filterInput = document.createElement("input");
    filterInput.type = "search";
    filterInput.className = "discovery-menu-search";
    filterInput.placeholder = "筛选内容源…";
    filterInput.setAttribute("aria-label", "筛选内容源");
    filterInput.addEventListener("click", (e) => e.stopPropagation());
    filterInput.addEventListener("input", () => {
      const q = filterInput.value.trim().toLowerCase();
      for (const r of rows) {
        r.style.display = !q || r.textContent.toLowerCase().includes(q) ? "block" : "none";
      }
    });
    menu.appendChild(filterInput);
  }
  let activeRow = null;
  for (const item of items) {
    const row = document.createElement("button");
    row.type = "button";
    const isOn = item.id === discoverySourceId();
    row.className = "home-block-chip" + (isOn ? " on" : "");
    row.textContent = (item.icon || "") + " " + item.name;
    row.style.cssText = "display:block;width:100%;text-align:left;border:0;background:transparent;color:#fff;padding:8px 10px;border-radius:8px;cursor:pointer;font:inherit";
    row.addEventListener("click", () => {
      localStorage.setItem("discovery_source", item.id);
      closeMenu();
      state.homeCache = null;
      updateDiscoveryLabel();
      loadHome(true).catch(() => { });
    });
    rows.push(row);
    listWrap.appendChild(row);
    if (isOn) activeRow = row;
  }
  menu.appendChild(listWrap);
  const host = anchor.parentElement;
  host.style.position = host.style.position || "relative";
  host.appendChild(menu);
  if (activeRow) {
    requestAnimationFrame(() => activeRow.scrollIntoView({ block: "nearest" }));
  }
  setTimeout(() => {
    if (!menu.isConnected) return;
    document.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onKeyDown);
  }, 0);
}

async function bgmGet(path) {
  const raw = await window.__nativeAsync(JSON.stringify({
    method: "request",
    params: { url: "https://api.bgm.tv" + path, method: "GET", headers: { "User-Agent": UA, "Accept": "application/json" }, proxy: "global", timeout: 18 }
  }));
  const response = JSON.parse(raw);
  if (response.statusCode < 200 || response.statusCode >= 400) throw new Error("Bangumi HTTP " + response.statusCode);
  return JSON.parse(response.data);
}

function bgmItem(raw) {
  const date = raw.air_date || raw.date || "";
  return {
    vod_id: "bangumi:" + raw.id,
    vod_name: raw.name_cn || raw.name || "未命名",
    vod_pic: raw.images?.large || raw.images?.common || raw.images?.medium || "",
    vod_year: date ? String(date).slice(0, 4) : "",
    type_name: "新番",
    vod_remarks: "追新",
    vod_score: raw.rating?.score ? String(raw.rating.score) : "",
    vod_content: raw.summary || "",
    _genres: ["动画", "新番"],
    vod_play_from: "",
    vod_play_url: ""
  };
}

async function loadBangumiHome() {
  const calendar = await bgmGet("/calendar");
  const season = [];
  const today = [];
  const tomorrow = [];
  const weekday = new Date().getDay() || 7;
  const nextDay = weekday === 7 ? 1 : weekday + 1;
  const weekdayRails = [];
  const dayNames = { 1: "周一新番", 2: "周二新番", 3: "周三新番", 4: "周四新番", 5: "周五新番", 6: "周六新番", 7: "周日新番" };
  for (const day of Array.isArray(calendar) ? calendar : []) {
    const wid = Number(day.weekday?.id);
    const items = (day.items || []).map(bgmItem);
    season.push(...items);
    if (wid === weekday) today.push(...items);
    if (wid === nextDay) tomorrow.push(...items);
    if (items.length && dayNames[wid]) weekdayRails.push({ wid, title: dayNames[wid], items });
  }
  const seen = new Set();
  const uniqueSeason = season.filter((raw) => {
    if (seen.has(raw.vod_id)) return false;
    seen.add(raw.vod_id);
    return true;
  });
  let theater = [];
  let tmdbTrending = [];
  let tmdbUpcoming = [];
  try {
    const tmdbSource = state.sources.find((s) => s.kind === "tmdb");
    if (tmdbSource) {
      const [thRes, trRes, upRes] = await Promise.allSettled([
        tmdbRequest("ac=videolist&t=theater&pg=1"),
        tmdbGet("/trending/all/day", { page: 1, language: "zh-CN" }),
        tmdbGet("/movie/upcoming", { page: 1, language: "zh-CN", region: "CN" })
      ]);
      if (thRes.status === "fulfilled") {
        theater = (thRes.value.list || []).map((raw) => ({ ...raw, type_name: "院线", _genres: ["电影", "院线"] }));
      }
      if (trRes.status === "fulfilled") {
        tmdbTrending = (trRes.value.results || []).filter((r) => r && r.id && r.media_type !== "person").map(tmdbItem);
      }
      if (upRes.status === "fulfilled") {
        tmdbUpcoming = (upRes.value.results || []).filter((r) => r && r.id).map(tmdbItem);
      }
    }
  } catch (error) { logStep("bangumi theater failed: " + (error?.message || error)); }
  const pseudo = { id: "bangumi", name: "追新", kind: "bangumi" };
  if (detail.poster_path) {
    const tmdbPoster = "https://image.tmdb.org/t/p/w500" + detail.poster_path;
    if (!item.poster) item.poster = tmdbPoster;
    const detailPoster = $("#detailPoster");
    const detailHero = $(".detail-hero");
    if (detailPoster && (detailPoster.style.display === "none" || detailHero?.classList.contains("no-poster") || !detailPoster.getAttribute("src"))) {
      detailHero?.classList.remove("no-poster");
      detailPoster.style.display = "block";
      bindPosterImage(detailPoster, { ...item, poster: tmdbPoster }, 0, null, () => {
        detailPoster.style.display = "none";
        detailHero?.classList.add("no-poster");
      });
    }
  }
  if (detail.backdrop_path && !item.backdrop) {
    item.backdrop = "https://image.tmdb.org/t/p/w1280" + detail.backdrop_path;
    applyPosterBackdrop($("#detailBackdrop"), item);
  }
  const tmdbPseudo = { id: "tmdb", name: "TMDB", kind: "tmdb" };
  const mapBgm = (arr) => arr.map((raw) => normalizeItem(raw, pseudo));
  const mapTmdb = (arr) => arr.map((raw) => normalizeItem(raw, tmdbPseudo));
  const latest = [...mapBgm(today), ...mapBgm(uniqueSeason), ...mapTmdb(theater)].slice(0, 24);
  const customRails = [
    { title: "今日新番", items: mapBgm(today) },
    { title: "明日新番", items: mapBgm(tomorrow) },
    { title: "本季新番", items: mapBgm(uniqueSeason) },
    { title: "中国大陆院线", items: mapTmdb(theater) },
    { title: "即将上映", items: mapTmdb(tmdbUpcoming) },
    { title: "今日全球热度", items: mapTmdb(tmdbTrending) },
    ...weekdayRails.map((r) => ({ title: r.title, items: mapBgm(r.items) }))
  ].filter((r) => r.items.length);
  return { latest, rails: {}, customRails };
}

async function loadSourceFilterDefs(source) {
  if (!source || source.kind === "tmdb" || source.id === "bangumi") return [];
  if (isJsSource(source)) {
    try {
      const shell = await jsShell(source);
      let meta = null;
      if (typeof shell.configure === "function") {
        meta = await withTimeout(Promise.resolve(shell.configure()), 15000, "读取 JS 源分类超时");
      } else {
        meta = await jsMetadata(source);
      }
      if (typeof meta === "string") meta = JSON.parse(meta || "{}");
      const modules = Array.isArray(meta?.modules) ? meta.modules : [];
      const params = modules.find((m) => m.id === "native-list")?.params || [];
      const defs = [];
      for (const p of params) {
        if (!p || p.name === "__wb_page" || !Array.isArray(p.enumOptions) || !p.enumOptions.length) continue;
        const options = p.enumOptions.map((o) => ({
          title: stripHtml(o.title ?? o.label ?? o.value ?? ""),
          value: String(o.value ?? "")
        })).filter((o) => o.title);
        if (!options.length) continue;
        defs.push({
          name: p.name,
          label: stripHtml(p.title || p.label || p.name) || "分类",
          options,
          belongTo: Array.isArray(p.belongTo) ? p.belongTo : [],
          defaultValue: String(p.value ?? options[0]?.value ?? "")
        });
      }
      return defs;
    } catch {
      return [];
    }
  }
  try {
    const data = await fetchSourceList(source, "ac=list");
    const classes = Array.isArray(data?.class) ? data.class : [];
    const options = classes
      .map((c) => ({ title: stripHtml(c.type_name), value: String(c.type_id ?? "") }))
      .filter((o) => o.title && o.value);
    if (!options.length) return [];
    return [{
      name: "t",
      label: "分类",
      options: [{ title: "全部", value: "" }, ...options],
      defaultValue: ""
    }];
  } catch {
    return [];
  }
}

async function loadDiscoveryPage(source, filters = {}, { startPage = 1, maxPages = 3 } = {}) {
  const items = [];
  const seen = new Set();
  let hasMore = false;
  let lastPage = startPage;
  for (let i = 0; i < maxPages; i += 1) {
    const page = startPage + i;
    lastPage = page;
    let list = [];
    if (isJsSource(source)) {
      const data = await jsList(source, { page, filters });
      list = (data.items || []).map((raw) => normalizeItem(jsItemToLegacy(raw, source), source));
      hasMore = !!(data.hasMore || data.nextCursor);
      if (!(data.items || []).length) { hasMore = false; break; }
    } else {
      const tParam = filters?.t ? "&t=" + encodeURIComponent(filters.t) : "";
      const data = await fetchSourceList(source, "ac=videolist&pg=" + page + tParam);
      list = (data.list || []).map((raw) => normalizeItem(raw, source));
      const pageCount = Number(data.pagecount) || page;
      hasMore = list.length > 0 && page < pageCount;
      if (!list.length || page >= pageCount) { hasMore = false; break; }
    }
    for (const item of list) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      items.push(item);
    }
    if (!hasMore || items.filter((item) => !itemIsBlocked(item)).length >= 12) break;
  }
  return { items, hasMore, lastPage };
}

async function loadDiscoveryList(source, filters = {}) {
  const result = await loadDiscoveryPage(source, filters, { startPage: 1, maxPages: 4 });
  return result.items;
}

function discoveryActiveFilterLabel(source) {
  const df = state.discoveryFilters;
  if (!df || df.sourceId !== source?.id || !df.defs.length) return "";
  const parts = [];
  for (const def of df.defs) {
    const val = df.values?.[def.name];
    const hit = def.options.find((o) => String(o.value) === String(val));
    if (hit && hit.title && hit.title !== "全部" && hit.title !== "不限") parts.push(hit.title);
  }
  return parts.join(" · ");
}

function discoveryRails(source, items) {
  if (source.kind === "tmdb") {
    const movies = items.filter((item) => item.typeName === "电影");
    const shows = items.filter((item) => item.typeName !== "电影");
    return [
      { title: "热门电影", items: movies },
      { title: "热播剧集", items: shows }
    ].filter((rail) => rail.items.length);
  }
  const activeLabel = discoveryActiveFilterLabel(source);
  const title = activeLabel ? `${source.name} · ${activeLabel}` : "内容列表";
  return [{ title, items, fullGrid: true }];
}

const homeMemoryCache = new Map();
const categoryMemoryCache = new Map();
const sourceBrowseCache = new Map();

function readHomeSnapshot(discovery) {
  try {
    const raw = JSON.parse(localStorage.getItem("meihao.homeSnap." + discovery) || "null");
    const home = raw?.home || (Array.isArray(raw?.latest) ? raw : null);
    if (!home || !Array.isArray(home.latest) || !home.latest.length) return null;
    if (Date.now() - (raw.ts || 0) > 6 * 3600 * 1000) return null;
    return home;
  } catch { return null; }
}

function readCategorySnapshot(category) {
  try {
    const raw = JSON.parse(localStorage.getItem("meihao.catSnap.v2." + category) || "null");
    if (!raw || !Array.isArray(raw.items) || !raw.items.length) return null;
    if (Date.now() - (raw.ts || 0) > 30 * 60 * 1000) return null;
    return raw;
  } catch { return null; }
}

function writeCategorySnapshot(category, items) {
  if (!category || category === "直播" || !Array.isArray(items) || !items.length) return;
  try {
    const clean = items.filter((it) => categoryMatches(it, category));
    if (!clean.length) return;
    const compact = clean.slice(0, 60).map((it) => ({ ...it, posterFallbacks: (it.posterFallbacks || []).slice(0, 2) }));
    localStorage.setItem("meihao.catSnap.v2." + category, JSON.stringify({ ts: Date.now(), items: compact }));
  } catch { }
}

function writeHomeSnapshot(discovery, home) {
  if (!discovery || !home || !Array.isArray(home.latest) || !home.latest.length) return;
  try {
    const compact = {
      latest: home.latest.slice(0, 20),
      rails: {},
      customRails: (home.customRails || []).slice(0, 10).map((r) => ({
        title: r.title,
        kind: r.kind || "mixed",
        sourceBrowse: r.sourceBrowse || null,
        items: (r.items || []).slice(0, 16)
      }))
    };
    localStorage.setItem("meihao.homeSnap." + discovery, JSON.stringify({ ts: Date.now(), home: compact }));
  } catch { }
}

function hideDiscoverySourceFilters() {
  const box = $("#discoverySourceFilters");
  if (box) { box.classList.add("hidden"); box.innerHTML = ""; }
  const more = $("#discoveryMoreWrap");
  if (more) more.classList.add("hidden");
}

async function openSourceBrowse(source, defs = [], initialValues = {}) {
  if (!source) return;
  const token = ++state.browseToken;
  state.currentView = "category";
  document.body.dataset.view = "category";
  setActiveNav("");
  showPage("browse");
  const bp = $("#browsePage");
  if (bp) bp.classList.add("source-browse-mode", "has-filter-matrix");
  $("#pageTitle").textContent = source.name || "内容源";
  $("#pageSubtitle").textContent = "当前内容源专属分类与筛选";
  $("#resultCount").textContent = "";
  const values = { ...initialValues };
  for (const def of defs) {
    if (values[def.name] === undefined) values[def.name] = def.defaultValue;
  }
  const matrix = $("#filterMatrix");
  const renderSourceMatrix = () => {
    if (!matrix) return;
    if (!defs.length) { matrix.innerHTML = ""; return; }
    let html = "";
    for (const def of defs) {
      if (Array.isArray(def.belongTo) && def.belongTo.length) {
        const ok = def.belongTo.every((rule) => {
          const cur = String(values[rule.paramName] ?? "");
          return Array.isArray(rule.value) ? rule.value.map(String).includes(cur) : String(rule.value) === cur;
        });
        if (!ok) continue;
      }
      const curVal = String(values[def.name] ?? def.defaultValue ?? "");
      html += `<div class="fm-row"><span class="fm-label">${escapeHtml(def.label)}</span>`;
      for (const opt of def.options) {
        html += `<button type="button" class="fm-chip${String(opt.value) === curVal ? " active" : ""}" data-sdim="${escapeHtml(def.name)}" data-sval="${escapeHtml(opt.value)}">${escapeHtml(opt.title)}</button>`;
      }
      html += `</div>`;
    }
    matrix.innerHTML = html;
    $$(".fm-chip[data-sdim]", matrix).forEach((btn) => btn.addEventListener("click", () => {
      values[btn.dataset.sdim] = String(btn.dataset.sval ?? "");
      renderSourceMatrix();
      loadPage(true);
    }));
  };
  let curPage = 1;
  const grid = $("#grid");
  const loadPage = async (reset, force = false) => {
    const sbKey = `${source.id}|${JSON.stringify(values)}`;
    if (reset && !force) {
      const cached = sourceBrowseCache.get(sbKey);
      if (cached && cached.items?.length) {
        grid.innerHTML = "";
        renderCards(grid, cached.items);
        $("#resultCount").textContent = `${grid.children.length} 部`;
        $("#more").classList.toggle("hidden", !cached.hasMore);
        curPage = (cached.lastPage || 1) + 1;
        if (Date.now() - cached.ts < 300000) return;
      } else {
        grid.innerHTML = '<div class="loading">正在加载分类内容…</div>';
        $("#more").classList.add("hidden");
      }
    } else if (reset) {
      curPage = 1;
      grid.innerHTML = '<div class="loading">正在加载分类内容…</div>';
      $("#more").classList.add("hidden");
    }
    try {
      const startPage = reset ? 1 : curPage;
      const res = await loadDiscoveryPage(source, values, { startPage, maxPages: 2 });
      if (token !== state.browseToken) return;
      curPage = res.lastPage + 1;
      if (reset) {
        sourceBrowseCache.set(sbKey, { ts: Date.now(), items: res.items, hasMore: res.hasMore, lastPage: res.lastPage });
        grid.innerHTML = "";
      }
      if (res.items.length) renderCards(grid, res.items);
      else if (reset) grid.innerHTML = '<div class="empty"><b>当前筛选暂无内容</b>换个条件试试</div>';
      $("#resultCount").textContent = `${grid.children.length} 部`;
      const moreWrap = $("#more");
      const moreBtn = $("#moreBtn");
      moreWrap.classList.toggle("hidden", !res.hasMore);
      if (res.hasMore && moreBtn) moreBtn.onclick = () => loadPage(false);
    } catch (error) {
      if (token !== state.browseToken) return;
      if (reset && !sourceBrowseCache.has(sbKey)) grid.innerHTML = `<div class="empty"><b>加载失败</b>${escapeHtml(error?.message || "")}</div>`;
    }
  };
  renderSourceMatrix();
  await loadPage(true);
}

async function loadCustomSourceHome(source) {
  const defs = await loadSourceFilterDefs(source);
  const defaults = {};
  for (const d of defs) defaults[d.name] = d.defaultValue;
  const primary = defs[0];
  if (!primary || !primary.options?.length) {
    const items = await loadDiscoveryList(source, defaults);
    return { latest: items, rails: {}, customRails: [{ title: source.name + " · 精选内容", items }] };
  }
  const homeOpts = primary.options.filter((o) => o.home !== false);
  const picks = (homeOpts.length ? homeOpts : primary.options).slice(0, 5);
  const results = await Promise.allSettled(picks.map((opt) =>
    loadDiscoveryPage(source, { ...defaults, [primary.name]: opt.value }, { startPage: 1, maxPages: 2 })
  ));
  const customRails = [];
  const latest = [];
  const seen = new Set();
  results.forEach((r, idx) => {
    if (r.status !== "fulfilled" || !r.value?.items?.length) return;
    const opt = picks[idx];
    const items = r.value.items;
    customRails.push({
      title: opt.title,
      items,
      sourceBrowse: { sourceId: source.id, defs, values: { ...defaults, [primary.name]: opt.value } }
    });
    for (const it of items) {
      if (seen.has(it.key)) continue;
      seen.add(it.key);
      latest.push(it);
    }
  });
  return { latest, rails: {}, customRails };
}

async function loadTmdbHome(onProgress = null) {
  const defs = [
    { title: "今日趋势", path: "/trending/all/day", kind: "mixed" },
    { title: "热门电影", path: "/movie/popular", kind: "movie" },
    { title: "人气剧集", path: "/tv/popular", kind: "tv" },
    { title: "高分电影", path: "/movie/top_rated", kind: "movie" },
    { title: "正在热映", path: "/movie/now_playing", params: { region: "CN" }, kind: "movie" },
    { title: "高分剧集", path: "/tv/top_rated", kind: "tv" },
    { title: "即将上线", path: "/movie/upcoming", kind: "movie" },
    { title: "华语电影", path: "/discover/movie", params: { with_original_language: "zh", sort_by: "popularity.desc" }, kind: "movie" },
    { title: "动作冒险", path: "/discover/movie", params: { with_genres: "28,12" }, kind: "movie" },
    { title: "轻松喜剧", path: "/discover/movie", params: { with_genres: "35" } }
  ];
  const source = { id: "tmdb", name: "TMDB", kind: "tmdb" };
  const buildHome = (railMap) => {
    const rails = [];
    let trending = [];
    defs.forEach((def, idx) => {
      const items = railMap.get(idx);
      if (!items?.length) return;
      if (def.title === "今日趋势") trending = items;
      rails.push({ title: def.title, items, kind: def.kind || "mixed" });
    });
    const top = [...rails.flatMap((rail) => rail.items)].sort((a, b) => Number(b.popularity || 0) - Number(a.popularity || 0)).slice(0, 10).map((item, index) => ({ ...item, rank: index + 1 }));
    if (top.length) rails.unshift({ title: "今日热门 Top 10", items: top, kind: "mixed" });
    const latest = [];
    const seen = new Set();
    for (const item of [...trending, ...rails.flatMap((rail) => rail.items)]) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      latest.push(item);
    }
    return { latest, rails: {}, customRails: rails };
  };
  const fetchBatch = async (indices, railMap) => {
    const res = await Promise.allSettled(indices.map((i) =>
      tmdbGet(defs[i].path, { ...(defs[i].params || {}), page: 1, language: "zh-CN" })));
    res.forEach((result, k) => {
      const idx = indices[k];
      if (result.status !== "fulfilled") {
        logStep("tmdb rail failed " + defs[idx].title + ": " + (result.reason?.message || result.reason));
        return;
      }
      const items = (result.value.results || []).filter((raw) => raw && raw.id && raw.media_type !== "person")
        .map((raw) => normalizeItem(tmdbItem(raw), source));
      if (items.length) railMap.set(idx, items);
    });
  };
  const railMap = new Map();
  await fetchBatch([0, 1, 2], railMap);
  if (!railMap.size) throw new Error("TMDB 接口暂时不可用");
  const initialHome = buildHome(railMap);
  if (typeof onProgress === "function") onProgress(initialHome);
  await fetchBatch([3, 4, 5, 6, 7, 8, 9], railMap);
  return buildHome(railMap);
}

async function loadHome(force = false) {
  if (state.homeTimer) { clearInterval(state.homeTimer); state.homeTimer = null; }
  ensureDiscoverySwitch();
  hideDiscoverySourceFilters();
  const discovery = discoverySourceId();
  if (!force) {
    const mem = homeMemoryCache.get(discovery);
    if (mem && mem.home && Date.now() - mem.ts < 300000) {
      state.homeCache = mem.home;
      renderHome(mem.home);
      updateDiscoveryLabel();
      return;
    }
  }
  const snap = force ? null : readHomeSnapshot(discovery);
  if (snap) {
    state.homeCache = snap;
    renderHome(snap);
    updateDiscoveryLabel();
  } else {
    const skeletonCard = '<div class="skeleton-card"></div>'.repeat(8);
    $("#hero").innerHTML = '<div class="hero-skeleton"><div class="hero-loading">正在准备发现首页…</div></div>';
    $("#latestRow").innerHTML = `<div class="skeleton-row">${skeletonCard}</div>`;
    $("#homeRails").innerHTML = "";
  }
  const loadToken = (state.homeLoadToken = (state.homeLoadToken || 0) + 1);
  try {
    let home;
    if (discovery === "tmdb") {
      state.discoveryFilters = { sourceId: "", defs: [], values: {}, page: 1, hasMore: false };
      home = await loadTmdbHome((partialHome) => {
        if (loadToken !== state.homeLoadToken || state.currentView !== "home") return;
        if (!snap) {
          state.homeCache = partialHome;
          renderHome(partialHome);
        }
      });
    } else if (discovery === "bangumi") {
      state.discoveryFilters = { sourceId: "", defs: [], values: {}, page: 1, hasMore: false };
      home = await loadBangumiHome();
    } else if (discovery === "dev.webox.builtin.podcasts" || discovery === "dev.webox.builtin.radio"
      || discovery === "builtin-podcasts" || discovery === "builtin-radio") {
      state.discoveryFilters = { sourceId: "", defs: [], values: {}, page: 1, hasMore: false };
      const source = findSource(discovery)
        || state.sources.find((s) => s.id === discovery || s.meta?.id === discovery || s.manifest?.id === discovery);
      if (!source) throw new Error("内置音频源尚未就绪");
      if (typeof window.__meihaoLoadAudioHome === "function") {
        home = await window.__meihaoLoadAudioHome(source);
      } else {
        const items = await loadDiscoveryList(source);
        home = { latest: items, rails: {}, customRails: discoveryRails(source, items) };
      }
    } else {
      const source = discovery === "tmdb"
        ? state.sources.find((s) => s.kind === "tmdb")
        : findSource(discovery) || enabledSources().find((s) => s.kind === "js" && s.homeVisible !== false);
      if (!source) {
        if (!snap) {
          $("#hero").innerHTML = `
            <div class="empty-welcome">
              <b>欢迎使用莓好时光</b>
              <p>当前还没有可用的内容源。你可以导入内容源订阅，或立即切换到 TMDB / 追新探索影视资料。</p>
              <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:12px;">
                <button type="button" class="primary-button" id="welcomeGoImport">导入内容源</button>
                <button type="button" class="secondary-button" id="welcomeUseTmdb">使用 TMDB 发现</button>
              </div>
            </div>`;
          $("#latestRow").innerHTML = "";
          $("#welcomeGoImport")?.addEventListener("click", () => setView("settings"));
          $("#welcomeUseTmdb")?.addEventListener("click", () => {
            localStorage.setItem("discovery_source", "tmdb");
            updateDiscoveryLabel();
            loadHome(true);
          });
        }
        return;
      }
      home = await loadCustomSourceHome(source);
      if (!home.latest.length) throw new Error("内容源暂时没有响应");
    }
    if (loadToken !== state.homeLoadToken) return;
    state.homeCache = home;
    homeMemoryCache.set(discovery, { ts: Date.now(), home });
    writeHomeSnapshot(discovery, home);
    renderHome(home);
    renderSourceList();
    updateDiscoveryLabel();
    try { window.dispatchEvent(new CustomEvent("meihao:home-rendered", { detail: { discovery, home } })); } catch { }
  } catch (error) {
    if (snap) return;
    logStep("home failed: " + (error?.message || error));
    $("#hero").innerHTML = `
      <div class="empty">
        <b>片源暂时没有响应</b>
        <span>${escapeHtml(error?.message || "请稍后重试")}</span>
        <div style="margin-top:10px;"><button type="button" class="secondary-button" id="retryHomeBtn">重新加载首页</button></div>
      </div>`;
    $("#retryHomeBtn")?.addEventListener("click", () => loadHome(true));
    $("#latestRow").innerHTML = "";
    $("#homeRails").innerHTML = "";
  }
}

function renderDownloads() {
  if (typeof window.__meihaoRenderDownloads === "function") {
    window.__meihaoRenderDownloads();
    return;
  }
  $("#pageTitle").textContent = "下载";
  $("#pageSubtitle").textContent = "离线内容会显示在这里";
  $("#typeFilters").innerHTML = "";
  $("#resultCount").textContent = "";
  $("#more").classList.add("hidden");
  hideBatchUi();
  $("#grid").innerHTML = `<div class="empty"><b>还没有下载内容</b>正在初始化离线下载列表…</div>`;
}

function renderContinueWatching() {
  const section = $("#continueSection");
  const row = $("#continueRow");
  if (!section || !row) return;
  const showHome = localStorage.getItem("meihao.showHomeContinue") === "1";
  const seenLogic = new Set();
  const records = showHome
    ? readHistory().slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).filter((record) => {
        if (isHistoryRecordLive(record)) return false;
        const key = historyLogicKey(record);
        if (seenLogic.has(key)) return false;
        seenLogic.add(key);
        return true;
      }).slice(0, 10).map((record) => ({ ...record, progress: historyProgressPercent(record) }))
    : [];
  row.innerHTML = "";
  section.classList.toggle("hidden", !showHome || records.length === 0);
  if (!showHome || !records.length) return;
  for (const record of records) {
    const item = itemFromHistory(record);
    const el = cardElement(item, true, () => openDetail(item, record));
    const progress = historyProgressPercent(record);
    const bar = document.createElement("div");
    bar.className = "progress-line";
    bar.innerHTML = `<span style="width:${progress}%"></span>`;
    el.appendChild(bar);
    row.appendChild(el);
  }
  setupRowArrows(row);
}

function openRailMore(title, kind, rail = null) {
  if (rail?.sourceBrowse?.sourceId) {
    const src = findSource(rail.sourceBrowse.sourceId);
    if (src) { openSourceBrowse(src, rail.sourceBrowse.defs || [], rail.sourceBrowse.values || {}); return; }
  }
  const category = kind === "tv" ? "电视剧" : "电影";
  setView("category", category);
  const filters = { 类型: "不限", 地区: "不限", 语言: "不限", 年份: "不限", 排序: "最新" };
  if (/动作/.test(title)) filters.类型 = "动作";
  if (/喜剧/.test(title)) filters.类型 = "喜剧";
  if (/华语/.test(title)) filters.语言 = "zh";
  if (/高分/.test(title)) filters.排序 = "评分";
  window.__browseFilters = filters;
  state.browseFilters = filters;
  try { window.dispatchEvent(new CustomEvent("browsefilterschange")); } catch { }
}

function ensureHistoryPopover() {
  const button = $("#recentWatchBtn") || $(".ios-history-btn");
  if (!button || button.dataset.popoverReady) return;
  button.dataset.popoverReady = "1";
  const pop = document.createElement("div");
  pop.id = "recentWatchPop";
  pop.className = "history-popover hidden";
  button.parentElement.style.position = button.parentElement.style.position || "relative";
  button.parentElement.appendChild(pop);
  let hideTimer = null;
  let openedByHoverAt = 0;
  const render = () => {
    const seen = new Set();
    const records = readHistory().slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).filter((r) => {
      const k = historyLogicKey(r);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 6);
    const head = `<div class="history-popover-head"><span>最近观看</span><button type="button" class="text-button" id="popAllHistoryBtn">全部记录 ›</button></div>`;
    const body = records.length ? records.map((record, idx) => {
      const live = isHistoryRecordLive(record);
      const progress = live ? 0 : historyProgressPercent(record);
      const posterHtml = record.poster ? `<img src="${escapeHtml(record.poster)}" alt="" loading="lazy">` : `<img alt="" style="opacity:.25">`;
      const epName = String(record.episodeName || "").trim();
      const showEp = epName && !/^(播放|正片|HD|高清|HD中字|1080P|720P|4K|蓝光|标清|抢先版|TC|TS)$/i.test(epName);
      const metaText = live
        ? "直播"
        : `已看 ${progress}%${showEp ? " · " + escapeHtml(epName) : ""}`;
      return `<button type="button" class="history-popover-item" data-hidx="${idx}">${posterHtml}<span class="history-popover-text"><b>${escapeHtml(record.title || "未命名")}</b><span>${metaText}</span></span></button>`;
    }).join("") : '<div class="history-popover-empty">还没有观看记录</div>';
    pop.innerHTML = head + body;
    $("#popAllHistoryBtn", pop)?.addEventListener("click", (e) => {
      e.stopPropagation();
      pop.classList.add("hidden");
      setView("history");
    });
    $$(".history-popover-item", pop).forEach((el) => el.addEventListener("click", (e) => {
      e.stopPropagation();
      const rec = records[Number(el.dataset.hidx)];
      pop.classList.add("hidden");
      if (rec) openDetail(itemFromHistory(rec), rec);
      else setView("history");
    }));
  };
  const show = (byHover = false) => {
    clearTimeout(hideTimer);
    if (byHover && pop.classList.contains("hidden")) openedByHoverAt = Date.now();
    render();
    pop.classList.remove("hidden");
  };
  const hide = () => { hideTimer = setTimeout(() => pop.classList.add("hidden"), 220); };
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    if (pop.classList.contains("hidden")) {
      show(false);
    } else if (Date.now() - openedByHoverAt < 600) {
      openedByHoverAt = 0;
    } else {
      pop.classList.add("hidden");
    }
  });
  button.addEventListener("mouseenter", () => show(true));
  button.addEventListener("mouseleave", hide);
  pop.addEventListener("mouseenter", () => clearTimeout(hideTimer));
  pop.addEventListener("mouseleave", hide);
  document.addEventListener("click", (e) => {
    if (!pop.contains(e.target) && !button.contains(e.target)) pop.classList.add("hidden");
  });
}

function applyCustomHomeSectionOrder(rails) {
  try {
    const cfg = JSON.parse(localStorage.getItem("meihao.homeSections.v1") || "null");
    if (!Array.isArray(cfg) || !cfg.length) return rails;
    const map = new Map(rails.map((r) => [r.title, r]));
    const ordered = [];
    const seen = new Set();
    for (const rule of cfg) {
      if (!rule || !rule.title) continue;
      seen.add(rule.title);
      if (rule.enabled === false) continue;
      const hit = map.get(rule.title);
      if (hit) ordered.push(hit);
    }
    for (const r of rails) {
      if (!seen.has(r.title)) ordered.push(r);
    }
    return ordered;
  } catch { return rails; }
}

function renderHome(home) {
  const visible = (home.latest || []).filter((item) => !itemIsBlocked(item));
  const picks = visible.filter((x) => x.poster).slice(0, 6);
  renderHero(picks);
  $("#latestRow").innerHTML = "";
  renderCards($("#latestRow"), visible.slice(0, 16), true);
  renderContinueWatching();
  if (home.customRails?.length) {
    const want = state.homeFilter === "电影" ? "movie" : state.homeFilter === "电视剧" ? "tv" : "";
    const filteredRails = home.customRails.map((rail) => ({
      title: rail.title,
      kind: rail.kind || "mixed",
      fullGrid: !!rail.fullGrid,
      sourceBrowse: rail.sourceBrowse || null,
      error: rail.error || "",
      onRetry: rail.onRetry || null,
      items: (rail.items || []).filter((item) => !itemIsBlocked(item))
    })).filter((rail) => (rail.items.length || rail.error) && (!want || rail.kind === want));
    const rails = applyCustomHomeSectionOrder(filteredRails);
    $("#homeRails").innerHTML = rails.map((rail, idx) => `
      <section class="home-section"><div class="section-heading"><h2>${escapeHtml(rail.title)}</h2>${rail.fullGrid ? "" : `<button type="button" class="section-more" data-rail-idx="${idx}" data-rail="${escapeHtml(rail.title)}" data-kind="${escapeHtml(rail.kind || "")}">更多 ›</button>`}</div><div class="${rail.fullGrid ? "grid" : "poster-row"}">${rail.error ? `<div class="home-shelf-fail"><span>${escapeHtml(rail.error)}</span><button type="button" class="mini-button" data-retry-rail="${idx}">重试此分区</button></div>` : ""}</div></section>`).join("");
    rails.forEach((rail, index) => {
      const row = $("#homeRails").children[index]?.querySelector(".poster-row, .grid");
      if (!row) return;
      if (rail.error) {
        row.querySelector(`[data-retry-rail="${index}"]`)?.addEventListener("click", () => {
          if (typeof rail.onRetry === "function") rail.onRetry();
          else loadHome(true);
        });
      } else {
        renderCards(row, rail.fullGrid ? rail.items : rail.items.slice(0, 16), !rail.fullGrid);
      }
    });
    $$(".section-more", $("#homeRails")).forEach((button) => button.addEventListener("click", () => {
      const railObj = rails[Number(button.dataset.railIdx)];
      openRailMore(button.dataset.rail || "", button.dataset.kind || "", railObj);
    }));
    return;
  }
  HOME_SECTIONS.forEach(([category]) => {
    const rail = home.rails?.[category];
    if (rail?.length) renderHomeRail(category, rail);
  });
}

function renderHomeRail(category, items) {
  const index = HOME_SECTIONS.findIndex(([name]) => name === category);
  if (index < 0) return;
  const section = $("#homeRails").children[index];
  if (!section) return;
  const row = $(".poster-row", section);
  if (!row) return;
  row.innerHTML = "";
  renderCards(row, items.filter((item) => !itemIsBlocked(item)).slice(0, 16), true);
}

async function loadHomeRails(home) {
  await ensureAllCatalogs().catch(() => {});
  await Promise.all(HOME_SECTIONS.map(async ([category]) => {
    try {
      if (!state.homeCache || state.homeCache !== home) return;
      const result = await fetchCategoryItems(category, "全部", 1);
      if (!state.homeCache || state.homeCache !== home) return;
      const filtered = result.items.filter((item) => !item.typeName || categoryFromTypeName(item.typeName) === category);
      const items = (filtered.length >= 5 ? filtered : result.items).slice(0, 16);
      home.rails[category] = items;
      if (items.length) renderHomeRail(category, items);
      else {
        const index = HOME_SECTIONS.findIndex(([name]) => name === category);
        const row = $("#homeRails").children[index]?.querySelector(".poster-row");
        if (row) row.innerHTML = '<div class="empty" style="padding:26px 0">这个分类暂时没有内容</div>';
      }
    } catch (error) {
      logStep("home rail " + category + " failed: " + (error?.message || error));
      const index = HOME_SECTIONS.findIndex(([name]) => name === category);
      const row = $("#homeRails").children[index]?.querySelector(".poster-row");
      if (row) row.innerHTML = '<div class="empty" style="padding:26px 0">暂时无法加载</div>';
    }
  }));
}

const heroBackdropCache = new Map();
const BACKDROP_MAP_KEY = "meihao.backdropMap.v1";

function readBackdropMap() {
  try {
    const obj = JSON.parse(localStorage.getItem(BACKDROP_MAP_KEY) || "{}");
    return obj && typeof obj === "object" ? obj : {};
  } catch { return {}; }
}

function saveBackdropMapEntry(normTitle, url) {
  if (!normTitle || !url) return;
  try {
    const map = readBackdropMap();
    map[normTitle] = url;
    const keys = Object.keys(map);
    if (keys.length > 120) delete map[keys[0]];
    localStorage.setItem(BACKDROP_MAP_KEY, JSON.stringify(map));
  } catch { }
}

async function fetchHeroBackdrop(item) {
  if (!item || item.isLive || item.audio) return null;
  if (heroBackdropCache.has(item.key)) return heroBackdropCache.get(item.key);
  const promise = (async () => {
    const source = findSource(item.sourceId);
    if (source?.kind === "tmdb" || item.kind === "tmdb") return null;
    const normTitle = normalizeTitleKey(item.title || "");
    const persisted = normTitle ? readBackdropMap()[normTitle] : "";
    if (persisted) return persisted;

    if (source && !isJsSource(source)) {
      try {
        const data = await requestSource(source, "ac=detail&ids=" + encodeURIComponent(item.vodId), 9);
        const raw = (data.list || [])[0];
        if (raw) {
          const candidates = [raw.vod_pic_slide, raw.vod_pic_original, raw.vod_pic]
            .map((value) => posterUrl(value)).filter(Boolean);
          for (const candidate of candidates) {
            const measured = await measureImage(candidate);
            if (measured && measured.width >= 1280 && measured.width / measured.height >= 1.15) {
              saveBackdropMapEntry(normTitle, candidate);
              return candidate;
            }
          }
        }
      } catch { }
    }

    try {
      const cleanTitle = String(item.title || "")
        .replace(/（.*?）|\(.*?\)|\[.*?\]|【.*?】|第[一二三四五六七八九十\d]+[季部]|国语|粤语|HD|BD|4K/gi, "")
        .trim() || item.title;
      if (!cleanTitle) return null;
      const search = await withTimeout(tmdbGet("/search/multi", { query: cleanTitle, language: "zh-CN", page: 1 }), 5000, "横版背景超时");
      const hit = (search?.results || []).find((r) => (r.media_type === "movie" || r.media_type === "tv") && r.backdrop_path);
      if (hit?.backdrop_path) {
        const wideUrl = "https://image.tmdb.org/t/p/w1280" + hit.backdrop_path;
        saveBackdropMapEntry(normTitle, wideUrl);
        return wideUrl;
      }
    } catch { }
    return null;
  })();
  heroBackdropCache.set(item.key, promise);
  return promise;
}

function measureImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => { img.src = ""; resolve(null); }, 4500);
    img.onload = () => { clearTimeout(timer); resolve({ width: img.naturalWidth, height: img.naturalHeight }); };
    img.onerror = () => { clearTimeout(timer); resolve(null); };
    img.referrerPolicy = "no-referrer";
    img.src = url;
  });
}

function renderHero(items) {
  if (state.homeTimer) { clearInterval(state.homeTimer); state.homeTimer = null; }
  const hero = $("#hero");
  if (!items.length) {
    hero.innerHTML = '<div class="hero-loading">暂无推荐</div>';
    return;
  }
  const thumbs = items.slice(0, 5);
  let index = 0;
  function restartTimer() {
    if (state.homeTimer) { clearInterval(state.homeTimer); state.homeTimer = null; }
    if (thumbs.length > 1) {
      state.homeTimer = setInterval(() => {
        index = (index + 1) % thumbs.length;
        paint();
      }, 7500);
    }
  }
  function paint() {
    const item = thumbs[index];
    const meta = [item.year, item.typeName, item.rating ? "评分 " + item.rating : "", item.remarks].filter(Boolean);
    const immediateBg = String(item.backdrop || item.poster || "").trim();
    hero.classList.remove("has-backdrop");
    hero.dataset.backdropQuality = "fallback";
    hero.innerHTML = `
      <div class="hero-bg hero-bg-animate" data-hero-bg></div>
      <div class="hero-veil"></div>
      <div class="hero-poster" data-hero-poster>${item.poster ? `<img data-poster alt="" referrerpolicy="no-referrer" loading="eager" decoding="async">` : ""}</div>
      <div class="hero-copy">
        <div class="hero-kicker">今日推荐</div>
        <h1 class="hero-title">${escapeHtml(item.title)}</h1>
        <div class="hero-meta">${meta.map((x) => `<span>${escapeHtml(x)}</span>`).join("")}</div>
        <p class="hero-overview">${escapeHtml(item.overview || "打开详情，自动选择可用播放源。")}</p>
        <div class="hero-actions">
          <button class="primary-button" data-play-hero><svg><use href="#i-play"/></svg>播放正片</button>
          <button class="secondary-button" data-detail-hero>查看详情</button>
        </div>
      </div>
      <div class="hero-thumbs" aria-label="推荐切换">
        ${thumbs.map((t, i) => `
          <button type="button" class="hero-thumb ${i === index ? "active" : ""}" data-thumb-index="${i}" title="${escapeHtml(t.title)}">
            ${t.poster ? `<img data-thumb-poster="${i}" alt="" referrerpolicy="no-referrer" loading="lazy">` : `<div class="hero-thumb-ph">${escapeHtml((t.title || "?").slice(0, 1))}</div>`}
            <span class="hero-thumb-title">${escapeHtml(t.title)}</span>
          </button>`).join("")}
      </div>
      <div class="hero-dots">${thumbs.map((_, i) => `<button class="hero-dot ${i === index ? "active" : ""}" data-index="${i}" aria-label="第 ${i + 1} 部"></button>`).join("")}</div>`;

    $("[data-play-hero]", hero)?.addEventListener("click", () => openDetail(item, null, true));
    $("[data-detail-hero]", hero)?.addEventListener("click", () => openDetail(item));
    $$(".hero-dot", hero).forEach((dot) => dot.addEventListener("click", () => {
      index = Number(dot.dataset.index) || 0;
      paint();
      restartTimer();
    }));
    $$(".hero-thumb", hero).forEach((thumbBtn) => {
      thumbBtn.addEventListener("click", () => {
        index = Number(thumbBtn.dataset.thumbIndex) || 0;
        paint();
        restartTimer();
      });
      const ti = Number(thumbBtn.dataset.thumbIndex);
      const tImg = thumbBtn.querySelector("img[data-thumb-poster]");
      if (tImg && thumbs[ti]) bindPosterImage(tImg, thumbs[ti]);
    });

    const heroImage = $("img[data-poster]", hero);
    if (heroImage) {
      const fitPoster = (img) => {
        const width = img.naturalWidth;
        const height = img.naturalHeight;
        if (!width || !height || width / height <= 1.1) return;
        const box = $(".hero-poster", hero);
        if (!box) return;
        box.style.width = "260px";
        box.style.aspectRatio = width + " / " + height;
      };
      bindPosterImage(heroImage, item, 900, fitPoster);
    }

    const bg = $("[data-hero-bg]", hero);
    const applyHeroImage = (srcUrl, isHd = false) => {
      if (!bg || !srcUrl || thumbs[index] !== item) return;
      const probe = new Image();
      probe.referrerPolicy = "no-referrer";
      probe.onload = () => {
        if (thumbs[index] !== item) return;
        const portrait = probe.naturalWidth && probe.naturalHeight && (probe.naturalWidth / probe.naturalHeight) < 1.25;
        hero.classList.toggle("portrait-backdrop", !!portrait);
        bg.style.backgroundImage = `url('${srcUrl.replace(/'/g, "\\'")}')`;
        hero.classList.add("has-backdrop");
        if (isHd || !portrait) hero.dataset.backdropQuality = "hd";
        try { window.dispatchEvent(new CustomEvent("meihao:hero-change", { detail: { item, imageUrl: srcUrl } })); } catch { }
      };
      probe.onerror = () => {
        if (thumbs[index] !== item || !/^https?:\/\//i.test(srcUrl) || typeof window.__nativeAsync !== "function") return;
        let originRef = "";
        try { originRef = new URL(srcUrl).origin + "/"; } catch { }
        proxyPoster(srcUrl, { ...(originRef ? { Referer: originRef } : {}), "User-Agent": UA }).then((dataUrl) => {
          if (!dataUrl || thumbs[index] !== item) return;
          bg.style.backgroundImage = `url('${dataUrl}')`;
          hero.classList.add("has-backdrop");
          hero.classList.toggle("portrait-backdrop", !isHd);
        }).catch(() => { });
      };
      probe.src = srcUrl;
    };
    if (immediateBg && bg) {
      applyHeroImage(immediateBg, false);
    }

    fetchHeroBackdrop(item).then((wide) => {
      if (wide && thumbs[index] === item) applyHeroImage(wide, true);
    }).catch(() => { });
  }
  paint();
  restartTimer();
}

/* ---------------- items / cards ---------------- */

function cardElement(item, row = false, onOpen = null, eager = false) {
  const el = document.createElement("article");
  el.className = "item";
  if (row) el.style.flex = "0 0 148px";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  const variants = item.variants || [];
  const fav = isFavorite(item);
  const badge = item.remarks || (variants.length > 1 ? `${variants.length} 个源` : item.typeName || "");
  el.dataset.mediaKind = item.isLive ? "live" : item.audio ? (item.typeName === "电台" ? "radio" : "podcast") : "video";
  el.dataset.searchCategory = classifySearchCategory(item);
  el.dataset.sourceName = item.sourceName || "";
  el.dataset.sourceNames = [...new Set([item.sourceName, ...variants.map((v) => v.sourceName)].filter(Boolean))].join("|");
  el.innerHTML = `
    <div class="poster-wrap">
      ${item.poster ? `<img loading="${eager ? "eager" : "lazy"}" decoding="async" alt="" referrerpolicy="no-referrer" data-poster>` : `<div class="placeholder">${escapeHtml((item.title || "?").slice(0, 1))}</div>`}
      ${badge ? `<span class="poster-badge">${escapeHtml(badge)}</span>` : ""}
      ${item.rating ? `<span class="poster-rating">${escapeHtml(item.rating)}</span>` : ""}
      ${item.rank ? `<span class="poster-rank">${item.rank}</span>` : ""}
      <span class="poster-play"><svg><use href="#i-play"/></svg></span>
      <button class="fav-btn ${fav ? "on" : ""}" title="${fav ? "取消收藏" : "收藏"}" aria-label="收藏"><svg><use href="#i-heart"/></svg></button>
    </div>
    <div class="item-title">${escapeHtml(item.title || "未命名")}</div>
    <div class="item-sub">${escapeHtml([item.year, item.typeName, variants.length > 1 ? variants.length + " 个播放源" : ""].filter(Boolean).join(" · ") || " ")}</div>`;
  const posterImage = $("img[data-poster]", el);
  if (posterImage) bindPosterImage(posterImage, item);
  $(".fav-btn", el).addEventListener("click", (event) => {
    event.stopPropagation();
    toggleFavorite(item);
    $(".fav-btn", el).classList.toggle("on", isFavorite(item));
    if (state.currentView === "favorites") renderFavorites();
  });
  el.addEventListener("click", () => onOpen ? onOpen() : openDetail(item));
  el.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen ? onOpen() : openDetail(item); }
  });
  return el;
}


function setupRowArrows(row) {
  if (!row || row.dataset.arrowsReady) return;
  row.dataset.arrowsReady = "1";
  row.addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.shiftKey) {
      e.preventDefault();
      row.scrollLeft += e.deltaY;
    }
  }, { passive: false });
}

function renderCards(container, items, row = false) {
  if (!items.length) {
    container.innerHTML = `<div class="empty">没有找到内容</div>`;
    return;
  }
  const existingCount = container.children.length;
  const fragment = document.createDocumentFragment();
  items.forEach((item, idx) => fragment.appendChild(cardElement(item, row, null, existingCount + idx < 18)));
  container.appendChild(fragment);
  if (container.classList.contains("poster-row")) setupRowArrows(container);
}

/* ---------------- category browse ---------------- */

function parseM3uAttrs(segment) {
  const out = {};
  const re = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
  let match;
  while ((match = re.exec(segment || ""))) {
    out[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return out;
}

function parseM3uCatchup(attrs, defaults = {}) {
  const rawSource = String(attrs["catchup-source"] || defaults.source || "").trim();
  const mode = String(attrs["catchup"] || defaults.mode || "").trim().toLowerCase();
  const rawDays = String(attrs["catchup-days"] || attrs["tvg-rec"] || defaults.days || "").trim();
  const days = rawDays ? Math.max(0, Math.min(30, Number.parseInt(rawDays, 10) || 0)) : (mode || rawSource ? 5 : 0);
  const rawCorr = Number(attrs["catchup-correction"] ?? defaults.correction ?? 0);
  const correction = Number.isFinite(rawCorr) && rawCorr >= -24 && rawCorr <= 24 ? rawCorr : 0;
  if (!mode && !rawSource && !days) return null;
  return { mode: mode || (rawSource ? "default" : "append"), source: rawSource, days, correction };
}

function resolveM3uCatchupUrl(baseUrl, catchup, startSec, endSec) {
  if (!catchup || !baseUrl) return "";
  const offset = Math.round((catchup.correction || 0) * 3600);
  const s = Math.floor(startSec) + offset;
  const e = Math.floor(endSec) + offset;
  const dur = Math.max(1, Math.floor(endSec - startSec));
  const nowSec = Math.floor(Date.now() / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const fmtUtc = (sec, pattern = "yyyyMMddHHmmss") => {
    const d = new Date(sec * 1000);
    const vals = {
      yyyy: String(d.getUTCFullYear()), Y: String(d.getUTCFullYear()),
      MM: pad(d.getUTCMonth() + 1), m: pad(d.getUTCMonth() + 1),
      dd: pad(d.getUTCDate()), d: pad(d.getUTCDate()),
      HH: pad(d.getUTCHours()), H: pad(d.getUTCHours()),
      mm: pad(d.getUTCMinutes()), M: pad(d.getUTCMinutes()),
      ss: pad(d.getUTCSeconds()), S: pad(d.getUTCSeconds())
    };
    return String(pattern).replace(/yyyy|MM|dd|HH|mm|ss|[YmdHMS]/g, (t) => vals[t] ?? t);
  };
  const tmpl = catchup.source || (catchup.mode === "shift" ? "?utc=${start}&lutc=${timestamp}" : "?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}");
  const replaceTokens = (str) => str.replace(/\$?\{([^{}]+)\}/g, (_, token) => {
    if (token === "start" || token === "utc") return String(s);
    if (token === "end" || token === "utcend") return String(e);
    if (token === "duration") return String(dur);
    if (token === "offset") return String(Math.max(0, nowSec - s));
    if (token === "timestamp" || token === "lutc") return String(nowSec);
    if (token.startsWith("(b)")) return fmtUtc(s, token.slice(3));
    if (token.startsWith("(e)")) return fmtUtc(e, token.slice(3));
    const cut = token.indexOf(":");
    if (cut >= 0) {
      const field = token.slice(0, cut);
      const arg = token.slice(cut + 1);
      if (field === "utc" || field === "start") return fmtUtc(s, arg);
      if (field === "utcend" || field === "end") return fmtUtc(e, arg);
    }
    return "";
  });
  const body = replaceTokens(tmpl);
  if (/^https?:\/\//i.test(body)) return body;
  if (catchup.mode === "flussonic") {
    return baseUrl.replace(/\/(mono|index|playlist)?\.m3u8(\?.*)?$/i, `/timeshift_abs-${s}.m3u8$2`);
  }
  const sep = baseUrl.includes("?") && body.startsWith("?") ? "&" + body.slice(1) : body;
  return baseUrl + sep;
}

function parseLivePlaylist(text, source) {
  const lines = String(text || "").split(/\r?\n/);
  const channelMap = new Map();
  let meta = null;
  let curHeaders = {};
  let headerEpgUrl = "";
  let headerCatchup = {};

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTM3U")) {
      const attrs = parseM3uAttrs(line);
      headerEpgUrl = attrs["x-tvg-url"] || attrs["url-tvg"] || "";
      headerCatchup = {
        mode: attrs["catchup"] || "",
        source: attrs["catchup-source"] || "",
        days: attrs["catchup-days"] || attrs["tvg-rec"] || "",
        correction: attrs["catchup-correction"]
      };
      if (headerEpgUrl && source && !source.epgUrl) source.epgUrl = headerEpgUrl;
      continue;
    }
    if (line.startsWith("#EXTINF")) {
      const attrs = parseM3uAttrs(line);
      const commaIdx = line.lastIndexOf(",");
      const fallbackName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : "";
      const name = (attrs["tvg-name"] || fallbackName || "未命名频道").trim();
      const logo = attrs["tvg-logo"] || "";
      const group = (attrs["group-title"] || "未分组").trim() || "未分组";
      const catchup = parseM3uCatchup(attrs, headerCatchup);
      meta = {
        name,
        logo,
        group,
        tvgId: attrs["tvg-id"] || "",
        epgName: attrs["tvg-name"] || attrs["tvg-id"] || name,
        streamName: attrs["source-name"] || "",
        catchup
      };
      curHeaders = {};
      continue;
    }
    if (line.startsWith("#EXTVLCOPT:")) {
      const opt = line.slice(11);
      const eq = opt.indexOf("=");
      if (eq > 0) {
        const k = opt.slice(0, eq).trim().toLowerCase();
        const v = opt.slice(eq + 1).trim();
        if (k === "http-user-agent") curHeaders["User-Agent"] = v;
        else if (k === "http-referrer" || k === "http-referer") curHeaders["Referer"] = v;
      }
      continue;
    }
    if (line.startsWith("#")) continue;
    const pipe = line.indexOf("|");
    const rawUrl = pipe >= 0 ? line.slice(0, pipe).trim() : line;
    const pipeHeaders = {};
    if (pipe >= 0) {
      for (const pair of line.slice(pipe + 1).split("&")) {
        const eq = pair.indexOf("=");
        if (eq > 0) pipeHeaders[pair.slice(0, eq).trim()] = decodeURIComponent(pair.slice(eq + 1).trim());
      }
    }
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : "";
    if (url && meta) {
      const mergedHeaders = { ...curHeaders, ...pipeHeaders };
      const chKey = `${meta.group}|${meta.tvgId}|${meta.name}`;
      let item = channelMap.get(chKey);
      if (!item) {
        item = {
          key: "live|" + source.id + "|" + chKey,
          title: meta.name,
          poster: meta.logo || buildLiveChannelCoverDataUri(meta.name, source.name),
          year: "",
          typeName: meta.group,
          rating: "",
          overview: "",
          sourceId: source.id,
          sourceName: source.name,
          kind: "live",
          genres: [meta.group],
          isLive: true,
          liveUrl: url,
          liveHeaders: mergedHeaders,
          liveStreams: [],
          epgName: meta.epgName,
          tvgId: meta.tvgId,
          epgUrl: source.epgUrl || headerEpgUrl || "",
          catchupDays: meta.catchup?.days || 0,
          catchup: meta.catchup || null,
          variants: []
        };
        channelMap.set(chKey, item);
      }
      item.liveStreams.push({
        name: meta.streamName || `线路 ${item.liveStreams.length + 1}`,
        url,
        headers: mergedHeaders,
        catchup: meta.catchup || item.catchup
      });
    }
    meta = null;
    curHeaders = {};
  }
  return [...channelMap.values()];
}

function isJsLiveSource(source) {
  if (!isJsSource(source) || source.audio) return false;
  if (source.live === true || source.manifest?.live === true) return true;
  if (source.manifest?.category === "live" || source.manifest?.sourceCategory === "live") return true;
  if (source.meta?.category === "live" || source.meta?.sourceCategory === "live" || source.meta?.type === "live") return true;
  return /央视频|电视直播|直播频道|iptv|电视台|卫视直播|cctv/i.test(`${source.name || ""} ${source.id || ""}`);
}

async function loadLiveCategory(subtype = "全部") {
  const items = [];
  state.liveGroups = new Set();
  const seenKeys = new Set();
  const addChannel = (item, fallbackGroup) => {
    if (!item || !item.title) return;
    if (!item.poster) item.poster = buildLiveChannelCoverDataUri(item.title, item.sourceName || fallbackGroup);
    const dedupKey = `${item.sourceId || ""}|${normalizeTitleKey(item.title)}|${item.typeName || ""}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    const groupName = item.remarks || item.typeName || fallbackGroup;
    if (groupName) state.liveGroups.add(groupName);
    items.push(item);
  };

  const sources = enabledSources();
  await Promise.allSettled(sources.map(async (source) => {
    if (source.kind === "live") {
      try {
        const text = source.playlist || await fetchText(source.url, 15);
        const parsed = parseLivePlaylist(text, source);
        parsed.forEach((item) => addChannel(item, source.name));
      } catch (error) { logStep("live source failed " + source.name + ": " + (error?.message || error)); }
      return;
    }
    if (!isJsLiveSource(source)) return;
    try {
      let defs = [];
      try { defs = await withTimeout(loadSourceFilterDefs(source), 5000, "直播分类超时"); } catch { defs = []; }
      const defaults = {};
      for (const d of defs) defaults[d.name] = d.defaultValue;
      const primary = defs[0];
      const optionGroups = (primary?.options?.length > 1) ? primary.options.slice(0, 3) : null;
      const filterBatches = optionGroups
        ? optionGroups.map((opt) => ({ label: opt.title || source.name, filters: { ...defaults, [primary.name]: opt.value } }))
        : [{ label: source.name, filters: defaults }];

      let loadedCount = 0;
      await Promise.allSettled(filterBatches.map(async (batch) => {
        const data = await withTimeout(jsList(source, { page: 1, filters: batch.filters }), 10000, "直播列表超时");
        for (const raw of data?.items || []) {
          const legacy = jsItemToLegacy(raw, source);
          legacy._isLive = true;
          const norm = normalizeItem(legacy, source);
          norm.isLive = true;
          if (!norm.typeName || norm.typeName === "直播") norm.typeName = batch.label;
          if (!norm.poster) norm.poster = buildLiveChannelCoverDataUri(norm.title, source.name);
          addChannel(norm, batch.label);
          loadedCount += 1;
        }
      }));

      if (!loadedCount && Object.keys(defaults).length) {
        const fallback = await withTimeout(jsList(source, { page: 1 }), 10000, "直播列表超时");
        for (const raw of fallback?.items || []) {
          const legacy = jsItemToLegacy(raw, source);
          legacy._isLive = true;
          const norm = normalizeItem(legacy, source);
          norm.isLive = true;
          if (!norm.poster) norm.poster = buildLiveChannelCoverDataUri(norm.title, source.name);
          addChannel(norm, source.name);
        }
      }
    } catch (error) { logStep("js live failed " + source.name + ": " + (error?.message || error)); }
  }));

  state.liveChannelList = items;
  const filtered = subtype === "全部" ? items : items.filter((item) => item.typeName === subtype || item.remarks === subtype || item.sourceName === subtype);
  return { items: filtered, hasMore: false, total: filtered.length, live: true };
}

function readBrowseFilters() {
  return window.__browseFilters || state.browseFilters || { 形式: "不限", 频道: "不限", 类型: "不限", 地区: "不限", 语言: "不限", 年份: "不限", 排序: "最新" };
}

function filterQuerySuffix() {
  const f = readBrowseFilters();
  const parts = [];
  if (f.类型 && f.类型 !== "不限" && f.类型 !== "全部") parts.push("genre=" + encodeURIComponent(f.类型));
  if (f.形式 && f.形式 !== "不限" && f.形式 !== "全部") parts.push("form=" + encodeURIComponent(f.形式));
  if (f.频道 && f.频道 !== "不限" && f.频道 !== "全部") parts.push("channel=" + encodeURIComponent(f.频道));
  if (f.地区 && f.地区 !== "不限" && f.地区 !== "全部") parts.push("area=" + encodeURIComponent(f.地区));
  if (f.语言 && f.语言 !== "不限" && f.语言 !== "全部") parts.push("lang=" + encodeURIComponent(f.语言));
  if (f.年份 && f.年份 !== "不限" && f.年份 !== "全部") parts.push("year=" + encodeURIComponent(f.年份));
  if (f.排序 && !["最新", "不限", "综合推荐"].includes(f.排序)) {
    parts.push("sort=" + encodeURIComponent(f.排序));
    const order = ["最热", "多源优先"].includes(f.排序) ? "hits" : ["评分", "高分优先"].includes(f.排序) ? "score" : "time";
    parts.push("by=" + order);
  }
  const suffix = parts.length ? "&" + parts.join("&") : "";
  if (suffix) logStep("browse filters -> " + suffix);
  return suffix;
}

/* 客户端二次过滤/排序：JS/WeBox 等源忽略 genre/area/lang/year 参数，服务端过滤后仍需本地收窄 */
const AREA_ALIASES = {
  "中国大陆": ["大陆", "内地", "中国大陆", "中国", "国产", "CN"],
  "中国香港": ["香港", "港", "中国香港", "HK"],
  "中国台湾": ["台湾", "台", "中国台湾", "TW"],
  "美国": ["美国", "美", "US"],
  "日本": ["日本", "日", "JP"],
  "韩国": ["韩国", "韩", "KR"],
  "英国": ["英国", "英", "GB"],
  "法国": ["法国", "法", "FR"]
};
const LANG_ALIASES = {
  "国语": ["国语", "普通话", "mandarin", "zh"],
  "粤语": ["粤语", "cantonese", "yue"],
  "英语": ["英语", "english", "en"],
  "日语": ["日语", "japanese", "ja"],
  "韩语": ["韩语", "korean", "ko"]
};

function normalizeZh(value) {
  return String(value || "").trim().toLowerCase();
}

function itemMatchesArea(item, area) {
  const aliases = AREA_ALIASES[area] || [area];
  const text = [item.area, item.language, ...(item.genres || []), item.typeName, item.overview, item.remarks]
    .filter(Boolean).map(normalizeZh).join(" ");
  if (!text) return false;
  return aliases.some((alias) => normalizeZh(alias) && text.includes(normalizeZh(alias)));
}

function itemMatchesLang(item, lang) {
  const aliases = LANG_ALIASES[lang] || [lang];
  const text = [item.language, item.area, item.overview, item.remarks]
    .filter(Boolean).map(normalizeZh).join(" ");
  if (!text) return false;
  return aliases.some((alias) => normalizeZh(alias) && text.includes(normalizeZh(alias)));
}

function itemMatchesYear(item, year) {
  const itemYear = Number(item.year);
  if (!item.year || !Number.isFinite(itemYear)) return false;
  const range = /^(\d{4})-(\d{4})$/.exec(year);
  if (range) return itemYear >= Number(range[1]) && itemYear <= Number(range[2]);
  if (year === "更早") return itemYear < 2010;
  const exact = Number(year);
  return Number.isFinite(exact) && itemYear === exact;
}

function itemMatchesType(item, type) {
  const names = [...(item.genres || []), item.typeName, item.title, item.overview, item.remarks]
    .filter(Boolean).map((x) => normalizeZh(x));
  const needle = normalizeZh(type);
  if (!needle || !names.length) return false;
  return names.some((name) => name.includes(needle) || needle.includes(name));
}

function sortBrowseItems(items, sort) {
  const list = [...items];
  if (sort === "最热" || sort === "多源优先") {
    list.sort((a, b) =>
      (b.sourceCount || 1) - (a.sourceCount || 1)
      || (b.popularity || 0) - (a.popularity || 0)
      || (Number(b.rating) || 0) - (Number(a.rating) || 0)
    );
  } else if (sort === "评分" || sort === "高分优先") {
    list.sort((a, b) =>
      (Number(b.rating) || 0) - (Number(a.rating) || 0)
      || (b.sourceCount || 1) - (a.sourceCount || 1)
    );
  } else if (sort === "片名") {
    list.sort((a, b) => String(a.title).localeCompare(String(b.title), "zh"));
  } else {
    list.sort((a, b) =>
      (Number(b.year) || 0) - (Number(a.year) || 0)
      || (b.updatedAt || 0) - (a.updatedAt || 0)
      || (b.sourceCount || 1) - (a.sourceCount || 1)
    );
  }
  return list;
}

function itemMatchesStatus(item, status) {
  const remarks = String(item.remarks || "").trim();
  if (!remarks) return false; /* 无状态信息视为不匹配 */
  if (status === "连载中") return /更新|连载|未完结|至\s*\d+\s*集/.test(remarks) && !/全集|已完结/.test(remarks);
  if (status === "已完结") return /完结|全集|全\s*\d+\s*集/.test(remarks);
  return true;
}

function itemMatchesForm(item, form) {
  const text = [item.typeName, ...(item.genres || []), item.title, item.overview, item.remarks, item.sourceName]
    .filter(Boolean).join(" ");
  if (form === "AI") return /\bai\b|ai短剧|ai漫|人工智能|aigc/i.test(text);
  if (form === "沙雕动画") return /沙雕|搞笑动画|熊猫头/.test(text);
  if (form === "动漫") return /动漫|动画|漫剧|国漫|日漫/.test(text);
  if (form === "真人") return !/\bai\b|ai短剧|ai漫|人工智能|aigc|动漫|动画|漫剧|沙雕/i.test(text);
  return true;
}

function itemMatchesChannel(item, channel) {
  const text = [item.typeName, ...(item.genres || []), item.title, item.overview, item.remarks]
    .filter(Boolean).join(" ");
  if (channel === "男频") return /男频|战神|神医|赘婿|逆袭|重生|系统|玄幻|龙王|兵王|修仙|无敌|透视|鉴宝/.test(text);
  if (channel === "女频") return /女频|甜宠|虐恋|闪婚|萌宝|总裁|豪门|古装|宫斗|团宠|替嫁|千金|先婚后爱|霸总/.test(text);
  return true;
}

function categoryMatches(item, category) {
  if (!category || category === "直播") return true;
  if (category === "短剧") {
    if (item.kind === "tmdb") return false;
    const shortHaystack = [item.typeName, ...(item.genres || []), item.remarks, item.sourceName].filter(Boolean).join(" ");
    return /短剧|微剧|爽剧|漫剧/.test(shortHaystack);
  }
  const name = String(item.typeName || "") + " " + (item.genres || []).join(" ");
  const fullText = name + " " + String(item.remarks || "");
  if (!name.trim()) return item.kind !== "tmdb";
  if (category === "动漫") return /动漫|动画|番剧/.test(name);
  if (category === "电影") return !/短剧|微剧|爽剧|动画|动漫/.test(fullText) && /电影|片\b|片$/.test(name);
  if (category === "电视剧") return !/短剧|微剧|爽剧/.test(fullText) && !/动漫|动画/.test(name) && /剧|电视/.test(name);
  if (category === "综艺") return /综艺|真人秀|脱口秀|秀/.test(name);
  return true;
}

function applyBrowseFilters(items) {
  const f = readBrowseFilters();
  const filterActive = ["形式", "频道", "类型", "地区", "语言", "年份", "状态"].some((dim) => f[dim] && f[dim] !== "不限" && f[dim] !== "全部");
  if (!filterActive) return { items, filtered: false };
  const filtered = items.filter((item) => {
    if (f.形式 && f.形式 !== "不限" && f.形式 !== "全部" && !itemMatchesForm(item, f.形式)) return false;
    if (f.频道 && f.频道 !== "不限" && f.频道 !== "全部" && !itemMatchesChannel(item, f.频道)) return false;
    if (f.类型 && f.类型 !== "不限" && f.类型 !== "全部" && !itemMatchesType(item, f.类型)) return false;
    if (f.地区 && f.地区 !== "不限" && f.地区 !== "全部" && !itemMatchesArea(item, f.地区)) return false;
    if (f.语言 && f.语言 !== "不限" && f.语言 !== "全部" && !itemMatchesLang(item, f.语言)) return false;
    if (f.年份 && f.年份 !== "不限" && f.年份 !== "全部" && !itemMatchesYear(item, f.年份)) return false;
    if (f.状态 && f.状态 !== "不限" && f.状态 !== "全部" && !itemMatchesStatus(item, f.状态)) return false;
    return true;
  });
  return { items: filtered, filtered: true };
}

function updateBrowseFilterOptions(items) {
  const areas = new Set(), langs = new Set(), years = new Set(), types = new Set();
  for (const item of items) {
    if (item.area) areas.add(item.area);
    if (item.language) langs.add(item.language);
    if (item.year) years.add(item.year);
    if (item.typeName) types.add(String(item.typeName));
    for (const g of item.genres || []) types.add(String(g));
  }
  const options = {
    类型: types.size ? [...types] : subtypesFor(state.currentCategory),
    地区: [...areas].slice(0, 20),
    语言: [...langs].slice(0, 20),
    年份: [...years].sort((a, b) => b.localeCompare(a)).slice(0, 20),
    排序: ["最新", "最热", "评分"]
  };
  window.__browseFilterOptions = options;
  try { window.dispatchEvent(new CustomEvent("browsefilteroptions", { detail: options })); } catch { }
}

function relaxCategoryFilter(items, category, source) {
  const matched = items.filter((item) => categoryFromTypeName(item.typeName) === category);
  if (matched.length) return matched;
  logStep(`分类“${category}”无匹配类型名，保留 ${source.name} 全部条目`);
  return items;
}

async function categoryItemsFromSource(source, category, subtype, page) {
  if (isJsSource(source)) {
    const resolved = resolveType(source, category, subtype);
    const filters = {};
    if (resolved?.filter_key) filters[resolved.filter_key] = resolved.type_id;
    let data = await withTimeout(jsList(source, { page, filters }), 8000, "列表超时");
    let list = (data.items || []).map((raw) => normalizeItem(jsItemToLegacy(raw, source), source));
    if (!list.length && Object.keys(filters).length) {
      logStep("分类类型过滤为空，已退回全部条目：" + source.name);
      data = await withTimeout(jsList(source, { page }), 8000, "列表超时");
      list = (data.items || []).map((raw) => normalizeItem(jsItemToLegacy(raw, source), source));
    }
    if (!resolved && list.length) {
      if (["短剧", "动漫", "综艺"].includes(category) && !(category === "短剧" && /短剧/.test(source.name || ""))) {
        list = list.filter((it) => categoryMatches(it, category));
      } else {
        list = relaxCategoryFilter(list, category, source);
      }
    } else if (subtype !== "全部" && list.length && !list.some((item) => item.typeName.includes(subtype))) {
      logStep("类型名不匹配，保留该源全部条目：" + source.name);
    }
    return { list, pagecount: data.hasMore ? page + 1 : page, total: list.length };
  }
  const resolved = resolveType(source, category, subtype);
  let query = `ac=videolist&pg=${page}`;
  if (resolved?.type_id !== undefined) query += `&t=${encodeURIComponent(resolved.type_id)}`;
  query += filterQuerySuffix();
  if (source.kind === "tmdb") {
    const tmdbType = category === "电视剧" ? "tv" : category === "电影" ? "movie" : category === "动漫" ? "anime" : "";
    if (tmdbType) query += "&t=" + tmdbType;
  }
  if (source.kind === "tmdb" && subtype && subtype !== "全部") query += "&genre=" + encodeURIComponent(subtype);
  let data = await withTimeout(requestSource(source, query), 8000, "列表超时");
  let list = (data.list || []).map((raw) => normalizeItem(raw, source));
  if (resolved && !list.length) {
    data = await withTimeout(requestSource(source, `ac=videolist&pg=${page}${filterQuerySuffix()}`), 8000, "列表超时");
    list = (data.list || []).map((raw) => normalizeItem(raw, source));
  }
  if (!resolved || (subtype !== "全部" && !list.some((item) => item.typeName.includes(subtype)))) {
    if (category === "短剧" && /短剧/.test(source.name || "")) {
      list = list.map((it) => ({ ...it, typeName: it.typeName || "短剧" }));
    } else {
      list = list.filter((item) => categoryMatches(item, category));
    }
  }
  if (subtype !== "全部") list = list.filter((item) => item.typeName.includes(subtype));
  return { list, pagecount: Number(data.pagecount) || 1, total: Number(data.total) || list.length };
}

async function collectSourcePages(source, category, subtype, startPage, maxPages, minItems) {
  const items = [];
  const seen = new Set();
  let pagecount = startPage - 1;
  let total = 0;
  for (let index = 0; index < maxPages; index += 1) {
    const page = startPage + index;
    const result = await categoryItemsFromSource(source, category, subtype, page);
    pagecount = Math.max(pagecount, Number(result.pagecount) || page);
    total += Number(result.total) || 0;
    for (const item of result.list || []) {
      const id = item.kind === "tmdb" ? item.vodId : item.key;
      if (seen.has(id)) continue;
      seen.add(id);
      items.push(item);
    }
    if (items.length >= minItems) break;
    if (page >= pagecount) break;
  }
  return { list: items, pagecount, total };
}

async function fetchCategoryItems(category, subtype = "全部", page = 1, onPartial = null, options = {}) {
  if (category === "直播") return loadLiveCategory(subtype);
  const sources = enabledSources().filter((s) => !s.audio && !(["短剧", "综艺"].includes(category) && s.kind === "tmdb"));
  const maxPages = Math.max(1, Number(options.pages) || 1);
  const minItems = Math.max(1, Number(options.minItems) || 60);
  const lists = new Array(sources.length);
  let hasMore = false;
  let total = 0;
  let cursor = 0;
  const worker = async () => {
    while (cursor < sources.length) {
      const index = cursor;
      cursor += 1;
      const source = sources[index];
      try {
        const result = await collectSourcePages(source, category, subtype, page, maxPages, minItems);
        lists[index] = result.list;
        total += result.total;
        if (page + maxPages - 1 < result.pagecount) hasMore = true;
        if (onPartial && result.list.length) onPartial(result.list);
      } catch (error) {
        logStep("category source failed " + source.name + ": " + (error?.message || error));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, sources.length) }, worker));
  return { items: mergeItems(lists.filter(Boolean)), hasMore, total, pages: maxPages };
}

function renderFilterChips(category, subtype) {
  const box = $("#typeFilters");
  if (!box) return;
  if (category !== "直播" && box.querySelector(".filter-pill, .filter-sheet")) return;
  const subtypes = category === "直播" ? [...(state.liveGroups || [])] : subtypesFor(category);
  const values = ["全部", ...subtypes];
  box.innerHTML = values.map((name) => `<button class="filter-chip ${name === subtype ? "active" : ""}" data-subtype="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join("");
  $$(".filter-chip", box).forEach((chip) => chip.addEventListener("click", () => {
    state.currentSubtype = chip.dataset.subtype || "全部";
    loadBrowse(true);
  }));
}

function renderBrowseFromMemory() {
  const category = state.currentCategory;
  const grid = $("#grid");
  const raw = Array.isArray(state.browseRawItems) ? state.browseRawItems : [];
  const applied = applyBrowseFilters(raw.filter((it) => categoryMatches(it, category)));
  const sortMode = readBrowseFilters().排序 || "最新";
  const sorted = sortBrowseItems(applied.items, sortMode).filter((it) => !itemIsBlocked(it));
  grid.innerHTML = "";
  state.browseKeys.clear();
  for (const item of sorted) state.browseKeys.add(itemMergeIdentity(item));
  if (sorted.length) renderCards(grid, sorted);
  else if (applied.filtered) grid.innerHTML = `<div class="empty"><b>当前条件下没有内容</b>放宽类型、地区或年份试试</div>`;
  else grid.innerHTML = `<div class="empty"><b>这个分类暂时没有内容</b>可能片源不支持分类，换一个分类或检查播放源</div>`;
  $("#resultCount").textContent = state.browseKeys.size ? `${state.browseKeys.size} 部` : "0 部";
  return sorted.length;
}

async function loadBrowse(reset = false, force = false) {
  if (!reset && state.browseLoading) return;
  state.browseLoading = true;
  const token = ++state.browseToken;
  const category = state.currentCategory;
  state.browseRawCategory = category;
  $("#pageTitle").textContent = category;
  $("#pageSubtitle").textContent = "汇总所有已启用播放源";
  $("#resultCount").textContent = "";
  if (category === "直播") renderFilterChips(category, state.currentSubtype);
  else $("#typeFilters").innerHTML = "";
  const grid = $("#grid");
  $("#more").classList.add("hidden");

  let hadCache = false;
  if (reset && !force && category !== "直播") {
    const mem = categoryMemoryCache.get(category);
    const snap = (!mem && readCategorySnapshot(category)) || null;
    const cached = mem || snap;
    if (cached && Array.isArray(cached.items) && cached.items.length) {
      hadCache = true;
      state.browsePage = cached.page || 3;
      state.browseRawItems = cached.items;
      state.browseHasMore = cached.hasMore !== false;
      renderBrowseFromMemory();
      $("#more").classList.toggle("hidden", !state.browseHasMore);
      if (Date.now() - (cached.ts || 0) < 300000) {
        state.browseLoading = false;
        return;
      }
    }
  }

  if (reset) {
    state.browsePage = 0;
    state.browseKeys.clear();
    if (!hadCache) {
      state.browseRawItems = [];
      grid.innerHTML = '<div class="loading">正在汇总播放源…</div>';
    }
  }
  state.browsePage += 1;
  const page = state.browsePage;
  const pageSpan = reset ? 3 : 1;
  try {
    let rendered = 0;
    const onPartial = (list) => {
      if (token !== state.browseToken || hadCache) return;
      const filteredList = applyBrowseFilters(list.filter((it) => categoryMatches(it, state.currentCategory))).items;
      const fresh = [];
      for (const item of filteredList) {
        if (itemIsBlocked(item)) continue;
        const id = itemMergeIdentity(item);
        if (state.browseKeys.has(id)) continue;
        state.browseKeys.add(id);
        fresh.push(item);
      }
      if (!fresh.length) return;
      if (!rendered) grid.innerHTML = "";
      rendered += fresh.length;
      renderCards(grid, fresh);
      $("#resultCount").textContent = `${state.browseKeys.size} 部`;
    };
    const result = await fetchCategoryItems(category, state.currentSubtype, page, onPartial, { pages: pageSpan });
    if (token !== state.browseToken) return;
    state.browsePage = page + pageSpan - 1;
    const categoryCleanItems = result.items.filter((it) => categoryMatches(it, category));
    state.browseRawItems = reset ? categoryCleanItems : mergeItems([state.browseRawItems || [], categoryCleanItems]);
    if (category !== "直播" && state.browseRawItems.length) {
      categoryMemoryCache.set(category, { ts: Date.now(), items: state.browseRawItems, page: state.browsePage, hasMore: result.hasMore });
      writeCategorySnapshot(category, state.browseRawItems);
    }
    const applied = applyBrowseFilters(result.items.filter((it) => categoryMatches(it, state.currentCategory)));
    const sortMode = readBrowseFilters().排序 || "最新";
    const sorted = sortBrowseItems(applied.items, sortMode).filter((it) => !itemIsBlocked(it));
    if (applied.filtered) logStep(`客户端筛选：${result.items.length} -> ${applied.items.length} 条，排序=${sortMode}`);
    if (category === "直播") renderFilterChips(category, state.currentSubtype);

    if (reset) {
      grid.innerHTML = "";
      state.browseKeys.clear();
      for (const item of sorted) state.browseKeys.add(itemMergeIdentity(item));
      if (sorted.length) {
        renderCards(grid, sorted);
      } else if (category === "直播") {
        grid.innerHTML = `<div class="empty"><b>还没有直播源</b>去设置里导入 M3U 或直播脚本</div>`;
      } else if (applied.filtered) {
        grid.innerHTML = `<div class="empty"><b>当前条件下没有内容</b>放宽地区、语言或年份试试</div>`;
        $("#resultCount").textContent = "0 部";
      } else {
        grid.innerHTML = `<div class="empty"><b>这个分类暂时没有内容</b>可能片源不支持分类，换一个分类或检查播放源</div>`;
      }
    } else {
      const fresh = [];
      for (const item of sorted) {
        const id = itemMergeIdentity(item);
        if (state.browseKeys.has(id)) continue;
        state.browseKeys.add(id);
        fresh.push(item);
      }
      if (fresh.length) renderCards(grid, fresh);
    }
    state.browseHasMore = result.hasMore;
    $("#more").classList.toggle("hidden", !state.browseHasMore);
    $("#resultCount").textContent = state.browseKeys.size ? `${state.browseKeys.size} 部` : "";
  } catch (error) {
    if (token !== state.browseToken) return;
    logStep("loadBrowse failed: " + (error?.message || error));
    if (reset && !hadCache) grid.innerHTML = `<div class="empty"><b>分类加载失败</b>${escapeHtml(error?.message || "检查播放源")}</div>`;
    if (!hadCache) notice("分类加载失败：" + (error?.message || error), true);
  } finally {
    if (token === state.browseToken) state.browseLoading = false;
  }
}

/* ---------------- search ---------------- */

async function searchSource(source, keyword) {
  if (isJsSource(source)) {
    const data = await jsSearch(source, keyword);
    return (data.items || []).map((raw) => normalizeItem(jsItemToLegacy(raw, source), source));
  }
  const data = await requestSource(source, "ac=videolist&wd=" + encodeURIComponent(keyword) + "&pg=1");
  return (data.list || []).map((raw) => normalizeItem(raw, source));
}

/* ---------------- search scope / local filters ---------------- */

const SEARCH_PLACEHOLDERS = {
  global: "搜索电影、电视剧、综艺…",
  history: "搜索观看记录",
  favorites: "搜索收藏",
  settings: ""
};

function searchScopeFor(view) {
  if (view === "history") return "history";
  if (view === "favorites") return "favorites";
  if (view === "settings") return "settings";
  return "global";
}

function updateSearchScope() {
  const scope = searchScopeFor(state.currentView);
  const form = $("#searchForm");
  const input = $("#q");
  form.classList.toggle("scoped-local", scope === "history" || scope === "favorites");
  form.classList.toggle("hidden", scope === "settings");
  input.placeholder = SEARCH_PLACEHOLDERS[scope] || SEARCH_PLACEHOLDERS.global;
  if (state.currentView === "search") input.value = state.searchKeyword || "";
}

function clearLocalFilter() {
  state.localFilter = "";
  const input = $("#q");
  if (input && state.currentView !== "search") input.value = state.localFilter;
}

function recordMatchesFilter(record, filter) {
  if (!filter) return true;
  const text = filter.toLowerCase();
  const haystack = [
    record.title,
    record.sourceName,
    ...(Array.isArray(record.variants) ? record.variants.map((variant) => variant.sourceName) : []),
    record.typeName,
    record.year
  ].filter(Boolean).map(String);
  return haystack.some((value) => value.toLowerCase().includes(text));
}

function favoriteMatchesFilter(item, filter) {
  if (!filter) return true;
  const text = filter.toLowerCase();
  const haystack = [
    item.title,
    item.typeName,
    item.year,
    ...(Array.isArray(item.variants) ? item.variants.map((variant) => variant.sourceName) : [])
  ].filter(Boolean).map(String);
  return haystack.some((value) => value.toLowerCase().includes(text));
}

function sourceMatchesFilter(source, filter) {
  if (!filter) return true;
  const text = filter.toLowerCase();
  const kind = normalizeSourceKind(source.kind).toUpperCase();
  return [source.name, sourceSubtitle(source), kind, source.meta?.title || ""]
    .filter(Boolean).some((value) => String(value).toLowerCase().includes(text));
}

function applyLocalFilterSubmit() {
  const input = $("#q");
  const filter = String(input.value || "").trim();
  state.localFilter = filter;
  if (state.currentView === "history") renderHistory();
  else if (state.currentView === "favorites") renderFavorites();
}

const searchMemoryCache = new Map();

function scoreSearchRelevance(item, query) {
  const qLower = String(query || "").trim().toLowerCase();
  if (!qLower) return 0;
  const qNorm = normalizeTitleKey(qLower);
  const tLower = String(item?.title || "").toLowerCase();
  const tNorm = normalizeTitleKey(tLower);
  const metaLower = `${item?.overview || ""} ${item?.remarks || ""}`.toLowerCase();
  const tokens = qLower.split(/\s+/).filter(Boolean);

  if ((qNorm && tNorm === qNorm) || tLower === qLower) return 100;
  if ((qNorm && tNorm.startsWith(qNorm)) || tLower.startsWith(qLower)) return 85;
  if ((qNorm && tNorm.includes(qNorm)) || tLower.includes(qLower)) return 70;
  if (tokens.length > 1 && tokens.every((tk) => tLower.includes(tk))) return 60;

  if (qNorm.length >= 2 && tNorm) {
    const qChars = [...new Set([...qNorm])];
    let matched = 0;
    for (const ch of qChars) {
      if (tNorm.includes(ch)) matched += 1;
    }
    if (matched >= 2 && matched / qChars.length >= 0.75) return 45;
  }

  if (metaLower.includes(qLower)) return 12;
  return 0;
}

function filterAndRankSearchResults(items, query) {
  const scored = (items || []).map((item) => ({
    item,
    score: scoreSearchRelevance(item, query)
  }));
  const strongCount = scored.filter((x) => !x.item.audio && x.score >= 45).length;
  const filtered = scored.filter(({ item, score }) => {
    if (score === 0) return false;
    if (item.audio) return score >= 45;
    if (score >= 45) return true;
    return strongCount < 5 && score >= 12;
  });

  const mediaRank = (item) => (item.audio ? 1 : item.isLive ? 2 : 3);
  filtered.sort((a, b) => {
    const aTier = a.score >= 45 ? 1 : 0;
    const bTier = b.score >= 45 ? 1 : 0;
    if (aTier !== bTier) return bTier - aTier;
    const aMedia = mediaRank(a.item);
    const bMedia = mediaRank(b.item);
    if (aMedia !== bMedia) return bMedia - aMedia;
    if (a.score !== b.score) return b.score - a.score;
    const aSources = Number(a.item.sourceCount || a.item.variants?.length || 1);
    const bSources = Number(b.item.sourceCount || b.item.variants?.length || 1);
    if (aSources !== bSources) return bSources - aSources;
    const aYear = parseInt(a.item.year, 10) || 0;
    const bYear = parseInt(b.item.year, 10) || 0;
    return bYear - aYear;
  });

  return filtered.map((x) => x.item);
}

async function runSearch(keyword) {
  const text = String(keyword || "").trim();
  if (!text) { setView("home"); return; }
  if (state.currentCategory === "直播" && state.currentView === "category") {
    state.searchKeyword = text;
    state.currentView = "search";
    document.body.dataset.view = "search";
    setActiveNav("");
    showPage("browse");
    updateSearchScope();
    try { window.dispatchEvent(new CustomEvent("meihao:view-change", { detail: { view: "search", category: state.currentCategory } })); } catch { }
    $("#pageTitle").textContent = "直播搜索";
    $("#pageSubtitle").textContent = text;
    $("#typeFilters").innerHTML = "";
    $("#more").classList.add("hidden");
    const grid = $("#grid");
    grid.innerHTML = '<div class="loading">正在搜索直播频道</div>';
    const result = await loadLiveCategory("全部");
    const matches = result.items.filter((item) => item.title.toLowerCase().includes(text.toLowerCase()));
    grid.innerHTML = "";
    if (!matches.length) grid.innerHTML = `<div class="empty"><b>没有找到频道</b>换个频道名试试</div>`;
    else renderCards(grid, matches.slice(0, 60));
    $("#resultCount").textContent = matches.length ? matches.length + " 个频道" : "";
    return;
  }
  const token = (state.searchToken = (state.searchToken || 0) + 1);
  state.searchKeyword = text;
  state.currentView = "search";
  document.body.dataset.view = "search";
  setActiveNav("");
  showPage("browse");
  updateSearchScope();
  try { window.dispatchEvent(new CustomEvent("meihao:view-change", { detail: { view: "search", category: state.currentCategory } })); } catch { }
  $("#pageTitle").textContent = "搜索结果";
  $("#pageSubtitle").textContent = text;
  $("#typeFilters").innerHTML = "";
  $("#resultCount").textContent = "";
  $("#more").classList.add("hidden");
  const grid = $("#grid");

  const cacheHit = searchMemoryCache.get(text);
  if (cacheHit && Date.now() - cacheHit.ts < 180000) {
    const cachedRanked = filterAndRankSearchResults(cacheHit.items, text);
    grid.innerHTML = "";
    if (cachedRanked.length) renderCards(grid, cachedRanked);
    else grid.innerHTML = `<div class="empty"><b>没有找到“${escapeHtml(text)}”</b>换一个关键词，或添加更多播放源</div>`;
    $("#resultCount").textContent = `${cachedRanked.length} 个结果（已缓存）`;
    try { window.dispatchEvent(new CustomEvent("meihao:search-rendered", { detail: { query: text, count: cachedRanked.length, final: true } })); } catch { }
    return;
  }

  const sources = enabledSources();
  if (!sources.length) { grid.innerHTML = '<div class="empty"><b>还没有播放源</b>先在设置里添加播放源</div>'; return; }

  grid.innerHTML = `<div class="loading">正在并发搜索 ${sources.length} 个播放源…</div>`;
  const lists = [];
  let done = 0;
  let lastPaint = 0;
  let pendingPaint = null;

  const paintIncremental = (final = false) => {
    if (token !== state.searchToken) return;
    const merged = mergeItems(lists);
    const ranked = filterAndRankSearchResults(merged, text);
    if (ranked.length) {
      grid.innerHTML = "";
      renderCards(grid, ranked);
    } else if (final) {
      grid.innerHTML = `<div class="empty"><b>没有找到“${escapeHtml(text)}”</b>换一个关键词，或添加更多播放源</div>`;
    }
    $("#resultCount").textContent = final
      ? `${ranked.length} 个结果`
      : `已搜索 ${done}/${sources.length} 源 · ${ranked.length} 个结果`;
    try { window.dispatchEvent(new CustomEvent("meihao:search-rendered", { detail: { query: text, count: ranked.length, final } })); } catch { }
    if (final) {
      searchMemoryCache.set(text, { ts: Date.now(), items: ranked });
      if (searchMemoryCache.size > 20) searchMemoryCache.delete(searchMemoryCache.keys().next().value);
    }
  };

  await Promise.allSettled(sources.map(async (source) => {
    try {
      const list = await withTimeout(searchSource(source, text), 7000, "搜索超时");
      if (Array.isArray(list) && list.length) lists.push(list);
    } catch (err) {
      logStep("search " + source.name + " failed: " + (err?.message || err));
    } finally {
      done += 1;
      if (token !== state.searchToken) return;
      const now = Date.now();
      if (now - lastPaint > 150) {
        lastPaint = now;
        paintIncremental(false);
      } else if (!pendingPaint) {
        pendingPaint = setTimeout(() => {
          pendingPaint = null;
          lastPaint = Date.now();
          paintIncremental(false);
        }, 160);
      }
    }
  }));
  if (pendingPaint) { clearTimeout(pendingPaint); pendingPaint = null; }
  paintIncremental(true);
}

/* ---------------- favorites / history ---------------- */

function favoriteKey(item) {
  return item.key || (item.title + "|" + (item.year || ""));
}

function isFavorite(item) {
  const items = readJson(STORE.favorites, []);
  return items.some((x) => favoriteKey(x) === favoriteKey(item));
}

function toggleFavorite(item) {
  let items = readJson(STORE.favorites, []);
  const key = favoriteKey(item);
  const exists = items.some((x) => favoriteKey(x) === key);
  if (exists) items = items.filter((x) => favoriteKey(x) !== key);
  else items.unshift({ ...item, variants: item.variants || [] });
  writeJson(STORE.favorites, items.slice(0, 300));
  notice(exists ? "已取消收藏" : "已加入收藏", false, 1800);
}

function renderFavorites() {
  const all = readJson(STORE.favorites, []);
  const filter = state.localFilter || "";
  const items = filter ? all.filter((item) => favoriteMatchesFilter(item, filter)) : all;
  prepareBatchUi(true);
  $("#pageTitle").textContent = "我的收藏";
  $("#pageSubtitle").textContent = filter ? `筛选“${filter}” · ${items.length}/${all.length} 部` : "保存在这台电脑";
  $("#typeFilters").innerHTML = "";
  $("#resultCount").textContent = items.length ? `${items.length} 部` : "";
  $("#more").classList.add("hidden");
  const grid = $("#grid");
  grid.innerHTML = "";
  state.batchKeys = items.map(favoriteKey);
  if (!all.length) {
    prepareBatchUi(false);
    grid.innerHTML = `<div class="empty"><b>收藏夹还是空的</b>在影片卡片或详情页点收藏，之后就能从这里快速找到</div>`;
    return;
  }
  if (!items.length) {
    grid.innerHTML = `<div class="empty"><b>没有匹配“${escapeHtml(filter)}”的收藏</b>换一个关键词，或清空筛选恢复全部</div>`;
    return;
  }
  if (state.batchMode) {
    for (const item of items) {
      const el = cardElement(item, false, () => openDetail(item));
      decorateBatchCard(el, favoriteKey(item), item, renderFavorites);
      grid.appendChild(el);
    }
  } else {
    renderCards(grid, items);
  }
}

function readHistory() { return readJson(STORE.history, []); }

function historyLogicKey(record) {
  const title = String(record.title || "").trim();
  const year = String(record.year || "").trim();
  return year ? title + "|" + year : title;
}

function currentPlaybackClock() {
  if (document.body.classList.contains("mpv-mode") && window.__meihaoMpvClock?.active) {
    return {
      position: Number(window.__meihaoMpvClock.position) || 0,
      duration: Number(window.__meihaoMpvClock.duration) || 0
    };
  }
  const video = $("#video");
  const offset = state.play?.seekOffset || 0;
  const rawCur = Number.isFinite(video?.currentTime) ? video.currentTime : 0;
  const rawDur = Number.isFinite(video?.duration) ? video.duration : 0;
  const vDur = state.play?.virtualDuration || 0;
  const duration = (vDur > 0 && (rawDur <= 0 || rawDur < vDur - 2)) ? vDur : rawDur;
  return {
    position: Math.max(0, offset + rawCur),
    duration: Math.max(0, duration)
  };
}

function historyRecord() {
  if (!state.play || !state.detail) return null;
  const candidate = state.detail.candidates[state.detail.candidateIndex];
  if (!candidate) return null;
  const item = state.detail.item;
  const isLive = !!(
    item.isLive
    || candidate.detail?._isLive
    || candidate.source?.kind === "live"
    || candidate.source?.meta?.sourceCategory === "live"
    || candidate.source?.manifest?.category === "live"
  );
  const clock = isLive ? { position: 0, duration: 0 } : currentPlaybackClock();
  const candidates = (state.detail.candidates || []).map((entry) => ({
    sourceId: entry.source.id,
    sourceName: entry.source.name,
    vodId: entry.detail.vod_id,
    kind: entry.source.kind
  }));
  return {
    key: favoriteKey(item),
    title: item.title,
    year: item.year,
    poster: item.poster,
    typeName: item.typeName,
    isLive,
    epgName: item.epgName || candidate.detail?._epgName || "",
    catchupDays: Number(item.catchupDays || candidate.detail?._catchupDays || 0),
    variants: item.variants,
    sourceId: candidate.source.id,
    sourceName: candidate.source.name,
    vodId: candidate.detail.vod_id,
    candidateKey: candidate.source.id + ":" + candidate.detail.vod_id,
    candidates,
    lineIndex: state.play.lineIndex,
    episodeIndex: state.play.episodeIndex,
    episodeName: candidate.lines[state.play.lineIndex]?.episodes[state.play.episodeIndex]?.name || "",
    position: clock.position,
    duration: clock.duration,
    updatedAt: Date.now()
  };
}

function saveHistory() {
  const record = historyRecord();
  if (!record || !Number.isFinite(record.position)) return;
  const all = readHistory();
  const logicKey = historyLogicKey(record);
  const prev = all.find((entry) => historyLogicKey(entry) === logicKey);
  if (!record.isLive && record.position <= 0 && prev && !isHistoryRecordLive(prev)
    && Number(prev.episodeIndex) === Number(record.episodeIndex) && Number(prev.position) > 0) {
    record.position = Number(prev.position) || 0;
    record.duration = Number(prev.duration) || record.duration;
  }
  const items = all.filter((entry) => historyLogicKey(entry) !== logicKey);
  items.unshift(record);
  writeJson(STORE.history, items.slice(0, MAX_HISTORY));
}

function historyCandidates(record) {
  if (Array.isArray(record.candidates) && record.candidates.length) return record.candidates;
  return (record.variants || []).map((variant) => ({
    sourceId: variant.sourceId,
    sourceName: variant.sourceName,
    vodId: variant.vodId,
    kind: variant.kind
  }));
}

function migrateHistoryRecords() {
  const items = readHistory();
  if (!Array.isArray(items) || !items.length) return;
  const merged = new Map();
  for (const entry of items) {
    const logicKey = historyLogicKey(entry);
    const existing = merged.get(logicKey);
    if (!existing) { merged.set(logicKey, { ...entry, variants: entry.variants || [] }); continue; }
    const sourceCandidates = [...historyCandidates(existing)];
    for (const candidate of historyCandidates(entry)) {
      if (!sourceCandidates.some((item) => item.sourceId === candidate.sourceId && item.vodId === candidate.vodId)) {
        sourceCandidates.push(candidate);
      }
    }
    const variants = [...(existing.variants || [])];
    for (const variant of (entry.variants || [])) {
      if (!variants.some((item) => item.sourceId === variant.sourceId && item.vodId === variant.vodId)) variants.push(variant);
    }
    const progressOf = (record) => (Number(record.position) || 0) / (Number(record.duration) || 1);
    const winner = (Number(entry.updatedAt) || 0) > (Number(existing.updatedAt) || 0)
      || (Math.abs(progressOf(entry) - progressOf(existing)) < 1e-9 && progressOf(entry) > progressOf(existing))
      ? entry : existing;
    merged.set(logicKey, {
      ...winner,
      candidates: sourceCandidates,
      variants
    });
  }
  const result = [...merged.values()];
  if (result.length === items.length) return;
  writeJson(STORE.history, result.slice(0, MAX_HISTORY));
}

function batchKeyForRecord(record) {
  return record.candidateKey || record.key || (record.title + "|" + (record.year || ""));
}

function hideBatchUi() {
  state.batchMode = false;
  state.selectedKeys.clear();
  document.body.classList.remove("batch-mode");
  $("#batchToggle")?.classList.add("hidden");
  $("#batchBar")?.classList.add("hidden");
}

function prepareBatchUi(isLibrary) {
  if (!isLibrary) { hideBatchUi(); return; }
  $("#batchToggle").classList.remove("hidden");
  $("#batchToggle").textContent = state.batchMode ? "取消" : "批量管理";
  $("#batchBar").classList.toggle("hidden", !state.batchMode);
  document.body.classList.toggle("batch-mode", state.batchMode);
  $("#batchCount").textContent = `已选 ${state.selectedKeys.size} 项`;
  $("#batchDelete").disabled = state.selectedKeys.size === 0;
}

function decorateBatchCard(el, key, item, rerender) {
  const selected = state.selectedKeys.has(key);
  el.classList.toggle("selected", selected);
  const wrap = $(".poster-wrap", el);
  if (wrap && !$(".select-box", wrap)) {
    const box = document.createElement("span");
    box.className = "select-box";
    wrap.appendChild(box);
  }
  el.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (state.selectedKeys.has(key)) state.selectedKeys.delete(key);
    else state.selectedKeys.add(key);
    rerender();
  }, true);
  el.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    if (state.selectedKeys.has(key)) state.selectedKeys.delete(key);
    else state.selectedKeys.add(key);
    rerender();
  }, true);
}

async function batchDeleteSelected() {
  const count = state.selectedKeys.size;
  if (!count) return;
  if (!(await confirmDialog("删除选中", `删除选中的 ${count} 项？`, "删除"))) return;
  if (state.currentView === "history") {
    const selectedLogicKeys = new Set(readHistory()
      .filter((record) => state.selectedKeys.has(batchKeyForRecord(record)))
      .map(historyLogicKey));
    const records = readHistory().filter((record) => !selectedLogicKeys.has(historyLogicKey(record)));
    writeJson(STORE.history, records);
    state.selectedKeys.clear();
    renderHistory();
  } else if (state.currentView === "favorites") {
    const favorites = readJson(STORE.favorites, []).filter((item) => !state.selectedKeys.has(favoriteKey(item)));
    writeJson(STORE.favorites, favorites);
    state.selectedKeys.clear();
    renderFavorites();
  }
  notice(`已删除 ${count} 项`, false, 1800);
}

function renderHistory() {
  const all = readHistory();
  const filter = state.localFilter || "";
  const items = filter ? all.filter((record) => recordMatchesFilter(record, filter)) : all;
  prepareBatchUi(true);
  $("#pageTitle").textContent = "观看记录";
  $("#pageSubtitle").textContent = filter ? `筛选“${filter}” · ${items.length}/${all.length} 条` : "继续上次看到的位置";
  $("#typeFilters").innerHTML = "";
  $("#resultCount").textContent = items.length ? `${items.length} 条` : "";
  $("#more").classList.add("hidden");
  const grid = $("#grid");
  grid.innerHTML = "";
  state.batchKeys = items.map(batchKeyForRecord);
  if (!all.length) {
    prepareBatchUi(false);
    grid.innerHTML = `<div class="empty"><b>还没有观看记录</b>播放过的影片会自动出现在这里，并记住进度</div>`;
    return;
  }
  if (!items.length) {
    grid.innerHTML = `<div class="empty"><b>没有匹配“${escapeHtml(filter)}”的观看记录</b>换一个关键词，或清空筛选恢复全部</div>`;
    return;
  }
  for (const record of items) {
    const live = isHistoryRecordLive(record);
    const item = itemFromHistory(record);
    const el = cardElement(item, false, () => openDetail(item, record));
    if (state.batchMode) decorateBatchCard(el, batchKeyForRecord(record), item, renderHistory);
    const subEl = $(".item-sub", el);
    if (live) {
      if (subEl) {
        const label = record.typeName && record.typeName !== "直播" ? `${record.typeName} · 直播频道` : "直播频道";
        subEl.textContent = label;
      }
    } else {
      const progress = historyProgressPercent(record);
      const epName = String(record.episodeName || "").trim();
      const showEp = epName && !/^(播放|正片|HD|高清|HD中字|1080P|720P|4K|蓝光|标清|抢先版|TC|TS)$/i.test(epName);
      if (subEl) {
        const prefix = showEp ? epName : (record.year || "");
        const progText = record.position > 0 && record.duration > 0
          ? `已看 ${progress}% · ${formatTime(record.position)}`
          : (record.position > 0 ? `已看 ${formatTime(record.position)}` : "已看 0%");
        subEl.textContent = [prefix, progText].filter(Boolean).join(" · ");
      }
      const bar = document.createElement("div");
      bar.className = "progress-line";
      bar.innerHTML = `<span style="width:${progress}%"></span>`;
      el.appendChild(bar);
    }
    grid.appendChild(el);
  }
}

/* ---------------- detail ---------------- */

function parseLines(detail) {
  const froms = String(detail.vod_play_from || "").split("$$$");
  const groups = String(detail.vod_play_url || "").split("$$$");
  const lines = [];
  groups.forEach((group, index) => {
    const episodes = [];
    for (const part of String(group || "").split("#")) {
      if (!part) continue;
      const split = part.indexOf("$");
      let name = split >= 0 ? part.slice(0, split) : "播放";
      let url = split >= 0 ? part.slice(split + 1) : part;
      if (url.startsWith("//")) url = "https:" + url;
      if (!/^https?:\/\//i.test(url)) continue;
      episodes.push({ name: stripHtml(name) || `第${episodes.length + 1}集`, url });
    }
    if (episodes.length) lines.push({ name: stripHtml(froms[index]) || `线路 ${index + 1}`, episodes });
  });
  return lines;
}

function lineScore(lines) {
  let score = 0;
  for (const line of lines) {
    const hls = line.episodes.filter((ep) => /\.m3u8(\?|$)/i.test(ep.url)).length;
    score += 20 + line.episodes.length + hls * 6;
  }
  return score;
}

async function probeStreamUrl(url, timeout = 5, extraHeaders = null) {
  if (!url) return { ok: false, ms: 0, reason: "没有播放地址" };
  const isHls = /\.m3u8(\?|$)/i.test(url);
  const started = performance.now();
  const headers = {
    "User-Agent": UA,
    "Accept": "*/*",
    ...(extraHeaders && typeof extraHeaders === "object" ? extraHeaders : {})
  };
  const attempt = async (method, limit) => {
    const raw = await window.__nativeAsync(JSON.stringify({
      method: "request",
      params: {
        url,
        method,
        headers: { ...headers, ...(limit ? { "Range": "bytes=0-8192" } : {}) },
        proxy: "global",
        timeout,
        ...(limit ? { maxBytes: limit } : {})
      }
    }));
    const response = JSON.parse(raw);
    const status = Number(response.statusCode) || 0;
    const body = String(response.data || "").trim();
    const looksHls = !isHls || method === "HEAD" || body.startsWith("#EXTM3U") || body.includes("#EXT-X-") || status === 206;
    return { status, ok: status >= 200 && status < 400 && looksHls };
  };
  try {
    let result = await attempt(isHls ? "GET" : "HEAD", isHls ? 8192 : 0);
    if (!result.ok && !isHls) result = await attempt("GET", 8192);
    return {
      ok: result.ok,
      ms: Math.round(performance.now() - started),
      status: result.status,
      reason: result.ok ? "" : result.status ? "HTTP " + result.status : "没有响应"
    };
  } catch (error) {
    return { ok: false, ms: Math.round(performance.now() - started), reason: "连接超时" };
  }
}

async function candidateFromDetail(source, vodId, timeout = 9) {
  const started = performance.now();
  const data = await requestSource(source, "ac=detail&ids=" + encodeURIComponent(vodId), timeout);
  const detail = (data.list || [])[0];
  if (!detail) throw new Error("详情为空");
  const lines = parseLines(detail);
  const firstUrl = lines[0]?.episodes[0]?.url;
  const stream = firstUrl ? await probeStreamUrl(firstUrl, 5) : { ok: false, ms: 0, reason: "没有播放地址" };
  return { source, detail, lines, score: lineScore(lines), elapsed: Math.round(performance.now() - started), stream };
}

function sortCandidates(candidates) {
  for (const candidate of candidates) candidate.health = state.health.get(candidate.source.id);
  return candidates.sort((a, b) => {
    const aReachable = a.stream?.ok === true ? 0 : 1;
    const bReachable = b.stream?.ok === true ? 0 : 1;
    if (aReachable !== bReachable) return aReachable - bReachable;
    const aSpeed = Math.min(a.stream?.ok ? a.stream.ms : (a.elapsed || 9999), 9999);
    const bSpeed = Math.min(b.stream?.ok ? b.stream.ms : (b.elapsed || 9999), 9999);
    if (Math.abs(aSpeed - bSpeed) > 500) return aSpeed - bSpeed;
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > 8) return scoreDiff;
    return aSpeed - bSpeed;
  });
}

async function collectKnownCandidates(item) {
  const variants = Array.isArray(item.variants) && item.variants.length
    ? item.variants
    : [{ sourceId: item.sourceId, sourceName: item.sourceName, vodId: item.vodId }];
  const tasks = [];
  for (const variant of variants) {
    const source = findSource(variant.sourceId);
    if (!source || !source.enabled || !variant.vodId || source.kind === "tmdb") continue;
    const task = isJsSource(source)
      ? jsCandidateFromDetail(source, variant.vodId, 30)
      : candidateFromDetail(source, variant.vodId, 8);
    tasks.push(task.catch((error) => {
      logStep("detail variant failed " + source.name + ": " + (error?.message || error));
      return null;
    }));
  }
  const settled = await Promise.allSettled(tasks);
  return sortCandidates(settled.map((r) => r.status === "fulfilled" ? r.value : null).filter((x) => x && x.lines.length));
}

function extractSequelNumber(title) {
  const cleaned = String(title || "")
    .replace(/[\[\(（【][^\]\)）】]*[\]\)）】]/g, " ")
    .replace(/\b(19|20)\d{2}\b/g, " ")
    .replace(/\b(4k|8k|1080p|720p|2160p|3d|2d)\b/gi, " ")
    .trim();
  const zhNum = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
  const mZh = cleaned.match(/第\s*([一二三四五六七八九十]|\d{1,2})\s*[部季集]/);
  if (mZh) return zhNum[mZh[1]] || Number(mZh[1]) || null;
  const mNum = cleaned.match(/(?:^|[^\d])([1-9]\d?)(?=\s*[:：\-—]|\s*$)/);
  if (mNum) return Number(mNum[1]);
  const roman = { "Ⅰ": 1, "Ⅱ": 2, "Ⅲ": 3, "Ⅳ": 4, "Ⅴ": 5, "Ⅵ": 6, "I": 1, "II": 2, "III": 3, "IV": 4, "V": 5, "VI": 6 };
  const mRom = cleaned.match(/\b(II|III|IV|VI|V)\b(?=\s*[:：\-—]|\s*$)|([ⅡⅢⅣⅤⅥ])(?=\s*[:：\-—]|\s*$)/);
  if (mRom) return roman[mRom[1] || mRom[2]] || null;
  return null;
}

function pickBestCandidateMatch(rawList, targetTitle, targetYear = "", isJs = false) {
  const targetNorm = normalizeTitleKey(targetTitle);
  const targetSeq = extractSequelNumber(targetTitle);
  const tYearMatch = String(targetYear || "").match(/\b(19|20)\d{2}\b/);
  const tYear = tYearMatch ? Number(tYearMatch[0]) : 0;
  if (!targetNorm || !Array.isArray(rawList) || !rawList.length) return null;
  let best = null;
  let bestScore = 0;
  for (const raw of rawList) {
    const rawTitle = stripHtml(isJs ? raw?.title : raw?.vod_name);
    const candNorm = normalizeTitleKey(rawTitle);
    if (!candNorm) continue;
    const candSeq = extractSequelNumber(rawTitle);
    if (targetSeq !== null && candSeq !== targetSeq) continue;
    if (targetSeq === null && candSeq !== null && candSeq > 1) continue;
    const cYearMatch = String(isJs ? (raw?.year || "") : (raw?.vod_year || "")).match(/\b(19|20)\d{2}\b/);
    const cYear = cYearMatch ? Number(cYearMatch[0]) : 0;
    if (tYear && cYear && Math.abs(tYear - cYear) > 2) continue;

    let score = 0;
    if (candNorm === targetNorm) score = 100;
    else if (candNorm.startsWith(targetNorm) || (targetNorm.startsWith(candNorm) && targetSeq === candSeq)) score = 80;
    else if (candNorm.includes(targetNorm) || (candNorm.length >= 3 && targetNorm.includes(candNorm) && targetSeq === candSeq)) score = 60;
    if (!score) continue;
    if (tYear && cYear && tYear === cYear) score += 10;
    if (/预告|解说|花絮|彩蛋|混剪|反应|reaction/i.test(rawTitle)) score -= 35;
    if (score >= 45 && score > bestScore) {
      bestScore = score;
      best = raw;
    }
  }
  return best;
}

async function discoverExtraCandidates(item, excludedSourceIds) {
  const rawSources = enabledSources().filter((source) => source.kind !== "tmdb" && !source.audio && !excludedSourceIds.has(source.id));
  const sources = [
    ...rawSources.filter((s) => !isJsSource(s)),
    ...rawSources.filter((s) => isJsSource(s))
  ].slice(0, 12);
  if (!sources.length) return [];
  const foundCandidates = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < sources.length && foundCandidates.length < 5) {
      const idx = cursor++;
      const source = sources[idx];
      const cand = await withTimeout((async () => {
        try {
          if (isJsSource(source)) {
            const found = await jsSearch(source, item.title, 1);
            const match = pickBestCandidateMatch(found.items || [], item.title, item.year, true);
            if (!match) return null;
            const link = match.link || (match.id ? "webox:content:" + encodeURIComponent(match.id) : "");
            if (!link) return null;
            return await jsCandidateFromDetail(source, link, 30);
          }
          const found = await requestSource(source, "ac=videolist&wd=" + encodeURIComponent(item.title) + "&pg=1", 8);
          const match = pickBestCandidateMatch(found.list || [], item.title, item.year, false);
          if (!match) return null;
          return await candidateFromDetail(source, match.vod_id, 8);
        } catch (error) {
          logStep("detail search " + source.name + " failed: " + (error?.message || error));
          return null;
        }
      })(), 6500, "匹配超时").catch(() => null);
      if (cand && cand.lines?.length) foundCandidates.push(cand);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, sources.length) }, worker));
  return sortCandidates(foundCandidates);
}

function applyTmdbEnrichmentToDetailUi(item, detail, token) {
  if (token && token !== state.detailToken) return;
  if (!detail) return;
  const genres = (detail.genres || []).map((g) => TMDB_GENRES[g.id] || g.name).filter(Boolean);
  item._enrichedTmdb = detail;
  if (detail.overview) {
    item.overview = item.overview || detail.overview;
    if ($("#detailOverview") && (!$("#detailOverview").textContent || $("#detailOverview").textContent.includes("正在"))) {
      $("#detailOverview").textContent = detail.overview;
    }
  }
  const year = String(detail.release_date || detail.first_air_date || item.year || "").slice(0, 4);
  const rating = detail.vote_average ? String(Math.round(detail.vote_average * 10) / 10) : (item.rating || "");
  const credits = detail.credits || {};
  const directors = (credits.crew || []).filter((p) => p.job === "Director").slice(0, 3).map((p) => p.name);
  const fields = {
    year,
    rating: rating ? "★ " + rating : "",
    runtime: detail.runtime ? detail.runtime + " 分钟" : "",
    seasons: detail.number_of_seasons ? detail.number_of_seasons + " 季" : "",
    region: (detail.origin_country || []).map((c) => AREA_NAMES[c] || c).join(" / "),
    language: LANG_NAMES[detail.original_language] || detail.original_language || "",
    director: directors.join("、")
  };
  const metaBox = $("#detailMeta");
  if (metaBox) {
    const genreChips = genres.map((g) => `<span class="detail-genre-chip">${escapeHtml(g)}</span>`).join("");
    const metaSpans = Object.entries(fields).filter(([, v]) => v)
      .map(([k, v]) => `<span data-field="${k}">${escapeHtml(v)}</span>`).join("");
    metaBox.innerHTML = metaSpans + genreChips;
  }

  const castBox = $(".detail-cast");
  if (castBox) {
    const castList = (credits.cast || []).slice(0, 12);
    if (castList.length) {
      castBox.innerHTML = castList.map((p) => {
        const avatar = p.profile_path
          ? `<img src="https://image.tmdb.org/t/p/w185${escapeHtml(p.profile_path)}" alt="${escapeHtml(p.name)}" loading="lazy">`
          : `<span class="cast-ph">${escapeHtml((p.name || "?").slice(0, 1))}</span>`;
        return `<div class="cast-card" title="${escapeHtml(p.name)}${p.character ? " · 饰 " + p.character : ""}">
          <div class="cast-avatar">${avatar}</div>
          <div class="cast-name">${escapeHtml(p.name || "")}</div>
          ${p.character ? `<div class="cast-role">饰 ${escapeHtml(p.character)}</div>` : ""}
        </div>`;
      }).join("");
      castBox.classList.remove("hidden");
    } else {
      castBox.innerHTML = "";
    }
  }

  if (detail.poster_path) {
    const tmdbPoster = "https://image.tmdb.org/t/p/w500" + detail.poster_path;
    if (!item.poster) item.poster = tmdbPoster;
    const detailPoster = $("#detailPoster");
    const detailHero = $(".detail-hero");
    if (detailPoster && (detailPoster.style.display === "none" || detailHero?.classList.contains("no-poster") || !detailPoster.getAttribute("src"))) {
      detailHero?.classList.remove("no-poster");
      detailPoster.style.display = "block";
      bindPosterImage(detailPoster, { ...item, poster: tmdbPoster }, 0, null, () => {
        detailPoster.style.display = "none";
        detailHero?.classList.add("no-poster");
      });
    }
  }
  if (detail.backdrop_path && !item.backdrop) {
    item.backdrop = "https://image.tmdb.org/t/p/w1280" + detail.backdrop_path;
    applyPosterBackdrop($("#detailBackdrop"), item);
  }
  const tmdbPseudo = { id: "tmdb", name: "TMDB", kind: "tmdb" };
  const recoList = (detail.recommendations?.results || []).slice(0, 8).map((r) => normalizeItem(tmdbItem(r), tmdbPseudo));
  const recoBox = $("#detailReco");
  if (recoBox && recoBox.dataset.sameSource !== "1") {
    if (recoList.length) {
      recoBox.classList.remove("detail-reco-hint");
      recoBox.innerHTML = "";
      for (const rec of recoList) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "detail-reco-card";
        card.innerHTML = `<img src="${escapeHtml(rec.poster)}" alt="" loading="lazy"><span>${escapeHtml(rec.title)}</span>`;
        card.addEventListener("click", () => openDetail(rec));
        recoBox.appendChild(card);
      }
    } else {
      recoBox.classList.add("detail-reco-hint");
      recoBox.textContent = "暂无推荐数据";
    }
  }
}

async function enrichDetailFromTmdb(item, token) {
  if (!item?.title || item.isLive || item.audio || item._enrichedTmdb) return;
  try {
    const cleanTitle = String(item.title).replace(/（.*?）|\(.*?\)|第[一二三四五六七八九十\d]+季/g, "").trim() || item.title;
    const search = await tmdbGet("/search/multi", { query: cleanTitle, language: "zh-CN", page: 1 });
    if (token !== state.detailToken) return;
    const hit = (search.results || []).find((r) => (r.media_type === "movie" || r.media_type === "tv") && r.id);
    if (!hit) return;
    const detail = await tmdbGet("/" + hit.media_type + "/" + hit.id, {
      append_to_response: "credits,videos,recommendations",
      language: "zh-CN"
    });
    if (token !== state.detailToken) return;
    applyTmdbEnrichmentToDetailUi(item, detail, token);
  } catch { }
}

async function openTmdbDetail(item, resumeRecord = null, autoPlay = false) {
  const token = ++state.detailToken;
  state.detail = { item, candidates: [], candidateIndex: 0, lineIndex: 0 };
  $("#detail").classList.remove("hidden");
  $("#detailTitle").textContent = item.title || "正在加载";
  $("#detailOverview").textContent = item.overview || "正在加载简介…";
  const genreChips = (item.genres || []).map((g) => `<span class="detail-genre-chip">${escapeHtml(g)}</span>`).join("");
  const metaParts = [
    item.rating ? `<span data-field="rating">${escapeHtml("★ " + item.rating)}</span>` : "",
    item.year ? `<span>${escapeHtml(item.year)}</span>` : "",
    item.typeName ? `<span>${escapeHtml(item.typeName)}</span>` : ""
  ].filter(Boolean).join("");
  $("#detailMeta").innerHTML = metaParts + genreChips;
  const castBox = $(".detail-cast");
  if (castBox) castBox.innerHTML = "";
  const recoBox = $("#detailReco");
  if (recoBox) { delete recoBox.dataset.sameSource; recoBox.classList.add("detail-reco-hint"); recoBox.textContent = "暂无推荐数据"; }
  const fav = isFavorite(item);
  $("#detailFavorite").classList.toggle("on", fav);
  $("#detailFavorite span").textContent = fav ? "已收藏" : "收藏";
  $("#detailPlay").disabled = true;
  const poster = $("#detailPoster");
  const hasTmdbPoster = posterCandidates(item).length > 0;
  $(".detail-hero")?.classList.toggle("no-poster", !hasTmdbPoster);
  poster.style.display = hasTmdbPoster ? "block" : "none";
  if (hasTmdbPoster) bindPosterImage(poster, item, 0, null, () => { poster.style.display = "none"; $(".detail-hero")?.classList.add("no-poster"); });
  else poster.removeAttribute("src");
  applyPosterBackdrop($("#detailBackdrop"), item);
  $("#episodes").innerHTML = '<div class="loading">正在寻找播放源…</div>';
  $("#sourceSelect").innerHTML = '<option>正在寻找播放源…</option>';
  $("#lineSelect").innerHTML = '<option>正在寻找播放源…</option>';
  try { window.dispatchEvent(new CustomEvent("meihao:detail-open", { detail: { detail: state.detail } })); } catch { }
  if (item.kind === "tmdb" && /^[a-z]+:/.test(item.vodId || "")) {
    const [kind, id] = String(item.vodId).split(":");
    tmdbGet("/" + kind + "/" + encodeURIComponent(id), { append_to_response: "credits,videos,external_ids,recommendations", language: "zh-CN" })
      .then((detail) => {
        if (token !== state.detailToken) return;
        item.year = String(detail.release_date || detail.first_air_date || item.year || "").slice(0, 4);
        item.rating = detail.vote_average ? String(Math.round(detail.vote_average * 10) / 10) : item.rating;
        item.genres = (detail.genres || []).map((g) => TMDB_GENRES[g.id] || g.name).filter(Boolean);
        item._enrichedTmdb = detail;
        if (state.detail?.item && state.detail.item !== item) {
          state.detail.item._enrichedTmdb = detail;
          if (item.genres.length) state.detail.item.genres = item.genres;
        }
        applyTmdbEnrichmentToDetailUi(state.detail?.item || item, detail, token);
      })
      .catch((error) => logStep("tmdb detail failed: " + (error?.message || error)));
  } else if (item.kind === "bangumi") {
    enrichDetailFromTmdb(item, token);
  }
  let candidates = [];
  try {
    candidates = await discoverExtraCandidates({ title: item.title, year: item.year, variants: [] }, new Set(["builtin-tmdb"]));
  } catch (error) {
    logStep("tmdb aggregate failed: " + (error?.message || error));
  }
  if (token !== state.detailToken) return;
  if (!candidates.length) {
    $("#episodes").innerHTML = '<div class="empty"><span>没有找到可播放的源</span><button type="button" class="secondary-button" id="emptyFindSourcesBtn">跨源找片源</button></div>';
    $("#emptyFindSourcesBtn")?.addEventListener("click", () => {
      const btn = $("#detailResolveSource");
      if (btn) btn.click();
      else if (item?.title) { $("#detail").classList.add("hidden"); runSearch(item.title); }
    });
    $("#sourceSelect").innerHTML = '<option>没有找到可播放的源</option>';
    $("#lineSelect").innerHTML = '<option>没有找到可播放的源</option>';
    return;
  }
  const best = candidates[0];
  const derived = normalizeItem({
    vod_name: best.detail.vod_name || item.title,
    vod_pic: item.poster || best.detail.vod_pic || "",
    vod_content: best.detail.vod_content || item.overview || "",
    vod_year: item.year || best.detail.vod_year || ""
  }, best.source);
  derived.title = item.title;
  derived.year = item.year;
  derived.poster = item.poster || derived.poster;
  derived._enrichedTmdb = item._enrichedTmdb || null;
  if (item.genres?.length) derived.genres = item.genres;
  if (item.backdrop) derived.backdrop = item.backdrop;
  derived.variants = [{ sourceId: best.source.id, sourceName: best.source.name, vodId: best.detail.vod_id, kind: best.source.kind }];
  state.detail = { item: derived, candidates, candidateIndex: 0 };
  renderDetail();
  if (autoPlay) beginPlayback(0, 0).catch(() => { });
}

async function openDetail(item, resumeRecord = null, autoPlay = false) {
  if (item.liveUrl || item.isLive) {
    if (item.liveUrl) {
      const streams = Array.isArray(item.liveStreams) && item.liveStreams.length
        ? item.liveStreams
        : [{ name: item.typeName || "直播线路", url: item.liveUrl, headers: item.liveHeaders || {}, catchup: item.catchup || null }];
      const candidate = {
        source: findSource(item.sourceId) || { id: item.sourceId, name: item.sourceName, kind: "live" },
        detail: {
          vod_name: item.title,
          vod_pic: item.poster,
          _isLive: true,
          _isAudio: false,
          _catchupDays: item.catchupDays || item.catchup?.days || 0,
          _epgUrl: item.epgUrl || ""
        },
        lines: streams.map((st, idx) => ({
          name: st.name || `线路 ${idx + 1}`,
          episodes: [{
            name: item.title,
            url: st.url,
            headers: st.headers || null,
            catchup: st.catchup || item.catchup || null
          }]
        })),
        score: 0,
        stream: { ok: true }
      };
      state.detail = { item, candidates: [candidate], candidateIndex: 0 };
      try { window.dispatchEvent(new CustomEvent("meihao:detail-open", { detail: { detail: state.detail } })); } catch { }
      return beginPlayback(0, 0);
    }
    notice(`正在连接「${item.title}」直播流…`, false, 1800);
    const token = ++state.detailToken;
    try {
      const candidates = await collectKnownCandidates(item);
      if (token !== state.detailToken) return;
      if (candidates.length) {
        candidates.forEach((c) => { if (c.detail) c.detail._isLive = true; });
        state.detail = { item, candidates, candidateIndex: 0, lineIndex: 0 };
        try { window.dispatchEvent(new CustomEvent("meihao:detail-open", { detail: { detail: state.detail } })); } catch { }
        return beginPlayback(0, 0);
      }
      notice("当前直播频道暂时无法获取播放地址", true, 3000);
    } catch (err) {
      if (token === state.detailToken) notice("打开直播失败：" + (err?.message || err), true, 3000);
    }
    return;
  }
  if (item.kind === "tmdb" || item.kind === "bangumi") return openTmdbDetail(item, resumeRecord, autoPlay);
  const token = ++state.detailToken;
  state.detail = { item, candidates: [], candidateIndex: 0, lineIndex: 0 };
  $("#detail").classList.remove("hidden");
  $("#detailTitle").textContent = item.title || "正在加载";
  $("#detailOverview").textContent = "正在自动寻找可用播放源…";
  $("#detailMeta").innerHTML = "";
  const castBox = $(".detail-cast");
  if (castBox) castBox.innerHTML = "";
  const recoBox = $("#detailReco");
  if (recoBox) { delete recoBox.dataset.sameSource; recoBox.classList.add("detail-reco-hint"); recoBox.textContent = "暂无推荐数据"; }
  const fav = isFavorite(item);
  $("#detailFavorite").classList.toggle("on", fav);
  $("#detailFavorite span").textContent = fav ? "已收藏" : "收藏";
  const detailPoster = $("#detailPoster");
  const hasOpenPoster = posterCandidates(item).length > 0;
  $(".detail-hero")?.classList.toggle("no-poster", !hasOpenPoster);
  detailPoster.style.display = hasOpenPoster ? "block" : "none";
  if (hasOpenPoster) bindPosterImage(detailPoster, item, 0, null, () => { detailPoster.style.display = "none"; $(".detail-hero")?.classList.add("no-poster"); });
  else detailPoster.removeAttribute("src");
  applyPosterBackdrop($("#detailBackdrop"), item);
  $("#episodes").innerHTML = '<div class="loading">正在准备播放</div>';
  $("#sourceSelect").innerHTML = '<option>正在加载源…</option>';
  $("#lineSelect").innerHTML = '<option>正在加载线路…</option>';
  $("#sourceSelect").disabled = true;
  $("#lineSelect").disabled = true;
  $("#detailPlay").disabled = true;
  try { window.dispatchEvent(new CustomEvent("meihao:detail-open", { detail: { detail: state.detail } })); } catch { }
  const old = document.activeElement;
  try {
    let candidates = await collectKnownCandidates(item);
    const knownIds = new Set(candidates.map((c) => c.source.id));
    if (!candidates.length) {
      candidates = await discoverExtraCandidates(item, knownIds);
      candidates.forEach((c) => knownIds.add(c.source.id));
    }
    if (token !== state.detailToken) return;
    if (!candidates.length) throw new Error("没有播放源能提供这部剧集");
    const selectedIndex = resumeRecord
      ? Math.max(0, candidates.findIndex((c) => c.source.id === resumeRecord.sourceId))
      : 0;
    state.detail = { item, candidates, candidateIndex: selectedIndex < 0 ? 0 : selectedIndex, resumeRecord, lineIndex: 0 };
    renderDetail();
    enrichDetailFromTmdb(item, token);
    if (resumeRecord) {
      const recordLine = Math.min(resumeRecord.lineIndex || 0, state.detail.candidates[state.detail.candidateIndex].lines.length - 1);
      state.detail.lineIndex = Math.max(0, recordLine);
      renderDetail();
      const resumeEp = Math.min(resumeRecord.episodeIndex || 0, (state.detail.candidates[state.detail.candidateIndex].lines[state.detail.lineIndex]?.episodes.length - 1) || 0);
      if (resumeEp >= 0) beginPlayback(state.detail.lineIndex, resumeEp, resumeRecord.position || 0);
    } else if (autoPlay) {
      beginPlayback(0, 0);
    }
    setTimeout(() => {
      if (token !== state.detailToken || !state.detail) return;
      discoverExtraCandidates(item, knownIds).then((extras) => {
        if (token !== state.detailToken || !state.detail || !extras.length) return;
        const currentSourceId = state.detail.candidates[state.detail.candidateIndex]?.source.id;
        if (state.play) {
          const existing = new Set(state.detail.candidates.map((c) => c.source.id + ":" + c.detail.vod_id));
          const fresh = extras.filter((c) => !existing.has(c.source.id + ":" + c.detail.vod_id));
          if (!fresh.length) return;
          state.detail.candidates = [...state.detail.candidates, ...fresh];
          renderPlayerSources();
          const current = state.detail.candidates[state.detail.candidateIndex];
          const video = $("#video");
          const broken = current?.stream?.ok === false && video.readyState < 2;
          const reachable = fresh.filter((c) => c.stream?.ok);
          if (broken && reachable.length) {
            const nextIndex = state.detail.candidates.indexOf(reachable[0]);
            state.detail.candidateIndex = nextIndex;
            const ep = Math.min(state.play.episodeIndex, reachable[0].lines[0].episodes.length - 1);
            notice("当前源不可用，已自动切换到 " + reachable[0].source.name, false, 3200);
            beginPlayback(0, ep, 0);
            return;
          }
          notice(`又找到 ${fresh.length} 个备用播放源`, false, 2600);
          return;
        }
        const merged = sortCandidates([...state.detail.candidates, ...extras]);
        state.detail.candidates = merged;
        const index = merged.findIndex((c) => c.source.id === currentSourceId);
        state.detail.candidateIndex = index >= 0 ? index : 0;
        renderDetail();
      }).catch(() => {});
    }, 600);
  } catch (error) {
    if (token !== state.detailToken) return;
    logStep("openDetail failed: " + (error?.message || error));
    $("#episodes").innerHTML = '';
    $("#detailOverview").textContent = "暂时无法获取播放地址。可以关闭后换一个播放源重试。";
    $("#episodes").innerHTML = `<div class="empty">${escapeHtml(error?.message || "加载失败")}</div>`;
    notice("加载详情失败：" + (error?.message || error), true);
  } finally {
    old?.blur();
  }
}

const AREA_NAMES = { CN: "中国大陆", HK: "中国香港", TW: "中国台湾", US: "美国", JP: "日本", KR: "韩国", GB: "英国", FR: "法国", DE: "德国", IN: "印度", TH: "泰国", CA: "加拿大", AU: "澳大利亚", ES: "西班牙", IT: "意大利" };
const LANG_NAMES = { zh: "国语", en: "英语", ja: "日语", ko: "韩语", fr: "法语", de: "德语", es: "西班牙语", it: "意大利语", th: "泰语" };

function renderDetail() {
  const detailState = state.detail;
  if (!detailState) return;
  const candidate = detailState.candidates[detailState.candidateIndex];
  const raw = candidate.detail;
  const item = detailState.item;
  const title = (item._enrichedTmdb && item.title) ? item.title : (stripHtml(raw.vod_name) || item.title);
  $("#detailTitle").textContent = title;
  $("#detailOverview").textContent = stripHtml(raw.vod_content || raw.vod_blurb || item.overview) || "暂无简介";
  if (item._enrichedTmdb) {
    applyTmdbEnrichmentToDetailUi(item, item._enrichedTmdb, state.detailToken);
  } else {
    const typeChips = String(raw.type_name || item.typeName || "").split(/[,/|\s]+/).filter(Boolean);
    const metaFields = [
      ["rating", raw.vod_score ? "★ " + raw.vod_score : ""],
      ["year", raw.vod_year || item.year],
      ["region", raw.vod_area],
      ["language", raw.vod_lang],
      ["remarks", raw.vod_remarks]
    ].filter(([, v]) => v);
    $("#detailMeta").innerHTML = metaFields.map(([k, v]) => `<span data-field="${k}">${escapeHtml(v)}</span>`).join("")
      + typeChips.map((g) => `<span class="detail-genre-chip">${escapeHtml(g)}</span>`).join("");

    const castBox = $(".detail-cast");
    if (castBox) {
      const actors = String(raw.vod_actor || "").split(/[,，/]/).map((s) => s.trim()).filter(Boolean).slice(0, 10);
      castBox.innerHTML = actors.map((name) => `<div class="cast-card"><div class="cast-avatar"><span class="cast-ph">${escapeHtml(name.slice(0, 1))}</span></div><div class="cast-name">${escapeHtml(name)}</div></div>`).join("");
    }
  }
  const posterItem = {
    ...item,
    poster: (item._enrichedTmdb && item.poster) ? item.poster : (posterUrl(raw.vod_pic) || item.poster),
    posterFallbacks: Array.isArray(raw._posterFallbacks) && raw._posterFallbacks.length
      ? raw._posterFallbacks : (item.posterFallbacks || []),
    posterHeaders: raw._posterHeaders || item.posterHeaders || null,
    posterDecode: raw._posterDecode || item.posterDecode || null
  };
  const detailPoster = $("#detailPoster");
  const hasPoster = posterCandidates(posterItem).length > 0;
  $(".detail-hero")?.classList.toggle("no-poster", !hasPoster);
  detailPoster.style.display = hasPoster ? "block" : "none";
  if (hasPoster) bindPosterImage(detailPoster, posterItem, 0, null, () => { detailPoster.style.display = "none"; $(".detail-hero")?.classList.add("no-poster"); });
  else detailPoster.removeAttribute("src");
  applyPosterBackdrop($("#detailBackdrop"), posterItem);
  const fav = isFavorite(item);
  $("#detailFavorite").classList.toggle("on", fav);
  $("#detailFavorite span").textContent = fav ? "已收藏" : "收藏";
  $("#detailPlay").disabled = false;

  $("#sourceSelect").innerHTML = detailState.candidates.map((candidate, index) => {
    const stream = candidate.stream?.ok ? ` · ${candidate.stream.ms}ms` : " · 待测";
    return `<option value="${index}">${escapeHtml(candidate.source.name)}${stream} · ${candidate.lines[0]?.episodes.length || 0} 集</option>`;
  }).join("");
  $("#sourceSelect").value = String(detailState.candidateIndex);
  $("#sourceSelect").disabled = detailState.candidates.length <= 1 && !detailState.candidates[0]?.stream;

  $("#lineSelect").innerHTML = candidate.lines.map((line, index) => `<option value="${index}">${escapeHtml(line.name)} · ${line.episodes.length} 集</option>`).join("");
  const lineIndex = Math.min(detailState.lineIndex || 0, candidate.lines.length - 1);
  detailState.lineIndex = Math.max(0, lineIndex);
  $("#lineSelect").value = String(detailState.lineIndex);
  $("#lineSelect").disabled = false;
  renderEpisodeButtons(candidate, detailState.lineIndex);

  const record = detailState.resumeRecord;
  if (record && record.candidateKey === candidate.source.id + ":" + raw.vod_id) {
    const ep = $(".episode", $("#episodes"));
    if (ep) notice("已接着上次看到的位置", false, 2200);
  }
  renderDetailSameSourceReco(candidate, item, state.detailToken);
  try { window.dispatchEvent(new CustomEvent("meihao:detail-open", { detail: { detail: detailState } })); } catch { }
}

async function collectSameSourcePool(source, item, candidateDetail = null) {
  if (!source || source.kind === "tmdb") return [];
  const srcId = source.id;
  const knownCats = new Set(["电影", "电视剧", "动漫", "综艺", "短剧", "纪录片"]);
  const probeItem = {
    ...item,
    typeName: candidateDetail?.type_name || item?.typeName || "",
    genres: [...new Set([...(item?.genres || []), ...(candidateDetail?._genres || [])])]
  };
  let targetCat = classifySearchCategory(probeItem);
  const overviewText = String(item?.overview || candidateDetail?.vod_content || candidateDetail?.vod_blurb || "");
  if ((targetCat === "其他" || targetCat === "电视剧") && /动漫|动画|番剧|新番|轻小说改/.test(overviewText)) {
    targetCat = "动漫";
  }
  const hasKnownCat = knownCats.has(targetCat);
  const resolved = hasKnownCat ? resolveType(source, targetCat, "全部") : null;

  const homePool = [
    ...(state.browseRawCategory === targetCat ? (state.browseRawItems || []) : []),
    ...(state.homeCache?.latest || []),
    ...((state.homeCache?.customRails || []).flatMap((r) => r.items || []))
  ];
  const seen = new Set([normalizeTitleKey(item?.title || "")]);
  const same = [];
  const pushValid = (it, fromCategoryEndpoint = false) => {
    if (!it?.title) return;
    const norm = normalizeTitleKey(it.title);
    if (!norm || seen.has(norm)) return;
    const fromSame = it.sourceId === srcId || it.variants?.some((v) => v.sourceId === srcId);
    if (!fromSame) return;
    if (hasKnownCat) {
      const itCat = classifySearchCategory(it);
      if (fromCategoryEndpoint) {
        if (knownCats.has(itCat) && itCat !== targetCat && !(targetCat === "动漫" && itCat === "电视剧" && !/国产剧|古装剧|现代剧|都市剧|谍战/.test(String(it.typeName || "") + " " + String(it.overview || "")))) {
          return;
        }
      } else if (itCat !== targetCat) {
        return;
      }
    }
    seen.add(norm);
    same.push(it);
  };

  homePool.forEach((it) => pushValid(it, false));
  if (same.length < 6 && (!hasKnownCat || resolved)) {
    try {
      if (isJsSource(source)) {
        const filters = resolved?.filter_key ? { [resolved.filter_key]: resolved.type_id } : {};
        const res = await withTimeout(jsList(source, { page: 1, filters }), 5000, "同源推荐超时");
        (res?.items || []).map((r) => normalizeItem(jsItemToLegacy(r, source), source)).forEach((it) => pushValid(it, !!resolved));
      } else {
        const q = `ac=videolist&pg=1${resolved?.type_id !== undefined ? "&t=" + encodeURIComponent(resolved.type_id) : ""}`;
        const res = await withTimeout(requestSource(source, q, 6), 5000, "同源推荐超时");
        (res?.list || []).map((r) => normalizeItem(r, source)).forEach((it) => pushValid(it, !!resolved));
      }
    } catch { }
  }
  const targetType = String(item?.typeName || "");
  same.sort((a, b) => {
    const am = targetType && String(a.typeName || "").includes(targetType) ? 1 : 0;
    const bm = targetType && String(b.typeName || "").includes(targetType) ? 1 : 0;
    return bm - am;
  });
  return same;
}

async function renderDetailSameSourceReco(candidate, item, token) {
  const recoBox = $("#detailReco");
  if (!recoBox || !candidate?.source || candidate.source.kind === "tmdb") return;
  const recs = await collectSameSourcePool(candidate.source, item, candidate.detail);
  if (token !== state.detailToken || !recs.length) return;
  recoBox.dataset.sameSource = "1";
  recoBox.classList.remove("detail-reco-hint");
  recoBox.innerHTML = "";
  for (const rec of recs.slice(0, 8)) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "detail-reco-card";
    const thumb = rec.poster
      ? `<img alt="" loading="lazy">`
      : `<div class="placeholder">${escapeHtml((rec.title || "?").slice(0, 1))}</div>`;
    card.innerHTML = `${thumb}<span>${escapeHtml(rec.title)}</span>`;
    const img = $("img", card);
    if (img) bindPosterImage(img, rec, 0, null, () => showPosterPlaceholder(img, rec));
    card.addEventListener("click", () => openDetail(rec));
    recoBox.appendChild(card);
  }
}

function renderEpisodeButtons(candidate, lineIndex, activeIndex = -1) {
  const line = candidate.lines[lineIndex];
  const box = $("#episodes");
  box.innerHTML = "";
  const compact = localStorage.getItem("meihao.compactEpisodes") === "1";
  box.classList.toggle("compact-grid", compact);
  if (!line) { box.innerHTML = '<div class="empty">这条线路没有可播放的剧集</div>'; return; }
  const pageSize = compact ? 60 : 20;
  const total = line.episodes.length;
  let start = 0;
  if (total > pageSize) {
    const chunk = state.episodeChunkDetail || (activeIndex >= 0 ? Math.floor(activeIndex / pageSize) : 0);
    start = chunk * pageSize;
    const tabs = document.createElement("div");
    tabs.className = "episode-chunks";
    for (let i = 0; i < Math.ceil(total / pageSize); i += 1) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "episode-chunk" + (i === chunk ? " active" : "");
      tab.textContent = (i * pageSize + 1) + "-" + Math.min(total, (i + 1) * pageSize);
      tab.addEventListener("click", () => { state.episodeChunkDetail = i; renderEpisodeButtons(candidate, lineIndex, activeIndex); });
      tabs.appendChild(tab);
    }
    box.appendChild(tabs);
  }
  line.episodes.slice(start, start + pageSize).forEach((episode, offset) => {
    const index = start + offset;
    const button = document.createElement("button");
    button.className = "episode" + (index === activeIndex ? " active" : "");
    button.textContent = episode.name;
    button.title = episode.url;
    button.addEventListener("click", () => beginPlayback(lineIndex, index));
    box.appendChild(button);
  });
}

/* ---------------- player ---------------- */

let controlTimer = null;

function formatTime(value) {
  const seconds = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return (h ? h + ":" : "") + String(m).padStart(h ? 2 : 1, "0") + ":" + String(s).padStart(2, "0");
}

function renderPlayerFavorite() {
  if (!state.detail) return;
  const on = isFavorite(state.detail.item);
  $("#playerFavorite").classList.toggle("on", on);
  $("#playerFavorite span").textContent = on ? "已收藏" : "收藏";
}

function renderPlayerSources() {
  if (!state.detail) return;
  $("#playerSource").innerHTML = state.detail.candidates.map((c, index) => {
    const stream = c.stream?.ok ? ` · ${c.stream.ms}ms` : " · 待测";
    return `<option value="${index}">${escapeHtml(c.source.name)}${stream} · ${c.lines[0]?.episodes.length || 0} 集</option>`;
  }).join("");
  $("#playerSource").value = String(state.detail.candidateIndex);
}

function refreshPlayUi() {
  const video = $("#video");
  const paused = video.paused || !state.play;
  $("#bigPlay").classList.toggle("hidden", !paused);
  $("#playToggle").textContent = paused ? "▶" : "❚❚";
  const silent = video.muted || video.volume === 0;
  $("#muteToggle").textContent = silent ? "🔇" : "🔊";
}

function revealControls() {
  const shell = $(".player-shell");
  document.body.classList.remove("hud-idle");
  if (!shell) return;
  shell.classList.remove("controls-hidden");
  clearTimeout(controlTimer);
  if (state.play && !$("#video").paused) {
    controlTimer = setTimeout(() => {
      const hoveringHud = $(".player-controls")?.matches(":hover") || $(".player-header")?.matches(":hover") || !$("#playerMoreMenu")?.classList.contains("hidden");
      if ($("#video") && !$("#video").paused && !hoveringHud) {
        shell.classList.add("controls-hidden");
        document.body.classList.add("hud-idle");
      }
    }, 2600);
  }
}

function showBuffering(show) {
  $("#buffering").classList.toggle("hidden", !show);
}

function updateTimeUi() {
  if (state.play?.isSeeking) return;
  const video = $("#video");
  const rawDur = Number.isFinite(video.duration) ? video.duration : 0;
  const vDur = state.play?.virtualDuration || 0;
  const duration = (vDur > 0 && (rawDur <= 0 || rawDur < vDur - 2)) ? vDur : rawDur;
  const offset = state.play?.seekOffset || 0;
  const rawCur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  const current = offset + rawCur;
  const percent = duration > 0 ? Math.min(100, current / duration * 100) : 0;
  let bufferedEnd = current;
  try {
    const buf = video.buffered;
    if (buf && buf.length > 0) {
      let matchEnd = -1;
      for (let i = 0; i < buf.length; i += 1) {
        if (buf.start(i) <= rawCur + 0.5 && buf.end(i) >= rawCur) {
          matchEnd = Math.max(matchEnd, buf.end(i));
        }
      }
      if (matchEnd < 0) matchEnd = buf.end(buf.length - 1);
      if (Number.isFinite(matchEnd)) bufferedEnd = offset + matchEnd;
    }
  } catch { }
  const bufferedPercent = duration > 0 ? Math.min(100, Math.max(percent, (bufferedEnd / duration) * 100)) : 0;
  const seek = $("#seek");
  seek.value = String(percent);
  seek.style.setProperty("--progress", percent.toFixed(2) + "%");
  seek.style.setProperty("--buffered", bufferedPercent.toFixed(2) + "%");
  $("#playerTime").textContent = formatTime(current) + " / " + formatTime(duration);
}

function togglePlay() {
  if (!state.play) return;
  const video = $("#video");
  if (video.paused) video.play().catch(() => notice("播放启动失败，请换一条线路", true));
  else video.pause();
}

function applyPlaybackMode(candidate, episode = null) {
  const item = state.detail?.item || {};
  const audio = !!(candidate?.detail?._isAudio || item.audio);
  const isCatchup = !!(episode?.catchupDuration > 0);
  const live = !isCatchup && !!(candidate?.detail?._isLive || item.isLive || candidate?.detail?.kind === "live");
  document.body.classList.toggle("audio-mode", audio);
  document.body.classList.toggle("live-mode", live);
  $("#qualitySelect").classList.toggle("hidden", audio || live);
  $("#seek").classList.toggle("hidden", live);
  $("#playerTime").classList.toggle("hidden", live);
  const base = candidate?.detail?.vod_name || item.title || "";
  const epTitle = episode?.name && episode.name !== base ? ` · ${episode.name}` : "";
  $("#playerTitle").textContent = base + (audio ? " · 音频" : "");
  const topTitle = $("#playerTopTitle");
  if (topTitle) topTitle.textContent = base + epTitle;
}

async function beginPlayback(lineIndex, episodeIndex, startAt = 0) {
  if (!state.detail) return;
  const candidate = state.detail.candidates[state.detail.candidateIndex];
  const line = candidate.lines[lineIndex];
  const episode = line?.episodes[episodeIndex];
  if (!episode) { notice("这一集没有播放地址", true); return; }
  state.play = { lineIndex, episodeIndex, startAt, failoverCount: 0, autoEngineFallbackTried: false, virtualDuration: episode.catchupDuration || 0, seekOffset: 0, isSeeking: false };
  saveHistory();
  $("#detail").classList.add("hidden");
  document.body.classList.add("player-mode");
  $("#player").classList.remove("hidden");
  $("#player").scrollTop = 0;
  applyPlaybackMode(candidate, episode);
  $("#playerSourceLabel").textContent = candidate.source.name + " · " + line.name;
  renderPlayerFavorite();
  renderPlayerSources();
  renderPlayerLines(candidate, lineIndex);
  renderPlayerEpisodes(candidate, lineIndex, episodeIndex);
  $("#detailPlay").disabled = false;
  $("#seek").value = "0";
  $("#seek").style.setProperty("--progress", "0%");
  $("#seek").style.setProperty("--buffered", "0%");
  $("#qualitySelect").innerHTML = '<option value="-1">自动画质</option>';
  $("#qualitySelect").disabled = true;
  $("#playerTime").textContent = "00:00 / 00:00";
  refreshPlayUi();
  revealControls();
  try { window.dispatchEvent(new CustomEvent("meihao:player-open", { detail: { candidate, lineIndex, episodeIndex } })); } catch { }
  if ((candidate?.detail?._isLive || candidate?.source?.kind === "live") && localStorage.getItem("meihao.liveAutoFullscreen") === "1") {
    try { $("#fullscreen")?.click(); } catch { }
  }
  await playEpisode(candidate, lineIndex, episodeIndex, startAt);
}

async function playEpisode(candidate, lineIndex, episodeIndex, startAt = 0) {
  const line = candidate.lines[lineIndex];
  const episode = line?.episodes[episodeIndex];
  if (!episode) { showBuffering(false); return; }
  if (episode.jsLink) {
    // WeBox play URLs are usually short-lived; always resolve a fresh one.
    episode.url = "";
    episode.headers = null;
  }
  if (!episode.url) {
    showBuffering(true);
    $("#playState").textContent = "解析播放地址";
    try {
      await resolveJsEpisode(candidate.source, episode);
    } catch (error) {
      showBuffering(false);
      $("#playState").textContent = "播放地址解析失败";
      notice("解析播放地址失败：" + (error?.message || error), true, 5000);
      tryFailover("播放地址解析失败");
      return;
    }
    if (!state.play || state.detail?.candidates[state.detail.candidateIndex] !== candidate) return;
  }
  playUrl(episode.url, startAt, candidate, lineIndex, episodeIndex);
}

function renderPlayerLines(candidate, lineIndex) {
  $("#playerLine").innerHTML = candidate.lines.map((line, index) =>
    `<option value="${index}">${escapeHtml(line.name)} · ${line.episodes.length} 集</option>`).join("");
  $("#playerLine").value = String(lineIndex);
}

function renderPlayerEpisodes(candidate, lineIndex, activeIndex) {
  const box = $("#playerEpisodes");
  box.innerHTML = "";
  const compact = localStorage.getItem("meihao.compactEpisodes") === "1";
  box.classList.toggle("compact-grid", compact);
  const line = candidate.lines[lineIndex];
  if (!line) return;
  $("#episodeHint").textContent = `${line.name} · 共 ${line.episodes.length} 集`;
  const pageSize = compact ? 60 : 20;
  const total = line.episodes.length;
  let start = 0;
  if (total > pageSize) {
    const chunk = state.episodeChunkPlayer || (activeIndex >= 0 ? Math.floor(activeIndex / pageSize) : 0);
    start = chunk * pageSize;
    const tabs = document.createElement("div");
    tabs.className = "episode-chunks";
    for (let i = 0; i < Math.ceil(total / pageSize); i += 1) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "episode-chunk" + (i === chunk ? " active" : "");
      tab.textContent = (i * pageSize + 1) + "-" + Math.min(total, (i + 1) * pageSize);
      tab.addEventListener("click", () => { state.episodeChunkPlayer = i; renderPlayerEpisodes(candidate, lineIndex, activeIndex); });
      tabs.appendChild(tab);
    }
    box.appendChild(tabs);
  }
  line.episodes.slice(start, start + pageSize).forEach((episode, offset) => {
    const index = start + offset;
    const button = document.createElement("button");
    button.className = "episode" + (index === activeIndex ? " active" : "");
    button.textContent = episode.name;
    button.addEventListener("click", () => {
      state.play.startAt = 0;
      beginPlayback(lineIndex, index);
    });
    box.appendChild(button);
  });
}

function stripHlsDiscontinuityAds(manifestText) {
  const lines = String(manifestText || "").split(/\r?\n/);
  if (!lines.some((l) => l.trim().startsWith("#EXT-X-DISCONTINUITY"))) return manifestText;
  const blocks = [];
  let cur = { lines: [], duration: 0, discont: false };
  for (const raw of lines) {
    const t = raw.trim();
    if (t === "#EXT-X-DISCONTINUITY") {
      blocks.push(cur);
      cur = { lines: [raw], duration: 0, discont: true };
      continue;
    }
    cur.lines.push(raw);
    if (t.startsWith("#EXTINF:")) {
      const d = parseFloat(t.slice(8));
      if (Number.isFinite(d)) cur.duration += d;
    }
  }
  blocks.push(cur);
  if (blocks.length <= 2) return manifestText;
  const mainDur = Math.max(...blocks.map((b) => b.duration));
  const kept = blocks.filter((b, idx) => !b.discont || idx === 0 || b.duration >= Math.min(30, mainDur * 0.25));
  return kept.flatMap((b) => b.lines).join("\n");
}

function createWeBoxHlsLoader(source, episode, adFilter) {
  const proc = episode?.processor || null;
  const baseHeaders = episode?.headers && typeof episode.headers === "object" ? episode.headers : {};
  return class WeBoxHlsLoader {
    constructor(config) {
      this.stats = { trequest: 0, tfirst: 0, tload: 0, loaded: 0, total: 0, bwEstimate: 0, retry: 0, loading: { start: 0, first: 0, end: 0 }, parsing: { start: 0, end: 0 }, buffering: { start: 0, first: 0, end: 0 } };
      this.aborted = false;
    }
    destroy() { this.aborted = true; }
    abort() { this.aborted = true; }
    async load(context, config, callbacks) {
      this.aborted = false;
      this.stats.trequest = performance.now();
      this.stats.loading.start = this.stats.trequest;
      try {
        let targetUrl = context.url;
        let resolvedUrl = targetUrl;
        let headers = { ...baseHeaders };
        let method = "GET";
        if (proc?.request && isJsSource(source)) {
          const reqSpec = await jsCall(source, "mediaRequest", {
            url: targetUrl,
            headers,
            method,
            context: proc.context || {},
            purpose: context.type || "segment"
          }, 20000);
          if (reqSpec?.url) {
            targetUrl = reqSpec.url;
            resolvedUrl = targetUrl;
          }
          if (reqSpec?.headers && typeof reqSpec.headers === "object") headers = { ...headers, ...reqSpec.headers };
          if (reqSpec?.method) method = reqSpec.method;
        }
        if (this.aborted) return;
        const isBinary = context.responseType === "arraybuffer";
        const raw = await window.__nativeAsync(JSON.stringify({
          method: "request",
          params: {
            url: targetUrl,
            method,
            headers,
            proxy: source?.useProxy === true ? "proxy" : source?.useProxy === false ? "direct" : "global",
            decodable: !isBinary,
            timeout: 20
          }
        }));
        if (this.aborted) return;
        const resp = JSON.parse(raw);
        this.stats.tfirst = performance.now();
        this.stats.loading.first = this.stats.tfirst;
        resolvedUrl = resp.url || targetUrl;
        let data = resp.data;
        if (resp.statusCode < 200 || resp.statusCode >= 400) {
          let recovered = false;
          if (!isBinary && proc?.playlist && isJsSource(source)) {
            try {
              const pl = await jsCall(source, "mediaPlaylist", {
                url: resolvedUrl,
                manifest: String(data || ""),
                context: proc.context || {}
              }, 20000);
              if (pl?.manifest) {
                data = pl.manifest;
                if (pl.baseUrl) resolvedUrl = pl.baseUrl;
                recovered = true;
              }
            } catch { }
          }
          if (!recovered) {
            callbacks.onError({ code: resp.statusCode, text: "HTTP " + resp.statusCode }, context, resp);
            return;
          }
        }
        if (!isBinary && proc?.playlist && isJsSource(source) && String(data || "").startsWith("#EXTM3U")) {
          const pl = await jsCall(source, "mediaPlaylist", {
            url: resolvedUrl,
            manifest: String(data),
            context: proc.context || {}
          }, 20000);
          if (pl?.manifest) data = pl.manifest;
          if (pl?.baseUrl) resolvedUrl = pl.baseUrl;
        }
        if (!isBinary && adFilter && String(data || "").includes("#EXT-X-DISCONTINUITY")) {
          data = stripHlsDiscontinuityAds(String(data));
        }
        if (isBinary && proc?.response && isJsSource(source)) {
          const handle = window.__hostCall("binary.create", { data: String(data || "") });
          try {
            const out = await jsCall(source, "mediaResponse", {
              url: resp.url || targetUrl,
              statusCode: resp.statusCode,
              headers: resp.headers || {},
              body: handle,
              context: proc.context || {}
            }, 25000);
            const outHandle = out?.body || handle;
            data = window.__hostCall("binary.getBase64", { handle: outHandle });
            if (outHandle !== handle) try { window.__hostCall("binary.release", { handle: outHandle }); } catch { }
          } finally {
            try { window.__hostCall("binary.release", { handle }); } catch { }
          }
        }
        if (this.aborted) return;
        let payload = data;
        if (isBinary) {
          const binStr = atob(String(data || ""));
          const bytes = new Uint8Array(binStr.length);
          for (let i = 0; i < binStr.length; i += 1) bytes[i] = binStr.charCodeAt(i);
          payload = bytes.buffer;
          this.stats.loaded = bytes.byteLength;
          this.stats.total = bytes.byteLength;
        } else {
          const text = String(data || "");
          this.stats.loaded = text.length;
          this.stats.total = text.length;
        }
        this.stats.tload = performance.now();
        this.stats.loading.end = this.stats.tload;
        callbacks.onSuccess({ url: resolvedUrl, data: payload }, this.stats, context, resp);
      } catch (error) {
        if (!this.aborted) {
          callbacks.onError({ code: 0, text: error?.message || String(error) }, context, null);
        }
      }
    }
  };
}

function playUrl(url, startAt, candidate, lineIndex, episodeIndex) {
  const originalStreamUrl = url;
  const video = $("#video");
  video.pause();
  if (state.hls) { try { state.hls.destroy(); } catch { } state.hls = null; }
  video.removeAttribute("src");
  video.load();
  if (state.play) {
    state.play.failoverCount = state.play.failoverCount || 0;
    state.play.networkRetries = 0;
    state.play.mediaRecoveries = 0;
    state.play.currentUrl = url;
  }
  let forceNonHls = false;
  if (typeof window.__meihaoBeforePlayUrl === "function") {
    const intercepted = window.__meihaoBeforePlayUrl({ url, startAt, candidate, lineIndex, episodeIndex });
    if (intercepted?.handled) return;
    if (intercepted?.url) {
      url = intercepted.url;
      if (state.play) state.play.currentUrl = url;
    }
    if (intercepted?.forceNonHls) forceNonHls = true;
  }
  showBuffering(true);
  $("#bigPlay").classList.add("hidden");
  $("#playState").textContent = "连接中";
  $("#playerSourceLabel").textContent = candidate.source.name + " · " + candidate.lines[lineIndex].name;
  const episode = candidate.lines?.[lineIndex]?.episodes?.[episodeIndex];
  applyPlaybackMode(candidate, episode);
  const rawEpisodeUrl = url;
  if (state.play) {
    state.play.virtualDuration = episode?.catchupDuration || state.play.virtualDuration || 0;
    state.play.seekOffset = 0;
    state.play.remuxBaseUrl = (forceNonHls && /\/remux\//.test(url)) ? url.split("?")[0] : "";
    state.play.remuxSourceUrl = state.play.remuxBaseUrl ? originalStreamUrl : "";
    state.play.prefetchedNext = false;
    if (state.play.remuxBaseUrl && startAt > 1) {
      state.play.seekOffset = startAt;
      url = state.play.remuxBaseUrl + "?ss=" + startAt.toFixed(1);
      state.play.currentUrl = url;
    }
  }
  const isHls = !forceNonHls && (episode?.hls === true || /\.m3u8(\?|$)/i.test(url) || /mpegurl/i.test(candidate?.detail?.vod_play_from || ""));
  const adFilter = localStorage.getItem("meihao.vodAdFilter") === "1";
  const hasHeaders = !!(episode?.headers && Object.keys(episode.headers).length);
  if (isHls && hasHeaders && !episode?.processor && !adFilter && typeof window.__hostCall === "function") {
    try {
      const reg = window.__hostCall("media.registerProxy", { url, headers: episode.headers });
      if (reg?.url) {
        url = reg.url;
        if (state.play) state.play.currentUrl = url;
      }
    } catch { }
  }
  const stillNeedsHeaders = hasHeaders && url === rawEpisodeUrl;
  const needCustomLoader = !!(episode?.processor || stillNeedsHeaders || adFilter);
  const token = state.play ? (state.play.loadToken = (state.play.loadToken || 0) + 1) : 0;

  const probeTarget = state.play?.remuxSourceUrl || (/^https?:\/\//i.test(episode?.url || "") ? episode.url : "");
  if (state.play?.remuxBaseUrl && !state.play.virtualDuration && typeof window.__nativeAsync === "function" && probeTarget) {
    window.__nativeAsync(JSON.stringify({
      method: "media.probe",
      params: { url: probeTarget, headers: episode?.headers || {} }
    })).then((raw) => {
      if (!state.play || state.play.loadToken !== token) return;
      const probed = JSON.parse(raw || "{}");
      if (Number(probed?.duration) > 0) {
        state.play.virtualDuration = Number(probed.duration);
        updateTimeUi();
      }
    }).catch(() => { });
  }
  let restored = false;
  const clearResume = () => {
    video.removeEventListener("loadedmetadata", onMeta);
    video.removeEventListener("durationchange", onMeta);
  };
  const applyResume = () => {
    if (!state.play || state.play.loadToken !== token) return;
    if (restored) return;
    if (!(startAt > 0)) { restored = true; clearResume(); return; }
    if (state.play.remuxBaseUrl) {
      restored = true;
      clearResume();
      if (startAt > 1) notice(`已从 ${formatTime(startAt)} 继续播放`, false, 2200);
      return;
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    restored = true;
    clearResume();
    const target = startAt < video.duration - 2 ? startAt : 0;
    if (target > 0) {
      try { video.currentTime = target; } catch { }
      notice(`已从 ${formatTime(target)} 继续播放`, false, 2200);
    }
  };
  const onMeta = () => applyResume();
  video.addEventListener("loadedmetadata", onMeta);
  video.addEventListener("durationchange", onMeta);
  const start = () => {
    applyResume();
    video.play().catch(() => {
      $("#playState").textContent = "点击播放";
      refreshPlayUi();
    });
  };
  if (isHls && window.Hls && Hls.isSupported()) {
    const maxBuf = Math.max(30, Math.min(300, Number(localStorage.getItem("meihao.bufferSeconds") || 120) || 120));
    const hlsConfig = {
      enableWorker: true, lowLatencyMode: false, backBufferLength: 60,
      startFragPrefetch: true,
      maxBufferLength: maxBuf, maxMaxBufferLength: Math.min(360, maxBuf * 2),
      manifestLoadingTimeOut: 12000, manifestLoadingMaxRetry: 2, manifestLoadingRetryDelay: 500,
      levelLoadingTimeOut: 12000, levelLoadingMaxRetry: 2, levelLoadingRetryDelay: 500,
      fragLoadingTimeOut: 15000, fragLoadingMaxRetry: 3, fragLoadingRetryDelay: 500
    };
    if (needCustomLoader) {
      hlsConfig.loader = createWeBoxHlsLoader(candidate.source, episode, adFilter);
    } else {
      hlsConfig.xhrSetup = (xhr) => {
        const headers = episode?.headers;
        if (!headers || typeof headers !== "object" || url.startsWith("http://127.0.0.1")) return;
        for (const [name, value] of Object.entries(headers)) {
          try { xhr.setRequestHeader(name, String(value)); } catch { }
        }
      };
    }
    const hls = new Hls(hlsConfig);
    state.hls = hls;
    hls.loadSource(url);
    hls.attachMedia(video);
    const emitTracks = () => {
      try { window.dispatchEvent(new CustomEvent("meihao:hls-tracks", { detail: { hls } })); } catch { }
    };
    hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, emitTracks);
    hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, emitTracks);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      $("#playState").textContent = lineIndex + 1 + " 线路 · " + (episodeIndex + 1) + " 集";
      const levels = (hls.levels || []).map((level, index) => ({
        index,
        label: level.height ? level.height + "p" : (level.bitrate ? Math.round(level.bitrate / 1000) + "kbps" : "档位 " + (index + 1))
      }));
      $("#qualitySelect").innerHTML = '<option value="-1">自动画质</option>' +
        levels.map((level) => `<option value="${level.index}">${escapeHtml(level.label)}</option>`).join("");
      $("#qualitySelect").disabled = levels.length <= 1;
      emitTracks();
      start();
    });
    hls.on(Hls.Events.FRAG_LOADED, () => {
      if (state.play && state.play.loadToken === token) { state.play.networkRetries = 0; state.play.mediaRecoveries = 0; }
    });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (state.hls !== hls || !state.play || state.play.loadToken !== token) return;
      logStep("HLS fatal " + (data?.type || "") + " " + (data?.details || ""));
      const hardFail = ["manifestParsingError", "manifestIncompatibleCodecsError", "levelEmptyError"].includes(data.details);
      if (hardFail) {
        $("#playState").textContent = "格式不支持";
        showBuffering(false);
        try { hls.destroy(); } catch { }
        state.hls = null;
        tryFailover("播放列表格式无法解析");
        return;
      }
      if (data.type === "mediaError") {
        state.play.mediaRecoveries = (state.play.mediaRecoveries || 0) + 1;
        if (state.play.mediaRecoveries <= 2) {
          showBuffering(true);
          $("#playState").textContent = `解码恢复 ${state.play.mediaRecoveries}/2`;
          if (state.play.mediaRecoveries >= 2 && hls.swapAudioCodec) { try { hls.swapAudioCodec(); } catch { } }
          try { hls.recoverMediaError(); } catch { tryFailover("媒体解码错误"); }
          return;
        }
        showBuffering(false);
        try { hls.destroy(); } catch { }
        state.hls = null;
        tryFailover("媒体解码错误多次恢复无效");
        return;
      }
      if (data.type === "networkError") {
        if (candidate.stream && candidate.stream.ok === false) {
          showBuffering(false);
          try { hls.destroy(); } catch { }
          state.hls = null;
          tryFailover(candidate.stream.reason || "播放地址预检失败");
          return;
        }
        state.play.networkRetries = (state.play.networkRetries || 0) + 1;
        if (state.play.networkRetries <= 2) {
          const wait = 900;
          showBuffering(true);
          $("#playState").textContent = `网络重试 ${state.play.networkRetries}/2`;
          setTimeout(() => {
            if (state.hls === hls && state.play && state.play.loadToken === token) { try { hls.startLoad(); } catch { } }
          }, wait);
          return;
        }
        const isLiveStream = !(episode?.catchupDuration > 0) && !!(candidate?.detail?._isLive || state.detail?.item?.isLive);
        if (isLiveStream && episode?.jsLink && (state.play.liveRefreshCount || 0) < 2) {
          state.play.liveRefreshCount = (state.play.liveRefreshCount || 0) + 1;
          showBuffering(true);
          $("#playState").textContent = "直播流重连中…";
          try { hls.destroy(); } catch { }
          state.hls = null;
          episode.url = "";
          resolveJsEpisode(candidate.source, episode)
            .then(() => {
              if (state.play && state.play.loadToken === token) {
                playUrl(episode.url, 0, candidate, lineIndex, episodeIndex);
              }
            })
            .catch(() => tryFailover("直播流重新解析失败"));
          return;
        }
        showBuffering(false);
        try { hls.destroy(); } catch { }
        state.hls = null;
        tryFailover("网络错误重试后仍未恢复");
        return;
      }
      showBuffering(false);
      try { hls.destroy(); } catch { }
      state.hls = null;
      tryFailover("HLS " + (data?.details || "播放失败"));
    });
  } else {
    video.src = url;
    video.addEventListener("loadedmetadata", () => { clearResume(); start(); }, { once: true });
    video.addEventListener("error", () => { showBuffering(false); tryFailover("视频加载失败"); }, { once: true });
  }
}

function tryFailover(reason) {
  if (!state.detail || !state.play) return;
  const curCand = state.detail.candidates[state.detail.candidateIndex];
  const curEp = curCand?.lines?.[state.play.lineIndex]?.episodes?.[state.play.episodeIndex];
  if (typeof window.__meihaoTryAutoEngineFallback === "function") {
    const handled = window.__meihaoTryAutoEngineFallback({
      url: curEp?.rawUrl || curEp?.url || state.play.currentUrl || "",
      startAt: currentPlaybackClock().position,
      candidate: curCand,
      lineIndex: state.play.lineIndex,
      episodeIndex: state.play.episodeIndex,
      reason
    });
    if (handled) return;
  }
  state.play.failoverCount = (state.play.failoverCount || 0) + 1;
  if (state.play.failoverCount > 3) {
    notice("所有线路都播放失败：" + reason, true, 7000);
    $("#playState").textContent = "播放失败";
    try {
      window.dispatchEvent(new CustomEvent("meihao:playback-error", {
        detail: {
          reason,
          url: state.play.currentUrl || "",
          candidate: state.detail?.candidates?.[state.detail?.candidateIndex],
          lineIndex: state.play.lineIndex,
          episodeIndex: state.play.episodeIndex
        }
      }));
    } catch { }
    return;
  }
  const candidate = state.detail.candidates[state.detail.candidateIndex];
  const lineCount = candidate.lines.length;
  const nextLine = (state.play.lineIndex + 1) % lineCount;
  if (nextLine !== state.play.lineIndex && candidate.lines[nextLine]?.episodes[state.play.episodeIndex]) {
    notice("当前线路不可用，已自动切换线路", false, 3000);
    state.play.lineIndex = nextLine;
    state.play.startAt = 0;
    renderPlayerLines(candidate, nextLine);
    renderPlayerEpisodes(candidate, nextLine, state.play.episodeIndex);
    playEpisode(candidate, nextLine, state.play.episodeIndex, 0).catch(() => {});
    return;
  }
  const nextCandidateIndex = (state.detail.candidateIndex + 1) % state.detail.candidates.length;
  if (nextCandidateIndex !== state.detail.candidateIndex) {
    notice("当前播放源不可用，已自动切换播放源", false, 3000);
    state.detail.candidateIndex = nextCandidateIndex;
    renderPlayerSources();
    state.play.lineIndex = 0;
    state.play.episodeIndex = Math.min(state.play.episodeIndex, (state.detail.candidates[nextCandidateIndex].lines[0]?.episodes.length || 1) - 1);
    const next = state.detail.candidates[nextCandidateIndex];
    renderPlayerEpisodes(next, 0, state.play.episodeIndex);
    renderPlayerLines(next, 0);
    $("#playerSourceLabel").textContent = next.source.name + " · " + next.lines[0].name;
    playEpisode(next, 0, state.play.episodeIndex, 0).catch(() => {});
    return;
  }
  showBuffering(false);
  notice("播放失败：" + reason, true, 7000);
  $("#playState").textContent = "播放失败";
  refreshPlayUi();
  try {
    window.dispatchEvent(new CustomEvent("meihao:playback-error", {
      detail: {
        reason,
        url: state.play?.currentUrl || "",
        candidate,
        lineIndex: state.play?.lineIndex,
        episodeIndex: state.play?.episodeIndex
      }
    }));
  } catch { }
}

function closePlayer() {
  if (state.play) saveHistory();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
  try {
    const hostState = window.__hostCall("window.state", {});
    if (hostState?.theater) window.__hostCall("window.theater.toggle", {});
  } catch { }
  const video = $("#video");
  video.pause();
  if (state.hls) { try { state.hls.destroy(); } catch { } state.hls = null; }
  video.removeAttribute("src");
  video.load();
  showBuffering(false);
  clearTimeout(controlTimer);
  $(".player-shell")?.classList.remove("controls-hidden", "player-window-full");
  $(".player-main")?.classList.remove("edge-hot");
  $("#windowFullBtn")?.classList.remove("active");
  const epToggle = $("#epToggle");
  if (epToggle) epToggle.checked = false;
  const edgeHandle = $("#asideEdgeHandle");
  if (edgeHandle) { edgeHandle.textContent = "›"; edgeHandle.title = "收起侧边栏"; }
  $("#playerMoreMenu")?.classList.add("hidden");
  $("#player").classList.add("hidden");
  document.body.classList.remove("player-mode", "audio-mode", "live-mode", "hud-idle", "player-window-full-active");
  $("#qualitySelect").classList.remove("hidden");
  $("#seek").classList.remove("hidden");
  $("#playerTime").classList.remove("hidden");
  const wasLive = !!(state.detail?.item?.isLive || state.detail?.item?.liveUrl);
  state.play = null;
  if (wasLive) {
    state.detail = null;
  } else if (state.detail) {
    renderDetail();
    $("#detail").classList.remove("hidden");
  }
  if (state.currentView === "home") renderContinueWatching();
  if (state.currentView === "history") renderHistory();
  try { window.dispatchEvent(new CustomEvent("meihao:player-close")); } catch { }
}

function stepEpisode(delta) {
  if (!state.detail || !state.play) return;
  const candidate = state.detail.candidates[state.detail.candidateIndex];
  const line = candidate.lines[state.play.lineIndex];
  const next = state.play.episodeIndex + delta;
  if (!line || next < 0 || next >= line.episodes.length) { notice(delta > 0 ? "已经是最后一集" : "已经是第一集", false, 2000); return; }
  state.play.startAt = 0;
  beginPlayback(state.play.lineIndex, next);
}

/* ---------------- settings ---------------- */

function ensureNetworkSettings() {
  if ($("#networkSettings")) return;
  const settings = $("#settings");
  if (!settings) return;
  const block = document.createElement("div");
  block.id = "networkSettings";
  block.innerHTML = `
    <div class="settings-subhead"><span>网络、智能分流与 TMDB</span></div>
    <div class="setting-row">
      <div><b>本地代理</b><span>支持 http://、https://、socks5://，无需开启 Windows 系统全局代理</span></div>
      <input id="proxyEnabled" type="checkbox">
    </div>
    <div class="setting-row">
      <div><b>分流策略</b><span>控制“跟随全局”内容源何时走本地代理</span></div>
      <select id="proxyMode" class="mini-select">
        <option value="smart">智能分流（推荐：直连优先，不通自动走代理并记忆）</option>
        <option value="all">全局代理（所有源默认走代理）</option>
        <option value="manual">仅手动指定（仅对单独设为强制代理的源生效）</option>
      </select>
    </div>
    <div class="source-add">
      <input id="proxyUrl" type="text" placeholder="http://127.0.0.1:10808 或 socks5://127.0.0.1:10808" autocomplete="off">
      <button id="testProxy" type="button" class="mini-button">测试连通</button>
      <button id="saveProxy" type="button" class="secondary-button">保存代理</button>
    </div>
    <div class="setting-row" id="smartHostsRow">
      <div><b>智能分流记忆域名</b><span id="smartHostsText">暂无已记忆域名</span></div>
      <div style="display:flex;gap:8px;flex:0 0 auto;flex-direction:row;align-items:center;">
        <button id="clearSmartHostsBtn" type="button" class="mini-button">重置记忆</button>
      </div>
    </div>
    <div class="source-add"><input id="tmdbUrl" type="text" placeholder="TMDB 服务地址" autocomplete="off"><input id="tmdbKey" type="text" placeholder="API Key（可选）" autocomplete="off"><button id="saveTmdb" class="secondary-button">保存 TMDB</button></div>`;
  const anchor = $("#sourceList");
  if (anchor?.parentElement === settings) anchor.before(block);
  else settings.appendChild(block);

  const renderSmartHosts = (st) => {
    const count = Number(st?.smartHostCount) || 0;
    const list = Array.isArray(st?.smartHosts) ? st.smartHosts : [];
    const el = $("#smartHostsText");
    if (!el) return;
    if (!count) {
      el.textContent = "直连失败并经代理成功访问的域名会自动记住（7 天有效）";
      return;
    }
    const preview = list.slice(0, 4).join("、") + (count > 4 ? ` 等 ${count} 个` : "");
    el.textContent = `已记忆 ${count} 个域名：${preview}`;
  };

  const status = (() => {
    try { return window.__hostCall("proxy.status", {}); }
    catch { return { enabled: false, url: "", mode: "smart", smartHostCount: 0, smartHosts: [] }; }
  })();
  $("#proxyEnabled").checked = !!status.enabled;
  $("#proxyMode").value = status.mode || "smart";
  $("#proxyUrl").value = status.url || localStorage.getItem("proxy_url") || "";
  renderSmartHosts(status);

  $("#tmdbUrl").value = localStorage.getItem("tmdb_url") || "https://tmdb.quswer.com";
  $("#tmdbKey").value = localStorage.getItem("tmdb_key") || "";

  const applyProxyConfig = (showToast = true) => {
    try {
      const result = window.__hostCall("proxy.configure", {
        enabled: $("#proxyEnabled").checked,
        url: $("#proxyUrl").value.trim(),
        mode: $("#proxyMode").value
      });
      localStorage.setItem("proxy_url", result.url || "");
      renderSmartHosts(result);
      if (showToast) {
        const modeName = result.mode === "smart" ? "智能分流" : result.mode === "all" ? "全局代理" : "仅手动指定";
        notice(result.enabled ? `本地代理已启用（${modeName}）` : "本地代理已关闭", false, 2200);
      }
    } catch (error) {
      if (!$("#proxyUrl").value.trim()) $("#proxyEnabled").checked = false;
      notice("代理设置失败：" + (error?.message || error), true, 4000);
    }
  };

  $("#saveProxy").addEventListener("click", () => applyProxyConfig(true));
  $("#proxyEnabled").addEventListener("change", () => applyProxyConfig(true));
  $("#proxyMode").addEventListener("change", () => applyProxyConfig(true));

  $("#testProxy").addEventListener("click", async () => {
    const url = $("#proxyUrl").value.trim();
    if (!url) { notice("请先填写本地代理地址", true, 2400); return; }
    const btn = $("#testProxy");
    btn.disabled = true;
    btn.textContent = "测试中...";
    try {
      const raw = await window.__nativeAsync(JSON.stringify({ method: "proxy.test", params: { url } }));
      const res = typeof raw === "string" ? JSON.parse(raw) : raw;
      notice(res?.message || (res?.ok ? "代理连通正常" : "代理不可用"), !res?.ok, 3200);
    } catch (error) {
      notice("测试失败：" + (error?.message || error), true, 3200);
    } finally {
      btn.disabled = false;
      btn.textContent = "测试连通";
    }
  });

  $("#clearSmartHostsBtn").addEventListener("click", () => {
    try {
      const res = window.__hostCall("proxy.clearSmartHosts", {});
      renderSmartHosts(res);
      notice("已清空智能分流记忆域名", false, 2000);
    } catch (error) {
      notice("重置失败：" + (error?.message || error), true, 2400);
    }
  });

  window.addEventListener("meihao:view-change", (e) => {
    if (e.detail?.view === "settings") {
      try { renderSmartHosts(window.__hostCall("proxy.status", {})); } catch { }
    }
  });

  $("#saveTmdb").addEventListener("click", () => {
    localStorage.setItem("tmdb_url", $("#tmdbUrl").value.trim() || "https://tmdb.quswer.com");
    localStorage.setItem("tmdb_key", $("#tmdbKey").value.trim());
    notice("TMDB 设置已保存", false, 1800);
  });
}

function ensureHomeBlockSettings() {
  if ($("#homeBlockSettings")) return;
  const settings = $("#settings");
  if (!settings) return;
  const box = document.createElement("div");
  box.id = "homeBlockSettings";
  box.innerHTML = '<div class="settings-subhead"><span>推荐屏蔽分类</span></div><div id="homeBlockList" class="home-block-list"></div>';
  const anchor = $("#sourceList");
  if (anchor?.parentElement === settings) anchor.before(box);
  else settings.appendChild(box);
  renderHomeBlockChips();
}

function renderHomeBlockChips() {
  const box = $("#homeBlockList");
  if (!box) return;
  const names = new Set(blockedHomeGenres());
  const collect = (items) => {
    for (const item of items || []) {
      for (const name of [...(item.genres || []), item.typeName || ""]) if (name) names.add(String(name));
    }
  };
  collect(state.homeCache?.latest);
  for (const rail of state.homeCache?.customRails || []) collect(rail.items);
  if (!names.size) ["动作", "喜剧", "动画", "恐怖", "悬疑", "爱情", "科幻", "剧情"].forEach((name) => names.add(name));
  const blocked = new Set(blockedHomeGenres());
  box.innerHTML = "";
  for (const name of [...names].sort((a, b) => a.localeCompare(b, "zh"))) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "home-block-chip" + (blocked.has(name) ? " on" : "");
    chip.textContent = name;
    chip.addEventListener("click", () => {
      const list = blockedHomeGenres();
      const index = list.indexOf(name);
      if (index >= 0) list.splice(index, 1);
      else list.push(name);
      localStorage.setItem("home_blocked_genres", JSON.stringify(list));
      chip.classList.toggle("on", index < 0);
      state.homeCache = null;
      if (state.currentView === "home") loadHome(true).catch(() => { });
    });
    box.appendChild(chip);
  }
}

function openSettings() {
  ensureNetworkSettings();
  ensureHomeBlockSettings();
  renderHomeBlockChips();
  renderSourceList();
}

function shortHealthMessage(message) {
  let text = String(message || "不可用");
  if (text.startsWith("WBX_ERROR:")) {
    try {
      const data = JSON.parse(text.slice("WBX_ERROR:".length));
      text = [data.code, data.message].filter(Boolean).join(" · ") || text;
    } catch { }
  }
  return text.length > 60 ? text.slice(0, 60) + "…" : text;
}

function sourceDisplayName(source) {
  if (isJsSource(source) && source.meta?.title) {
    return source.meta.title + (source.meta.version ? " v" + source.meta.version : "");
  }
  return source.name;
}

function sourceKindBadge(source) {
  const kind = normalizeSourceKind(source.kind);
  const label = kind === "js" ? "WeBox JS 源" : kind === "xml" ? "MacCMS XML 源" : "MacCMS JSON 源";
  return `<span class="kind-badge ${kind}" title="${label}">${kind.toUpperCase()}</span>`;
}

function sourceSubtitle(source) {
  if (isJsSource(source)) {
    const bits = [];
    if (source.meta?.title) bits.push(source.meta.title + (source.meta.version ? " v" + source.meta.version : ""));
    if (source.fileName) bits.push(source.fileName);
    if (source.url) bits.push(source.url);
    return bits.join(" · ") || "WeBox JS 脚本";
  }
  return source.url;
}

function sourceRowReason(source, info) {
  if (!info || ["ok", "enabled", "pending"].includes(info.status)) return "";
  const checked = source.lastCheck?.at ? new Date(source.lastCheck.at).toLocaleString() : "";
  const text = [info.label, info.message, checked].filter(Boolean).join(" · ");
  return `<div class="source-reason hidden" data-reason-for="${escapeHtml(source.id)}">${escapeHtml(text)}</div>`;
}

function getSourceSettings(source) {
  try { return JSON.parse(localStorage.getItem("meihao.sourceSettings." + source.id) || "{}") || {}; }
  catch { return {}; }
}

async function openSourceConfig(source) {
  const old = $("#sourceConfigPanel");
  if (old) old.remove();
  const panel = document.createElement("div");
  panel.id = "sourceConfigPanel";
  panel.className = "source-config-panel";
  const list = $("#sourceList");
  list.parentElement.insertBefore(panel, list);
  panel.innerHTML = '<div class="loading">正在读取配置项…</div>';
  let meta;
  try { meta = await jsMetadata(source); }
  catch (error) { panel.innerHTML = `<div class="empty">读取配置失败：${escapeHtml(error?.message || error)}</div>`; return; }
  const fields = Array.isArray(meta?.settings?.fields) ? meta.settings.fields : [];
  if (!fields.length) { panel.innerHTML = `<div class="empty">${escapeHtml(source.name)} 没有可配置项</div>`; return; }
  const values = getSourceSettings(source);
  panel.innerHTML = `<div class="config-head"><b>${escapeHtml(source.name)} 配置</b><button type="button" class="mini-button config-close">关闭</button></div><div class="config-fields"></div><div class="config-actions"><button type="button" class="primary-button config-save">保存并重新检测</button><span class="config-status"></span></div>`;
  const box = $(".config-fields", panel);
  for (const field of fields) {
    const row = document.createElement("label");
    row.className = "config-row";
    row.dataset.field = field.name;
    const current = values[field.name] ?? field.default ?? "";
    let input = "";
    if (field.type === "boolean") input = `<input type="checkbox" ${current ? "checked" : ""}>`;
    else if (field.type === "select") input = `<select>${(field.options || field.enumOptions || []).map((opt) => { const v = opt.value ?? opt.label ?? opt; const t = opt.label ?? opt.title ?? v; return `<option value="${escapeHtml(v)}" ${String(current) === String(v) ? "selected" : ""}>${escapeHtml(t)}</option>`; }).join("")}</select>`;
    else input = `<input type="${field.type === "secret" ? "password" : field.type === "number" ? "number" : field.type === "url" ? "url" : "text"}" value="${escapeHtml(current)}">`;
    row.innerHTML = `<span>${escapeHtml(field.label || field.title || field.name)}</span>${input}`;
    box.appendChild(row);
  }
  const applyShowWhen = () => {
    for (const row of $$(".config-row", box)) {
      const field = fields.find((f) => f.name === row.dataset.field);
      if (!field?.showWhen) continue;
      const cond = Array.isArray(field.showWhen) ? field.showWhen[0] : field.showWhen;
      const key = cond.field || cond.name;
      const rowKey = $(`.config-row[data-field="${CSS.escape(key)}"] input, .config-row[data-field="${CSS.escape(key)}"] select`, box);
      const value = rowKey?.type === "checkbox" ? rowKey.checked : rowKey?.value;
      const expected = cond.value ?? cond.equals;
      row.classList.toggle("hidden", expected !== undefined && String(value) !== String(expected));
    }
  };
  box.addEventListener("change", applyShowWhen);
  applyShowWhen();
  $(".config-close", panel).addEventListener("click", () => panel.remove());
  $(".config-save", panel).addEventListener("click", async () => {
    const next = {};
    for (const field of fields) {
      const row = $(`.config-row[data-field="${CSS.escape(field.name)}"]`, box);
      const input = $("input,select", row);
      if (!input) continue;
      next[field.name] = input.type === "checkbox" ? input.checked : field.type === "number" ? Number(input.value) : input.value;
    }
    localStorage.setItem("meihao.sourceSettings." + source.id, JSON.stringify(next));
    try {
      const shell = await jsShell(source);
      shell.setSettings(JSON.stringify(next));
      const ok = await probeSource(source);
      $(".config-status", panel).textContent = ok ? "已保存，重新检测通过" : "已保存，但重新检测失败";
      renderSourceList();
    } catch (error) {
      $(".config-status", panel).textContent = "保存失败：" + (error?.message || error);
    }
  });
}

function sourceNeedsLogin(source) {
  if (!isJsSource(source)) return false;
  const info = sourceStatusInfo(source);
  if (["ok", "enabled", "pending"].includes(info.status)) return false;
  const text = `${info.status || ""} ${info.reason || ""} ${info.message || ""}`;
  return info.status === "auth" || info.status === "browser"
    || /登录|验证|cloudflare|cookie|browser_rejected|interacti|auth_required|拒绝访问|403/i.test(text);
}

function sourceRowActions(source) {
  const info = sourceStatusInfo(source);
  const failed = !["ok", "enabled", "pending"].includes(info.status);
  const buttons = [];
  if (sourceNeedsLogin(source)) buttons.push(`<button class="mini-button login-btn" data-action="login" data-id="${escapeHtml(source.id)}">登录</button>`);
  if (failed) buttons.push(`<button class="mini-button" data-action="reason" data-id="${escapeHtml(source.id)}">原因</button>`);
  if (isJsSource(source)) buttons.push(`<button class="mini-button" data-action="config" data-id="${escapeHtml(source.id)}">配置</button>`);
  if (failed) {
    buttons.push(`<button class="mini-button" data-action="retry" data-id="${escapeHtml(source.id)}">重试</button>`);
  } else {
    buttons.push(`<button class="mini-button" data-action="test" data-id="${escapeHtml(source.id)}">${isJsSource(source) ? "检测" : "测速"}</button>`);
  }
  buttons.push(`<button class="mini-button" data-action="more-menu" data-id="${escapeHtml(source.id)}">更多 ▾</button>`);
  return buttons.join("");
}

const SOURCE_TYPE_LABELS = { all: "全部", json: "JSON", xml: "XML", js: "JS", enc: "加密", tmdb: "TMDB", live: "直播" };

function sourceTypeOf(source) {
  if (source.kind === "live" || source.live || source.manifest?.live) return "live";
  if (source.kind === "tmdb") return "tmdb";
  if (source.kind === "js" && source.enc && !source.script) return "enc";
  if (source.kind === "js" && source.script) return "js";
  if (source.kind === "xml") return "xml";
  return "json";
}

function currentSourceTypeFilter() {
  const value = localStorage.getItem("source_type_filter") || "all";
  return SOURCE_TYPE_LABELS[value] ? value : "all";
}

function ensureSourceTypeChips() {
  const box = $("#sourceList");
  if (!box) return;
  let chips = $("#sourceTypeChips");
  if (!chips) {
    chips = document.createElement("div");
    chips.id = "sourceTypeChips";
    chips.className = "source-type-chips";
    box.parentElement.insertBefore(chips, box);
  }
  const counts = { all: state.sources.length, json: 0, xml: 0, js: 0, enc: 0, tmdb: 0, live: 0 };
  for (const source of state.sources) counts[sourceTypeOf(source)] += 1;
  const active = currentSourceTypeFilter();
  chips.innerHTML = "";
  for (const key of Object.keys(SOURCE_TYPE_LABELS)) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "source-type-chip" + (key === active ? " active" : "");
    chip.textContent = SOURCE_TYPE_LABELS[key] + " " + counts[key];
    chip.addEventListener("click", () => {
      localStorage.setItem("source_type_filter", key);
      renderSourceList();
    });
    chips.appendChild(chip);
  }
  chips.classList.toggle("hidden", !state.sources.length);
}

function sourceListFiltered() {
  const filter = state.sourceFilter || "";
  const type = currentSourceTypeFilter();
  return state.sources.filter((source) =>
    (type === "all" || sourceTypeOf(source) === type)
    && (!filter || sourceMatchesFilter(source, filter)));
}

function setAllSourcesEnabled(enabled) {
  if (!state.sources.length) return;
  let changed = 0;
  for (const source of state.sources) {
    if (enabled) {
      if (!source.enabled) changed += 1;
      source.enabled = true;
      source.autoDisabled = false;
      source.forceAttempt = false;
    } else {
      if (source.builtin) continue;
      if (source.enabled) changed += 1;
      source.enabled = false;
      source.forceAttempt = false;
    }
  }
  saveSources();
  renderSourceList();
  state.homeCache = null;
  if (state.currentView === "home") loadHome(true);
  const total = state.sources.filter((s) => s.enabled).length;
  notice(enabled ? `已启用 ${total} 个源` : `已停用 ${changed} 个源`, false, 2600);
}

function ensureSourceBulkActions() {
  const testAll = $("#testAll");
  if (!testAll || !testAll.parentElement) return;
  const row = testAll.closest(".ios-row") || testAll.parentElement;
  let enableButton = $("#enableAllSources");
  let disableButton = $("#disableAllSources");
  if (!enableButton) {
    enableButton = document.createElement("button");
    enableButton.id = "enableAllSources";
    enableButton.type = "button";
    enableButton.className = "text-button ios-row-action";
    enableButton.textContent = "全部启用";
    enableButton.addEventListener("click", () => setAllSourcesEnabled(true));
    row.insertBefore(enableButton, testAll);
  }
  if (!disableButton) {
    disableButton = document.createElement("button");
    disableButton.id = "disableAllSources";
    disableButton.type = "button";
    disableButton.className = "text-button";
    disableButton.textContent = "全部停用";
    disableButton.addEventListener("click", () => setAllSourcesEnabled(false));
    row.insertBefore(disableButton, testAll);
  }
  const empty = !state.sources.length;
  enableButton.disabled = empty;
  disableButton.disabled = empty;
}

function renderSourceList() {
  const box = $("#sourceList");
  if (!box) return;
  ensureSourceBulkActions();
  const filterInput = $("#sourceFilter");
  if (filterInput) {
    filterInput.value = state.sourceFilter || "";
    const hasSources = state.sources.length > 0;
    filterInput.parentElement.classList.toggle("hidden", !hasSources);
    const matches = sourceListFiltered().length;
    filterInput.placeholder = state.sourceFilter
      ? `匹配 ${matches}/${state.sources.length} 个源`
      : "查找内容源";
  }
  ensureSourceTypeChips();
  const filtered = sourceListFiltered();
  box.innerHTML = "";
  if (!state.sources.length) {
    box.innerHTML = '<div class="empty" style="padding:28px 0">还没有播放源，添加一个 MacCMS 或 WeBox 地址开始使用</div>';
    $("#sourceSummary").textContent = "";
    return;
  }
  if (!filtered.length) {
    const type = currentSourceTypeFilter();
    if (!state.sourceFilter && type !== "all") {
      box.innerHTML = `<div class="empty" style="padding:28px 0"><b>这个分类下没有内容源</b>切换到「全部」查看其他源</div>`;
    } else {
      box.innerHTML = `<div class="empty" style="padding:28px 0"><b>没有匹配“${escapeHtml(state.sourceFilter || "")}”的播放源</b>换一个关键词，或清空筛选恢复全部</div>`;
    }
    $("#sourceSummary").textContent = "";
    return;
  }
  for (const source of filtered) {
    const info = sourceStatusInfo(source);
    const row = document.createElement("div");
    row.className = "source-row" + (source.enabled ? "" : " disabled");
    row.innerHTML = `
      <button class="switch ${source.enabled ? "on" : ""}" data-action="toggle" data-id="${escapeHtml(source.id)}" title="${source.enabled ? "停用" : "启用"}" aria-label="启用播放源"></button>
      <div class="source-main"><div class="source-name">${escapeHtml(source.name)}${sourceKindBadge(source)}${sourceStatusBadge(source)}</div><div class="source-url">${escapeHtml(sourceSubtitle(source))}</div>${sourceRowReason(source, info)}</div>
      <div class="source-actions">${sourceRowActions(source)}</div>`;
    box.appendChild(row);
  }
  const active = state.sources.filter((s) => s.enabled).length;
  const loadable = state.sources.filter((s) => sourceStatusInfo(s).status === "ok").length;
  const attention = state.sources.filter((s) => !["ok", "enabled", "pending"].includes(sourceStatusInfo(s).status)).length;
  $("#sourceSummary").textContent = `${active} 个已启用 · ${loadable} 个可加载${attention ? ` · ${attention} 个需处理` : ""}`;
}

async function refreshHealthOf(source) {
  const button = $(`[data-action="test"][data-id="${CSS.escape(source.id)}"]`)
    || $(`[data-action="retry"][data-id="${CSS.escape(source.id)}"]`);
  if (button) { button.disabled = true; button.textContent = "检测中"; }
  await probeSource(source);
  renderSourceList();
  const info = sourceStatusInfo(source);
  const suffix = info.status !== "ok" && info.message ? " · " + shortHealthMessage(info.message) : "";
  notice(`${sourceDisplayName(source)}：${info.label}${suffix}`, info.status !== "ok", 3600);
}

async function retrySource(source) {
  const button = $(`[data-action="retry"][data-id="${CSS.escape(source.id)}"]`);
  if (button) { button.disabled = true; button.textContent = "检测中"; }
  const ok = await probeSource(source);
  if (ok) {
    source.enabled = true;
    source.forceAttempt = false;
    source.autoDisabled = false;
    saveSources();
  }
  renderSourceList();
  const info = sourceStatusInfo(source);
  const suffix = info.status !== "ok" && info.message ? " · " + shortHealthMessage(info.message) : "";
  notice(`${sourceDisplayName(source)}：${info.label}${suffix}`, info.status !== "ok", 4200);
}

async function forceEnableSource(source) {
  source.enabled = true;
  source.forceAttempt = true;
  saveSources();
  renderSourceList();
  notice("已启用，正在尝试加载…", false, 2200);
  await probeSource(source);
  renderSourceList();
  const info = sourceStatusInfo(source);
  notice(`${sourceDisplayName(source)}：${info.label}${info.status !== "ok" && info.message ? " · " + shortHealthMessage(info.message) : ""}`, info.status !== "ok", 4200);
}

function guessKindFromUrl(url) {
  const text = String(url || "").toLowerCase();
  if (/\.webox\.js(\?|$)/.test(text) || /\.webox\.enc(\?|$)/.test(text) || /\.enc(\?|$)/.test(text)) return "js";
  if (/\.xml(\?|$)/.test(text) || /\/at\/xml\/?(\?|$)/.test(text) || /[?&]ac=xml(?:&|$)/.test(text)) return "xml";
  return "json";
}

function textLooksLikeScript(text) {
  const value = String(text || "").trim();
  return /^WBXJS1\./.test(value)
    || /WeBox\.define\s*\(/.test(value)
    || /WidgetMetadata\s*=/.test(value)
    || (/function\s+getCards\s*\(/.test(value) && /function\s+getPlayinfo\s*\(/.test(value));
}

function looksLikeHttpUrl(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return false;
    const host = url.hostname;
    return host.includes(".") || host === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(host);
  } catch { return false; }
}

function parseSourceText(text) {
  const descriptors = [];
  const trimmedText = String(text || "").trim();
  let parsed = null;
  try { parsed = JSON.parse(trimmedText); } catch { }
  if (parsed && typeof parsed === "object" && Array.isArray(parsed.sources)) {
    for (const entry of parsed.sources) {
      if (!entry || typeof entry !== "object") continue;
      const url = normalizeUrl(entry.url || entry.api || "");
      if (!url) continue;
      const rawType = String(entry.type || "").toLowerCase();
      const kind = rawType === "js" ? "js" : rawType === "xml" ? "xml" : rawType === "live" ? "live" : rawType === "vod" ? "json" : guessKindFromUrl(url);
      descriptors.push({ name: String(entry.name || entry.title || ""), url, kind, autoName: false });
    }
    return descriptors;
  }
  if (parsed && typeof parsed === "object") {
    const visit = (value) => {
      if (!value) return;
      if (Array.isArray(value)) { value.forEach(visit); return; }
      if (typeof value === "object") {
        const target = value.api || value.url || value.base;
        if (typeof target === "string" && target) {
          const url = normalizeUrl(target);
          if (url) descriptors.push({ name: String(value.name || value.title || ""), url, kind: guessKindFromUrl(url), autoName: false });
        } else {
          Object.values(value).forEach(visit);
        }
      }
    };
    visit(parsed);
    return descriptors;
  }
  if (trimmedText.startsWith("{") || trimmedText.startsWith("[")) return descriptors;
  trimmedText.split(/\r?\n/).forEach((line) => {
    const value = line.trim();
    if (!value || value.startsWith("#") || value.startsWith("//")) return;
    const url = normalizeUrl(value);
    if (url && looksLikeHttpUrl(url)) descriptors.push({ name: "", url, kind: guessKindFromUrl(url), autoName: false });
  });
  return descriptors;
}

function importError(group, message) {
  const error = new Error(message);
  error.group = group;
  return error;
}

function descriptorIdentity(descriptor) {
  const manifest = descriptor.manifest || {};
  return {
    id: String(manifest.id || ""),
    name: String(manifest.name || descriptor.name || "").trim(),
    version: String(manifest.version || "").trim(),
    url: descriptor.url || ""
  };
}

function findJsDuplicate(identity) {
  for (const source of state.sources) {
    if (isJsSource(source) && identitiesMatch(sourceIdentity(source), identity)) return source;
  }
  return null;
}

function findUrlDuplicate(url) {
  const canonical = canonicalUrl(url);
  return state.sources.find((source) => !isJsSource(source) && canonicalUrl(source.url) === canonical) || null;
}

function versionFromFileName(fileName) {
  const stem = String(fileName || "").replace(/\.webox\.(js|enc)$/i, "").replace(/\.(js|enc)$/i, "");
  const match = stem.match(/(\d+(?:\.\d+)+)/);
  return match ? match[1] : "";
}

function sourceVersionOf(item) {
  const manifestVersion = String(item?.manifest?.version || "").trim();
  if (manifestVersion) return manifestVersion;
  const fileVersion = versionFromFileName(item?.fileName);
  if (fileVersion) return fileVersion;
  return "0";
}

function shouldReplaceSource(existing, prepared) {
  return compareVersions(sourceVersionOf(prepared), sourceVersionOf(existing)) > 0;
}

function replaceSourceWith(existing, prepared) {
  const keepEnabled = existing.enabled !== false;
  existing.name = prepared.manifest?.name || prepared.name || existing.name;
  existing.url = prepared.url || "";
  existing.script = prepared.script || "";
  existing.enc = prepared.enc || "";
  existing.fileName = prepared.fileName || "";
  existing.manifest = prepared.manifest || null;
  existing.meta = null;
  existing.lastCheck = null;
  existing.forceAttempt = false;
  existing.autoDisabled = false;
  existing.enabled = keepEnabled;
  existing.importedFrom = prepared.fileName ? "file" : (prepared.url ? "url" : "paste");
  existing.importedAt = Date.now();
  state.health.delete(existing.id);
  state.catalogs.delete(existing.id);
  dropJsSandbox(existing.id);
  return existing;
}

async function prepareDescriptor(descriptor) {
  const prepared = { ...descriptor };
  if (prepared.kind === "live") {
    if (!prepared.playlist) {
      if (!prepared.url) throw importError("format", "直播源缺少地址");
      try { prepared.playlist = await fetchText(prepared.url, 25); }
      catch (error) { throw importError("network", "下载直播列表失败：" + (error?.message || error)); }
    }
    if (!/#EXTM3U|^https?:\/\//m.test(prepared.playlist)) throw importError("format", "不是有效的 M3U 直播清单");
    return prepared;
  }
  if (prepared.kind !== "js") {
    prepared.url = normalizeUrl(prepared.url);
    if (!prepared.url) throw importError("format", "地址格式不正确");
    prepared.manifest = null;
    return prepared;
  }
  if (!prepared.script && !prepared.enc) {
    if (!prepared.url) throw importError("format", "JS 源缺少地址");
    let text;
    try { text = await fetchText(prepared.url, 25); }
    catch (error) { throw importError("network", "下载脚本失败：" + (error?.message || error)); }
    if (/^WBXJS1\./.test(text.trim())) prepared.enc = text.trim();
    else prepared.script = text;
  }
  let code = prepared.script;
  if (prepared.enc) {
    try { code = window.__hostCall("script.decrypt", { text: prepared.enc }); }
    catch (error) { throw importError("format", "加密脚本解密失败：" + (error?.message || error)); }
    if (typeof code !== "string" || !code.trim()) throw importError("format", "加密脚本解密失败");
  }
  if (!code || !/WeBox\.define\s*\(/.test(code)) throw importError("format", "不是有效的 WeBox JS 源");
  prepared.manifest = parseWeBoxManifest(code) || {};
  return prepared;
}

function addDescriptor(prepared) {
  if (prepared.kind === "js") {
    const identity = descriptorIdentity(prepared);
    const existing = findJsDuplicate(identity);
    if (existing) {
      const oldVersion = sourceVersionOf(existing);
      const newVersion = sourceVersionOf(prepared);
      if (shouldReplaceSource(existing, prepared)) {
        replaceSourceWith(existing, prepared);
        return {
          action: "duplicate",
          source: existing,
          replaced: true,
          note: `已更新到 v${newVersion}`
        };
      }
      const sameVersion = compareVersions(newVersion, oldVersion) === 0;
      const note = sameVersion
        ? (oldVersion === "0" ? "已存在相同源（未标注版本），已保留" : `已存在同一版本 v${oldVersion}，已保留`)
        : `现有版本 v${oldVersion} 较新，已保留`;
      return { action: "duplicate", source: existing, note };
    }
    const issue = manifestIssue(prepared.manifest);
    const fileStem = String(prepared.fileName || "").replace(/\.webox\.(js|enc)$/i, "").replace(/\.enc$/i, "");
    const source = {
      id: "src-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: prepared.manifest?.name || prepared.name || fileStem || sourceNameFromUrl(prepared.url || "", "JS 源"),
      url: prepared.url || "",
      kind: "js",
      script: prepared.script || "",
      enc: prepared.enc || "",
      meta: null,
      manifest: prepared.manifest || null,
      lastCheck: null,
      forceAttempt: false,
      autoDisabled: false,
      importedFrom: prepared.fileName ? "file" : (prepared.url ? "url" : "paste"),
      importedAt: Date.now(),
      fileName: prepared.fileName || "",
      autoName: prepared.autoName === true && !prepared.manifest?.name,
      enabled: true,
      builtin: false
    };
    if (issue) {
      source.lastCheck = {
        status: issue.group === "incompatible" ? "incompatible" : (issue.playOnly ? "ok" : "capability"),
        label: issue.label,
        message: issue.message,
        detail: "",
        at: Date.now()
      };
      if (!issue.playOnly) {
        source.enabled = false;
        source.autoDisabled = true;
      }
    }
    state.sources.push(source);
    return { action: "added", source, issue };
  }
  if (prepared.kind === "live") {
    const existing = state.sources.find((item) => item.kind === "live" && prepared.fileName && item.fileName === prepared.fileName);
    if (existing) return { action: "duplicate", source: existing, note: "已存在相同地址，已保留" };
    const source = {
      id: "src-" + Math.random().toString(36).slice(2), name: prepared.name || "直播源",
      url: prepared.url || "", kind: "live", script: "", enc: "", playlist: prepared.playlist || "",
      meta: null, manifest: null, lastCheck: null, forceAttempt: false, autoDisabled: false,
      importedFrom: "file", importedAt: Date.now(), fileName: prepared.fileName || "",
      autoName: !!prepared.autoName, enabled: true, builtin: false
    };
    state.sources.push(source);
    return { action: "added", source };
  }
  const existing = findUrlDuplicate(prepared.url);
  if (existing) return { action: "duplicate", source: existing, note: "已存在相同地址，已保留" };
  const source = addSource(prepared.url, prepared.name, prepared.kind);
  source.importedFrom = prepared.fileName ? "file" : "url";
  source.importedAt = Date.now();
  return { action: "added", source };
}

const IMPORT_GROUP_LABELS = {
  checking: "检测中",
  ok: "成功加载",
  duplicate: "重复",
  auth: "需登录",
  incompatible: "版本不兼容",
  capability: "缺少能力",
  unsupported: "当前版本不支持",
  format: "格式错误",
  syntax: "语法错误",
  network: "网络错误",
  error: "加载失败"
};

function renderImportReport(report) {
  const box = $("#importReport");
  if (!box) return;
  if (!report) { box.classList.add("hidden"); box.innerHTML = ""; return; }
  const counts = {};
  for (const item of report.outcomes || []) counts[item.group] = (counts[item.group] || 0) + 1;
  const summary = [
    `新增 ${(report.added || []).length}`,
    `重复 ${counts.duplicate || 0}`,
    `成功加载 ${counts.ok || 0}`
  ];
  for (const key of ["auth", "incompatible", "capability", "format", "syntax", "network", "unsupported", "error"]) {
    if (counts[key]) summary.push(`${IMPORT_GROUP_LABELS[key]} ${counts[key]}`);
  }
  if (counts.checking) summary.push(`检测中 ${counts.checking}`);
  const groups = Object.keys(IMPORT_GROUP_LABELS)
    .filter((group) => counts[group])
    .map((group) => {
      const items = (report.outcomes || []).filter((item) => item.group === group);
      const open = group !== "checking" && group !== "ok" ? " open" : "";
      const rows = items.map((item) => `<li><b>${escapeHtml(item.name || "未命名")}</b>${item.message ? `：<span>${escapeHtml(item.message)}</span>` : ""}</li>`).join("");
      return `<details class="import-group"${open}><summary>${IMPORT_GROUP_LABELS[group]} (${items.length})</summary><ul>${rows}</ul></details>`;
    }).join("");
  box.classList.remove("hidden");
  box.innerHTML = `<details class="import-report-box" open><summary><span class="import-summary">导入结果：${escapeHtml(summary.join(" · "))}</span></summary><div class="import-groups">${groups || '<div class="import-empty">没有新增条目</div>'}</div></details>`;
}

async function startImportProbes(report) {
  const targets = [...(report.added || []).filter((source) => !source.lastCheck), ...(report.recheck || [])];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(3, targets.length) }, async () => {
    while (cursor < targets.length) {
      const source = targets[cursor++];
      const requires = Array.isArray(source.manifest?.requires) ? source.manifest.requires : [];
      const metadataOnly = isJsSource(source) && requires.includes("browserSession");
      try { await probeSource(source, { metadataOnly }); } catch { }
      const entry = (report.outcomes || []).find((item) => item.sourceId === source.id);
      if (entry) {
        const info = sourceStatusInfo(source);
        entry.group = info.status === "ok" ? "ok" : (info.status || "error");
        entry.message = info.status === "ok" ? "" : (info.message || "");
        entry.name = sourceDisplayName(source);
      }
      renderSourceList();
      renderImportReport(report);
    }
  }));
  renderSourceList();
  renderImportReport(report);
}

async function importDescriptors(descriptors, label = "配置", initialFailed = []) {
  let list = (descriptors || []).filter(Boolean);
  if (list.length > 1 && typeof window.__meihaoPickCollection === "function") {
    list = await window.__meihaoPickCollection(list, label);
    if (!Array.isArray(list) || !list.length) {
      if (!(initialFailed || []).length) { notice("已取消合集导入", false, 1800); return null; }
      list = [];
    }
  }
  const report = { label, total: list.length, added: [], recheck: [], outcomes: [] };
  for (const failed of initialFailed || []) {
    report.outcomes.push({ name: failed.name || "文件", group: failed.group || "format", message: failed.error || failed.message || "格式错误" });
  }
  if (!list.length && !report.outcomes.length) throw new Error(label + "里没有找到播放源地址");
  for (const descriptor of list) {
    let prepared;
    try { prepared = await prepareDescriptor(descriptor); }
    catch (error) {
      report.outcomes.push({ name: descriptor.name || descriptor.url || descriptor.fileName || "未命名", group: error.group || "format", message: error?.message || String(error) });
      continue;
    }
    let result;
    try { result = addDescriptor(prepared); }
    catch (error) {
      report.outcomes.push({ name: prepared.name || prepared.url || prepared.fileName || "未命名", group: error.group || "format", message: error?.message || String(error) });
      continue;
    }
    if (result.action === "duplicate") {
      report.outcomes.push({ name: sourceDisplayName(result.source), kind: result.source.kind, group: "duplicate", message: result.note || "已存在相同源" });
      if (result.replaced) report.recheck.push(result.source);
      continue;
    }
    const source = result.source;
    report.added.push(source);
    if (result.issue) {
      report.outcomes.push({ sourceId: source.id, name: sourceDisplayName(source), kind: source.kind, group: result.issue.group, message: result.issue.message });
    } else {
      report.outcomes.push({ sourceId: source.id, name: sourceDisplayName(source), kind: source.kind, group: "checking", message: "" });
    }
  }
  saveSources();
  renderSourceList();
  renderImportReport(report);
  const checking = report.outcomes.filter((item) => item.group === "checking").length;
  notice(`已保存 ${report.added.length} 个新播放源${checking ? `，正在后台检测 ${checking} 个` : ""}`, false, 3200);
  state.homeCache = null;
  loadHome(true).catch(() => { });
  startImportProbes(report)
    .then(() => { state.homeCache = null; })
    .catch(() => { });
  return report;
}

async function importConfigText(text, label = "配置") {
  if (textLooksLikeScript(text)) {
    const trimmed = String(text).trim();
    const descriptor = /^WBXJS1\./.test(trimmed)
      ? { kind: "js", enc: trimmed, name: "", autoName: true }
      : { kind: "js", script: text, name: "", autoName: true };
    return importDescriptors([descriptor], label);
  }
  return importDescriptors(parseSourceText(text), label);
}

async function addSourceFromUI() {
  const input = $("#sourceUrl");
  const url = normalizeUrl(input.value);
  if (!url) { notice("播放源地址格式不正确", true); return; }
  const kind = guessKindFromUrl(url);
  if (kind === "js") {
    input.value = "";
    try { await importDescriptors([{ url, kind: "js", name: "", autoName: true }], "JS 源"); }
    catch (error) { notice(error.message || String(error), true, 5000); }
    return;
  }
  try {
    const source = addSource(url, "", kind);
    input.value = "";
    renderSourceList();
    notice("正在测试 " + source.name + "…", false, 2000);
    await probeSource(source);
    renderSourceList();
    const health = state.health.get(source.id);
    const info = sourceStatusInfo(source);
    if (info.status === "ok") {
      notice(`${source.name} 已添加，共 ${health.classes || 0} 个分类`, false, 3000);
      state.homeCache = null;
      await loadHome(true);
    } else {
      notice(`${source.name} 已保存但未通过检测：${info.label}${info.message ? " · " + shortHealthMessage(info.message) : ""}（已自动停用）`, true, 5200);
    }
  } catch (error) {
    notice(error.message || String(error), true);
  }
}

async function fetchText(url, timeout = 20) {
  const normalized = normalizeUrl(url);
  if (!normalized) throw new Error("地址格式不正确");
  const raw = await window.__nativeAsync(JSON.stringify({
    method: "request",
    params: { url: normalized, method: "GET", headers: { "User-Agent": UA, "Accept": "application/json,text/plain,*/*" }, proxy: "global", timeout }
  }));
  const response = JSON.parse(raw);
  if (response.statusCode < 200 || response.statusCode >= 400) throw new Error("HTTP " + response.statusCode);
  return String(response.data || "");
}

async function importConfigFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  const descriptors = [];
  const failed = [];
  for (const file of list) {
    const name = String(file.name || "");
    try {
      const text = await file.text();
      const trimmed = text.trim();
      if (/\.(webox\.)?enc$/i.test(name) || /^WBXJS1\./.test(trimmed)) {
        if (!/^WBXJS1\./.test(trimmed)) throw new Error("不是有效的 WeBox 加密脚本");
        descriptors.push({ kind: "js", enc: trimmed, fileName: name, name: name.replace(/\.webox\.enc$/i, "").replace(/\.enc$/i, ""), autoName: true });
      } else if (/WeBox\.define\s*\(/.test(text) || /WidgetMetadata\s*=/.test(text) || (/getCards\s*\(/.test(text) && /getPlayinfo\s*\(/.test(text))) {
        descriptors.push({ kind: "js", script: text, fileName: name, name: name.replace(/\.webox\.js$/i, "").replace(/\.js$/i, ""), autoName: true });
      } else if (/\.(m3u|m3u8)$/i.test(name) || (/\.txt$/i.test(name) && /#EXTINF|#EXTM3U/i.test(text))) {
        if (!/#EXTM3U|#EXTINF|^https?:\/\//m.test(text)) throw new Error("不是有效的直播清单");
        descriptors.push({ kind: "live", playlist: text, fileName: name, name: name.replace(/\.(m3u|m3u8|txt)$/i, ""), autoName: true });
      } else if (/\.js$/i.test(name)) {
        let message = "未识别的 JS 脚本格式";
        if (/csp_[A-Za-z0-9_]+|CSP_/i.test(text)) message = "TVBox CSP 规则源暂不支持";
        else if (/drpy|DrPy|rule\.js/i.test(text)) message = "DrPy 规则源暂不支持";
        throw Object.assign(new Error(message), { group: "unsupported" });
      } else {
        const parsed = parseSourceText(text);
        if (!parsed.length) throw new Error("文件里没有找到播放源");
        parsed.forEach((descriptor) => descriptors.push(descriptor));
      }
    } catch (error) {
      failed.push({ name: name || "文件", group: error?.group || "format", error: error?.message || String(error) });
    }
  }
  await importDescriptors(descriptors, "本地配置", failed);
}

async function importSubscriptionFromUI() {
  const input = $("#subscriptionUrl");
  const url = normalizeUrl(input.value);
  if (!url) { notice("先粘贴订阅地址", true, 2500); return; }
  const button = $("#importSubscription");
  button.disabled = true;
  button.textContent = "导入中";
  try {
    notice("正在下载订阅…", false, 2000);
    const text = await fetchText(url, 25);
    let descriptors;
    if (textLooksLikeScript(text)) {
      const trimmed = text.trim();
      descriptors = [/^WBXJS1\./.test(trimmed)
        ? { kind: "js", enc: trimmed, url, name: "", autoName: true }
        : { kind: "js", script: text, url, name: "", autoName: true }];
    } else {
      descriptors = parseSourceText(text);
      if (!descriptors.length) {
        const kind = guessKindFromUrl(url);
        if (kind === "js") descriptors.push({ url, kind: "js", name: "", autoName: true });
      }
    }
    await importDescriptors(descriptors, "订阅");
    input.value = "";
  } catch (error) {
    notice("订阅导入失败：" + (error?.message || error), true, 5000);
  } finally {
    button.disabled = false;
    button.textContent = "导入订阅";
  }
}

async function testAllSources() {
  const button = $("#testAll");
  const targets = enabledSources();
  if (!targets.length) { notice("没有已启用的播放源", true); return; }
  button.disabled = true;
  button.textContent = "检测中";
  let done = 0;
  let okCount = 0;
  const total = targets.length;
  const workers = Array.from({ length: Math.min(3, targets.length) }, async () => {
    while (targets.length) {
      const source = targets.shift();
      if (!source) break;
      const ok = await probeSource(source);
      if (ok) okCount++;
      done++;
      button.textContent = `检测 ${done}/${total}`;
      renderSourceList();
    }
  });
  await Promise.all(workers);
  button.disabled = false;
  button.textContent = "全部测速";
  const failed = total - okCount;
  notice(`检测完成：${okCount} 个可加载${failed ? ` · ${failed} 个需处理（已自动停用）` : ""}`, failed > 0, 4200);
}

/* ---------------- events ---------------- */

function bindEvents() {
  window.addEventListener("browsefilterschange", () => {
    state.browseFilters = window.__browseFilters || state.browseFilters;
    if (state.currentView !== "category") return;
    if (state.browseRawCategory === state.currentCategory && Array.isArray(state.browseRawItems) && state.browseRawItems.length) {
      const matchedCount = renderBrowseFromMemory();
      const f = readBrowseFilters();
      const hasDimFilter = ["形式", "频道", "类型", "地区", "语言", "年份", "状态"].some((d) => f[d] && f[d] !== "不限" && f[d] !== "全部");
      if (hasDimFilter && matchedCount < 12) loadBrowse(true);
      return;
    }
    loadBrowse(true);
  });
  document.addEventListener("click", (event) => {
    const brand = event.target.closest(".brand");
    if (brand) { event.preventDefault(); setView("home"); return; }
    const close = event.target.closest("[data-close]");
    if (close) {
      const id = close.dataset.close;
      if (id === "player") closePlayer();
      else $("#" + id)?.classList.add("hidden");
      return;
    }
    const rawNav = event.target.closest("[data-view],[data-nav]");
    const nav = rawNav && rawNav !== document.body && rawNav !== document.documentElement ? rawNav : null;
    if (nav) {
      event.preventDefault();
      const view = nav.dataset.view || nav.dataset.nav || "home";
      const category = nav.dataset.category || nav.dataset.cat || (view === "category" ? "电影" : "");
      setView(view, category);
      return;
    }
  });

  $("#searchForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const scope = searchScopeFor(state.currentView);
    if (scope === "history" || scope === "favorites") { applyLocalFilterSubmit(); return; }
    if (scope === "settings") return;
    runSearch($("#q").value);
  });
  $("#q").addEventListener("input", (event) => {
    if (searchScopeFor(state.currentView) === "global") {
      state.searchKeyword = String(event.target.value || "").trim();
    }
  });
  $("#q").addEventListener("search", (event) => {
    const scope = searchScopeFor(state.currentView);
    if (!event.target.value && scope === "global") state.searchKeyword = "";
    if (scope !== "history" && scope !== "favorites") return;
    if (!event.target.value) applyLocalFilterSubmit();
  });
  document.addEventListener("keydown", (event) => {
    if (document.body.classList.contains("player-mode")) return;
    const tag = String(event.target?.tagName || "").toUpperCase();
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(tag);
    if (event.key === "/" && !typing) {
      if (searchScopeFor(state.currentView) === "settings") return;
      event.preventDefault();
      $("#q").focus();
      $("#q").select();
    } else if (event.key === "Escape" && document.activeElement === $("#q")) {
      $("#q").value = "";
      if (searchScopeFor(state.currentView) === "global") state.searchKeyword = "";
      if (searchScopeFor(state.currentView) === "history" || searchScopeFor(state.currentView) === "favorites") {
        state.localFilter = "";
        applyLocalFilterSubmit();
      }
      $("#q").blur();
    }
  });
  $("#refreshBtn").addEventListener("click", () => {
    state.homeCache = null;
    homeMemoryCache.clear();
    sourceBrowseCache.clear();
    if (state.currentView === "home") loadHome(true);
    else if (state.currentView === "category") {
      categoryMemoryCache.delete(state.currentCategory);
      loadBrowse(true, true);
    } else if (state.currentView === "search") {
      searchMemoryCache.delete(state.searchKeyword);
      runSearch(state.searchKeyword);
    } else notice("已刷新", false, 1200);
  });
  $("#moreBtn").addEventListener("click", () => loadBrowse(false));
  if (typeof IntersectionObserver === "function" && $("#more")) {
    const moreObs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && document.body.dataset.view === "category" && state.browseHasMore && !state.browseLoading) {
        loadBrowse(false);
      }
    }, { root: $("#main") || null, rootMargin: "700px 0px" });
    moreObs.observe($("#more"));
  }
  $("#batchToggle").addEventListener("click", () => {
    if (state.currentView !== "history" && state.currentView !== "favorites") return;
    state.batchMode = !state.batchMode;
    state.selectedKeys.clear();
    if (state.currentView === "history") renderHistory();
    else renderFavorites();
  });
  $("#batchSelectAll").addEventListener("click", () => {
    if (state.selectedKeys.size === state.batchKeys.length) state.selectedKeys.clear();
    else state.batchKeys.forEach((key) => state.selectedKeys.add(key));
    if (state.currentView === "history") renderHistory();
    else renderFavorites();
  });
  $("#batchDelete").addEventListener("click", batchDeleteSelected);
  $("#batchDone").addEventListener("click", () => {
    state.batchMode = false;
    state.selectedKeys.clear();
    if (state.currentView === "history") renderHistory();
    else renderFavorites();
  });

  $("#detailPlay").addEventListener("click", () => {
    if (!state.detail || !state.detail.candidates?.length) {
      notice("当前暂无可用播放源，可点击「找片源」跨源检索", true, 2400);
      return;
    }
    beginPlayback(state.detail.lineIndex || 0, 0);
  });
  $("#detailFavorite").addEventListener("click", () => {
    if (!state.detail) return;
    toggleFavorite(state.detail.item);
    if (state.detail.candidates?.length) {
      renderDetail();
    } else {
      const fav = isFavorite(state.detail.item);
      $("#detailFavorite").classList.toggle("on", fav);
      $("#detailFavorite span").textContent = fav ? "已收藏" : "收藏";
    }
  });
  $("#playerFavorite").addEventListener("click", () => {
    if (!state.detail) return;
    toggleFavorite(state.detail.item);
    renderPlayerFavorite();
  });
  $("#sourceSelect").addEventListener("change", (event) => {
    if (!state.detail) return;
    state.detail.candidateIndex = Number(event.target.value) || 0;
    state.detail.lineIndex = 0;
    renderDetail();
  });
  $("#lineSelect").addEventListener("change", (event) => {
    if (!state.detail) return;
    state.detail.lineIndex = Number(event.target.value) || 0;
    renderEpisodeButtons(state.detail.candidates[state.detail.candidateIndex], state.detail.lineIndex);
  });
  $("#detail").addEventListener("click", (event) => { if (event.target.id === "detail") $("#detail").classList.add("hidden"); });

  $("#playerLine").addEventListener("change", (event) => {
    if (!state.play || !state.detail) return;
    const lineIndex = Number(event.target.value) || 0;
    if (state.play.episodeIndex >= (state.detail.candidates[state.detail.candidateIndex].lines[lineIndex]?.episodes.length || 0)) {
      notice("这条线路没有对应的集数", true);
      $("#playerLine").value = String(state.play.lineIndex);
      return;
    }
    const resumeAt = Number($("#video").currentTime) || 0;
    beginPlayback(lineIndex, state.play.episodeIndex, resumeAt);
  });
  $("#playerSource").addEventListener("change", (event) => {
    if (!state.play || !state.detail) return;
    const index = Number(event.target.value) || 0;
    const resumeAt = Number($("#video").currentTime) || 0;
    state.detail.candidateIndex = index;
    const candidate = state.detail.candidates[index];
    const ep = Math.min(state.play.episodeIndex, (candidate.lines[0]?.episodes.length || 1) - 1);
    beginPlayback(0, ep, resumeAt);
  });
  $("#prevEpisode").addEventListener("click", () => stepEpisode(-1));
  $("#nextEpisode").addEventListener("click", () => stepEpisode(1));
  $("#playToggle").addEventListener("click", togglePlay);
  $("#bigPlay").addEventListener("click", togglePlay);
  $("#video").addEventListener("click", togglePlay);
  $("#speed").addEventListener("change", (event) => {
    const speed = Number(event.target.value) || 1;
    $("#video").playbackRate = speed;
    localStorage.setItem(STORE.speed, String(speed));
  });
  $("#qualitySelect").addEventListener("change", (event) => {
    if (!state.hls) return;
    const level = Number(event.target.value);
    state.hls.currentLevel = Number.isFinite(level) ? level : -1;
    $("#playState").textContent = level < 0 ? "自动画质" : "已切换画质";
    revealControls();
  });
  const seekEl = $("#seek");
  const clearSeekFlag = () => { if (state.play) state.play.isSeeking = false; };
  seekEl.addEventListener("pointerdown", () => { if (state.play) state.play.isSeeking = true; });
  seekEl.addEventListener("pointerup", clearSeekFlag);
  seekEl.addEventListener("blur", clearSeekFlag);
  seekEl.addEventListener("input", (event) => {
    const video = $("#video");
    const rawDur = Number.isFinite(video.duration) ? video.duration : 0;
    const vDur = state.play?.virtualDuration || 0;
    const duration = (vDur > 0 && (rawDur <= 0 || rawDur < vDur - 2)) ? vDur : rawDur;
    if (duration <= 0) return;
    if (state.play) state.play.isSeeking = true;
    const percent = Number(event.target.value) || 0;
    const targetSec = percent / 100 * duration;
    if (!state.play?.remuxBaseUrl && video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0) {
      try { video.currentTime = Math.min(video.duration - 0.1, targetSec); } catch { }
    }
    event.target.style.setProperty("--progress", percent + "%");
    $("#playerTime").textContent = formatTime(targetSec) + " / " + formatTime(duration);
  });
  seekEl.addEventListener("change", (event) => {
    clearSeekFlag();
    const video = $("#video");
    const rawDur = Number.isFinite(video.duration) ? video.duration : 0;
    const vDur = state.play?.virtualDuration || 0;
    const duration = (vDur > 0 && (rawDur <= 0 || rawDur < vDur - 2)) ? vDur : rawDur;
    if (duration <= 0) return;
    const percent = Number(event.target.value) || 0;
    const targetSec = percent / 100 * duration;
    if (state.play?.remuxBaseUrl && vDur > 0) {
      state.play.seekOffset = targetSec;
      event.target.style.setProperty("--buffered", "0%");
      showBuffering(true);
      video.src = state.play.remuxBaseUrl + "?ss=" + targetSec.toFixed(1);
      video.load();
      video.play().catch(() => { });
    } else if (Number.isFinite(video.duration) && video.duration > 0) {
      try { video.currentTime = Math.min(video.duration - 0.1, targetSec); } catch { }
    }
  });
  $("#volume").addEventListener("input", (event) => {
    const video = $("#video");
    video.volume = Number(event.target.value);
    video.muted = video.volume === 0;
    localStorage.setItem("meihao.volume", String(video.volume));
    refreshPlayUi();
  });
  $("#muteToggle").addEventListener("click", () => {
    const video = $("#video");
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = .7;
    } else {
      video.muted = true;
    }
    localStorage.setItem("meihao.volume", String(video.volume));
    refreshPlayUi();
  });
  const syncEdgeHandle = () => {
    const shell = $(".player-shell");
    const epToggle = $("#epToggle");
    const edge = $("#asideEdgeHandle");
    if (!edge) return;
    const collapsed = !!(epToggle?.checked || shell?.classList.contains("player-window-full"));
    edge.textContent = collapsed ? "‹" : "›";
    edge.title = collapsed ? "打开侧边栏" : "收起侧边栏";
  };
  const playerMain = $(".player-main");
  if (playerMain) {
    playerMain.addEventListener("mousemove", (event) => {
      const rect = playerMain.getBoundingClientRect();
      playerMain.classList.toggle("edge-hot", rect.right - event.clientX <= 48);
    });
    playerMain.addEventListener("mouseleave", (event) => {
      if (event.relatedTarget && $("#asideEdgeHandle")?.contains(event.relatedTarget)) return;
      playerMain.classList.remove("edge-hot");
    });
  }
  $("#asideEdgeHandle")?.addEventListener("click", () => {
    const shell = $(".player-shell");
    const epToggle = $("#epToggle");
    if (shell?.classList.contains("player-window-full")) {
      shell.classList.remove("player-window-full");
      document.body.classList.remove("player-window-full-active");
      $("#windowFullBtn")?.classList.remove("active");
      if (epToggle) epToggle.checked = false;
    } else if (epToggle) {
      epToggle.checked = !epToggle.checked;
    }
    syncEdgeHandle();
    revealControls();
  });
  $("#windowFullBtn")?.addEventListener("click", () => {
    const shell = $(".player-shell");
    const btn = $("#windowFullBtn");
    if (!shell) return;
    const on = shell.classList.toggle("player-window-full");
    document.body.classList.toggle("player-window-full-active", on);
    btn?.classList.toggle("active", on);
    try { window.__hostCall?.("window.toggleMaximize"); } catch { }
    syncEdgeHandle();
    revealControls();
  });
  $("#playerMoreBtn")?.addEventListener("click", (event) => {
    event.stopPropagation();
    const menu = $("#playerMoreMenu");
    const btn = $("#playerMoreBtn");
    if (!menu) return;
    const open = menu.classList.toggle("hidden") === false;
    btn?.setAttribute("aria-expanded", String(open));
    revealControls();
  });
  document.addEventListener("click", (event) => {
    const menu = $("#playerMoreMenu");
    const btn = $("#playerMoreBtn");
    if (!menu || menu.classList.contains("hidden")) return;
    if (!menu.contains(event.target) && !btn?.contains(event.target) && !event.target.closest("#subPopMenu")) {
      menu.classList.add("hidden");
      btn?.setAttribute("aria-expanded", "false");
    }
  });
  $("#fullscreenBtn").addEventListener("click", () => {
    const shell = $(".player-shell");
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else shell?.requestFullscreen?.().catch(() => notice("当前环境不支持全屏", true));
  });
  document.addEventListener("fullscreenchange", () => {
    const isFs = !!document.fullscreenElement;
    const epToggle = $("#epToggle");
    if (isFs && epToggle) epToggle.checked = true;
    $("#fullscreenBtn")?.classList.toggle("active", isFs);
    if ($("#fullscreenBtn")) $("#fullscreenBtn").title = isFs ? "退出显示器全屏" : "显示器全屏";
    syncEdgeHandle();
    revealControls();
  });
  chrome?.webview?.addEventListener?.("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "fullscreenChanged") {
      $("#fullscreenBtn")?.classList.toggle("active", !!data.fullscreen);
      if ($("#fullscreenBtn")) $("#fullscreenBtn").title = data.fullscreen ? "退出显示器全屏" : "显示器全屏";
      revealControls();
    } else if (data.type === "catalogProgress" && data.error) {
      const now = Date.now();
      if (!window.__catalogProgressAt || now - window.__catalogProgressAt > 8000) {
        window.__catalogProgressAt = now;
        notice("部分首页分区加载失败", true, 3200);
      }
    }
  });
  if (!document.pictureInPictureEnabled) $("#pipBtn").classList.add("hidden");
  $("#pipBtn").addEventListener("click", async () => {
    const video = $("#video");
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (video.readyState >= 1) await video.requestPictureInPicture();
      else notice("视频还没有准备好", false, 1800);
    } catch { notice("画中画启动失败", true, 2200); }
  });
  $("#video").addEventListener("dblclick", () => {
    const stage = $("#videoStage");
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else stage.requestFullscreen?.().catch(() => {});
  });
  $("#player").addEventListener("mousemove", revealControls);
  $("#player").addEventListener("click", revealControls);
  document.addEventListener("keydown", (event) => {
    if ($("#player").classList.contains("hidden")) return;
    const tag = String(event.target?.tagName || "").toUpperCase();
    if (["INPUT", "SELECT", "TEXTAREA"].includes(tag)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
      closePlayer();
      return;
    }
    if (event.key === " " || event.code === "Space") { event.preventDefault(); togglePlay(); }
    else if (event.key === "ArrowRight") { event.preventDefault(); $("#video").currentTime += 10; revealControls(); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); $("#video").currentTime -= 10; revealControls(); }
    else if (event.key === "ArrowUp") { event.preventDefault(); $("#video").volume = Math.min(1, $("#video").volume + .1); refreshPlayUi(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); $("#video").volume = Math.max(0, $("#video").volume - .1); refreshPlayUi(); }
    else if (event.key.toLowerCase() === "f") { event.preventDefault(); $("#fullscreenBtn").click(); }
    else if (event.key.toLowerCase() === "m") { event.preventDefault(); $("#muteToggle").click(); }
    else if (event.key.toLowerCase() === "p") { event.preventDefault(); $("#pipBtn").click(); }
  });

  $("#video").addEventListener("playing", () => {
    showBuffering(false);
    refreshPlayUi();
    revealControls();
    $("#playState").textContent = state.play ? `${state.play.lineIndex + 1} 线路 · ${state.play.episodeIndex + 1} 集` : "";
  });
  $("#video").addEventListener("waiting", () => showBuffering(true));
  $("#video").addEventListener("canplay", () => showBuffering(false));
  $("#video").addEventListener("loadedmetadata", updateTimeUi);
  $("#video").addEventListener("durationchange", updateTimeUi);
  $("#video").addEventListener("progress", updateTimeUi);
  $("#video").addEventListener("pause", () => {
    if (state.play) $("#playState").textContent = "已暂停";
    $(".player-shell")?.classList.remove("controls-hidden");
    clearTimeout(controlTimer);
    refreshPlayUi();
  });
  $("#video").addEventListener("timeupdate", () => {
    updateTimeUi();
    if (!state.play) return;
    const now = Date.now();
    if (!state.play.lastSave || now - state.play.lastSave > 5000) {
      state.play.lastSave = now;
      saveHistory();
    }
    const video = $("#video");
    const dur = Number.isFinite(video.duration) ? video.duration : 0;
    const isLive = !!(state.detail?.item?.isLive || state.detail?.candidates?.[state.detail?.candidateIndex]?.detail?._isLive);
    if (!isLive && !state.play.prefetchedNext && dur > 60 && dur - (video.currentTime || 0) <= 30) {
      state.play.prefetchedNext = true;
      const cand = state.detail?.candidates?.[state.detail?.candidateIndex];
      const nextEp = cand?.lines?.[state.play.lineIndex]?.episodes?.[state.play.episodeIndex + 1];
      if (nextEp && nextEp.jsLink && !nextEp.url) {
        resolveJsEpisode(cand.source, nextEp).catch(() => { });
      }
    }
  });
  $("#video").addEventListener("ended", () => {
    try { window.dispatchEvent(new CustomEvent("meihao:video-ended")); } catch { }
    if (localStorage.getItem("meihao.autoAdvance") === "0") return;
    if (!state.play || !state.detail) return;
    const candidate = state.detail.candidates[state.detail.candidateIndex];
    const line = candidate.lines[state.play.lineIndex];
    if (line && state.play.episodeIndex + 1 < line.episodes.length) {
      notice("即将播放下一集", false, 1800);
      setTimeout(() => stepEpisode(1), 1800);
    }
  });

  $("#sourceUrl").addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); addSourceFromUI(); }
  });
  $("#addSource").addEventListener("click", addSourceFromUI);
  $("#sourceList").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const source = findSource(button.dataset.id);
    if (!source) return;
    const action = button.dataset.action;
    if (action === "login") {
      if (typeof window.__meihaoOpenSourceLogin === "function") {
        await window.__meihaoOpenSourceLogin(source, { direct: true });
      }
    } else if (action === "config") {
      await openSourceConfig(source);
    } else if (action === "test") {
      await refreshHealthOf(source);
    } else if (action === "retry") {
      await retrySource(source);
    } else if (action === "force") {
      await forceEnableSource(source);
    } else if (action === "reason") {
      const row = button.closest(".source-row");
      const reason = row && $(".source-reason", row);
      if (reason) reason.classList.toggle("hidden");
    } else if (action === "toggle") {
      if (source.enabled) {
        source.enabled = false;
        source.forceAttempt = false;
        saveSources();
        renderSourceList();
      } else {
        source.enabled = true;
        if (source.lastCheck) source.forceAttempt = true;
        saveSources();
        renderSourceList();
        probeSource(source).then(() => renderSourceList()).catch(() => { });
      }
      state.homeCache = null;
      if (state.currentView === "home") loadHome(true);
    } else if (action === "proxy") {
      source.useProxy = source.useProxy === true ? false : source.useProxy === false ? null : true;
      saveSources();
      renderSourceList();
      notice(source.useProxy === true ? "该源将强制走代理" : source.useProxy === false ? "该源将强制直连" : "该源已设为跟随智能分流/全局策略", false, 1800);
    } else if (action === "rename") {
      const name = window.prompt("播放源名称", source.name);
      if (name && name.trim()) {
        source.name = name.trim();
        saveSources();
        renderSourceList();
        state.homeCache = null;
      }
    } else if (action === "delete") {
      if (!(await confirmDialog("删除播放源", `删除播放源“${source.name}”？`, "删除"))) return;
      removeSource(source.id);
      renderSourceList();
      state.homeCache = null;
      notice("已删除播放源", false, 1800);
    }
  });
  $("#importConfigBtn").addEventListener("click", () => $("#configInput").click());
  $("#sourceFilter").addEventListener("input", (event) => {
    state.sourceFilter = String(event.target.value || "").trim();
    renderSourceList();
  });
  $("#sourceFilter").addEventListener("search", (event) => {
    if (!event.target.value) { state.sourceFilter = ""; renderSourceList(); }
  });
  $("#importSubscription").addEventListener("click", importSubscriptionFromUI);
  $("#subscriptionUrl").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); importSubscriptionFromUI(); } });
  $("#testAll").addEventListener("click", testAllSources);
  $("#configInput").addEventListener("change", async (event) => {
    try { await importConfigFiles(event.target.files); }
    catch (error) { notice(error.message || String(error), true, 5000); }
    event.target.value = "";
  });
  $("#clearHistory").addEventListener("click", () => {
    localStorage.removeItem(STORE.history);
    notice("观看记录已清空", false, 1800);
    if (state.currentView === "history") renderHistory();
  });
  $("#restoreBtn").addEventListener("click", async () => {
    for (const builtin of BUILTIN_SOURCES) {
      if (!state.sources.some((s) => s.url === builtin.url)) state.sources.push({ ...builtin });
    }
    saveSources();
    renderSourceList();
    await Promise.all(enabledSources().map(probeSource));
    renderSourceList();
    notice("默认片源已恢复", false, 2000);
  });
}

async function boot() {
  loadSources();
  ensureTmdbSource();
  try { dedupeStoredSources(); } catch (error) { logStep("dedupe stored sources failed: " + (error?.message || error)); }
  try { migrateHistoryRecords(); } catch (error) { logStep("migrate history failed: " + (error?.message || error)); }
  bindEvents();
  ensureHistoryPopover();
  $("#speed").value = localStorage.getItem(STORE.speed) || "1";
  $("#video").playbackRate = Number($("#speed").value) || 1;
  const savedVolumeRaw = localStorage.getItem("meihao.volume");
  const savedVolume = savedVolumeRaw === null ? NaN : Number(savedVolumeRaw);
  if (Number.isFinite(savedVolume) && savedVolume > 0) {
    $("#video").volume = Math.min(1, Math.max(0, savedVolume));
    $("#video").muted = false;
  } else {
    $("#video").volume = 1;
    $("#video").muted = false;
    localStorage.setItem("meihao.volume", "1");
  }
  $("#volume").value = String($("#video").volume);
  refreshPlayUi();
  renderSourceList();
  updateSearchScope();
  loadHome(true).catch((error) => {
    logStep("initial home failed: " + (error?.message || error));
    notice("首页加载失败：" + (error?.message || error), true, 5000);
  });
  setView("home");
  renderContinueWatching();
  ensureBuiltinJsSources().then(() => {
    updateDiscoveryLabel();
    renderSourceList();
  }).catch((error) => logStep("builtin sources failed: " + (error?.message || error)));
}

window.__meihao = {
  state,
  saveSources,
  renderSourceList,
  loadHome,
  setView,
  openDetail,
  bindPosterImage,
  openPlayer: beginPlayback,
  playUrl,
  closePlayer,
  notice,
  jsCall,
  jsMetadata,
  jsList,
  jsShell,
  isJsSource,
  saveSources,
  enabledSources,
  findSource,
  formatTime,
  readHistory,
  saveHistory,
  renderHistory,
  renderFavorites,
  toggleFavorite,
  runSearch,
  searchSource,
  probeSource,
  resolveJsEpisode,
  manifestToBlobUrl,
  beginPlayback,
  refreshPlayUi,
  dropJsSandbox,
  fetchText,
  normalizeItem,
  jsItemToLegacy,
  parseSourceText,
  importDescriptors,
  parseLivePlaylist,
  resolveM3uCatchupUrl,
  loadLiveCategory,
  loadBrowse,
  openTmdbDetail,
  updateDiscoveryLabel,
  updateSearchScope,
  tmdbGet,
  mergeItems,
  renderCards,
  removeSource,
  retrySource,
  forceEnableSource,
  refreshHealthOf,
  renderContinueWatching,
  renderEpisodeButtons,
  renderPlayerEpisodes,
  renderDetail,
  renderPlayerSources,
  renderPlayerLines,
  togglePlay,
  tryFailover,
  collectSameSourcePool,
  pickBestCandidateMatch,
  discoverExtraCandidates,
  categoryMatches,
  classifySearchCategory,
  fetchHeroBackdrop,
  renderBrowseFromMemory,
  readJson,
  writeJson,
  STORE
};

boot().catch((error) => {
  logStep("boot failed: " + (error?.stack || error));
  notice("启动失败：" + (error?.message || error), true, 8000);
});
