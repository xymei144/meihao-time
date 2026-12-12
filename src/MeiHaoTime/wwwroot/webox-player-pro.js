/* 莓好时光 · WeBox 第3+4批播放专业引擎与内核模块
 * 涵盖：libmpv 原生双内核 / FFmpeg 转封装兼容 / 长按倍速与手势 HUD / 进度条时间气泡预览
 *      外挂字幕(SRT/VTT/ASS) / 选集紧凑网格 / 线路分辨率探测与记忆 / 红果原生弹幕 / 失败诊断浮层
 */
(function () {
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const api = () => window.__meihao;

  const ENGINE_MODE_KEY = "meihao.playerEngineMode"; // auto | web | ffmpeg | mpv
  const HWDEC_KEY = "meihao.mpvHwdec"; // auto-safe | no
  const COMPACT_EP_KEY = "meihao.compactEpisodes";
  const ROUTE_MEM_KEY = "meihao.routeMemory.v1";

  let mpvActive = false;
  let mpvPollId = 0;
  let mpvStatusCache = null;
  let hudTimer = 0;
  let holdSpeedTimer = 0;
  let holdingSpeed = false;
  let savedNormalRate = 1;
  let activeSubTrackUrl = "";
  let subOffsetSec = 0;
  let lastClickTime = 0;
  let lastClickX = 0;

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

  function getMpvStatus(refresh = false) {
    if (mpvStatusCache && !refresh) return mpvStatusCache;
    try { mpvStatusCache = hostSync("mpv.status"); }
    catch { mpvStatusCache = { available: false, ffmpegAvailable: false, engineMode: "auto", hwdec: "auto-safe" }; }
    return mpvStatusCache;
  }

  function getEngineMode() {
    return localStorage.getItem(ENGINE_MODE_KEY) || getMpvStatus()?.engineMode || "auto";
  }

  // =========================================================================
  // 1. 居中手势 HUD 提示层
  // =========================================================================
  function showHud(text, duration = 1200) {
    const stage = $("#videoStage");
    if (!stage) return;
    let hud = $("#playerGestureHud");
    if (!hud) {
      hud = document.createElement("div");
      hud.id = "playerGestureHud";
      hud.className = "player-gesture-hud hidden";
      stage.appendChild(hud);
    }
    hud.textContent = text;
    hud.classList.remove("hidden");
    clearTimeout(hudTimer);
    if (duration > 0) {
      hudTimer = setTimeout(() => hud.classList.add("hidden"), duration);
    }
  }

  function hideHud() {
    clearTimeout(hudTimer);
    $("#playerGestureHud")?.classList.add("hidden");
  }

  // =========================================================================
  // 2. 播放内核切换 + libmpv 原生渲染窗口绑定 + FFmpeg 容器兼容代理
  // =========================================================================
  function syncMpvBounds() {
    if (!mpvActive) return;
    const stage = $("#videoStage");
    if (!stage || $("#player")?.classList.contains("hidden")) {
      hostSync("mpv.setBounds", { x: 0, y: 0, width: 0, height: 0, visible: false });
      return;
    }
    const r = stage.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    // Leave bottom 62px uncovered so WebView2 HTML control bar remains interactive above/below
    const ctrlH = $(".player-shell")?.classList.contains("controls-hidden") ? 0 : 62;
    const topH = $(".player-shell")?.classList.contains("controls-hidden") ? 0 : 52;
    const h = Math.max(40, Math.round((r.height - ctrlH - topH) * dpr));
    hostSync("mpv.setBounds", {
      x: Math.round(r.left * dpr),
      y: Math.round((r.top + topH) * dpr),
      width: Math.round(r.width * dpr),
      height: h,
      visible: true
    });
  }

  function stopMpvSession() {
    if (mpvPollId) { clearInterval(mpvPollId); mpvPollId = 0; }
    window.__meihaoMpvClock = { active: false, position: 0, duration: 0 };
    if (mpvActive) {
      mpvActive = false;
      try { hostSync("mpv.hide"); } catch { }
    }
    document.body.classList.remove("mpv-mode");
  }

  function updateEngineButtonLabel() {
    const btn = $("#engineToggleBtn");
    if (!btn) return;
    const m = getEngineMode();
    const labels = { auto: "内核:自动", web: "内核:WEB", ffmpeg: "内核:FFmpeg", mpv: "内核:MPV" };
    btn.textContent = labels[m] || "内核:自动";
  }

  function shouldAutoRemux(url, episode) {
    if (!url || url.startsWith("blob:") || episode?.isCenc) return false;
    return /\.(mkv|flv|avi|rmvb|wmv|mov)(\?|$)/i.test(url);
  }

  function launchMpvSession(playTargetUrl, startAt, episode, stateLabel = "libmpv · 播放中") {
    const M = api();
    mpvActive = true;
    window.__meihaoMpvClock = { active: true, position: Number(startAt) || 0, duration: 0 };
    let lastMpvSaveAt = 0;
    document.body.classList.add("mpv-mode");
    hostSync("mpv.load", { url: playTargetUrl, headers: episode?.headers || {}, startAt: startAt || 0 });
    syncMpvBounds();
    $("#buffering")?.classList.add("hidden");
    $("#bigPlay")?.classList.add("hidden");
    $("#playState").textContent = stateLabel;
    mpvPollId = setInterval(() => {
      if (!mpvActive) return;
      const st = hostSync("mpv.state");
      if (!st?.active) return;
      const dur = Number(st.duration) || 0;
      const pos = Number(st.position) || 0;
      window.__meihaoMpvClock = { active: true, position: pos, duration: dur };
      const now = Date.now();
      if (!lastMpvSaveAt || now - lastMpvSaveAt > 5000) {
        lastMpvSaveAt = now;
        try { M?.saveHistory?.(); } catch { }
      }
      const pct = dur > 0 ? Math.min(100, pos / dur * 100) : 0;
      const seek = $("#seek");
      if (seek && !M?.state?.play?.isSeeking) {
        seek.value = String(pct);
        seek.style.setProperty("--progress", pct + "%");
      }
      if ($("#playerTime") && !M?.state?.play?.isSeeking) {
        $("#playerTime").textContent = M.formatTime(pos) + " / " + M.formatTime(dur);
      }
      if ($("#playToggle")) $("#playToggle").textContent = st.paused ? "▶" : "❚❚";
      if (st.width && st.height) $("#playState").textContent = `libmpv · ${st.width}×${st.height}`;
    }, 500);
    return { handled: true };
  }

  window.__meihaoBeforePlayUrl = function ({ url, startAt, candidate, lineIndex, episodeIndex }) {
    stopMpvSession();
    const status = getMpvStatus(true);
    const mode = getEngineMode();
    const episode = candidate?.lines?.[lineIndex]?.episodes?.[episodeIndex];
    const M = api();

    const forcedRemux = window.__meihaoForceNextRemux;
    window.__meihaoForceNextRemux = null;
    if (forcedRemux?.url) {
      $("#playState").textContent = "FFmpeg 兼容内核";
      return { url: forcedRemux.url, forceNonHls: true };
    }

    if (mode === "mpv" || (mode === "auto" && status.available && shouldAutoRemux(url, episode))) {
      if (!status.available) {
        M?.notice("当前未配置 libmpv-2.dll，已回退到内置播放内核", false, 2400);
      } else {
        try {
          return launchMpvSession(url, startAt, episode);
        } catch (err) {
          stopMpvSession();
          M?.notice("libmpv 启动失败，已回退：" + (err?.message || err), true, 3000);
        }
      }
    }

    if (mode === "ffmpeg" || (mode === "auto" && !status.available && status.ffmpegAvailable && shouldAutoRemux(url, episode))) {
      if (!status.ffmpegAvailable) {
        M?.notice("系统未找到 ffmpeg.exe，继续尝试原生播放", false, 2200);
      } else {
        try {
          const reg = hostSync("media.registerRemux", { url, headers: episode?.headers || {} });
          $("#playState").textContent = "FFmpeg 转封装兼容流";
          return { url: reg.url, forceNonHls: true };
        } catch (err) {
          M?.notice("FFmpeg 转封装失败：" + (err?.message || err), true, 3000);
        }
      }
    }
    return null;
  };

  window.__meihaoTryAutoEngineFallback = function ({ url, startAt, candidate, lineIndex, episodeIndex }) {
    const M = api();
    if (!M?.state?.play || getEngineMode() !== "auto") return false;
    if (M.state.play.autoEngineFallbackTried || mpvActive || M.state.play.remuxBaseUrl) return false;
    const episode = candidate?.lines?.[lineIndex]?.episodes?.[episodeIndex];
    const targetUrl = String(url || episode?.rawUrl || episode?.url || "");
    if (!/^https?:\/\//i.test(targetUrl)) return false;

    M.state.play.autoEngineFallbackTried = true;
    const status = getMpvStatus(true);
    const pos = Math.max(0, Number(startAt) || 0);

    if (status.available) {
      try {
        launchMpvSession(targetUrl, pos, episode, "libmpv · 自动适配中");
        M.notice("内置内核播放异常，已自动切换至 MPV 内核", false, 2800);
        return true;
      } catch {
        stopMpvSession();
      }
    }

    if (status.ffmpegAvailable && !episode?.isCenc) {
      try {
        const reg = hostSync("media.registerRemux", { url: targetUrl, headers: episode?.headers || {} });
        window.__meihaoForceNextRemux = { url: reg.url, sourceUrl: targetUrl };
        M.notice("内置内核播放异常，已自动切换至 FFmpeg 兼容内核", false, 2800);
        M.playUrl(targetUrl, pos, candidate, lineIndex, episodeIndex);
        return true;
      } catch { }
    }
    return false;
  };

  function wirePlayerEngineAndControls() {
    const controls = $("#playerControls");
    if (!controls || $("#engineToggleBtn")) return;

    const engBtn = document.createElement("button");
    engBtn.id = "engineToggleBtn";
    engBtn.type = "button";
    engBtn.className = "control-button";
    engBtn.title = "切换播放内核（自动 / WEB / FFmpeg / MPV）";
    engBtn.addEventListener("click", () => {
      const order = ["auto", "web", "ffmpeg", "mpv"];
      const cur = getEngineMode();
      const next = order[(order.indexOf(cur) + 1) % order.length];
      localStorage.setItem(ENGINE_MODE_KEY, next);
      try { hostSync("mpv.configure", { engineMode: next }); } catch { }
      updateEngineButtonLabel();
      const M = api();
      if (M?.state?.play && M?.state?.detail) {
        const curTime = mpvActive ? (hostSync("mpv.state")?.position || 0) : ($("#video")?.currentTime || 0);
        M.beginPlayback(M.state.play.lineIndex, M.state.play.episodeIndex, curTime);
      }
    });

    const subBtn = document.createElement("button");
    subBtn.id = "extSubBtn";
    subBtn.type = "button";
    subBtn.className = "control-button";
    subBtn.textContent = "外挂字幕";
    subBtn.title = "加载本地 SRT / VTT / ASS 字幕，或调整时间偏移";
    const subInput = document.createElement("input");
    subInput.id = "extSubInput";
    subInput.type = "file";
    subInput.accept = ".srt,.vtt,.ass,.ssa";
    subInput.hidden = true;
    controls.appendChild(subInput);

    subBtn.addEventListener("click", () => openSubtitleMenu(subInput));
    subInput.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      await applyLocalSubtitleFile(file);
    });

    const engSlot = $("#playerEngineSlot");
    if (engSlot) engSlot.appendChild(engBtn);
    else ($(".ctrl-right", controls) || controls).appendChild(engBtn);

    const subSlot = $("#playerSubMoreSlot");
    if (subSlot) subSlot.appendChild(subBtn);
    else ($("#aspectBtn")?.after(subBtn) || controls.appendChild(subBtn));

    updateEngineButtonLabel();

    // Forward basic controls to MPV when active
    $("#playToggle")?.addEventListener("click", (e) => {
      if (!mpvActive) return;
      e.stopImmediatePropagation();
      hostSync("mpv.command", { action: "toggle" });
    }, true);
    $("#seek")?.addEventListener("input", (e) => {
      if (!mpvActive) return;
      e.stopImmediatePropagation();
      const st = hostSync("mpv.state");
      if (st?.duration > 0) {
        hostSync("mpv.command", { action: "seek", value: String((Number(e.target.value) / 100) * st.duration) });
      }
    }, true);
    $("#speed")?.addEventListener("change", (e) => {
      if (!mpvActive) return;
      hostSync("mpv.command", { action: "speed", value: String(e.target.value) });
    });
    $("#volume")?.addEventListener("input", (e) => {
      if (!mpvActive) return;
      hostSync("mpv.command", { action: "volume", value: String(Math.round(Number(e.target.value) * 100)) });
    });

    window.addEventListener("resize", () => syncMpvBounds());
    new MutationObserver(() => {
      if (mpvActive) syncMpvBounds();
    }).observe($(".player-shell") || document.body, { attributes: true, attributeFilter: ["class"] });
  }

  // =========================================================================
  // 3. 外挂字幕解析（SRT / ASS / VTT + 偏移调整）
  // =========================================================================
  let lastRawSubtitleText = "";
  let lastSubtitleName = "";

  function convertToVtt(text, offsetSec = 0) {
    const shiftTime = (sec) => {
      const s = Math.max(0, sec + offsetSec);
      const hh = String(Math.floor(s / 3600)).padStart(2, "0");
      const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
      const ss = (s % 60).toFixed(3).padStart(6, "0");
      return `${hh}:${mm}:${ss}`;
    };
    const parseHMS = (str) => {
      const m = /(\d{1,2}):(\d{2}):(\d{2})[.,:](\d{2,3})/.exec(str.trim());
      if (!m) return 0;
      const ms = m[4].length === 2 ? Number(m[4]) * 10 : Number(m[4]);
      return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + ms / 1000;
    };

    const raw = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    if (/^\[Script Info\]/im.test(raw)) {
      // ASS / SSA Dialogue lines
      const cues = [];
      for (const line of raw.split("\n")) {
        if (!line.startsWith("Dialogue:")) continue;
        const parts = line.slice(9).split(",");
        if (parts.length < 10) continue;
        const start = shiftTime(parseHMS(parts[1]));
        const end = shiftTime(parseHMS(parts[2]));
        const body = parts.slice(9).join(",").replace(/\{[^}]*\}/g, "").replace(/\\N/gi, "\n").trim();
        if (body) cues.push(`${start} --> ${end}\n${body}`);
      }
      return "WEBVTT\n\n" + cues.join("\n\n");
    }

    if (/^WEBVTT/i.test(raw)) {
      if (!offsetSec) return raw;
      return raw.replace(/(\d{2}:\d{2}:\d{2}\.\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}\.\d{3})/g, (_, a, b) =>
        `${shiftTime(parseHMS(a))} --> ${shiftTime(parseHMS(b))}`);
    }

    // SRT
    const blocks = raw.split(/\n{2,}/);
    const cues = [];
    for (const b of blocks) {
      const lines = b.trim().split("\n");
      const timeIdx = lines.findIndex((l) => l.includes("-->"));
      if (timeIdx < 0) continue;
      const [a, c] = lines[timeIdx].split("-->");
      const body = lines.slice(timeIdx + 1).join("\n").trim();
      if (body) cues.push(`${shiftTime(parseHMS(a))} --> ${shiftTime(parseHMS(c))}\n${body}`);
    }
    return "WEBVTT\n\n" + cues.join("\n\n");
  }

  async function applyLocalSubtitleFile(file) {
    lastSubtitleName = file.name;
    lastRawSubtitleText = await file.text();
    subOffsetSec = 0;
    mountVttTrack();
    api()?.notice(`已加载外挂字幕：${file.name}`, false, 2200);
  }

  function mountVttTrack() {
    if (!lastRawSubtitleText) return;
    const video = $("#video");
    if (!video) return;
    clearExternalSubtitle(false);
    const vtt = convertToVtt(lastRawSubtitleText, subOffsetSec);
    activeSubTrackUrl = URL.createObjectURL(new Blob([vtt], { type: "text/vtt;charset=utf-8" }));
    const track = document.createElement("track");
    track.id = "meihaoExtTrack";
    track.kind = "subtitles";
    track.label = lastSubtitleName || "外挂字幕";
    track.srclang = "zh";
    track.src = activeSubTrackUrl;
    track.default = true;
    video.appendChild(track);
    requestAnimationFrame(() => {
      if (track.track) track.track.mode = "showing";
    });
  }

  function clearExternalSubtitle(clearRaw = true) {
    $("#meihaoExtTrack")?.remove();
    if (activeSubTrackUrl) { URL.revokeObjectURL(activeSubTrackUrl); activeSubTrackUrl = ""; }
    if (clearRaw) { lastRawSubtitleText = ""; lastSubtitleName = ""; subOffsetSec = 0; }
  }

  function openSubtitleMenu(subInput) {
    $("#subPopMenu")?.remove();
    const pop = document.createElement("div");
    pop.id = "subPopMenu";
    pop.className = "sub-pop-menu";
    pop.innerHTML = `
      <button type="button" class="mini-button" id="subPickFile">选择本地字幕 (SRT/VTT/ASS)</button>
      <div class="sub-offset-row">
        <span>同步偏移: ${subOffsetSec >= 0 ? "+" + subOffsetSec.toFixed(1) : subOffsetSec.toFixed(1)}s</span>
        <button type="button" class="mini-button" id="subMinus">-0.5s</button>
        <button type="button" class="mini-button" id="subPlus">+0.5s</button>
        <button type="button" class="mini-button danger" id="subClear">移除</button>
      </div>`;
    $("#videoStage").appendChild(pop);
    $("#subPickFile", pop).addEventListener("click", () => { pop.remove(); subInput.click(); });
    $("#subMinus", pop).addEventListener("click", () => { subOffsetSec -= 0.5; mountVttTrack(); pop.remove(); showHud(`字幕偏移 ${subOffsetSec.toFixed(1)}s`); });
    $("#subPlus", pop).addEventListener("click", () => { subOffsetSec += 0.5; mountVttTrack(); pop.remove(); showHud(`字幕偏移 +${subOffsetSec.toFixed(1)}s`); });
    $("#subClear", pop).addEventListener("click", () => { clearExternalSubtitle(true); pop.remove(); showHud("已关闭外挂字幕"); });
    setTimeout(() => {
      const closeOutside = (e) => {
        if (!pop.contains(e.target) && e.target.id !== "extSubBtn") {
          pop.remove();
          document.removeEventListener("click", closeOutside);
        }
      };
      document.addEventListener("click", closeOutside);
    }, 10);
  }

  // =========================================================================
  // 4. 长按倍速 / 滚轮音量 / 双击快进快退 / 进度条时间气泡预览
  // =========================================================================
  function wireGesturesAndSeekPreview() {
    const stage = $("#videoStage");
    const video = $("#video");
    if (!stage || !video || stage.dataset.proGestures) return;
    stage.dataset.proGestures = "1";

    // 长按左键 2x 倍速
    stage.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || e.target.closest("#playerControls, .player-header, .player-fail-overlay, .sub-pop-menu")) return;
      clearTimeout(holdSpeedTimer);
      holdingSpeed = false;
      holdSpeedTimer = setTimeout(() => {
        if (!api()?.state?.play) return;
        holdingSpeed = true;
        savedNormalRate = Number(video.playbackRate) || 1;
        if (mpvActive) hostSync("mpv.command", { action: "speed", value: "2" });
        else video.playbackRate = 2;
        showHud("▶▶ 2.0× 倍速播放中（松开恢复）", 0);
      }, 360);
    });
    const endHold = () => {
      clearTimeout(holdSpeedTimer);
      if (holdingSpeed) {
        holdingSpeed = false;
        if (mpvActive) hostSync("mpv.command", { action: "speed", value: String(savedNormalRate) });
        else video.playbackRate = savedNormalRate;
        showHud(`恢复 ${savedNormalRate}× 倍速`, 800);
      }
    };
    window.addEventListener("mouseup", endHold);
    window.addEventListener("blur", endHold);

    // 双击画面左右 25% 快退/快进 10 秒
    stage.addEventListener("dblclick", (e) => {
      if (e.target.closest("#playerControls, .player-header, .player-fail-overlay")) return;
      if (mpvActive || !Number.isFinite(video.duration) || video.duration <= 0) return;
      const rect = stage.getBoundingClientRect();
      const ratio = (e.clientX - rect.left) / rect.width;
      if (ratio < 0.25) {
        video.currentTime = Math.max(0, video.currentTime - 10);
        showHud("⏪ 快退 10 秒");
      } else if (ratio > 0.75) {
        video.currentTime = Math.min(video.duration, video.currentTime + 10);
        showHud("⏩ 快进 10 秒");
      }
    });

    // 滚轮调音量
    stage.addEventListener("wheel", (e) => {
      if ($("#player")?.classList.contains("hidden") || e.target.closest(".player-aside")) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      const next = Math.max(0, Math.min(1, (Number(video.volume) || 1) + delta));
      video.volume = next;
      video.muted = next === 0;
      localStorage.setItem("meihao.volume", String(next));
      if ($("#volume")) $("#volume").value = String(next);
      if (mpvActive) hostSync("mpv.command", { action: "volume", value: String(Math.round(next * 100)) });
      api()?.refreshPlayUi();
      showHud(`🔊 音量 ${Math.round(next * 100)}%`);
    }, { passive: false });

    // 长按右方向键 2x 倍速
    document.addEventListener("keydown", (e) => {
      if ($("#player")?.classList.contains("hidden")) return;
      if (e.key === "ArrowRight" && e.repeat && !holdingSpeed) {
        holdingSpeed = true;
        savedNormalRate = Number(video.playbackRate) || 1;
        video.playbackRate = 2;
        showHud("▶▶ 2.0× 倍速播放中", 0);
      }
    });
    document.addEventListener("keyup", (e) => {
      if (e.key === "ArrowRight" && holdingSpeed) endHold();
    });

    // 进度条悬浮时间气泡
    const seek = $("#seek");
    if (seek && !$("#seekPreviewBubble")) {
      const bubble = document.createElement("div");
      bubble.id = "seekPreviewBubble";
      bubble.className = "seek-preview-bubble hidden";
      $("#playerControls")?.appendChild(bubble);
      seek.addEventListener("mousemove", (e) => {
        const rawDur = Number.isFinite(video.duration) ? video.duration : 0;
        const vDur = api()?.state?.play?.virtualDuration || 0;
        const dur = mpvActive
          ? (hostSync("mpv.state")?.duration || 0)
          : ((vDur > 0 && (rawDur <= 0 || rawDur < vDur - 2)) ? vDur : rawDur);
        if (dur <= 0) { bubble.classList.add("hidden"); return; }
        const rect = seek.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const targetSec = dur * ratio;
        bubble.textContent = api()?.formatTime(targetSec) || "00:00";
        const hostRect = $("#playerControls").getBoundingClientRect();
        bubble.style.left = Math.max(20, Math.min(hostRect.width - 60, e.clientX - hostRect.left)) + "px";
        bubble.classList.remove("hidden");
      });
      seek.addEventListener("mouseleave", () => bubble.classList.add("hidden"));
    }
  }

  // =========================================================================
  // 5. 选集紧凑网格切换 + 线路分辨率探测 & 偏好记忆
  // =========================================================================
  function wireCompactEpisodesToggle() {
    const toggleFn = () => {
      const next = localStorage.getItem(COMPACT_EP_KEY) === "1" ? "0" : "1";
      localStorage.setItem(COMPACT_EP_KEY, next);
      const M = api();
      if (M?.state?.detail) {
        const cand = M.state.detail.candidates?.[M.state.detail.candidateIndex];
        if (!cand) return;
        M.renderEpisodeButtons(cand, M.state.detail.lineIndex || 0, M.state.play?.episodeIndex ?? -1);
        if (M.state.play) M.renderPlayerEpisodes(cand, M.state.play.lineIndex, M.state.play.episodeIndex);
      }
      $$("[data-compact-ep-btn]").forEach((b) => { b.textContent = next === "1" ? "标准视图" : "紧凑网格"; });
    };

    const dHead = $(".episode-heading");
    if (dHead && !$("#detailCompactEpBtn")) {
      const b = document.createElement("button");
      b.id = "detailCompactEpBtn";
      b.dataset.compactEpBtn = "1";
      b.type = "button";
      b.className = "mini-button";
      b.textContent = localStorage.getItem(COMPACT_EP_KEY) === "1" ? "标准视图" : "紧凑网格";
      b.addEventListener("click", toggleFn);
      dHead.appendChild(b);
    }

    const pHead = $(".aside-ep-head");
    if (pHead && !$("#playerCompactEpBtn")) {
      const b = document.createElement("button");
      b.id = "playerCompactEpBtn";
      b.dataset.compactEpBtn = "1";
      b.type = "button";
      b.className = "mini-button";
      b.textContent = localStorage.getItem(COMPACT_EP_KEY) === "1" ? "标准视图" : "紧凑网格";
      b.addEventListener("click", toggleFn);
      pHead.appendChild(b);
    }
  }

  function wireResolutionProbeAndRouteMemory() {
    const head = $(".episode-lines-head");
    if (head && !$("#probeResBtn")) {
      const btn = document.createElement("button");
      btn.id = "probeResBtn";
      btn.type = "button";
      btn.className = "mini-button";
      btn.textContent = "探测分辨率";
      btn.addEventListener("click", async () => {
        const M = api();
        const d = M?.state?.detail;
        if (!d) return;
        const cand = d.candidates?.[d.candidateIndex];
        if (!cand?.lines?.length) {
          M?.notice("当前暂无可探测的播放线路", true, 1800);
          return;
        }
        btn.disabled = true;
        btn.textContent = "探测中…";
        const sel = $("#lineSelect");
        for (let i = 0; i < cand.lines.length; i++) {
          const ep = cand.lines[i]?.episodes?.[0];
          if (!ep) continue;
          try {
            if (!ep.url) await M.resolveJsEpisode(cand.source, ep);
            const info = await hostAsync("media.probe", { url: ep.url, headers: ep.headers || {} });
            const resText = info.height ? `${info.height}p` : "";
            const frameTag = info.firstFrame ? "曾出首帧" : (info.ok ? "可用" : "不可用");
            const msText = info.ms ? `${info.ms}ms` : "";
            const opt = sel?.options?.[i];
            if (opt) opt.textContent = `${cand.lines[i].name} · ${[resText, frameTag, msText].filter(Boolean).join(" · ")}`;
          } catch { }
        }
        btn.disabled = false;
        btn.textContent = "探测完成";
      });
      head.appendChild(btn);
    }
  }

  function applyRouteMemory(detailState) {
    if (!detailState?.candidates?.length) return;
    if (!detailState?.item?.title || detailState.resumeRecord) return;
    const mem = readJson(ROUTE_MEM_KEY, {});
    const saved = mem[detailState.item.title];
    if (!saved) return;
    const cIdx = detailState.candidates.findIndex((c) => c.source.id === saved.sourceId);
    if (cIdx >= 0 && detailState.candidateIndex !== cIdx) {
      detailState.candidateIndex = cIdx;
      const cand = detailState.candidates[cIdx];
      detailState.lineIndex = Math.min(saved.lineIndex || 0, Math.max(0, cand.lines.length - 1));
      api()?.renderDetail();
    }
  }

  function saveRouteMemory() {
    const M = api();
    const d = M?.state?.detail;
    const p = M?.state?.play;
    if (!d?.item?.title || !p) return;
    const cand = d.candidates[d.candidateIndex];
    if (!cand) return;
    const mem = readJson(ROUTE_MEM_KEY, {});
    mem[d.item.title] = { sourceId: cand.source.id, lineIndex: p.lineIndex || 0, at: Date.now() };
    writeJson(ROUTE_MEM_KEY, mem);
  }

  // =========================================================================
  // 6. 红果原生弹幕集成 (__wbHongguoDanmakuPage)
  // =========================================================================
  async function tryLoadHongguoDanmaku(detail) {
    const cand = detail?.candidate;
    const source = cand?.source;
    if (!source || (source.id !== "dev.webox.hongguo" && source.manifest?.id !== "dev.webox.hongguo")) return;
    const ep = cand.lines?.[detail.lineIndex]?.episodes?.[detail.episodeIndex];
    if (!ep?.jsLink) return;
    try {
      const M = api();
      const res = await M.jsCall(source, "hongguoDanmakuPage", { link: ep.jsLink, page: 1 }, 15000);
      const rawList = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : (Array.isArray(res?.danmaku) ? res.danmaku : []));
      if (rawList.length && window.__meihaoDanmaku) {
        const mapped = rawList.map((d) => ({
          time: Number(d.time ?? d.timeSec ?? (Number(d.offsetMs || 0) / 1000)) || 0,
          mode: d.mode === "top" ? "top" : d.mode === "bottom" ? "bottom" : "scroll",
          color: d.color || "#ffffff",
          text: String(d.text || d.content || "").trim()
        })).filter((d) => d.text).sort((a, b) => a.time - b.time);
        window.__meihaoDanmaku.start(mapped);
        M.notice(`已加载红果原生弹幕 ${mapped.length} 条`, false, 2000);
      }
    } catch { }
  }

  // =========================================================================
  // 7. 播放失败诊断覆盖层 (PlayerFailureOverlay)
  // =========================================================================
  function showFailureOverlay(detail) {
    const stage = $("#videoStage");
    if (!stage) return;
    $("#playerFailOverlay")?.remove();
    const st = getMpvStatus(true);
    const reason = detail?.reason || "未知播放错误";
    const cand = detail?.candidate;
    const overlay = document.createElement("div");
    overlay.id = "playerFailOverlay";
    overlay.className = "player-fail-overlay";
    overlay.innerHTML = `
      <div class="pf-card">
        <div class="pf-title">播放诊断 · 无法起播</div>
        <div class="pf-reason">${esc(reason)}</div>
        <div class="pf-meta">当前来源：${esc(cand?.source?.name || "未知")} · 线路：${esc(cand?.lines?.[detail?.lineIndex || 0]?.name || "未知")}</div>
        <div class="pf-actions">
          <button type="button" class="primary-button" id="pfRetryCur">重试当前线路</button>
          <button type="button" class="secondary-button" id="pfNextLine">切换下一线路</button>
          ${st.ffmpegAvailable ? `<button type="button" class="secondary-button" id="pfUseFfmpeg">用 FFmpeg 转封装重播</button>` : ""}
          ${st.available ? `<button type="button" class="secondary-button" id="pfUseMpv">用 libmpv 内核重播</button>` : ""}
          <button type="button" class="mini-button" id="pfCopyDiag">复制诊断</button>
          <button type="button" class="mini-button" id="pfDismiss">关闭</button>
        </div>
      </div>`;
    stage.appendChild(overlay);

    const M = api();
    $("#pfDismiss", overlay).addEventListener("click", () => overlay.remove());
    $("#pfRetryCur", overlay).addEventListener("click", () => {
      overlay.remove();
      if (M?.state?.play) M.beginPlayback(M.state.play.lineIndex, M.state.play.episodeIndex, 0);
    });
    $("#pfNextLine", overlay).addEventListener("click", () => {
      overlay.remove();
      if (M?.state?.play) { M.state.play.failoverCount = 0; M.tryFailover("手动切换下一线路"); }
    });
    $("#pfUseFfmpeg", overlay)?.addEventListener("click", () => {
      overlay.remove();
      localStorage.setItem(ENGINE_MODE_KEY, "ffmpeg");
      updateEngineButtonLabel();
      if (M?.state?.play) M.beginPlayback(M.state.play.lineIndex, M.state.play.episodeIndex, 0);
    });
    $("#pfUseMpv", overlay)?.addEventListener("click", () => {
      overlay.remove();
      localStorage.setItem(ENGINE_MODE_KEY, "mpv");
      updateEngineButtonLabel();
      if (M?.state?.play) M.beginPlayback(M.state.play.lineIndex, M.state.play.episodeIndex, 0);
    });
    $("#pfCopyDiag", overlay).addEventListener("click", async () => {
      const info = `原因: ${reason}\n来源: ${cand?.source?.name}\n地址: ${detail?.url || ""}\n日志:\n${hostSync("diagnostics.read") || ""}`;
      try { await navigator.clipboard.writeText(info); M?.notice("已复制播放诊断信息", false, 1800); } catch { }
    });
  }

  // =========================================================================
  // 8. 设置页注入播放内核与 libmpv / FFmpeg 配置卡片
  // =========================================================================
  function injectEngineSettingsRow() {
    const pbCard = $("#playbackDanmakuGroup .ios-card");
    if (!pbCard || $("#cfgPlayerEngineMode")) return;
    const st = getMpvStatus(true);
    const mode = getEngineMode();
    const row = document.createElement("div");
    row.className = "setting-row";
    row.innerHTML = `
      <div>
        <b>双播放内核与硬件解码</b>
        <span id="mpvStatusDesc">libmpv: ${st.available ? "已就绪" : "未检测到"} · FFmpeg: ${st.ffmpegAvailable ? "已就绪" : "未检测到"}</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <select id="cfgPlayerEngineMode" class="mini-select">
          <option value="auto">自动选择（推荐）</option>
          <option value="web">仅 WebView2 内核</option>
          <option value="ffmpeg">FFmpeg 兼容转封装</option>
          <option value="mpv">libmpv 原生内核</option>
        </select>
        <select id="cfgMpvHwdec" class="mini-select">
          <option value="auto-safe">硬解优先</option>
          <option value="no">纯软解</option>
        </select>
        <button type="button" class="mini-button" id="pickMpvDllBtn">指定 libmpv-2.dll</button>
      </div>`;
    pbCard.insertBefore(row, pbCard.firstChild);

    $("#cfgPlayerEngineMode").value = mode;
    $("#cfgMpvHwdec").value = st.hwdec || "auto-safe";
    $("#cfgPlayerEngineMode").addEventListener("change", (e) => {
      localStorage.setItem(ENGINE_MODE_KEY, e.target.value);
      try { hostSync("mpv.configure", { engineMode: e.target.value }); } catch { }
      updateEngineButtonLabel();
    });
    $("#cfgMpvHwdec").addEventListener("change", (e) => {
      localStorage.setItem(HWDEC_KEY, e.target.value);
      try { hostSync("mpv.configure", { hwdec: e.target.value }); } catch { }
    });
    $("#pickMpvDllBtn").addEventListener("click", () => {
      const res = hostSync("mpv.pickDll");
      mpvStatusCache = null;
      const next = getMpvStatus(true);
      $("#mpvStatusDesc").textContent = `libmpv: ${next.available ? "已就绪 (" + next.dllPath + ")" : "未检测到"} · FFmpeg: ${next.ffmpegAvailable ? "已就绪" : "未检测到"}`;
      if (!res?.cancelled) {
        api()?.notice(res?.available ? "libmpv 加载成功！" : "所选 DLL 无效或缺少导出函数", !res?.available, 2800);
      }
    });
  }

  // =========================================================================
  // 9. 事件挂载
  // =========================================================================
  window.addEventListener("meihao:detail-open", (e) => {
    wireCompactEpisodesToggle();
    wireResolutionProbeAndRouteMemory();
    applyRouteMemory(e.detail?.detail);
  });

  window.addEventListener("meihao:player-open", (e) => {
    $("#playerFailOverlay")?.remove();
    clearExternalSubtitle(true);
    wirePlayerEngineAndControls();
    wireGesturesAndSeekPreview();
    wireCompactEpisodesToggle();
    tryLoadHongguoDanmaku(e.detail || {});
  });

  window.addEventListener("meihao:player-close", () => {
    stopMpvSession();
    clearExternalSubtitle(true);
    $("#playerFailOverlay")?.remove();
  });

  window.addEventListener("meihao:playback-error", (e) => {
    showFailureOverlay(e.detail || {});
  });

  window.addEventListener("meihao:view-change", (e) => {
    if (e.detail?.view === "settings") {
      requestAnimationFrame(() => injectEngineSettingsRow());
    }
  });

  function bootPro() {
    injectEngineSettingsRow();
    $("#video")?.addEventListener("playing", saveRouteMemory);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootPro);
  else bootPro();
})();
