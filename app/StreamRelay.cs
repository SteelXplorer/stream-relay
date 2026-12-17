// Stream Relay als eigenes Programm: Fenster mit dem Dashboard und Symbol im Infobereich neben der Uhr.
// Das eigentliche Programm läuft weiter in Node.js. Dieses Fenster startet es, zeigt es an und beendet sich mit ihm.
// Übersetzt mit dem csc.exe, das zu Windows gehört (C# 5), siehe scripts/build-app.mjs.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program {
  public static int Port = 8787;
  public static string Root, Data, Url, Api;

  [STAThread]
  static void Main() {
    int p;
    if (int.TryParse(Environment.GetEnvironmentVariable("STREAM_RELAY_PORT"), out p) && p > 0 && p < 65536) Port = p;
    Root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    Data = Environment.GetEnvironmentVariable("STREAM_RELAY_DATA");
    if (string.IsNullOrEmpty(Data)) Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".stream-relay");
    Url = "http://localhost:" + Port;
    Api = "http://127.0.0.1:" + Port; // ohne den Umweg über IPv6, sonst merkt das Fenster ein Beenden erst nach Sekunden

    // Läuft das Fenster schon, holt ein zweiter Start es nur nach vorn
    bool first;
    var mutex = new Mutex(true, "Local\\StreamRelay-" + Port, out first);
    var show = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\StreamRelay-Show-" + Port);
    if (!first) { show.Set(); return; }
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    Application.Run(new App(show));
    GC.KeepAlive(mutex);
  }
}

static class L {
  public static bool En = !CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("de", StringComparison.OrdinalIgnoreCase);
  static readonly Dictionary<string, string> EN = new Dictionary<string, string> {
    { "Öffnen", "Open" }, { "Kamera ausblenden", "Hide camera" }, { "Nächster Clip", "Next clip" }, { "Beenden", "Quit" },
    { "Stream läuft! Wirklich beenden?", "Stream is running! Really quit?" }, { "Nicht auf Sendung", "Off air" }, { "Auf Sendung", "On air" },
    { "Test läuft", "Test running" }, { "Verbindet", "Connecting" }, { "Handy im Bild", "phone on screen" }, { "Clips im Bild", "clips on screen" },
    { "Stream Relay läuft weiter", "Stream Relay keeps running" }, { "Zum Beenden: Rechtsklick auf dieses Symbol.", "To quit, right-click this icon." },
    { "Handybild ist auf Sendung", "Phone picture is on air" }, { "Moment sichern", "Save moment" }, { "Moment wird gesichert", "Saving moment" },
    { "Die letzten 30 Sekunden werden gespeichert.", "The last 30 seconds are being saved." }, { "Moment ließ sich nicht sichern.", "Could not save the moment." }, { "Clips sind auf Sendung", "Clips are on air" },
    { "Stream Relay startet ...", "Starting Stream Relay ..." }, { "Der Start hat nicht geklappt.", "Could not start." },
  };
  public static string T(string de) { string en; return En && EN.TryGetValue(de, out en) ? en : de; }
}

