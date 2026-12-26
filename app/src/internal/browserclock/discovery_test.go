package browserclock

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestChromeHandshakeFailuresStayDistinct(t *testing.T) {
	denied := &http.Response{StatusCode: http.StatusForbidden}
	if err := dialError(context.Background(), denied, websocket.ErrBadHandshake); !errors.Is(err, ErrApprovalDenied) {
		t.Fatalf("expected denial, got %v", err)
	}
	if err := dialError(context.Background(), nil, context.DeadlineExceeded); !errors.Is(err, ErrApprovalTimeout) {
		t.Fatalf("expected timeout, got %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := dialError(ctx, denied, websocket.ErrBadHandshake); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
	if err := dialError(context.Background(), nil, websocket.ErrBadHandshake); !errors.Is(err, ErrEndpointUnavailable) {
		t.Fatalf("expected unavailable endpoint, got %v", err)
	}
}

func TestEndpointDefaultsToStableChromeOnWindows(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows Chrome data layout")
	}
	root := t.TempDir()
	t.Setenv("LOCALAPPDATA", root)
	dir := filepath.Join(root, "Google", "Chrome", "User Data")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "DevToolsActivePort"), []byte("9222\n/devtools/browser/test\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := endpoint(""); err != nil || got != "ws://127.0.0.1:9222/devtools/browser/test" {
		t.Fatalf("endpoint = %q, %v", got, err)
	}
}

func TestResumeForeignTargetBeforeSelectedCommandCompletes(t *testing.T) {
	socket, serverResult := serveTestCDP(t, assertForeignResumeOrder)
	client := cdp{conn: socket, earlyContext: "selected-profile", foreignResume: make(map[int]pendingResume)}
	defer client.stopResumeTimers()
	if err := client.setZone(context.Background(), "selected-tab", "Asia/Tokyo"); err != nil {
		t.Fatal(err)
	}
	if err := <-serverResult; err != nil {
		t.Fatal(err)
	}
}

func TestMissingForeignResumeReplyClosesIdleConnection(t *testing.T) {
	socket, serverResult := serveTestCDP(t, func(socket *websocket.Conn) error {
		if err := socket.SetReadDeadline(time.Now().Add(4 * time.Second)); err != nil {
			return err
		}
		event := targetEvent{Method: "Target.attachedToTarget"}
		event.Params.Info = target{ID: "foreign-page", Type: "page", Context: "foreign-profile"}
		event.Params.Session = "foreign-tab"
		event.Params.Waiting = true
		if err := socket.WriteJSON(event); err != nil {
			return err
		}
		var request testCommand
		if err := socket.ReadJSON(&request); err != nil {
			return err
		}
		if request.Method != "Runtime.runIfWaitingForDebugger" {
			return fmt.Errorf("expected resume request, got %+v", request)
		}
		if _, _, err := socket.ReadMessage(); err == nil {
			return fmt.Errorf("expected connection to close without acknowledgement")
		}
		return nil
	})
	client := cdp{conn: socket, earlyContext: "selected-profile", foreignResume: make(map[int]pendingResume)}
	defer client.stopResumeTimers()
	if err := socket.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	var event targetEvent
	started := time.Now()
	if err := client.read(&event); err == nil || time.Since(started) >= 2500*time.Millisecond {
		t.Fatalf("expected resume watchdog to close idle connection, got %v after %v", err, time.Since(started))
	}
	if err := <-serverResult; err != nil {
		t.Fatal(err)
	}
}

func serveTestCDP(t *testing.T, check func(*websocket.Conn) error) (*websocket.Conn, <-chan error) {
	t.Helper()
	serverResult := make(chan error, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{}
		socket, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			serverResult <- err
			return
		}
		defer socket.Close()
		serverResult <- check(socket)
	}))
	t.Cleanup(server.Close)

	socket, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = socket.Close() })
	return socket, serverResult
}

