$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$dir = Join-Path $PSScriptRoot '..\sample'
[IO.Directory]::CreateDirectory($dir) | Out-Null
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.Rate = -1
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SelectVoice('Microsoft Huihui Desktop')
$lines = @('建议周五上线，还需要讨论。', '最终决定：下周一上线。', '行动项：我来发测试报告。', '行动项：复核反馈。')
$stream = New-Object IO.MemoryStream
$peer = New-Object IO.MemoryStream
$local = New-Object IO.MemoryStream
$segments = @()
foreach ($line in $lines) {
    $voice = New-Object IO.MemoryStream
    $s.SetOutputToAudioStream($voice, $format)
    $s.Speak($line)
    $start = $stream.Length / 32000
    $bytes = $voice.ToArray()
    $stream.Write($bytes, 0, $bytes.Length)
    $own=$segments.Count % 2 -eq 0
    $blank=New-Object byte[] $bytes.Length
    if($own){$local.Write($bytes,0,$bytes.Length);$peer.Write($blank,0,$blank.Length)}else{$peer.Write($bytes,0,$bytes.Length);$local.Write($blank,0,$blank.Length)}
    $segments += [ordered]@{start=$start; end=$stream.Length / 32000; speaker=$(if($own){'张工（模拟）'}else{'李工（模拟）'}); text=$line}
    $gap = New-Object byte[] 16000
    $stream.Write($gap, 0, $gap.Length)
    $peer.Write($gap,0,$gap.Length)
    $local.Write($gap,0,$gap.Length)
}
$s.Dispose()
function WriteWave($stream,$name) {
$out = [IO.BinaryWriter]::new([IO.File]::Create((Join-Path $dir $name)))
$out.Write([Text.Encoding]::ASCII.GetBytes('RIFF'))
$out.Write([int](36+$stream.Length))
$out.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
$out.Write([int]16)
$out.Write([int16]1)
$out.Write([int16]1)
$out.Write([int]16000)
$out.Write([int]32000)
$out.Write([int16]2)
$out.Write([int16]16)
$out.Write([Text.Encoding]::ASCII.GetBytes('data'))
$out.Write([int]$stream.Length)
$out.Write($stream.ToArray())
$out.Dispose()
}
WriteWave $stream 'meeting.wav'
WriteWave $peer 'remote.wav'
WriteWave $local 'local.wav'
[IO.File]::WriteAllText((Join-Path $dir 'transcript.json'),(ConvertTo-Json -InputObject $segments),[Text.UTF8Encoding]::new($false))
