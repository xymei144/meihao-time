using System.Runtime.InteropServices;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MeiHaoTime;

public sealed class MpvPlayerHost : IDisposable
{
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate IntPtr MpvCreateDel();

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int MpvInitDel(IntPtr ctx);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int MpvSetOptionStrDel(IntPtr ctx, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, [MarshalAs(UnmanagedType.LPUTF8Str)] string data);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int MpvSetPropStrDel(IntPtr ctx, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, [MarshalAs(UnmanagedType.LPUTF8Str)] string data);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate IntPtr MpvGetPropStrDel(IntPtr ctx, [MarshalAs(UnmanagedType.LPUTF8Str)] string name);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void MpvFreeDel(IntPtr data);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int MpvCommandDel(IntPtr ctx, IntPtr args);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void MpvDestroyDel(IntPtr ctx);

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        WriteIndented = true
    };

    private readonly Form _owner;
    private readonly string _configPath;
    private readonly Panel _renderPanel;

    private IntPtr _lib = IntPtr.Zero;
    private IntPtr _mpv = IntPtr.Zero;
    private string _dllPath = "";
    private string _engineMode = "auto"; // auto | web | ffmpeg | mpv
    private string _hwdec = "auto-safe";

    private MpvCreateDel? _create;
    private MpvInitDel? _init;
    private MpvSetOptionStrDel? _setOption;
    private MpvSetPropStrDel? _setProp;
    private MpvGetPropStrDel? _getProp;
    private MpvFreeDel? _free;
    private MpvCommandDel? _cmd;
    private MpvDestroyDel? _destroy;

    public bool Available => _lib != IntPtr.Zero && _create != null && _init != null;
    public string DllPath => _dllPath;
    public string EngineMode => _engineMode;
    public string Hwdec => _hwdec;

    public MpvPlayerHost(Form owner, string dataDir)
    {
        _owner = owner;
        _configPath = Path.Combine(dataDir, "mpv.json");
        _renderPanel = new Panel
        {
            BackColor = Color.Black,
            Visible = false
        };
        _owner.Controls.Add(_renderPanel);
        LoadConfig();
        TryLoadLibrary(_dllPath);
    }

    private void LoadConfig()
    {
        try
        {
            if (!File.Exists(_configPath)) return;
            var obj = JsonNode.Parse(File.ReadAllText(_configPath)) as JsonObject;
            _dllPath = obj?["dllPath"]?.GetValue<string>() ?? "";
            _engineMode = obj?["engineMode"]?.GetValue<string>() ?? "auto";
            _hwdec = obj?["hwdec"]?.GetValue<string>() ?? "auto-safe";
        }
        catch { }
    }

    private void SaveConfig()
    {
        try
        {
            File.WriteAllText(_configPath, JsonSerializer.Serialize(new
            {
                dllPath = _dllPath,
                engineMode = _engineMode,
                hwdec = _hwdec
            }, JsonOptions));
        }
        catch { }
    }

    private bool TryLoadLibrary(string preferredPath)
    {
        if (_lib != IntPtr.Zero) return true;
        var localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var candidates = new List<string>();
        if (!string.IsNullOrWhiteSpace(preferredPath)) candidates.Add(preferredPath);
        candidates.AddRange([
            Path.Combine(AppContext.BaseDirectory, "libmpv-2.dll"),
            Path.Combine(AppContext.BaseDirectory, "mpv-2.dll"),
            Path.Combine(localApp, "MeiHaoTime", "libmpv", "libmpv-2.dll"),
            Path.Combine(localApp, "MeiHaoTime", "libmpv", "mpv-2.dll"),
            "libmpv-2.dll",
            "mpv-2.dll"
        ]);

        foreach (var c in candidates.Where(s => !string.IsNullOrWhiteSpace(s)))
        {
            if (NativeLibrary.TryLoad(c, out var handle))
            {
                try
                {
                    _create = Marshal.GetDelegateForFunctionPointer<MpvCreateDel>(NativeLibrary.GetExport(handle, "mpv_create"));
                    _init = Marshal.GetDelegateForFunctionPointer<MpvInitDel>(NativeLibrary.GetExport(handle, "mpv_initialize"));
                    _setOption = Marshal.GetDelegateForFunctionPointer<MpvSetOptionStrDel>(NativeLibrary.GetExport(handle, "mpv_set_option_string"));
                    _setProp = Marshal.GetDelegateForFunctionPointer<MpvSetPropStrDel>(NativeLibrary.GetExport(handle, "mpv_set_property_string"));
                    _getProp = Marshal.GetDelegateForFunctionPointer<MpvGetPropStrDel>(NativeLibrary.GetExport(handle, "mpv_get_property_string"));
                    _free = Marshal.GetDelegateForFunctionPointer<MpvFreeDel>(NativeLibrary.GetExport(handle, "mpv_free"));
                    _cmd = Marshal.GetDelegateForFunctionPointer<MpvCommandDel>(NativeLibrary.GetExport(handle, "mpv_command"));
                    _destroy = Marshal.GetDelegateForFunctionPointer<MpvDestroyDel>(NativeLibrary.GetExport(handle, "mpv_terminate_destroy"));
                    _lib = handle;
                    _dllPath = c;
                    return true;
                }
                catch
                {
                    NativeLibrary.Free(handle);
                }
            }
        }
        return false;
    }

    public object Configure(string? engineMode, string? hwdec, string? dllPath)
    {
        if (!string.IsNullOrWhiteSpace(engineMode)) _engineMode = engineMode;
        if (!string.IsNullOrWhiteSpace(hwdec)) _hwdec = hwdec;
        if (dllPath != null && dllPath != _dllPath)
        {
            DestroyInstance();
            if (_lib != IntPtr.Zero) { NativeLibrary.Free(_lib); _lib = IntPtr.Zero; }
            _dllPath = dllPath;
            TryLoadLibrary(_dllPath);
        }
        SaveConfig();
        return new { available = Available, dllPath = _dllPath, engineMode = _engineMode, hwdec = _hwdec };
    }

    public object PickDll()
    {
        string picked = "";
        _owner.Invoke(() =>
        {
            using var dlg = new OpenFileDialog
            {
                Title = "选择 libmpv-2.dll 或 mpv-2.dll",
                Filter = "libmpv 动态库|libmpv-2.dll;mpv-2.dll;*.dll|所有文件|*.*",
                CheckFileExists = true
            };
            if (dlg.ShowDialog(_owner) == DialogResult.OK) picked = dlg.FileName;
        });
        if (string.IsNullOrEmpty(picked))
            return new { ok = false, cancelled = true, available = Available, dllPath = _dllPath };
        var res = Configure(null, null, picked);
        return new { ok = Available, cancelled = false, available = Available, dllPath = _dllPath };
    }

    private void EnsureInstance()
    {
        if (!Available) throw new InvalidOperationException("尚未检测到 libmpv-2.dll，请先在设置中指定或放置到程序目录");
        if (_mpv != IntPtr.Zero) return;

        var ctx = _create!();
        if (ctx == IntPtr.Zero) throw new InvalidOperationException("mpv_create 失败");

        var wid = _owner.Invoke(() =>
        {
            _renderPanel.Visible = true;
            _renderPanel.BringToFront();
            return _renderPanel.Handle.ToInt64().ToString();
        });

        _setOption!(ctx, "wid", wid);
        _setOption!(ctx, "vo", "gpu");
        _setOption!(ctx, "hwdec", _hwdec);
        _setOption!(ctx, "keep-open", "yes");
        _setOption!(ctx, "user-agent", HostBridge.DefaultUserAgent);

        if (_init!(ctx) < 0)
        {
            _destroy!(ctx);
            throw new InvalidOperationException("mpv_initialize 失败");
        }
        _mpv = ctx;
    }

    private void DestroyInstance()
    {
        if (_mpv != IntPtr.Zero)
        {
            try { _destroy?.Invoke(_mpv); } catch { }
            _mpv = IntPtr.Zero;
        }
    }

    public object Load(JsonObject p)
    {
        var url = p["url"]?.GetValue<string>() ?? throw new ArgumentException("缺少媒体地址");
        var startAt = p["startAt"]?.GetValue<double?>() ?? 0;
        var headersObj = p["headers"] as JsonObject;
        EnsureInstance();

        if (headersObj != null && headersObj.Count > 0)
        {
            var hdrList = string.Join(",", headersObj
                .Where(kv => !string.IsNullOrWhiteSpace(kv.Value?.ToString()))
                .Select(kv => $"{kv.Key}: {kv.Value}"));
            if (!string.IsNullOrEmpty(hdrList)) _setProp!(_mpv, "http-header-fields", hdrList);
        }
        _setProp!(_mpv, "hwdec", _hwdec);
        _setProp!(_mpv, "start", startAt > 0 ? startAt.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture) : "none");
        ExecCommand("loadfile", url, "replace");
        _setProp!(_mpv, "pause", "no");
        return new { ok = true };
    }

    public void SetBounds(int x, int y, int width, int height, bool visible = true)
    {
        _owner.BeginInvoke(() =>
        {
            if (visible && width > 10 && height > 10)
            {
                _renderPanel.SetBounds(x, y, width, height);
                _renderPanel.Visible = true;
                _renderPanel.BringToFront();
            }
            else
            {
                _renderPanel.Visible = false;
            }
        });
    }

    public void Hide()
    {
        if (_mpv != IntPtr.Zero)
        {
            try { ExecCommand("stop"); } catch { }
        }
        _owner.BeginInvoke(() => { _renderPanel.Visible = false; });
    }

    public object Command(string action, string? value)
    {
        if (_mpv == IntPtr.Zero) return new { ok = false };
        switch (action)
        {
            case "pause": _setProp!(_mpv, "pause", "yes"); break;
            case "play": _setProp!(_mpv, "pause", "no"); break;
            case "toggle": ExecCommand("cycle", "pause"); break;
            case "seek": ExecCommand("seek", value ?? "0", "absolute"); break;
            case "volume": _setProp!(_mpv, "volume", value ?? "100"); break;
            case "speed": _setProp!(_mpv, "speed", value ?? "1"); break;
            case "sub-add": if (!string.IsNullOrEmpty(value)) ExecCommand("sub-add", value); break;
            case "aid": _setProp!(_mpv, "aid", value ?? "auto"); break;
            case "sid": _setProp!(_mpv, "sid", value ?? "auto"); break;
            case "stop": ExecCommand("stop"); break;
        }
        return new { ok = true };
    }

    public object GetState()
    {
        if (_mpv == IntPtr.Zero) return new { active = false };
        double.TryParse(GetPropStr("time-pos"), System.Globalization.CultureInfo.InvariantCulture, out var pos);
        double.TryParse(GetPropStr("duration"), System.Globalization.CultureInfo.InvariantCulture, out var dur);
        var paused = GetPropStr("pause") == "yes";
        int.TryParse(GetPropStr("video-params/w"), out var w);
        int.TryParse(GetPropStr("video-params/h"), out var h);
        return new { active = true, position = pos, duration = dur, paused, width = w, height = h };
    }

    private string GetPropStr(string name)
    {
        if (_mpv == IntPtr.Zero || _getProp == null) return "";
        var ptr = _getProp(_mpv, name);
        if (ptr == IntPtr.Zero) return "";
        try { return Marshal.PtrToStringUTF8(ptr) ?? ""; }
        finally { _free?.Invoke(ptr); }
    }

    private void ExecCommand(params string[] args)
    {
        if (_mpv == IntPtr.Zero || _cmd == null) return;
        var ptrs = new IntPtr[args.Length + 1];
        try
        {
            for (int i = 0; i < args.Length; i++)
                ptrs[i] = Marshal.StringToCoTaskMemUTF8(args[i]);
            ptrs[args.Length] = IntPtr.Zero;
            var arrHandle = GCHandle.Alloc(ptrs, GCHandleType.Pinned);
            try { _cmd(_mpv, arrHandle.AddrOfPinnedObject()); }
            finally { arrHandle.Free(); }
        }
        finally
        {
            for (int i = 0; i < args.Length; i++)
                if (ptrs[i] != IntPtr.Zero) Marshal.FreeCoTaskMem(ptrs[i]);
        }
    }

    public void Dispose()
    {
        DestroyInstance();
        if (_lib != IntPtr.Zero) { NativeLibrary.Free(_lib); _lib = IntPtr.Zero; }
    }
}
