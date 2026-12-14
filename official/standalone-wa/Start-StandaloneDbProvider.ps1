# Production installation is under Program Files. The operator provisions the
# certificate and CMS envelopes separately. This script takes no credential args.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$runtime = Join-Path $env:ProgramFiles 'NANA\StandaloneWA'
$inputs = Join-Path $runtime 'provider-v2'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$service = [Security.Principal.NTAccount]::new('NT SERVICE','NanaWaStandalone')
$traceFile = $null
$stage = 'provider-checks'

function Write-StartExitLog {
    param([string]$Event,[string]$Stage='',[string]$Reason='',[hashtable]$Extra)
    try {
        $dir = Join-Path $env:ProgramData 'NANA\StandaloneWA'
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $startExit = Join-Path $dir 'standalone-start-exit.log'
        $runtime = Join-Path $dir 'proactive-rewrite-runtime.log'
        $utc = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        $macau = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow,'China Standard Time').ToString('yyyy-MM-dd HH:mm:ss') + ' Asia/Macau'
        $map = [ordered]@{ at = $utc; at_macau = $macau; event = $Event; pid = $PID }
        if ($Stage) { $map.stage = $Stage }
        if ($Reason) { $map.reason = $Reason }
        if ($Extra) { foreach ($k in $Extra.Keys) { if ($null -ne $Extra[$k]) { $map[$k] = $Extra[$k] } } }
        $line = (($map | ConvertTo-Json -Compress) + [Environment]::NewLine)
        [IO.File]::AppendAllText($startExit, $line, [Text.UTF8Encoding]::new($false))
        [IO.File]::AppendAllText($runtime, $line, [Text.UTF8Encoding]::new($false))
    } catch { }
}
function Write-StageRecord([string]$record) {
    if ($null -eq $traceFile) { return }
    try {
        $line = [Text.Encoding]::ASCII.GetBytes($record + [Environment]::NewLine)
        $traceFile.Write($line,0,$line.Length)
        $traceFile.Flush()
    } catch { } # A diagnostic write must not change the provider outcome.
}
try {
    Write-StartExitLog -Event 'start_stage' -Stage 'provider-entry'
    if ($identity.User -ne $service.Translate([Security.Principal.SecurityIdentifier])) {
        throw 'service identity required'
    }
    if ($PSScriptRoot -ne $runtime) { throw 'protected runtime required' }
    if ($env:NANA_SCM_READY_EVENT -cnotmatch '^(Local\\NanaWaStandalone-[0-9a-f]{32})-ready$' -or
        $env:NANA_SCM_STOP_EVENT -cne ($Matches[1] + '-stop')) { throw 'SCM signals required' }
    # A separately approved installer must provision this empty, protected leaf.
    # FileMode.Open never creates it. Retain previous evidence if it is nonempty.
    try {
        $logPath = Join-Path $runtime 'ROW535-provider-stages.log'
        if (-not ([IO.File]::GetAttributes($logPath) -band [IO.FileAttributes]::ReparsePoint)) {
            $traceFile = [IO.File]::Open($logPath,'Open','Write','Read')
            if ($traceFile.Length -ne 0) {
                $traceFile.Dispose()
                $traceFile = $null
            }
        }
    } catch { $traceFile = $null }
    Write-StageRecord 'provider-checks-passed'
    Write-StartExitLog -Event 'start_stage' -Stage 'provider-checks-passed'
    $stage = 'certificate-setup'
    Add-Type -AssemblyName System.Security
    $thumb = [IO.File]::ReadAllText((Join-Path $inputs 'recipient.thumbprint')).Trim()
    if ($thumb -cnotmatch '^[A-Fa-f0-9]{40}$') { throw 'invalid recipient' }
    $cert = Get-Item -LiteralPath ("Cert:\LocalMachine\My\" + $thumb)
    if (!$cert.HasPrivateKey -or $cert.NotAfter -le [DateTime]::Now) { throw 'invalid recipient certificate' }
    $certs = [Security.Cryptography.X509Certificates.X509Certificate2Collection]::new($cert)
    function Read-NewEnvelope([string]$name) {
        $ciphertext = [IO.File]::ReadAllBytes((Join-Path $inputs $name))
        if ($ciphertext.Length -gt 16384) { throw 'invalid envelope size' }
        $cms = [Security.Cryptography.Pkcs.EnvelopedCms]::new()
        $cms.Decode($ciphertext)
        if ($cms.RecipientInfos.Count -ne 1) { throw 'invalid recipient count' }
        $recipient = $cms.RecipientInfos[0]
        if ($recipient.RecipientIdentifier.Type.ToString() -ne 'IssuerAndSerialNumber' -or
            $recipient.RecipientIdentifier.Value.SerialNumber -ne $cert.SerialNumber -or
            $recipient.RecipientIdentifier.Value.IssuerName -ne $cert.Issuer) { throw 'wrong recipient' }
        $cms.Decrypt($recipient,$certs)
        $bytes = $cms.ContentInfo.Content
        try {
            $v = [Text.UTF8Encoding]::new($false,$true).GetString($bytes)
            if ($v.Length -lt 1 -or $v.Length -gt 512 -or $v -match '[\x00-\x1f]') { throw 'invalid input' }
            return $v
        } finally { [Array]::Clear($bytes,0,$bytes.Length) }
    }
    $stage = 'db-envelope-read-decrypt-validate'
    $inputPair = @{
        phonePassword = Read-NewEnvelope 'nana_wa_chat_v2.p7m'
        transportPassword = Read-NewEnvelope 'nana_wa_transport_v2.p7m'
    }
    $stage = 'input-serialization'
    $payload = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject $inputPair))
    $inputPair.Clear()
    $stage = 'process-setup'
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = 'C:\ComfyUI_windows_portable\python_embeded\python.exe'
    $info.Arguments = '-I -B "' + (Join-Path $runtime 'service-host.py') + '" --scoped-input'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.WorkingDirectory = $runtime
    $info.EnvironmentVariables.Clear()
    foreach ($n in 'SystemRoot','TEMP','TMP','LOCALAPPDATA','USERPROFILE','ProgramFiles','ProgramData','NANA_SCM_READY_EVENT','NANA_SCM_STOP_EVENT') {
        $val = [Environment]::GetEnvironmentVariable($n)
        if ($val) { $info.EnvironmentVariables.Add($n,$val) }
    }
    try {
        $stage = 'process-start'
        Write-StageRecord 'process-start-requested'
        Write-StartExitLog -Event 'start_stage' -Stage 'process-start-requested'
        $hostProcess = [Diagnostics.Process]::Start($info)
        $stage = 'pid-read'
        Write-StageRecord ('process-start-returned pid=' + [int]$hostProcess.Id)
        Write-StartExitLog -Event 'start_stage' -Stage 'process-start-returned' -Extra @{ hostPid = [int]$hostProcess.Id }
        $stage = 'stdin-write'
        try {
            $hostProcess.StandardInput.BaseStream.Write($payload,0,$payload.Length)
            Write-StageRecord 'stdin-write-complete'
            Write-StartExitLog -Event 'start_stage' -Stage 'stdin-write-complete'
            $stage = 'stdin-close'
        } finally {
            try { $hostProcess.StandardInput.BaseStream.Close() }
            catch { $stage = 'stdin-close'; throw }
        }
    } finally { [Array]::Clear($payload,0,$payload.Length) }
    $stage = 'host-wait'
    $hostProcess.WaitForExit()
    $stage = 'exit-code-read'
    $hostExit = $hostProcess.ExitCode
    Write-StageRecord ('host-exited code=' + [int]$hostExit)
    Write-StartExitLog -Event 'exit' -Reason ('host-exited:' + [int]$hostExit) -Extra @{ hostExit = [int]$hostExit }
    exit $hostExit
} catch {
    $failureCode = $_.Exception.GetBaseException().HResult
    Write-StageRecord ('exception stage=' + $stage + ' hresult=0x' + $failureCode.ToString('X8'))
    Write-StartExitLog -Event 'exit' -Reason 'provider-exception' -Stage $stage -Extra @{ hresult = ('0x' + $failureCode.ToString('X8')) }
    [Console]::Error.WriteLine('STANDALONE_PROVIDER_UNAVAILABLE')
    exit 2
} finally {
    if ($null -ne $traceFile) {
        try { $traceFile.Dispose() } catch { }
    }
}
