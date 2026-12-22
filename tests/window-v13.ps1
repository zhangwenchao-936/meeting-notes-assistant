param([int]$AppId,[string]$Title,[ValidateSet('menu','close','move','capture','handle','single','saveWord')]$Action,[string]$Value)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class QAWindow {
 [StructLayout(LayoutKind.Sequential)] public struct Rect {public int left,top,right,bottom;}
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w,out Rect rect);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w,int mode);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr w,int m,IntPtr a,IntPtr b);
 [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr w,int x,int y,int width,int height,bool redraw);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr w,IntPtr dc,uint flags);
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr wp, string text);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent,IntPtr after,string cls,string caption);
 [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr parent,int id);
}
'@
[void][QAWindow]::SetProcessDPIAware()
$root=[Windows.Automation.AutomationElement]::RootElement
$scope=[Windows.Automation.TreeScope]
$windows=@($root.FindAll($scope::Children,[Windows.Automation.Condition]::TrueCondition)|Where-Object {$_.Current.ProcessId -eq $AppId -and $_.Current.Name -eq $Title})
if($windows.Count -ne 1){throw "Expected one $Title window, found $($windows.Count)"}
$window=$windows[0];$handle=[intptr]$window.Current.NativeWindowHandle;$rect=$window.Current.BoundingRectangle
switch($Action){
    'saveWord' {
        $dialogFilter=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty,'#32770')
        $until=(Get-Date).AddSeconds(12)
        do {
            $dialog=$window.FindFirst($scope::Descendants,$dialogFilter)
            if(!$dialog){$dialog=$root.FindAll($scope::Children,$dialogFilter)|Where-Object {$_.Current.ProcessId -eq $AppId}|Select-Object -First 1}
            if(!$dialog){Start-Sleep -Milliseconds 150}
        } until($dialog -or (Get-Date) -gt $until)
        if(!$dialog){throw 'Save dialog unavailable'}
        $dw=[intptr]$dialog.Current.NativeWindowHandle
        $combo=[QAWindow]::GetDlgItem($dw,1148)
        $inner=[QAWindow]::FindWindowEx($combo,[intptr]::Zero,'ComboBox',$null)
        $edit=if($inner -ne [intptr]::Zero){[QAWindow]::FindWindowEx($inner,[intptr]::Zero,'Edit',$null)}else{[QAWindow]::GetDlgItem($dw,1152)}
        if($edit -eq [intptr]::Zero){
            $edits=$dialog.FindAll($scope::Descendants,[Windows.Automation.Condition]::TrueCondition)|Where-Object {$_.Current.ClassName -eq 'Edit'}
            $edit=($edits|Where-Object {$_.Current.Name -match '文件名|File name' -or $_.Current.AutomationId -in '1001','1152'}|Select-Object -First 1).Current.NativeWindowHandle
        }
        if(!$edit){throw "File input missing ($($dialog.Current.Name), $($edits|ForEach-Object {$_.Current.AutomationId}))"}
        [void][QAWindow]::SendMessage($edit,12,[intptr]::Zero,$Value)
        [void][QAWindow]::PostMessage($dw,273,[intptr]1,[QAWindow]::GetDlgItem($dw,1))
    }
    'single' {
        $visible=@($root.FindAll($scope::Children,[Windows.Automation.Condition]::TrueCondition)|Where-Object {$_.Current.ProcessId -eq $AppId -and !$_.Current.IsOffscreen})
        if($visible.Count -ne 1){throw "Visible window count $($visible.Count)"}
        $handle.ToInt64()
    }
    'handle' {$handle.ToInt64()}
    'menu' {
        [void][QAWindow]::ShowWindow($handle,9)
        $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$Value)
        for($i=0;$i -lt 20;$i++){$item=$window.FindFirst($scope::Descendants,$condition);if($null -ne $item){break};Start-Sleep -Milliseconds 100}
        if(!$item){throw 'Menu item unavailable'}
        $item.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
    'close' {[void][QAWindow]::PostMessage($handle,16,[intptr]::Zero,[intptr]::Zero)}
    'move' {if(![QAWindow]::MoveWindow($handle,150,140,[int]$rect.Width,[int]$rect.Height,$true)){throw 'Move failed'};if($window.Current.BoundingRectangle.Left -ne 150){throw 'Position mismatch'}}
    'capture' {
        [void][QAWindow]::SetThreadDpiAwarenessContext([intptr](-1))
        $bounds=[QAWindow+Rect]::new()
        [void][QAWindow]::GetWindowRect($handle,[ref]$bounds)
        $bmp=[Drawing.Bitmap]::new($bounds.right-$bounds.left,$bounds.bottom-$bounds.top)
        $gfx=[Drawing.Graphics]::FromImage($bmp);$dc=$gfx.GetHdc()
        try{if(![QAWindow]::PrintWindow($handle,$dc,2)){throw 'PrintWindow failed'}}finally{$gfx.ReleaseHdc($dc);$gfx.Dispose()}
        $bmp.Save($Value,[Drawing.Imaging.ImageFormat]::Png);$bmp.Dispose()
    }
}
