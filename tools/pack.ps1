param([string]$NodeExe=(Get-Command node.exe).Source,[switch]$Desktop)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$out=Join-Path $root 'delivery'
[void][IO.Directory]::CreateDirectory($out)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$file=Join-Path $out 'Meeting-Notes-Win11-x64-v1.1-ui.zip'
if($Desktop){
    $build=Join-Path $root '.toolchain/desktop'
    [void][IO.Directory]::CreateDirectory($build)
    $package=Join-Path $root '.toolchain/webview2.1.0.2903.40.nupkg'
    if(!(Test-Path -LiteralPath $package)){
        Invoke-WebRequest -UseBasicParsing 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg' -OutFile $package
    }
    if((Get-FileHash $package).Hash -ne 'EF128016DD1E51C59178C827ED5B8AA3322C57AFA8675D930F8109505542AD74'){throw 'WebView2 package hash mismatch'}
    $sdk=Join-Path $build 'sdk'
    if(!(Test-Path $sdk)){[IO.Compression.ZipFile]::ExtractToDirectory($package,$sdk)}
    $csc="$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    $core=Join-Path $sdk 'lib/net462/Microsoft.Web.WebView2.Core.dll'
    $forms=Join-Path $sdk 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'
    $ui=Join-Path $build 'Meeting.Desktop.dll'
    & $csc /nologo /codepage:65001 /optimize+ /target:library /platform:x64 "/out:$ui" "/reference:$core" "/reference:$forms" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll (Join-Path $root 'desktop/Desktop.cs') (Join-Path $root 'desktop/RecordingBar.cs')
    if($LASTEXITCODE){throw 'Desktop compile failed'}
    $file=Join-Path $build 'payload.zip'
}
$zip=[IO.Compression.ZipFile]::Open("$file.new",'Create')
function Include($src,$dst){
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$src,$dst,[IO.Compression.CompressionLevel]::Optimal)
}
try{
    foreach($relative in @('Start.cmd','Start-Phone.cmd','server.mjs','logic.mjs','minutes.mjs','README.md','VERIFICATION.md','providers.example.json','bin/meeting-capture.exe','web/index.html','web/app.js','web/style.css','sample/transcript.json','sample/meeting.wav','sample/local.wav','sample/remote.wav','tools/private.ps1','tools/mini.ps1','tools/lan-cert.ps1','tools/inspect-call.ps1','tools/word.ps1')){
        Include (Join-Path $root $relative) $relative
    }
    Include (Join-Path $out '示例会议纪要.docx') 'sample/示例会议纪要.docx'
    Include $NodeExe 'runtime/node.exe'
    Include (Join-Path $root 'desktop/RecordingBar.cs') 'desktop/RecordingBar.cs'
    foreach($script in @('qrcode.js','panels.js')){Include (Join-Path $root "web/$script") "web/$script"}
    if($Desktop){
        Include $ui 'Meeting.Desktop.dll'
        Include $core 'Microsoft.Web.WebView2.Core.dll'
        Include $forms 'Microsoft.Web.WebView2.WinForms.dll'
        Include (Join-Path $sdk 'runtimes/win-x64/native/WebView2Loader.dll') 'WebView2Loader.dll'
        Include (Join-Path $sdk 'LICENSE.txt') 'licenses/WebView2.txt'
    }
    Include (Join-Path (Split-Path $NodeExe) 'LICENSE') 'licenses/node.txt'
    $registry=Join-Path $root '.toolchain/cargo/registry/src'
    $packages=(Get-Content -Raw (Join-Path $root 'native/Cargo.lock') | Select-String '(?ms)^name = "([^"]+)"\r?\nversion = "([^"]+)"\r?\nsource = "registry' -AllMatches).Matches
    foreach($pkg in $packages){
        $id=$pkg.Groups[1].Value+'-'+$pkg.Groups[2].Value
        $crate=Get-ChildItem "$registry/*/$id" -Directory|Select-Object -First 1
        if(!$crate){throw "Missing license source: $id"}
        foreach($license in $crate.GetFiles('LICENSE*')){Include $license.FullName "licenses/$id/$($license.Name)"}
    }
}finally{$zip.Dispose()}
Move-Item -LiteralPath "$file.new" -Destination $file -Force
if($Desktop){
    $exe=Join-Path $out '会记.exe'
    $icon=Join-Path $root 'desktop/meeting.ico'
    & $csc /nologo /codepage:65001 /optimize+ /target:winexe /platform:x64 "/out:$exe" "/win32icon:$icon" "/resource:$file,payload.zip" /reference:System.Windows.Forms.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll (Join-Path $root 'desktop/Launcher.cs')
    if($LASTEXITCODE){throw 'Launcher compile failed'}
    $file=$exe
}
Get-FileHash $file
