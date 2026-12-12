/* 莓好时光 · 动态海报取色沉浸氛围引擎 */
(function () {
  const $ = (s, root = document) => root.querySelector(s);
  const ACCENT_MODE_KEY = "meihao.colorAccentMode"; // dynamic | crimson | aurora

  const PRESETS = {
    crimson: {
      primary: "#e50914",
      hover: "#ff2a36",
      rgb: "229, 9, 20",
      glow: "#ff6b6b",
      glowRgb: "255, 107, 107",
      deep: "#120a0d",
      deepRgb: "18, 10, 13"
    },
    aurora: {
      primary: "#38bdf8",
      hover: "#60a5fa",
      rgb: "56, 189, 248",
      glow: "#34d399",
      glowRgb: "52, 211, 153",
      deep: "#0a131f",
      deepRgb: "10, 19, 31"
    }
  };

  const paletteCache = new Map();
  let lastHeroPalette = PRESETS.aurora;
  let activeExtractToken = 0;

  function getAccentMode() {
    return localStorage.getItem(ACCENT_MODE_KEY) || "dynamic";
  }

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [
      Math.round(hue2rgb(h + 1 / 3) * 255),
      Math.round(hue2rgb(h) * 255),
      Math.round(hue2rgb(h - 1 / 3) * 255)
    ];
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return [h, s, l];
  }

  function applyPalette(pal) {
    const p = pal || PRESETS.aurora;
    const root = document.documentElement.style;
    root.setProperty("--ambient-primary", p.primary);
    root.setProperty("--ambient-hover", p.hover);
    root.setProperty("--ambient-rgb", p.rgb);
    root.setProperty("--ambient-glow", p.glow);
    root.setProperty("--ambient-glow-rgb", p.glowRgb);
    root.setProperty("--ambient-deep", p.deep);
    root.setProperty("--ambient-deep-rgb", p.deepRgb);
    root.setProperty("--accent", p.primary);
    root.setProperty("--accent-hover", p.hover);
  }

  async function loadImageViaHost(url) {
    if (!url) return "";
    if (url.startsWith("data:")) return url;
    try {
      const raw = await window.__nativeAsync(JSON.stringify({
        method: "image.fetchAndDecode",
        params: { url }
      }));
      if (typeof raw === "string") {
        try { return JSON.parse(raw); } catch { return raw; }
      }
      return raw || "";
    } catch {
      return "";
    }
  }

  function analyzePixelsToPalette(img) {
    const canvas = document.createElement("canvas");
    const size = 24;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return PRESETS.aurora;
    ctx.drawImage(img, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;

    // 24 hue buckets (15 degrees each)
    const buckets = Array.from({ length: 24 }, () => ({ weight: 0, hSum: 0, sSum: 0 }));
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const [h, s, l] = rgbToHsl(r, g, b);
      if (l < 0.14 || l > 0.90 || s < 0.16) continue;
      const bucketIdx = Math.floor(h / 15) % 24;
      const weight = s * (1 - Math.abs(l - 0.52));
      buckets[bucketIdx].weight += weight;
      buckets[bucketIdx].hSum += h * weight;
      buckets[bucketIdx].sSum += s * weight;
    }

    const ranked = buckets
      .map((b, idx) => ({ ...b, idx }))
      .filter((b) => b.weight > 0)
      .sort((a, b) => b.weight - a.weight);

    if (!ranked.length) return PRESETS.aurora;

    const top = ranked[0];
    const primaryH = top.hSum / top.weight;
    const primaryS = Math.max(0.68, Math.min(0.92, (top.sSum / top.weight) * 1.15));
    const [pr, pg, pb] = hslToRgb(primaryH, primaryS, 0.58);
    const [hr, hg, hb] = hslToRgb(primaryH, Math.min(0.96, primaryS + 0.06), 0.65);

    // Secondary glow color: pick a distinct hue >= 45deg away, or shift +38deg
    const alt = ranked.find((b) => {
      const dh = Math.abs((b.hSum / b.weight) - primaryH);
      return dh > 45 && dh < 315;
    });
    const glowH = alt ? (alt.hSum / alt.weight) : (primaryH + 38) % 360;
    const [gr, gg, gb] = hslToRgb(glowH, 0.78, 0.56);

    // Deep tinted surface backdrop
    const [dr, dg, db] = hslToRgb(primaryH, 0.36, 0.09);

    const hex = (r, g, b) => "#" + [r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return {
      primary: hex(pr, pg, pb),
      hover: hex(hr, hg, hb),
      rgb: `${pr}, ${pg}, ${pb}`,
      glow: hex(gr, gg, gb),
      glowRgb: `${gr}, ${gg}, ${gb}`,
      deep: hex(dr, dg, db),
      deepRgb: `${dr}, ${dg}, ${db}`
    };
  }

  async function extractPalette(url) {
    if (!url) return PRESETS.aurora;
    if (paletteCache.has(url)) return paletteCache.get(url);

    const dataUrl = await loadImageViaHost(url);
    if (!dataUrl || !dataUrl.startsWith("data:image")) return PRESETS.aurora;

    const pal = await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try { resolve(analyzePixelsToPalette(img)); }
        catch { resolve(PRESETS.aurora); }
      };
      img.onerror = () => resolve(PRESETS.aurora);
      img.src = dataUrl;
    });

    if (paletteCache.size >= 64) {
      const firstKey = paletteCache.keys().next().value;
      if (firstKey) paletteCache.delete(firstKey);
    }
    paletteCache.set(url, pal);
    return pal;
  }

  async function updateAmbientFromUrl(url, isHero = true) {
    const mode = getAccentMode();
    if (mode === "crimson") { applyPalette(PRESETS.crimson); return; }
    if (mode === "aurora") { applyPalette(PRESETS.aurora); return; }

    const token = ++activeExtractToken;
    const pal = await extractPalette(url);
    if (token !== activeExtractToken) return;
    if (isHero) lastHeroPalette = pal;
    applyPalette(pal);
  }

  function injectAccentModeSetting() {
    const general = $("#group-general .ios-card");
    if (!general || $("#cfgColorAccentMode")) return;
    const row = document.createElement("div");
    row.className = "setting-row";
    row.innerHTML = `
      <div><b>沉浸氛围配色</b><span>随当前海报主色自动变换界面氛围与高亮色调</span></div>
      <select id="cfgColorAccentMode" class="mini-select">
        <option value="dynamic">跟随海报动态变色（推荐）</option>
        <option value="crimson">经典樱桃红</option>
        <option value="aurora">极光冰青蓝</option>
      </select>`;
    general.insertBefore(row, general.firstChild);
    const sel = $("#cfgColorAccentMode", row);
    sel.value = getAccentMode();
    sel.addEventListener("change", (e) => {
      localStorage.setItem(ACCENT_MODE_KEY, e.target.value);
      if (e.target.value === "crimson") applyPalette(PRESETS.crimson);
      else if (e.target.value === "aurora") applyPalette(PRESETS.aurora);
      else applyPalette(lastHeroPalette);
    });
  }

  function syncGridSurfaceClasses() {
    const grid = $("#grid");
    if (!grid) return;
    const view = document.body.dataset.view || "home";
    const cat = window.__meihao?.state?.currentCategory || "";
    const disc = localStorage.getItem("discovery_source") || "";
    const isLive = view === "category" && cat === "直播";
    const isAudio = view === "home" && /podcasts|radio/i.test(disc);
    grid.classList.toggle("live-grid-16x9", isLive);
    document.body.classList.toggle("discovery-audio-home", isAudio);
  }

  function wireSettingsAnchorNavigation() {
    const nav = $(".pc-settings-nav");
    const main = $("#main");
    if (!nav || !main || nav.dataset.wiredNav) return;
    nav.dataset.wiredNav = "1";

    const links = [...nav.querySelectorAll("a[href^='#']")];
    const setActiveLink = (href) => {
      links.forEach((a) => a.classList.toggle("active", a.getAttribute("href") === href));
    };
    if (links[0]) setActiveLink(links[0].getAttribute("href"));

    nav.addEventListener("mousedown", (e) => {
      if (e.target.closest("a[href^='#']")) e.preventDefault();
    });

    nav.addEventListener("click", (e) => {
      const a = e.target.closest("a[href^='#']");
      if (!a) return;
      e.preventDefault();
      a.blur();
      const targetId = a.getAttribute("href");
      const target = targetId ? $(targetId) : null;
      if (!target) return;
      setActiveLink(targetId);
      requestAnimationFrame(() => {
        const currentTarget = targetId ? $(targetId) : null;
        if (!currentTarget) return;
        const top = Math.max(0, currentTarget.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - 24);
        main.scrollTo({ top, behavior: "smooth" });
      });
    });

    main.addEventListener("scroll", () => {
      if (document.body.dataset.view !== "settings") return;
      const baseTop = main.getBoundingClientRect().top;
      let currentHref = links[0]?.getAttribute("href") || "";
      for (const a of links) {
        const t = $(a.getAttribute("href") || "");
        if (!t) continue;
        if (t.getBoundingClientRect().top - baseTop <= 130) {
          currentHref = a.getAttribute("href") || currentHref;
        }
      }
      if (currentHref) setActiveLink(currentHref);
    }, { passive: true });
  }

  function bootImmersive() {
    applyPalette(getAccentMode() === "crimson" ? PRESETS.crimson : PRESETS.aurora);
    injectAccentModeSetting();
    syncGridSurfaceClasses();
    wireSettingsAnchorNavigation();

    window.addEventListener("meihao:hero-change", (e) => {
      const url = e.detail?.imageUrl || e.detail?.item?.backdrop || e.detail?.item?.poster || "";
      if (url) updateAmbientFromUrl(url, true);
    });

    window.addEventListener("meihao:detail-open", (e) => {
      const item = e.detail?.detail?.item;
      const url = item?.backdrop || item?.poster || "";
      if (url) updateAmbientFromUrl(url, false);
    });

    // When closing detail, smoothly restore hero palette
    document.addEventListener("click", (e) => {
      if (e.target.closest('[data-close="detail"]') || e.target.id === "detail") {
        if (getAccentMode() === "dynamic") applyPalette(lastHeroPalette);
      }
    });

    window.addEventListener("meihao:view-change", (e) => {
      syncGridSurfaceClasses();
      if (e.detail?.view === "settings") {
        requestAnimationFrame(() => {
          injectAccentModeSetting();
          wireSettingsAnchorNavigation();
        });
      }
    });
    window.addEventListener("meihao:home-rendered", syncGridSurfaceClasses);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootImmersive);
  else bootImmersive();
})();
