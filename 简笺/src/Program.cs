using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.VisualBasic.FileIO;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("简笺")]
[assembly: AssemblyDescription("极简 Markdown 双向链接笔记")]
[assembly: AssemblyProduct("简笺")]
[assembly: AssemblyVersion("0.2.0.0")]
[assembly: AssemblyFileVersion("0.2.0.0")]

namespace JianJian
{
    internal static class Program
    {
        internal static string RuntimeDir;

        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);

        [STAThread]
        private static void Main()
        {
            bool createdNew;
            using (var mutex = new System.Threading.Mutex(true, "Local\\JianJian.SingleInstance", out createdNew))
            {
                if (!createdNew) { ActivateExistingInstance(); return; }
                try
                {
                    RuntimeDir = PrepareRuntime();
                    AppDomain.CurrentDomain.AssemblyResolve += ResolveAssembly;
                }
                catch (Exception ex)
                {
                    MessageBox.Show("启动组件准备失败：\n" + ex.Message, "简笺", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try { RunApp(); }
                catch (Exception ex) { MessageBox.Show("简笺启动失败：\n" + ex.Message, "简笺", MessageBoxButtons.OK, MessageBoxIcon.Error); }
            }
        }

        private static void ActivateExistingInstance()
        {
            try
            {
                int self = Process.GetCurrentProcess().Id;
                string exeName = Path.GetFileNameWithoutExtension(Application.ExecutablePath);
                var seen = new HashSet<int>();
                var candidates = new List<Process>();
                candidates.AddRange(Process.GetProcessesByName(exeName));
                if (!string.Equals(exeName, "简笺", StringComparison.OrdinalIgnoreCase)) candidates.AddRange(Process.GetProcessesByName("简笺"));
                foreach (Process p in candidates)
                {
                    if (p.Id == self || seen.Contains(p.Id)) continue;
                    seen.Add(p.Id);
                    if (p.MainWindowHandle == IntPtr.Zero) continue;
                    ShowWindow(p.MainWindowHandle, 9);
                    SetForegroundWindow(p.MainWindowHandle);
                    break;
                }
            }
            catch { }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static void RunApp()
        {
            CoreWebView2Environment.SetLoaderDllFolderPath(RuntimeDir);
            Application.Run(new MainForm());
        }

        private static Assembly ResolveAssembly(object sender, ResolveEventArgs e)
        {
            string name = new AssemblyName(e.Name).Name;
            if (name == "Microsoft.Web.WebView2.Core" || name == "Microsoft.Web.WebView2.WinForms")
            {
                string path = Path.Combine(RuntimeDir, name + ".dll");
                if (File.Exists(path)) return Assembly.LoadFrom(path);
            }
            return null;
        }

        private static string PrepareRuntime()
        {
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "JianJian", "runtime", "1.0.4443.33");
            Directory.CreateDirectory(root);
            Extract("wv2core", Path.Combine(root, "Microsoft.Web.WebView2.Core.dll"));
            Extract("wv2winforms", Path.Combine(root, "Microsoft.Web.WebView2.WinForms.dll"));
            Extract("wv2loader", Path.Combine(root, "WebView2Loader.dll"));
            return root;
        }

        private static void Extract(string resourceName, string target)
        {
            using (Stream input = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName))
            {
                if (input == null) throw new Exception("缺少内置资源：" + resourceName);
                if (File.Exists(target) && new FileInfo(target).Length == input.Length) return;
                using (var output = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None)) input.CopyTo(output);
            }
        }
    }

    internal sealed class MainForm : Form
    {
        [DllImport("user32.dll")] private static extern bool ReleaseCapture();
        [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);
        [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        private const int WM_NCHITTEST = 0x0084, WM_NCLBUTTONDOWN = 0x00A1, HTCAPTION = 2;
        private const int HTLEFT = 10, HTRIGHT = 11, HTTOP = 12, HTTOPLEFT = 13, HTTOPRIGHT = 14, HTBOTTOM = 15, HTBOTTOMLEFT = 16, HTBOTTOMRIGHT = 17;

        private readonly WebView2 _webView;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private readonly Timer _flushTimer = new Timer();
        private readonly string _html, _configPath, _graphsPath, _appDataDir;
        private bool _closingAfterFlush, _flushRequested, _debug;
        private Size _normalSize;
        private static readonly Color Paper = Color.FromArgb(251, 251, 250);

        public MainForm()
        {
            _debug = Environment.GetEnvironmentVariable("JIANJIAN_DEBUG") == "1";
            _html = ReadResourceText("apphtml");
            _appDataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "JianJian");
            _configPath = Path.Combine(_appDataDir, "config.json");
            _graphsPath = Path.Combine(_appDataDir, "graphs.json");

            Text = "简笺";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            BackColor = Paper;
            DoubleBuffered = true;
            KeyPreview = true;
            Padding = new Padding(5);
            AutoScaleMode = AutoScaleMode.None;

            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            int w = Math.Min(1220, Math.Max(940, (int)(wa.Width * 0.62)));
            int h = Math.Min(820, Math.Max(640, (int)(wa.Height * 0.78)));
            Size = new Size(w, h);
            _normalSize = Size;
            Location = new Point(wa.Left + (wa.Width - w) / 2, wa.Top + (wa.Height - h) / 2);

            try
            {
                using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("appicon"))
                    if (s != null) Icon = new Icon(s);
            }
            catch { }

            _webView = new WebView2 { Dock = DockStyle.Fill, Visible = false, DefaultBackgroundColor = Paper };
            Controls.Add(_webView);
            _flushTimer.Interval = 1500;
            _flushTimer.Tick += (s, e) => { _flushTimer.Stop(); _closingAfterFlush = true; Close(); };
            Shown += async (s, e) => await InitWebViewAsync();
            FormClosing += OnFormClosingHandler;
            Resize += (s, e) => OnWindowStateChanged();
        }

        protected override CreateParams CreateParams
        {
            get { CreateParams cp = base.CreateParams; cp.ClassStyle |= 0x20000; return cp; }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try { int pref = 2; DwmSetWindowAttribute(Handle, 33, ref pref, sizeof(int)); } catch { }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST && WindowState != FormWindowState.Maximized)
            {
                long lp = m.LParam.ToInt64();
                Point p = PointToClient(new Point((short)(lp & 0xffff), (short)((lp >> 16) & 0xffff)));
                int edge = 7, w = ClientSize.Width, h = ClientSize.Height;
                bool left = p.X < edge, right = p.X >= w - edge, top = p.Y < edge, bottom = p.Y >= h - edge;
                if (left || right || top || bottom)
                {
                    m.Result = (IntPtr)(top && left ? HTTOPLEFT : top && right ? HTTOPRIGHT : bottom && left ? HTBOTTOMLEFT : bottom && right ? HTBOTTOMRIGHT : left ? HTLEFT : right ? HTRIGHT : top ? HTTOP : HTBOTTOM);
                    return;
                }
            }
            base.WndProc(ref m);
        }

        private static string ReadResourceText(string name)
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            using (var r = new StreamReader(s, Encoding.UTF8)) return r.ReadToEnd();
        }

        private async Task InitWebViewAsync()
        {
            try
            {
                string udf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "JianJian", "WebView2");
                Directory.CreateDirectory(udf);
                string args = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
                if (_debug) args += " --remote-debugging-port=9222";
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, udf, new CoreWebView2EnvironmentOptions(args));
                await _webView.EnsureCoreWebView2Async(env);
                CoreWebView2 core = _webView.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDevToolsEnabled = _debug;
                core.Settings.IsSwipeNavigationEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.IsBuiltInErrorPageEnabled = false;
                core.Settings.AreHostObjectsAllowed = false;
                core.AddWebResourceRequestedFilter("https://jianjian.local/*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += OnWebResourceRequested;
                core.WebMessageReceived += OnWebMessageReceived;
                core.NewWindowRequested += (s, e) => { e.Handled = true; OpenExternal(e.Uri); };
                core.NavigationStarting += (s, e) => { if (!e.Uri.StartsWith("https://jianjian.local/", StringComparison.OrdinalIgnoreCase)) { e.Cancel = true; OpenExternal(e.Uri); } };
                core.NavigationCompleted += (s, e) => { if (e.IsSuccess) _webView.Focus(); };
                _webView.Visible = true;
                core.Navigate("https://jianjian.local/index.html");
            }
            catch (Exception ex)
            {
                MessageBox.Show("无法启动内置浏览器组件，请确认系统已安装 Microsoft Edge WebView2 Runtime。\n\n" + ex.Message, "简笺", MessageBoxButtons.OK, MessageBoxIcon.Error);
                _closingAfterFlush = true;
                Close();
            }
        }

        private void OnWebResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            Uri uri = new Uri(e.Request.Uri);
            if (uri.AbsolutePath == "/index.html" || uri.AbsolutePath == "/")
                e.Response = _webView.CoreWebView2.Environment.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(_html)), 200, "OK", "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store");
            else
                e.Response = _webView.CoreWebView2.Environment.CreateWebResourceResponse(new MemoryStream(new byte[0]), 404, "Not Found", "Content-Type: text/plain");
        }

        private static void OpenExternal(string url)
        {
            try
            {
                Uri u;
                if (Uri.TryCreate(url, UriKind.Absolute, out u) && (u.Scheme == "http" || u.Scheme == "https" || u.Scheme == "mailto"))
                    Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true });
            }
            catch { }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            Dictionary<string, object> msg;
            try { msg = _json.DeserializeObject(e.WebMessageAsJson) as Dictionary<string, object>; } catch { return; }
            if (msg == null) return;
            bool hasReply = msg.ContainsKey("id") && msg["id"] != null;
            object rawId = hasReply ? msg["id"] : null;
            string cmd = msg.ContainsKey("cmd") && msg["cmd"] != null ? msg["cmd"].ToString() : "";
            try
            {
                if (cmd == "load") Reply(rawId, BuildVaultPayload(ReadConfiguredVault(), true));
                else if (cmd == "chooseVault") HandleChooseVault(rawId);
                else if (cmd == "writeNote") { WriteNoteFromMessage(msg); Reply(rawId, new Dictionary<string, object> { { "ok", true } }); }
                else if (cmd == "deleteNote") { DeleteNoteFromMessage(msg); Reply(rawId, new Dictionary<string, object> { { "ok", true } }); }
                else if (cmd == "saveGraphs") { SaveGraphsFromMessage(msg); Reply(rawId, new Dictionary<string, object> { { "ok", true } }); }
                else if (cmd == "win")
                {
                    string action = msg.ContainsKey("action") && msg["action"] != null ? msg["action"].ToString() : "";
                    if (action == "min") WindowState = FormWindowState.Minimized;
                    else if (action == "max") ToggleMaximize();
                    else if (action == "close") Close();
                    else if (action == "drag") BeginWindowDrag();
                    else if (action == "state") Reply(rawId, new Dictionary<string, object> { { "maximized", WindowState == FormWindowState.Maximized } });
                }
                else if (cmd == "flushDone")
                {
                    if (_flushRequested) { _flushTimer.Stop(); _closingAfterFlush = true; Close(); }
                }
                else if (cmd == "openExternal" && msg.ContainsKey("url")) OpenExternal(msg["url"] == null ? "" : msg["url"].ToString());
            }
            catch (Exception ex)
            {
                if (hasReply) Reply(rawId, new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } });
            }
        }

        private string ReadConfiguredVault()
        {
            try
            {
                if (!File.Exists(_configPath)) return null;
                var cfg = _json.DeserializeObject(File.ReadAllText(_configPath, Encoding.UTF8)) as Dictionary<string, object>;
                if (cfg == null || !cfg.ContainsKey("vault") || cfg["vault"] == null) return null;
                string v = cfg["vault"].ToString();
                return string.IsNullOrWhiteSpace(v) ? null : v;
            }
            catch { return null; }
        }

        private void SaveConfiguredVault(string vault)
        {
            Directory.CreateDirectory(_appDataDir);
            string tmp = _configPath + ".tmp";
            File.WriteAllText(tmp, _json.Serialize(new Dictionary<string, object> { { "vault", vault } }), new UTF8Encoding(false));
            if (File.Exists(_configPath)) { try { File.Replace(tmp, _configPath, null); } catch { File.Copy(tmp, _configPath, true); File.Delete(tmp); } }
            else File.Move(tmp, _configPath);
        }

        private static string VaultKey(string vault)
        {
            try { return Path.GetFullPath(vault).TrimEnd('\\', '/'); } catch { return (vault ?? "").TrimEnd('\\', '/'); }
        }

        private Dictionary<string, object> ReadAllGraphs()
        {
            try
            {
                if (!File.Exists(_graphsPath)) return new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
                var all = _json.DeserializeObject(File.ReadAllText(_graphsPath, Encoding.UTF8)) as Dictionary<string, object>;
                if (all == null) return new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
                foreach (var key in new List<string>(all.Keys))
                {
                    if (string.Equals(key, VaultKey(key), StringComparison.Ordinal)) continue;
                    if (!all.ContainsKey(VaultKey(key))) all[VaultKey(key)] = all[key];
                }
                return all;
            }
            catch { return new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase); }
        }

        private object ReadVaultGraphs(string vault)
        {
            if (string.IsNullOrEmpty(vault)) return null;
            var all = ReadAllGraphs();
            object data;
            if (all.TryGetValue(VaultKey(vault), out data)) return data;
            return null;
        }

        private void SaveGraphsFromMessage(Dictionary<string, object> msg)
        {
            string vault = ReadConfiguredVault();
            if (string.IsNullOrEmpty(vault) || !Directory.Exists(vault)) throw new Exception("尚未选择笔记库");
            var all = ReadAllGraphs();
            object data = msg.ContainsKey("data") ? msg["data"] : null;
            string key = VaultKey(vault);
            if (data == null) all.Remove(key); else all[key] = data;
            Directory.CreateDirectory(_appDataDir);
            string tmp = _graphsPath + ".tmp";
            File.WriteAllText(tmp, _json.Serialize(all), new UTF8Encoding(false));
            if (File.Exists(_graphsPath)) { try { File.Replace(tmp, _graphsPath, null); } catch { File.Copy(tmp, _graphsPath, true); File.Delete(tmp); } }
            else File.Move(tmp, _graphsPath);
        }

        private void HandleChooseVault(object rawId)
        {
            string current = ReadConfiguredVault();
            using (var dlg = new FolderBrowserDialog())
            {
                dlg.Description = "选择笔记库文件夹（笔记会以 Markdown 文件保存在这里）";
                dlg.ShowNewFolderButton = true;
                                dlg.SelectedPath = (!string.IsNullOrEmpty(current) && Directory.Exists(current)) ? current : Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                if (dlg.ShowDialog(this) != DialogResult.OK)
                {
                    Reply(rawId, new Dictionary<string, object> { { "ok", true }, { "canceled", true } });
                    return;
                }
                string vault = dlg.SelectedPath;
                Directory.CreateDirectory(vault);
                SaveConfiguredVault(vault);
                Reply(rawId, BuildVaultPayload(vault, false));
            }
        }

        private Dictionary<string, object> BuildVaultPayload(string configured, bool includeUnavailable)
        {
            var result = new Dictionary<string, object> { { "ok", true }, { "maximized", WindowState == FormWindowState.Maximized } };
            if (!string.IsNullOrEmpty(configured) && Directory.Exists(configured))
            {
                result["vault"] = configured;
                result["vaultName"] = Path.GetFileName(configured.TrimEnd('\\', '/'));
                result["notes"] = LoadVaultNotes(configured);
                result["graphs"] = ReadVaultGraphs(configured);
            }
            else
            {
                result["vault"] = null;
                result["notes"] = new List<object>();
                result["graphs"] = null;
                if (includeUnavailable && !string.IsNullOrEmpty(configured)) result["unavailable"] = configured;
            }
            return result;
        }

        private List<Dictionary<string, object>> LoadVaultNotes(string vault)
        {
            var notes = new List<Dictionary<string, object>>();
            try
            {
                foreach (string file in Directory.EnumerateFiles(vault, "*.md", System.IO.SearchOption.TopDirectoryOnly))
                {
                    try
                    {
                        string name = Path.GetFileName(file);
                        if (name.StartsWith(".")) continue;
                        string content = File.ReadAllText(file, Encoding.UTF8);
                        if (content.Length > 0 && content[0] == '\uFEFF') content = content.Substring(1);
                        content = content.Replace("\r\n", "\n").Replace('\r', '\n');
                        long updated = new DateTimeOffset(File.GetLastWriteTimeUtc(file)).ToUnixTimeMilliseconds();
                        notes.Add(new Dictionary<string, object>
                        {
                            { "file", name },
                            { "title", Path.GetFileNameWithoutExtension(file) },
                            { "content", content },
                            { "updatedAt", updated }
                        });
                    }
                    catch { }
                }
            }
            catch { }
            notes.Sort((a, b) => Convert.ToInt64(b["updatedAt"]).CompareTo(Convert.ToInt64(a["updatedAt"])));
            return notes;
        }

        private string SafeVaultFile(string vault, string rel)
        {
            if (string.IsNullOrEmpty(rel) || Path.IsPathRooted(rel) || rel != Path.GetFileName(rel)) throw new Exception("无效的笔记文件名");
            if (!string.Equals(Path.GetExtension(rel), ".md", StringComparison.OrdinalIgnoreCase)) throw new Exception("只支持 .md 文件");
            string path = Path.GetFullPath(Path.Combine(vault, rel));
            string root = Path.GetFullPath(vault).TrimEnd('\\') + "\\";
            if (!path.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new Exception("无效的笔记路径");
            return path;
        }

        private void WriteNoteFromMessage(Dictionary<string, object> msg)
        {
            string vault = ReadConfiguredVault();
            if (string.IsNullOrEmpty(vault) || !Directory.Exists(vault)) throw new Exception("尚未选择笔记库");
            var data = msg.ContainsKey("data") ? msg["data"] as Dictionary<string, object> : null;
            var note = data != null && data.ContainsKey("note") ? data["note"] as Dictionary<string, object> : null;
            if (note == null) throw new Exception("缺少笔记内容");
            string file = note.ContainsKey("file") ? Convert.ToString(note["file"]) : "";
            string oldFile = note.ContainsKey("oldFile") && note["oldFile"] != null ? Convert.ToString(note["oldFile"]) : null;
            string content = note.ContainsKey("content") && note["content"] != null ? Convert.ToString(note["content"]) : "";
            content = content.Replace("\r\n", "\n").Replace('\r', '\n');
            Directory.CreateDirectory(vault);
            string newPath = SafeVaultFile(vault, file);
            if (!string.IsNullOrEmpty(oldFile) && oldFile != file)
            {
                string oldPath = SafeVaultFile(vault, oldFile);
                if (File.Exists(oldPath))
                {
                    if (string.Equals(oldPath, newPath, StringComparison.OrdinalIgnoreCase))
                    {
                        string tempMove = newPath + ".renaming.tmp";
                        if (File.Exists(tempMove)) File.Delete(tempMove);
                        File.Move(oldPath, tempMove);
                        File.Move(tempMove, newPath);
                    }
                    else
                    {
                        if (File.Exists(newPath)) throw new Exception("已存在同名笔记：" + file);
                        File.Move(oldPath, newPath);
                    }
                }
            }
            string tmp = newPath + ".tmp";
            File.WriteAllText(tmp, content, new UTF8Encoding(false));
            if (File.Exists(newPath)) { try { File.Replace(tmp, newPath, null); } catch { File.Copy(tmp, newPath, true); File.Delete(tmp); } }
            else File.Move(tmp, newPath);
        }

        private void DeleteNoteFromMessage(Dictionary<string, object> msg)
        {
            string vault = ReadConfiguredVault();
            if (string.IsNullOrEmpty(vault) || !Directory.Exists(vault)) return;
            var data = msg.ContainsKey("data") ? msg["data"] as Dictionary<string, object> : null;
            string file = data != null && data.ContainsKey("file") && data["file"] != null ? Convert.ToString(data["file"]) : "";
            if (string.IsNullOrEmpty(file)) return;
            string path = SafeVaultFile(vault, file);
            if (!File.Exists(path)) return;
            try { FileSystem.DeleteFile(path, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin); }
            catch { if (File.Exists(path)) File.Delete(path); }
        }

        private void Reply(object id, object result)
        {
            if (id == null || _webView.CoreWebView2 == null) return;
            _webView.CoreWebView2.PostWebMessageAsJson(_json.Serialize(new Dictionary<string, object> { { "__reply", id }, { "result", result } }));
        }

        private void PostEvent(string name, Dictionary<string, object> extra = null)
        {
            if (_webView.CoreWebView2 == null) return;
            var envelope = new Dictionary<string, object> { { "__event", name } };
            if (extra != null) foreach (var kv in extra) envelope[kv.Key] = kv.Value;
            _webView.CoreWebView2.PostWebMessageAsJson(_json.Serialize(envelope));
        }

        private void OnFormClosingHandler(object sender, FormClosingEventArgs e)
        {
            if (_closingAfterFlush) return;
            e.Cancel = true;
            if (_flushRequested) return;
            _flushRequested = true;
            PostEvent("flush");
            _flushTimer.Start();
        }

        private void OnWindowStateChanged()
        {
            Padding = WindowState == FormWindowState.Maximized ? new Padding(0) : new Padding(5);
            if (WindowState == FormWindowState.Normal) _normalSize = Size;
            PostEvent("winState", new Dictionary<string, object> { ["maximized"] = WindowState == FormWindowState.Maximized });
        }

        private void ToggleMaximize()
        {
            if (WindowState == FormWindowState.Maximized) { WindowState = FormWindowState.Normal; Size = _normalSize; }
            else { MaximizedBounds = Screen.FromHandle(Handle).WorkingArea; _normalSize = Size; WindowState = FormWindowState.Maximized; }
            OnWindowStateChanged();
        }

        private void BeginWindowDrag()
        {
            if (WindowState == FormWindowState.Maximized)
            {
                Point cursor = Cursor.Position;
                Rectangle wa = Screen.FromPoint(cursor).WorkingArea;
                double ratio = wa.Width > 0 ? (double)(cursor.X - wa.Left) / wa.Width : 0.5;
                WindowState = FormWindowState.Normal;
                Size = _normalSize;
                int x = (int)(cursor.X - ratio * Width), y = Math.Max(wa.Top, cursor.Y - 22);
                Location = new Point(Math.Min(Math.Max(x, wa.Left), wa.Right - Width), y);
            }
            ReleaseCapture();
            SendMessage(Handle, WM_NCLBUTTONDOWN, HTCAPTION, 0);
        }
    }
}