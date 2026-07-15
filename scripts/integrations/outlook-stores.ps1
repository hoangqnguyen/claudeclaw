$ErrorActionPreference = 'Stop'
try {
  $outlook = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application')
} catch {
  throw 'Classic Outlook must already be running'
}
$namespace = $outlook.GetNamespace('MAPI')
$results = [System.Collections.Generic.List[object]]::new()

foreach ($store in $namespace.Stores) {
  try {
    $storeId = [string]$store.StoreID
    $displayName = [string]$store.DisplayName
    if ([string]::IsNullOrWhiteSpace($storeId)) { continue }
    if ($storeId.Length -gt 4096 -or $storeId -match "[`r`n`0]") { continue }
    if ($displayName.Length -gt 500) { $displayName = $displayName.Substring(0, 500) }
    $results.Add([pscustomobject]@{
      storeId = $storeId
      displayName = $displayName
    })
  } catch {
    continue
  }
}

ConvertTo-Json -InputObject @($results) -Depth 2 -Compress
