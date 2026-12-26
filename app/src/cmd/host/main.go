// Command host is the MagicProxy Native Messaging host. Chrome/Brave launches it
// automatically when the extension connects; it manages a MagicCore process and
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

	"magicproxy/internal/browserclock"
	"magicproxy/internal/config"
	"magicproxy/internal/core"
	"magicproxy/internal/diag"
	"magicproxy/internal/messaging"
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
	// killing MagicCore when this host dies. Stop() only covers the orderly exits.
	// Строки хоста — по-английски: это диагностика, она попадает в логи и в
	// отчёты об ошибках. Единственная строка ДЛЯ человека (подсказка про TUN)
	// имеет стабильный префикс, по которому расширение показывает её на языке
	// пользователя.
	if err := core.ConfineChildren(); err != nil {
		_ = conn.Emit("log", map[string]any{
			"level": "warn",
			"line": "MagicProxy: could not confine the core to the host process (" + err.Error() +
				"); if the host dies abnormally, MagicCore may stay in memory",
		})
	}

	mgr, err := core.NewManager()
	if err != nil {
		// We can still speak the protocol; report the failure on first request.
		runWithoutCore(conn, err)
		return
	}

	// Forward MagicCore logs and exit events to the extension.
	//
	// When a handshake fails and a TUN adapter is active, point the user to
	// routing settings. Neither observation establishes the connection's route.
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
					"). The handshake failed. The TUN adapter may affect the route to your proxy server. " +
					"Check the selected adapter and the VPN client's routing rules.",
			})
		}
	}
	mgr.OnExit = func(err error) {
		browserTimeZone.Stop()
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
		if req.Type == "start" || req.Type == "stop" || req.Type == "browserClockStart" || req.Type == "browserClockStop" {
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
	browserTimeZone.Stop()
	_ = mgr.Stop()
	// Конфиг с паролями не должен переживать процесс, который его написал.
	mgr.Cleanup()
}

// A probe may hold a second copy of the core binary open on Windows.
var coreFileUse sync.Mutex
var background sync.WaitGroup
var hostContext, hostCancel = context.WithCancel(context.Background())
var browserTimeZone browserclock.Session

func handle(conn *messaging.Conn, mgr *core.Manager, req *messaging.Request) {
	switch req.Type {
	case "ping":
		_ = conn.Respond(req.ID, map[string]any{"pong": true, "coreUpdateApproved": false})

	case "networkAdapters":
		adapters, err := core.NetworkAdapters(hostContext)
		if err != nil {
			_ = conn.RespondErrorCode(req.ID, "adapter_list_failed", err)
			return
		}
		_ = conn.Respond(req.ID, adapters)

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
		// Preserve the wire field understood by earlier store extensions.
		_ = conn.Respond(req.ID, map[string]any{"host": hostVersion, "engine": "MagicCore", "singbox": mgr.Version()})

	case "status":
		running, port, uptime := mgr.Status()
		_ = conn.Respond(req.ID, map[string]any{
			"running":   running,
			"port":      port,
			"uptimeSec": uptime,
			"traffic":   mgr.Traffic(),
		})

	case "test":
		var p struct {
			Profile config.Profile `json:"profile"`
			Routing config.Routing `json:"routing"`
		}
		if err := json.Unmarshal(req.Payload, &p); err != nil {
			_ = conn.RespondErrorCode(req.ID, "invalid_config", err)
			return
		}
		if err := mgr.CheckProfile(p.Profile, p.Routing); err != nil {
			_ = conn.RespondErrorCode(req.ID, core.ProfileErrorCode(err, "invalid_config"), err)
			return
		}
		_ = conn.Respond(req.ID, map[string]any{"valid": true})

	case "checkConnection":
		var p struct {
			Profile    config.Profile `json:"profile"`
			ActiveOnly bool           `json:"activeOnly"`
			TimeZone   bool           `json:"timeZone"`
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
		if p.TimeZone {
			_ = conn.Respond(req.ID, mgr.CheckEnvironment(hostContext, p.Profile))
		} else {
			_ = conn.Respond(req.ID, mgr.CheckConnection(hostContext, p.Profile, p.ActiveOnly))
		}

	case "start":
		var pl startPayload
		if err := json.Unmarshal(req.Payload, &pl); err != nil {
			_ = conn.RespondErrorCode(req.ID, "core_start_failed", err)
			return
		}
		const listen = "127.0.0.1"
		if pl.Inbound.Listen != "" && pl.Inbound.Listen != listen {
			_ = conn.RespondErrorCode(req.ID, "core_start_failed", errors.New("the browser proxy must listen on IPv4 loopback"))
			return
		}
		// Manager checks the replacement before releasing its own socket.
		// Do not mistake that socket for a port occupied by another application.
		running, currentPort, _ := mgr.Status()
		port := pl.Inbound.Port
		if !running || port != currentPort {
			var err error
			port, err = core.ResolvePort(port)
			if err != nil {
				_ = conn.RespondErrorCode(req.ID, "core_start_failed", err)
				return
			}
		}
		// LogLevel was previously declared and then never used, so the level stayed
		// hardcoded at "info" — which logs every connection's hostname.
		if err := mgr.StartProfile(pl.Profile, port, pl.Routing, pl.LogLevel); err != nil {
			_ = conn.RespondErrorCode(req.ID, core.ProfileErrorCode(err, "core_start_failed"), err)
			return
		}
		browserTimeZone.Stop()
		_ = conn.Respond(req.ID, map[string]any{
			"listen": listen,
			"port":   port,
			"socks":  true,
			"http":   true,
		})

	case "stop":
		browserTimeZone.Stop()
		if err := mgr.Stop(); err != nil {
			_ = conn.RespondErrorCode(req.ID, "core_stop_failed", err)
			return
		}
		_ = conn.Respond(req.ID, map[string]any{"stopped": true})

	case "browserClockStart":
		var payload browserclock.Request
		if err := json.Unmarshal(req.Payload, &payload); err != nil {
			_ = conn.RespondErrorCode(req.ID, "browser_clock_failed", err)
			return
		}
		running, _, _ := mgr.Status()
		if !running {
			_ = conn.RespondErrorCode(req.ID, "browser_clock_failed", errors.New("active proxy core required"))
			return
		}
		err := browserTimeZone.Begin(hostContext, payload, func(reading browserclock.Reading, err error) {
			if err != nil {
				code := "browser_clock_failed"
				switch {
				case errors.Is(err, browserclock.ErrEndpointUnavailable):
					code = "browser_clock_endpoint"
				case errors.Is(err, browserclock.ErrApprovalDenied):
					code = "browser_clock_denied"
				case errors.Is(err, browserclock.ErrApprovalTimeout):
					code = "browser_clock_timeout"
				}
				_ = conn.RespondErrorCode(req.ID, code, err)
				return
			}
			_ = conn.Respond(req.ID, map[string]any{"active": true, "reading": reading})
		}, func(err error) {
			reason := "browser_clock_interrupted"
			var networkError net.Error
			if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &networkError) && networkError.Timeout()) {
				reason = "browser_clock_timeout"
			}
			_ = conn.Emit("browserClockEnded", map[string]string{"marker": payload.Marker, "reason": reason})
		})
		if err != nil {
			_ = conn.RespondErrorCode(req.ID, "browser_clock_failed", err)
			return
		}
		if running, _, _ := mgr.Status(); !running {
			browserTimeZone.Stop()
		}

	case "browserClockStop":
		browserTimeZone.Stop()
		_ = conn.Respond(req.ID, map[string]any{"active": false})

	case "browserClockStatus":
		_ = conn.Respond(req.ID, map[string]any{"active": browserTimeZone.Active()})

	// A compatible host and engine are installed together, never via a separate updater.
	case "checkUpdate":
		_ = conn.Respond(req.ID, map[string]any{"current": mgr.Version(), "engine": "MagicCore", "policyReady": false, "updateAvailable": false})
	case "cancelUpdate":
		_ = conn.Respond(req.ID, map[string]any{"cancelled": true})
	case "updateCore":
		_ = conn.RespondErrorCode(req.ID, "update_not_approved", errors.New("install the full MagicProxy release to update MagicCore"))

	default:
		_ = conn.RespondError(req.ID, errors.New("unknown request type: "+req.Type))
	}
}

// runWithoutCore keeps the protocol alive but fails every actionable request
// with the initialization error (e.g. MagicCore binary missing).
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
