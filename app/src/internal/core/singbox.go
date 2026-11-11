// Package core manages the sing-box child process lifecycle.
package core

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Manager owns at most one running sing-box process.
type Manager struct {
	opMu       sync.Mutex
	checkMu    sync.Mutex
	done       chan struct{}
	ready      bool
	generation uint64
	lastConfig []byte
	mu         sync.Mutex
	binPath    string
	workDir    string
	cmd        *exec.Cmd
	port       int
	startedAt  time.Time
	// Процессы, остановленные нами намеренно (Stop, рестарт под новый конфиг).
	// Их завершение — не событие: расширению уже ответил сам запрос, а событие
	// state{running:false, error:"exit status 1"} заставляло бейдж мигать красным
	// на каждой смене профиля.
	expectKill map[*exec.Cmd]bool

	// OnLog is called for each stdout/stderr line from sing-box.
	OnLog    func(level, line string)
	OnRunLog func(generation uint64, level, line string)
	// OnExit is called when the process exits UNEXPECTEDLY (nil err = clean).
	// Deliberate stops via Stop() do not fire it.
	OnExit func(err error)
}

// NewManager locates the sing-box binary next to the host executable
// (app/bin/ in a development checkout) and prepares a work directory.
func NewManager() (*Manager, error) {
	exePath, err := os.Executable()
	if err != nil {
		return nil, err
	}
	dir := filepath.Dir(exePath)

	candidates := []string{
		filepath.Join(dir, "magicproxy-core.exe"),
		filepath.Join(dir, singBoxName()),
		filepath.Join(dir, "vendor-bin", singBoxName()),
		filepath.Join(dir, "..", "vendor-bin", singBoxName()),
	}
	var bin string
	for _, c := range candidates {
		if _, statErr := os.Stat(c); statErr == nil {
			bin, _ = filepath.Abs(c)
			break
		}
	}
	if bin == "" {
		return nil, fmt.Errorf("sing-box binary not found near %s", dir)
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

func singBoxName() string {
	if isWindows() {
		return "sing-box.exe"
	}
	return "sing-box"
}

// SingBoxPath returns the absolute path to the sing-box binary.
func (m *Manager) SingBoxPath() string { return m.binPath }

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
// The requested port is retried briefly because a just-killed sing-box may not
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

// Version returns the sing-box version string.
func (m *Manager) Version() string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, m.binPath, "version")
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return "unknown"
	}
	// The bundled core and older upstream binaries both report "<name> version <version>".
	line := strings.SplitN(strings.TrimSpace(string(out)), "\n", 2)[0]
	fields := strings.Fields(line)
	if len(fields) >= 3 {
		return fields[2]
	}
	return line
}

// Check validates a config without running it (sing-box check).
func (m *Manager) Check(cfg []byte) error {
	m.checkMu.Lock()
	defer m.checkMu.Unlock()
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
		return fmt.Errorf("config invalid: %s", strings.TrimSpace(string(out)))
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

// Start writes the config and launches sing-box. Any previously running
// instance is stopped first.
func (m *Manager) Start(cfg []byte, port int) error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if err := m.stop(); err != nil {
		return err
	}
	if err := m.Check(cfg); err != nil {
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
		return fmt.Errorf("failed to start sing-box: %w", err)
	}
	done := make(chan struct{})
	m.mu.Lock()
	m.cmd, m.port, m.done, m.ready = cmd, port, done, false
	m.startedAt = time.Now()
	m.generation++
	generation := m.generation
	m.mu.Unlock()
	launched = true
	go m.pump(stdout, cmd, generation)
	go m.pump(stderr, cmd, generation)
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
			return fmt.Errorf("sing-box exited before readiness")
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
					m.lastConfig = append([]byte(nil), cfg...)
					m.mu.Unlock()
					return nil
				}
				m.mu.Unlock()
			}
		}
		time.Sleep(40 * time.Millisecond)
	}
	_ = m.stop()
	return fmt.Errorf("sing-box readiness timeout")
}

func (m *Manager) pump(r interface{ Read([]byte) (int, error) }, cmd *exec.Cmd, generation uint64) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		m.mu.Lock()
		current := m.cmd == cmd
		m.mu.Unlock()
		if !current {
			continue
		}
		line := stripANSI(sc.Text())
		if m.OnRunLog != nil {
			m.OnRunLog(generation, detectLevel(line), line)
		}
		if m.OnLog != nil {
			m.OnLog(detectLevel(line), line)
		}
	}
}

// sing-box colourises its output even when stdout is a pipe rather than a
// terminal, so raw escape sequences would reach the popup's log viewer — the one
// place a user looks when the proxy will not connect — and render as garbage.
var ansiRe = regexp.MustCompile(`\x1b\[[0-9;]*[a-zA-Z]`)

func stripANSI(s string) string { return ansiRe.ReplaceAllString(s, "") }

func detectLevel(line string) string {
	l := strings.ToLower(line)
	switch {
	case strings.Contains(l, "error") || strings.Contains(l, "fatal"):
		return "error"
	case strings.Contains(l, "warn"):
		return "warn"
	default:
		return "info"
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
		return fmt.Errorf("sing-box stop timeout")
	}
}
