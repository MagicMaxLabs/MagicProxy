// Package browserclock manages an experimental timezone override in a running
// Chromium browser. Closing its DevTools connection releases its overrides.
package browserclock

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

var (
	markerPattern          = regexp.MustCompile(`^about:blank#magicproxy-timezone-[a-zA-Z0-9-]{1,96}$`)
	pathPattern            = regexp.MustCompile(`^/devtools/browser(?:/[a-zA-Z0-9-]+)?$`)
	zonePattern            = regexp.MustCompile(`^[a-zA-Z0-9_+.-]+(?:/[a-zA-Z0-9_+.-]+)*$`)
	ErrEndpointUnavailable = errors.New("Chrome DevTools endpoint unavailable")
	ErrApprovalDenied      = errors.New("Chrome denied DevTools connection")
	ErrApprovalTimeout     = errors.New("Chrome DevTools handshake timed out")
)

type Request struct {
	DataDir string `json:"dataDir"`
	Marker  string `json:"marker"`
	Zone    string `json:"zone"`
	Profile bool   `json:"profile,omitempty"`
	Early   bool   `json:"early,omitempty"`
}

type Reading struct {
	Zone   string `json:"zone"`
	Offset int    `json:"offsetMinutes"`
}

type Session struct {
	mu     sync.Mutex
	active *operation
}

type operation struct {
	cancel context.CancelFunc
	done   chan struct{}
	ready  bool
}

// Begin claims the session synchronously, so a subsequent Stop also cancels a
// request that has not yet reached Chrome's approval dialog.
func (s *Session) Begin(parent context.Context, request Request, result func(Reading, error), ended func(error)) error {
	if (request.DataDir != "" && !filepath.IsAbs(request.DataDir)) || !markerPattern.MatchString(request.Marker) ||
		len(request.Zone) > 96 || !zonePattern.MatchString(request.Zone) {
		return errors.New("invalid browser time zone request")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active != nil {
		return errors.New("a browser time zone session is already active")
	}
	ctx, cancel := context.WithCancel(parent)
	op := &operation{cancel: cancel, done: make(chan struct{})}
	s.active = op
	go func() {
		defer cancel()
		defer func() {
			s.mu.Lock()
			s.active = nil
			close(op.done)
			s.mu.Unlock()
		}()
		err := run(ctx, request, func(reading Reading, err error) {
			s.mu.Lock()
			op.ready = err == nil && ctx.Err() == nil
			s.mu.Unlock()
			if err == nil {
				err = ctx.Err()
			}
			result(reading, err)
		})
		if op.ready && ctx.Err() == nil {
			ended(err)
		}
	}()
	return nil
}

func (s *Session) Active() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.active != nil && s.active.ready
}

func (s *Session) Stop() {
	s.mu.Lock()
	op := s.active
	s.mu.Unlock()
	if op != nil {
		op.cancel()
		<-op.done
	}
}

func endpoint(dir string) (string, error) {
	if dir == "" {
		localAppData := os.Getenv("LOCALAPPDATA")
		if runtime.GOOS != "windows" || !filepath.IsAbs(localAppData) {
			return "", errors.New("specify the Chrome user data directory")
		}
		dir = filepath.Join(localAppData, "Google", "Chrome", "User Data")
	}
	content, err := os.ReadFile(filepath.Join(dir, "DevToolsActivePort"))
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrEndpointUnavailable, err)
	}
	lines := strings.Split(strings.TrimSpace(string(content)), "\n")
	if len(lines) != 2 {
		return "", errors.New("invalid Chrome DevTools endpoint")
	}
	port, err := strconv.ParseUint(strings.TrimSpace(lines[0]), 10, 16)
	path := strings.TrimSpace(lines[1])
	if err != nil || port == 0 || !pathPattern.MatchString(path) {
		return "", errors.New("invalid Chrome DevTools endpoint")
	}
	return (&url.URL{Scheme: "ws", Host: net.JoinHostPort("127.0.0.1", strconv.FormatUint(port, 10)), Path: path}).String(), nil
}

