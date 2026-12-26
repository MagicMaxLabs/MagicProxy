package core

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"magicproxy/internal/config"
)

func TestExitIPUsesSOCKSWithoutDirectFallback(t *testing.T) {
	var hits atomic.Int32
	site := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		_, _ = io.WriteString(w, "2001:4860:4860::8888\n")
	}))
	defer site.Close()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	forwarded := make(chan error, 1)
	go func() { forwarded <- forwardOneSOCKSRequest(listener, site.Listener.Addr().String()) }()

	transport := socksTransport(listener.Addr().(*net.TCPAddr).Port, (&net.Dialer{}).DialContext)
	transport.TLSClientConfig = site.Client().Transport.(*http.Transport).TLSClientConfig
	client := &http.Client{Transport: transport, Timeout: 2 * time.Second}
	result := requestExitIP(context.Background(), site.URL, client)
	if result.IP != "2001:4860:4860::8888" || result.LatencyMS <= 0 || result.Code != "" {
		t.Fatalf("unexpected check result: %+v", result)
	}
	if err := <-forwarded; err != nil {
		t.Fatal(err)
	}
	_ = listener.Close()
	result = requestExitIP(context.Background(), site.URL, client)
	if result.Code != "probe_failed" || hits.Load() != 1 {
		t.Fatalf("failed proxy must not reach the endpoint directly: %+v, hits=%d", result, hits.Load())
	}
}

func forwardOneSOCKSRequest(listener net.Listener, destination string) error {
	client, err := listener.Accept()
	if err != nil {
		return err
	}
	defer client.Close()
	_ = client.SetDeadline(time.Now().Add(3 * time.Second))
	var greeting [3]byte
	if _, err := io.ReadFull(client, greeting[:]); err != nil {
		return err
	}
	if _, err := client.Write([]byte{5, 0}); err != nil {
		return err
	}
	// The test endpoint has a literal IPv4 address, so CONNECT is 10 bytes.
	var connect [10]byte
	if _, err := io.ReadFull(client, connect[:]); err != nil {
		return err
	}
	upstream, err := net.DialTimeout("tcp", destination, time.Second)
	if err != nil {
		return err
	}
	defer upstream.Close()
	if _, err := client.Write([]byte{5, 0, 0, 1, 127, 0, 0, 1, 0, 0}); err != nil {
		return err
	}
	go func() {
		_, _ = io.Copy(upstream, client)
		_ = upstream.(*net.TCPConn).CloseWrite()
	}()
	_, _ = io.Copy(client, upstream)
	return nil
}

func TestExitIPRejectsUnexpectedResponses(t *testing.T) {
	for _, body := range []string{"<html>OK</html>", "127.0.0.1", "10.1.2.3", strings.Repeat("x", 129)} {
		site := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, body)
		}))
		result := requestExitIP(context.Background(), site.URL, site.Client())
		site.Close()
		if result.Code != "probe_response" || result.IP != "" {
			t.Fatalf("unexpected result for %q: %+v", body, result)
		}
	}
}

func TestTimeZoneUsesSOCKSWithoutDirectFallback(t *testing.T) {
	const ip = "2001:4860:4860::8888"
	site := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/"+ip || r.URL.Query().Get("fields") != "success,timezone.id" {
			t.Errorf("unexpected GeoIP lookup: %s", r.URL)
		}
		_, _ = io.WriteString(w, `{"success":true,"timezone":{"id":"Europe/Vilnius"}}`)
	}))
	defer site.Close()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	forwarded := make(chan error, 1)
	go func() { forwarded <- forwardOneSOCKSRequest(listener, site.Listener.Addr().String()) }()
	transport := socksTransport(listener.Addr().(*net.TCPAddr).Port, (&net.Dialer{}).DialContext)
	transport.TLSClientConfig = site.Client().Transport.(*http.Transport).TLSClientConfig
	client := &http.Client{Transport: transport, CheckRedirect: rejectRedirect, Timeout: 2 * time.Second}
	if zone := requestTimeZone(context.Background(), site.URL+"/", ip, client); zone != "Europe/Vilnius" {
		t.Fatalf("unexpected time zone: %q", zone)
	}
	if err := <-forwarded; err != nil {
		t.Fatal(err)
	}
	_ = listener.Close()
	if zone := requestTimeZone(context.Background(), site.URL+"/", ip, client); zone != "" {
		t.Fatalf("lookup succeeded without SOCKS: %q", zone)
	}
}

func TestActiveProbeRejectsDirectRoute(t *testing.T) {
	profile := config.Profile{Type: "socks", Server: "127.0.0.1", Port: 1080}
	mgr, _, port := testManager(t)
	if err := mgr.StartProfile(profile, port, config.Routing{Final: "direct"}, "warn"); err != nil {
		t.Fatal(err)
	}
	result := mgr.CheckConnection(context.Background(), profile, true)
	if result.Code != "probe_routing" {
		t.Fatalf("expected an unverified route, got %+v", result)
	}
	if result := mgr.CheckEnvironment(context.Background(), profile); result.Code != "probe_routing" {
		t.Fatalf("environment check must also reject the direct route: %+v", result)
	}
}

func TestWireGuardProbeKeepsLivePeerAfterDNSChanges(t *testing.T) {
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	var hits atomic.Int32
	go func() {
		for {
			client, err := listener.Accept()
			if err != nil {
				return
			}
			hits.Add(1)
			client.Close() // Reaching this socket is enough; never forward a test request.
		}
	}()

	profile := config.Profile{
		ID: "same-profile", Type: "wireguard", Server: "localhost", Port: 51820,
		WireGuard: &config.WireGuardOpts{PrivateKey: "test-private", PeerPublicKey: "test-peer"},
	}
	// The old DNS answer in the running configuration differs from localhost
	// today. The incoming profile still carries the original hostname.
	fingerprint, err := config.ConnectionFingerprint(&profile)
	if err != nil {
		t.Fatal(err)
	}
	mgr := &Manager{
		ready: true, port: listener.Addr().(*net.TCPAddr).Port, generation: 1,
		probeTarget: probeTarget{fingerprint: fingerprint, wireGuard: true, proxyRoute: true},
	}
	profile.Name = "renamed"
	for _, activeOnly := range []bool{true, false} {
		result := mgr.CheckConnection(context.Background(), profile, activeOnly)
		if result.Code != "probe_failed" {
			t.Fatalf("activeOnly=%v: expected the test SOCKS failure, got %+v", activeOnly, result)
		}
	}
	profile.WireGuard.PeerPublicKey = "another-peer"
	if got := mgr.CheckConnection(context.Background(), profile, true); got.Code != "probe_changed" {
		t.Fatalf("changed credentials reused the live tunnel: %+v", got)
	}
	if got := mgr.CheckConnection(context.Background(), profile, false); got.Code != "probe_wireguard" {
		t.Fatalf("another peer should not start alongside a live WireGuard tunnel: %+v", got)
	}
	if got := hits.Load(); got != 2 {
		t.Fatalf("live SOCKS connections = %d, want 2", got)
	}
}
