[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
try {
    $root = Join-Path $env:ProgramFiles 'NANA\StandaloneWA'
    $sid = ([Security.Principal.NTAccount]::new('NT SERVICE','NanaWaStandalone')).Translate([Security.Principal.SecurityIdentifier])
    if ($PSScriptRoot -ne $root -or [Security.Principal.WindowsIdentity]::GetCurrent().User -ne $sid -or
        -not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected) { throw 'scope' }
    $thumb = [IO.File]::ReadAllText((Join-Path $root 'provider-v2\recipient.thumbprint')).Trim()
    if ($thumb -cnotmatch '^[a-fA-F0-9]{40}$') { throw 'recipient' }
    if ($thumb -ine '1AC9FC497B6E69E949813E461887EDDADD179B93') {throw 'recipient drift'}
    $file=Join-Path $root 'provider-v2\nana-wa-gemini-tts.json'
    if(([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -or (Get-Item -LiteralPath $file).Length -gt 32768){throw 'scope'}
    $utf = [Text.UTF8Encoding]::new($false,$true)
    $plain = [IO.File]::ReadAllBytes($file)
    try {
        $q = ConvertFrom-Json -InputObject ($utf.GetString($plain))
        if ($q.purpose -cne 'standalone_outbound_gemini_tts_v1') { throw 'wrong payload' }
        if($q.options.model -cne 'gemini-3.8-flash-tts'){throw 'wrong model'}
        $result=$q.options
        $outBytes = $utf.GetBytes((ConvertTo-Json -Compress -InputObject $result))
        try { [Console]::OpenStandardOutput().Write($outBytes,0,$outBytes.Length) }
        finally { [Array]::Clear($outBytes,0,$outBytes.Length) }
    } finally { [Array]::Clear($plain,0,$plain.Length) }
    exit 0
} catch { exit 2 }