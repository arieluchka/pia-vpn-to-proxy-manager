$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$envFile = Join-Path $root ".env.pia"
$sourceConfigDir = Join-Path $root "PIA_ovpn_configs"
$generatedConfigDir = Join-Path $root "generated-ovpn"
$generatedConfigPath = Join-Path $generatedConfigDir "custom.ovpn"

if (-not (Test-Path $envFile)) {
  throw "Missing $envFile"
}

$values = @{}
Get-Content $envFile | ForEach-Object {
  if ($_ -match '^\s*#' -or $_ -match '^\s*$') {
    return
  }

  $parts = $_ -split '=', 2
  if ($parts.Length -eq 2) {
    $values[$parts[0].Trim()] = $parts[1].Trim()
  }
}

$required = @("OPENVPN_USER", "OPENVPN_PASSWORD", "PIA_CONFIG_FILE")
foreach ($key in $required) {
  if (-not $values.ContainsKey($key) -or [string]::IsNullOrWhiteSpace($values[$key])) {
    throw "Missing $key in $envFile"
  }
}

if ($values["OPENVPN_USER"] -like "__SET_*" -or $values["OPENVPN_PASSWORD"] -like "__SET_*") {
  throw "Edit $envFile with your real PIA username and password before starting the service."
}

$sourceConfigPath = Join-Path $sourceConfigDir $values["PIA_CONFIG_FILE"]
if (-not (Test-Path $sourceConfigPath)) {
  throw "Missing PIA config file $sourceConfigPath"
}

$remoteLine = Select-String -Path $sourceConfigPath -Pattern '^remote\s+(\S+)\s+(\d+)\s*$' | Select-Object -First 1
if (-not $remoteLine) {
  throw "Could not find a remote host line in $sourceConfigPath"
}

$hostName = $remoteLine.Matches[0].Groups[1].Value
$port = $remoteLine.Matches[0].Groups[2].Value
$resolvedIp = Resolve-DnsName $hostName -Type A |
  Select-Object -First 1 -ExpandProperty IPAddress

if ([string]::IsNullOrWhiteSpace($resolvedIp)) {
  throw "Could not resolve $hostName to an IPv4 address"
}

New-Item -ItemType Directory -Force -Path $generatedConfigDir | Out-Null

$content = Get-Content $sourceConfigPath
$content = $content | ForEach-Object {
  if ($_ -match '^remote\s+\S+\s+\d+\s*$') {
    "remote $resolvedIp $port"
  } else {
    $_
  }
}

Set-Content -Path $generatedConfigPath -Value $content -Encoding ascii

$values.GetEnumerator() | ForEach-Object {
  [Environment]::SetEnvironmentVariable($_.Key, $_.Value, "Process")
}

docker compose down --remove-orphans
docker compose up -d --build
docker compose ps
