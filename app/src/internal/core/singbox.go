// Package core manages the MagicCore child process lifecycle.
package core

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"magicproxy/internal/config"
)

// Manager owns at most one running MagicCore process.
type Manager struct {
	opMu        sync.Mutex
	checkMu     sync.Mutex
	done        chan struct{}
	ready       bool
	generation  uint64
	probeTarget probeTarget
	mu          sync.Mutex
	binPath     string
	workDir     string
	cmd         *exec.Cmd
	port        int
	startedAt   time.Time
	traffic     *TrafficSample
	trafficAt   time.Time
	// Процессы, остановленные нами намеренно (Stop, рестарт под новый конфиг).
	// Их завершение — не событие: расширению уже ответил сам запрос, а событие
	// state{running:false, error:"exit status 1"} заставляло бейдж мигать красным
	// на каждой смене профиля.
	expectKill map[*exec.Cmd]bool

	// OnLog is called for each stdout/stderr line from MagicCore.
	OnLog    func(level, line string)
	OnRunLog func(generation uint64, level, line string)
	// OnExit is called when the process exits UNEXPECTEDLY (nil err = clean).
	// Deliberate stops via Stop() do not fire it.
	OnExit func(err error)
}

// NewManager locates the MagicCore binary next to the host executable
// (app/bin/ in a development checkout) and prepares a work directory.
func NewManager() (*Manager, error) {
	exePath, err := os.Executable()
	if err != nil {
		return nil, err
	}
	dir := filepath.Dir(exePath)

	bin := filepath.Join(dir, "magicproxy-core.exe")
	if err := verifyCore(bin); err != nil {
		return nil, err
	}

	// Свой каталог на процесс. Общий %TEMP%\magicproxy\config.json давал гонку:
	// хосты двух профилей браузера затирали конфиги друг друга. Заодно каждый
	// хост убирает за собой ровно свой каталог (см. Cleanup) — конфиг с паролями
	// не должен переживать процесс, который его написал.
	parent := filepath.Join(os.TempDir(), "magicproxy")
	workDir := filepath.Join(parent, fmt.Sprintf("host-%d", os.Getpid()))
	if err := os.MkdirAll(workDir, 0o700); err != nil {
		return nil, err
	}
	sweepStale(parent, filepath.Base(workDir))
	return &Manager{binPath: bin, workDir: workDir, expectKill: map[*exec.Cmd]bool{}}, nil
}

// sweepStale удаляет из родительского каталога чужие записи старше часа: осиротевшие
// каталоги упавших хостов и config.json старой (общей) раскладки. Порог по времени —
// защита от гонки с живым хостом соседнего профиля браузера, который мог только что
// записать конфиг и ещё не запустить ядро. Час спустя конфиг либо давно прочитан,
// либо его хост мёртв.
func sweepStale(parent, keep string) {
	entries, err := os.ReadDir(parent)
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-1 * time.Hour)
	for _, e := range entries {
		if e.Name() == keep {
			continue
		}
		if e.Type()&os.ModeSymlink != 0 || !e.IsDir() || !strings.HasPrefix(e.Name(), "host-") {
			continue
		}
		pid, parseErr := strconv.Atoi(strings.TrimPrefix(e.Name(), "host-"))
		if parseErr != nil || pid <= 0 || processAlive(pid) {
			continue
		}
		info, err := e.Info()
		if err != nil || info.ModTime().After(cutoff) {
			continue
		}
		_ = os.RemoveAll(filepath.Join(parent, e.Name()))
	}
}

// Cleanup удаляет рабочий каталог хоста вместе с конфигом. Вызывается при выходе;
// пока ядро живо, вызывать нельзя (Stop его уже убил — см. main).
func (m *Manager) Cleanup() {
	m.mu.Lock()
	dir := m.workDir
	m.mu.Unlock()
	if dir != "" {
		_ = os.RemoveAll(dir)
	}
}

// FreePort asks the OS for an available TCP port on 127.0.0.1.
func FreePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