class App : ApplicationContext {
  readonly NotifyIcon tray = new NotifyIcon();
  readonly ToolStripMenuItem hideCam, skip, moment;
  HashSet<string> shownAlerts = new HashSet<string>();
  readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
  readonly Dictionary<string, Icon> icons = new Dictionary<string, Icon>();
  readonly Icon appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
  readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 1 << 24 };
  MainWindow window;
  bool seen, busy, quitting, hinted;
  int misses;
  string lastActive = "", mode = "auto", outState = "off";

  public App(EventWaitHandle show) {
    hideCam = new ToolStripMenuItem(L.T("Kamera ausblenden"), null, delegate { Post("mode", "{\"mode\":\"" + (mode == "clips" ? "auto" : "clips") + "\"}"); });
    skip = new ToolStripMenuItem(L.T("Nächster Clip"), null, delegate { Post("skip", "{}"); });
    moment = new ToolStripMenuItem(L.T("Moment sichern"), null, async delegate {
      bool ok = await Post("moments/capture", "{}");
      tray.ShowBalloonTip(3000, "Stream Relay", ok ? L.T("Moment wird gesichert") + ". " + L.T("Die letzten 30 Sekunden werden gespeichert.") : L.T("Moment ließ sich nicht sichern."), ok ? ToolTipIcon.Info : ToolTipIcon.Warning);
    }) { Visible = false };
    var menu = new ContextMenuStrip();
    menu.Items.Add(new ToolStripMenuItem(L.T("Öffnen"), null, delegate { ShowWindow(); }) { Font = new Font(menu.Font, FontStyle.Bold) });
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add(hideCam); menu.Items.Add(skip); menu.Items.Add(moment);
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add(new ToolStripMenuItem(L.T("Beenden"), null, delegate { Quit(); }));
    tray.ContextMenuStrip = menu;
    tray.Icon = appIcon; tray.Text = "Stream Relay"; tray.Visible = true;
    tray.MouseClick += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) ShowWindow(); };
    hinted = File.Exists(Path.Combine(Program.Data, "fenster", "hinweis"));

    var ui = SynchronizationContext.Current;
    var waiter = new Thread(delegate() { while (show.WaitOne()) ui.Post(delegate { ShowWindow(); }, null); }) { IsBackground = true };
    waiter.Start();
    timer.Interval = 1500; timer.Tick += delegate { Poll(); };
    Start();
  }

  async void Start() {
    if (!await Up()) {
      // Fehlen die Hilfsprogramme, lädt start.bat sie in einem sichtbaren Fenster und startet danach von selbst
      bool tools = File.Exists(Path.Combine(Program.Root, "bin", "mediamtx.exe")) && File.Exists(Path.Combine(Program.Root, "bin", "ffmpeg.exe"));
      string error = tools ? await Task.Run(() => Launch()) : RunVisible();
      if (error != null) { MessageBox.Show(error, "Stream Relay", MessageBoxButtons.OK, MessageBoxIcon.Error); ExitThread(); return; }
    }
    timer.Start(); Poll();
    if (window == null) ShowWindow();
  }

  string RunVisible() {
    try { Process.Start(new ProcessStartInfo(Path.Combine(Program.Root, "start.bat")) { WorkingDirectory = Program.Root, UseShellExecute = true }); }
    catch (Exception e) { return e.Message; }
    // start.bat öffnet am Ende wieder dieses Programm, das dann nur das Fenster nach vorn holt
    timer.Start();
    return null;
  }

  static string Launch() {
    string node = Path.Combine(Program.Root, "runtime", "node.exe");
    if (!File.Exists(node)) node = "node";
    var info = new ProcessStartInfo(node, "scripts\\launch.mjs --ohne-browser") {
      WorkingDirectory = Program.Root, UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
      StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
    };
    try {
      using (var p = Process.Start(info)) {
        var err = p.StandardError.ReadToEndAsync(); string output = p.StandardOutput.ReadToEnd();
        p.WaitForExit();
        return p.ExitCode == 0 ? null : (err.Result.Trim() != "" ? err.Result.Trim() : output.Trim() != "" ? output.Trim() : L.T("Der Start hat nicht geklappt."));
      }
    } catch (Exception e) { return L.T("Der Start hat nicht geklappt.") + "\n\n" + e.Message; }
  }

  static async Task<bool> Up() { return await Get("/api/status", 1000) != null; }

  static Task<string> Get(string path, int timeout) {
    return Task.Run(delegate {
      try {
        var r = (HttpWebRequest)WebRequest.Create(Program.Api + path);
        r.Timeout = timeout; r.Proxy = null;
        using (var res = r.GetResponse()) using (var s = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return s.ReadToEnd();
      } catch { return (string)null; }
    });
  }

  static Task<bool> Post(string action, string body) {
    return Task.Run(delegate {
      try {
        var r = (HttpWebRequest)WebRequest.Create(Program.Api + "/api/" + action);
        r.Method = "POST"; r.ContentType = "application/json"; r.Timeout = 3000; r.Proxy = null;
        var b = Encoding.UTF8.GetBytes(body);
        using (var s = r.GetRequestStream()) s.Write(b, 0, b.Length);
        using (r.GetResponse()) return true;
      } catch { return false; }
    });
  }

  static Dictionary<string, object> Obj(Dictionary<string, object> d, string key) {
    object v; return d != null && d.TryGetValue(key, out v) ? v as Dictionary<string, object> : null;
  }
  static string Str(Dictionary<string, object> d, string key) {
    object v; return d != null && d.TryGetValue(key, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : "";
  }

  async void Poll() {
    if (busy) return;
    busy = true;
    string text = await Get("/api/status", 2500);
    busy = false;
    if (text == null) {
      // Hintergrundprogramm beendet (Knopf „Beenden“, Update oder Absturz): Fenster und Symbol gehen mit
      if (seen && ++misses >= 2) Exit();
      return;
    }
    Dictionary<string, object> s;
    try { s = json.DeserializeObject(text) as Dictionary<string, object>; } catch { return; }
    if (s == null) return;
    seen = true; misses = 0;
    L.En = Str(s, "lang") == "en";
    if (Str(Obj(s, "update"), "state") == "installing") { Exit(); return; }

    var output = Obj(s, "output"); var source = Obj(s, "source");
    string active = Str(source, "active"); mode = Str(source, "mode"); outState = Str(output, "state");
    bool test = Str(Obj(s, "settings"), "testMode") == "True", obs = Str(Obj(s, "settings"), "target") == "obs";
    string state = outState == "live" ? (test ? L.T("Test läuft") : L.T("Auf Sendung")) : outState == "connecting" ? L.T("Verbindet") : L.T("Nicht auf Sendung");
    string picture = active == "live" ? L.T("Handy im Bild") : L.T("Clips im Bild");
    string tip = "Stream Relay\n" + (obs ? "OBS" : state) + ", " + picture;
    tray.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
    string color = outState == "live" || obs ? (active == "live" ? "green" : "orange") : outState == "connecting" ? "orange" : "";
    // Warnungen zum Zustand: Punkt wird orange, bei verstecktem Fenster einmal melden
    var alerts = new HashSet<string>(); object list; var health = Obj(s, "health");
    if (health != null && health.TryGetValue("alerts", out list) && list is object[]) {
      foreach (var o in (object[])list) {
        var a = o as Dictionary<string, object>; string id = Str(a, "id");
        if (id == "") continue;
        alerts.Add(id);
        if (!shownAlerts.Contains(id) && (window == null || !window.Visible)) tray.ShowBalloonTip(6000, Str(a, "text"), Str(a, "hint"), ToolTipIcon.Warning);
      }
    }
    shownAlerts = alerts;
    if (alerts.Count > 0 && color == "green") color = "orange";
    tray.Icon = IconWith(color);

    hideCam.Text = L.T("Kamera ausblenden"); hideCam.Checked = mode == "clips";
    skip.Text = L.T("Nächster Clip"); skip.Enabled = active == "file";
    var mom = Obj(s, "moments"); moment.Text = L.T("Moment sichern");
    moment.Visible = Str(Obj(s, "settings"), "moments") == "True"; moment.Enabled = Str(mom, "can") == "True";
    ((ToolStripMenuItem)tray.ContextMenuStrip.Items[0]).Text = L.T("Öffnen");
    ((ToolStripMenuItem)tray.ContextMenuStrip.Items[tray.ContextMenuStrip.Items.Count - 1]).Text = L.T("Beenden");

    // Bei verstecktem Fenster kurz melden, wenn das Bild wechselt
    if (lastActive != "" && active != lastActive && outState == "live" && (window == null || !window.Visible))
      tray.ShowBalloonTip(4000, "Stream Relay", L.T(active == "live" ? "Handybild ist auf Sendung" : "Clips sind auf Sendung"), active == "live" ? ToolTipIcon.Info : ToolTipIcon.Warning);
    lastActive = active;
  }

  Icon IconWith(string color) {
    if (color == "") return appIcon;
    Icon icon;
    if (icons.TryGetValue(color, out icon)) return icon;
    int size = SystemInformation.SmallIconSize.Width * 2;
    using (var bmp = new Bitmap(size, size))
    using (var g = Graphics.FromImage(bmp)) {
      g.SmoothingMode = SmoothingMode.AntiAlias; g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      using (var big = new Icon(appIcon, size, size)) g.DrawIcon(big, new Rectangle(0, 0, size, size));
      float d = size * 0.5f;
      var dot = new RectangleF(size - d - 1, size - d - 1, d, d);
      using (var ring = new SolidBrush(Color.FromArgb(20, 22, 28))) g.FillEllipse(ring, RectangleF.Inflate(dot, size * 0.06f, size * 0.06f));
      using (var fill = new SolidBrush(color == "green" ? Color.FromArgb(46, 204, 113) : Color.FromArgb(245, 166, 35))) g.FillEllipse(fill, dot);
      icon = (Icon)Icon.FromHandle(bmp.GetHicon()).Clone();
    }
    icons[color] = icon;
    return icon;
  }

  void ShowWindow() {
    if (quitting) return;
    if (window == null || window.IsDisposed) {
      window = new MainWindow(appIcon);
      window.FormClosing += delegate(object s, FormClosingEventArgs e) {
        if (quitting || e.CloseReason == CloseReason.WindowsShutDown || e.CloseReason == CloseReason.TaskManagerClosing) return;
        // Das Fenster schließen beendet nicht den Stream
        e.Cancel = true; window.Hide();
        if (!hinted) {
          hinted = true;
          tray.ShowBalloonTip(5000, L.T("Stream Relay läuft weiter"), L.T("Zum Beenden: Rechtsklick auf dieses Symbol."), ToolTipIcon.Info);
          try { Directory.CreateDirectory(Path.Combine(Program.Data, "fenster")); File.WriteAllText(Path.Combine(Program.Data, "fenster", "hinweis"), ""); } catch { }
        }
      };
    }
    window.Bring();
  }

  async void Quit() {
    if (outState != "off" && MessageBox.Show(L.T("Stream läuft! Wirklich beenden?"), "Stream Relay", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
    if (!await Post("quit", "{}") || !seen) Exit();
    // sonst beendet Poll() das Fenster, sobald das Hintergrundprogramm weg ist
  }

  void Exit() {
    if (quitting) return;
    quitting = true; timer.Stop(); tray.Visible = false; tray.Dispose();
    if (window != null) { window.SaveBounds(); window.Close(); }
    ExitThread();
  }
}

class MainWindow : Form {
  readonly WebView2 web = new WebView2();
  readonly string boundsFile = Path.Combine(Program.Data, "fenster", "fenster.txt");
  readonly bool dark;

  [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

  public MainWindow(Icon icon) {
    Text = "Stream Relay"; Icon = icon; MinimumSize = new Size(380, 480); StartPosition = FormStartPosition.Manual;
    dark = DarkMode();
    BackColor = dark ? Color.FromArgb(20, 22, 28) : Color.FromArgb(238, 239, 243);
    web.DefaultBackgroundColor = BackColor; web.Dock = DockStyle.Fill;
    Controls.Add(web);
    LoadBounds();
    Load += async delegate { await Init(); };
  }

  static bool DarkMode() {
    try {
      object v = Microsoft.Win32.Registry.GetValue("HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", "AppsUseLightTheme", 1);
      return v is int && (int)v == 0;
    } catch { return false; }
  }

  protected override void OnHandleCreated(EventArgs e) {
    base.OnHandleCreated(e);
    int on = dark ? 1 : 0;
    try { DwmSetWindowAttribute(Handle, 20, ref on, 4); } catch { } // dunkle Titelleiste ab Windows 10 20H1
  }

  async Task Init() {
    try {
      var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.Data, "fenster"), null);
      await web.EnsureCoreWebView2Async(env);
    } catch (Exception) {
      // Ohne WebView2-Laufzeit (sehr altes Windows 10): Dashboard im Browser
      Open(Program.Url);
      Hide();
      return;
    }
    var core = web.CoreWebView2;
    core.Settings.IsStatusBarEnabled = false;
    core.Settings.AreDevToolsEnabled = false;
    core.Settings.IsGeneralAutofillEnabled = false;
    core.Settings.IsPasswordAutosaveEnabled = false;
    core.DocumentTitleChanged += delegate { Text = core.DocumentTitle; };
    // Links nach draußen (Twitch, GitHub, Ko-fi) öffnen im normalen Browser
    core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; Open(e.Uri); };
    core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e) {
      if (!Own(e.Uri)) { e.Cancel = true; Open(e.Uri); }
    };
    web.Source = new Uri(Program.Url + "/");
    Fit();
    Resize += delegate { Fit(); };
  }

  static bool Own(string uri) {
    Uri u;
    return Uri.TryCreate(uri, UriKind.Absolute, out u) && u.Scheme == "http" && (u.Host == "localhost" || u.Host == "127.0.0.1") && u.Port == Program.Port;
  }
  static void Open(string uri) {
    Uri u;
    if (!Uri.TryCreate(uri, UriKind.Absolute, out u) || (u.Scheme != "https" && u.Scheme != "http")) return;
    try { Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); } catch { }
  }

  public void Bring() {
    if (!Visible) Show();
    if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
    Activate();
  }

  void LoadBounds() {
    var area = Screen.PrimaryScreen.WorkingArea;
    var r = new Rectangle(area.X + (area.Width - 1180) / 2, area.Y + (area.Height - 860) / 2, Math.Min(1180, area.Width), Math.Min(860, area.Height));
    bool max = false;
    try {
      var p = File.ReadAllText(boundsFile).Split(',');
      var saved = new Rectangle(int.Parse(p[0]), int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]));
      // Nur übernehmen, wenn der Bildschirm noch da ist
      foreach (var s in Screen.AllScreens) if (s.WorkingArea.IntersectsWith(saved) && saved.Width >= 380 && saved.Height >= 480) { r = saved; break; }
      max = p.Length > 4 && p[4] == "1";
    } catch { }
    Bounds = r;
    if (max) WindowState = FormWindowState.Maximized;
  }

  public void SaveBounds() {
    try {
      var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
      Directory.CreateDirectory(Path.GetDirectoryName(boundsFile));
      File.WriteAllText(boundsFile, string.Join(",", r.X, r.Y, r.Width, r.Height, WindowState == FormWindowState.Maximized ? 1 : 0));
    } catch { }
  }

  // Großes Fenster: Seite vergrößern wie mit Strg und Plus, aber nur so weit, dass der Live-Bereich ohne Scrollen ganz zu sehen ist.
  // Die Seite ist für mindestens 1180 x 860 Punkte gebaut, darunter bleibt es bei 100 %.
  void Fit() {
    if (web.CoreWebView2 == null || WindowState == FormWindowState.Minimized || ClientSize.Width == 0) return;
    double dpi = DeviceDpi / 96.0, w = ClientSize.Width / dpi, h = ClientSize.Height / dpi;
    double z = Math.Max(1.0, Math.Min(2.0, Math.Min(w / 1180.0, h / 860.0)));
    z = Math.Floor(z * 20) / 20; // in 5-%-Schritten
    if (Math.Abs(web.ZoomFactor - z) > 0.001) web.ZoomFactor = z;
  }

  protected override void OnVisibleChanged(EventArgs e) { base.OnVisibleChanged(e); if (!Visible) SaveBounds(); }
}
