package core

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"magicproxy/internal/config"
)

const ipCheckURL = "https://api64.ipify.org/"

type ConnectionCheck struct {
	IP        string `json:"ip,omitempty"`
	LatencyMS int64  `json:"latencyMs,omitempty"`
	Code      string `json:"code,omitempty"`
}

type connectionConfig struct {
	Outbounds json.RawMessage `json:"outbounds"`
	Endpoints json.RawMessage `json:"endpoints"`
	Route     struct {
		Final string          `json:"final"`
		Rules json.RawMessage `json:"rules"`
	} `json:"route"`
}

// CheckConnection reuses a matching live core. Other profiles are tested on a
// temporary SOCKS port, without applying settings to the browser.
func (m *Manager) CheckConnection(ctx context.Context, profile config.Profile, activeOnly bool) ConnectionCheck {
	cfg, err := config.Build(&profile, config.Inbound{Port: 0}, config.Routing{}, "warn")
	if err != nil {
		return ConnectionCheck{Code: "invalid_config"}
	}
	var requested connectionConfig
	if json.Unmarshal(cfg, &requested) != nil {
		return ConnectionCheck{Code: "invalid_config"}
	}

	// Starting another WireGuard session with the same credentials can move the
	// peer to the probe's endpoint. Keep lifecycle changes out of an isolated
	// WireGuard probe, and skip it while a different WireGuard core is live.
	if !m.opMu.TryLock() {
		return ConnectionCheck{Code: "probe_busy"}
	}
	m.mu.Lock()
	ready, port, generation := m.ready, m.port, m.generation
	var live connectionConfig
	if ready {
		_ = json.Unmarshal(m.lastConfig, &live)
	}
	m.mu.Unlock()
	matches := ready && bytes.Equal(live.Outbounds, requested.Outbounds) &&
		bytes.Equal(live.Endpoints, requested.Endpoints)
	if matches {
		m.opMu.Unlock()
		if live.Route.Final != "proxy" || !bytes.Equal(live.Route.Rules, requested.Route.Rules) {
			return ConnectionCheck{Code: "probe_routing"}
		}
		return requestExitIP(ctx, ipCheckURL, &http.Client{
			Transport:     socksTransport(port, m.dialGeneration(generation)),
			CheckRedirect: rejectRedirect,
			Timeout:       8 * time.Second,
		})
	}
	if activeOnly {
		m.opMu.Unlock()
		return ConnectionCheck{Code: "probe_changed"}
	}
	if profile.Type == "wireguard" {
		defer m.opMu.Unlock()
		if ready && len(live.Endpoints) != 0 {
			return ConnectionCheck{Code: "probe_wireguard"}
		}
	} else {
		m.opMu.Unlock()
	}

	return m.checkIsolated(ctx, profile)
}

// The lock only covers establishing a local TCP socket. Reusing the port
// after a restart must not let a check connect to the replacement process.
func (m *Manager) dialGeneration(generation uint64) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		if !m.opMu.TryLock() {
			return nil, fmt.Errorf("core is changing")
		}
		defer m.opMu.Unlock()
		m.mu.Lock()
		matches := m.ready && m.generation == generation
		m.mu.Unlock()
		if !matches {
			return nil, fmt.Errorf("core changed before the check")
		}
		dialer := net.Dialer{Timeout: time.Second}
		return dialer.DialContext(ctx, network, address)
	}
}

func (m *Manager) checkIsolated(ctx context.Context, profile config.Profile) ConnectionCheck {
	port, err := FreePort()
	if err != nil {
		return ConnectionCheck{Code: "probe_start"}
	}
	cfg, err := config.Build(&profile, config.Inbound{Port: port}, config.Routing{}, "warn")
	if err != nil {
		return ConnectionCheck{Code: "invalid_config"}
	}
	dir, err := os.MkdirTemp(m.workDir, "connection-")
	if err != nil {
		return ConnectionCheck{Code: "probe_start"}
	}
	probe := &Manager{binPath: m.binPath, workDir: dir, expectKill: map[*exec.Cmd]bool{}}
	defer probe.Cleanup()
	defer probe.Stop()
	if ctx.Err() != nil || probe.Start(cfg, port) != nil {
		return ConnectionCheck{Code: "probe_start"}
	}
	dialer := net.Dialer{Timeout: time.Second}
	return requestExitIP(ctx, ipCheckURL, &http.Client{
		Transport:     socksTransport(port, dialer.DialContext),
		CheckRedirect: rejectRedirect,
		Timeout:       8 * time.Second,
	})
}

func socksTransport(port int, dial func(context.Context, string, string) (net.Conn, error)) *http.Transport {
	proxyURL := &url.URL{Scheme: "socks5h", Host: net.JoinHostPort("127.0.0.1", strconv.Itoa(port))}
	return &http.Transport{Proxy: http.ProxyURL(proxyURL), DialContext: dial, DisableKeepAlives: true}
}

func rejectRedirect(*http.Request, []*http.Request) error {
	return http.ErrUseLastResponse
}

func requestExitIP(ctx context.Context, endpoint string, client *http.Client) ConnectionCheck {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return ConnectionCheck{Code: "probe_response"}
	}
	started := time.Now()
	response, err := client.Do(req)
	if err != nil {
		return ConnectionCheck{Code: "probe_failed"}
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return ConnectionCheck{Code: "probe_response"}
	}
	const maxIPBody = 128
	body, err := io.ReadAll(io.LimitReader(response.Body, maxIPBody+1))
	if err != nil || len(body) > maxIPBody {
		return ConnectionCheck{Code: "probe_response"}
	}
	ip, err := netip.ParseAddr(strings.TrimSpace(string(body)))
	ip = ip.Unmap()
	if err != nil || ip.Zone() != "" || !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return ConnectionCheck{Code: "probe_response"}
	}
	return ConnectionCheck{IP: ip.String(), LatencyMS: max(1, time.Since(started).Milliseconds())}
}