// ResolvePort keeps the inbound port stable across restarts: it reuses the
// requested port when it's free, and only falls back to a fresh free port if
// that one is taken. A stable port means chrome.proxy rarely needs re-pointing.
// The requested port is retried briefly because a just-killed MagicCore may not
// have released its socket yet.
func ResolvePort(requested int) (int, error) {
	if requested > 0 {
		addr := fmt.Sprintf("127.0.0.1:%d", requested)
		for attempt := 0; attempt < 5; attempt++ {
			l, err := net.Listen("tcp", addr)
			if err == nil {
				l.Close()
				return requested, nil
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	return FreePort()
}

// Version returns the MagicCore version string.
func (m *Manager) Version() string {
	if verifyCore(m.binPath) != nil {
		return "unavailable"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, m.binPath, "version")
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return "unknown"
	}
	fields := strings.Fields(string(out))
	if len(fields) != 3 || fields[0] != "MagicCore" || fields[1] != "version" {
		return "unknown"
	}
	return fields[2]
}

var errInvalidConfig = errors.New("config invalid")

// Check validates a config without running it (MagicCore check).
func (m *Manager) Check(cfg []byte) error {
	m.checkMu.Lock()
	defer m.checkMu.Unlock()
	if err := verifyCore(m.binPath); err != nil {
		return err
	}
	// Каталог может исчезнуть под ногами: sweepStale чужого хоста считает нас
	// устаревшими после часа тишины (mtime каталога — это время последнего
	// Start). Пересоздание перед записью самовосстанавливает и этот случай, и
	// любую другую внешнюю чистку %TEMP%.
	if err := os.MkdirAll(m.workDir, 0o700); err != nil {
		return err
	}
	path := filepath.Join(m.workDir, "check.json")
	defer os.Remove(path)
	if err := os.WriteFile(path, cfg, 0o600); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, m.binPath, "check", "-c", path)
	hideWindow(cmd)
	out, err := cmd.CombinedOutput()
	// Проверяемый профиль несёт те же пароли, что и рабочий конфиг; после check
	// файлу на диске делать нечего.
	if err != nil {
		if _, rejected := err.(*exec.ExitError); rejected && ctx.Err() == nil {
			return coreCheckError(string(out))
		}
		return fmt.Errorf("core check failed: %w", err)
	}
	return nil
}

// Running reports whether a process is currently active.
func (m *Manager) Running() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.cmd != nil && m.ready
}

// Status returns running state, port, and uptime seconds.
func (m *Manager) Status() (bool, int, int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cmd == nil || !m.ready {
		return false, 0, 0
	}
	return true, m.port, int(time.Since(m.startedAt).Seconds())
}

// Single-outbound TCP bindings go directly to MagicCore. Never drop a
// requested binding for packet transports or a chain of outbounds.
func buildProfile(profile config.Profile, port int, routing config.Routing, level string) ([]byte, error) {
	if profile.BindInterface != "" {
		if profile.ShadowTLS != nil || (profile.Transport != nil && profile.Transport.Type == "quic") {
			return nil, errAdapterUnsupported
		}
		switch profile.Type {
		case "wireguard", "tuic", "hysteria", "hysteria2":
			return nil, errAdapterUnsupported
		}
	}
	return config.Build(&profile, config.Inbound{Port: port}, routing, level)
}

func (m *Manager) CheckProfile(profile config.Profile, routing config.Routing) error {
	cfg, err := buildProfile(profile, 1080, routing, "warn")
	if err != nil {
		return err
	}
	return m.Check(cfg)
}

// StartProfile launches the local browser proxy. A diagnostic request may use
// this connection only after this exact configuration has reached readiness.
func (m *Manager) StartProfile(profile config.Profile, port int, routing config.Routing, logLevel string) error {
	fingerprint, err := config.ConnectionFingerprint(&profile)
	if err != nil {
		return err
	}
	cfg, err := buildProfile(profile, port, routing, logLevel)
	if err != nil {
		return err
	}
	target := probeTarget{
		fingerprint: fingerprint,
		wireGuard:   profile.Type == "wireguard",
		proxyRoute:  routing.Final != "direct" && len(routing.Rules) == 0,
	}
	return m.startConfig(cfg, port, target, true)
}

