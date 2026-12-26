package core

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

type AdapterList struct {
	Names    []string `json:"names"`
	Ethernet string   `json:"ethernet"`
}

// NetworkAdapters keeps the full manual list, including Wi-Fi. Windows reports
// the interface type independently of the display name and the user's locale.
func NetworkAdapters(ctx context.Context) (AdapterList, error) {
	result := AdapterList{Names: []string{}}
	if !isWindows() {
		return result, nil
	}
	systemRoot := os.Getenv("SystemRoot")
	if systemRoot == "" {
		return result, errors.New("Windows system directory is unavailable")
	}
	// Loading the Windows networking module can take several seconds on a cold machine.
	// Keep the timeout below the extension’s 15-second Native Messaging deadline.
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	powershell := filepath.Join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	const script = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$adapters = @(Get-NetAdapter | Where-Object { $_.HardwareInterface -and $_.Status -eq "Up" } | Sort-Object ifIndex)
$wired = @($adapters | Where-Object InterfaceType -eq 6)
if ($wired.Count -gt 1) {
  $routes = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
    Where-Object { $_.InterfaceIndex -in $wired.ifIndex } |
    Sort-Object @{Expression={$_.RouteMetric + $_.InterfaceMetric}}, InterfaceIndex
  if ($routes) { $wired = @($wired | Where-Object ifIndex -eq $routes[0].InterfaceIndex) }
}
$names = @($adapters | Sort-Object Name | Select-Object -ExpandProperty Name)
ConvertTo-Json -InputObject @{ names = $names; ethernet = [string]$wired[0].Name } -Compress`
	cmd := exec.CommandContext(ctx, powershell, "-NoProfile", "-NonInteractive", "-Command", script)
	hideWindow(cmd)
	output, err := cmd.Output()
	if err != nil {
		return result, err
	}
	if err := json.Unmarshal(output, &result); err != nil {
		return result, err
	}
	return result, nil
}
