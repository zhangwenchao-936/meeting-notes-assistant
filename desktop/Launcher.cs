using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("AI 智能会议记录助手")]
[assembly: AssemblyDescription("AI 智能会议记录助手")]
[assembly: AssemblyProduct("会记")]
[assembly: AssemblyCompany("Quinn")]
[assembly: AssemblyCopyright("© 2026 Quinn")]
[assembly: AssemblyMetadata("Author", "Quinn")]
[assembly: AssemblyVersion("1.9.0.0")]
internal static class Launcher {
    internal static string Hash(byte[] bytes) {
        return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
    }
    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try {
            string data = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".private");
            var acl = new DirectorySecurity();
            var sid = WindowsIdentity.GetCurrent().User;
            acl.SetAccessRuleProtection(true, false);
            acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            var directory = Directory.CreateDirectory(data, acl);
            if ((directory.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException();
            directory.SetAccessControl(acl);
            string id;
            using (var sha = SHA256.Create()) id = Hash(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(data.ToUpperInvariant())));
            bool first;
            using (var mutex = new Mutex(true, @"Local\HuiJi-" + id, out first))
            using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\HuiJi-Open-" + id)) {
                if (!first) { wake.Set(); return; }
                using (var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip")) {
                    string digest;
                    using (var sha = SHA256.Create()) digest = Hash(sha.ComputeHash(payload));
                    string runtime = Path.Combine(data, "app-" + digest.Substring(0, 16));
                    if (!Directory.Exists(runtime)) {
                        var stage = Directory.CreateDirectory(Path.Combine(data, "install-" + Guid.NewGuid().ToString("N")));
                        payload.Position = 0;
                        using (var zip = new ZipArchive(payload, ZipArchiveMode.Read, true)) {
                            foreach (var entry in zip.Entries) {
                                var path = Path.GetFullPath(Path.Combine(stage.FullName, entry.FullName));
                                if (!path.StartsWith(stage.FullName + "\\", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
                                Directory.CreateDirectory(Path.GetDirectoryName(path));
                                entry.ExtractToFile(path);
                            }
                        }
                        Directory.Move(stage.FullName, runtime);
                    }
                    var ui = Assembly.LoadFrom(Path.Combine(runtime, "Meeting.Desktop.dll")).GetType("DesktopWindow");
                    ui.GetMethod("Run").Invoke(null, new object[]{runtime, data, wake});
                }
            }
        } catch {
            MessageBox.Show("会记无法启动。请将 EXE 放入本人可写的本地文件夹，并确认 Microsoft Edge WebView2 Runtime 已安装。原会议资料保存在 .private 中。", "会记", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