func (m *Manager) startConfig(cfg []byte, port int, target probeTarget, reportTraffic bool) error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	// A rejected configuration must leave the current listener and session intact.
	if err := m.Check(cfg); err != nil {
		return err
	}
	if err := verifyCore(m.binPath); err != nil {
		return err
	}
	if err := m.stop(); err != nil {
		return err
	}
	if err := os.MkdirAll(m.workDir, 0o700); err != nil {
		return err
	}
	path := filepath.Join(m.workDir, "config.json")
	if err := os.WriteFile(path, cfg, 0o600); err != nil {
		return err
	}
	launched := false
	defer func() {
		if !launched {
			_ = os.Remove(path)
		}
	}()
	cmd := exec.Command(m.binPath, "run", "-c", path)
	cmd.Dir = m.workDir
	if reportTraffic {
		cmd.Env = append(cmd.Environ(), "MAGICPROXY_TRAFFIC=1")
	}
	cmd.Env = append(cmd.Environ(), "MAGICPROXY_DIAGNOSTICS=1")
	hideWindow(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start MagicCore: %w", err)
	}
	done := make(chan struct{})
	m.mu.Lock()
	m.cmd, m.port, m.done, m.ready = cmd, port, done, false
	m.startedAt = time.Now()
	m.traffic = nil
	m.generation++
	generation := m.generation
	m.mu.Unlock()
	launched = true
	go m.pump(stdout, cmd, generation, reportTraffic)
	go m.pump(stderr, cmd, generation, false)
	go func() {
		waitErr := cmd.Wait()
		m.mu.Lock()
		deliberate := m.expectKill[cmd]
		delete(m.expectKill, cmd)
		current := m.cmd == cmd
		wasReady := m.ready
		if current {
			m.cmd = nil
			m.port = 0
			m.ready = false
			_ = os.Remove(path)
		}
		m.mu.Unlock()
		close(done)
		if current && wasReady && !deliberate && m.OnExit != nil {
			m.OnExit(waitErr)
		}
	}()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case <-done:
			return fmt.Errorf("MagicCore exited before readiness")
		default:
		}
		conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 100*time.Millisecond)
		if err == nil {
			_ = conn.SetDeadline(time.Now().Add(200 * time.Millisecond))
			_, err = conn.Write([]byte{5, 1, 0})
			var reply [2]byte
			if err == nil {
				_, err = io.ReadFull(conn, reply[:])
			}
			_ = conn.Close()
			if err == nil && reply == [2]byte{5, 0} && time.Since(m.startedAt) >= 300*time.Millisecond {
				m.mu.Lock()
				if m.cmd == cmd {
					m.ready = true
					m.probeTarget = target
					m.mu.Unlock()
					return nil
				}
				m.mu.Unlock()
			}
		}
		time.Sleep(40 * time.Millisecond)
	}
	_ = m.stop()
	return fmt.Errorf("MagicCore readiness timeout")
}

func (m *Manager) pump(r io.Reader, cmd *exec.Cmd, generation uint64, readTraffic bool) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		if readTraffic && strings.HasPrefix(sc.Text(), trafficPrefix) {
			m.recordTraffic(cmd, sc.Text())
			continue
		}
		m.mu.Lock()
		current := m.cmd == cmd
		m.mu.Unlock()
		if !current {
			continue
		}
		line := coreDiagnostic(sc.Text())
		if line == "" {
			continue
		}
		level := "warn"
		if m.OnRunLog != nil {
			m.OnRunLog(generation, level, line)
		}
		if m.OnLog != nil {
			m.OnLog(level, line)
		}
	}
}

// Stop terminates the running process, if any.
func (m *Manager) Stop() error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	return m.stop()
}
func (m *Manager) stop() error {
	m.mu.Lock()
	cmd, done := m.cmd, m.done
	if cmd == nil {
		m.mu.Unlock()
		return nil
	}
	m.expectKill[cmd] = true
	m.ready = false
	m.mu.Unlock()
	err := cmd.Process.Kill()
	select {
	case <-done:
		_ = os.Remove(filepath.Join(m.workDir, "config.json"))
		if err == os.ErrProcessDone {
			return nil
		}
		return err
	case <-time.After(5 * time.Second):
		return fmt.Errorf("MagicCore stop timeout")
	}
}
