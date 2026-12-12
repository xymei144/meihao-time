using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MeiHaoTime;

public partial class Form1 : Form
{
    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    [DllImport("dwmapi.dll")]
    private static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS pMarInset);

    [StructLayout(LayoutKind.Sequential)]
    private struct MARGINS
    {
        public int Left;
        public int Right;
        public int Top;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MINMAXINFO
    {
        public POINT ptReserved;
        public POINT ptMaxSize;
        public POINT ptMaxPosition;
        public POINT ptMinTrackSize;
        public POINT ptMaxTrackSize;
    }


    private readonly WebView2 _webView;
    private readonly string _space;
    private readonly string _dataRoot;
    private readonly string _downloadsDir;
    private MpvPlayerHost? _mpvHost;
    private HostBridge? _host;
    private bool _jsFullscreen;

    // State captured before entering true (borderless) fullscreen.
    private FormWindowState _preFullscreenState = FormWindowState.Normal;
    private FormBorderStyle _preFullscreenBorder = FormBorderStyle.Sizable;
    private bool _preFullscreenTopMost;
    private Rectangle _preFullscreenBounds;

    // State captured before entering the in-app theater (maximized) mode.
    private FormWindowState _preTheaterState = FormWindowState.Normal;
    private Rectangle _preTheaterBounds;
    private bool _theater;

    public Form1(string space = "primary")
    {
        _space = string.Equals(space, "second", StringComparison.OrdinalIgnoreCase) ? "second" : "primary";
        _dataRoot = StoragePaths.ResolveSpaceDir(_space);
        _downloadsDir = StoragePaths.ResolveDownloadsDir(_space);
        Directory.CreateDirectory(_dataRoot);
        Directory.CreateDirectory(_downloadsDir);

        InitializeComponent();
        Text = _space == "second" ? "莓好时光 · 第二空间" : "莓好时光";
        StartPosition = FormStartPosition.CenterScreen;
        var workArea = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1920, 1080);
        Width = Math.Max(1720, (int)(workArea.Width * 0.9));
        Height = Math.Max(1080, (int)(workArea.Height * 0.9));
        MinimumSize = new Size(1100, 700);
        FormBorderStyle = FormBorderStyle.None;
        WindowState = FormWindowState.Normal;
        BackColor = Color.Black;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.Transparent
        };
        Controls.Add(_webView);
        Load += async (_, _) =>
        {
            ApplyGlassBackdrop();
            await InitializeWebViewAsync();
        };
        FormClosed += (_, _) =>
        {
            _host?.Dispose();
            _mpvHost?.Dispose();
        };
    }

    private async Task InitializeWebViewAsync()
    {
        try
        {
            var userData = Path.Combine(_dataRoot, "WebView2");
            Directory.CreateDirectory(userData);
            var options = new CoreWebView2EnvironmentOptions
            {
                AdditionalBrowserArguments = "--autoplay-policy=no-user-gesture-required"
            };
            var env = await CoreWebView2Environment.CreateAsync(null, userData, options);
            await _webView.EnsureCoreWebView2Async(env);

            var core = _webView.CoreWebView2;
            var webRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            core.SetVirtualHostNameToFolderMapping(
                "meihao.local", webRoot, CoreWebView2HostResourceAccessKind.Allow);
            Directory.CreateDirectory(_downloadsDir);
            core.SetVirtualHostNameToFolderMapping(
                "meihao.downloads", _downloadsDir, CoreWebView2HostResourceAccessKind.Allow);
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.UserAgent = HostBridge.DefaultUserAgent;
            core.DocumentTitleChanged += (_, _) => { };

            core.ContainsFullScreenElementChanged += OnContainsFullScreenElementChanged;
            _mpvHost = new MpvPlayerHost(this, _dataRoot);
            _host = new HostBridge(core, _space, _dataRoot, _mpvHost, _downloadsDir);
            _host.ForegroundCheck = () =>
            {
                if (!IsHandleCreated || IsDisposed) return false;
                return (bool)Invoke(new Func<bool>(() => Visible && WindowState != FormWindowState.Minimized));
            };
            _host.WindowRequestedFullscreen += EnterTrueFullscreen;
            _host.WindowExitedFullscreen += ExitTrueFullscreen;
            _host.WindowTheaterToggled += ToggleTheaterMode;
            _host.WindowMinimizeRequested += (_, _) => BeginInvoke(() => WindowState = FormWindowState.Minimized);
            _host.WindowToggleMaximizeRequested += (_, _) => BeginInvoke(() =>
                WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized);
            _host.WindowCloseRequested += (_, _) => BeginInvoke(Close);
            _host.WindowDragRequested += (_, _) => BeginInvoke(DragWindow);
            _host.SpaceSwitchRequested += (_, req) => BeginInvoke(() => SwitchSpace(req.TargetSpace, req.KeepOpen));
            core.AddHostObjectToScript("host", _host);
            core.WebMessageReceived += OnWebMessageReceived;
            _webView.Source = new Uri("https://meihao.local/index.html");
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, "WebView2 初始化失败：\n" + ex.Message, "莓好时光",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    private void SwitchSpace(string targetSpace, bool keepOpen)
    {
        var exe = Environment.ProcessPath;
        if (string.IsNullOrEmpty(exe)) return;
        var arg = targetSpace == "second" ? "--space=second" : "--space=primary";
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(exe, arg) { UseShellExecute = false });
        if (!keepOpen) Close();
    }

    private void DragWindow()
    {
        if (WindowState == FormWindowState.Maximized) return;
        ReleaseCapture();
        SendMessage(Handle, 0x00A1 /* WM_NCLBUTTONDOWN */, (IntPtr)2 /* HTCAPTION */, IntPtr.Zero);
    }

    private const int WM_GETMINMAXINFO = 0x0024;
    private const int WM_NCHITTEST = 0x0084;
    private const int HTCLIENT = 1;
    private const int HTLEFT = 10;
    private const int HTRIGHT = 11;
    private const int HTTOP = 12;
    private const int HTTOPLEFT = 13;
    private const int HTTOPRIGHT = 14;
    private const int HTBOTTOM = 15;
    private const int HTBOTTOMLEFT = 16;
    private const int HTBOTTOMRIGHT = 17;

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_GETMINMAXINFO && !_jsFullscreen)
        {
            var mmi = Marshal.PtrToStructure<MINMAXINFO>(m.LParam);
            var screen = Screen.FromHandle(Handle);
            var work = screen.WorkingArea;
            var monitor = screen.Bounds;
            mmi.ptMaxPosition.X = work.Left - monitor.Left;
            mmi.ptMaxPosition.Y = work.Top - monitor.Top;
            mmi.ptMaxSize.X = work.Width;
            mmi.ptMaxSize.Y = work.Height;
            Marshal.StructureToPtr(mmi, m.LParam, true);
        }
        base.WndProc(ref m);
        if (m.Msg != WM_NCHITTEST || !m.Result.Equals((IntPtr)HTCLIENT)) return;
        if (WindowState == FormWindowState.Maximized || _jsFullscreen) return;
        var point = PointToClient(new Point((short)(m.LParam.ToInt64() & 0xFFFF), (short)((m.LParam.ToInt64() >> 16) & 0xFFFF)));
        var width = ClientSize.Width;
        var height = ClientSize.Height;
        const int edge = 8;
        var left = point.X < edge;
        var right = point.X >= width - edge;
        var top = point.Y < edge;
        var bottom = point.Y >= height - edge;
        if (top && left) m.Result = (IntPtr)HTTOPLEFT;
        else if (top && right) m.Result = (IntPtr)HTTOPRIGHT;
        else if (bottom && left) m.Result = (IntPtr)HTBOTTOMLEFT;
        else if (bottom && right) m.Result = (IntPtr)HTBOTTOMRIGHT;
        else if (left) m.Result = (IntPtr)HTLEFT;
        else if (right) m.Result = (IntPtr)HTRIGHT;
        else if (top) m.Result = (IntPtr)HTTOP;
        else if (bottom) m.Result = (IntPtr)HTBOTTOM;
    }

    private void ApplyGlassBackdrop()
    {
        try
        {
            int dark = 1;
            DwmSetWindowAttribute(Handle, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, ref dark, sizeof(int));
            int corner = 2; // DWMWCP_ROUND
            DwmSetWindowAttribute(Handle, 33 /* DWMWA_WINDOW_CORNER_PREFERENCE */, ref corner, sizeof(int));
            var margins = new MARGINS { Left = -1, Right = -1, Top = -1, Bottom = -1 };
            DwmExtendFrameIntoClientArea(Handle, ref margins);
            int acrylic = 3; // DWMSBT_TRANSIENTWINDOW (Acrylic)
            if (DwmSetWindowAttribute(Handle, 38 /* DWMWA_SYSTEMBACKDROP_TYPE */, ref acrylic, sizeof(int)) != 0)
            {
                int mica = 2; // DWMSBT_MAINWINDOW (Mica fallback)
                DwmSetWindowAttribute(Handle, 38, ref mica, sizeof(int));
            }
        }
        catch { }
    }

    private bool WindowIsMaximized => WindowState == FormWindowState.Maximized || IsZoomed(Handle);

    private FormWindowState CapturedState() => WindowIsMaximized ? FormWindowState.Maximized : FormWindowState.Normal;

    // ---- HTML fullscreen (ContainsFullScreenElement) ----

    private void OnContainsFullScreenElementChanged(object? sender, object? e)
    {
        if (_webView.CoreWebView2!.ContainsFullScreenElement) EnterTrueFullscreen();
        else ExitTrueFullscreen();
    }

    private void EnterTrueFullscreen(object? sender = null, EventArgs? e = null)
    {
        if (InvokeRequired) { BeginInvoke(() => EnterTrueFullscreen(sender, e)); return; }
        if (_jsFullscreen) return;
        _jsFullscreen = true;
        _preFullscreenState = CapturedState();
        _preFullscreenBorder = FormBorderStyle;
        _preFullscreenTopMost = TopMost;
        _preFullscreenBounds = _preFullscreenState == FormWindowState.Normal ? Bounds : RestoreBounds;
        FormBorderStyle = FormBorderStyle.None;
        WindowState = FormWindowState.Normal;
        TopMost = true;
        Bounds = Screen.FromControl(this).Bounds;
        _host?.NotifyFullscreenChanged(true);
    }

    private void ExitTrueFullscreen(object? sender = null, EventArgs? e = null)
    {
        if (InvokeRequired) { BeginInvoke(() => ExitTrueFullscreen(sender, e)); return; }
        if (!_jsFullscreen) return;
        _jsFullscreen = false;
        TopMost = _preFullscreenTopMost;
        FormBorderStyle = _preFullscreenBorder;
        WindowState = _preFullscreenState;
        if (_preFullscreenState == FormWindowState.Normal && _preFullscreenBounds.Width > 0)
            Bounds = _preFullscreenBounds;
        _host?.NotifyFullscreenChanged(false);
        ApplyGlassBackdrop();
    }

    // ---- Theater mode (maximize window) ----

    private void ToggleTheaterMode(object? sender = null, EventArgs? e = null)
    {
        if (InvokeRequired) { BeginInvoke(() => ToggleTheaterMode(sender, e)); return; }
        if (_jsFullscreen) return;
        if (_theater)
        {
            WindowState = _preTheaterState;
            if (_preTheaterState == FormWindowState.Normal && _preTheaterBounds.Width > 0)
                Bounds = _preTheaterBounds;
            _theater = false;
            _host?.NotifyTheaterChanged(false);
            ApplyGlassBackdrop();
        }
        else
        {
            _preTheaterState = CapturedState();
            _preTheaterBounds = _preTheaterState == FormWindowState.Normal ? Bounds : RestoreBounds;
            WindowState = FormWindowState.Maximized;
            _theater = true;
            _host?.NotifyTheaterChanged(true);
            ApplyGlassBackdrop();
        }
    }

    private async void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        int id = 0;
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            id = doc.RootElement.GetProperty("id").GetInt32();
            var request = doc.RootElement.GetProperty("request").GetString() ?? "{}";
            var result = await Task.Run(() => _host!.CallAsync(request));
            Post(new { id, result });
        }
        catch (Exception ex)
        {
            Post(new { id, error = ex.InnerException?.Message ?? ex.Message });
        }
    }

    private void Post(object payload)
    {
        try
        {
            _webView.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(payload));
        }
        catch
        {
            // WebView may be closing.
        }
    }
}
