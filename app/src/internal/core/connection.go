package core

import (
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
const timeZoneCheckURL = "https://ipwho.is/"

type ConnectionCheck struct {
	IP        string `json:"ip,omitempty"`
	LatencyMS int64  `json:"latencyMs,omitempty"`
	Code      string `json:"code,omitempty"`
	TimeZone  string `json:"timeZone,omitempty"`
}

// Captured together with the ready core's generation. This does not retain
// another copy of the user's credentials or depend on a fresh DNS lookup.
type probeTarget struct {
	fingerprint [32]byte
	wireGuard   bool
	proxyRoute  bool
}

// CheckConnection reuses a matching live core. Other profiles are tested on a
// temporary SOCKS port, without applying settings to the browser.
func (m *Manager) CheckConnection(ctx context.Context, profile config.Profile, activeOnly bool) ConnectionCheck {
	return m.checkConnection(ctx, profile, activeOnly, false)
}

func (m *Manager) CheckEnvironment(ctx context.Context, profile config.Profile) ConnectionCheck {
	return m.checkConnection(ctx, profile, true, true)
}

func (m *Manager) checkConnection(ctx context.Context, profile config.Profile, activeOnly, timeZone bool) ConnectionCheck {
	fingerprint, err := config.ConnectionFingerprint(&profile)
	if err != nil {
		return ConnectionCheck{Code: "invalid_config"}
	}

	// Starting another WireGuard session with the same credentials can move the
	// peer to the probe's endpoint. Keep lifecycle changes out of an isolated
	// WireGuard probe, and skip it while a different WireGuard core is live.
	if !m.opMu.TryLock() {
		return ConnectionCheck{Code: "probe_busy"}
	}
	m.mu.Lock()
	ready, port, generation, live := m.ready, m.port, m.generation, m.probeTarget
	m.mu.Unlock()
	if ready && live.fingerprint == fingerprint {
		m.opMu.Unlock()
		if !live.proxyRoute {
			return ConnectionCheck{Code: "probe_routing"}
		}
		client := &http.Client{
			Transport:     socksTransport(port, m.dialGeneration(generation)),
			CheckRedirect: rejectRedirect,
			Timeout:       8 * time.Second,
		}
		result := requestExitIP(ctx, ipCheckURL, client)
		if timeZone && result.IP != "" {
			result.TimeZone = requestTimeZone(ctx, timeZoneCheckURL, result.IP, client)
		}
		return result
	}
	if activeOnly {
		m.opMu.Unlock()
		return ConnectionCheck{Code: "probe_changed"}
	}
	if profile.Type == "wireguard" {
		defer m.opMu.Unlock()
		if ready && live.wireGuard {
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
	dir, err := os.MkdirTemp(m.workDir, "connection-")
	if err != nil {
		return ConnectionCheck{Code: "probe_start"}
	}
	probe := &Manager{binPath: m.binPath, workDir: dir, expectKill: map[*exec.Cmd]bool{}}
	defer probe.Cleanup()
	defer probe.Stop()
	if ctx.Err() != nil {
		return ConnectionCheck{Code: "probe_start"}
	}
	cfg, err := buildProfile(profile, port, config.Routing{}, "warn")
	if err != nil {
		return ConnectionCheck{Code: ProfileErrorCode(err, "invalid_config")}
	}
	// Only an isolated child has a single request. A live core's diagnostics
	// can belong to any browser tab, so they remain in the process log.
	timeout := 23 * time.Second // allow the child's 20s TCP dial to report its outcome
	diagnostic := make(chan string, 1)
	probe.OnLog = func(_, code string) {
		select {
		case diagnostic <- strings.ToLower(code):
		default:
		}
	}
	if err := probe.startConfig(cfg, port, probeTarget{}, false); err != nil {
		return ConnectionCheck{Code: ProfileErrorCode(err, "probe_start")}
	}
	dialer := net.Dialer{Timeout: time.Second}
	result := requestExitIP(ctx, ipCheckURL, &http.Client{
		Transport:     socksTransport(port, dialer.DialContext),
		CheckRedirect: rejectRedirect,
		Timeout:       timeout,
	})
	if result.Code == "probe_failed" {
		// stderr and the SOCKS response arrive independently.
		select {
		case result.Code = <-diagnostic:
		case <-time.After(150 * time.Millisecond):
		case <-ctx.Done():
		}
	}
	return result
}

func socksTransport(port int, dial func(context.Context, string, string) (net.Conn, error)) *http.Transport {
	proxyURL := &url.URL{Scheme: "socks5h", Host: net.JoinHostPort("127.0.0.1", strconv.Itoa(port))}
	return &http.Transport{Proxy: http.ProxyURL(proxyURL), DialContext: dial, DisableKeepAlives: true}
}

func rejectRedirect(*http.Request, []*http.Request) error {
	return http.ErrUseLastResponse
}

// An unavailable GeoIP service leaves the IP result usable and manual selection
// available. Both lookups use the same live SOCKS generation.
func requestTimeZone(ctx context.Context, endpoint, ip string, client *http.Client) string {
	address := endpoint + url.PathEscape(ip) + "?fields=success,timezone.id"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return ""
	}
	response, err := client.Do(req)
	if err != nil {
		return ""
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return ""
	}
	var result struct {
		Success  bool `json:"success"`
		TimeZone struct {
			ID string `json:"id"`
		} `json:"timezone"`
	}
	const maxGeoBody = 4096
	body, err := io.ReadAll(io.LimitReader(response.Body, maxGeoBody+1))
	if err != nil || len(body) > maxGeoBody || json.Unmarshal(body, &result) != nil ||
		!result.Success || len(result.TimeZone.ID) > 96 {
		return ""
	}
	return result.TimeZone.ID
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
