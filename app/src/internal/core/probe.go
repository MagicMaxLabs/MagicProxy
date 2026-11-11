package core

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
)

func (m *Manager) LastConfig() []byte {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]byte(nil), m.lastConfig...)
}

// Probe uses its own process, port and config directory. It never registers a host
// or modifies the browser's proxy, and removes credentials after every outcome.
func ProbeBinary(path, expectedVersion string, cfg []byte) error {
	dir, err := os.MkdirTemp("", "magicproxy-probe-")
	if err != nil {
		return err
	}
	m := &Manager{binPath: path, workDir: dir, expectKill: map[*exec.Cmd]bool{}}
	defer m.Cleanup()
	defer m.Stop()
	if m.Version() != expectedVersion {
		return fmt.Errorf("candidate version differs from approval")
	}
	port, err := FreePort()
	if err != nil {
		return err
	}
	var document map[string]any
	if err := json.Unmarshal(cfg, &document); err != nil {
		return err
	}
	inbounds, ok := document["inbounds"].([]any)
	if !ok || len(inbounds) != 1 {
		return fmt.Errorf("invalid probe inbound")
	}
	inbound, ok := inbounds[0].(map[string]any)
	if !ok {
		return fmt.Errorf("invalid probe inbound")
	}
	inbound["listen"] = "127.0.0.1"
	inbound["listen_port"] = port
	cfg, err = json.Marshal(document)
	if err != nil {
		return err
	}
	return m.Start(cfg, port)
}
