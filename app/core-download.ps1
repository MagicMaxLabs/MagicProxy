function Save-CoreArchive {
 param([Parameter(Mandatory=$true)][uri]$Uri,
       [Parameter(Mandatory=$true)][string]$Destination,
       [long]$MaxBytes=268435456)
 if ($MaxBytes -le 0) { throw 'Invalid download limit' }
 Add-Type -AssemblyName System.Net.Http
 $taskHandler = [Net.Http.HttpClientHandler]::new()
 $taskHandler.AllowAutoRedirect = $false
 $taskClient = [Net.Http.HttpClient]::new($taskHandler)
 $taskCancellation = [Threading.CancellationTokenSource]::new()
 $taskCancellation.CancelAfter(600000)
 $taskClient.Timeout = [Threading.Timeout]::InfiniteTimeSpan
 $taskOutput = $null
 $taskResponse = $null
 $taskComplete = $false
 try {
  for ($taskRedirect=0; $taskRedirect -le 8; $taskRedirect++) {
   if ($Uri.Scheme -ne 'https' -or $Uri.UserInfo -or -not $Uri.IsDefaultPort -or $Uri.Host -notin @('github.com','release-assets.githubusercontent.com','objects.githubusercontent.com')) { throw 'Untrusted core download origin/redirect' }
   $taskRequest = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get,$Uri)
   $taskRequest.Headers.UserAgent.ParseAdd('MagicProxy-Download')
   try { $taskResponse = $taskClient.SendAsync($taskRequest,[Net.Http.HttpCompletionOption]::ResponseHeadersRead,$taskCancellation.Token).GetAwaiter().GetResult() }
   finally { $taskRequest.Dispose() }
   if ([int]$taskResponse.StatusCode -in @(301,302,303,307,308)) {
    $taskLocation = $taskResponse.Headers.Location
    if (-not $taskLocation -or $taskRedirect -eq 8) { throw 'Missing location or too many redirects' }
    $Uri = [uri]::new($Uri,$taskLocation)
    $taskResponse.Dispose(); $taskResponse=$null
    continue
   }
   $taskResponse.EnsureSuccessStatusCode() | Out-Null
   if ($taskResponse.Content.Headers.ContentLength -gt $MaxBytes) { throw 'Core archive exceeds size limit' }
   $taskInput = $taskResponse.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
   try {
    # CreateNew prevents overwriting an existing binary or user file.
    $taskOutput = [IO.File]::Open([IO.Path]::GetFullPath($Destination),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    $taskBuffer = [byte[]]::new(65536)
    [long]$taskTotal=0
    while (($taskRead=$taskInput.ReadAsync($taskBuffer,0,$taskBuffer.Length,$taskCancellation.Token).GetAwaiter().GetResult()) -gt 0) {
     $taskTotal += $taskRead
     if ($taskTotal -gt $MaxBytes) { throw 'Core archive exceeds size limit' }
     $taskOutput.Write($taskBuffer,0,$taskRead)
    }
    $taskComplete=$true
   } finally { $taskInput.Dispose() }
   break
  }
 } finally {
  if ($taskOutput) { $taskOutput.Dispose(); if (-not $taskComplete) { Remove-Item -LiteralPath $Destination -Force } }
  if ($taskResponse) { $taskResponse.Dispose() }
  $taskCancellation.Dispose(); $taskClient.Dispose(); $taskHandler.Dispose()
 }
}
