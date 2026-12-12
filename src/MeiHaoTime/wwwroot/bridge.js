(function () {
  const pending = new Map();
  let nextId = 1;

  function logText(text) {
    try {
      if (window.chrome && chrome.webview && chrome.webview.hostObjects) {
        chrome.webview.hostObjects.sync.host.CallSync(
          JSON.stringify({ method: "app.log", params: { message: String(text) } }));
      }
    } catch { }
  }

  function methodOf(json) {
    try { return JSON.parse(json).method || "?"; } catch { return "?"; }
  }

  function nativeSync(json) {
    if (!window.chrome || !chrome.webview || !chrome.webview.hostObjects) {
      throw new Error("WebView2 host bridge is unavailable");
    }
    const method = methodOf(json);
    try {
      const result = chrome.webview.hostObjects.sync.host.CallSync(json);
      if (method !== "app.log") logText("sync ok " + method);
      return result;
    } catch (error) {
      logText("sync ERROR " + method + " " + (error?.message || error));
      throw error;
    }
  }

  function nativeAsync(json) {
    const method = methodOf(json);
    logText("async start " + method);
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, {
        resolve: (value) => { logText("async ok " + method); resolve(value); },
        reject: (error) => { logText("async ERROR " + method + " " + (error?.message || error)); reject(error); }
      });
      chrome.webview.postMessage({ id, request: json });
    });
  }

  chrome.webview.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg.id !== "number") return;
    const item = pending.get(msg.id);
    if (!item) return;
    pending.delete(msg.id);
    if (msg.error) item.reject(new Error(msg.error));
    else item.resolve(msg.result);
  });

  const rawConsole = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    debug: console.debug.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console)
  };

  function nativeLog(text) {
    try {
      const parsed = JSON.parse(text);
      const fn = rawConsole[parsed.level] || rawConsole.log;
      fn("[莓好时光]", parsed.message);
    } catch {
      rawConsole.log("[莓好时光]", text);
    }
  }

  window.__nativeSync = nativeSync;
  window.__nativeAsync = nativeAsync;
  window.__nativeLog = nativeLog;
  window.__nativeCryptoResource = () => "";
  window.__computeRun = (code, input, binaries, timeoutSeconds) => new Promise((resolve, reject) => {
    let worker;
    try { worker = new Worker("compute-worker.js"); }
    catch (error) { reject(error); return; }
    let done = false;
    const finish = (callback, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { worker.terminate(); } catch { }
      callback(value);
    };
    const timer = setTimeout(() => finish(reject, new Error("独立计算超时：" + Math.max(1, timeoutSeconds || 60))), Math.max(1000, (timeoutSeconds || 60) * 1000));
    worker.onmessage = (event) => {
      const data = event.data || {};
      if (data.ok) finish(resolve, JSON.stringify(data.value === undefined ? null : data.value));
      else finish(reject, new Error(String(data.error || "计算失败").slice(0, 512)));
    };
    worker.onerror = (event) => {
      try { event.preventDefault(); } catch { }
      finish(reject, new Error(String(event.message || "计算失败").slice(0, 512)));
    };
    worker.postMessage({ code: String(code), input: input === undefined ? null : input, binaries: binaries || {} });
  });
  window.__computeRunJson = (rawJson, timeoutSeconds) => {
    const payload = JSON.parse(rawJson);
    return window.__computeRun(payload.code, payload.input, payload.binaries, timeoutSeconds);
  };
  window.__domRun = (requestJson, timeoutSeconds) => new Promise((resolve, reject) => {
    let frame = document.getElementById("__domHost");
    const ensure = () => new Promise((ready, fail) => {
      if (frame && frame.dataset.ready === "1" && frame.contentWindow?.runDom) {
        ready(frame);
        return;
      }
      if (frame) {
        try { frame.remove(); } catch { }
        frame = null;
      }
      frame = document.createElement("iframe");
      frame.id = "__domHost";
      frame.src = "dom.html";
      frame.setAttribute("aria-hidden", "true");
      frame.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;visibility:hidden";
      document.body.appendChild(frame);
      const started = Date.now();
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ok) {
          frame.dataset.ready = "1";
          ready(frame);
        } else {
          try { frame.remove(); } catch { }
          frame = null;
          fail(new Error("DOM 验证容器加载失败"));
        }
      };
      const timer = setTimeout(() => done(false), 10000);
      let loading = null;
      const inject = async () => {
        try {
          const win = frame?.contentWindow;
          if (!win) return false;
          if (!String(win.location?.href || "").endsWith("/dom.html")) return false;
          if (win.document?.readyState !== "complete") return false;
          if (!win.runDom) {
            if (!loading) {
              loading = fetch("dom-host.js").then((r) => r.text())
                .then((source) => win.eval(source))
                .finally(() => { loading = null; });
            }
            await loading;
          }
          return typeof win.runDom === "function" && typeof win.domPoll === "function";
        } catch { return false; }
      };
      const tick = async () => {
        if (settled) return;
        if (await inject()) { done(true); return; }
        if (Date.now() - started > 10000) { done(false); return; }
        setTimeout(tick, 100);
      };
      setTimeout(tick, 0);
    });
    ensure().then((host) => {
      const win = host.contentWindow;
      const token = "dom-" + Date.now() + "-" + Math.random().toString(36).slice(2);
      const finish = (callback, value) => {
        try { host.remove(); } catch { }
        if (host === frame) frame = null;
        callback(value);
      };
      try { win.runDom(String(requestJson), token); }
      catch { finish(reject, new Error("DOM 验证启动失败")); return; }
      const deadline = Date.now() + Math.max(1000, (timeoutSeconds || 20) * 1000);
      const poll = () => {
        let reply = null;
        try { reply = win.domPoll(token); } catch { }
        if (reply) {
          try { finish(resolve, JSON.stringify(reply)); }
          catch { finish(reject, new Error("DOM 任务未返回结构化结果")); }
          return;
        }
        if (Date.now() > deadline) {
          finish(reject, new Error("DOM 验证超时"));
          return;
        }
        setTimeout(poll, 50);
      };
      setTimeout(poll, 50);
    }).catch(reject);
  });
  window.__hostCall = (method, params) =>
    JSON.parse(nativeSync(JSON.stringify({ method, params: params || {} })));

  window.addEventListener("error", (event) => {
    logText("window.error " + (event.message || "") + " @ " + (event.filename || ""));
  });
  window.addEventListener("unhandledrejection", (event) => {
    logText("unhandledrejection " + (event.reason?.message || event.reason || ""));
  });
})();
