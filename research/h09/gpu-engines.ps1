$ErrorActionPreference = 'Stop'
Get-Counter '\GPU Engine(*)\Utilization Percentage' -SampleInterval 1 -Continuous | ForEach-Object {
  $h09Rows = @(
    foreach ($h09Sample in $_.CounterSamples) {
      if ($h09Sample.Status -eq 0 -and $h09Sample.InstanceName -match '^pid_(\d+)_.+_engtype_(.+)$') {
        ,@([int]$Matches[1], $Matches[2], [math]::Round($h09Sample.CookedValue, 6))
      }
    }
  )
  $h09Time = ([DateTimeOffset]$_.Timestamp).ToUnixTimeMilliseconds()
  @{ epoch = $h09Time; rows = $h09Rows } | ConvertTo-Json -Compress -Depth 4
}
