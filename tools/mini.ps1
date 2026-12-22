$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class MinutesWindow {
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int mode);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w);
}
'@
$cfg=[Console]::ReadLine() | ConvertFrom-Json
$edge=$null
foreach($p in (Get-CimInstance Win32_Process -Filter "Name='msedge.exe'")){
    if($p.CommandLine -and $p.CommandLine.Contains($cfg.profile)){
        $proc=Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
        if($proc.MainWindowHandle -and $proc.MainWindowHandle -ne [IntPtr]::Zero){$edge=$proc.MainWindowHandle;break}
    }
}
if(!$edge){throw 'Dedicated meeting window unavailable'}
$session=[Microsoft.PowerShell.Commands.WebRequestSession]::new()
$session.Cookies.Add([uri]$cfg.host,[Net.Cookie]::new('host',$cfg.cookie,'/'))
function Api($route,$data){
    $params=@{Uri=($cfg.host+'/api/'+$route);WebSession=$session;TimeoutSec=3}
    if($null -ne $data){$params.Method='Post';$params.ContentType='application/json';$params.Body=($data|ConvertTo-Json -Compress);$params.Headers=@{Origin=$cfg.host}}
    Invoke-RestMethod @params
}
Add-Type -Path (Join-Path $PSScriptRoot '..\desktop\RecordingBar.cs') -ReferencedAssemblies System.Windows.Forms,System.Drawing
$form=New-Object RecordingBar
$form.Text='会记'
$form.RestoreButton.add_Click({$form.Close()})
$form.PauseButton.add_Click({try{Api 'pause' @{paused= !$script:paused}|Out-Null}catch{$form.Close()}})
$form.StopButton.add_Click({try{Api 'stop' @{}|Out-Null}finally{$form.Close()}})
$tray=New-Object Windows.Forms.NotifyIcon
$tray.Icon=[Drawing.SystemIcons]::Information
$tray.Text='会记';$tray.Visible=$false
$form.TrayButton.add_Click({$tray.Visible=$true;$form.Hide()})
$menu=[Windows.Forms.ContextMenuStrip]::new()
[void]$menu.Items.Add('恢复主窗口',$null,{$form.Close()})
[void]$menu.Items.Add('立即停止并保存',$null,{try{Api 'stop' @{}|Out-Null}finally{$form.Close()}})
$tray.ContextMenuStrip=$menu;$tray.add_DoubleClick({$form.Close()})
$timer=[Windows.Forms.Timer]::new();$timer.Interval=900
$timer.add_Tick({
    try{
        $active=(Api 'state' $null).active
        if(!$active){$form.Close();return}
        $script:paused=$active.paused
        $label=if($active.paused){'已暂停'}else{'录音中'}
        $seconds=[int](([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$active.started)/1000)
        $form.UpdateStatus([bool]$script:paused,$seconds)
        $tray.Text="会记 · $label"
    }catch{$form.Close()}
})
try{
    [void][MinutesWindow]::ShowWindow($edge,0)
    $timer.Start()
    [Windows.Forms.Application]::Run($form)
}finally{
    $timer.Stop();$tray.Visible=$false;$tray.Dispose()
    [void][MinutesWindow]::ShowWindow($edge,9)
    [void][MinutesWindow]::SetForegroundWindow($edge)
}
