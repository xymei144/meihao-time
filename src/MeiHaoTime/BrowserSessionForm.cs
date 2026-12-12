using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MeiHaoTime;

public sealed class BrowserSessionManager
{
    private readonly string _dataDir;
    private readonly CookieContainer _cookies;
    private readonly Func<Uri, HttpClient> _httpSelector;
    private readonly SynchronizationContext? _uiContext;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private BrowserSessionForm? _activeForm;

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };

    public BrowserSessionManager(
        string dataDir,
        CookieContainer cookies,
        Func<Uri, HttpClient> httpSelector,
        SynchronizationContext? uiContext)
    {
        _dataDir = dataDir;
        _cookies = cookies;
        _httpSelector = httpSelector;
        _uiContext = uiContext;
    }

    private static Exception BrowserFail(string code, string message, object? details = null)
    {
        var payload = JsonSerializer.Serialize(new { code, message, details = details ?? new { } }, JsonOptions);
        return new InvalidOperationException("WBX_BROWSER:" + payload);
    }

    public async Task<object> RunAsync(JsonObject p, Func<bool>? foregroundCheck)
    {
        if (Encoding.UTF8.GetByteCount(p.ToJsonString(JsonOptions)) > 128 * 1024)
            throw BrowserFail("INVALID_RESPONSE", "网页任务超过 128 KiB");

        var url = p["url"]?.GetValue<string>() ?? "";
        if (string.IsNullOrWhiteSpace(url) || url.Length > 8192 || !Uri.TryCreate(url, UriKind.Absolute, out var entryUri))
            throw BrowserFail("UNSUPPORTED", "网页地址无效");
        if (!entryUri.Scheme.Equals("https", StringComparison.OrdinalIgnoreCase))
            throw BrowserFail("UNSUPPORTED", "网页会话需要 HTTPS，且地址不能超过 8192 字符");

        var sourceId = p["__sourceId"]?.GetValue<string>() ?? "default";
        var navOrigins = ReadStringList(p["navigationOrigins"] as JsonArray);
        var entryOrigin = entryUri.GetLeftPart(UriPartial.Authority);
        if (navOrigins.Count > 0 && !navOrigins.Any(o => string.Equals(o.TrimEnd('/'), entryOrigin, StringComparison.OrdinalIgnoreCase)))
            throw BrowserFail("UNSUPPORTED", "网页入口不在导航来源内");

        var reqUa = p["userAgent"]?.GetValue<string>();
        if (!string.IsNullOrEmpty(reqUa) && reqUa != HostBridge.DefaultUserAgent)
            throw BrowserFail("UNSUPPORTED", "网页会话 User-Agent 与宿主不一致");

        if (foregroundCheck != null && !foregroundCheck())
            throw BrowserFail("CANCELLED", "网页任务已离开前台");

        if (!await _gate.WaitAsync(5000))
            throw BrowserFail("RATE_LIMITED", "网页任务排队超过 5 秒，请稍后重试");

        try
        {
            var timeoutMs = Math.Clamp(p["timeoutMs"]?.GetValue<int?>() ?? 45000, 5000, 120000);
            var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sourceId)))[..12].ToLowerInvariant();
            var profileDir = Path.Combine(_dataDir, "browser_profiles", hash);
            Directory.CreateDirectory(profileDir);

            return await RunOnUiThreadAsync(async () =>
            {
                using var form = new BrowserSessionForm(url, profileDir, navOrigins, p, _cookies, _httpSelector, timeoutMs);
                _activeForm = form;
                try { return await form.ExecuteAsync(); }
                finally { if (ReferenceEquals(_activeForm, form)) _activeForm = null; }
            });
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<object> OpenInteractiveLoginAsync(JsonObject p)
    {
        var url = p["url"]?.GetValue<string>() ?? "";
        if (string.IsNullOrWhiteSpace(url) || url.Length > 8192 || !Uri.TryCreate(url, UriKind.Absolute, out var entryUri)
            || (entryUri.Scheme != "https" && entryUri.Scheme != "http"))
            throw BrowserFail("UNSUPPORTED", "请输入有效的 http/https 网址");

        var sourceId = p["sourceId"]?.GetValue<string>() ?? "default";
        var existing = _activeForm;
        if (existing != null && !existing.IsDisposed)
        {
            try { existing.CancelAndClose(); } catch { }
        }
        if (!await _gate.WaitAsync(5000))
            throw BrowserFail("RATE_LIMITED", "当前有正在进行的网页会话，请稍后重试");

        try
        {
            var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sourceId)))[..12].ToLowerInvariant();
            var profileDir = Path.Combine(_dataDir, "browser_profiles", hash);
            Directory.CreateDirectory(profileDir);
            var spec = new JsonObject
            {
                ["url"] = url,
                ["__interactiveLogin"] = true
            };
            return await RunOnUiThreadAsync(async () =>
            {
                using var form = new BrowserSessionForm(url, profileDir, [], spec, _cookies, _httpSelector, 300000);
                _activeForm = form;
                try { return await form.ExecuteAsync(); }
                finally { if (ReferenceEquals(_activeForm, form)) _activeForm = null; }
            });
        }
        finally
        {
            _gate.Release();
        }
    }

    private Task<object> RunOnUiThreadAsync(Func<Task<object>> action)
    {
        if (_uiContext == null || SynchronizationContext.Current == _uiContext) return action();
        var tcs = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
        _uiContext.Post(async _ =>
        {
            try { tcs.TrySetResult(await action()); }
            catch (Exception ex) { tcs.TrySetException(ex); }
        }, null);
        return tcs.Task;
    }

    private static List<string> ReadStringList(JsonArray? arr)
    {
        var list = new List<string>();
        if (arr == null) return list;
        foreach (var item in arr)
        {
            var v = item?.GetValue<string>();
            if (!string.IsNullOrWhiteSpace(v)) list.Add(v);
        }
        return list;
    }
}

