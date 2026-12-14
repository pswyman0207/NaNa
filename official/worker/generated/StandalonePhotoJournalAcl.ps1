param([switch]$Provision)
$ErrorActionPreference='Stop'
$root='C:\Program Files\NANA\StandaloneWA\photo-receipts-v1'
$admin='S-1-5-32-544'
$system='S-1-5-18'
$service='S-1-5-80-3266732692-200231703-469662110-3007027854-3106082109'
$security=New-Object Security.AccessControl.DirectorySecurity
$security.SetSecurityDescriptorSddlForm("O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;;0x1200ab;;;$service)(A;OIIO;0x1301bf;;;$service)")
$parent=[IO.DirectoryInfo]([IO.Path]::GetDirectoryName($root))
while($parent){
    if(!$parent.Exists -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected receipt parent'}
    $parent=$parent.Parent
}
if($Provision -and !(Test-Path -LiteralPath $root)){
    [void][IO.Directory]::CreateDirectory($root,$security)
}
$dir=Get-Item -LiteralPath $root -Force
if(!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected receipt directory'}
$acl=[IO.Directory]::GetAccessControl($root)
$access=[Security.AccessControl.AccessControlSections]::Access
if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $admin -or
   $acl.GetSecurityDescriptorSddlForm($access) -cne $security.GetSecurityDescriptorSddlForm($access)){throw 'Unexpected receipt directory security'}
foreach($leaf in Get-ChildItem -LiteralPath $root -Force){
    if($leaf.Name -cnotin @('PHOTO-RECEIPTS-v1.sqlite','PHOTO-RECEIPTS-v1.sqlite-wal','PHOTO-RECEIPTS-v1.sqlite-shm','PHOTO-RECEIPTS-v1.sqlite-journal') -or $leaf.PSIsContainer -or ($leaf.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected receipt leaf'}
    $acl=[IO.File]::GetAccessControl($leaf.FullName)
    $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    if($owner -notin @($service,$system,$admin) -or $acl.AreAccessRulesProtected -or $rules.Count -ne 3){throw 'Unexpected receipt file security'}
    $expected=@{$system=0x1f01ff;$admin=0x1f01ff;$service=0x1301bf}
    foreach($rule in $rules){
        $sid=$rule.IdentityReference.Value
        if(!$rule.IsInherited -or $rule.AccessControlType -ne 'Allow' -or !$expected.ContainsKey($sid) -or [int]$rule.FileSystemRights -ne $expected[$sid]){throw 'Unexpected receipt file access'}
        $expected.Remove($sid)
    }
}
'verified'
