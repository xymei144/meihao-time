// Bridge for the WeBox JS sandbox iframe. Loaded before widget.js / webox.js.
// Host calls are forwarded to the top window's bridge so WebView2 postMessage
// replies keep arriving on the top-level document.
(function () {
  var topWindow = window.parent;
  var namespace = "";

  function adapt(json) {
    var request;
    try { request = JSON.parse(json); } catch { return json; }
    if (!request || !request.params) return json;
    if (namespace && typeof request.params.key === "string"
      && (request.method === "native.store.get" || request.method === "native.store.set" || request.method === "native.store.remove"
        || request.method === "storage.getItem" || request.method === "storage.setItem" || request.method === "storage.removeItem")) {
      request.params.key = namespace + "|" + request.params.key;
    }
    if (namespace && typeof request.params.namespace === "string"
      && (request.method === "sharedCache.getItem" || request.method === "sharedCache.setItem" || request.method === "sharedCache.removeItem")) {
      request.params.namespace = namespace + "|" + request.params.namespace;
    }
    if (request.method === "browser") {
      request.params.__sourceId = namespace || "default";
      return JSON.stringify(request);
    }
    if (request.method !== "request" || !request.params) return JSON.stringify(request);
    var params = request.params;
    if (!params.proxy) params.proxy = "global";
    if (typeof params.bodyBase64 === "string" && !params.data) {
      params.data = params.bodyBase64;
      params.bodyIsBase64 = true;
      delete params.bodyBase64;
    }
    if (params.native) {
      // webox.js marks every request as native and asks for base64; the host
      // needs decoded text unless a binary response was requested.
      params.decodable = !params.base64Data;
      delete params.native;
      delete params.httpsOnly;
      delete params.zlibMode;
      delete params.mediaProbe;
    }
    return JSON.stringify(request);
  }

  function callTop(name, json, fallback) {
    var fn = topWindow[name];
    if (typeof fn === "function") return fn(adapt(json));
    if (fallback !== undefined) return fallback;
    throw new Error("top bridge unavailable: " + name);
  }

  window.__nativeSync = function (json) { return callTop("__nativeSync", json); };
  window.__nativeAsync = function (json) { return callTop("__nativeAsync", json); };
  window.__nativeLog = function (text) {
    try {
      if (typeof topWindow.__nativeLog === "function") topWindow.__nativeLog(text);
      else console.log(text);
    } catch { }
  };
  window.__nativeCryptoResource = function () { return ""; };

  window.__jsShell = {
    setNamespace: function (id) {
      namespace = String(id || "");
    },
    load: function (code) {
      (0, eval)(String(code));
      if (!(window.__wbHasSource && window.__wbHasSource()) && typeof window.__wbTryAdaptLegacy === "function") {
        window.__wbTryAdaptLegacy();
      }
      return !!(window.__wbHasSource && window.__wbHasSource());
    },
    hasSource: function () {
      return !!(window.__wbHasSource && window.__wbHasSource());
    },
    metadata: function () {
      return window.__wbMetadata ? window.__wbMetadata() : "";
    },
    setSettings: function (json) {
      window.__wbSetSettings(json || "{}");
    },
    configure: function () {
      return window.__wbConfigure();
    },
    list: function (params) {
      return window.__wbList(params || {});
    },
    search: function (params) {
      return window.__wbSearch(params || {});
    },
    detail: function (id) {
      return window.__wbDetail(id);
    },
    play: function (params) {
      return window.__wbPlay(params || {});
    },
    mediaRequest: function (input) {
      return window.__wbMediaRequest(input || {});
    },
    mediaResponse: function (input) {
      return window.__wbMediaResponse(input || {});
    },
    mediaPlaylist: function (input) {
      return window.__wbMediaPlaylist(input || {});
    },
    programmes: function (input) {
      return window.__wbProgrammes(input || {});
    },
    home: function (requests) {
      return window.__wbHome(requests || []);
    },
    hongguoDanmakuPage: function (input) {
      return window.__wbHongguoDanmakuPage(input || {});
    }
  };
})();
