using System.Diagnostics;
using System.IO.Compression;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace MeiHaoTime;

public static class UpdateService
{
    private static readonly string[] GitHubMirrors =
    {
        "",
        "https://ghfast.top/",
        "https://gh-proxy.com/"
    };

    public static string GetCurrentVersion()
    {
        var ver = typeof(UpdateService).Assembly.GetName().Version;
        if (ver == null) return "0.4.0";
        return $"{ver.Major}.{ver.Minor}.{Math.Max(0, ver.Build)}";
    }

    public static async Task<object> CheckUpdateAsync(HttpClient http, string? manifestOrRepo, CancellationToken ct)
    {
        var input = (manifestOrRepo ?? string.Empty).Trim();
        var current = GetCurrentVersion();
        var isPortable = StoragePaths.IsPortable;
        var modeLabel = isPortable ? "便携版" : "安装版";

        if (string.IsNullOrWhiteSpace(input))
        {
            return new
            {
                ok = false,
                currentVersion = current,
                isPortable,
                modeLabel,
                error = "未配置更新源，请在下方填写 Git 仓库（如 用户名/仓库名）或 latest.json 地址"
            };
        }

        var (candidates, releasePageUrl) = BuildManifestCandidates(input);
        Exception? lastErr = null;

        foreach (var url in candidates)
        {
            try
            {
                using var attemptCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                attemptCts.CancelAfter(TimeSpan.FromSeconds(10));
                using var req = new HttpRequestMessage(HttpMethod.Get, url);
                req.Headers.UserAgent.ParseAdd("MeiHaoTime-Updater/1.0");
                req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

                using var resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, attemptCts.Token);
                if (!resp.IsSuccessStatusCode)
                {
                    lastErr = new HttpRequestException($"HTTP {(int)resp.StatusCode} ({url})");
                    continue;
                }

                var raw = await resp.Content.ReadAsStringAsync(attemptCts.Token);
                var node = JsonNode.Parse(raw)?.AsObject();
                if (node == null)
                {
                    lastErr = new InvalidDataException("更新清单不是有效的 JSON 对象");
                    continue;
                }

                var parsed = ParseManifestOrRelease(node, isPortable, releasePageUrl);
                if (string.IsNullOrWhiteSpace(parsed.LatestVersion))
                {
                    lastErr = new InvalidDataException("更新清单中缺少版本号");
                    continue;
                }

                var hasUpdate = CompareVersions(parsed.LatestVersion, current) > 0;
                return new
                {
                    ok = true,
                    currentVersion = current,
                    latestVersion = parsed.LatestVersion,
                    hasUpdate,
                    isPortable,
                    modeLabel,
                    notes = parsed.Notes,
                    publishedAt = parsed.PublishedAt,
                    downloadUrl = parsed.DownloadUrl,
                    sha256 = parsed.Sha256,
                    size = parsed.Size,
                    releasePageUrl = parsed.ReleasePageUrl,
                    sourceUsed = url
                };
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                lastErr = ex;
            }
        }

