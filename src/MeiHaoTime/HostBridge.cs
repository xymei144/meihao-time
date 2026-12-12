using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace MeiHaoTime;

[ComVisible(true)]
[ClassInterface(ClassInterfaceType.AutoDual)]
public sealed class HostBridge : IDisposable
{
    public const string DefaultUserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };

    public sealed record SpaceSwitchArgs(string TargetSpace, bool KeepOpen);

    public event EventHandler? WindowRequestedFullscreen;
    public event EventHandler? WindowExitedFullscreen;
    public event EventHandler? WindowTheaterToggled;
    public event EventHandler? WindowMinimizeRequested;
    public event EventHandler? WindowToggleMaximizeRequested;
    public event EventHandler? WindowCloseRequested;
    public event EventHandler? WindowDragRequested;
    public event EventHandler<SpaceSwitchArgs>? SpaceSwitchRequested;

    public Func<bool>? ForegroundCheck { get; set; }

    private readonly CoreWebView2 _core;
    private readonly SynchronizationContext? _uiContext = SynchronizationContext.Current;
    private readonly string _space;
    private int _cacheGeneration = 1;
    private bool _fullscreen;
    private bool _theater;
    private HttpClient _http;
    private HttpClient _systemHttp;
    private HttpClient _directHttp;
    private HttpClient _proxyHttp;
    private HttpClient _noRedirectSystemHttp;
    private HttpClient _noRedirectDirectHttp;
    private HttpClient _noRedirectProxyHttp;
    private readonly CookieContainer _cookies = new();
    private bool _proxyEnabled;
    private string _proxyUrl = "";
    private string _proxyMode = "smart";
    private readonly ConcurrentDictionary<string, long> _smartProxyHosts = new(StringComparer.OrdinalIgnoreCase);
    private long _customProxyBypassUntilTicks;
    private const long SmartProxyHostTtlSeconds = 7L * 24 * 3600;
    private const int MaxSmartProxyHosts = 300;
    private readonly object _proxyFileLock = new();
    private readonly string _dataDir;
    private readonly string _proxyConfigPath;
    private readonly object _storeLock = new();
    private readonly object _binaryLock = new();
    private readonly Dictionary<string, byte[]> _binaries = new(StringComparer.Ordinal);
    private readonly LinkedList<string> _binaryOrder = new();
    private long _binaryTotalBytes;
    private long _binaryNextId = 1;
    private readonly DownloadManager _downloads;
    private readonly SemaphoreSlim _computeGate = new(2, 2);
    private readonly SemaphoreSlim _httpGate = new(32, 32);
    private readonly SemaphoreSlim _imageGate = new(12, 12);
    private readonly LocalMediaProxy _mediaProxy;
    private readonly BrowserSessionManager _browserSessions;
    private readonly MpvPlayerHost? _mpv;
    private int _domBusy;
    private readonly DynamicWindowsProxy _winProxy = new();
    private JsonObject _store = new();

    public HostBridge(CoreWebView2 core, string space = "primary", string? dataDir = null, MpvPlayerHost? mpv = null, string? downloadsDir = null)
    {
        _core = core;
        _mpv = mpv;
        _space = string.Equals(space, "second", StringComparison.OrdinalIgnoreCase) ? "second" : "primary";
        _dataDir = string.IsNullOrWhiteSpace(dataDir)
            ? StoragePaths.ResolveSpaceDir(_space)
            : dataDir;
        Directory.CreateDirectory(_dataDir);
        _proxyConfigPath = Path.Combine(_dataDir, "proxy.json");
        _systemHttp = CreateHttpClient(_winProxy, false);
        _directHttp = CreateHttpClient(null, true);
        _proxyHttp = CreateHttpClient(null, true);
        _noRedirectSystemHttp = CreateHttpClient(_winProxy, false, false);
        _noRedirectDirectHttp = CreateHttpClient(null, true, false);
        _noRedirectProxyHttp = CreateHttpClient(null, true, false);
        _http = _systemHttp;
        LoadProxyConfig();
        LoadStore();
        var dlDir = string.IsNullOrWhiteSpace(downloadsDir)
            ? StoragePaths.ResolveDownloadsDir(_space)
            : downloadsDir;
        _downloads = new DownloadManager(dlDir, uri => SelectHttp(uri, new JsonObject()), true);
        _mediaProxy = new LocalMediaProxy(uri => SelectHttp(uri, new JsonObject()), Log);
        _browserSessions = new BrowserSessionManager(_dataDir, _cookies, uri => SelectHttp(uri, new JsonObject()), _uiContext);
    }

    // Called synchronously from the WebView2 JS runtime.
    public string CallSync(string requestJson)
    {
        var req = JsonNode.Parse(requestJson)?.AsObject() ?? throw new ArgumentException("invalid request");
        var method = req["method"]?.GetValue<string>() ?? throw new ArgumentException("missing method");
        var p = req["params"] as JsonObject ?? new JsonObject();
        object? result = HandleSync(method, p);
        return JsonSerializer.Serialize(result, JsonOptions);
    }

    public async Task<string> CallAsync(string requestJson)
    {
        var req = JsonNode.Parse(requestJson)?.AsObject() ?? throw new ArgumentException("invalid request");
        var method = req["method"]?.GetValue<string>() ?? throw new ArgumentException("missing method");
        var p = req["params"] as JsonObject ?? new JsonObject();
        object? result = method switch
        {
            "request" => await HandleRequestAsync(p),
            "compute" => await HandleComputeAsync(p),
            "dom" => await HandleDomAsync(p),
            "dom.userAgent" => DefaultUserAgent,
            "native.catalog.progress" => HandleCatalogProgress(p),
            "image.fetchAndDecode" => await HandleImageFetchAndDecodeAsync(p),
            "download.start" => _downloads.Start(p),
            "browser" => await _browserSessions.RunAsync(p, ForegroundCheck),
            "browser.openLogin" => await _browserSessions.OpenInteractiveLoginAsync(p),
            "media.probe" => await _mediaProxy.ProbeMediaAsync(p),
            "proxy.test" => await TestProxyAsync(GetString(p, "url") ?? _proxyUrl),
            "app.checkUpdate" => await UpdateService.CheckUpdateAsync(
                _proxyEnabled ? _proxyHttp : _systemHttp,
                GetString(p, "source"),
                CancellationToken.None),
            "app.applyUpdate" => await UpdateService.DownloadAndApplyUpdateAsync(
                _proxyEnabled ? _proxyHttp : _systemHttp,
                GetString(p, "downloadUrl") ?? throw new ArgumentException("缺少下载地址"),
                GetString(p, "sha256"),
                GetString(p, "version"),
                PostUiMessage,
                () =>
                {
                    if (_uiContext != null) _uiContext.Post(_ => Application.Exit(), null);
                    else Application.Exit();
                },
                CancellationToken.None),
            "tmdb" => throw new NotSupportedException("tmdb is not supported in this build"),
            _ => throw new NotSupportedException("unknown async method: " + method)
        };
        return JsonSerializer.Serialize(result, JsonOptions);
    }

    private object? HandleSync(string method, JsonObject p)
    {
        switch (method)
        {
            case "runtime.capabilities":
                return new
                {
                    protocol = "0.0.9",
                    language = "zh-CN",
                    memoryHls = true,
                    mediaProcessor = true,
                    livePlaylist = true,
                    binary = true,
                    compute = true,
                    imageFallbacks = true,
                    imageDecoder = true,
                    cencMp4 = true,
                    browserSession = true,
                    browserMedia = true,
                    browserTap = false,
                    browserHeaders = true,
                    browserHtmlCheck = true,
                    dom = true,
                    cencDash = false
                };
            case "proxy.status":
                return BuildProxyStatus();
            case "proxy.configure":
                return ConfigureProxy(GetBool(p, "enabled", false), GetString(p, "url") ?? string.Empty, GetString(p, "mode"));
            case "proxy.clearSmartHosts":
                _smartProxyHosts.Clear();
                SaveProxyConfigSafe();
                return BuildProxyStatus();
            case "native.cancelled":
                return false;
            case "app.log":
                Log(GetString(p, "message") ?? string.Empty);
                return null;
            case "native.cache.generation":
                return _cacheGeneration;
            case "native.cache.seconds":
                return GetInt(p, "seconds", 300);
            case "i18n":
                return GetString(p, "value") ?? string.Empty;
            case "url.validate":
                {
                    var url = GetString(p, "url") ?? throw new ArgumentException("url required");
                    if (!Uri.TryCreate(url, UriKind.Absolute, out var uri))
                        throw new ArgumentException("invalid url");
                    var allowHttp = GetBool(p, "allowHttp", true);
                    if (!allowHttp && uri.Scheme == "http") throw new ArgumentException("http not allowed");
                    return uri.ToString();
                }
            case "url.resolve":
                {
                    var baseUrl = GetString(p, "base") ?? throw new ArgumentException("base required");
                    var rel = GetString(p, "url") ?? string.Empty;
                    return new Uri(new Uri(baseUrl, UriKind.Absolute), rel).ToString();
                }
            case "url.origin":
                {
                    var url = GetString(p, "url") ?? throw new ArgumentException("url required");
                    return new Uri(url, UriKind.Absolute).GetLeftPart(UriPartial.Authority);
                }
            case "crypto.hash":
                return HashHex(GetString(p, "algorithm") ?? "MD5", GetString(p, "text") ?? string.Empty, GetString(p, "inputEncoding"));
            case "crypto.hmac":
                return HmacHex(GetString(p, "algorithm") ?? "SHA256", GetString(p, "text") ?? string.Empty, GetString(p, "key") ?? string.Empty, GetString(p, "inputEncoding"), GetString(p, "keyEncoding"));
            case "crypto.encode":
                return EncodeText(p);
            case "crypto.random":
                {
                    var bytes = RandomNumberGenerator.GetBytes(GetInt(p, "size", 16));
                    return bytes.Select(b => (int)b).ToArray();
                }
            case "crypto.aes":
                return AesTransform(p);
            case "crypto.rsa":
                return RsaTransform(p);
            case "script.decrypt":
                return DecryptScript(GetString(p, "text") ?? string.Empty);
            case "image.validateIcon":
                ValidateImageDataUrl(GetString(p, "value") ?? string.Empty);
                return null;
            case "crypto.gzip":
                return GzipTransform(p);
            case "native.store.get":
            case "storage.getItem":
            case "sharedCache.getItem":
                return StoreGet(method, p);
            case "native.store.set":
            case "storage.setItem":
            case "sharedCache.setItem":
                StoreSet(method, p);
                return null;
            case "native.store.remove":
            case "storage.removeItem":
            case "sharedCache.removeItem":
                StoreRemove(method, p);
                return null;
            case "storage.clear":
                lock (_storeLock) { _store = new JsonObject(); SaveStore(); }
                return null;
            case "storage.keys":
                lock (_storeLock) { return _store.Select(kv => kv.Key).ToArray(); }
            case "sharedCache.keys":
                {
                    var ns = GetString(p, "namespace") ?? string.Empty;
                    lock (_storeLock)
                    {
                        var prefix = ns + "\u001f";
                        return _store.Select(kv => kv.Key).Where(k => k.StartsWith(prefix, StringComparison.Ordinal))
                            .Select(k => k[prefix.Length..]).ToArray();
                    }
                }
            case "binary.create":
                return BinaryCreate(GetString(p, "data") ?? string.Empty);
            case "binary.getBase64":
                return BinaryGetBase64(GetString(p, "handle") ?? string.Empty);
            case "binary.release":
                BinaryRelease(GetString(p, "handle") ?? string.Empty);
                return null;
            case "binary.size":
                return BinarySize(GetString(p, "handle") ?? string.Empty);
            case "binary.read":
                return BinaryRead(GetString(p, "handle") ?? string.Empty, GetInt(p, "offset", 0), GetInt(p, "length", -1));
            case "binary.slice":
                return BinarySlice(GetString(p, "handle") ?? string.Empty, GetInt(p, "offset", 0), p["length"]?.GetValue<int?>());
            case "binary.write":
                return BinaryWrite(GetString(p, "handle") ?? string.Empty, GetInt(p, "offset", 0), GetString(p, "data") ?? string.Empty);
            case "binary.patch":
                return BinaryPatch(GetString(p, "handle") ?? string.Empty, p["patches"] as JsonArray);
            case "binary.concat":
                return BinaryConcat(p["handles"] as JsonArray);
            case "diagnostics.read":
                return ReadDiagnostics();
            case "diagnostics.clear":
                ClearDiagnostics();
                return null;
            case "diagnostics.openDir":
                Process.Start(new ProcessStartInfo(_dataDir) { UseShellExecute = true });
                return null;
            case "screenshot.save":
                return SaveScreenshot(GetString(p, "dataUrl") ?? string.Empty, GetString(p, "title") ?? "screenshot");
            case "storage.clearPrefix":
                return ClearStorePrefix(GetString(p, "prefix") ?? string.Empty);
            case "shell.openExternal":
                OpenExternalUrl(GetString(p, "url") ?? string.Empty);
                return null;
            case "download.list":
                return _downloads.List();
            case "download.pause":
                _downloads.Pause(GetString(p, "id") ?? string.Empty);
                return null;
            case "download.resume":
                _downloads.Resume(GetString(p, "id") ?? string.Empty);
                return null;
            case "download.scanLocal":
                return new { recovered = _downloads.ScanLocal() };
            case "download.cancel":
                _downloads.Cancel(GetString(p, "id") ?? string.Empty);
                return null;
            case "download.remove":
                _downloads.Remove(GetString(p, "id") ?? string.Empty, GetBool(p, "deleteFile", true));
                return null;
            case "download.openFolder":
                _downloads.OpenFolder();
                return null;
            case "space.info":
                return new
                {
                    space = _space,
                    isSecond = _space == "second",
                    label = _space == "second" ? "第二空间" : "第一空间",
                    dataDir = _dataDir
                };
            case "space.switch":
                {
                    var target = string.Equals(GetString(p, "target"), "second", StringComparison.OrdinalIgnoreCase)
                        ? "second" : "primary";
                    var keepOpen = GetBool(p, "keepOpen", false);
                    SpaceSwitchRequested?.Invoke(this, new SpaceSwitchArgs(target, keepOpen));
                    return new { ok = true, target, keepOpen };
                }
            case "space.clear":
                return ClearSecondSpace();
            case "space.transferSource":
                return TransferSourceToSpace(GetString(p, "targetSpace") ?? "second", p["source"] as JsonObject);
            case "space.consumeIncomingSources":
                return ConsumeIncomingSources();
            case "paths.get":
                return GetPathsInfo();
            case "paths.pick":
                return PickStoragePath(GetString(p, "target") ?? "primary");
            case "paths.reset":
                StoragePaths.ResetToDefaults();
                return GetPathsInfo();
            case "paths.open":
                {
                    var dir = GetString(p, "path") ?? _dataDir;
                    Directory.CreateDirectory(dir);
                    Process.Start(new ProcessStartInfo(dir) { UseShellExecute = true });
                    return new { ok = true };
                }
            case "cache.stats":
                return GetCacheStats();
            case "cache.clearType":
                return ClearCacheType(GetString(p, "type") ?? "all");
            case "source.resetAnonymousDevice":
                return new { removed = ResetAnonymousDevice(GetString(p, "prefix") ?? string.Empty) };
            case "app.buildInfo":
                return new
                {
                    version = UpdateService.GetCurrentVersion(),
                    isPortable = StoragePaths.IsPortable,
                    modeLabel = StoragePaths.IsPortable ? "便携版" : "安装版",
                    space = _space,
                    dataDir = _dataDir,
                    runtime = "WebView2 + .NET 8"
                };
            case "app.diagnosticReport":
                return BuildDiagnosticReport(p);
            case "app.licenses":
                return GetOpenSourceLicenses();
            case "media.registerCenc":
                return _mediaProxy.RegisterCenc(p);
            case "media.registerRemux":
                return _mediaProxy.RegisterRemux(p);
            case "media.registerProxy":
            case "media.proxy.register":
                return _mediaProxy.RegisterHttpProxy(p);
            case "mpv.status":
                return new
                {
                    available = _mpv?.Available ?? false,
                    dllPath = _mpv?.DllPath ?? "",
                    engineMode = _mpv?.EngineMode ?? "auto",
                    hwdec = _mpv?.Hwdec ?? "auto-safe",
                    ffmpegAvailable = _mediaProxy.FfmpegAvailable,
                    ffmpegPath = _mediaProxy.FfmpegPath
                };
            case "mpv.configure":
                if (_mpv == null) throw new InvalidOperationException("MPV 宿主未初始化");
                return _mpv.Configure(GetString(p, "engineMode"), GetString(p, "hwdec"), GetString(p, "dllPath"));
            case "mpv.pickDll":
                if (_mpv == null) throw new InvalidOperationException("MPV 宿主未初始化");
                return _mpv.PickDll();
            case "mpv.load":
                if (_mpv == null) throw new InvalidOperationException("MPV 宿主未初始化");
                return _mpv.Load(p);
            case "mpv.command":
                if (_mpv == null) return new { ok = false };
                return _mpv.Command(GetString(p, "action") ?? "", GetString(p, "value"));
            case "mpv.state":
                return _mpv?.GetState() ?? new { active = false };
            case "mpv.setBounds":
                _mpv?.SetBounds(GetInt(p, "x", 0), GetInt(p, "y", 0), GetInt(p, "width", 0), GetInt(p, "height", 0), GetBool(p, "visible", true));
                return null;
            case "mpv.hide":
                _mpv?.Hide();
                return null;
            case "dom.userAgent":
                return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
            case "window.fullscreen.enter":
                WindowRequestedFullscreen?.Invoke(this, EventArgs.Empty);
                return null;
            case "window.fullscreen.exit":
                WindowExitedFullscreen?.Invoke(this, EventArgs.Empty);
                return null;
            case "window.theater.toggle":
                WindowTheaterToggled?.Invoke(this, EventArgs.Empty);
                return null;
            case "window.minimize":
                WindowMinimizeRequested?.Invoke(this, EventArgs.Empty);
                return null;
            case "window.toggleMaximize":
                WindowToggleMaximizeRequested?.Invoke(this, EventArgs.Empty);
                return null;
            case "window.close":
                WindowCloseRequested?.Invoke(this, EventArgs.Empty);
                return null;
            case "window.drag":
                WindowDragRequested?.Invoke(this, EventArgs.Empty);
                return null;
            case "window.state":
                return new { fullscreen = _fullscreen, theater = _theater };
            default:
                throw new NotSupportedException("unsupported method: " + method);
        }
    }

    private HttpClient CreateHttpClient(IWebProxy? proxy, bool bypassProxy = false, bool allowAutoRedirect = true)
    {
        var handler = new SocketsHttpHandler
        {
            UseCookies = true,
            CookieContainer = _cookies,
            AutomaticDecompression = DecompressionMethods.All,
            AllowAutoRedirect = allowAutoRedirect,
            MaxConnectionsPerServer = 16,
            PooledConnectionLifetime = TimeSpan.FromMinutes(2),
            PooledConnectionIdleTimeout = TimeSpan.FromSeconds(30),
            ConnectTimeout = TimeSpan.FromSeconds(15),
            UseProxy = proxy != null || !bypassProxy
        };
        if (proxy != null) handler.Proxy = proxy;
        var client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        client.DefaultRequestHeaders.UserAgent.Clear();
        client.DefaultRequestHeaders.UserAgent.ParseAdd(DefaultUserAgent);
        return client;
    }

    private void LoadProxyConfig()
    {
        try
        {
            if (!File.Exists(_proxyConfigPath)) return;
            var node = JsonNode.Parse(File.ReadAllText(_proxyConfigPath)) as JsonObject;
            var enabled = node?["enabled"]?.GetValue<bool>() ?? false;
            var url = node?["url"]?.GetValue<string>()?.Trim() ?? string.Empty;
            var mode = NormalizeProxyMode(node?["mode"]?.GetValue<string>());
            _proxyMode = mode;

            if (node?["smartHosts"] is JsonObject hostsObj)
            {
                var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
                foreach (var kv in hostsObj)
                {
                    if (string.IsNullOrWhiteSpace(kv.Key)) continue;
                    var ts = kv.Value?.GetValue<long?>() ?? 0L;
                    if (ts > 0 && now - ts < SmartProxyHostTtlSeconds)
                    {
                        _smartProxyHosts[kv.Key] = ts;
                    }
                }
            }

            if (!string.IsNullOrWhiteSpace(url))
            {
                var proxy = BuildProxy(url);
                _proxyHttp = CreateHttpClient(proxy);
                _noRedirectProxyHttp = CreateHttpClient(proxy, false, false);
                _proxyUrl = url;
                _proxyEnabled = enabled;
            }
        }
        catch { }
    }

    private static string NormalizeProxyMode(string? mode) => (mode ?? "smart").Trim().ToLowerInvariant() switch
    {
        "all" => "all",
        "manual" => "manual",
        _ => "smart"
    };

    private static (IWebProxy proxy, Uri normalizedUri) BuildProxyWithUri(string url)
    {
        var raw = (url ?? string.Empty).Trim();
        if (raw.StartsWith("socks5h://", StringComparison.OrdinalIgnoreCase))
            raw = "socks5://" + raw["socks5h://".Length..];
        Uri uri;
        try { uri = new Uri(raw, UriKind.Absolute); }
        catch { throw new ArgumentException("代理地址格式无效，请填写如 http://127.0.0.1:10808"); }
        if (uri.Scheme is not ("http" or "https" or "socks5"))
        {
            throw new ArgumentException("仅支持 http://、https:// 或 socks5:// 代理");
        }
        if (uri.Port <= 0)
            throw new ArgumentException("代理地址需包含端口号，如 http://127.0.0.1:10808");
        return (new WebProxy(uri) { BypassProxyOnLocal = true }, uri);
    }

    private static IWebProxy BuildProxy(string url) => BuildProxyWithUri(url).proxy;

    private object BuildProxyStatus()
    {
        var hosts = PruneExpiredSmartHosts();
        return new
        {
            enabled = _proxyEnabled,
            url = _proxyUrl,
            mode = _proxyMode,
            smartHostCount = hosts.Count,
            smartHosts = hosts.OrderByDescending(kv => kv.Value).Take(20).Select(kv => kv.Key).ToArray()
        };
    }

    private Dictionary<string, long> PruneExpiredSmartHosts()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var active = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
        foreach (var kv in _smartProxyHosts)
        {
            if (now - kv.Value < SmartProxyHostTtlSeconds) active[kv.Key] = kv.Value;
            else _smartProxyHosts.TryRemove(kv.Key, out _);
        }
        return active;
    }

    private void SaveProxyConfigSafe()
    {
        try
        {
            var snapshot = PruneExpiredSmartHosts();
            var obj = new JsonObject
            {
                ["enabled"] = _proxyEnabled,
                ["url"] = _proxyUrl,
                ["mode"] = _proxyMode
            };
            var hostsNode = new JsonObject();
            foreach (var kv in snapshot) hostsNode[kv.Key] = kv.Value;
            obj["smartHosts"] = hostsNode;
            lock (_proxyFileLock)
            {
                File.WriteAllText(_proxyConfigPath, obj.ToJsonString(JsonOptions));
            }
        }
        catch { }
    }

    private object ConfigureProxy(bool enabled, string url, string? mode = null)
    {
        var trimmed = (url ?? string.Empty).Trim();
        if (!string.IsNullOrWhiteSpace(mode)) _proxyMode = NormalizeProxyMode(mode);
        Interlocked.Exchange(ref _customProxyBypassUntilTicks, 0);

        if (!string.IsNullOrWhiteSpace(trimmed))
        {
            var proxy = BuildProxy(trimmed);
            var next = CreateHttpClient(proxy);
            var nextNoRedirect = CreateHttpClient(proxy, false, false);
            var old = _proxyHttp;
            var oldNoRedirect = _noRedirectProxyHttp;
            _proxyHttp = next;
            _noRedirectProxyHttp = nextNoRedirect;
            if (!ReferenceEquals(old, _systemHttp) && !ReferenceEquals(old, _directHttp)) old.Dispose();
            if (!ReferenceEquals(oldNoRedirect, _noRedirectSystemHttp) && !ReferenceEquals(oldNoRedirect, _noRedirectDirectHttp)) oldNoRedirect.Dispose();
            _proxyUrl = trimmed;
            _proxyEnabled = enabled;
        }
        else
        {
            if (enabled) throw new ArgumentException("请先填写本地代理地址，如 http://127.0.0.1:10808");
            _proxyEnabled = false;
            _proxyUrl = "";
        }
        SaveProxyConfigSafe();
        return BuildProxyStatus();
    }

    private bool IsCustomProxyCoolingDown() =>
        Environment.TickCount64 < Interlocked.Read(ref _customProxyBypassUntilTicks);

    private bool IsSmartProxyActive() =>
        _proxyEnabled
        && _proxyMode == "smart"
        && !string.IsNullOrWhiteSpace(_proxyUrl)
        && !IsCustomProxyCoolingDown();

    private bool IsLearnedProxyHost(string host)
    {
        if (string.IsNullOrWhiteSpace(host)) return false;
        if (!_smartProxyHosts.TryGetValue(host, out var ts)) return false;
        if (DateTimeOffset.UtcNow.ToUnixTimeSeconds() - ts >= SmartProxyHostTtlSeconds)
        {
            _smartProxyHosts.TryRemove(host, out _);
            return false;
        }
        return true;
    }

    private void LearnProxyHost(string host)
    {
        if (string.IsNullOrWhiteSpace(host)) return;
        if (IPAddress.TryParse(host, out var ip) && IPAddress.IsLoopback(ip)) return;
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var isNew = !_smartProxyHosts.ContainsKey(host);
        if (isNew && _smartProxyHosts.Count >= MaxSmartProxyHosts)
        {
            var oldest = _smartProxyHosts.OrderBy(kv => kv.Value).FirstOrDefault().Key;
            if (!string.IsNullOrEmpty(oldest)) _smartProxyHosts.TryRemove(oldest, out _);
        }
        _smartProxyHosts[host] = now;
        if (isNew) Log("smart proxy learned: " + host);
        SaveProxyConfigSafe();
    }

    private static bool IsDirectNetworkBlockedError(Exception ex, bool timedOut)
    {
        if (timedOut) return true;
        for (Exception? cur = ex; cur != null; cur = cur.InnerException)
        {
            if (cur is HttpRequestException or IOException or SocketException or AuthenticationException or TaskCanceledException)
                return true;
        }
        return false;
    }

    private async Task<object> TestProxyAsync(string rawUrl)
    {
        var (_, uri) = BuildProxyWithUri(rawUrl);
        var sw = Stopwatch.StartNew();
        try
        {
            using var tcp = new TcpClient();
            using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(2500));
            await tcp.ConnectAsync(uri.Host, uri.Port, cts.Token);
            sw.Stop();
            return new { ok = true, ms = (int)sw.ElapsedMilliseconds, message = $"代理端口连通正常（{uri.Host}:{uri.Port} · {(int)sw.ElapsedMilliseconds}ms）" };
        }
        catch (Exception ex)
        {
            sw.Stop();
            return new { ok = false, ms = (int)sw.ElapsedMilliseconds, message = $"无法连接到代理端口 {uri.Host}:{uri.Port}：{ex.Message}" };
        }
    }

    private static bool IsLocalHost(Uri uri) =>
        uri.IsLoopback
        || uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
        || uri.Host.Equals("127.0.0.1", StringComparison.OrdinalIgnoreCase)
        || uri.Host.Equals("::1", StringComparison.OrdinalIgnoreCase);

    private static bool IsProxyRefusedError(Exception ex)
    {
        for (Exception? cur = ex; cur != null; cur = cur.InnerException)
        {
            if (cur is SocketException se && se.SocketErrorCode == SocketError.ConnectionRefused)
                return true;
            if (cur is HttpRequestException hre && hre.HttpRequestError == HttpRequestError.ProxyTunnelError)
                return true;
            var msg = cur.Message;
            if (!string.IsNullOrEmpty(msg) && (
                msg.Contains("积极拒绝", StringComparison.Ordinal)
                || msg.Contains("Connection refused", StringComparison.OrdinalIgnoreCase)
                || msg.Contains("proxy", StringComparison.OrdinalIgnoreCase)))
                return true;
        }
        return false;
    }

    private HttpClient SelectHttp(Uri uri, JsonObject p, bool forceDirect = false, bool forceProxy = false)
    {
        var allowRedirects = GetBool(p, "allow_redirects", true);
        if (forceDirect || IsLocalHost(uri)) return allowRedirects ? _directHttp : _noRedirectDirectHttp;
        if (forceProxy)
        {
            if (!_proxyEnabled) throw new InvalidOperationException("代理未启用");
            return allowRedirects ? _proxyHttp : _noRedirectProxyHttp;
        }
        var mode = GetString(p, "proxy") ?? "global";
        if (mode == "direct") return allowRedirects ? _directHttp : _noRedirectDirectHttp;
        if (mode == "proxy")
        {
            if (_proxyEnabled) return allowRedirects ? _proxyHttp : _noRedirectProxyHttp;
            if (!_winProxy.IsBypassed(uri)) return allowRedirects ? _systemHttp : _noRedirectSystemHttp;
            throw new InvalidOperationException("请先在「设置 → 网络与存储」开启本地代理");
        }
        if (!_proxyEnabled)
            return allowRedirects ? _systemHttp : _noRedirectSystemHttp;
        if (_proxyMode == "manual")
            return allowRedirects ? _directHttp : _noRedirectDirectHttp;
        if (_proxyMode == "smart")
        {
            return (IsLearnedProxyHost(uri.Host) && IsSmartProxyActive())
                ? (allowRedirects ? _proxyHttp : _noRedirectProxyHttp)
                : (allowRedirects ? _directHttp : _noRedirectDirectHttp);
        }
        return !IsCustomProxyCoolingDown()
            ? (allowRedirects ? _proxyHttp : _noRedirectProxyHttp)
            : (allowRedirects ? _directHttp : _noRedirectDirectHttp);
    }

    private async Task<object?> HandleRequestAsync(JsonObject p)
    {
        var url = GetString(p, "url") ?? throw new ArgumentException("url required");
        var method = (GetString(p, "method") ?? "GET").ToUpperInvariant();
        var uri = new Uri(url, UriKind.Absolute);

        if (p["params"] is JsonObject query && query.Count > 0)
        {
            var parts = query.Select(kv =>
                Uri.EscapeDataString(kv.Key) + "=" + Uri.EscapeDataString(kv.Value?.ToString() ?? string.Empty));
            var sep = string.IsNullOrEmpty(uri.Query) ? "?" : "&";
            uri = new Uri(uri + sep + string.Join("&", parts));
        }

        return await ExecuteRequestAsync(uri, new HttpMethod(method), p);
    }

    private static HttpRequestMessage BuildRequestMessage(HttpMethod method, Uri uri, JsonObject p)
    {
        var request = new HttpRequestMessage(method, uri);
        string? contentType = null;
        var hasAccept = false;
        var hasAcceptLanguage = false;
        if (p["headers"] is JsonObject headers)
        {
            foreach (var kv in headers)
            {
                var value = kv.Value?.ToString() ?? string.Empty;
                if (kv.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase))
                {
                    contentType = value;
                    continue;
                }
                if (kv.Key.Equals("Accept", StringComparison.OrdinalIgnoreCase)) hasAccept = true;
                else if (kv.Key.Equals("Accept-Language", StringComparison.OrdinalIgnoreCase)) hasAcceptLanguage = true;
                request.Headers.TryAddWithoutValidation(kv.Key, value);
            }
        }
        if (!hasAccept) request.Headers.TryAddWithoutValidation("Accept", "*/*");
        if (!hasAcceptLanguage) request.Headers.TryAddWithoutValidation("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
        if (p["data"] is JsonValue dataNode && dataNode.TryGetValue<string>(out var data))
        {
            var isLatin1Content = !string.IsNullOrEmpty(contentType)
                && (contentType.Contains("iso-8859-1", StringComparison.OrdinalIgnoreCase)
                    || contentType.Contains("latin1", StringComparison.OrdinalIgnoreCase)
                    || contentType.Contains("octet-stream", StringComparison.OrdinalIgnoreCase));
            byte[] bytes;
            if (GetBool(p, "bodyIsBase64", false)) bytes = DecodeBase64Flexible(data);
            else if (GetBool(p, "base64Data", false) || isLatin1Content) bytes = Encoding.Latin1.GetBytes(data);
            else bytes = Encoding.UTF8.GetBytes(data);
            var content = new ByteArrayContent(bytes);
            if (!string.IsNullOrWhiteSpace(contentType))
                content.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType);
            else
                content.Headers.ContentType = new MediaTypeHeaderValue("application/x-www-form-urlencoded");
            request.Content = content;
        }
        return request;
    }

    private async Task<object?> ExecuteRequestAsync(Uri uri, HttpMethod method, JsonObject p)
    {
        double timeoutSec;
        try { timeoutSec = p["timeout"]?.GetValue<double>() ?? 20d; }
        catch { timeoutSec = 20d; }
        if (double.IsNaN(timeoutSec) || timeoutSec <= 0) timeoutSec = 20d;
        var effectiveTimeout = Math.Clamp(timeoutSec, 5d, 120d);
        var idempotent = method == HttpMethod.Get || method == HttpMethod.Head;
        var mode = GetString(p, "proxy") ?? "global";
        var forceDirect = IsLocalHost(uri) || mode == "direct";
        var forceProxy = false;
        var allowProxyFallback = !forceDirect && mode != "proxy";
        var smartEligible = mode == "global" && IsSmartProxyActive() && !IsLocalHost(uri);
        var usedProxy = mode == "proxy" || (mode == "global" && _proxyEnabled && !IsCustomProxyCoolingDown() && (_proxyMode == "all" || (_proxyMode == "smart" && IsLearnedProxyHost(uri.Host))));
        var retriedTransient = false;
        var retriedDirect = false;
        var retriedSmartProxy = false;
        HttpResponseMessage? response = null;
        while (true)
        {
            var probeDirect = smartEligible && !forceProxy && !forceDirect && !usedProxy && idempotent && !retriedSmartProxy;
            var attemptSec = probeDirect ? Math.Min(effectiveTimeout, 7d) : effectiveTimeout;
            using var queueCts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            await _httpGate.WaitAsync(queueCts.Token);
            using var attemptCts = new CancellationTokenSource(TimeSpan.FromSeconds(attemptSec + 2d));
            try
            {
                using var attemptRequest = BuildRequestMessage(method, uri, p);
                response = await SelectHttp(uri, p, forceDirect, forceProxy).SendAsync(attemptRequest, HttpCompletionOption.ResponseHeadersRead, attemptCts.Token);
                if (retriedSmartProxy && !forceDirect) LearnProxyHost(uri.Host);
            }
            catch (Exception ex) when (usedProxy && allowProxyFallback && !retriedDirect && !retriedSmartProxy && IsProxyRefusedError(ex))
            {
                retriedDirect = true;
                forceProxy = false;
                forceDirect = true;
                usedProxy = false;
                Interlocked.Exchange(ref _customProxyBypassUntilTicks, Environment.TickCount64 + 12000L);
                _winProxy.MarkProxyUnreachable(TimeSpan.FromSeconds(12));
                Log("proxy refused, retrying direct: " + uri.Host);
                continue;
            }
            catch (Exception ex) when (retriedSmartProxy && IsProxyRefusedError(ex))
            {
                Interlocked.Exchange(ref _customProxyBypassUntilTicks, Environment.TickCount64 + 12000L);
                Log("smart proxy port unreachable: " + uri.Host);
                throw;
            }
            catch (Exception ex) when (smartEligible && !usedProxy && !retriedSmartProxy && !forceDirect && IsDirectNetworkBlockedError(ex, attemptCts.IsCancellationRequested))
            {
                retriedSmartProxy = true;
                forceProxy = true;
                usedProxy = true;
                Log("smart direct blocked, trying proxy: " + uri.Host);
                continue;
            }
            catch (Exception ex) when (allowProxyFallback && !usedProxy && !retriedDirect && IsProxyRefusedError(ex))
            {
                retriedDirect = true;
                forceDirect = true;
                _winProxy.MarkProxyUnreachable(TimeSpan.FromSeconds(12));
                Log("system proxy refused, retrying direct: " + uri.Host);
                continue;
            }
            catch (Exception ex) when (!retriedTransient && idempotent && (ex is HttpRequestException || ex is IOException))
            {
                retriedTransient = true;
                await Task.Delay(250);
                continue;
            }
            finally
            {
                _httpGate.Release();
            }
            var statusCode = (int)response.StatusCode;
            if (statusCode == 429 && !retriedTransient)
            {
                retriedTransient = true;
                response.Dispose();
                response = null;
                await Task.Delay(400);
                continue;
            }
            if (!retriedTransient && idempotent && statusCode is 502 or 503 or 504)
            {
                retriedTransient = true;
                response.Dispose();
                response = null;
                await Task.Delay(350);
                continue;
            }
            break;
        }
        if (response == null) throw new HttpRequestException("HTTP 429：请求被限流");
        using var readCts = new CancellationTokenSource(TimeSpan.FromSeconds(effectiveTimeout + 2d));
        var maxBytes = GetInt(p, "maxResponseBytes", GetInt(p, "maxBytes", 0));
        byte[] bytesOut;
        if (maxBytes > 0)
        {
            await using var stream = await response.Content.ReadAsStreamAsync(readCts.Token);
            using var buffer = new MemoryStream();
            var chunk = new byte[8192];
            while (buffer.Length < maxBytes)
            {
                var want = Math.Min(chunk.Length, maxBytes - (int)buffer.Length);
                var read = await stream.ReadAsync(chunk.AsMemory(0, want), readCts.Token);
                if (read <= 0) break;
                buffer.Write(chunk, 0, read);
            }
            bytesOut = buffer.ToArray();
        }
        else
        {
            bytesOut = await response.Content.ReadAsByteArrayAsync(readCts.Token);
        }
        var decodable = GetBool(p, "decodable", true);
        if (decodable && bytesOut.Length >= 2 && bytesOut[0] == 0x1F && bytesOut[1] == 0x8B)
        {
            try
            {
                using var msIn = new MemoryStream(bytesOut);
                using var gz = new GZipStream(msIn, CompressionMode.Decompress);
                using var msOut = new MemoryStream();
                gz.CopyTo(msOut);
                bytesOut = msOut.ToArray();
            }
            catch { }
        }
        var responseText = decodable ? Encoding.UTF8.GetString(bytesOut) : Convert.ToBase64String(bytesOut);

        var responseHeaders = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var header in response.Headers)
            responseHeaders[header.Key.ToLowerInvariant()] = string.Join(", ", header.Value);
        foreach (var header in response.Content.Headers)
            responseHeaders[header.Key.ToLowerInvariant()] = string.Join(", ", header.Value);

        return new
        {
            statusCode = (int)response.StatusCode,
            url = response.RequestMessage?.RequestUri?.ToString() ?? uri.ToString(),
            headers = responseHeaders,
            data = responseText,
            size = bytesOut.Length
        };
    }

    private static void ValidateImageDataUrl(string value)
    {
        const string error = "内嵌图标格式无效";
        if (!value.StartsWith("data:", StringComparison.Ordinal)) throw new ArgumentException(error);
        var match = Regex.Match(value,
            @"^data:image/(?:svg\+xml|png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\r\n]+$");
        if (!match.Success) throw new ArgumentException(error);
        var base64 = value[(value.IndexOf(',') + 1)..];
        byte[] bytes;
        try { bytes = DecodeBase64Flexible(base64); }
        catch { throw new ArgumentException(error); }
        if (bytes.Length == 0 || bytes.Length > 256 * 1024) throw new ArgumentException(error);
    }

    private Task<string> RunOnUiThreadAsync(Func<Task<string>> action)
    {
        if (_uiContext == null || SynchronizationContext.Current == _uiContext) return action();
        var tcs = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        _uiContext.Post(async _ =>
        {
            try { tcs.TrySetResult(await action()); }
            catch (Exception ex) { tcs.TrySetException(ex); }
        }, null);
        return tcs.Task;
    }

    private async Task<object?> HandleComputeAsync(JsonObject p)
    {
        var code = GetString(p, "code") ?? string.Empty;
        if (string.IsNullOrWhiteSpace(code) || Encoding.UTF8.GetByteCount(code) > 256 * 1024)
            throw new ArgumentException("计算程序无效或超过 256 KiB");
        var inputText = p["input"]?.ToJsonString(JsonOptions) ?? "null";
        if (Encoding.UTF8.GetByteCount(inputText) > 3 * 1024 * 1024)
            throw new ArgumentException("计算输入超过 3 MiB");
        if (p["binaries"] is JsonObject binaries)
        {
            if (binaries.Count > 16) throw new ArgumentException("计算二进制模块过多");
            foreach (var item in binaries)
            {
                if (item.Value is not JsonValue value || !value.TryGetValue<string>(out var base64)
                    || !IsBase64(base64))
                    throw new ArgumentException("计算二进制模块必须为 Base64 字符串");
            }
        }
        else if (p["binaries"] is not null)
        {
            throw new ArgumentException("计算二进制模块必须为 Base64 字符串");
        }
        double timeoutValue;
        try { timeoutValue = p["timeout"]?.GetValue<double?>() ?? 60d; }
        catch { throw new ArgumentException("计算时限必须为 1 至 60 秒"); }
        if (double.IsNaN(timeoutValue) || timeoutValue < 1 || timeoutValue > 60)
            throw new ArgumentException("计算时限必须为 1 至 60 秒");
        var timeoutSeconds = (int)Math.Ceiling(timeoutValue);
        if (ForegroundCheck != null && !ForegroundCheck())
            throw new InvalidOperationException("请将应用留在前台后重试计算");

        await _computeGate.WaitAsync();
        try
        {
            var payload = new JsonObject
            {
                ["code"] = code,
                ["input"] = p["input"]?.DeepClone(),
                ["binaries"] = p["binaries"]?.DeepClone() ?? new JsonObject()
            };
            var payloadJson = payload.ToJsonString(JsonOptions);
            var expression = "window.__computeRunJson(" + JsonSerializer.Serialize(payloadJson, JsonOptions) + "," + timeoutSeconds + ")";
            var cdpParams = JsonSerializer.Serialize(new
            {
                expression,
                awaitPromise = true,
                returnByValue = true,
                timeout = (timeoutSeconds + 5) * 1000
            });
            string raw;
            try
            {
                raw = await RunOnUiThreadAsync(() => _core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", cdpParams));
            }
            catch (Exception error)
            {
                var message = error.InnerException?.Message ?? error.Message;
                Log("compute CDP error: " + message);
                throw new InvalidOperationException(message.Contains("timeout", StringComparison.OrdinalIgnoreCase)
                    ? "独立计算超时：" + timeoutSeconds
                    : "计算失败");
            }
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            if (root.TryGetProperty("exceptionDetails", out var details) && details.ValueKind != JsonValueKind.Null)
            {
                var description = details.TryGetProperty("exception", out var exception)
                    && exception.TryGetProperty("description", out var text)
                    ? text.GetString()
                    : null;
                Log("compute JS exception: " + (description ?? details.ToString()));
                var message = FirstLine(description) ?? "计算失败";
                if (message.Contains("独立计算超时", StringComparison.Ordinal)) throw new TimeoutException(message);
                throw new InvalidOperationException(message);
            }
            if (root.TryGetProperty("result", out var result))
            {
                if (result.TryGetProperty("value", out var value))
                {
                    if (value.ValueKind != JsonValueKind.String) return JsonNode.Parse(value.GetRawText());
                    var text = value.GetString() ?? "null";
                    try { return JsonNode.Parse(text); }
                    catch (JsonException) { return text; }
                }
                if (result.TryGetProperty("description", out var description))
                    throw new InvalidOperationException(description.GetString());
            }
            return "null";
        }
        finally
        {
            _computeGate.Release();
        }
    }

    private async Task<object?> HandleDomAsync(JsonObject p)
    {
        if (Encoding.UTF8.GetByteCount(p.ToJsonString(JsonOptions)) > 192 * 1024)
            throw new ArgumentException("DOM 请求超过 192 KiB");
        var rawCode = GetString(p, "code");
        var base64Code = GetString(p, "codeBase64");
        if ((rawCode is null) == (base64Code is null))
            throw new ArgumentException("DOM 任务必须提供一种代码格式");
        string source;
        if (base64Code != null)
        {
            byte[] bytes;
            try { bytes = DecodeBase64Flexible(base64Code); }
            catch { throw new ArgumentException("DOM Base64 格式无效"); }
            var compression = GetString(p, "compression");
            if (!string.IsNullOrEmpty(compression))
            {
                if (compression != "deflate-raw") throw new ArgumentException("DOM 压缩格式不支持");
                try
                {
                    using var input = new MemoryStream(bytes);
                    using var inflate = new DeflateStream(input, CompressionMode.Decompress);
                    using var output = new MemoryStream();
                    inflate.CopyTo(output);
                    bytes = output.ToArray();
                }
                catch { throw new ArgumentException("DOM 压缩程序不完整或需要字典"); }
            }
            if (bytes.Length == 0 || bytes.Length > 64 * 1024)
                throw new ArgumentException("DOM 程序为空或超过 64 KiB");
            source = Encoding.UTF8.GetString(bytes);
        }
        else
        {
            source = rawCode!;
            if (string.IsNullOrWhiteSpace(source) || Encoding.UTF8.GetByteCount(source) > 64 * 1024)
                throw new ArgumentException("DOM 程序为空或超过 64 KiB");
        }

        var messageType = GetString(p, "messageType");
        var errorType = GetString(p, "errorType");
        if (!ValidDomMessageType(messageType) || !ValidDomMessageType(errorType))
            throw new ArgumentException("DOM 消息类型无效");
        if (messageType == errorType)
            throw new ArgumentException("DOM 成功和失败消息类型不能相同");

        var userAgent = GetString(p, "userAgent");
        if (!string.IsNullOrEmpty(userAgent))
        {
            if (userAgent.Length > 512 || !userAgent.Contains('/'))
                throw new ArgumentException("DOM User-Agent 无效");
            if (userAgent != DefaultUserAgent)
                throw new ArgumentException("DOM 与 HTTP User-Agent 不一致");
        }

        double timeoutValue;
        try { timeoutValue = p["timeout"]?.GetValue<double?>() ?? 20d; }
        catch { throw new ArgumentException("DOM 时限必须为 1 至 30 秒"); }
        if (double.IsNaN(timeoutValue) || timeoutValue < 1 || timeoutValue > 30)
            throw new ArgumentException("DOM 时限必须为 1 至 30 秒");
        var timeoutSeconds = (int)Math.Ceiling(timeoutValue);

        if (ForegroundCheck != null && !ForegroundCheck())
            throw new InvalidOperationException("请将应用留在前台后重试 DOM 验证");
        if (Interlocked.CompareExchange(ref _domBusy, 1, 0) != 0)
            throw new InvalidOperationException("DOM 验证正在进行");

        try
        {
            var requestJson = new JsonObject
            {
                ["code"] = source,
                ["messageType"] = messageType,
                ["errorType"] = errorType
            }.ToJsonString(JsonOptions);
            var expression = "window.__domRun(" + JsonSerializer.Serialize(requestJson, JsonOptions)
                + "," + timeoutSeconds + ")";
            var cdpParams = JsonSerializer.Serialize(new
            {
                expression,
                awaitPromise = true,
                returnByValue = true,
                timeout = (timeoutSeconds + 5) * 1000
            });
            var raw = await RunOnUiThreadAsync(() => _core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", cdpParams));
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            if (root.TryGetProperty("exceptionDetails", out var details) && details.ValueKind != JsonValueKind.Null)
            {
                var description = details.TryGetProperty("exception", out var exception)
                    && exception.TryGetProperty("description", out var text)
                    ? text.GetString()
                    : null;
                throw new InvalidOperationException(MapDomError(FirstLine(description) ?? "DOM 验证失败"));
            }
            if (!root.TryGetProperty("result", out var result)
                || !result.TryGetProperty("value", out var value)
                || value.ValueKind != JsonValueKind.String)
                throw new InvalidOperationException("DOM 任务未返回结构化结果");
            JsonNode? reply;
            try { reply = JsonNode.Parse(value.GetString() ?? "null"); }
            catch (JsonException) { throw new InvalidOperationException("DOM 任务未返回结构化结果"); }
            if (reply is not JsonObject replyObject)
                throw new InvalidOperationException("DOM 任务未返回结构化结果");
            if (replyObject["ok"]?.GetValue<bool>() != true)
                throw new InvalidOperationException(MapDomError(
                    replyObject["error"]?.ToString() ?? "DOM 验证失败"));
            var payload = replyObject["value"] as JsonObject
                ?? throw new InvalidOperationException("DOM 任务未返回结构化结果");
            var taskResult = payload["result"] as JsonObject
                ?? throw new InvalidOperationException("DOM 任务未返回结构化结果");
            if (Encoding.UTF8.GetByteCount(taskResult.ToJsonString(JsonOptions)) > 64 * 1024)
                throw new InvalidOperationException("DOM 结果超过 64 KiB");
            var viewport = payload["viewport"] as JsonArray;
            if (viewport == null || viewport.Count != 2)
                throw new InvalidOperationException("DOM 视口无效");
            var width = viewport[0]?.GetValue<int>() ?? 0;
            var height = viewport[1]?.GetValue<int>() ?? 0;
            if (width < 1 || width > 32768 || height < 1 || height > 32768)
                throw new InvalidOperationException("DOM 视口无效");
            var actualUserAgent = payload["userAgent"]?.GetValue<string>() ?? string.Empty;
            if (actualUserAgent != DefaultUserAgent)
                throw new InvalidOperationException("DOM 与 HTTP User-Agent 不一致");
            return new { result = taskResult, viewport = new[] { width, height }, userAgent = actualUserAgent };
        }
        finally
        {
            Interlocked.Exchange(ref _domBusy, 0);
        }
    }

    private static bool ValidDomMessageType(string? value) =>
        value != null && Regex.IsMatch(value, @"^[A-Za-z0-9._:-]{1,64}$");

    private static string MapDomError(string error) => error switch
    {
        "DOM result exceeds 64 KiB" => "DOM 结果超过 64 KiB",
        "DOM result is not JSON" => "DOM 任务未返回结构化结果",
        "DOM task returned no structured result" => "DOM 任务未返回结构化结果",
        "DOM viewport is unavailable" => "DOM 视口无效",
        "Website rejected this browser environment" => "DOM 验证失败",
        "DOM task reported a failure" => "DOM 验证失败",
        "DOM task already started" => "DOM 验证正在进行",
        _ => string.IsNullOrEmpty(error) || error.Length > 512 ? "DOM 验证失败" : error
    };

    private static string? FirstLine(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        var line = text.Split('\n')[0].Trim();
        const string prefix = "Error: ";
        return line.StartsWith(prefix, StringComparison.Ordinal) ? line[prefix.Length..].Trim() : line;
    }

    private static byte[] DecodeBase64Flexible(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return [];
        var sb = new StringBuilder(text.Length);
        foreach (var ch in text)
        {
            if (char.IsWhiteSpace(ch)) continue;
            sb.Append(ch switch { '-' => '+', '_' => '/', _ => ch });
        }
        var rem = sb.Length % 4;
        if (rem == 2) sb.Append("==");
        else if (rem == 3) sb.Append('=');
        return Convert.FromBase64String(sb.ToString());
    }

    private static bool IsBase64(string text)
    {
        try { DecodeBase64Flexible(text); return true; }
        catch { return false; }
    }

    private object? HandleCatalogProgress(JsonObject p)
    {
        var index = p["index"]?.GetValue<int?>() ?? -1;
        var error = p["error"]?.GetValue<string>() ?? string.Empty;
        if (index < 0 || index > 15) throw new ArgumentException("目录进度索引无效");
        if (error.Length > 4096) error = error[..4096];
        Log($"catalog.progress index={index} error={error}");
        PostUiMessage(new { type = "catalogProgress", index, error });
        return null;
    }

    private void PostUiMessage(object payload)
    {
        void Send()
        {
            try { _core.PostWebMessageAsJson(JsonSerializer.Serialize(payload, JsonOptions)); }
            catch { }
        }
        if (_uiContext == null || SynchronizationContext.Current == _uiContext) Send();
        else _uiContext.Post(_ => Send(), null);
    }

    private static string DecryptScript(string text)
    {
        var keysPath = Path.Combine(AppContext.BaseDirectory, "wwwroot", "runtime", "webox-script-keys.json");
        return ScriptDecryptor.Decrypt(text, keysPath);
    }

    private static byte[] InputBytes(string text, string? encoding) => (encoding ?? "utf8").ToLowerInvariant() switch
    {
        "base64" => DecodeBase64Flexible(text),
        "hex" => Convert.FromHexString(text),
        "latin1" => Encoding.Latin1.GetBytes(text),
        _ => Encoding.UTF8.GetBytes(text)
    };

    private static string HashHex(string algorithm, string text, string? inputEncoding = null)
    {
        var bytes = InputBytes(text, inputEncoding);
        byte[] hash = algorithm.ToUpperInvariant() switch
        {
            "MD5" => MD5.HashData(bytes),
            "SHA1" or "SHA-1" => SHA1.HashData(bytes),
            "SHA256" or "SHA-256" => SHA256.HashData(bytes),
            "SHA512" or "SHA-512" => SHA512.HashData(bytes),
            _ => throw new NotSupportedException("unsupported hash: " + algorithm)
        };
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private static string HmacHex(string algorithm, string text, string key, string? inputEncoding = null, string? keyEncoding = null)
    {
        var kb = InputBytes(key, keyEncoding);
        var tb = InputBytes(text, inputEncoding);
        byte[] hash = algorithm.ToUpperInvariant() switch
        {
            "MD5" => HMACMD5.HashData(kb, tb),
            "SHA1" or "SHA-1" => HMACSHA1.HashData(kb, tb),
            "SHA256" or "SHA-256" => HMACSHA256.HashData(kb, tb),
            "SHA512" or "SHA-512" => HMACSHA512.HashData(kb, tb),
            _ => throw new NotSupportedException("unsupported hmac: " + algorithm)
        };
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private static string EncodeText(JsonObject p)
    {
        var text = GetString(p, "text") ?? string.Empty;
        var from = (GetString(p, "from") ?? "utf8").ToLowerInvariant();
        var to = (GetString(p, "to") ?? "base64").ToLowerInvariant();
        var bytes = from switch
        {
            "utf8" or "utf-8" => Encoding.UTF8.GetBytes(text),
            "latin1" => Encoding.Latin1.GetBytes(text),
            "base64" => DecodeBase64Flexible(text),
            "hex" => Convert.FromHexString(text),
            _ => throw new NotSupportedException("unsupported encoding: " + from)
        };
        return to switch
        {
            "utf8" or "utf-8" => Encoding.UTF8.GetString(bytes),
            "latin1" => Encoding.Latin1.GetString(bytes),
            "base64" => Convert.ToBase64String(bytes),
            "hex" => Convert.ToHexString(bytes).ToLowerInvariant(),
            _ => throw new NotSupportedException("unsupported encoding: " + to)
        };
    }

    private static string AesTransform(JsonObject p)
    {
        var text = GetString(p, "text") ?? string.Empty;
        var keyText = GetString(p, "key") ?? string.Empty;
        var ivText = GetString(p, "iv") ?? string.Empty;
        var decrypt = GetBool(p, "decrypt", false);
        var mode = (GetString(p, "mode") ?? (string.IsNullOrEmpty(ivText) ? "ECB" : "CBC")).ToUpperInvariant();
        var paddingName = (GetString(p, "padding") ?? "Pkcs7").ToLowerInvariant();
        var inputEnc = (GetString(p, "inputEncoding") ?? (decrypt ? "hex" : "utf8")).ToLowerInvariant();
        var outputEnc = (GetString(p, "outputEncoding") ?? (decrypt ? "utf8" : "hex")).ToLowerInvariant();
        var keyEnc = (GetString(p, "keyEncoding") ?? "utf8").ToLowerInvariant();
        var ivEnc = (GetString(p, "ivEncoding") ?? "utf8").ToLowerInvariant();

        var key = NormalizeKey(DecodeBytes(keyText, keyEnc));
        var iv = DecodeBytes(ivText, ivEnc);
        var input = DecodeBytes(text, inputEnc);

        using var aes = Aes.Create();
        aes.Mode = mode == "ECB" ? CipherMode.ECB : CipherMode.CBC;
        aes.Padding = paddingName.Contains("none") ? PaddingMode.None : PaddingMode.PKCS7;
        aes.Key = key;
        if (aes.Mode != CipherMode.ECB)
        {
            if (iv.Length == 0) iv = new byte[16];
            if (iv.Length != 16) throw new ArgumentException("AES IV must be 16 bytes");
            aes.IV = iv;
        }

        using var transform = decrypt ? aes.CreateDecryptor() : aes.CreateEncryptor();
        var output = transform.TransformFinalBlock(input, 0, input.Length);
        return EncodeBytes(output, outputEnc);
    }

    private static string GzipTransform(JsonObject p)
    {
        var text = GetString(p, "text") ?? string.Empty;
        var decode = GetBool(p, "decode", false);
        var inputEnc = (GetString(p, "inputEncoding") ?? (decode ? "base64" : "utf8")).ToLowerInvariant();
        var outputEnc = (GetString(p, "outputEncoding") ?? (decode ? "utf8" : "base64")).ToLowerInvariant();
        var input = DecodeBytes(text, inputEnc);
        using var output = new MemoryStream();
        if (decode)
        {
            using var inputMs = new MemoryStream(input);
            using var gzip = new GZipStream(inputMs, CompressionMode.Decompress);
            gzip.CopyTo(output);
        }
        else
        {
            using (var gzip = new GZipStream(output, CompressionMode.Compress, true))
                gzip.Write(input, 0, input.Length);
        }
        return EncodeBytes(output.ToArray(), outputEnc);
    }

    private static string RsaTransform(JsonObject p)
    {
        var text = GetString(p, "text") ?? string.Empty;
        var key = GetString(p, "key") ?? throw new ArgumentException("key required");
        var decrypt = GetBool(p, "decrypt", false);
        using var rsa = RSA.Create();
        try { rsa.ImportFromPem(key); }
        catch
        {
            var body = key.Replace("-----BEGIN PUBLIC KEY-----", "")
                          .Replace("-----END PUBLIC KEY-----", "")
                          .Replace("\r", "").Replace("\n", "");
            var der = DecodeBase64Flexible(body);
            if (decrypt) rsa.ImportRSAPrivateKey(der, out _);
            else rsa.ImportSubjectPublicKeyInfo(der, out _);
        }
        if (decrypt)
        {
            var input = DecodeBase64Flexible(text);
            return Encoding.UTF8.GetString(rsa.Decrypt(input, RSAEncryptionPadding.Pkcs1));
        }
        var output = rsa.Encrypt(Encoding.UTF8.GetBytes(text), RSAEncryptionPadding.Pkcs1);
        return Convert.ToBase64String(output);
    }

    private static byte[] NormalizeKey(byte[] key)
    {
        if (key.Length is 16 or 24 or 32) return key;
        return SHA256.HashData(key)[..32];
    }

    private static byte[] DecodeBytes(string text, string encoding) => encoding.ToLowerInvariant() switch
    {
        "utf8" or "utf-8" => Encoding.UTF8.GetBytes(text),
        "latin1" => Encoding.Latin1.GetBytes(text),
        "base64" => DecodeBase64Flexible(text),
        "hex" => Convert.FromHexString(text),
        _ => throw new NotSupportedException("unsupported encoding: " + encoding)
    };

    private static string EncodeBytes(byte[] bytes, string encoding) => encoding.ToLowerInvariant() switch
    {
        "utf8" or "utf-8" => Encoding.UTF8.GetString(bytes),
        "latin1" => Encoding.Latin1.GetString(bytes),
        "base64" => Convert.ToBase64String(bytes),
        "hex" => Convert.ToHexString(bytes).ToLowerInvariant(),
        _ => throw new NotSupportedException("unsupported encoding: " + encoding)
    };

    private string StoreKey(string method, JsonObject p)
    {
        return method switch
        {
            "native.store.get" or "native.store.set" or "native.store.remove" => "native:" + (GetString(p, "key") ?? ""),
            "sharedCache.getItem" or "sharedCache.setItem" or "sharedCache.removeItem" =>
                "cache:" + (GetString(p, "namespace") ?? "") + "\u001f" + (GetString(p, "key") ?? ""),
            _ => "storage:" + (GetString(p, "key") ?? "")
        };
    }

    private object? StoreGet(string method, JsonObject p)
    {
        var key = StoreKey(method, p);
        lock (_storeLock)
        {
            var node = _store[key];
            if (node == null) return null;
            if (method == "native.store.get" && node is JsonValue jv && jv.TryGetValue<string>(out var rawStr))
            {
                var trimmed = rawStr.TrimStart();
                if (trimmed.StartsWith('{') || trimmed.StartsWith('['))
                {
                    try { return JsonNode.Parse(rawStr); } catch { }
                }
            }
            return node.DeepClone();
        }
    }

    private void StoreSet(string method, JsonObject p)
    {
        var key = StoreKey(method, p);
        var val = p["value"]?.DeepClone();
        lock (_storeLock)
        {
            if (val == null) _store.Remove(key);
            else _store[key] = val;
            SaveStore();
        }
    }

    private void StoreRemove(string method, JsonObject p)
    {
        var key = StoreKey(method, p);
        lock (_storeLock) { _store.Remove(key); SaveStore(); }
    }

    private void Log(string message)
    {
        try
        {
            File.AppendAllText(Path.Combine(_dataDir, "app.log"),
                $"{DateTime.Now:HH:mm:ss.fff} {message}{Environment.NewLine}");
        }
        catch { }
    }

    public void NotifyFullscreenChanged(bool fullscreen)
    {
        _fullscreen = fullscreen;
        try { _core.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "fullscreenChanged", fullscreen }, JsonOptions)); } catch { }
    }

    public void NotifyTheaterChanged(bool theater)
    {
        _theater = theater;
        try { _core.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "theaterChanged", theater }, JsonOptions)); } catch { }
    }

    private void LoadStore()
    {
        try
        {
            var path = Path.Combine(_dataDir, "storage.json");
            if (File.Exists(path))
                _store = JsonNode.Parse(File.ReadAllText(path))?.AsObject() ?? new JsonObject();
        }
        catch { _store = new JsonObject(); }
    }

    private void SaveStore()
    {
        try { File.WriteAllText(Path.Combine(_dataDir, "storage.json"), _store.ToJsonString(JsonOptions)); }
        catch { }
    }

    private static string? GetString(JsonObject p, string key) => p[key]?.GetValue<string>();
    private static int GetInt(JsonObject p, string key, int fallback) => p[key]?.GetValue<int>() ?? fallback;
    private static bool GetBool(JsonObject p, string key, bool fallback) => p[key]?.GetValue<bool>() ?? fallback;

    // ---- Binary Handle Store (LRU <= 128 handles, <= 64 MiB) ----

    private string RegisterBinaryLocked(byte[] data)
    {
        if (data.Length > 32 * 1024 * 1024) throw new ArgumentException("单个二进制块超过 32 MiB 上限");
        while (_binaries.Count >= 128 || _binaryTotalBytes + data.Length > 64L * 1024 * 1024)
        {
            if (_binaryOrder.First == null) break;
            var oldest = _binaryOrder.First.Value;
            _binaryOrder.RemoveFirst();
            if (_binaries.Remove(oldest, out var evicted)) _binaryTotalBytes -= evicted.Length;
        }
        var handle = "bin_" + (_binaryNextId++);
        _binaries[handle] = data;
        _binaryOrder.AddLast(handle);
        _binaryTotalBytes += data.Length;
        return handle;
    }

    private byte[] GetBinaryLocked(string handle) =>
        _binaries.TryGetValue(handle, out var data) ? data : throw new KeyNotFoundException("二进制句柄无效或已释放: " + handle);

    private string BinaryCreate(string base64)
    {
        var bytes = string.IsNullOrEmpty(base64) ? [] : DecodeBase64Flexible(base64);
        lock (_binaryLock) return RegisterBinaryLocked(bytes);
    }

    private string BinaryGetBase64(string handle)
    {
        lock (_binaryLock) return Convert.ToBase64String(GetBinaryLocked(handle));
    }

    private void BinaryRelease(string handle)
    {
        if (string.IsNullOrEmpty(handle)) return;
        lock (_binaryLock)
        {
            if (_binaries.Remove(handle, out var removed))
            {
                _binaryTotalBytes -= removed.Length;
                _binaryOrder.Remove(handle);
            }
        }
    }

    private int BinarySize(string handle)
    {
        lock (_binaryLock) return GetBinaryLocked(handle).Length;
    }

    private string BinaryRead(string handle, int offset, int length)
    {
        lock (_binaryLock)
        {
            var data = GetBinaryLocked(handle);
            if (offset < 0 || offset > data.Length) throw new ArgumentOutOfRangeException(nameof(offset));
            var take = length < 0 ? data.Length - offset : Math.Min(length, data.Length - offset);
            return Convert.ToBase64String(data, offset, take);
        }
    }

    private string BinarySlice(string handle, int offset, int? length)
    {
        lock (_binaryLock)
        {
            var data = GetBinaryLocked(handle);
            if (offset < 0 || offset > data.Length) throw new ArgumentOutOfRangeException(nameof(offset));
            var take = length.HasValue ? Math.Clamp(length.Value, 0, data.Length - offset) : (data.Length - offset);
            var copy = new byte[take];
            if (take > 0) Buffer.BlockCopy(data, offset, copy, 0, take);
            return RegisterBinaryLocked(copy);
        }
    }

    private string BinaryWrite(string handle, int offset, string base64)
    {
        if (offset < 0) throw new ArgumentOutOfRangeException(nameof(offset));
        var patch = string.IsNullOrEmpty(base64) ? [] : DecodeBase64Flexible(base64);
        if (patch.Length > 65536) throw new ArgumentException("单次写入超过 64 KiB");
        lock (_binaryLock)
        {
            var data = GetBinaryLocked(handle);
            var required = offset + patch.Length;
            if (required > data.Length)
            {
                var grown = new byte[required];
                Buffer.BlockCopy(data, 0, grown, 0, data.Length);
                _binaryTotalBytes += (grown.Length - data.Length);
                data = grown;
                _binaries[handle] = data;
            }
            if (patch.Length > 0) Buffer.BlockCopy(patch, 0, data, offset, patch.Length);
            return handle;
        }
    }

    private string BinaryPatch(string handle, JsonArray? patches)
    {
        lock (_binaryLock)
        {
            var src = GetBinaryLocked(handle);
            var maxLen = src.Length;
            var items = new List<(int Offset, byte[] Bytes)>();
            if (patches != null)
            {
                foreach (var node in patches)
                {
                    if (node is not JsonObject obj) continue;
                    var off = GetInt(obj, "offset", 0);
                    if (off < 0) throw new ArgumentOutOfRangeException(nameof(patches));
                    var b64 = GetString(obj, "data") ?? string.Empty;
                    var bytes = string.IsNullOrEmpty(b64) ? [] : DecodeBase64Flexible(b64);
                    if (off + bytes.Length > maxLen) maxLen = off + bytes.Length;
                    items.Add((off, bytes));
                }
            }
            var dst = new byte[maxLen];
            Buffer.BlockCopy(src, 0, dst, 0, src.Length);
            foreach (var (off, bytes) in items)
            {
                if (bytes.Length > 0) Buffer.BlockCopy(bytes, 0, dst, off, bytes.Length);
            }
            return RegisterBinaryLocked(dst);
        }
    }

    private string BinaryConcat(JsonArray? handles)
    {
        if (handles == null || handles.Count == 0) return BinaryCreate(string.Empty);
        lock (_binaryLock)
        {
            var chunks = new List<byte[]>(handles.Count);
            int total = 0;
            foreach (var node in handles)
            {
                var h = node?.GetValue<string>() ?? string.Empty;
                var chunk = GetBinaryLocked(h);
                chunks.Add(chunk);
                total = checked(total + chunk.Length);
            }
            var dst = new byte[total];
            int cursor = 0;
            foreach (var chunk in chunks)
            {
                Buffer.BlockCopy(chunk, 0, dst, cursor, chunk.Length);
                cursor += chunk.Length;
            }
            return RegisterBinaryLocked(dst);
        }
    }

    // ---- Encrypted Cover Fetch & AES-CBC Decode ----

    private async Task<string> HandleImageFetchAndDecodeAsync(JsonObject p)
    {
        var url = GetString(p, "url") ?? throw new ArgumentException("url required");
        var uri = new Uri(url, UriKind.Absolute);
        var mode = GetString(p, "proxy") ?? "global";
        var smartEligible = mode == "global" && IsSmartProxyActive() && !IsLocalHost(uri);
        var learned = smartEligible && IsLearnedProxyHost(uri.Host);
        using var queueCts = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        await _imageGate.WaitAsync(queueCts.Token);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(smartEligible && !learned ? 7 : 20));
        HttpResponseMessage response;
        try
        {
            using var req = BuildRequestMessage(HttpMethod.Get, uri, p);
            try
            {
                response = await SelectHttp(uri, p).SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            }
            catch (Exception ex) when (smartEligible && !learned && IsDirectNetworkBlockedError(ex, cts.IsCancellationRequested))
            {
                Log("image smart direct blocked, trying proxy: " + uri.Host);
                using var proxyCts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                using var proxyReq = BuildRequestMessage(HttpMethod.Get, uri, p);
                response = await SelectHttp(uri, p, false, true).SendAsync(proxyReq, HttpCompletionOption.ResponseHeadersRead, proxyCts.Token);
                LearnProxyHost(uri.Host);
            }
            catch (Exception ex) when (!IsLocalHost(uri) && mode != "proxy" && IsProxyRefusedError(ex))
            {
                Interlocked.Exchange(ref _customProxyBypassUntilTicks, Environment.TickCount64 + 12000L);
                _winProxy.MarkProxyUnreachable(TimeSpan.FromSeconds(12));
                Log("image proxy refused, retrying direct: " + uri.Host);
                using var directCts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                using var directReq = BuildRequestMessage(HttpMethod.Get, uri, p);
                response = await SelectHttp(uri, p, true, false).SendAsync(directReq, HttpCompletionOption.ResponseHeadersRead, directCts.Token);
            }
        }
        finally
        {
            _imageGate.Release();
        }
        using (response)
        {
            if ((int)response.StatusCode < 200 || (int)response.StatusCode >= 400)
                throw new HttpRequestException("HTTP " + (int)response.StatusCode);

            await using var stream = await response.Content.ReadAsStreamAsync(cts.Token);
            using var ms = new MemoryStream();
            var buf = new byte[8192];
            while (true)
            {
                var n = await stream.ReadAsync(buf, cts.Token);
                if (n <= 0) break;
                if (ms.Length + n > 8 * 1024 * 1024) throw new InvalidOperationException("封面图片超过 8 MiB");
                ms.Write(buf, 0, n);
            }
            var raw = ms.ToArray();

            if (p["decode"] is JsonObject dec)
            {
                var algo = (GetString(dec, "algorithm") ?? "").ToLowerInvariant();
                if (algo != "aes-cbc") throw new NotSupportedException("不支持的封面解密算法: " + algo);
                var keyHex = GetString(dec, "key") ?? throw new ArgumentException("缺少封面密钥");
                var ivHex = GetString(dec, "iv") ?? throw new ArgumentException("缺少封面 IV");
                var padding = (GetString(dec, "padding") ?? "pkcs7").ToLowerInvariant() == "none"
                    ? PaddingMode.None
                    : PaddingMode.PKCS7;
                var keyBytes = Convert.FromHexString(keyHex);
                var ivBytes = Convert.FromHexString(ivHex);
                using var aes = Aes.Create();
                aes.Key = keyBytes;
                aes.IV = ivBytes;
                aes.Mode = CipherMode.CBC;
                aes.Padding = padding;
                raw = aes.DecryptCbc(raw, ivBytes, padding);
            }

            var mime = SniffImageMime(raw) ?? response.Content.Headers.ContentType?.MediaType ?? "image/jpeg";
            return $"data:{mime};base64,{Convert.ToBase64String(raw)}";
        }
    }

    private static string? SniffImageMime(byte[] bytes)
    {
        if (bytes.Length >= 8 && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47)
            return "image/png";
        if (bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
            return "image/jpeg";
        if (bytes.Length >= 12 && bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46
            && bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50)
            return "image/webp";
        if (bytes.Length >= 6 && bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46)
            return "image/gif";
        return null;
    }

    // ---- Diagnostics, Screenshot, Session Prefix Clear, External Browser ----

    private string ReadDiagnostics()
    {
        var logPath = Path.Combine(_dataDir, "app.log");
        if (!File.Exists(logPath)) return "";
        try
        {
            using var fs = new FileStream(logPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            const int maxTail = 64 * 1024;
            if (fs.Length > maxTail) fs.Seek(-maxTail, SeekOrigin.End);
            using var sr = new StreamReader(fs, Encoding.UTF8);
            return sr.ReadToEnd();
        }
        catch (Exception ex) { return "读取日志失败: " + ex.Message; }
    }

    private void ClearDiagnostics()
    {
        try { File.WriteAllText(Path.Combine(_dataDir, "app.log"), ""); } catch { }
    }

    private string SaveScreenshot(string dataUrl, string title)
    {
        var comma = dataUrl.IndexOf(',');
        if (comma < 0) throw new ArgumentException("无效截图数据");
        var bytes = DecodeBase64Flexible(dataUrl[(comma + 1)..]);
        var picDir = Environment.GetFolderPath(Environment.SpecialFolder.MyPictures);
        var dir = string.IsNullOrWhiteSpace(picDir)
            ? Path.Combine(_dataDir, "screenshots")
            : Path.Combine(picDir, "MeiHaoTime");
        Directory.CreateDirectory(dir);
        var safeTitle = new string(title.Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c).ToArray()).Trim();
        if (string.IsNullOrEmpty(safeTitle)) safeTitle = "MeiHaoTime";
        if (safeTitle.Length > 36) safeTitle = safeTitle[..36];
        var path = Path.Combine(dir, $"{safeTitle}_{DateTime.Now:yyyyMMdd_HHmmss}.png");
        File.WriteAllBytes(path, bytes);
        return path;
    }

    private int ClearStorePrefix(string prefix)
    {
        if (string.IsNullOrEmpty(prefix)) return 0;
        var matches = new[] { $"native:{prefix}|", $"storage:{prefix}|", $"cache:{prefix}|" };
        int removed = 0;
        lock (_storeLock)
        {
            var keys = _store.Select(kv => kv.Key)
                .Where(k => matches.Any(m => k.StartsWith(m, StringComparison.Ordinal)))
                .ToArray();
            foreach (var k in keys)
            {
                _store.Remove(k);
                removed++;
            }
            if (removed > 0) SaveStore();
        }
        return removed;
    }

    public void Dispose()
    {
        try { _mediaProxy.Dispose(); } catch { }
    }

    private object BuildDiagnosticReport(JsonObject p)
    {
        var ver = UpdateService.GetCurrentVersion();
        var mode = StoragePaths.IsPortable ? "便携版" : "安装版";
        var wv2 = "未知";
        try { wv2 = _core?.Environment?.BrowserVersionString ?? "未知"; } catch { }
        var sourceCount = GetInt(p, "sourceCount", -1);
        var logTail = "";
        try
        {
            var raw = ReadDiagnostics();
            if (!string.IsNullOrWhiteSpace(raw))
            {
                var lines = raw.Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries);
                var tail = lines.Skip(Math.Max(0, lines.Length - 40))
                    .Select(l => Regex.Replace(l, @"https?://\S+", "<url>"));
                logTail = string.Join("\n", tail);
            }
        }
        catch { }

        var sb = new StringBuilder();
        sb.AppendLine($"应用版本: 莓好时光 v{ver} ({mode})");
        sb.AppendLine($"系统环境: {RuntimeInformation.OSDescription} ({RuntimeInformation.OSArchitecture})");
        sb.AppendLine($"WebView2: {wv2}");
        sb.AppendLine($"当前空间: {(_space == "second" ? "第二空间" : "第一空间")}");
        sb.AppendLine($"网络代理: {(_proxyEnabled ? "已启用自定义代理" : "系统默认")}");
        if (sourceCount >= 0) sb.AppendLine($"内容源数: {sourceCount}");
        sb.AppendLine($"诊断时间: {DateTime.Now:yyyy-MM-dd HH:mm:ss}");
        if (!string.IsNullOrWhiteSpace(logTail))
        {
            sb.AppendLine("--- 最近运行日志（已自动脱敏 URL） ---");
            sb.AppendLine(logTail);
        }
        return new { text = sb.ToString().TrimEnd(), version = ver, modeLabel = mode, webView2 = wv2 };
    }

    private static void OpenExternalUrl(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            throw new ArgumentException("仅支持打开 http/https 链接");
        Process.Start(new ProcessStartInfo(uri.ToString()) { UseShellExecute = true });
    }

    private object ClearSecondSpace()
    {
        if (_space == "second")
            return new { ok = false, message = "请先返回第一空间，再清理第二空间数据" };
        var secondDir = StoragePaths.ResolveSpaceDir("second");
        if (!Directory.Exists(secondDir)) return new { ok = true, message = "第二空间尚无数据" };
        try
        {
            Directory.Delete(secondDir, true);
            return new { ok = true, message = "已清理第二空间全部数据" };
        }
        catch (Exception ex)
        {
            return new { ok = false, message = "清理失败（请确认第二空间窗口已关闭）：" + ex.Message };
        }
    }

    private object GetPathsInfo()
    {
        var cfg = StoragePaths.Load();
        return new
        {
            appRoot = StoragePaths.AppRoot,
            isPortable = StoragePaths.IsPortable,
            primaryDataDir = string.IsNullOrWhiteSpace(cfg.PrimaryDataDir) ? StoragePaths.DefaultPrimaryDir : cfg.PrimaryDataDir,
            secondSpaceDir = string.IsNullOrWhiteSpace(cfg.SecondSpaceDir) ? StoragePaths.DefaultSecondDir : cfg.SecondSpaceDir,
            downloadsDir = string.IsNullOrWhiteSpace(cfg.DownloadsDir) ? Path.Combine(_dataDir, "downloads") : cfg.DownloadsDir,
            downloadsIsCustom = !string.IsNullOrWhiteSpace(cfg.DownloadsDir),
            activeDataDir = _dataDir,
            activeDownloadsDir = _downloads.DownloadsDir,
            space = _space
        };
    }

    private object PickStoragePath(string target)
    {
        var cfg = StoragePaths.Load();
        var current = target switch
        {
            "second" => string.IsNullOrWhiteSpace(cfg.SecondSpaceDir) ? StoragePaths.DefaultSecondDir : cfg.SecondSpaceDir,
            "downloads" => string.IsNullOrWhiteSpace(cfg.DownloadsDir) ? _downloads.DownloadsDir : cfg.DownloadsDir,
            _ => string.IsNullOrWhiteSpace(cfg.PrimaryDataDir) ? StoragePaths.DefaultPrimaryDir : cfg.PrimaryDataDir
        };
        string picked = "";
        if (_uiContext != null)
        {
            using var mre = new ManualResetEventSlim(false);
            _uiContext.Post(_ =>
            {
                try
                {
                    using var dlg = new FolderBrowserDialog
                    {
                        Description = "选择存储目录",
                        UseDescriptionForTitle = true,
                        SelectedPath = Directory.Exists(current) ? current : StoragePaths.AppRoot
                    };
                    if (dlg.ShowDialog() == DialogResult.OK) picked = dlg.SelectedPath;
                }
                finally { mre.Set(); }
            }, null);
            mre.Wait();
        }
        if (string.IsNullOrWhiteSpace(picked))
            return new { ok = false, cancelled = true };

        if (target == "second") cfg.SecondSpaceDir = picked;
        else if (target == "downloads") cfg.DownloadsDir = picked;
        else cfg.PrimaryDataDir = picked;

        StoragePaths.Save(cfg);
        return new { ok = true, cancelled = false, path = picked, restartRequired = true };
    }

    private object TransferSourceToSpace(string targetSpace, JsonObject? source)
    {
        if (source == null) throw new ArgumentException("缺少内容源数据");
        var normalizedTarget = string.Equals(targetSpace, "second", StringComparison.OrdinalIgnoreCase) ? "second" : "primary";
        var targetDir = StoragePaths.ResolveSpaceDir(normalizedTarget);
        Directory.CreateDirectory(targetDir);
        var queuePath = Path.Combine(targetDir, "incoming_sources.json");
        JsonArray arr;
        try
        {
            arr = File.Exists(queuePath)
                ? (JsonNode.Parse(File.ReadAllText(queuePath)) as JsonArray ?? new JsonArray())
                : new JsonArray();
        }
        catch { arr = new JsonArray(); }
        arr.Add(JsonNode.Parse(source.ToJsonString(JsonOptions)));
        File.WriteAllText(queuePath, arr.ToJsonString(JsonOptions));
        return new { ok = true, targetSpace = normalizedTarget, queuePath };
    }

    private JsonArray ConsumeIncomingSources()
    {
        var queuePath = Path.Combine(_dataDir, "incoming_sources.json");
        if (!File.Exists(queuePath)) return new JsonArray();
        try
        {
            var arr = JsonNode.Parse(File.ReadAllText(queuePath)) as JsonArray ?? new JsonArray();
            File.Delete(queuePath);
            return arr;
        }
        catch
        {
            return new JsonArray();
        }
    }

    private static long DirSize(string path)
    {
        if (!Directory.Exists(path)) return 0;
        long total = 0;
        try
        {
            foreach (var f in Directory.EnumerateFiles(path, "*", SearchOption.AllDirectories))
            {
                try { total += new FileInfo(f).Length; } catch { }
            }
        }
        catch { }
        return total;
    }

    private object GetCacheStats()
    {
        var downloadsBytes = DirSize(_downloads.DownloadsDir);
        var partsBytes = DirSize(Path.Combine(_downloads.DownloadsDir, ".parts"));
        var webCache = Path.Combine(_dataDir, "WebView2", "EBWebView", "Default", "Cache");
        var codeCache = Path.Combine(_dataDir, "WebView2", "EBWebView", "Default", "Code Cache");
        var webViewCacheBytes = DirSize(webCache) + DirSize(codeCache);
        var storeFile = Path.Combine(_dataDir, "store.json");
        var storeBytes = File.Exists(storeFile) ? new FileInfo(storeFile).Length : 0L;
        return new
        {
            downloadsBytes,
            partsBytes,
            webViewCacheBytes,
            storeBytes,
            totalBytes = downloadsBytes + webViewCacheBytes + storeBytes,
            dataDir = _dataDir
        };
    }

    private object ClearCacheType(string type)
    {
        var t = (type ?? "all").ToLowerInvariant();
        if (t is "video" or "all")
        {
            var partsDir = Path.Combine(_downloads.DownloadsDir, ".parts");
            if (Directory.Exists(partsDir))
            {
                try
                {
                    foreach (var d in Directory.EnumerateDirectories(partsDir))
                    {
                        try { Directory.Delete(d, true); } catch { }
                    }
                }
                catch { }
            }
        }
        if (t is "image" or "all")
        {
            var imgCache = Path.Combine(_dataDir, "image_cache");
            if (Directory.Exists(imgCache))
            {
                try { Directory.Delete(imgCache, true); } catch { }
            }
            if (_uiContext != null)
            {
                _uiContext.Post(async _ =>
                {
                    try { await _core.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache); }
                    catch { }
                }, null);
            }
        }
        if (t is "api" or "all")
        {
            _cacheGeneration++;
            lock (_storeLock)
            {
                var keys = _store.Select(kv => kv.Key)
                    .Where(k => k.StartsWith("sharedCache:", StringComparison.Ordinal) || k.StartsWith("cache:", StringComparison.Ordinal))
                    .ToArray();
                foreach (var k in keys) _store.Remove(k);
                if (keys.Length > 0) SaveStore();
            }
        }
        return new { ok = true, type = t, cacheGeneration = _cacheGeneration };
    }

    private int ResetAnonymousDevice(string prefix)
    {
        int removed = 0;
        var tokenRegex = new Regex(@"(device|anon|did|uuid|install|token|guest|register)", RegexOptions.IgnoreCase);
        lock (_storeLock)
        {
            var keys = _store.Select(kv => kv.Key).Where(k =>
            {
                if (!string.IsNullOrEmpty(prefix))
                {
                    var pMatch = k.StartsWith($"native:{prefix}|", StringComparison.Ordinal)
                        || k.StartsWith($"storage:{prefix}|", StringComparison.Ordinal)
                        || k.StartsWith($"cache:{prefix}|", StringComparison.Ordinal);
                    if (!pMatch) return false;
                }
                return tokenRegex.IsMatch(k);
            }).ToArray();
            foreach (var k in keys) { _store.Remove(k); removed++; }
            if (removed > 0) SaveStore();
        }
        return removed;
    }

    private static object[] GetOpenSourceLicenses() =>
    [
        new { name = "hls.js", license = "Apache-2.0", desc = "HTTP Live Streaming (HLS) 客户端流媒体播放与切片解析引擎" },
        new { name = "Cheerio", license = "MIT", desc = "快速灵活的服务器端 HTML DOM 解析器（用于 WeBox 内容源 HTML 抓取）" },
        new { name = "CryptoJS", license = "MIT", desc = "JavaScript 标准加密算法库（AES / MD5 / SHA / HMAC）" },
        new { name = "Microsoft.Web.WebView2", license = "BSD-3-Clause", desc = "基于 Chromium 的 Windows 桌面混合渲染与 JS 沙箱宿主" },
        new { name = ".NET 8 Runtime & WinForms", license = "MIT", desc = "跨代桌面窗口、异步并发网络栈、GZip 与原生加密托管运行时" },
        new { name = "WeBox Protocol & Builtin Audio Modules", license = "WeBox Compatibility Notice", desc = "兼容 WeBox 1.x JS 源协议、M3U/Xtream 直播及内置播客/电台目录协议" }
    ];
}
