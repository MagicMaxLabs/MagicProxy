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

func TestActiveProbeRejectsDirectRoute(t *testing.T) {
	profile := config.Profile{Type: "socks", Server: "127.0.0.1", Port: 1080}
	cfg, err := config.Build(&profile, config.Inbound{Port: 12345}, config.Routing{Final: "direct"}, "warn")
	if err != nil {
		t.Fatal(err)
	}
	mgr := &Manager{ready: true, port: 12345, lastConfig: cfg}
	result := mgr.CheckConnection(context.Background(), profile, true)
	if result.Code != "probe_routing" {
		t.Fatalf("expected an unverified route, got %+v", result)
	}
}
