// Scalpel for Windows: a window around the page that app\serve.py serves. It runs that server while it is open and puts downloaded updates in place.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program {
    public const string Url = "http://127.0.0.1:47815/";
    static readonly string Here = AppDomain.CurrentDomain.BaseDirectory, Update = Path.Combine(Here, "update");
    static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Scalpel");
    static readonly List<Form> windows = new List<Form>();
    static Process server; static readonly System.Text.StringBuilder said = new System.Text.StringBuilder(); // what the server printed, shown when it stops
    static CoreWebView2Environment web; static bool restart;

    [STAThread] static void Main() {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext()); // so code after an await stays on this thread: WebView2 fails with RPC_E_CHANGED_MODE on any other
        using (var one = new Mutex(false, "Local\\ScalpelApp")) {
            bool first; try { first = one.WaitOne(5000); } catch (AbandonedMutexException) { first = true; } // 5 s: a restart may still be closing
            if (!first) { MessageBox.Show("Scalpel is already open.", "Scalpel"); return; }
            CleanUp();
            if (ApplyUpdate()) restart = true;
            else {
                try { StartServer(); Application.Run(new Context()); }
                catch (Exception e) { MessageBox.Show("Scalpel could not start.\n\n" + e, "Scalpel", MessageBoxButtons.OK, MessageBoxIcon.Error); }
                StopServer(); ApplyUpdate();
            }
            one.ReleaseMutex();
        }
        if (restart) Process.Start(Application.ExecutablePath);
    }

    class Context : ApplicationContext {
        public Context() { Open(); }
        async void Open() {
            try {
                await Task.Yield(); // lets the message loop start first, or closing after an early error would hang
                await WaitForServer();
                try { web = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Data, "WebView2")); }
                catch (WebView2RuntimeNotFoundException) {
                    Process.Start(Url);
                    MessageBox.Show("Scalpel is open in your web browser, because Microsoft's WebView2 is missing on this PC.\n\nInstall \"WebView2 Runtime\" from Microsoft to give Scalpel its own window.\n\nPress OK to close Scalpel.", "Scalpel"); ExitThread(); return;
                }
                await Show(Url);
            } catch (Exception e) { MessageBox.Show("Scalpel could not open its window.\n\n" + e, "Scalpel", MessageBoxButtons.OK, MessageBoxIcon.Error); ExitThread(); }
        }
        async Task<CoreWebView2> Show(string url) {
            var form = new Form { Text = "Scalpel", Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), ClientSize = new Size(1240, 780), MinimumSize = new Size(860, 560), StartPosition = FormStartPosition.WindowsDefaultLocation };
            var view = new WebView2 { Dock = DockStyle.Fill }; form.Controls.Add(view); windows.Add(form);
            form.FormClosed += (s, e) => { windows.Remove(form); if (windows.Count == 0) ExitThread(); };
            form.Show(); await view.EnsureCoreWebView2Async(web); var core = view.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false; core.Settings.IsZoomControlEnabled = false;
            core.DocumentTitleChanged += (s, e) => form.Text = core.DocumentTitle.Length > 0 ? core.DocumentTitle : "Scalpel";
            core.NavigationStarting += (s, e) => { if (!e.Uri.StartsWith(Url)) e.Cancel = true; };
            core.WebMessageReceived += (s, e) => { if (e.Source.StartsWith(Url) && e.TryGetWebMessageAsString() == "restart") { restart = true; foreach (var w in windows.ToArray()) w.Close(); } };
            core.NewWindowRequested += async (s, e) => {
                if (!e.Uri.StartsWith(Url)) { e.Handled = true; return; }
                var wait = e.GetDeferral(); try { e.NewWindow = await Show(null); e.Handled = true; } finally { wait.Complete(); }
            };
            if (url != null) core.Navigate(url);
            view.Focus(); return core;
        }
    }

    static void StartServer() {
        if (PortTaken()) throw new Exception("Another program already uses Scalpel's address (port 47815). Close it, or restart the PC, and try again.");
        string app = Path.Combine(Here, "app"), python = Path.Combine(app, "python", "python.exe");
        if (!File.Exists(python)) throw new Exception("Some files are missing. If you opened Scalpel inside a zip file, unpack the whole zip first.");
        server = Process.Start(new ProcessStartInfo(python, "-X utf8 \"" + Path.Combine(app, "serve.py") + "\" --window") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardError = true, WorkingDirectory = app }); // the server stops when this pipe closes, even after a crash
        server.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (said) { said.AppendLine(e.Data); if (said.Length > 4000) said.Remove(0, said.Length - 4000); } }; server.BeginErrorReadLine();
    }
    static void StopServer() {
        if (server == null) return;
        try { server.StandardInput.Close(); if (!server.WaitForExit(3000)) { server.Kill(); server.WaitForExit(3000); } } catch (InvalidOperationException) { } catch (IOException) { }
    }
    static bool PortTaken() { try { using (var c = new TcpClient()) { c.Connect(IPAddress.Loopback, 47815); return true; } } catch (SocketException) { return false; } }
    static async Task WaitForServer() {
        for (int i = 0; i < 150; i++) {
            if (server.HasExited) { server.WaitForExit(); lock (said) throw new Exception("Its server stopped at once (code " + server.ExitCode + ").\n\n" + said); }
            if (await Task.Run(() => PortTaken())) return;
            await Task.Delay(200);
        }
        throw new Exception("Its server did not answer.");
    }

    // Moves update\* over the app. Files in use can still be renamed, so the old ones step aside first and come back if anything fails.
    static bool ApplyUpdate() {
        if (!File.Exists(Path.Combine(Update, "Scalpel.exe"))) return false;
        var done = new List<string[]>(); string old = ".old-" + DateTime.UtcNow.Ticks;
        try {
            foreach (var from in Directory.GetFiles(Update, "*", SearchOption.AllDirectories)) {
                string to = Path.Combine(Here, from.Substring(Update.Length + 1)); Directory.CreateDirectory(Path.GetDirectoryName(to));
                bool had = File.Exists(to); if (had) File.Move(to, to + old);
                done.Add(new[] { from, to, had ? to + old : null }); File.Move(from, to);
            }
            Directory.Delete(Update, true); return true;
        } catch (Exception e) {
            done.Reverse();
            foreach (var d in done) try { if (File.Exists(d[1])) File.Move(d[1], d[0]); if (d[2] != null) File.Move(d[2], d[1]); } catch (Exception) { }
            MessageBox.Show("The update could not be installed, so you still have the version from before. Scalpel tries again later.\n\n" + e.Message, "Scalpel");
            try { Directory.Move(Update, Update + old); Directory.Delete(Update + old, true); } catch (Exception) { }
            return false;
        }
    }
    static void CleanUp() {
        foreach (var f in Directory.GetFiles(Here, "*.old-*", SearchOption.AllDirectories)) try { File.Delete(f); } catch (Exception) { } // still in use: next time
    }
}
