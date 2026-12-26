package core

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// A child launched as the test core must dispatch its command before any
// ordinary test runs (including tests that launch another core).
func TestMain(m *testing.M) {
	if os.Getenv("MAGICPROXY_TEST_CORE") != "1" {
		exe, err := os.Executable()
		if err != nil {
			panic(err)
		}
		data, err := os.ReadFile(exe)
		if err != nil {
			panic(err)
		}
		coreDigest = fmt.Sprintf("%x", sha256.Sum256(data))
		os.Exit(m.Run())
	}
	args := os.Args
	switch args[1] {
	case "version":
		fmt.Println("MagicCore version 0.1.1")
		os.Exit(0)
	case "check":
		if os.Getenv("MAGICPROXY_TEST_INVALID") == "1" {
			fmt.Println("invalid config")
			os.Exit(1)
		}
		os.Exit(0)
	case "run":
		if os.Getenv("MAGICPROXY_TEST_EARLY_EXIT") == "1" {
			os.Exit(1)
		}
		data, err := os.ReadFile(args[3])
		if err != nil {
			os.Exit(1)
		}
		var cfg struct {
			Inbounds []struct {
				Port int `json:"listen_port"`
			} `json:"inbounds"`
		}
		if json.Unmarshal(data, &cfg) != nil || len(cfg.Inbounds) != 1 {
			os.Exit(1)
		}
		listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", cfg.Inbounds[0].Port))
		if err != nil {
			os.Exit(1)
		}
		for {
			conn, err := listener.Accept()
			if err != nil {
				os.Exit(1)
			}
			go func() { defer conn.Close(); var greeting [3]byte; conn.Read(greeting[:]); conn.Write([]byte{5, 0}) }()
		}
	}
	os.Exit(2)
}
func testManager(t *testing.T) (*Manager, []byte, int) {
	t.Helper()
	t.Setenv("MAGICPROXY_TEST_CORE", "1")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	port, err := FreePort()
	if err != nil {
		t.Fatal(err)
	}
	cfg := []byte(fmt.Sprintf(`{"inbounds":[{"listen_port":%d}]}`, port))
	m := &Manager{binPath: exe, workDir: t.TempDir(), expectKill: map[*exec.Cmd]bool{}}
	t.Cleanup(func() { m.Stop() })
	return m, cfg, port
}
func TestReadyStopAndUnexpectedExit(t *testing.T) {
	m, cfg, port := testManager(t)
	exits := make(chan error, 1)
	m.OnExit = func(err error) { exits <- err }
	if err := m.startConfig(cfg, port, probeTarget{}, false); err != nil {
		t.Fatal(err)
	}
	if !m.Running() {
		t.Fatal("not ready after successful start")
	}
	if err := m.Stop(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(m.workDir, "config.json")); !os.IsNotExist(err) {
		t.Fatal("credentials left after stop")
	}
	select {
	case <-exits:
		t.Fatal("deliberate stop emitted exit")
	default:
	}
	if err := m.startConfig(cfg, port, probeTarget{}, false); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	cmd := m.cmd
	m.mu.Unlock()
	cmd.Process.Kill()
	select {
	case <-exits:
	case <-time.After(3 * time.Second):
		t.Fatal("unexpected exit missing")
	}
	if m.Running() {
		t.Fatal("dead process reported running")
	}
	if _, err := os.Stat(filepath.Join(m.workDir, "config.json")); !os.IsNotExist(err) {
		t.Fatal("credentials left after crash")
	}
}
func TestInvalidAndEarlyExitNeverReportReady(t *testing.T) {
	for _, env := range []string{"MAGICPROXY_TEST_INVALID", "MAGICPROXY_TEST_EARLY_EXIT"} {
		t.Run(env, func(t *testing.T) {
			m, cfg, port := testManager(t)
			t.Setenv(env, "1")
			if err := m.startConfig(cfg, port, probeTarget{}, false); err == nil {
				t.Fatal("invalid start succeeded")
			}
			if m.Running() {
				t.Fatal("invalid process reported running")
			}
		})
	}
}
func TestSweepPreservesLiveHost(t *testing.T) {
	parent := t.TempDir()
	live := filepath.Join(parent, fmt.Sprintf("host-%d", os.Getpid()))
	os.Mkdir(live, 0700)
	old := time.Now().Add(-2 * time.Hour)
	os.Chtimes(live, old, old)
	sweepStale(parent, "another")
	if _, err := os.Stat(live); err != nil {
		t.Fatal("live host directory deleted", err)
	}
	unrelated := filepath.Join(parent, "unrelated")
	os.Mkdir(unrelated, 0700)
	os.Chtimes(unrelated, old, old)
	sweepStale(parent, "another")
	if _, err := os.Stat(unrelated); err != nil {
		t.Fatal("unowned directory deleted", err)
	}
}
