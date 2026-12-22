param([ValidateSet('baseline','fixed','metadata','calls')][string]$Mode='fixed')
$ErrorActionPreference='Stop'
$qa=New-Item -ItemType Directory -Path ('.qa-v16-'+$Mode+'-'+[guid]::NewGuid().ToString('N').Substring(0,6))
$version=if($Mode -eq 'baseline'){'1.5.1'}else{'1.6'}
$exe=Copy-Item -LiteralPath "delivery/Meeting-Notes-Win11-x64-v$version.exe" -Destination $qa -PassThru
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=0'
if($Mode -eq 'calls'){
    $fw="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
    $client=Join-Path $qa 'TencentMeeting.exe'
    & "$fw/csc.exe" /nologo /codepage:65001 /target:winexe "/out:$client" "/r:$fw/WPF/WindowsBase.dll" "/r:$fw/WPF/PresentationFramework.dll" "/r:$fw/WPF/PresentationCore.dll" /r:System.Xaml.dll (Resolve-Path tests/DetectionFixture.cs).Path
    if($LASTEXITCODE){throw 'Fixture build failed'}
    $signal=Join-Path $qa 'joined'
    [IO.File]::WriteAllText($signal,'1')
    $fixture=Start-Process -FilePath $client -ArgumentList ('"'+$signal+'"'),('"'+(Resolve-Path sample/remote.wav).Path+'"') -PassThru
    $private=New-Item -Type Directory -Path (Join-Path $qa '.private')
    [IO.File]::WriteAllText((Join-Path $private 'detection.json'),'{"enabled":true}')
}
try{
    $info=[Diagnostics.ProcessStartInfo]::new($exe.FullName);$info.UseShellExecute=$true
    $proc=[Diagnostics.Process]::Start($info)
    Write-Output $qa.Name
    node tests/revision-v16.mjs $qa.FullName $proc.Id $Mode $fixture.Id
    if($LASTEXITCODE){throw 'Desktop QA failed'}
}finally{
    if($fixture -and !$fixture.HasExited){$fixture.Kill();$fixture.WaitForExit()}
}