func TestSlowPausedWorkerResumesWithProfileZone(t *testing.T) {
	socket, serverResult := serveTestCDP(t, func(socket *websocket.Conn) error {
		if err := socket.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
			return err
		}
		for _, method := range []string{"Emulation.setTimezoneOverride", "Runtime.runIfWaitingForDebugger"} {
			var req testCommand
			if err := socket.ReadJSON(&req); err != nil {
				return err
			}
			if req.Method != method || req.Session != "slow" {
				return fmt.Errorf("expected %s on slow worker, got %+v", method, req)
			}
			if method == "Emulation.setTimezoneOverride" {
				time.Sleep(1700 * time.Millisecond)
			}
			if err := socket.WriteJSON(map[string]any{"id": req.ID, "result": map[string]any{}}); err != nil {
				return err
			}
		}
		return nil
	})
	client := cdp{conn: socket}
	watch := profileWatch{context: "profile", zone: "Asia/Tokyo", sessions: make(map[string]string), early: true}
	event := targetEvent{Method: "Target.attachedToTarget"}
	event.Params.Info = target{ID: "worker", Context: "profile", Type: "service_worker", URL: "https://example.test/sw.js"}
	event.Params.Session, event.Params.Waiting = "slow", true
	if err := watch.handle(context.Background(), &client, event); err != nil {
		t.Fatal(err)
	}
	if err := <-serverResult; err != nil {
		t.Fatal(err)
	}
	if watch.sessions["worker"] != "slow" {
		t.Fatal("worker session lost")
	}
}

func TestClosedWorkerDoesNotRollBackProfile(t *testing.T) {
	socket, serverResult := serveTestCDP(t, func(socket *websocket.Conn) error {
		if err := socket.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
			return err
		}
		var request testCommand
		if err := socket.ReadJSON(&request); err != nil {
			return err
		}
		if request.Session != "closing-worker" || request.Method != "Emulation.setTimezoneOverride" {
			return fmt.Errorf("expected override on closing worker, got %+v", request)
		}
		detached := targetEvent{Method: "Target.detachedFromTarget"}
		detached.Params.Session = "closing-worker"
		if err := socket.WriteJSON(detached); err != nil {
			return err
		}
		if err := socket.ReadJSON(&request); err != nil {
			return err
		}
		if request.Session != "next-worker" || request.Method != "Emulation.setTimezoneOverride" {
			return fmt.Errorf("expected override on next worker, got %+v", request)
		}
		return socket.WriteJSON(map[string]any{"id": request.ID, "result": map[string]any{}})
	})
	client := cdp{conn: socket}
	watch := profileWatch{context: "profile", zone: "Asia/Tokyo", sessions: make(map[string]string), early: true}
	event := targetEvent{Method: "Target.attachedToTarget"}
	event.Params.Info = target{ID: "worker-1", Context: "profile", Type: "service_worker", URL: "https://example.test/sw.js"}
	event.Params.Session, event.Params.Waiting = "closing-worker", true
	if err := watch.handle(context.Background(), &client, event); err != nil {
		t.Fatal(err)
	}
	event.Params.Info.ID = "worker-2"
	event.Params.Session, event.Params.Waiting = "next-worker", false
	if err := watch.handle(context.Background(), &client, event); err != nil {
		t.Fatal(err)
	}
	if watch.sessions["worker-1"] != "" || watch.sessions["worker-2"] != "next-worker" {
		t.Fatalf("unexpected target sessions: %+v", watch.sessions)
	}
	if err := <-serverResult; err != nil {
		t.Fatal(err)
	}
}

func TestProfileClockIncludesWebBlobWorkers(t *testing.T) {
	for _, sample := range []struct {
		kind, address string
		want          bool
	}{
		{"worker", "blob:https://example.test/1", true},
		{"shared_worker", "blob:http://example.test/2", true},
		{"worker", "blob:chrome-extension://example/3", false},
		{"worker", "blob:null/4", false},
		{"page", "blob:https://example.test/5", false},
	} {
		if got := isWebTarget(target{Type: sample.kind, URL: sample.address}); got != sample.want {
			t.Errorf("isWebTarget(%s, %s) = %t, want %t", sample.kind, sample.address, got, sample.want)
		}
	}
}

func TestEarlyClockPreparesNewTabBeforeResume(t *testing.T) {
	socket, serverResult := serveTestCDP(t, func(socket *websocket.Conn) error {
		if err := socket.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
			return err
		}
		for _, method := range []string{"Emulation.setTimezoneOverride", "Target.setAutoAttach", "Runtime.runIfWaitingForDebugger"} {
			var command testCommand
			if err := socket.ReadJSON(&command); err != nil {
				return err
			}
			if command.Session != "new-tab" || command.Method != method {
				return fmt.Errorf("expected %s on new-tab, got %+v", method, command)
			}
			if err := socket.WriteJSON(map[string]any{"id": command.ID, "result": map[string]any{}}); err != nil {
				return err
			}
		}
		return nil
	})
	watch := profileWatch{context: "selected", zone: "Asia/Tokyo", sessions: make(map[string]string), early: true}
	event := targetEvent{Method: "Target.attachedToTarget"}
	event.Params.Info = target{ID: "page", Context: "selected", Type: "page", URL: "chrome://newtab/"}
	event.Params.Session, event.Params.Waiting = "new-tab", true
	if err := watch.handle(context.Background(), &cdp{conn: socket}, event); err != nil {
		t.Fatal(err)
	}
	if err := <-serverResult; err != nil {
		t.Fatal(err)
	}
	if watch.sessions["page"] != "new-tab" {
		t.Fatal("New Tab must keep its session across the first web navigation")
	}
	for _, excluded := range []target{
		{Type: "page", URL: "chrome://settings/"},
		{Type: "page", URL: "chrome-extension://example/start.html"},
		{Type: "iframe", URL: "chrome://newtab/"},
		{Type: "worker", URL: "chrome://newtab/"},
	} {
		if isEarlyClockTarget(excluded) {
			t.Errorf("unexpected early override for %+v", excluded)
		}
	}
}

