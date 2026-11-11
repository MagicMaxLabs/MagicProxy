package core

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"time"
)

// NetworkAdapters lists active physical Windows adapters by the name sing-box uses.
func NetworkAdapters(ctx context.Context) ([]string, error) {
	names := []string{}
	if !isWindows() {
		return names, nil
	}
	systemRoot := os.Getenv("SystemRoot")
	if systemRoot == "" {
		return nil, errors.New("Windows system directory is unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	powershell := filepath.Join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	const script = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$names = @(Get-NetAdapter -Physical | Where-Object Status -eq Up | Select-Object -ExpandProperty Name)
ConvertTo-Json -InputObject $names -Compress`
	cmd := exec.CommandContext(ctx, powershell, "-NoProfile", "-NonInteractive", "-Command", script)
	hideWindow(cmd)
	output, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(output, &names); err != nil {
		return nil, err
	}
	sort.Strings(names)
	return names, nil
}