func run(ctx context.Context, request Request, result func(Reading, error)) error {
	address, err := endpoint(request.DataDir)
	if err != nil {
		result(Reading{}, err)
		return err
	}
	var cancelHandshake func() bool
	dialer := websocket.Dialer{
		HandshakeTimeout: 90 * time.Second,
		NetDialContext: func(dialContext context.Context, network, address string) (net.Conn, error) {
			var tcp net.Dialer
			conn, err := tcp.DialContext(dialContext, network, address)
			if err == nil {
				cancelHandshake = context.AfterFunc(ctx, func() { _ = conn.Close() })
			}
			return conn, err
		},
	}
	conn, response, err := dialer.DialContext(ctx, address, nil)
	if cancelHandshake != nil {
		cancelHandshake()
	}
	if err != nil {
		failure := dialError(ctx, response, err)
		result(Reading{}, failure)
		return failure
	}
	defer conn.Close()
	unwatch := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer unwatch()
	conn.SetReadLimit(2 << 20)

	client := cdp{conn: conn}
	defer client.stopResumeTimers()
	marker, session, err := client.apply(ctx, request)
	var reading Reading
	if err == nil {
		reading, err = client.readClock(ctx, session, request.Zone)
	}
	var watch *profileWatch
	if err == nil {
		watch = &profileWatch{context: marker.Context, zone: request.Zone, sessions: map[string]string{marker.ID: session}}
		if request.Profile || request.Early {
			err = watch.start(ctx, &client, request.Early)
		} else {
			err = watch.startRelated(ctx, &client, marker.ID)
		}
	}
	result(reading, err)
	if err != nil {
		return err
	}
	for {
		if watch != nil && len(client.events) != 0 {
			event := client.events[0]
			client.events = client.events[1:]
			if err := watch.handle(ctx, &client, event); err != nil {
				return err
			}
			continue
		}
		var event targetEvent
		if err := client.read(&event); err != nil {
			return err
		}
		if watch != nil {
			if err := watch.handle(ctx, &client, event); err != nil {
				return err
			}
		}
	}
}

func dialError(ctx context.Context, response *http.Response, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if response != nil && response.StatusCode == http.StatusForbidden {
		return ErrApprovalDenied
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return ErrApprovalTimeout
	}
	var networkError net.Error
	if errors.As(err, &networkError) && networkError.Timeout() {
		return ErrApprovalTimeout
	}
	return fmt.Errorf("%w: %w", ErrEndpointUnavailable, err)
}

type cdp struct {
	conn          *websocket.Conn
	id            int
	events        []targetEvent
	earlyContext  string
	foreignResume map[int]pendingResume
}

type pendingResume struct {
	session string
	timer   *time.Timer
}

func (c *cdp) stopResumeTimers() {
	for _, pending := range c.foreignResume {
		pending.timer.Stop()
	}
}

