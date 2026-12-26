package core

import (
	"os/exec"
	"strings"
	"testing"
)

func TestMagicCoreCheckError(t *testing.T) {
	for output, expected := range map[string]string{
		"ADAPTER_UNAVAILABLE\r\n":       "adapter_unavailable",
		"ADAPTER_UNSUPPORTED":           "adapter_unsupported",
		"UNSUPPORTED_OR_INVALID_CONFIG": "invalid_config",
		"untrusted response":            "invalid_config",
	} {
		if got := ProfileErrorCode(coreCheckError(output), "probe_start"); got != expected {
			t.Errorf("got %s, expected %s", got, expected)
		}
	}
}

func TestMagicCoreDiagnosticsFilter(t *testing.T) {
	const prefix = "MAGICPROXY_DIAGNOSTIC_V1 "
	var logs []string
	m := &Manager{cmd: &exec.Cmd{}, generation: 2, OnLog: func(_, line string) {
		logs = append(logs, line)
	}}
	m.pump(strings.NewReader(prefix+"TLS_FAILED\n"), &exec.Cmd{}, 1, false)
	m.pump(strings.NewReader("untrusted response\n"+prefix+"TCP_DIAL_FAILED extra\n"+
		prefix+"TCP_DIAL_TIMEOUT\n"+prefix+"REALITY_HANDSHAKE_FAILED\n"), m.cmd, 2, false)
	if strings.Join(logs, ",") != "TCP_DIAL_TIMEOUT,REALITY_HANDSHAKE_FAILED" {
		t.Fatal("only allowlisted diagnostics from the active process should be forwarded")
	}
}
