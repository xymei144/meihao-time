using System.Net;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace MeiHaoTime;

/// <summary>
/// Live Windows registry-backed proxy that refreshes automatically when system VPN/proxy settings change
/// and temporarily bypasses unreachable local proxies so direct-connect sources stay usable.
/// </summary>
public sealed class DynamicWindowsProxy : IWebProxy
{
    private const string InternetSettingsKey = @"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    private readonly object _lock = new();
    private long _lastRefreshTick;
    private long _bypassUntilTicks;
    private bool _enabled;
    private Uri? _httpProxy;
    private Uri? _httpsProxy;
    private bool _bypassLocal;
    private Regex[] _overrideMatchers = Array.Empty<Regex>();

    public ICredentials? Credentials { get; set; }

    public void MarkProxyUnreachable(TimeSpan cooldown)
    {
        var until = Environment.TickCount64 + Math.Max(1000L, (long)cooldown.TotalMilliseconds);
        Interlocked.Exchange(ref _bypassUntilTicks, until);
    }

    public bool IsBypassed(Uri host)
    {
        if (host == null || host.IsLoopback) return true;
        if (Environment.TickCount64 < Interlocked.Read(ref _bypassUntilTicks)) return true;

        RefreshIfNeeded();
        lock (_lock)
        {
            if (!_enabled) return true;
            var targetProxy = SelectProxyForSchemeLocked(host.Scheme);
            if (targetProxy == null) return true;
            if (_bypassLocal && !host.Host.Contains('.')) return true;
            foreach (var rx in _overrideMatchers)
            {
                if (rx.IsMatch(host.Host)) return true;
            }
            return false;
        }
    }

    public Uri? GetProxy(Uri destination)
    {
        if (IsBypassed(destination)) return destination;
        lock (_lock)
        {
            return SelectProxyForSchemeLocked(destination.Scheme) ?? destination;
        }
    }

    private Uri? SelectProxyForSchemeLocked(string scheme)
    {
        if (scheme.Equals("https", StringComparison.OrdinalIgnoreCase))
            return _httpsProxy ?? _httpProxy;
        if (scheme.Equals("http", StringComparison.OrdinalIgnoreCase))
            return _httpProxy ?? _httpsProxy;
        return _httpProxy ?? _httpsProxy;
    }

    private void RefreshIfNeeded()
    {
        var now = Environment.TickCount64;
        if (now - Interlocked.Read(ref _lastRefreshTick) < 2000) return;

        lock (_lock)
        {
            if (Environment.TickCount64 - _lastRefreshTick < 2000) return;
            _lastRefreshTick = Environment.TickCount64;

            try
            {
                using var key = Registry.CurrentUser.OpenSubKey(InternetSettingsKey, writable: false);
                if (key == null)
                {
                    ResetLocked();
                    return;
                }

                var enableObj = key.GetValue("ProxyEnable");
                var enabled = enableObj is int i ? i != 0 : int.TryParse(enableObj?.ToString(), out var parsed) && parsed != 0;
                var server = key.GetValue("ProxyServer")?.ToString()?.Trim() ?? string.Empty;
                var over = key.GetValue("ProxyOverride")?.ToString() ?? string.Empty;

                if (!enabled || string.IsNullOrWhiteSpace(server))
                {
                    ResetLocked();
                    return;
                }

                var (httpUri, httpsUri) = ParseProxyServer(server);
                if (httpUri == null && httpsUri == null)
                {
                    ResetLocked();
                    return;
                }

                var (bypassLocal, matchers) = ParseOverrides(over);
                _enabled = true;
                _httpProxy = httpUri;
                _httpsProxy = httpsUri;
                _bypassLocal = bypassLocal;
                _overrideMatchers = matchers;
            }
            catch
            {
                ResetLocked();
            }
        }
    }

    private void ResetLocked()
    {
        _enabled = false;
        _httpProxy = null;
        _httpsProxy = null;
        _bypassLocal = false;
        _overrideMatchers = Array.Empty<Regex>();
    }

    private static (Uri? httpProxy, Uri? httpsProxy) ParseProxyServer(string raw)
    {
        if (!raw.Contains('='))
        {
            var single = TryParseHttpProxyUri(raw);
            return (single, single);
        }

        Uri? httpUri = null;
        Uri? httpsUri = null;
        foreach (var part in raw.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var eq = part.IndexOf('=');
            if (eq <= 0 || eq >= part.Length - 1) continue;
            var proto = part[..eq].Trim().ToLowerInvariant();
            var addr = part[(eq + 1)..].Trim();
            if (proto == "http") httpUri = TryParseHttpProxyUri(addr);
            else if (proto == "https") httpsUri = TryParseHttpProxyUri(addr);
        }
        return (httpUri, httpsUri);
    }

    private static Uri? TryParseHttpProxyUri(string raw)
    {
        var text = raw.Trim();
        if (string.IsNullOrWhiteSpace(text)) return null;
        if (!text.Contains("://", StringComparison.Ordinal)) text = "http://" + text;
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri)) return null;
        if (uri.Scheme is not ("http" or "https")) return null;
        return uri;
    }

    private static (bool bypassLocal, Regex[] matchers) ParseOverrides(string raw)
    {
        bool bypassLocal = false;
        var list = new List<Regex>();
        foreach (var token in raw.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (token.Equals("<local>", StringComparison.OrdinalIgnoreCase))
            {
                bypassLocal = true;
                continue;
            }
            var hostOnly = token;
            if (hostOnly.Contains("://", StringComparison.Ordinal))
            {
                var idx = hostOnly.IndexOf("://", StringComparison.Ordinal);
                hostOnly = hostOnly[(idx + 3)..];
            }
            var slash = hostOnly.IndexOf('/');
            if (slash >= 0) hostOnly = hostOnly[..slash];
            var colon = hostOnly.IndexOf(':');
            if (colon >= 0) hostOnly = hostOnly[..colon];
            if (string.IsNullOrWhiteSpace(hostOnly)) continue;

            var pattern = "^" + Regex.Escape(hostOnly).Replace("\\*", ".*").Replace("\\?", ".") + "$";
            list.Add(new Regex(pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant));
        }
        return (bypassLocal, list.ToArray());
    }
}