func TestClockRejectsIncorrectOffsets(t *testing.T) {
	socket, serverResult := serveTestCDP(t, func(socket *websocket.Conn) error {
		if err := socket.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
			return err
		}
		var request testCommand
		if err := socket.ReadJSON(&request); err != nil {
			return err
		}
		return socket.WriteJSON(map[string]any{"id": request.ID, "result": map[string]any{
			"result": map[string]any{"value": map[string]any{
				"zone": "Europe/Vilnius", "expected": "Europe/Vilnius", "offsetMinutes": 120, "offsetsMatch": false,
			}},
		}})
	})
	client := cdp{conn: socket}
	if _, err := client.readClock(context.Background(), "test-tab", "Europe/Vilnius"); err == nil ||
		!strings.Contains(err.Error(), "Date offsets differ") {
		t.Fatalf("expected mismatched offsets to be rejected, got %v", err)
	}
	if err := <-serverResult; err != nil {
		t.Fatal(err)
	}
}

func TestFindMarkerWaitsForNavigationCommit(t *testing.T) {
	const marker = "about:blank#magicproxy-timezone-test"
	socket, serverResult := serveTestCDP(t, func(socket *websocket.Conn) error {
		if err := socket.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
			return err
		}
		info := target{ID: "tab", Context: "profile", Type: "page", URL: "about:blank"}
		for _, address := range []string{info.URL, marker} {
			var request testCommand
			if err := socket.ReadJSON(&request); err != nil {
				return err
			}
			if request.Method != "Target.getTargets" {
				return fmt.Errorf("expected target listing, got %+v", request)
			}
			info.URL = address
			if err := socket.WriteJSON(map[string]any{
				"id": request.ID, "result": map[string]any{"targetInfos": []target{info}},
			}); err != nil {
				return err
			}
		}
		return nil
	})
	client := cdp{conn: socket}
	found, err := client.findMarker(context.Background(), marker)
	if err != nil || found.ID != "tab" || found.Context != "profile" {
		t.Fatalf("expected committed marker, got %+v, %v", found, err)
	}
	if err := <-serverResult; err != nil {
		t.Fatal(err)
	}
}

type testCommand struct {
	ID      int    `json:"id"`
	Method  string `json:"method"`
	Session string `json:"sessionId"`
	Params  struct {
		Session string `json:"sessionId"`
	} `json:"params"`
}

func assertForeignResumeOrder(socket *websocket.Conn) error {
	if err := socket.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		return err
	}
	var selected testCommand
	if err := socket.ReadJSON(&selected); err != nil {
		return err
	}
	if selected.Method != "Emulation.setTimezoneOverride" || selected.Session != "selected-tab" {
		return fmt.Errorf("expected selected timezone override, got %+v", selected)
	}
	var foreign targetEvent
	foreign.Method = "Target.attachedToTarget"
	foreign.Params.Info = target{ID: "foreign-page", Type: "page", Context: "foreign-profile"}
	foreign.Params.Session = "foreign-tab"
	foreign.Params.Waiting = true
	if err := socket.WriteJSON(foreign); err != nil {
		return err
	}
	var resumed testCommand
	if err := socket.ReadJSON(&resumed); err != nil {
		return err
	}
	if resumed.Method != "Runtime.runIfWaitingForDebugger" || resumed.Session != "foreign-tab" {
		return fmt.Errorf("expected foreign resume before timezone response, got %+v", resumed)
	}
	if err := socket.WriteJSON(map[string]any{"id": resumed.ID, "result": map[string]any{}}); err != nil {
		return err
	}
	var detached testCommand
	if err := socket.ReadJSON(&detached); err != nil {
		return err
	}
	if detached.Method != "Target.detachFromTarget" || detached.Params.Session != "foreign-tab" {
		return fmt.Errorf("expected foreign detach, got %+v", detached)
	}
	return socket.WriteJSON(map[string]any{"id": selected.ID, "result": map[string]any{}})
}
