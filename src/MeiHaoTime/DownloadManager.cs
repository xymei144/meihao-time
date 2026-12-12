using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace MeiHaoTime;

public sealed class DownloadManager
{
    public sealed class DownloadTaskInfo
    {
        public string Id { get; set; } = "";
        public string Title { get; set; } = "";
        public string EpisodeName { get; set; } = "";
        public string Poster { get; set; } = "";
        public string Url { get; set; } = "";
        public bool IsHls { get; set; }
        public bool IsAudio { get; set; }
        public Dictionary<string, string> Headers { get; set; } = new();
        public string FileName { get; set; } = "";
        public string Status { get; set; } = "queued"; // queued | downloading | paused | completed | failed | cancelled
        public int Progress { get; set; }
        public long DownloadedBytes { get; set; }
        public long TotalBytes { get; set; }
        public string Error { get; set; } = "";
        public long CreatedAt { get; set; }
    }

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        WriteIndented = true
    };

    private readonly string _downloadsDir;
    private readonly string _tasksPath;
    private readonly Func<Uri, HttpClient> _httpSelector;
    private readonly object _lock = new();
    private readonly List<DownloadTaskInfo> _tasks = [];
    private readonly ConcurrentDictionary<string, CancellationTokenSource> _activeCts = new();
    private readonly ConcurrentDictionary<string, byte> _pausingIds = new();

    public DownloadManager(string dataDir, Func<Uri, HttpClient> httpSelector)
        : this(Path.Combine(dataDir, "downloads"), httpSelector, true)
    {
    }

    public DownloadManager(string path, Func<Uri, HttpClient> httpSelector, bool isDirectDownloadsDir)
    {
        _downloadsDir = isDirectDownloadsDir ? path : Path.Combine(path, "downloads");
        Directory.CreateDirectory(_downloadsDir);
        _tasksPath = Path.Combine(_downloadsDir, "tasks.json");
        _httpSelector = httpSelector;
        Load();
    }

    public string DownloadsDir => _downloadsDir;

    public object List()
    {
        lock (_lock)
        {
            return _tasks.Select(t => new
            {
                id = t.Id,
                title = t.Title,
                episodeName = t.EpisodeName,
                poster = t.Poster,
                url = t.Url,
                isHls = t.IsHls,
                isAudio = t.IsAudio,
                fileName = t.FileName,
                localUrl = string.IsNullOrEmpty(t.FileName) ? "" : "https://meihao.downloads/" + Uri.EscapeDataString(t.FileName),
                status = t.Status,
                progress = t.Progress,
                downloadedBytes = t.DownloadedBytes,
                totalBytes = t.TotalBytes,
                error = t.Error,
                createdAt = t.CreatedAt
            }).ToArray();
        }
    }

    public object Start(JsonObject p)
    {
        var url = p["url"]?.GetValue<string>() ?? throw new ArgumentException("下载地址不能为空");
        var uri = new Uri(url, UriKind.Absolute);
        var title = SanitizeName(p["title"]?.GetValue<string>() ?? "未命名影片");
        var ep = SanitizeName(p["episodeName"]?.GetValue<string>() ?? "第1集");
        var poster = p["poster"]?.GetValue<string>() ?? "";
        var isHls = p["isHls"]?.GetValue<bool>() ?? (uri.AbsolutePath.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase));
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (p["headers"] is JsonObject hdrs)
        {
            foreach (var kv in hdrs)
            {
                var v = kv.Value?.ToString();
                if (!string.IsNullOrWhiteSpace(v)) headers[kv.Key] = v;
            }
        }

        var id = "dl_" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "_" + Random.Shared.Next(100, 999);
        var isAudio = p["isAudio"]?.GetValue<bool>()
            ?? (uri.AbsolutePath.EndsWith(".mp3", StringComparison.OrdinalIgnoreCase)
                || uri.AbsolutePath.EndsWith(".m4a", StringComparison.OrdinalIgnoreCase)
                || uri.AbsolutePath.EndsWith(".aac", StringComparison.OrdinalIgnoreCase));
        var ext = isHls ? ".ts" : GuessExt(uri);
        var fileName = $"{title}_{ep}_{id[^4..]}{ext}";

        var task = new DownloadTaskInfo
        {
            Id = id,
            Title = title,
            EpisodeName = ep,
            Poster = poster,
            Url = url,
            IsHls = isHls,
            IsAudio = isAudio,
            Headers = headers,
            FileName = fileName,
            Status = "downloading",
            Progress = 0,
            CreatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
        };

        lock (_lock)
        {
            _tasks.Insert(0, task);
            SaveLocked();
        }

        var cts = new CancellationTokenSource();
        _activeCts[id] = cts;
        _ = Task.Run(() => RunDownloadAsync(task, uri, headers, cts.Token));
        return new { id, fileName, status = "downloading" };
    }

    public void Pause(string id)
    {
        _pausingIds[id] = 1;
        if (_activeCts.TryRemove(id, out var cts))
        {
            try { cts.Cancel(); } catch { }
        }
        lock (_lock)
        {
            var task = _tasks.FirstOrDefault(x => x.Id == id);
            if (task != null && task.Status is "queued" or "downloading")
            {
                task.Status = "paused";
                SaveLocked();
            }
        }
    }

    public void Resume(string id)
    {
        DownloadTaskInfo? task;
        Dictionary<string, string> headers;
        Uri uri;
        lock (_lock)
        {
            task = _tasks.FirstOrDefault(x => x.Id == id);
            if (task == null || task.Status is "completed" or "downloading") return;
            if (!Uri.TryCreate(task.Url, UriKind.Absolute, out uri!)) return;
            task.Status = "downloading";
            task.Error = "";
            headers = new Dictionary<string, string>(task.Headers ?? new(), StringComparer.OrdinalIgnoreCase);
            SaveLocked();
        }
        _pausingIds.TryRemove(id, out _);
        var cts = new CancellationTokenSource();
        _activeCts[id] = cts;
        _ = Task.Run(() => RunDownloadAsync(task, uri, headers, cts.Token));
    }

    public int ScanLocal()
    {
        Directory.CreateDirectory(_downloadsDir);
        var validExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            { ".mp4", ".ts", ".mkv", ".webm", ".mp3", ".m4a", ".aac" };
        var audioExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            { ".mp3", ".m4a", ".aac" };
        int recovered = 0;
        lock (_lock)
        {
            var known = new HashSet<string>(_tasks.Select(t => t.FileName), StringComparer.OrdinalIgnoreCase);
            foreach (var filePath in Directory.EnumerateFiles(_downloadsDir))
            {
                var fi = new FileInfo(filePath);
                if (!validExts.Contains(fi.Extension) || fi.Length <= 0) continue;
                if (known.Contains(fi.Name)) continue;
                var id = "local_" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "_" + Random.Shared.Next(100, 999);
                _tasks.Insert(0, new DownloadTaskInfo
                {
                    Id = id,
                    Title = Path.GetFileNameWithoutExtension(fi.Name),
                    EpisodeName = "本地找回",
                    Poster = "",
                    Url = "",
                    IsHls = fi.Extension.Equals(".ts", StringComparison.OrdinalIgnoreCase),
                    IsAudio = audioExts.Contains(fi.Extension),
                    FileName = fi.Name,
                    Status = "completed",
                    Progress = 100,
                    DownloadedBytes = fi.Length,
                    TotalBytes = fi.Length,
                    CreatedAt = new DateTimeOffset(fi.CreationTimeUtc).ToUnixTimeMilliseconds()
                });
                recovered++;
            }
            if (recovered > 0) SaveLocked();
        }
        return recovered;
    }

    public void Cancel(string id)
    {
        _pausingIds.TryRemove(id, out _);
        if (_activeCts.TryRemove(id, out var cts))
        {
            try { cts.Cancel(); } catch { }
        }
        lock (_lock)
        {
            var task = _tasks.FirstOrDefault(x => x.Id == id);
            if (task != null && task.Status is "queued" or "downloading" or "paused")
            {
                task.Status = "cancelled";
                SaveLocked();
            }
        }
        CleanupParts(id, Path.Combine(_downloadsDir, _tasks.FirstOrDefault(x => x.Id == id)?.FileName ?? "__none__") + ".part");
    }

    public void Remove(string id, bool deleteFile)
    {
        Cancel(id);
        string? fileToDelete = null;
        lock (_lock)
        {
            var task = _tasks.FirstOrDefault(x => x.Id == id);
            if (task != null)
            {
                if (deleteFile && !string.IsNullOrEmpty(task.FileName))
                    fileToDelete = Path.Combine(_downloadsDir, task.FileName);
                _tasks.Remove(task);
                SaveLocked();
            }
        }
        if (fileToDelete != null && File.Exists(fileToDelete))
        {
            try { File.Delete(fileToDelete); } catch { }
        }
    }

    public void OpenFolder()
    {
        Directory.CreateDirectory(_downloadsDir);
        Process.Start(new ProcessStartInfo(_downloadsDir) { UseShellExecute = true });
    }

    private async Task RunDownloadAsync(DownloadTaskInfo task, Uri uri, Dictionary<string, string> headers, CancellationToken ct)
    {
        var destPath = Path.Combine(_downloadsDir, task.FileName);
        var tempPath = destPath + ".part";
        try
        {
            if (task.IsHls)
                await DownloadHlsAsync(task, uri, headers, tempPath, ct);
            else
                await DownloadDirectAsync(task, uri, headers, tempPath, ct);

            if (File.Exists(destPath)) File.Delete(destPath);
            File.Move(tempPath, destPath);

            lock (_lock)
            {
                task.Status = "completed";
                task.Progress = 100;
                task.TotalBytes = task.DownloadedBytes;
                SaveLocked();
            }
        }
        catch (OperationCanceledException)
        {
            var isPause = _pausingIds.TryRemove(task.Id, out _);
            if (!isPause) CleanupParts(task.Id, tempPath);
            lock (_lock)
            {
                if (isPause) task.Status = "paused";
                else if (task.Status != "cancelled") task.Status = "cancelled";
                SaveLocked();
            }
        }
        catch (Exception ex)
        {
            lock (_lock)
            {
                task.Status = "failed";
                task.Error = ex.Message;
                SaveLocked();
            }
        }
        finally
        {
            _activeCts.TryRemove(task.Id, out _);
        }
    }

    private void CleanupParts(string taskId, string tempPath)
    {
        try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { }
        try
        {
            var segDir = Path.Combine(_downloadsDir, ".parts", taskId);
            if (Directory.Exists(segDir)) Directory.Delete(segDir, true);
        }
        catch { }
    }

    private async Task DownloadDirectAsync(DownloadTaskInfo task, Uri uri, Dictionary<string, string> headers, string tempPath, CancellationToken ct)
    {
        long existing = File.Exists(tempPath) ? new FileInfo(tempPath).Length : 0L;
        using var req = BuildReq(uri, headers);
        if (existing > 0) req.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(existing, null);
        using var resp = await _httpSelector(uri).SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        resp.EnsureSuccessStatusCode();

        bool resumed = existing > 0 && resp.StatusCode == System.Net.HttpStatusCode.PartialContent;
        long baseOffset = resumed ? existing : 0L;
        var contentLen = resp.Content.Headers.ContentLength ?? 0L;
        var total = resumed && resp.Content.Headers.ContentRange?.Length is long crLen
            ? crLen
            : (contentLen > 0 ? baseOffset + contentLen : 0L);
        lock (_lock) { task.TotalBytes = total; }

        await using var input = await resp.Content.ReadAsStreamAsync(ct);
        await using var output = new FileStream(
            tempPath,
            resumed ? FileMode.Append : FileMode.Create,
            FileAccess.Write,
            FileShare.None,
            65536,
            true);
        var buffer = new byte[65536];
        long done = baseOffset;
        var lastSave = Environment.TickCount64;
        while (true)
        {
            var n = await input.ReadAsync(buffer, ct);
            if (n <= 0) break;
            await output.WriteAsync(buffer.AsMemory(0, n), ct);
            done += n;
            lock (_lock)
            {
                task.DownloadedBytes = done;
                if (total > 0) task.Progress = Math.Clamp((int)(done * 100 / total), 0, 99);
            }
            if (Environment.TickCount64 - lastSave > 1000)
            {
                lastSave = Environment.TickCount64;
                lock (_lock) { SaveLocked(); }
            }
        }
    }

    private async Task DownloadHlsAsync(DownloadTaskInfo task, Uri uri, Dictionary<string, string> headers, string tempPath, CancellationToken ct)
    {
        var playlistText = await FetchStringAsync(uri, headers, ct);
        var (mediaUri, mediaText) = await ResolveMediaPlaylistAsync(uri, playlistText, headers, ct);
        var lines = mediaText.Split(["\r\n", "\n"], StringSplitOptions.None);

        var segments = new List<(Uri SegUri, string? KeyMethod, Uri? KeyUri, byte[]? Iv, int Seq)>();
        string? curMethod = null;
        Uri? curKeyUri = null;
        byte[]? curIv = null;
        int mediaSeq = 0;
        foreach (var raw in lines)
        {
            var line = raw.Trim();
            if (line.StartsWith("#EXT-X-MEDIA-SEQUENCE:", StringComparison.OrdinalIgnoreCase))
            {
                int.TryParse(line["#EXT-X-MEDIA-SEQUENCE:".Length..].Trim(), out mediaSeq);
            }
            else if (line.StartsWith("#EXT-X-KEY:", StringComparison.OrdinalIgnoreCase))
            {
                var attrs = line["#EXT-X-KEY:".Length..];
                curMethod = MatchAttr(attrs, "METHOD");
                var uriVal = MatchAttr(attrs, "URI");
                curKeyUri = string.IsNullOrEmpty(uriVal) ? null : new Uri(mediaUri, uriVal);
                var ivVal = MatchAttr(attrs, "IV");
                curIv = !string.IsNullOrEmpty(ivVal) && ivVal.StartsWith("0x", StringComparison.OrdinalIgnoreCase)
                    ? Convert.FromHexString(ivVal[2..]) : null;
            }
            else if (!string.IsNullOrEmpty(line) && !line.StartsWith('#'))
            {
                segments.Add((new Uri(mediaUri, line), curMethod, curKeyUri, curIv, mediaSeq + segments.Count));
            }
        }
        if (segments.Count == 0) throw new InvalidOperationException("M3U8 中没有找到媒体分片");

        var segDir = Path.Combine(_downloadsDir, ".parts", task.Id);
        Directory.CreateDirectory(segDir);

        var keyCache = new ConcurrentDictionary<string, byte[]>();
        long totalBytes = 0;
        int doneCount = 0;
        using var gate = new SemaphoreSlim(4, 4);

        var workers = segments.Select(async (seg, index) =>
        {
            var segFile = Path.Combine(segDir, $"seg_{index:D6}.ts");
            if (File.Exists(segFile))
            {
                var len = new FileInfo(segFile).Length;
                if (len > 0)
                {
                    Interlocked.Add(ref totalBytes, len);
                    var donePre = Interlocked.Increment(ref doneCount);
                    lock (_lock)
                    {
                        task.DownloadedBytes = Interlocked.Read(ref totalBytes);
                        task.Progress = Math.Clamp(donePre * 100 / segments.Count, 1, 99);
                    }
                    return;
                }
            }
            await gate.WaitAsync(ct);
            try
            {
                var data = await FetchBytesAsync(seg.SegUri, headers, ct);
                if (string.Equals(seg.KeyMethod, "AES-128", StringComparison.OrdinalIgnoreCase) && seg.KeyUri != null)
                {
                    var keyUrl = seg.KeyUri.ToString();
                    if (!keyCache.TryGetValue(keyUrl, out var keyBytes))
                    {
                        keyBytes = await FetchBytesAsync(seg.KeyUri, headers, ct);
                        keyCache[keyUrl] = keyBytes;
                    }
                    var iv = seg.Iv ?? SeqIv(seg.Seq);
                    using var aes = Aes.Create();
                    aes.Key = keyBytes;
                    aes.IV = iv;
                    aes.Mode = CipherMode.CBC;
                    aes.Padding = PaddingMode.PKCS7;
                    data = aes.DecryptCbc(data, iv, PaddingMode.PKCS7);
                }
                await File.WriteAllBytesAsync(segFile, data, ct);
                Interlocked.Add(ref totalBytes, data.Length);
                var completed = Interlocked.Increment(ref doneCount);
                lock (_lock)
                {
                    task.DownloadedBytes = Interlocked.Read(ref totalBytes);
                    task.Progress = Math.Clamp(completed * 100 / segments.Count, 1, 99);
                }
            }
            finally
            {
                gate.Release();
            }
        });

        await Task.WhenAll(workers);
        await using (var output = new FileStream(tempPath, FileMode.Create, FileAccess.Write, FileShare.None, 65536, true))
        {
            for (int i = 0; i < segments.Count; i++)
            {
                var segFile = Path.Combine(segDir, $"seg_{i:D6}.ts");
                if (!File.Exists(segFile)) continue;
                await using var partStream = File.OpenRead(segFile);
                await partStream.CopyToAsync(output, ct);
            }
        }
        try { Directory.Delete(segDir, true); } catch { }
    }

    private async Task<(Uri MediaUri, string Text)> ResolveMediaPlaylistAsync(Uri baseUri, string text, Dictionary<string, string> headers, CancellationToken ct)
    {
        if (!text.Contains("#EXT-X-STREAM-INF", StringComparison.OrdinalIgnoreCase))
            return (baseUri, text);

        var lines = text.Split(["\r\n", "\n"], StringSplitOptions.None);
        long bestBw = -1;
        Uri? bestUri = null;
        for (int i = 0; i < lines.Length; i++)
        {
            var line = lines[i].Trim();
            if (!line.StartsWith("#EXT-X-STREAM-INF", StringComparison.OrdinalIgnoreCase)) continue;
            long bw = 0;
            var bwMatch = Regex.Match(line, @"BANDWIDTH=(\d+)", RegexOptions.IgnoreCase);
            if (bwMatch.Success) long.TryParse(bwMatch.Groups[1].Value, out bw);
            for (int j = i + 1; j < lines.Length; j++)
            {
                var next = lines[j].Trim();
                if (string.IsNullOrEmpty(next) || next.StartsWith('#')) continue;
                if (bw >= bestBw)
                {
                    bestBw = bw;
                    bestUri = new Uri(baseUri, next);
                }
                break;
            }
        }
        if (bestUri == null) return (baseUri, text);
        var mediaText = await FetchStringAsync(bestUri, headers, ct);
        return (bestUri, mediaText);
    }

    private async Task<string> FetchStringAsync(Uri uri, Dictionary<string, string> headers, CancellationToken ct) =>
        Encoding.UTF8.GetString(await FetchBytesAsync(uri, headers, ct));

    private async Task<byte[]> FetchBytesAsync(Uri uri, Dictionary<string, string> headers, CancellationToken ct)
    {
        using var req = BuildReq(uri, headers);
        using var resp = await _httpSelector(uri).SendAsync(req, ct);
        resp.EnsureSuccessStatusCode();
        return await resp.Content.ReadAsByteArrayAsync(ct);
    }

    private static HttpRequestMessage BuildReq(Uri uri, Dictionary<string, string> headers)
    {
        var req = new HttpRequestMessage(HttpMethod.Get, uri);
        foreach (var kv in headers) req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
        return req;
    }

    private static string? MatchAttr(string line, string key)
    {
        var m = Regex.Match(line, $@"{key}=(?:""([^""]*)""|([^,\s]*))", RegexOptions.IgnoreCase);
        return m.Success ? (m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value) : null;
    }

    private static byte[] SeqIv(int seq)
    {
        var iv = new byte[16];
        var bytes = BitConverter.GetBytes((ulong)seq);
        if (BitConverter.IsLittleEndian) Array.Reverse(bytes);
        Buffer.BlockCopy(bytes, 0, iv, 8, 8);
        return iv;
    }

    private static string GuessExt(Uri uri)
    {
        var ext = Path.GetExtension(uri.AbsolutePath);
        if (!string.IsNullOrWhiteSpace(ext) && ext.Length <= 6) return ext;
        return ".mp4";
    }

    private static string SanitizeName(string value)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var cleaned = new string(value.Select(ch => invalid.Contains(ch) ? '_' : ch).ToArray()).Trim();
        return string.IsNullOrEmpty(cleaned) ? "media" : (cleaned.Length > 48 ? cleaned[..48] : cleaned);
    }

    private void Load()
    {
        try
        {
            if (!File.Exists(_tasksPath)) return;
            var list = JsonSerializer.Deserialize<List<DownloadTaskInfo>>(File.ReadAllText(_tasksPath), JsonOptions);
            if (list == null) return;
            foreach (var t in list)
            {
                if (t.Status is "queued" or "downloading") t.Status = "paused";
                _tasks.Add(t);
            }
        }
        catch { }
    }

    private void SaveLocked()
    {
        try { File.WriteAllText(_tasksPath, JsonSerializer.Serialize(_tasks, JsonOptions)); }
        catch { }
    }
}
