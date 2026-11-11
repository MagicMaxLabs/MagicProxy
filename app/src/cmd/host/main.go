// Command host is the MagicProxy Native Messaging host. Chrome/Brave launches it
// automatically when the extension connects; it manages a sing-box process and
// exposes a local SOCKS5+HTTP endpoint.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"magicproxy/internal/config"
	"magicproxy/internal/core"
	"magicproxy/internal/diag"
	"magicproxy/internal/messaging"
	"magicproxy/internal/updater"
)

// Overridden at build time by CI: -ldflags "-X main.hostVersion=<tag>".
var hostVersion = "0.0.0-dev"

type startPayload struct {
	Profile  config.Profile `json:"profile"`
	Inbound  config.Inbound `json:"inbound"`
	Routing  config.Routing `json:"routing"`
	LogLevel string         `json:"logLevel"`
}

func main() {
	conn := messaging.NewConn(os.Stdin, os.Stdout)

	// Before anything is spawned: make the operating system responsible for
	// killing sing-box when this host dies. Stop() only covers the orderly exits.
	// Строки хоста — по-английски: это диагностика, она попадает в логи и в
	// отчёты об ошибках. Единственная строка ДЛЯ человека (подсказка про TUN)
	// имеет стабильный префикс, по которому расширение показывает её на языке
	// пользователя.
	if err := core.ConfineChildren(); err != nil {
		_ = conn.Emit("log", map[string]any{
			"level": "warn",
			"line": "MagicProxy: could not confine the core to the host process (" + err.Error() +
				"); if the host dies abnormally, sing-box may stay in memory",
		})
	}

	mgr, err := core.NewManager()
	if err != nil {
		// We can still speak the protocol; report the failure on first request.
		runWithoutCore(conn, err)
		return
	}

	// Forward sing-box logs and exit events to the extension.
	//
	// When a failure looks like another client's TUN mode capturing our own
	// outbound connection, append a plain-language explanation. The core's message
	// ("reality verification failed") is accurate but gives the user no way to
	// guess the real cause, and this is a common setup: our audience frequently
	// already runs Clash/Hiddify/v2rayN.
	var hintMu sync.Mutex
	var hintGeneration uint64
	hintedThisRun := false
	mgr.OnRunLog = func(generation uint64, level, line string) {
		hintMu.Lock()
		defer hintMu.Unlock()
		if generation < hintGeneration {
			return
		}
		if generation != hintGeneration {
			hintGeneration = generation
			hintedThisRun = false
		}
		_ = conn.Emit("log", map[string]any{"level": level, "line": line})
		if hintedThisRun || !diag.LooksLikeDoubleProxying(line) {
			return
		}
		if adapters := diag.ActiveTunnelAdapters(); len(adapters) > 0 {
			hintedThisRun = true
			// Формат зафиксирован: расширение узнаёт эту строку по префиксу
			// "MagicProxy: active TUN adapter detected (" и подменяет её
			// переводом (см. TUN_HINT_RE в service-worker.js). Менять текст —
			// только вместе с тем регулярным выражением.
			_ = conn.Emit("log", map[string]any{
				"level": "error",
				"line": "MagicProxy: active TUN adapter detected (" + strings.Join(adapters, ", ") +
					"). Another proxy client is capturing all system traffic, including our " +
					"connection to your server — double proxying breaks the handshake. Switch " +
					"that client to plain proxy mode or add your server's address to its bypass list.",
			})
		}
	}
	mgr.OnExit = func(err error) {
		payload := map[string]any{"running": false}
		if err != nil {
			payload["error"] = err.Error()
		}
		_ = conn.Emit("state", payload)
	}

	// Keep lifecycle commands in wire order while checks run independently and
	// the framing reader remains available for ping/status/cancelUpdate.
	lifecycle := make(chan *messaging.Request, 16)
	background.Add(1)
	go func() {
		defer background.Done()
		for req := range lifecycle {
			if hostContext.Err() != nil {
				continue
			}
			handle(conn, mgr, req)
		}
	}()
	for {
		req, err := conn.Read()
		if err != nil {
			if errors.Is(err, io.EOF) {
				break // extension disconnected: Chrome will terminate us
			}
			break
		}
		if req.Type == "start" || req.Type == "stop" {
			select {
			case lifecycle <- req:
			default:
				_ = conn.RespondErrorCode(req.ID, "host_error", errors.New("lifecycle queue is full"))
			}
		} else if req.Type == "version" || req.Type == "test" || req.Type == "checkConnection" || req.Type == "networkAdapters" {
			background.Add(1)
			go func(req *messaging.Request) { defer background.Done(); handle(conn, mgr, req) }(req)
		} else {
			handle(conn, mgr, req)
		}
	}

	hostCancel()
	close(lifecycle)
	background.Wait()
	_ = mgr.Stop()
	// Конфиг с паролями не должен переживать процесс, который его написал.
	mgr.Cleanup()
}