type cdpResponse struct {
	targetEvent
	ID     int             `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
}

var errTargetDetached = errors.New("Chrome target detached")

func (c *cdp) send(session, method string, params any) (int, error) {
	c.id++
	request := struct {
		ID      int    `json:"id"`
		Session string `json:"sessionId,omitempty"`
		Method  string `json:"method"`
		Params  any    `json:"params,omitempty"`
	}{c.id, session, method, params}
	if err := c.conn.SetWriteDeadline(time.Now().Add(1500 * time.Millisecond)); err != nil {
		return 0, err
	}
	return request.ID, c.conn.WriteJSON(request)
}

func (c *cdp) read(output *targetEvent) error {
	for {
		var response cdpResponse
		if err := c.conn.ReadJSON(&response); err != nil {
			return err
		}
		handled, err := c.releaseForeign(response)
		if err != nil {
			return err
		}
		if !handled {
			*output = response.targetEvent
			return nil
		}
	}
}

type target struct {
	ID      string `json:"targetId"`
	Context string `json:"browserContextId"`
	Type    string `json:"type"`
	URL     string `json:"url"`
}

func (c *cdp) apply(ctx context.Context, request Request) (target, string, error) {
	marker, err := c.findMarker(ctx, request.Marker)
	if err != nil {
		return target{}, "", err
	}
	session, err := c.attach(ctx, marker, true)
	if err != nil {
		return target{}, "", err
	}
	return marker, session, c.setZone(ctx, session, request.Zone)
}

func (c *cdp) findMarker(ctx context.Context, url string) (target, error) {
	// tabs.create can return before Chrome commits the marker navigation.
	deadline := time.Now().Add(3 * time.Second)
	for {
		marker, err := c.findMarkerOnce(ctx, url)
		if err != nil || marker.ID != "" {
			return marker, err
		}
		if time.Now().After(deadline) {
			return target{}, errors.New("Chrome did not report a unique marker tab in a browser profile")
		}
		timer := time.NewTimer(75 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return target{}, ctx.Err()
		case <-timer.C:
		}
	}
}

func (c *cdp) findMarkerOnce(ctx context.Context, url string) (target, error) {
	var targets struct {
		Infos []target `json:"targetInfos"`
	}
	if err := c.call(ctx, "", "Target.getTargets", nil, &targets); err != nil {
		return target{}, err
	}
	var marker target
	for _, info := range targets.Infos {
		if info.Type == "page" && info.URL == url {
			if marker.ID != "" {
				return target{}, errors.New("Chrome has multiple tabs with the test marker")
			}
			marker = info
		}
	}
	if marker.ID != "" && marker.Context == "" {
		return target{}, errors.New("Chrome did not report a profile for the marker tab")
	}
	return marker, nil
}

func (c *cdp) attach(ctx context.Context, info target, verifyURL bool) (string, error) {
	var attached struct {
		Session string `json:"sessionId"`
	}
	params := map[string]any{"targetId": info.ID}
	if err := c.call(ctx, "", "Target.attachToTarget", map[string]any{"targetId": info.ID, "flatten": true}, &attached); err != nil {
		return "", err
	}
	if attached.Session == "" {
		return "", errors.New("Chrome did not return a tab session")
	}
	var verified struct {
		Info target `json:"targetInfo"`
	}
	if err := c.call(ctx, "", "Target.getTargetInfo", params, &verified); err != nil {
		return "", err
	}
	if verified.Info.ID != info.ID || verified.Info.Context != info.Context ||
		verified.Info.Type != info.Type || (verifyURL && verified.Info.URL != info.URL) ||
		(!verifyURL && !isWebTarget(verified.Info)) {
		_ = c.call(ctx, "", "Target.detachFromTarget", map[string]string{"sessionId": attached.Session}, nil)
		return "", errors.New("Chrome target changed during attachment")
	}
	return attached.Session, nil
}

func (c *cdp) setZone(ctx context.Context, session, zone string) error {
	return c.call(ctx, session, "Emulation.setTimezoneOverride", map[string]string{"timezoneId": zone}, nil)
}

func (c *cdp) readClock(ctx context.Context, session, zone string) (Reading, error) {
	var response struct {
		Result struct {
			Value *struct {
				Reading
				Expected     string `json:"expected"`
				OffsetsMatch bool   `json:"offsetsMatch"`
			} `json:"value"`
		} `json:"result"`
	}
	encodedZone, _ := json.Marshal(zone)
	expression := `(() => {
		const formatter = new Intl.DateTimeFormat("en", {timeZone: ` + string(encodedZone) + `, timeZoneName: "longOffset"});
		const now = new Date();
		const year = now.getUTCFullYear();
		const samples = [now, new Date(Date.UTC(year, 0, 15)), new Date(Date.UTC(year, 6, 15))];
		const offsetsMatch = samples.every(date => {
			const name = formatter.formatToParts(date).find(part => part.type === "timeZoneName")?.value;
			if (name === "GMT") return date.getTimezoneOffset() === 0;
			const offset = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name);
			if (!offset) return false;
			const minutes = (Number(offset[2]) * 60 + Number(offset[3])) * (offset[1] === "-" ? -1 : 1);
			return minutes === -date.getTimezoneOffset();
		});
		return {
			zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			offsetMinutes: -now.getTimezoneOffset(),
			expected: formatter.resolvedOptions().timeZone,
			offsetsMatch
		};
	})()`
	params := map[string]any{"expression": expression, "returnByValue": true}
	if err := c.call(ctx, session, "Runtime.evaluate", params, &response); err != nil {
		return Reading{}, err
	}
	value := response.Result.Value
	if value == nil || value.Zone == "" || value.Zone != value.Expected {
		return Reading{}, errors.New("Chrome did not report the requested time zone")
	}
	if !value.OffsetsMatch {
		return Reading{}, errors.New("Chrome Date offsets differ from the requested time zone")
	}
	return value.Reading, nil
}

func (c *cdp) call(ctx context.Context, session, method string, params, output any) error {
	return c.callWithin(ctx, session, method, params, output, 5*time.Second)
}

func (c *cdp) callWithin(ctx context.Context, session, method string, params, output any, limit time.Duration) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	deadline := time.Now().Add(limit)
	if err := c.conn.SetReadDeadline(deadline); err != nil {
		return err
	}
	defer c.conn.SetReadDeadline(time.Time{})
	id, err := c.send(session, method, params)
	if err != nil {
		return err
	}
	for {
		var response cdpResponse
		if err := c.conn.ReadJSON(&response); err != nil {
			return fmt.Errorf("%s: %w", method, err)
		}
		handled, err := c.releaseForeign(response)
		if err != nil {
			return err
		}
		if handled {
			continue
		}
		if session != "" && response.Method == "Target.detachedFromTarget" && response.Params.Session == session {
			c.events = append(c.events, response.targetEvent)
			return errTargetDetached
		}
		if response.ID != id {
			if response.targetEvent.isDiscovery() {
				if len(c.events) >= 4096 {
					return errors.New("too many pending Chrome target events")
				}
				c.events = append(c.events, response.targetEvent)
			}
			continue
		}
		if response.Error != nil {
			if session != "" && strings.Contains(response.Error.Message, "Session with given id not found") {
				return errTargetDetached
			}
			return fmt.Errorf("%s: %s", method, response.Error.Message)
		}
		if output != nil {
			return json.Unmarshal(response.Result, output)
		}
		return nil
	}
}
