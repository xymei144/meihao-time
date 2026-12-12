using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace MeiHaoTime;

public sealed class LocalMediaProxy : IDisposable
{
    public sealed class CencSegment
    {
        public long Start { get; set; }
        public long Size { get; set; }
        public byte[]? Data { get; set; }
        public long RemoteOffset { get; set; }
        public bool IsInline => Data != null;
    }

    public sealed class CencSample
    {
        public long Offset { get; set; }
        public long Size { get; set; }
        public byte[] Iv { get; set; } = new byte[16];
    }

    private sealed class CencSession
    {
        public string Token { get; init; } = "";
        public string SourceUrl { get; init; } = "";
        public Dictionary<string, string> Headers { get; init; } = new(StringComparer.OrdinalIgnoreCase);
        public byte[] Key { get; init; } = [];
        public long TotalSize { get; init; }
        public List<CencSegment> Segments { get; init; } = [];
        public List<CencSample> Samples { get; init; } = [];
    }

    private sealed class RemuxSession
    {
        public string Token { get; init; } = "";
        public string SourceUrl { get; init; } = "";
        public Dictionary<string, string> Headers { get; init; } = new(StringComparer.OrdinalIgnoreCase);
    }

    private sealed class ProxySession
    {
        public string Token { get; init; } = "";
        public string BaseUrl { get; init; } = "";
        public Dictionary<string, string> Headers { get; init; } = new(StringComparer.OrdinalIgnoreCase);
    }

    private readonly Func<Uri, HttpClient> _httpSelector;
    private readonly Action<string> _logger;
    private readonly HttpListener _listener = new();
    private readonly CancellationTokenSource _cts = new();
    private readonly ConcurrentDictionary<string, CencSession> _cencSessions = new();
    private readonly ConcurrentDictionary<string, RemuxSession> _remuxSessions = new();
    private readonly ConcurrentDictionary<string, ProxySession> _proxySessions = new();
    private readonly LinkedList<string> _cencLru = new();
    private readonly LinkedList<string> _remuxLru = new();
    private readonly LinkedList<string> _proxyLru = new();
    private readonly object _lruLock = new();
    private readonly ConcurrentDictionary<int, Process> _activeProcs = new();
    private readonly int _port;

    public bool FfmpegAvailable => !string.IsNullOrEmpty(FfmpegPath);
    public string FfmpegPath { get; }
    public string FfprobePath { get; }

    public LocalMediaProxy(Func<Uri, HttpClient> httpSelector, Action<string> logger)
    {
        _httpSelector = httpSelector;
        _logger = logger;
        FfmpegPath = LocateTool("ffmpeg.exe");
        FfprobePath = LocateTool("ffprobe.exe");

        using var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        _port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();

        _listener.Prefixes.Add($"http://127.0.0.1:{_port}/");
        _listener.Start();
        _ = Task.Run(() => AcceptLoopAsync(_cts.Token));
        _logger($"LocalMediaProxy started on 127.0.0.1:{_port} ffmpeg={(FfmpegAvailable ? FfmpegPath : "none")}");
    }

