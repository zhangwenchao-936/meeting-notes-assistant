param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference='Stop'
$dir=[IO.Directory]::CreateDirectory($Path)
if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Private directory must be a real directory' }
$identity=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=$dir.GetAccessControl()
$acl.SetAccessRuleProtection($true,$false)
foreach ($rule in @($acl.Access)) { $acl.RemoveAccessRuleSpecific($rule) }
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
$dir.SetAccessControl($acl)
