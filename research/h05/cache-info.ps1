$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class H05ProcessorInfo {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetLogicalProcessorInformationEx(int relation, [Out] byte[] buffer, ref uint length);
}
'@

[uint32]$length = 0
[void][H05ProcessorInfo]::GetLogicalProcessorInformationEx(2, $null, [ref]$length)
if ($length -lt 20) { throw 'Windows did not return a cache descriptor size' }
$buffer = [byte[]]::new($length)
if (-not [H05ProcessorInfo]::GetLogicalProcessorInformationEx(2, $buffer, [ref]$length)) {
  throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
}

$descriptors = for ($offset = 0; $offset -lt $length; $offset += $size) {
  $relation = [BitConverter]::ToUInt32($buffer, $offset)
  $size = [BitConverter]::ToUInt32($buffer, $offset + 4)
  if ($relation -ne 2 -or $size -lt 20 -or $offset + $size -gt $length) {
    throw "Invalid Win32 cache record at $offset"
  }
  [pscustomobject]@{
    level = [int]$buffer[$offset + 8]
    associativity = [int]$buffer[$offset + 9]
    lineBytes = [BitConverter]::ToUInt16($buffer, $offset + 10)
    cacheBytes = [BitConverter]::ToUInt32($buffer, $offset + 12)
    type = [BitConverter]::ToUInt32($buffer, $offset + 16)
  }
}
ConvertTo-Json -InputObject @($descriptors) -Compress
