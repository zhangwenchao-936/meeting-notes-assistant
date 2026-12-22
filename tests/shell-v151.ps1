param([int]$AppId,[ValidateSet('icons','restore','hide','exit','collapseMini')][string]$Action,[string]$Folder)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,System.Drawing,System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class ShellTest {
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,int x,int y,uint data,UIntPtr extra);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,int msg,IntPtr w,IntPtr l);
}
'@
[void][ShellTest]::SetThreadDpiAwarenessContext([intptr](-4))
$root=[Windows.Automation.AutomationElement]::RootElement
$trueFilter=[Windows.Automation.Condition]::TrueCondition
$scope=[Windows.Automation.TreeScope]
function Find-Shell($pattern){
    $surfaces=$root.FindAll($scope::Children,$trueFilter)|Where-Object {$_.Current.ClassName -in 'Shell_TrayWnd','TopLevelWindowForOverflowXamlIsland','NotifyIconOverflowWindow'}
    foreach($window in $surfaces){
        $item=$window.FindAll($scope::Descendants,$trueFilter)|Where-Object {$_.Current.Name -match $pattern -and !$_.Current.IsOffscreen}|Select-Object -First 1
        if($item){return $item}
    }
}
function Screenshot-Item($item,$name){
    $r=$item.Current.BoundingRectangle
    $bitmap=[Drawing.Bitmap]::new([int]$r.Width,[int]$r.Height)
    $g=[Drawing.Graphics]::FromImage($bitmap)
    try{$g.CopyFromScreen([int]$r.Left,[int]$r.Top,0,0,$bitmap.Size);$bitmap.Save((Join-Path $Folder $name),[Drawing.Imaging.ImageFormat]::Png)}
    finally{$g.Dispose();$bitmap.Dispose()}
}
$expanded=$false
$cursor=[Windows.Forms.Cursor]::Position
try{
    if($Action -eq 'collapseMini'){
        $bar=$root.FindAll($scope::Children,$trueFilter)|Where-Object {$_.Current.ProcessId -eq $AppId -and $_.Current.Name -eq '会记 · 录音状态'}
        if(!$bar){throw 'Recording bar missing'}
        $button=$bar.FindFirst($scope::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'收入托盘'))
        if(!$button.Current.NativeWindowHandle){throw 'Minibar hide button missing'}
        [void][ShellTest]::PostMessage([intptr]$button.Current.NativeWindowHandle,245,[intptr]0,[intptr]0)
        Start-Sleep -Milliseconds 200
        $visible=$root.FindAll($scope::Children,$trueFilter)|Where-Object {$_.Current.ProcessId -eq $AppId -and $_.Current.Name -like '会记 · *' -and !$_.Current.IsOffscreen}
        if($visible){throw 'A work window remains visible after collapsing to tray'}
        return
    }
    if($Action -eq 'icons'){
        $task=Find-Shell '^会记\s*-\s*1 个运行窗口'
        if(!$task){throw 'Running taskbar button missing'}
        Screenshot-Item $task 'taskbar.png'
    }
    $icon=Find-Shell '^会记( · (录音中|已暂停))?$'
    if(!$icon){
        $arrow=Find-Shell '显示隐藏的图标|Show hidden icons'
        if(!$arrow){throw 'System tray expander missing'}
        $arrow.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        $expanded=$true
        for($i=0;$i -lt 18 -and !$icon;$i++){Start-Sleep -Milliseconds 100;$icon=Find-Shell '^会记( · (录音中|已暂停))?$'}
    }
    if(!$icon){throw 'Meeting notification icon missing'}
    if($Action -eq 'icons'){Screenshot-Item $icon 'tray.png';return}
    $r=$icon.Current.BoundingRectangle
    [Windows.Forms.Cursor]::Position=[Drawing.Point]::new([int]($r.Left+$r.Width/2),[int]($r.Top+$r.Height/2))
    [ShellTest]::mouse_event(8,0,0,0,[uintptr]::Zero)
    [ShellTest]::mouse_event(16,0,0,0,[uintptr]::Zero)
    $label=@{exit='退出会记';restore='恢复会记';hide='收入托盘'}[$Action]
    $filter=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$label)
    for($i=0;$i -lt 20 -and !$choice;$i++){
        Start-Sleep -Milliseconds 100
        foreach($w in $root.FindAll($scope::Children,$trueFilter)){
            if($w.Current.ProcessId -eq $AppId){$choice=$w.FindFirst($scope::Descendants,$filter);if($choice){break}}
        }
    }
    if($choice){
        $choice.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }else{
        # This WinForms popup exposes no accessible children on some Windows builds.
        $menu=$root.FindAll($scope::Children,$trueFilter)|Where-Object {$_.Current.ProcessId -eq $AppId -and $_.Current.ClassName -like 'WindowsForms10.Window.20808*'}|Select-Object -First 1
        if(!$menu){throw "Tray menu unavailable: $label"}
        $bounds=$menu.Current.BoundingRectangle
        $y=[int]($bounds.Height*@{restore=0.125;hide=0.375;exit=0.875}[$Action])
        $point=[intptr](($y -shl 16) -bor [int]($bounds.Width/2))
        $hw=[intptr]$menu.Current.NativeWindowHandle
        [void][ShellTest]::PostMessage($hw,513,[intptr]1,$point)
        [void][ShellTest]::PostMessage($hw,514,[intptr]0,$point)
    }
    Write-Output "Invoked $label"
}finally{
    if($expanded -and (Find-Shell '^会记( · (录音中|已暂停))?$')){
        $close=Find-Shell '隐藏图标菜单|Hide hidden icons|收起隐藏的图标'
        if($close){$close.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()}
    }
    [Windows.Forms.Cursor]::Position=$cursor
}