    private static string LocateTool(string exeName)
    {
        var candidates = new List<string>
        {
            Path.Combine(AppContext.BaseDirectory, exeName),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Microsoft", "WinGet", "Links", exeName)
        };
        var pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var dir in pathEnv.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            candidates.Add(Path.Combine(dir, exeName));
        }
        foreach (var c in candidates)
        {
            try { if (File.Exists(c)) return c; } catch { }
        }
        return "";
    }

    public object RegisterCenc(JsonObject p)
    {
        var url = p["url"]?.GetValue<string>() ?? throw new ArgumentException("缺少媒体地址");
        var cencObj = p["cenc"] as JsonObject ?? throw new ArgumentException("缺少 CENC 索引信息");
        var keyHex = cencObj["key"]?.GetValue<string>() ?? throw new ArgumentException("缺少 CENC 密钥");
        var key = Convert.FromHexString(keyHex);
        if (key.Length != 16) throw new ArgumentException("CENC 密钥长度必须为 16 字节");

        var totalSize = cencObj["size"]?.GetValue<long>() ?? 0L;
        if (totalSize <= 0) throw new ArgumentException("CENC 文件大小无效");

        var headers = ReadHeaders(p["headers"] as JsonObject);
        var segments = new List<CencSegment>();
        if (cencObj["segments"] is JsonArray segArr)
        {
            foreach (var node in segArr)
            {
                if (node is not JsonObject seg) continue;
                var start = seg["start"]?.GetValue<long>() ?? 0L;
                var size = seg["size"]?.GetValue<long>() ?? 0L;
                var dataB64 = seg["data"]?.GetValue<string>();
                var remote = seg["remote"]?.GetValue<long>() ?? 0L;
                segments.Add(new CencSegment
                {
                    Start = start,
                    Size = size,
                    Data = string.IsNullOrEmpty(dataB64) ? null : Convert.FromBase64String(dataB64),
                    RemoteOffset = remote
                });
            }
        }

        var samples = new List<CencSample>();
        if (cencObj["samples"] is JsonArray sampArr)
        {
            foreach (var node in sampArr)
            {
                if (node is not JsonObject sObj) continue;
                var offset = sObj["offset"]?.GetValue<long>() ?? 0L;
                var size = sObj["size"]?.GetValue<long>() ?? 0L;
                var ivB64 = sObj["iv"]?.GetValue<string>() ?? "";
                var ivRaw = string.IsNullOrEmpty(ivB64) ? [] : Convert.FromBase64String(ivB64);
                var iv16 = new byte[16];
                if (ivRaw.Length > 0)
                    Buffer.BlockCopy(ivRaw, 0, iv16, 0, Math.Min(ivRaw.Length, 16));
                samples.Add(new CencSample { Offset = offset, Size = size, Iv = iv16 });
            }
            samples.Sort((a, b) => a.Offset.CompareTo(b.Offset));
        }

        var token = Guid.NewGuid().ToString("N")[..16];
        var session = new CencSession
        {
            Token = token,
            SourceUrl = url,
            Headers = headers,
            Key = key,
            TotalSize = totalSize,
            Segments = segments,
            Samples = samples
        };

        lock (_lruLock)
        {
            _cencSessions[token] = session;
            _cencLru.AddLast(token);
            while (_cencLru.Count > 12 && _cencLru.First != null)
            {
                var old = _cencLru.First.Value;
                _cencLru.RemoveFirst();
                _cencSessions.TryRemove(old, out _);
            }
        }

        var localUrl = $"http://127.0.0.1:{_port}/cenc/{token}.mp4";
        return new { url = localUrl, token };
    }

    public object RegisterRemux(JsonObject p)
    {
        if (!FfmpegAvailable) throw new InvalidOperationException("系统未检测到 ffmpeg.exe，请安装 FFmpeg 或切换为 libmpv 内核");
        var url = p["url"]?.GetValue<string>() ?? throw new ArgumentException("缺少媒体地址");
        var headers = ReadHeaders(p["headers"] as JsonObject);
        var token = Guid.NewGuid().ToString("N")[..16];
        var session = new RemuxSession { Token = token, SourceUrl = url, Headers = headers };

        lock (_lruLock)
        {
            _remuxSessions[token] = session;
            _remuxLru.AddLast(token);
            while (_remuxLru.Count > 16 && _remuxLru.First != null)
            {
                var old = _remuxLru.First.Value;
                _remuxLru.RemoveFirst();
                _remuxSessions.TryRemove(old, out _);
            }
        }
        return new { url = $"http://127.0.0.1:{_port}/remux/{token}.mp4", token };
    }

    public object RegisterHttpProxy(JsonObject p)
    {
        var url = p["url"]?.GetValue<string>() ?? throw new ArgumentException("缺少媒体地址");
        var headers = ReadHeaders(p["headers"] as JsonObject);
        var token = Guid.NewGuid().ToString("N")[..16];
        var session = new ProxySession { Token = token, BaseUrl = url, Headers = headers };

        lock (_lruLock)
        {
            _proxySessions[token] = session;
            _proxyLru.AddLast(token);
            while (_proxyLru.Count > 24)
            {
                var old = _proxyLru.First!.Value;
                _proxyLru.RemoveFirst();
                _proxySessions.TryRemove(old, out _);
            }
        }
        return new { url = $"http://127.0.0.1:{_port}/proxy/{token}?u={Base64UrlEncode(url)}", token };
    }

    private static string Base64UrlEncode(string text)
        => Convert.ToBase64String(Encoding.UTF8.GetBytes(text)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static string Base64UrlDecode(string b64)
    {
        var s = b64.Replace('-', '+').Replace('_', '/');
        var rem = s.Length % 4;
        if (rem == 2) s += "==";
        else if (rem == 3) s += "=";
        return Encoding.UTF8.GetString(Convert.FromBase64String(s));
    }

    private async Task<double> TryProbeHlsDurationAsync(Uri uri, Dictionary<string, string> headers, CancellationToken ct)
    {
        async Task<(Uri finalUri, string body)> FetchTextAsync(Uri target)
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, target);
            foreach (var kv in headers) req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
            using var resp = await _httpSelector(target).SendAsync(req, HttpCompletionOption.ResponseContentRead, ct);
            if ((int)resp.StatusCode < 200 || (int)resp.StatusCode >= 400) return (target, "");
            var finalUri = resp.RequestMessage?.RequestUri ?? target;
            var body = await resp.Content.ReadAsStringAsync(ct);
            return (finalUri, body);
        }

        try
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(5000);
            var (baseUri, text) = await FetchTextAsync(uri);
            if (string.IsNullOrWhiteSpace(text) || !text.TrimStart().StartsWith("#EXTM3U", StringComparison.OrdinalIgnoreCase))
                return 0;

            if (text.Contains("#EXT-X-STREAM-INF", StringComparison.OrdinalIgnoreCase))
            {
                var lines = text.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries);
                var expectVariant = false;
                string? variantPath = null;
                foreach (var rawLine in lines)
                {
                    var line = rawLine.Trim();
                    if (line.StartsWith("#EXT-X-STREAM-INF", StringComparison.OrdinalIgnoreCase))
                    {
                        expectVariant = true;
                        continue;
                    }
                    if (expectVariant && !line.StartsWith('#') && !string.IsNullOrEmpty(line))
                    {
                        variantPath = line;
                        break;
                    }
                }
                if (!string.IsNullOrEmpty(variantPath))
                {
                    var variantUri = new Uri(baseUri, variantPath);
                    (_, text) = await FetchTextAsync(variantUri);
                }
            }

            if (string.IsNullOrWhiteSpace(text)) return 0;
            double total = 0;
            foreach (Match m in Regex.Matches(text, @"#EXTINF:\s*([0-9]+(?:\.[0-9]+)?)", RegexOptions.IgnoreCase))
            {
                if (double.TryParse(m.Groups[1].Value, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var seg) && double.IsFinite(seg) && seg > 0)
                    total += seg;
            }
            return total > 0 ? total : 0;
        }
        catch
        {
            return 0;
        }
    }

    private async Task<double> TryProbeDurationWithFfmpegAsync(string url, Dictionary<string, string> headers, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(FfmpegPath)) return 0;
        Process? proc = null;
        try
        {
            var args = new StringBuilder("-hide_banner ");
            if (headers.Count > 0)
            {
                var hdr = string.Join("", headers.Select(kv => $"{kv.Key}: {kv.Value}\r\n"));
                args.Append("-headers \"").Append(hdr.Replace("\"", "\\\"")).Append("\" ");
            }
            args.Append("-i \"").Append(url).Append('"');

            proc = new Process
            {
                StartInfo = new ProcessStartInfo
                {
                    FileName = FfmpegPath,
                    Arguments = args.ToString(),
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    StandardErrorEncoding = Encoding.UTF8
                }
            };
            proc.Start();
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(6000);
            var stderrTask = proc.StandardError.ReadToEndAsync(timeoutCts.Token);
            try { await proc.WaitForExitAsync(timeoutCts.Token); } catch { }
            var stderr = await stderrTask;
            var match = Regex.Match(stderr ?? "", @"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)");
            if (match.Success &&
                int.TryParse(match.Groups[1].Value, out var h) &&
                int.TryParse(match.Groups[2].Value, out var m) &&
                double.TryParse(match.Groups[3].Value, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var s))
            {
                var total = h * 3600d + m * 60d + s;
                return double.IsFinite(total) && total > 0 ? total : 0;
            }
        }
        catch { }
        finally
        {
            if (proc != null)
            {
                try { if (!proc.HasExited) proc.Kill(entireProcessTree: true); } catch { }
                proc.Dispose();
            }
        }
        return 0;
    }

    public async Task<object> ProbeMediaAsync(JsonObject p)
    {
        var url = p["url"]?.GetValue<string>() ?? throw new ArgumentException("url required");
        var headers = ReadHeaders(p["headers"] as JsonObject);
        var uri = new Uri(url, UriKind.Absolute);
        var sw = Stopwatch.StartNew();

        if (url.Contains(".m3u8", StringComparison.OrdinalIgnoreCase))
        {
            var hlsDur = await TryProbeHlsDurationAsync(uri, headers, CancellationToken.None);
            if (hlsDur > 0)
            {
                sw.Stop();
                return new
                {
                    ok = true,
                    ms = (int)sw.ElapsedMilliseconds,
                    width = 0,
                    height = 0,
                    duration = hlsDur,
                    codec = "",
                    audioCodec = "",
                    firstFrame = false
                };
            }
        }

        if (!string.IsNullOrEmpty(FfprobePath))
        {
            try
            {
                var args = new StringBuilder();
                args.Append("-v quiet -print_format json -show_streams -show_format ");
                if (headers.Count > 0)
                {
                    var hdr = string.Join("", headers.Select(kv => $"{kv.Key}: {kv.Value}\r\n"));
                    args.Append("-headers \"").Append(hdr.Replace("\"", "\\\"")).Append("\" ");
                }
                args.Append('"').Append(url).Append('"');

                using var proc = new Process
                {
                    StartInfo = new ProcessStartInfo
                    {
                        FileName = FfprobePath,
                        Arguments = args.ToString(),
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        StandardOutputEncoding = Encoding.UTF8
                    }
                };
                proc.Start();
                using var cts = new CancellationTokenSource(8000);
                var stdoutTask = proc.StandardOutput.ReadToEndAsync(cts.Token);
                await proc.WaitForExitAsync(cts.Token);
                var stdout = await stdoutTask;

                if (proc.ExitCode == 0 && !string.IsNullOrWhiteSpace(stdout))
                {
                    var doc = JsonNode.Parse(stdout)?.AsObject();
                    var streams = doc?["streams"] as JsonArray;
                    int width = 0, height = 0;
                    string vCodec = "", aCodec = "";
                    double duration = 0;
                    var durStr = doc?["format"]?["duration"]?.ToString();
                    if (!string.IsNullOrEmpty(durStr) && double.TryParse(durStr, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var parsedDur) && double.IsFinite(parsedDur) && parsedDur > 0)
                        duration = parsedDur;
                    if (streams != null)
                    {
                        foreach (var st in streams)
                        {
                            var ct = st?["codec_type"]?.GetValue<string>();
                            if (ct == "video" && width == 0)
                            {
                                width = st?["width"]?.GetValue<int?>() ?? 0;
                                height = st?["height"]?.GetValue<int?>() ?? 0;
                                vCodec = st?["codec_name"]?.GetValue<string>() ?? "";
                            }
                            else if (ct == "audio" && string.IsNullOrEmpty(aCodec))
                            {
                                aCodec = st?["codec_name"]?.GetValue<string>() ?? "";
                            }
                            if (duration <= 0)
                            {
                                var stDur = st?["duration"]?.ToString();
                                if (!string.IsNullOrEmpty(stDur) && double.TryParse(stDur, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var sd) && double.IsFinite(sd) && sd > 0)
                                    duration = sd;
                            }
                        }
                    }
                    if (duration <= 0)
                        duration = await TryProbeHlsDurationAsync(uri, headers, CancellationToken.None);
                    if (duration <= 0)
                        duration = await TryProbeDurationWithFfmpegAsync(url, headers, CancellationToken.None);
                    sw.Stop();
                    return new
                    {
                        ok = width > 0 || !string.IsNullOrEmpty(aCodec) || duration > 0,
                        ms = (int)sw.ElapsedMilliseconds,
                        width,
                        height,
                        duration,
                        codec = vCodec,
                        audioCodec = aCodec,
                        firstFrame = width > 0
                    };
                }
            }
            catch { }
        }

        var fallbackDur = await TryProbeHlsDurationAsync(uri, headers, CancellationToken.None);
        if (fallbackDur <= 0)
            fallbackDur = await TryProbeDurationWithFfmpegAsync(url, headers, CancellationToken.None);
        if (fallbackDur > 0)
        {
            sw.Stop();
            return new
            {
                ok = true,
                ms = (int)sw.ElapsedMilliseconds,
                width = 0,
                height = 0,
                duration = fallbackDur,
                codec = "",
                audioCodec = "",
                firstFrame = false
            };
        }

        // HTTP probe fallback
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, uri);
            foreach (var kv in headers) req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
            req.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(0, 4095);
            using var cts = new CancellationTokenSource(8000);
            using var resp = await _httpSelector(uri).SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            sw.Stop();
            var ok = (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 400;
            return new
            {
                ok,
                ms = (int)sw.ElapsedMilliseconds,
                statusCode = (int)resp.StatusCode,
                width = 0,
                height = 0,
                codec = "",
                audioCodec = "",
                contentType = resp.Content.Headers.ContentType?.MediaType ?? "",
                firstFrame = false
            };
        }
        catch (Exception ex)
        {
            sw.Stop();
            return new
            {
                ok = false,
                ms = (int)sw.ElapsedMilliseconds,
                width = 0,
                height = 0,
                error = ex.Message,
                firstFrame = false
            };
        }
    }

    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && _listener.IsListening)
        {
            try
            {
                var ctx = await _listener.GetContextAsync();
                _ = Task.Run(() => HandleContextAsync(ctx, ct), ct);
            }
            catch (HttpListenerException) { break; }
            catch (ObjectDisposedException) { break; }
            catch { }
        }
    }

    private async Task HandleContextAsync(HttpListenerContext ctx, CancellationToken ct)
    {
        var req = ctx.Request;
        var res = ctx.Response;
        res.AddHeader("Access-Control-Allow-Origin", "*");
        res.AddHeader("Access-Control-Allow-Headers", "Range, Content-Type");
        if (req.HttpMethod == "OPTIONS")
        {
            res.StatusCode = 204;
            res.Close();
            return;
        }

        var path = req.Url?.AbsolutePath ?? "";
        try
        {
            if (path.StartsWith("/cenc/", StringComparison.Ordinal))
            {
                var token = Path.GetFileNameWithoutExtension(path["/cenc/".Length..]);
                if (!_cencSessions.TryGetValue(token, out var session))
                {
                    res.StatusCode = 404;
                    res.Close();
                    return;
                }
                await ServeCencAsync(req, res, session, ct);
                return;
            }
            if (path.StartsWith("/remux/", StringComparison.Ordinal))
            {
                var token = Path.GetFileNameWithoutExtension(path["/remux/".Length..]);
                if (!_remuxSessions.TryGetValue(token, out var session))
                {
                    res.StatusCode = 404;
                    res.Close();
                    return;
                }
                await ServeRemuxAsync(req, res, session, ct);
                return;
            }
            if (path.StartsWith("/proxy/", StringComparison.Ordinal))
            {
                var token = Path.GetFileNameWithoutExtension(path["/proxy/".Length..]);
                if (!_proxySessions.TryGetValue(token, out var session))
                {
                    res.StatusCode = 404;
                    res.Close();
                    return;
                }
                await ServeHttpProxyAsync(req, res, session, ct);
                return;
            }
            res.StatusCode = 404;
            res.Close();
        }
        catch (Exception ex)
        {
            _logger($"LocalMediaProxy error ({path}): {ex.Message}");
            try { res.Abort(); } catch { }
        }
    }

    private async Task ServeCencAsync(HttpListenerRequest req, HttpListenerResponse res, CencSession session, CancellationToken ct)
    {
        var total = session.TotalSize;
        long start = 0;
        long end = total - 1;
        bool isPartial = false;

        var rangeHdr = req.Headers["Range"];
        if (!string.IsNullOrEmpty(rangeHdr) && rangeHdr.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
        {
            var spec = rangeHdr["bytes=".Length..].Split(',')[0].Trim();
            var parts = spec.Split('-');
            if (parts.Length == 2)
            {
                if (!string.IsNullOrEmpty(parts[0]) && long.TryParse(parts[0], out var s)) start = s;
                if (!string.IsNullOrEmpty(parts[1]) && long.TryParse(parts[1], out var e)) end = e;
                else if (string.IsNullOrEmpty(parts[0]) && long.TryParse(parts[1], out var suffix))
                    start = Math.Max(0, total - suffix);
                isPartial = true;
            }
        }

        start = Math.Clamp(start, 0, total - 1);
        end = Math.Clamp(end, start, total - 1);
        var len = end - start + 1;

        res.ContentType = "video/mp4";
        res.AddHeader("Accept-Ranges", "bytes");
        res.ContentLength64 = len;
        if (isPartial)
        {
            res.StatusCode = 206;
            res.AddHeader("Content-Range", $"bytes {start}-{end}/{total}");
        }
        else
        {
            res.StatusCode = 200;
        }

        if (req.HttpMethod == "HEAD")
        {
            res.Close();
            return;
        }

        long cursor = start;
        foreach (var seg in session.Segments)
        {
            if (cursor > end) break;
            var segEnd = seg.Start + seg.Size - 1;
            if (segEnd < cursor || seg.Start > end) continue;

            var overlapStart = Math.Max(cursor, seg.Start);
            var overlapEnd = Math.Min(end, segEnd);
            var overlapLen = (int)(overlapEnd - overlapStart + 1);
            var offsetInSeg = overlapStart - seg.Start;

            if (seg.Data != null)
            {
                await res.OutputStream.WriteAsync(seg.Data.AsMemory((int)offsetInSeg, overlapLen), ct);
            }
            else
            {
                var remoteStart = seg.RemoteOffset + offsetInSeg;
                var remoteEnd = remoteStart + overlapLen - 1;
                var chunk = await FetchRemoteRangeAsync(session, remoteStart, remoteEnd, ct);
                DecryptSamplesInPlace(chunk, remoteStart, session);
                await res.OutputStream.WriteAsync(chunk, ct);
            }
            cursor = overlapEnd + 1;
        }
        await res.OutputStream.FlushAsync(ct);
        res.Close();
    }

    private async Task<byte[]> FetchRemoteRangeAsync(CencSession session, long remoteStart, long remoteEnd, CancellationToken ct)
    {
        var uri = new Uri(session.SourceUrl, UriKind.Absolute);
        using var req = new HttpRequestMessage(HttpMethod.Get, uri);
        foreach (var kv in session.Headers) req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
        req.Headers.TryAddWithoutValidation("Accept-Encoding", "identity");
        req.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(remoteStart, remoteEnd);
        using var resp = await _httpSelector(uri).SendAsync(req, ct);
        resp.EnsureSuccessStatusCode();
        return await resp.Content.ReadAsByteArrayAsync(ct);
    }

    private static void DecryptSamplesInPlace(byte[] buf, long remoteStart, CencSession session)
    {
        if (session.Samples.Count == 0 || buf.Length == 0) return;
        long remoteEnd = remoteStart + buf.Length - 1;

        int lo = 0, hi = session.Samples.Count - 1;
        while (lo <= hi)
        {
            int mid = (lo + hi) >> 1;
            var s = session.Samples[mid];
            if (s.Offset + s.Size - 1 < remoteStart) lo = mid + 1;
            else hi = mid - 1;
        }

        using var aes = Aes.Create();
        aes.Key = session.Key;
        aes.Mode = CipherMode.ECB;
        aes.Padding = PaddingMode.None;
        using var enc = aes.CreateEncryptor();
        Span<byte> counter = stackalloc byte[16];
        var counterArr = new byte[16];
        var keystream = new byte[16];

        for (int i = lo; i < session.Samples.Count; i++)
        {
            var sample = session.Samples[i];
            if (sample.Offset > remoteEnd) break;
            long sampleEnd = sample.Offset + sample.Size - 1;
            long decStart = Math.Max(remoteStart, sample.Offset);
            long decEnd = Math.Min(remoteEnd, sampleEnd);
            if (decStart > decEnd) continue;

            long lastBlock = -1;
            for (long pos = decStart; pos <= decEnd; pos++)
            {
                long inSample = pos - sample.Offset;
                long blockIdx = inSample >> 4;
                int inBlock = (int)(inSample & 15);
                if (blockIdx != lastBlock)
                {
                    Buffer.BlockCopy(sample.Iv, 0, counterArr, 0, 8);
                    ulong ctrVal = (ulong)blockIdx;
                    for (int b = 15; b >= 8; b--)
                    {
                        counterArr[b] = (byte)(ctrVal & 0xFF);
                        ctrVal >>= 8;
                    }
                    enc.TransformBlock(counterArr, 0, 16, keystream, 0);
                    lastBlock = blockIdx;
                }
                buf[pos - remoteStart] ^= keystream[inBlock];
            }
        }
    }

    private async Task ServeRemuxAsync(HttpListenerRequest req, HttpListenerResponse res, RemuxSession session, CancellationToken ct)
    {
        res.ContentType = "video/mp4";
        res.SendChunked = true;
        res.StatusCode = 200;
        if (req.HttpMethod == "HEAD")
        {
            res.Close();
            return;
        }

        var args = new List<string> { "-hide_banner", "-loglevel", "error" };
        if (session.Headers.Count > 0)
        {
            var hdr = string.Join("", session.Headers.Select(kv => $"{kv.Key}: {kv.Value}\r\n"));
            args.Add("-headers");
            args.Add(hdr);
        }
        var ssRaw = req.QueryString["ss"];
        if (!string.IsNullOrWhiteSpace(ssRaw) && double.TryParse(ssRaw, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var ssVal) && ssVal > 0.5)
        {
            args.Add("-ss");
            args.Add(ssVal.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture));
        }
        args.Add("-i");
        args.Add(session.SourceUrl);
        args.AddRange(["-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
            "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1"]);

        var psi = new ProcessStartInfo
        {
            FileName = FfmpegPath,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        foreach (var a in args) psi.ArgumentList.Add(a);

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("无法启动 ffmpeg");
        _activeProcs[proc.Id] = proc;
        try
        {
            var buf = new byte[65536];
            var stdout = proc.StandardOutput.BaseStream;
            while (!ct.IsCancellationRequested)
            {
                var n = await stdout.ReadAsync(buf, ct);
                if (n <= 0) break;
                await res.OutputStream.WriteAsync(buf.AsMemory(0, n), ct);
            }
            await res.OutputStream.FlushAsync(ct);
            res.Close();
        }
        catch { }
        finally
        {
            _activeProcs.TryRemove(proc.Id, out _);
            try { if (!proc.HasExited) proc.Kill(true); } catch { }
        }
    }

    private async Task ServeHttpProxyAsync(HttpListenerRequest req, HttpListenerResponse res, ProxySession session, CancellationToken ct)
    {
        var encodedTarget = req.QueryString["u"];
        var targetUrl = !string.IsNullOrEmpty(encodedTarget) ? Base64UrlDecode(encodedTarget) : session.BaseUrl;
        var targetUri = new Uri(targetUrl, UriKind.Absolute);

        using var httpReq = new HttpRequestMessage(req.HttpMethod == "HEAD" ? HttpMethod.Head : HttpMethod.Get, targetUri);
        foreach (var kv in session.Headers)
        {
            if (kv.Key.Equals("Host", StringComparison.OrdinalIgnoreCase) || kv.Key.Equals("Range", StringComparison.OrdinalIgnoreCase))
                continue;
            httpReq.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
        }
        var rangeHdr = req.Headers["Range"];
        if (!string.IsNullOrEmpty(rangeHdr))
            httpReq.Headers.TryAddWithoutValidation("Range", rangeHdr);

        using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        reqCts.CancelAfter(TimeSpan.FromSeconds(25));
        using var resp = await _httpSelector(targetUri).SendAsync(httpReq, HttpCompletionOption.ResponseHeadersRead, reqCts.Token);

        var finalUri = resp.RequestMessage?.RequestUri ?? targetUri;
        var contentType = resp.Content.Headers.ContentType?.ToString() ?? "application/octet-stream";
        var isPlaylist = contentType.Contains("mpegurl", StringComparison.OrdinalIgnoreCase)
            || finalUri.AbsolutePath.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase)
            || targetUri.AbsolutePath.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase);

        res.StatusCode = (int)resp.StatusCode;

        if (isPlaylist && resp.IsSuccessStatusCode)
        {
            var text = await resp.Content.ReadAsStringAsync(reqCts.Token);
            var rewritten = RewritePlaylistUrls(text, finalUri, session.Token);
            var bytes = Encoding.UTF8.GetBytes(rewritten);
            res.ContentType = "application/vnd.apple.mpegurl; charset=utf-8";
            res.ContentLength64 = bytes.Length;
            if (req.HttpMethod != "HEAD") await res.OutputStream.WriteAsync(bytes, ct);
            res.Close();
            return;
        }

        res.ContentType = contentType;
        if (resp.Content.Headers.ContentLength.HasValue)
            res.ContentLength64 = resp.Content.Headers.ContentLength.Value;
        if (resp.Content.Headers.ContentRange != null)
            res.AddHeader("Content-Range", resp.Content.Headers.ContentRange.ToString());
        if (resp.Headers.AcceptRanges.Count > 0)
            res.AddHeader("Accept-Ranges", string.Join(", ", resp.Headers.AcceptRanges));

        if (req.HttpMethod == "HEAD")
        {
            res.Close();
            return;
        }

        await using var stream = await resp.Content.ReadAsStreamAsync(reqCts.Token);
        await stream.CopyToAsync(res.OutputStream, 65536, ct);
        await res.OutputStream.FlushAsync(ct);
        res.Close();
    }

    private string RewritePlaylistUrls(string text, Uri baseUri, string token)
    {
        string ProxyOf(string raw)
        {
            var t = raw.Trim();
            if (string.IsNullOrEmpty(t) || t.StartsWith("data:", StringComparison.OrdinalIgnoreCase)
                || t.StartsWith("blob:", StringComparison.OrdinalIgnoreCase)
                || t.StartsWith($"http://127.0.0.1:{_port}/", StringComparison.OrdinalIgnoreCase))
                return raw;
            try
            {
                var abs = new Uri(baseUri, t).ToString();
                return $"http://127.0.0.1:{_port}/proxy/{token}?u={Base64UrlEncode(abs)}";
            }
            catch
            {
                return raw;
            }
        }

        var lines = text.Split('\n');
        var sb = new StringBuilder(text.Length + 256);
        for (int i = 0; i < lines.Length; i++)
        {
            var line = lines[i].TrimEnd('\r');
            var trimmed = line.Trim();
            if (trimmed.StartsWith('#'))
            {
                if (trimmed.Contains("URI=\"", StringComparison.Ordinal))
                {
                    line = System.Text.RegularExpressions.Regex.Replace(
                        line,
                        @"URI=""([^""]*)""",
                        m => $"URI=\"{ProxyOf(m.Groups[1].Value)}\"");
                }
                sb.Append(line);
            }
            else if (!string.IsNullOrWhiteSpace(trimmed))
            {
                sb.Append(ProxyOf(trimmed));
            }
            if (i < lines.Length - 1) sb.Append('\n');
        }
        return sb.ToString();
    }

    private static Dictionary<string, string> ReadHeaders(JsonObject? obj)
    {
        var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (obj == null) return dict;
        foreach (var kv in obj)
        {
            var v = kv.Value?.ToString();
            if (!string.IsNullOrWhiteSpace(v)) dict[kv.Key] = v;
        }
        return dict;
    }

    public void Dispose()
    {
        try { _cts.Cancel(); } catch { }
        try { _listener.Stop(); _listener.Close(); } catch { }
        foreach (var kv in _activeProcs)
        {
            try { if (!kv.Value.HasExited) kv.Value.Kill(true); } catch { }
        }
    }
}