internal sealed class BrowserSessionForm : Form
{
    private readonly string _entryUrl;
    private readonly string _profileDir;
    private readonly List<string> _navOrigins;
    private readonly JsonObject _spec;
    private readonly CookieContainer _cookies;
    private readonly Func<Uri, HttpClient> _httpSelector;
    private readonly int _timeoutMs;

    private readonly WebView2 _webView;
    private readonly Label _statusLabel;
    private readonly TextBox _urlBox;
    private readonly Button _openExternalBtn;
    private readonly Button _doneBtn;
    private readonly Button _cancelBtn;

    private readonly TaskCompletionSource<object> _tcs = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly List<JsonObject> _media = [];
    private readonly HashSet<string> _mediaKeys = new(StringComparer.Ordinal);
    private readonly string _channel = "__wbObs_" + Guid.NewGuid().ToString("N")[..8];
    private readonly string _token = Guid.NewGuid().ToString("N");
    private bool _finished;
    private CancellationTokenSource? _cts;

    public BrowserSessionForm(
        string entryUrl,
        string profileDir,
        List<string> navOrigins,
        JsonObject spec,
        CookieContainer cookies,
        Func<Uri, HttpClient> httpSelector,
        int timeoutMs)
    {
        _entryUrl = entryUrl;
        _profileDir = profileDir;
        _navOrigins = navOrigins;
        _spec = spec;
        _cookies = cookies;
        _httpSelector = httpSelector;
        _timeoutMs = timeoutMs;

        Text = "莓好时光 · 网页会话验证（请完成登录后等待自动同步或点击完成）";
        Width = 1040;
        Height = 740;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(20, 22, 28);
        ForeColor = Color.White;

        var bar = new Panel
        {
            Dock = DockStyle.Top,
            Height = 76,
            Padding = new Padding(12, 8, 12, 8),
            BackColor = Color.FromArgb(28, 31, 40)
        };

        _statusLabel = new Label
        {
            Dock = DockStyle.Top,
            Height = 22,
            ForeColor = Color.FromArgb(210, 216, 228),
            Text = "正在加载网页会话。如站点要求登录或人机验证，请在下方窗口由您本人亲自完成。"
        };

        var row = new Panel { Dock = DockStyle.Bottom, Height = 34 };
        _cancelBtn = new Button
        {
            Dock = DockStyle.Right,
            Width = 76,
            Text = "取消",
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(55, 60, 74),
            ForeColor = Color.White
        };
        _doneBtn = new Button
        {
            Dock = DockStyle.Right,
            Width = 110,
            Text = "已完成验证",
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(229, 9, 20),
            ForeColor = Color.White
        };
        _openExternalBtn = new Button
        {
            Dock = DockStyle.Right,
            Width = 96,
            Text = "系统浏览器",
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(44, 52, 68),
            ForeColor = Color.White
        };
        _openExternalBtn.Click += (_, _) =>
        {
            var url = _webView?.Source?.ToString() ?? _entryUrl;
            if (!Uri.TryCreate(url, UriKind.Absolute, out var u)
                || (u.Scheme != Uri.UriSchemeHttp && u.Scheme != Uri.UriSchemeHttps)) return;
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
        };
        _urlBox = new TextBox
        {
            Dock = DockStyle.Fill,
            ReadOnly = true,
            BackColor = Color.FromArgb(16, 18, 24),
            ForeColor = Color.LightGray,
            BorderStyle = BorderStyle.FixedSingle,
            Text = entryUrl
        };

        row.Controls.Add(_urlBox);
        row.Controls.Add(_openExternalBtn);
        row.Controls.Add(_doneBtn);
        row.Controls.Add(_cancelBtn);
        bar.Controls.Add(_statusLabel);
        bar.Controls.Add(row);

        _webView = new WebView2 { Dock = DockStyle.Fill };
        Controls.Add(_webView);
        Controls.Add(bar);

        if (_spec["__interactiveLogin"]?.GetValue<bool>() == true)
        {
            Text = "莓好时光 · 网页登录与 Cookie 同步";
            _statusLabel.Text = "请在下方完成站点登录或人机验证，完成后点击右上角「完成并同步 Cookie」。";
            _doneBtn.Text = "完成并同步 Cookie";
            _doneBtn.Width = 148;
        }

        _doneBtn.Click += async (_, _) => await CompleteAsync();
        _cancelBtn.Click += (_, _) => FailAndClose("CANCELLED", "用户取消了网页会话");
        FormClosing += (_, _) =>
        {
            if (!_finished) FailAndClose("CANCELLED", "网页会话窗口已关闭");
        };
    }

