using System;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

public sealed class DesktopWindow : Form {
    readonly string runtime, data;
    readonly WebView2 view = new WebView2();
    readonly NotifyIcon tray = new NotifyIcon();
    readonly RecordingBar bar = new RecordingBar();
    long started;
    readonly Label loading = new Label();
    readonly EventWaitHandle wake;
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    Process child;
    string origin, session, activity = "idle";
    bool closing, finished;
    DesktopWindow(string runtime, string data, EventWaitHandle wake) {
        this.runtime = runtime; this.data = data; this.wake = wake;
        Text = "会记"; Size = new Size(1160, 820); MinimumSize = new Size(580, 430);
        StartPosition = FormStartPosition.CenterScreen;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        view.Dock = DockStyle.Fill;
        loading.Dock = DockStyle.Fill; loading.TextAlign = ContentAlignment.MiddleCenter;
        loading.Text = "正在打开会议记录…";
        Controls.Add(view); Controls.Add(loading);
        var actions = new ContextMenuStrip();
        actions.Items.Add("恢复会记", null, delegate { RestoreMain(); });
        actions.Items.Add("收入托盘", null, delegate { bar.Hide(); Hide(); });
        actions.Items.Add("停止并保存", null, delegate { ClickPage("stop"); });
        actions.Items.Add("退出会记", null, delegate { Close(); });
        tray.Icon = Icon; bar.Icon = Icon; tray.Text = "会记"; tray.ContextMenuStrip = actions; tray.Visible = true;
        tray.DoubleClick += delegate { RestoreMain(); };
        bar.RestoreButton.Click += delegate { RestoreMain(); };
        bar.TrayButton.Click += delegate { bar.Hide(); };
        bar.StopButton.Click += delegate { ClickPage("stop"); };
        bar.PauseButton.Click += delegate { ClickPage("pause"); };
        bar.FormClosing += (s,e)=>{if(!finished){e.Cancel=true;RestoreMain();}};
        timer.Interval=250;
        timer.Tick += delegate {
            if(wake.WaitOne(0))RestoreMain();
            if(bar.Visible)bar.UpdateStatus(activity=="paused",(int)Math.Max(0,(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-started)/1000));
        };
        timer.Start();
        Shown += async delegate {
            try {
                CoreWebView2Environment.SetLoaderDllFolderPath(runtime);
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(data,"desktop-webview"),null);
                await view.EnsureCoreWebView2Async(env);
                var web = view.CoreWebView2;
                web.Settings.AreDevToolsEnabled=false; web.Settings.AreDefaultContextMenusEnabled=false;
                web.NewWindowRequested += (s,e)=>{e.Handled=true;};
                web.NavigationStarting += (s,e)=>{if(!IsLocal(e.Uri))e.Cancel=true;};
                web.WebMessageReceived += (s,e)=>{
                    if(!IsLocal(e.Source))return;
                    string message=e.TryGetWebMessageAsString();
                    if(message.StartsWith("cert:")){ExportCertificate(message.Substring(5));return;}
                    if(message.StartsWith("choose-folder:")){ChooseFolder(message.Substring("choose-folder:".Length));return;}
                    if(message.StartsWith("open-folder:")){OpenFolder(message.Substring("open-folder:".Length));return;}
                    if(Regex.IsMatch(message,@"^/api/word/(sample|[0-9a-f-]{36})\?transcript=[01]$")){
                        BeginInvoke((Action)(async delegate { await ExportWord(message); }));return;
                    }
                    if(message=="mini"){if(activity!="idle"){Hide();bar.Show();}return;}
                    if(message!="idle"){
                        var parts=message.Split(':');
                        if(parts.Length!=2 || (parts[0]!="recording" && parts[0]!="paused") || !long.TryParse(parts[1],out started))return;
                        message=parts[0];
                    }
                    bool stopped=activity!="idle" && message=="idle";
                    if(activity=="idle" && message!="idle" && (!Visible || WindowState==FormWindowState.Minimized))bar.Show();
                    activity=message;
                    tray.Text=activity=="idle"?"会记":activity=="paused"?"会记 · 已暂停":"会记 · 录音中";
                    if(stopped && (bar.Visible || !Visible))RestoreMain();
                };
                web.DownloadStarting += (s,e)=>{e.Cancel=true;};
                await StartBackend();
            } catch { StartupFailed(); }
        };
    }
    bool IsLocal(string url) {
        Uri uri; return Uri.TryCreate(url, UriKind.Absolute,out uri) && uri.GetLeftPart(UriPartial.Authority)==origin;
    }
    string NetworkQuery() {
        var available=NetworkInterface.GetAllNetworkInterfaces()
            .Where(a=>a.OperationalStatus==OperationalStatus.Up)
            .OrderByDescending(a=>a.NetworkInterfaceType==NetworkInterfaceType.Wireless80211 ||
                (a.NetworkInterfaceType==NetworkInterfaceType.Ethernet && !Regex.IsMatch(a.Name+" "+a.Description,"vpn|virtual|tunnel|hyper-v|wintun",RegexOptions.IgnoreCase)))
            .ThenByDescending(a=>a.GetIPProperties().GatewayAddresses.Count>0);
        string result="";
        foreach(var nic in available) foreach(var address in nic.GetIPProperties().UnicastAddresses) {
            if (address.Address.AddressFamily!=AddressFamily.InterNetwork)continue;
            var b=address.Address.GetAddressBytes();
            if(b[0]==10 || b[0]==192 && b[1]==168 || b[0]==172 && b[1]>=16 && b[1]<=31)
                result+="&nic="+Uri.EscapeDataString(address.Address+" "+nic.Name);
        }
        return result;
    }
    void ExportCertificate(string address) {
        IPAddress ip;
        if(!IPAddress.TryParse(address,out ip) || ip.AddressFamily!=AddressFamily.InterNetwork)return;
        var cert=Path.Combine(data,"tls-"+ip,"Pairing-CA.cer");
        if(!File.Exists(cert))return;
        BeginInvoke((Action)delegate{
            using(var save=new SaveFileDialog{FileName="Pairing-CA.cer",Filter="公开证书 (*.cer)|*.cer"}){
                if(save.ShowDialog(this)==DialogResult.OK)try{File.Copy(cert,save.FileName,true);}catch{MessageBox.Show(this,"证书保存失败，请换一个位置。","会记");}
            }
        });
    }
    void ChooseFolder(string kind) {
        BeginInvoke((Action)delegate {
            using(var dialog=new FolderBrowserDialog { Description=kind=="recording"?"选择录音保存目录":"选择文稿保存目录", ShowNewFolderButton=true }) {
                if(dialog.ShowDialog(this)==DialogResult.OK && Directory.Exists(dialog.SelectedPath))
                    view.CoreWebView2.PostWebMessageAsString("folder-result:"+kind+":"+dialog.SelectedPath);
            }
        });
    }
    void OpenFolder(string fileOrDirectory) {
        try {
            string target=File.Exists(fileOrDirectory)?fileOrDirectory:Directory.Exists(fileOrDirectory)?fileOrDirectory:null;
            if(target==null)return;
            Process.Start(new ProcessStartInfo("explorer.exe",File.Exists(target)?"/select,\""+target+"\"":"\""+target+"\""){UseShellExecute=true});
        } catch { }
    }
    async Task ExportWord(string route) {
        byte[] bytes; string preferred="";
        try {
            var request=(HttpWebRequest)WebRequest.Create(origin+route);
            request.Proxy=null;request.AllowAutoRedirect=false;request.CookieContainer=new CookieContainer();
            request.CookieContainer.Add(new Uri(origin),new Cookie("host",session,"/"));
            using(var response=await request.GetResponseAsync()) {
                preferred=Uri.UnescapeDataString(response.Headers["X-Document-Directory"]??"");
                using(var stream=response.GetResponseStream())
                using(var buffer=new MemoryStream()) { await stream.CopyToAsync(buffer); bytes=buffer.ToArray(); }
            }
        } catch { MessageBox.Show(this,"Word 导出失败，请检查服务和保存目录后重试。","会记");return; }
        using(var save=new SaveFileDialog{Filter="Word 文档 (*.docx)|*.docx",DefaultExt="docx",FileName="会议纪要.docx",InitialDirectory=Directory.Exists(preferred)?preferred:""}) {
            if(save.ShowDialog(this)!=DialogResult.OK)return;
            string temp=Path.Combine(Path.GetDirectoryName(save.FileName),Guid.NewGuid().ToString("N")+".tmp");
            try {
                using(var output=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))output.Write(bytes,0,bytes.Length);
                if(File.Exists(save.FileName))File.Replace(temp,save.FileName,null);else File.Move(temp,save.FileName);
                view.CoreWebView2.PostWebMessageAsString("exported:"+save.FileName);
                OpenFolder(save.FileName);
            } catch { MessageBox.Show(this,"Word 导出失败，请检查保存位置后重试。","会记"); }
            finally { if(File.Exists(temp))File.Delete(temp); }
        }
    }
    void RestoreMain() { bar.Hide();Show();WindowState=FormWindowState.Normal;Activate(); }
    void ClickPage(string id) { if(!closing && view.CoreWebView2!=null)view.CoreWebView2.ExecuteScriptAsync("document.getElementById('"+id+"').click()"); }
    void StartupFailed() {
        if(closing)return;
        MessageBox.Show(this,"无法打开主机。请确认旧版启动窗口已退出、资料目录可写、Edge WebView2 可用；启用手机连接时请检查本机地址和端口。","会记");
        Close();
    }
    async Task StartBackend() {
        if(closing)return;
        var info=new ProcessStartInfo(Path.Combine(runtime,@"runtime\node.exe"),"server.mjs --desktop");
        info.WorkingDirectory=runtime;info.UseShellExecute=false;info.CreateNoWindow=true;
        info.RedirectStandardInput=true;info.RedirectStandardOutput=true;info.RedirectStandardError=true;
        info.EnvironmentVariables["MINUTES_DATA"]=data;info.EnvironmentVariables["MINUTES_LAN"]="";
        var p=Process.Start(info);child=p;p.BeginErrorReadLine();
        var bytes=new byte[32];using(var rng=RandomNumberGenerator.Create())rng.GetBytes(bytes);
        session=BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant();
        p.StandardInput.WriteLine(session);
        var ready=p.StandardOutput.ReadLineAsync();
        if(await Task.WhenAny(ready,Task.Delay(20000))!=ready)throw new IOException();
        var address=await ready;Uri uri;
        if(!Uri.TryCreate(address,UriKind.Absolute,out uri) || uri.Scheme!="http" || uri.Host!="127.0.0.1")throw new IOException();
        if(closing)return;
        origin=uri.GetLeftPart(UriPartial.Authority);
        var cookies=view.CoreWebView2.CookieManager;
        var cookie=cookies.CreateCookie("host",session,uri.Host,"/");
        cookie.IsHttpOnly=true;cookie.IsSecure=false;cookie.SameSite=CoreWebView2CookieSameSiteKind.Strict;
        cookies.AddOrUpdateCookie(cookie);view.CoreWebView2.Navigate(origin+"/?"+NetworkQuery().TrimStart('&'));
        loading.Hide();
        p.EnableRaisingEvents=true;
        p.Exited+=delegate { if(!IsDisposed && IsHandleCreated)BeginInvoke((Action)delegate{if(child==p && !closing)StartupFailed();}); };
    }
    async Task StopBackend() {
        var p=child;child=null;if(p==null)return;
        try { if(!p.HasExited){p.StandardInput.WriteLine("exit");p.StandardInput.Close();} } catch(IOException){}
        await Task.Run(()=>p.WaitForExit());p.Dispose();
    }
    protected override async void OnFormClosing(FormClosingEventArgs e) {
        if(finished){base.OnFormClosing(e);return;}
        e.Cancel=true;if(closing)return;
        closing=true;timer.Stop();Text="会记 · 正在保存并退出";Enabled=false;
        await StopBackend();finished=true;tray.Visible=false;tray.Dispose();bar.Dispose();view.Dispose();
        BeginInvoke((Action)Close);
    }
    public static void Run(string runtime,string data,EventWaitHandle wake) {
        using(var window=new DesktopWindow(runtime,data,wake))Application.Run(window);
    }
}
