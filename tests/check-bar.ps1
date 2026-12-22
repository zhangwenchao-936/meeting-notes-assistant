param($Directory,$Action)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
$root=[Windows.Automation.AutomationElement]::RootElement
$scope=[Windows.Automation.TreeScope]
$windows=$root.FindAll($scope::Children,[Windows.Automation.Condition]::TrueCondition)
if($Action -eq 'restored'){
    foreach($p in Get-CimInstance Win32_Process -Filter "Name='msedge.exe'"){
        if($p.CommandLine -and $p.CommandLine.Contains($Directory)){
            foreach($w in $windows){if($w.Current.ProcessId -eq $p.ProcessId -and $w.Current.Name -like '*会记*' -and !$w.Current.IsOffscreen){'MAIN';return}}
        }
    }
    return
}
foreach($w in $windows){
    if($w.Current.Name -ne '会记'){continue}
    $owner=Get-CimInstance Win32_Process -Filter "ProcessId=$($w.Current.ProcessId)"
    if(!$owner -or $owner.CommandLine -notlike '*tools*mini.ps1*'){continue}
    $button=$w.FindFirst($scope::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'收入托盘'))
    if(!$button){continue}
    if($Action -eq 'bar'){'BAR';return}
    Add-Type 'using System; using System.Runtime.InteropServices; public static class TrialBar { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr w,uint msg,IntPtr a,IntPtr b); }'
    if(!$button.Current.NativeWindowHandle){throw 'Test button has no native handle'}
    [void][TrialBar]::PostMessage([intptr]$button.Current.NativeWindowHandle,245,[intptr]::Zero,[intptr]::Zero)
    'TRAY';return
}