        return new
        {
            ok = false,
            currentVersion = current,
            isPortable,
            modeLabel,
            releasePageUrl,
            error = "检查更新失败：" + (lastErr?.Message ?? "无法连接更新服务器")
        };
    }

    public static async Task<object> DownloadAndApplyUpdateAsync(
        HttpClient http,
        string downloadUrl,
        string? expectedSha256,
        string? targetVersion,
        Action<object> emitProgress,
        Action requestExit,
        CancellationToken ct)
    {
        if (!Uri.TryCreate(downloadUrl, UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new ArgumentException("无效的更新包下载地址");
        }

        var isPortable = StoragePaths.IsPortable;
        var workDir = Path.Combine(Path.GetTempPath(), "MeiHaoTime-Update");
        if (Directory.Exists(workDir))
        {
            try { Directory.Delete(workDir, true); } catch { }
        }
        Directory.CreateDirectory(workDir);

        var fileName = isPortable
            ? $"MeiHaoTime-{(string.IsNullOrWhiteSpace(targetVersion) ? "latest" : targetVersion)}-portable.zip"
            : $"MeiHaoTime-{(string.IsNullOrWhiteSpace(targetVersion) ? "latest" : targetVersion)}-setup.exe";
        var filePath = Path.Combine(workDir, fileName);

        var downloadCandidates = ExpandGitHubCandidates(downloadUrl);
        Exception? lastErr = null;
        var downloaded = false;

        foreach (var candidateUrl in downloadCandidates)
        {
            try
            {
                emitProgress(new
                {
                    type = "updateProgress",
                    stage = "downloading",
                    percent = 0,
                    received = 0L,
                    total = 0L,
                    message = "正在连接下载服务器..."
                });

                using var req = new HttpRequestMessage(HttpMethod.Get, candidateUrl);
                req.Headers.UserAgent.ParseAdd("MeiHaoTime-Updater/1.0");
                using var resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
                resp.EnsureSuccessStatusCode();

                var total = resp.Content.Headers.ContentLength ?? 0L;
                await using var input = await resp.Content.ReadAsStreamAsync(ct);
                await using (var output = new FileStream(filePath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, true))
                {
                    var buffer = new byte[81920];
                    long received = 0;
                    var sw = Stopwatch.StartNew();
                    while (true)
                    {
                        var read = await input.ReadAsync(buffer, ct);
                        if (read <= 0) break;
                        await output.WriteAsync(buffer.AsMemory(0, read), ct);
                        received += read;
                        if (sw.ElapsedMilliseconds >= 150)
                        {
                            sw.Restart();
                            var pct = total > 0 ? Math.Clamp((int)Math.Round(received * 100.0 / total), 0, 99) : 0;
                            emitProgress(new
                            {
                                type = "updateProgress",
                                stage = "downloading",
                                percent = pct,
                                received,
                                total,
                                message = total > 0
                                    ? $"正在下载更新包 {pct}%（{FormatBytes(received)} / {FormatBytes(total)}）"
                                    : $"正在下载更新包（{FormatBytes(received)}）"
                            });
                        }
                    }
                }

                downloaded = true;
                break;
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                lastErr = ex;
                try { if (File.Exists(filePath)) File.Delete(filePath); } catch { }
            }
        }

        if (!downloaded)
        {
            throw new InvalidOperationException("下载更新包失败：" + (lastErr?.Message ?? "网络异常"));
        }

        if (!string.IsNullOrWhiteSpace(expectedSha256))
        {
            emitProgress(new
            {
                type = "updateProgress",
                stage = "verifying",
                percent = 100,
                message = "正在校验安装包 SHA-256..."
            });
            await using var fs = File.OpenRead(filePath);
            var actualHash = Convert.ToHexString(await SHA256.HashDataAsync(fs, ct)).ToLowerInvariant();
            if (!string.Equals(actualHash, expectedSha256.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                try { File.Delete(filePath); } catch { }
                throw new InvalidDataException("更新包 SHA-256 校验未通过，已取消安装");
            }
        }

        if (!isPortable)
        {
            emitProgress(new
            {
                type = "updateProgress",
                stage = "installing",
                percent = 100,
                message = "校验通过，正在启动安装程序完成升级..."
            });

            Process.Start(new ProcessStartInfo(filePath, "/SILENT /CLOSEAPPLICATIONS /RESTARTAPPLICATIONS")
            {
                UseShellExecute = true
            });

            _ = Task.Run(async () =>
            {
                await Task.Delay(350);
                requestExit();
            });

            return new { ok = true, mode = "installer", launched = filePath };
        }

        emitProgress(new
        {
            type = "updateProgress",
            stage = "extracting",
            percent = 100,
            message = "正在解压便携版更新包..."
        });

        var extractDir = Path.Combine(workDir, "extracted");
        ZipFile.ExtractToDirectory(filePath, extractDir, true);
        var sourceDir = ResolveExtractedAppRoot(extractDir);
        if (!File.Exists(Path.Combine(sourceDir, "MeiHaoTime.exe")))
        {
            throw new InvalidDataException("便携版压缩包内未找到 MeiHaoTime.exe");
        }

        var appRoot = StoragePaths.AppRoot;
        var scriptPath = Path.Combine(workDir, "apply-update.cmd");
        var pid = Environment.ProcessId;
        var cmd = BuildPortableUpdaterScript(pid, sourceDir, appRoot, workDir);
        File.WriteAllText(scriptPath, cmd, new UTF8Encoding(false));

        emitProgress(new
        {
            type = "updateProgress",
            stage = "restarting",
            percent = 100,
            message = "更新包已就绪，正在重启软件并保留 data 目录..."
        });

        Process.Start(new ProcessStartInfo("cmd.exe", $"/c \"{scriptPath}\"")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        });

        _ = Task.Run(async () =>
        {
            await Task.Delay(350);
            requestExit();
        });

        return new { ok = true, mode = "portable", staged = sourceDir };
    }

    private static string ResolveExtractedAppRoot(string extractDir)
    {
        if (File.Exists(Path.Combine(extractDir, "MeiHaoTime.exe"))) return extractDir;
        foreach (var sub in Directory.GetDirectories(extractDir))
        {
            if (File.Exists(Path.Combine(sub, "MeiHaoTime.exe"))) return sub;
        }
        return extractDir;
    }

    private static string BuildPortableUpdaterScript(int pid, string sourceDir, string appRoot, string workDir)
    {
        var sb = new StringBuilder();
        sb.AppendLine("@echo off");
        sb.AppendLine("chcp 65001 >nul");
        sb.AppendLine("set \"WAIT_COUNT=0\"");
        sb.AppendLine(":waitloop");
        sb.AppendLine($"tasklist /FI \"PID eq {pid}\" 2>nul | find \"{pid}\" >nul");
        sb.AppendLine("if errorlevel 1 goto copyfiles");
        sb.AppendLine("set /a WAIT_COUNT+=1");
        sb.AppendLine("if %WAIT_COUNT% GEQ 30 goto copyfiles");
        sb.AppendLine("timeout /t 1 /nobreak >nul");
        sb.AppendLine("goto waitloop");
        sb.AppendLine(":copyfiles");
        sb.AppendLine($"robocopy \"{sourceDir}\" \"{appRoot}\" /E /R:4 /W:1 /XD data /XF paths.json >nul");
        sb.AppendLine($"if not exist \"{Path.Combine(appRoot, ".portable")}\" echo portable>\"{Path.Combine(appRoot, ".portable")}\"");
        sb.AppendLine($"start \"\" \"{Path.Combine(appRoot, "MeiHaoTime.exe")}\"");
        sb.AppendLine($"rmdir /s /q \"{workDir}\" 2>nul");
        return sb.ToString();
    }

    private static (List<string> Candidates, string ReleasePageUrl) BuildManifestCandidates(string input)
    {
        var list = new List<string>();
        var releasePageUrl = "";

        var repoMatch = Regex.Match(input, @"^(?:https?://github\.com/)?([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git|/releases.*|/)?$", RegexOptions.IgnoreCase);
        if (repoMatch.Success && (!input.Contains("://") || input.Contains("github.com/", StringComparison.OrdinalIgnoreCase) && !input.EndsWith(".json", StringComparison.OrdinalIgnoreCase)))
        {
            var repo = repoMatch.Groups[1].Value;
            releasePageUrl = $"https://github.com/{repo}/releases/latest";
            var latestJsonUrl = $"https://github.com/{repo}/releases/latest/download/latest.json";
            list.AddRange(ExpandGitHubCandidates(latestJsonUrl));
            list.Add($"https://api.github.com/repos/{repo}/releases/latest");
            return (list.Distinct(StringComparer.Ordinal).ToList(), releasePageUrl);
        }

        if (Uri.TryCreate(input, UriKind.Absolute, out var uri))
        {
            list.AddRange(ExpandGitHubCandidates(uri.ToString()));
            if (uri.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase))
            {
                var segs = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
                if (segs.Length >= 2) releasePageUrl = $"https://github.com/{segs[0]}/{segs[1]}/releases/latest";
            }
        }

        return (list.Distinct(StringComparer.Ordinal).ToList(), releasePageUrl);
    }

    private static IEnumerable<string> ExpandGitHubCandidates(string url)
    {
        var isGitHub = url.StartsWith("https://github.com/", StringComparison.OrdinalIgnoreCase)
            || url.StartsWith("https://raw.githubusercontent.com/", StringComparison.OrdinalIgnoreCase)
            || url.StartsWith("https://objects.githubusercontent.com/", StringComparison.OrdinalIgnoreCase);

        if (!isGitHub)
        {
            yield return url;
            yield break;
        }

        foreach (var prefix in GitHubMirrors)
        {
            yield return string.IsNullOrEmpty(prefix) ? url : prefix + url;
        }
    }

    private sealed record ParsedUpdateInfo(
        string LatestVersion,
        string PublishedAt,
        string Notes,
        string DownloadUrl,
        string Sha256,
        long Size,
        string ReleasePageUrl);

    private static ParsedUpdateInfo ParseManifestOrRelease(JsonObject node, bool isPortable, string defaultReleaseUrl)
    {
        // 1) Custom latest.json format
        if (node["version"] != null)
        {
            var version = NormalizeVersion(node["version"]?.GetValue<string>() ?? "");
            var publishedAt = node["publishedAt"]?.GetValue<string>() ?? "";
            var notes = node["notes"]?.GetValue<string>() ?? "";
            var releasePageUrl = node["releasePageUrl"]?.GetValue<string>() ?? defaultReleaseUrl;
            var target = node[isPortable ? "portable" : "installer"] as JsonObject;
            var downloadUrl = target?["url"]?.GetValue<string>() ?? node["url"]?.GetValue<string>() ?? "";
            var sha256 = target?["sha256"]?.GetValue<string>() ?? "";
            var size = target?["size"]?.GetValue<long?>() ?? 0L;
            return new ParsedUpdateInfo(version, publishedAt, notes, downloadUrl, sha256, size, releasePageUrl);
        }

        // 2) GitHub Releases API format
        var tag = NormalizeVersion(node["tag_name"]?.GetValue<string>() ?? node["name"]?.GetValue<string>() ?? "");
        var body = node["body"]?.GetValue<string>() ?? "";
        var pub = node["published_at"]?.GetValue<string>() ?? "";
        var htmlUrl = node["html_url"]?.GetValue<string>() ?? defaultReleaseUrl;
        string assetUrl = "";
        long assetSize = 0;

        if (node["assets"] is JsonArray assets)
        {
            foreach (var item in assets.OfType<JsonObject>())
            {
                var name = (item["name"]?.GetValue<string>() ?? "").ToLowerInvariant();
                var url = item["browser_download_url"]?.GetValue<string>() ?? "";
                if (string.IsNullOrWhiteSpace(url)) continue;

                var matchPortable = isPortable && name.EndsWith(".zip", StringComparison.Ordinal) && name.Contains("portable", StringComparison.Ordinal);
                var matchInstaller = !isPortable && name.EndsWith(".exe", StringComparison.Ordinal) && (name.Contains("setup", StringComparison.Ordinal) || name.Contains("install", StringComparison.Ordinal));

                if (matchPortable || matchInstaller)
                {
                    assetUrl = url;
                    assetSize = item["size"]?.GetValue<long?>() ?? 0L;
                    break;
                }
            }
        }

        return new ParsedUpdateInfo(tag, pub, body, assetUrl, "", assetSize, htmlUrl);
    }

    private static string NormalizeVersion(string raw)
    {
        return raw.Trim().TrimStart('v', 'V');
    }

    public static int CompareVersions(string leftRaw, string rightRaw)
    {
        var leftParts = ParseVerParts(leftRaw);
        var rightParts = ParseVerParts(rightRaw);
        var max = Math.Max(leftParts.Length, rightParts.Length);
        for (int i = 0; i < max; i++)
        {
            var l = i < leftParts.Length ? leftParts[i] : 0;
            var r = i < rightParts.Length ? rightParts[i] : 0;
            if (l != r) return l.CompareTo(r);
        }
        return 0;
    }

    private static int[] ParseVerParts(string raw)
    {
        var core = NormalizeVersion(raw).Split('-', '+')[0];
        return core.Split('.', StringSplitOptions.RemoveEmptyEntries)
            .Select(seg => int.TryParse(seg, out var n) ? n : 0)
            .ToArray();
    }

    private static string FormatBytes(long bytes)
    {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) return (bytes / 1024.0).ToString("0.0") + " KB";
        if (bytes < 1024L * 1024 * 1024) return (bytes / (1024.0 * 1024)).ToString("0.0") + " MB";
        return (bytes / (1024.0 * 1024 * 1024)).ToString("0.00") + " GB";
    }
}
