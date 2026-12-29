// Installs Scalpel for this Windows user: unpacks it, adds shortcuts, opens it. No administrator rights needed.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

static class Setup {
    [STAThread] static void Main() {
        Application.EnableVisualStyles();
        string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Scalpel"), exe = Path.Combine(folder, "Scalpel.exe");
        if (MessageBox.Show("Install Scalpel for this user?\n\nIt goes in:\n" + folder, "Scalpel Setup", MessageBoxButtons.OKCancel) != DialogResult.OK) return;
        try {
            while (true) using (var one = new Mutex(false, "Local\\ScalpelApp")) {
                bool free; try { free = one.WaitOne(0); } catch (AbandonedMutexException) { free = true; }
                if (free) { one.ReleaseMutex(); break; }
                if (MessageBox.Show("Close Scalpel first, then press OK.", "Scalpel Setup", MessageBoxButtons.OKCancel) != DialogResult.OK) return;
            }
            string root = Path.GetFullPath(folder) + Path.DirectorySeparatorChar;
            using (var data = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.zip"))
            using (var zip = new ZipArchive(data, ZipArchiveMode.Read))
                foreach (var e in zip.Entries) {
                    string to = Path.GetFullPath(Path.Combine(folder, e.FullName)); if (!to.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new IOException("Bad file name: " + e.FullName);
                    if (e.Name.Length == 0) continue;
                    Directory.CreateDirectory(Path.GetDirectoryName(to)); if (File.Exists(to)) File.Delete(to);
                    using (var from = e.Open()) using (var file = File.Create(to)) from.CopyTo(file);
                }
            foreach (var place in new[] { Environment.SpecialFolder.Programs, Environment.SpecialFolder.DesktopDirectory }) try { Shortcut(Path.Combine(Environment.GetFolderPath(place), "Scalpel.lnk"), exe, folder); } catch (Exception) { } // the app works without them
            Process.Start(new ProcessStartInfo(exe) { WorkingDirectory = folder, UseShellExecute = true });
        } catch (Exception e) { MessageBox.Show("Scalpel was not installed.\n\n" + e.Message, "Scalpel Setup", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }
    static void Shortcut(string file, string exe, string folder) {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell")); dynamic link = shell.CreateShortcut(file);
        link.TargetPath = exe; link.WorkingDirectory = folder; link.Save();
    }
}
