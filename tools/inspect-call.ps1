$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$uia = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$found = @()
$windows=$uia::RootElement.FindAll($scope::Children,[System.Windows.Automation.Condition]::TrueCondition)
$names = 'wemeetapp','TencentMeeting','DingTalk','DingTalkMeeting','Feishu','Lark','LarkMeetings'
foreach ($p in (Get-Process -Name $names -ErrorAction SilentlyContinue)) {
    try {
        $owned=@($windows | Where-Object {$_.Current.ProcessId -eq $p.Id -and !$_.Current.IsOffscreen})
        if(!$owned.Count){continue}
        $labels = '离开会议','结束会议','挂断','Leave meeting','End meeting','Leave Meeting','Hang up'
        $inCall = $false
        $callWindow=''
        $lobbies=@()
        foreach ($window in $owned) {
            foreach($label in @('加入会议','Join Meeting')){
                $join=$window.FindFirst($scope::Descendants,[System.Windows.Automation.PropertyCondition]::new($uia::NameProperty,$label))
                if($join -and $join.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $join.Current.IsEnabled -and !$join.Current.IsOffscreen){$lobbies+=[string]$window.Current.NativeWindowHandle;break}
            }
            foreach ($name in $labels) {
                $match = [System.Windows.Automation.PropertyCondition]::new($uia::NameProperty,$name)
                foreach($control in $window.FindAll($scope::Descendants,$match)){
                    if ($control.Current.IsEnabled -and !$control.Current.IsOffscreen -and $control.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button){$inCall=$true;break}
                }
                if($inCall){break}
            }
            if($inCall){$callWindow=[string]$window.Current.NativeWindowHandle;break}
        }
        $found += @{pid=$p.Id; app=$p.ProcessName; inCall=$inCall; callWindow=$callWindow; lobbies=@($lobbies); windows=@($owned|ForEach-Object {[string]$_.Current.NativeWindowHandle}); birth=$p.StartTime.ToUniversalTime().Ticks.ToString()}
    } catch {}
}
ConvertTo-Json -Compress -InputObject @($found)
