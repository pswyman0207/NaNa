[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
try {
    $root = Join-Path $env:ProgramFiles 'NANA\StandaloneWA'
    $sid = ([Security.Principal.NTAccount]::new('NT SERVICE','NanaWaStandalone')).Translate([Security.Principal.SecurityIdentifier])
    if ($PSScriptRoot -ne $root -or [Security.Principal.WindowsIdentity]::GetCurrent().User -ne $sid -or
        -not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected) { throw 'scope' }
    Add-Type -AssemblyName System.Security
    $thumb = [IO.File]::ReadAllText((Join-Path $root 'provider-v2\recipient.thumbprint')).Trim()
    if ($thumb -cnotmatch '^[a-fA-F0-9]{40}$') { throw 'recipient' }
    if ($thumb -ine '1AC9FC497B6E69E949813E461887EDDADD179B93') {throw 'recipient drift'}
    $store=[Security.Cryptography.X509Certificates.X509Store]::new('My','LocalMachine')
    $store.Open('ReadOnly')
    try {
        $found=@($store.Certificates.Find('FindByThumbprint',$thumb,$false))
        if ($found.Count -ne 1) {throw 'recipient'}
        $cert=$found[0]
    } finally {$store.Close()}
    if (-not $cert.HasPrivateKey -or $cert.NotAfter -le [DateTime]::Now -or $cert.NotBefore -gt [DateTime]::Now) { throw 'recipient' }
    $buffer = [IO.MemoryStream]::new()
    try {
                $file=Join-Path $root 'provider-v2\nana-wa-gemini-asr.p7m'
        if(([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -or (Get-Item -LiteralPath $file).Length -gt 32768){throw 'scope'}
        $stream=[IO.File]::OpenRead($file)
        try{$stream.CopyTo($buffer)}finally{$stream.Dispose()}
        $cms = [Security.Cryptography.Pkcs.EnvelopedCms]::new()
        $cms.Decode($buffer.ToArray())
    } finally { $buffer.Dispose() }
    if ($cms.RecipientInfos.Count -ne 1) { throw 'recipient' }
    $recipient = $cms.RecipientInfos[0]
    if ($recipient.RecipientIdentifier.Type.ToString() -ne 'IssuerAndSerialNumber' -or
        $recipient.RecipientIdentifier.Value.SerialNumber -ne $cert.SerialNumber -or
        $recipient.RecipientIdentifier.Value.IssuerName -ne $cert.Issuer) { throw 'recipient' }
    $certs = [Security.Cryptography.X509Certificates.X509Certificate2Collection]::new($cert)
    $cms.Decrypt($recipient,$certs)
    $utf = [Text.UTF8Encoding]::new($false,$true)
    $plain = $cms.ContentInfo.Content
    try {
        $q = ConvertFrom-Json -InputObject ($utf.GetString($plain))
        if ($q.purpose -cne 'standalone_inbound_gemini_asr_v1') { throw 'wrong payload' }
        if($q.options.model -cne 'gemini-3.8-flash'){throw 'wrong model'}
        $result=$q.options
        $outBytes = $utf.GetBytes((ConvertTo-Json -Compress -InputObject $result))
        try { [Console]::OpenStandardOutput().Write($outBytes,0,$outBytes.Length) }
        finally { [Array]::Clear($outBytes,0,$outBytes.Length) }
    } finally { [Array]::Clear($plain,0,$plain.Length) }
    exit 0
} catch { exit 2 }