    public async Task<object> ExecuteAsync()
    {
        Show();
        BringToForeground();
        _cts = new CancellationTokenSource(_timeoutMs);
        _cts.Token.Register(() =>
        {
            if (_finished || IsDisposed) return;
            try { BeginInvoke(() => FailAndClose("TIMEOUT", "网页验证超过总时限，已停止本轮任务")); } catch { }
        });

        try
        {
            var env = await CoreWebView2Environment.CreateAsync(null, _profileDir);
            await _webView.EnsureCoreWebView2Async(env);
            var core = _webView.CoreWebView2;
            core.Settings.UserAgent = HostBridge.DefaultUserAgent;
            core.Settings.IsStatusBarEnabled = false;

            await core.AddScriptToExecuteOnDocumentCreatedAsync(BuildObserverScript());
            core.WebMessageReceived += OnMediaMessage;
            core.NavigationStarting += OnNavigationStarting;
            core.NavigationCompleted += async (_, _) =>
            {
                _urlBox.Text = core.Source;
                await RunWorkflowLoopAsync();
            };

            _webView.Source = new Uri(_entryUrl);
        }
        catch (Exception ex)
        {
            FailAndClose("NETWORK", "网页会话初始化失败：" + ex.Message);
        }

        return await _tcs.Task;
    }

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (_navOrigins.Count == 0) return;
        if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri)) return;
        if (uri.Scheme is not ("http" or "https")) return;
        var origin = uri.GetLeftPart(UriPartial.Authority);
        if (!_navOrigins.Any(o => string.Equals(o.TrimEnd('/'), origin, StringComparison.OrdinalIgnoreCase)))
        {
            e.Cancel = true;
            _statusLabel.Text = "已拦截跳转到未声明的来源：" + origin;
        }
    }

    private void OnMediaMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            var raw = e.TryGetWebMessageAsString();
            if (string.IsNullOrEmpty(raw)) return;
            var obj = JsonNode.Parse(raw) as JsonObject;
            if (obj == null) return;
            if (obj["token"]?.GetValue<string>() != _token) return;
            var url = obj["url"]?.GetValue<string>() ?? "";
            var kind = obj["kind"]?.GetValue<string>() ?? "element";
            var ready = obj["ready"]?.GetValue<int?>() ?? 0;
            var key = $"{kind}:{url}:{ready >= 1}";
            if (_mediaKeys.Add(key) && _media.Count < 32)
            {
                obj.Remove("token");
                _media.Add(obj);
            }
        }
        catch { }
    }

    private async Task RunWorkflowLoopAsync()
    {
        if (_finished) return;
        var core = _webView.CoreWebView2;
        if (core == null) return;

        // Passively run read-only waitFor/evaluate steps; never auto-solve CAPTCHAs.
        if (_spec["steps"] is JsonArray steps)
        {
            foreach (var stepNode in steps)
            {
                if (_finished || _cts?.IsCancellationRequested == true) return;
                if (stepNode is not JsonObject step) continue;
                var type = step["type"]?.GetValue<string>() ?? "";
                if (type == "evaluate")
                {
                    var expr = step["expression"]?.GetValue<string>() ?? "";
                    if (!string.IsNullOrWhiteSpace(expr))
                    {
                        try { await core.ExecuteScriptAsync(expr); } catch { }
                    }
                }
                else if (type == "waitFor")
                {
                    var expr = step["expression"]?.GetValue<string>() ?? "false";
                    while (!_finished && _cts?.IsCancellationRequested == false)
                    {
                        var val = await EvalBoolAsync(core, expr);
                        if (val) break;
                        await Task.Delay(350);
                    }
                }
                else if (type is "tap" or "fill" or "click")
                {
                    _statusLabel.Text = "检测到站点交互/验证步骤，请您亲自在窗口中完成操作，然后点击右上角「已完成验证」。";
                }
            }
        }

        var successExpr = (_spec["success"] as JsonObject)?["expression"]?.GetValue<string>();
        var failureExpr = (_spec["failure"] as JsonObject)?["expression"]?.GetValue<string>();
        if (string.IsNullOrWhiteSpace(successExpr) && string.IsNullOrWhiteSpace(failureExpr)) return;

        while (!_finished && _cts?.IsCancellationRequested == false)
        {
            if (!string.IsNullOrWhiteSpace(failureExpr))
            {
                var failRaw = await core.ExecuteScriptAsync($"JSON.stringify((() => ({failureExpr}))())");
                if (TryParseFailure(failRaw, out var failMsg))
                {
                    if (failMsg.Contains("INTERACTION_REQUIRED", StringComparison.OrdinalIgnoreCase))
                    {
                        _statusLabel.Text = "检测到站点要求登录或人机验证，请您亲自在下方窗口完成后点击右上角「已完成验证」。";
                    }
                    else
                    {
                        var failCode = failMsg.Contains("RATE_LIMITED", StringComparison.OrdinalIgnoreCase)
                            ? "RATE_LIMITED"
                            : "BROWSER_REJECTED";
                        FailAndClose(failCode, failMsg);
                        return;
                    }
                }
            }
            if (!string.IsNullOrWhiteSpace(successExpr) && await EvalBoolAsync(core, successExpr))
            {
                await CompleteAsync();
                return;
            }
            await Task.Delay(450);
        }
    }

    private static async Task<bool> EvalBoolAsync(CoreWebView2 core, string expr)
    {
        try
        {
            var raw = await core.ExecuteScriptAsync($"Boolean({expr})");
            return string.Equals(raw.Trim(), "true", StringComparison.OrdinalIgnoreCase);
        }
        catch { return false; }
    }

    private static bool TryParseFailure(string scriptResult, out string msg)
    {
        msg = "";
        try
        {
            var inner = JsonSerializer.Deserialize<string>(scriptResult);
            if (string.IsNullOrEmpty(inner) || inner is "false" or "null" or "undefined") return false;
            msg = inner.Trim('"');
            return !string.IsNullOrEmpty(msg);
        }
        catch { return false; }
    }

    private async Task CompleteAsync()
    {
        if (_finished) return;
        _finished = true;
        _cts?.Dispose();
        try
        {
            var core = _webView.CoreWebView2;
            var currentUrl = core?.Source ?? _entryUrl;
            var targetUri = new Uri(currentUrl, UriKind.Absolute);

            var syncedCookieCount = 0;
            var cookiePairs = new List<string>();
            var seenCookieNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (core != null)
            {
                var originsToRead = new List<Uri> { targetUri };
                if (Uri.TryCreate(_entryUrl, UriKind.Absolute, out var entryUri)
                    && !string.Equals(entryUri.GetLeftPart(UriPartial.Authority), targetUri.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase))
                {
                    originsToRead.Add(entryUri);
                }
                foreach (var originUri in originsToRead)
                {
                    var webCookies = await core.CookieManager.GetCookiesAsync(originUri.GetLeftPart(UriPartial.Authority));
                    if (webCookies.Count > 256)
                    {
                        SetFailure("SESSION_SYNC_FAILED", "网页会话迁移超过 Cookie 数量限制");
                        return;
                    }
                    foreach (var c in webCookies)
                    {
                        try
                        {
                            var netCookie = c.ToSystemNetCookie();
                            _cookies.Add(originUri, netCookie);
                            syncedCookieCount++;
                            if (originUri == targetUri && seenCookieNames.Add(netCookie.Name))
                                cookiePairs.Add($"{netCookie.Name}={netCookie.Value}");
                        }
                        catch { }
                    }
                }
            }

            bool nativeChecked = true;
            if (_spec["check"] is JsonObject chk)
            {
                var checkUrl = chk["url"]?.GetValue<string>() ?? currentUrl;
                var checkUri = new Uri(checkUrl, UriKind.Absolute);
                using var req = new HttpRequestMessage(HttpMethod.Get, checkUri);
                req.Headers.UserAgent.ParseAdd(HostBridge.DefaultUserAgent);
                using var resp = await _httpSelector(checkUri).SendAsync(req);
                var body = await resp.Content.ReadAsStringAsync();
                var contains = chk["contains"]?.GetValue<string>();
                var notContains = chk["notContains"]?.GetValue<string>();
                if (!string.IsNullOrEmpty(contains) && !body.Contains(contains, StringComparison.Ordinal))
                    nativeChecked = false;
                if (!string.IsNullOrEmpty(notContains) && body.Contains(notContains, StringComparison.Ordinal))
                    nativeChecked = false;
                var selector = chk["selector"]?.GetValue<string>();
                var rejectSelector = chk["rejectSelector"]?.GetValue<string>();
                if (nativeChecked && core != null && (!string.IsNullOrEmpty(selector) || !string.IsNullOrEmpty(rejectSelector)))
                {
                    var checkScript = $@"(() => {{
                        try {{
                            const doc = new DOMParser().parseFromString({JsonSerializer.Serialize(body)}, 'text/html');
                            const sel = {JsonSerializer.Serialize(selector ?? "")};
                            const rej = {JsonSerializer.Serialize(rejectSelector ?? "")};
                            if (sel && !doc.querySelector(sel)) return false;
                            if (rej && doc.querySelector(rej)) return false;
                            return true;
                        }} catch (_) {{ return false; }}
                    }})()";
                    nativeChecked = await EvalBoolAsync(core, checkScript);
                }
                if (!nativeChecked)
                {
                    SetFailure("INVALID_RESPONSE", "网页已完成，但原生请求未取得预期内容");
                    return;
                }
            }

            _finished = true;
            CancelTimer();
            _tcs.TrySetResult(new
            {
                outcome = "completed",
                cookiesSynced = true,
                cookieCount = syncedCookieCount,
                cookieHeader = string.Join("; ", cookiePairs),
                finalUrl = currentUrl,
                nativeChecked,
                userAgent = HostBridge.DefaultUserAgent,
                media = _media
            });
            Close();
        }
        catch (Exception ex)
        {
            SetFailure("SESSION_SYNC_FAILED", "网页 Cookie 同步失败：" + ex.Message);
        }
    }

    public void CancelAndClose()
    {
        if (_finished || IsDisposed) return;
        try { BeginInvoke(() => FailAndClose("CANCELLED", "已切换到新的网页登录窗口")); } catch { }
    }

    private void BringToForeground()
    {
        try
        {
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            TopMost = true;
            Activate();
            BringToFront();
            TopMost = false;
        }
        catch { }
    }

    private void CancelTimer()
    {
        var cts = Interlocked.Exchange(ref _cts, null);
        if (cts == null) return;
        try { cts.Cancel(); } catch { }
        try { cts.Dispose(); } catch { }
    }

    private void FailAndClose(string code, string message)
    {
        if (_finished) return;
        _finished = true;
        CancelTimer();
        SetFailure(code, message);
    }

    private void SetFailure(string code, string message)
    {
        _finished = true;
        CancelTimer();
        var payload = JsonSerializer.Serialize(new { code, message, details = new { } });
        _tcs.TrySetException(new InvalidOperationException("WBX_BROWSER:" + payload));
        try { if (!IsDisposed) Close(); } catch { }
    }

    private string BuildObserverScript()
    {
        // Mirrors WeBox assets/web-media-observer.js with random token and single-use channel cleanup
        return $@"(function(){{
'use strict';
var token={JsonSerializer.Serialize(_token)};
var bridge=window.chrome&&window.chrome.webview;
if(!bridge||!bridge.postMessage)return;
var sent=Object.create(null),total=0,pending=false,started=new WeakSet(),starts=0;
function report(value,kind,video){{
  if(!value||total>=32)return;
  try{{
    var url=new URL(value,location.href).href;
    if(!/^https?:\/\//i.test(url)||url.length>8192)return;
    var ready=video?video.readyState||0:0;
    var key=kind+':'+url+':'+(ready>=1);
    if(sent[key])return;
    sent[key]=true;total++;
    var page=/^https?:/i.test(location.href)?location.href:document.referrer;
    bridge.postMessage(JSON.stringify({{token:token,url:url,page:page,kind:kind,ready:ready,duration:video&&Number.isFinite(video.duration)?video.duration:0}}));
  }}catch(_){{}}
}}
function inspect(video){{
  if(total>=32)return;
  report(video.currentSrc||video.src,'element',video);
  try{{if(!started.has(video)&&starts<4){{started.add(video);starts++;video.muted=true;var p=video.play();if(p&&p.catch)p.catch(function(){{}});}}}}catch(_){{}}
}}
function scan(){{pending=false;try{{document.querySelectorAll('video').forEach(inspect);}}catch(_){{}}}}
function schedule(){{if(!pending){{pending=true;setTimeout(scan,60);}}}}
['loadedmetadata','durationchange','loadstart','playing'].forEach(function(ev){{document.addEventListener(ev,function(e){{if(e.target&&e.target.tagName==='VIDEO')inspect(e.target);}},true);}});
document.addEventListener('DOMContentLoaded',scan,{{once:true}});
new MutationObserver(schedule).observe(document,{{childList:true,subtree:true,attributes:true,attributeFilter:['src']}});
function manifest(url,type){{if(/mpegurl|dash\+xml/i.test(type||''))report(url,'manifest');}}
if(window.fetch){{var f=window.fetch;window.fetch=function(){{return f.apply(this,arguments).then(function(r){{try{{manifest(r.url,r.headers.get('content-type'));}}catch(_){{}}return r;}});}};}}
if(window.XMLHttpRequest){{var o=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(){{this.addEventListener('load',function(){{try{{manifest(this.responseURL,this.getResponseHeader('Content-Type'));}}catch(_){{}}}},{{once:true}});return o.apply(this,arguments);}};}}
scan();
}})();";
    }
}