// updateBusy предотвращает два одновременных updateCore: команды выполняются в
// горутинах (см. handle), и без замка второй клик по кнопке гонялся бы с первым
// за один и тот же .exe.
var updateBusy atomic.Bool

// A probe may hold a second copy of the core binary open on Windows.
var coreFileUse sync.Mutex
var background sync.WaitGroup
var hostContext, hostCancel = context.WithCancel(context.Background())
var updateMu sync.Mutex
var updateCancel context.CancelFunc

func handle(conn *messaging.Conn, mgr *core.Manager, req *messaging.Request) {
	switch req.Type {
	case "ping":
		_ = conn.Respond(req.ID, map[string]any{"pong": true, "coreUpdateApproved": updater.ApprovedForDistribution})

	case "networkAdapters":
		names, err := core.NetworkAdapters(hostContext)
		if err != nil {
			_ = conn.RespondErrorCode(req.ID, "adapter_list_failed", err)
			return
		}
		_ = conn.Respond(req.ID, map[string]any{"names": names})

	case "checkNetworkAdapter":
		var payload struct {
			Name string `json:"name"`
		}
		if err := json.Unmarshal(req.Payload, &payload); err != nil {
			_ = conn.RespondErrorCode(req.ID, "invalid_config", err)
			return
		}
		adapter, err := net.InterfaceByName(payload.Name)
		if err != nil || adapter.Flags&net.FlagUp == 0 || adapter.Flags&net.FlagLoopback != 0 {
			_ = conn.RespondErrorCode(req.ID, "adapter_unavailable", errors.New("selected network adapter is unavailable"))
			return
		}
		_ = conn.Respond(req.ID, map[string]any{"available": true})

	case "version":
		_ = conn.Respond(req.ID, map[string]any{
			"host":    hostVersion,
			"singbox": mgr.Version(),
		})

	case "status":
		running, port, uptime := mgr.Status()
		_ = conn.Respond(req.ID, map[string]any{
			"running":   running,
			"port":      port,
			"uptimeSec": uptime,
		})

	case "test":
		var p struct {
			Profile config.Profile `json:"profile"`
		}
		if err := json.Unmarshal(req.Payload, &p); err != nil {
			_ = conn.RespondErrorCode(req.ID, "invalid_config", err)
			return
		}
		cfg, err := config.Build(&p.Profile, config.Inbound{Listen: "127.0.0.1", Port: 1080}, config.Routing{}, "warn")
		if err != nil {
			_ = conn.RespondErrorCode(req.ID, "invalid_config", err)
			return
		}
		if err := mgr.Check(cfg); err != nil {
			_ = conn.RespondErrorCode(req.ID, "invalid_config", err)
			return
		}
		_ = conn.Respond(req.ID, map[string]any{"valid": true})

	case "checkConnection":
		var p struct {
			Profile    config.Profile `json:"profile"`
			ActiveOnly bool           `json:"activeOnly"`
		}
		if err := json.Unmarshal(req.Payload, &p); err != nil {
			_ = conn.RespondErrorCode(req.ID, "invalid_config", err)
			return
		}
		if !coreFileUse.TryLock() {
			_ = conn.Respond(req.ID, core.ConnectionCheck{Code: "probe_busy"})
			return
		}
		defer coreFileUse.Unlock()
		_ = conn.Respond(req.ID, mgr.CheckConnection(hostContext, p.Profile, p.ActiveOnly))

	case "start":
		if updateBusy.Load() {
			_ = conn.RespondErrorCode(req.ID, "update_busy", errors.New("core update already in progress"))
			return
		}
		var pl startPayload
		if err := json.Unmarshal(req.Payload, &pl); err != nil {
			_ = conn.RespondErrorCode(req.ID, "core_start_failed", err)
			return
		}
		// Stop any current instance first so it releases its port — otherwise
		// ResolvePort would see the requested port as taken and pick a new one.
		_ = mgr.Stop()
		// Reuse the requested port when free (stable across restarts), else pick a
		// fresh one and report it back so the extension can re-point chrome.proxy.
		port, err := core.ResolvePort(pl.Inbound.Port)
		if err != nil {
			_ = conn.RespondErrorCode(req.ID, "core_start_failed", err)
			return
		}
		listen := pl.Inbound.Listen
		if listen == "" {
			listen = "127.0.0.1"
		}
		// LogLevel was previously declared and then never used, so the level stayed
		// hardcoded at "info" — which logs every connection's hostname.
		cfg, err := config.Build(&pl.Profile, config.Inbound{Listen: listen, Port: port}, pl.Routing, pl.LogLevel)
		if err != nil {
			_ = conn.RespondErrorCode(req.ID, "core_start_failed", err)
			return
		}
		if err := mgr.Start(cfg, port); err != nil {
			_ = conn.RespondErrorCode(req.ID, "core_start_failed", err)
			return
		}
		_ = conn.Respond(req.ID, map[string]any{
			"listen": listen,
			"port":   port,
			"socks":  true,
			"http":   true,
		})

	case "stop":
		if err := mgr.Stop(); err != nil {
			_ = conn.RespondErrorCode(req.ID, "core_stop_failed", err)
			return
		}
		_ = conn.Respond(req.ID, map[string]any{"stopped": true})

	// Обе команды обновления ходят в сеть и выполняются в горутине: handle()
	// вызывается из единственного цикла чтения, и синхронный сетевой запрос
	// (даже с таймаутом — это десятки секунд) молчал бы на ping/status/stop,
	// то есть ломал всю механику живучести. Запись в Conn под мьютексом,
	// параллельные ответы безопасны.
	case "checkUpdate":
		background.Add(1)
		go func(id string) {
			defer background.Done()
			current := updater.NormalizeVersion(mgr.Version())
			if !updater.ApprovedForDistribution {
				_ = conn.Respond(id, map[string]any{"current": current, "approved": updater.ApprovedVersion, "policyReady": false, "updateAvailable": false})
				return
			}
			tag, url, err := updater.LatestSingBox()
			if err != nil {
				_ = conn.RespondErrorCode(id, "update_failed", err)
				return
			}
			latest := updater.NormalizeVersion(tag)
			_ = conn.Respond(id, map[string]any{
				"current":         current,
				"latest":          latest,
				"updateAvailable": current != "" && current != updater.ApprovedVersion,
				"approved":        updater.ApprovedVersion,
				"policyReady":     true,
				"downloadUrl":     url,
			})
		}(req.ID)

	case "cancelUpdate":
		updateMu.Lock()
		if updateCancel != nil {
			updateCancel()
		}
		updateMu.Unlock()
		_ = conn.Respond(req.ID, map[string]any{"cancelled": true})
	case "updateCore":
		if !updater.ApprovedForDistribution {
			_ = conn.RespondErrorCode(req.ID, "update_not_approved", errors.New("core distribution approval is pending security acceptance"))
			return
		}
		if !coreFileUse.TryLock() {
			_ = conn.RespondErrorCode(req.ID, "update_busy", errors.New("core update already in progress"))
			return
		}
		updateBusy.Store(true)
		ctx, cancel := context.WithTimeout(hostContext, 12*time.Minute)
		updateMu.Lock()
		updateCancel = cancel
		updateMu.Unlock()
		background.Add(1)
		go func(id string) {
			defer background.Done()
			defer coreFileUse.Unlock()
			defer func() { cancel(); updateMu.Lock(); updateCancel = nil; updateMu.Unlock(); updateBusy.Store(false) }()
			cfg := mgr.LastConfig()
			if len(cfg) == 0 {
				var err error
				cfg, err = config.Build(&config.Profile{Type: "socks", Server: "127.0.0.1", Port: 9}, config.Inbound{Listen: "127.0.0.1", Port: 1080}, config.Routing{}, "warn")
				if err != nil {
					_ = conn.RespondErrorCode(id, "update_failed", err)
					return
				}
			}
			if err := mgr.Stop(); err != nil {
				_ = conn.RespondErrorCode(id, "update_failed", err)
				return
			}
			err := updater.InstallApproved(ctx, mgr.SingBoxPath(), func(path string) error {
				if err := ctx.Err(); err != nil {
					return err
				}
				return core.ProbeBinary(path, updater.ApprovedVersion, cfg)
			})
			if err != nil {
				_ = conn.RespondErrorCode(id, "update_failed", err)
				return
			}
			_ = conn.Respond(id, map[string]any{"updated": true, "version": updater.ApprovedVersion})
		}(req.ID)

	default:
		_ = conn.RespondError(req.ID, errors.New("unknown request type: "+req.Type))
	}
}

// runWithoutCore keeps the protocol alive but fails every actionable request
// with the initialization error (e.g. sing-box binary missing).
func runWithoutCore(conn *messaging.Conn, initErr error) {
	for {
		req, err := conn.Read()
		if err != nil {
			return
		}
		switch req.Type {
		case "ping":
			_ = conn.Respond(req.ID, map[string]any{"pong": true})
		case "version":
			_ = conn.Respond(req.ID, map[string]any{"host": hostVersion, "singbox": "unavailable"})
		default:
			_ = conn.RespondErrorCode(req.ID, "core_missing", initErr)
		}
	}
}
