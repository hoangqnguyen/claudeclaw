param(
  [Parameter(Mandatory = $true)][long]$SinceEpoch,
  [Parameter(Mandatory = $true)][string]$StoreIdsBase64,
  [string]$ConfiguredStoreIdsBase64 = '',
  [ValidateRange(1, 200)][int]$MaxItems = 50
)

$ErrorActionPreference = 'Stop'
if ($SinceEpoch -lt 0) { throw 'SinceEpoch must be non-negative' }
try {
  $storeIdsJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($StoreIdsBase64))
  $decodedStoreIds = $storeIdsJson | ConvertFrom-Json
  $StoreIds = @()
  foreach ($entry in $decodedStoreIds) { $StoreIds += $entry }
} catch {
  throw 'StoreIdsBase64 must contain a JSON array encoded as UTF-8 base64'
}
if ($StoreIds.Count -lt 1 -or $StoreIds.Count -gt 20) { throw 'StoreIds must contain 1 to 20 entries' }
$StoreIds = @($StoreIds | ForEach-Object {
  $id = [string]$_
  if ([string]::IsNullOrWhiteSpace($id) -or $id.Length -gt 4096 -or $id -match "[`r`n`0]") { throw 'StoreIds contains an invalid entry' }
  $id.Trim()
} | Select-Object -Unique)

$ConfiguredStoreIds = $StoreIds
if (-not [string]::IsNullOrWhiteSpace($ConfiguredStoreIdsBase64)) {
  try {
    $configuredJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ConfiguredStoreIdsBase64))
    $decodedConfiguredStoreIds = $configuredJson | ConvertFrom-Json
    $ConfiguredStoreIds = @()
    foreach ($entry in $decodedConfiguredStoreIds) { $ConfiguredStoreIds += $entry }
  } catch {
    throw 'ConfiguredStoreIdsBase64 must contain a JSON array encoded as UTF-8 base64'
  }
  if ($ConfiguredStoreIds.Count -lt 1 -or $ConfiguredStoreIds.Count -gt 20) { throw 'ConfiguredStoreIds must contain 1 to 20 entries' }
  $ConfiguredStoreIds = @($ConfiguredStoreIds | ForEach-Object {
    $id = [string]$_
    if ([string]::IsNullOrWhiteSpace($id) -or $id.Length -gt 4096 -or $id -match "[`r`n`0]") { throw 'ConfiguredStoreIds contains an invalid entry' }
    $id.Trim()
  } | Select-Object -Unique)
}
if (@($StoreIds | Where-Object { $ConfiguredStoreIds -cnotcontains $_ }).Count -gt 0) {
  throw 'StoreIds must be a subset of ConfiguredStoreIds'
}

try {
  $outlook = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application')
} catch {
  throw 'Classic Outlook must already be running'
}
$namespace = $outlook.GetNamespace('MAPI')
$results = [System.Collections.Generic.List[object]]::new()
$foundStoreIds = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)

foreach ($store in $namespace.Stores) {
  try {
    $storeId = [string]$store.StoreID
    $displayName = [string]$store.DisplayName
    if ($displayName.Length -gt 500) { $displayName = $displayName.Substring(0, 500) }
  } catch { continue }
  if ($ConfiguredStoreIds -ccontains $storeId) { [void]$foundStoreIds.Add($storeId) }
  if ($StoreIds -cnotcontains $storeId) { continue }
  try {
    $inbox = $store.GetDefaultFolder(6)
    $items = $inbox.Items
    $items.Sort('[ReceivedTime]', $true)
  } catch { throw 'A selected configured Outlook store could not be read' }
  $storeCount = 0
  foreach ($item in $items) {
    if ($storeCount -ge $MaxItems) { break }
    try {
      if ($item.Class -ne 43 -or -not $item.ReceivedTime) { continue }
      $epoch = [DateTimeOffset]$item.ReceivedTime
      $seconds = $epoch.ToUnixTimeSeconds()
      if ($seconds -le $SinceEpoch) { break }
      $preview = [string]$item.Body
      if ($preview.Length -gt 500) { $preview = $preview.Substring(0, 500) }
      $sender = [string]$item.SenderName
      if ($sender.Length -gt 500) { $sender = $sender.Substring(0, 500) }
      $subject = [string]$item.Subject
      if ($subject.Length -gt 1000) { $subject = $subject.Substring(0, 1000) }
      $results.Add([pscustomobject]@{
        storeId = $storeId
        displayName = $displayName
        sender = $sender
        subject = $subject
        receivedEpoch = $seconds
        preview = $preview
      })
      $storeCount++
    } catch {
      continue
    }
  }
}

$missingStoreIds = @($ConfiguredStoreIds | Where-Object { -not $foundStoreIds.Contains($_) })
if ($missingStoreIds.Count -gt 0) { throw 'One or more configured Outlook StoreIDs were not found' }

$newest = @($results | Sort-Object receivedEpoch -Descending | Select-Object -First $MaxItems)
ConvertTo-Json -InputObject $newest -Depth 3 -Compress
