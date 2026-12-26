package browserclock

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"
)

type targetEvent struct {
	Method string `json:"method"`
	Params struct {
		Info    target `json:"targetInfo"`
		ID      string `json:"targetId"`
		Session string `json:"sessionId"`
		Waiting bool   `json:"waitingForDebugger"`
	} `json:"params"`
}

func (e targetEvent) isDiscovery() bool {
	switch e.Method {
	case "Target.targetCreated", "Target.targetInfoChanged", "Target.targetDestroyed", "Target.detachedFromTarget", "Target.attachedToTarget":
		return true
	}
	return false
}

type profileWatch struct {
	context  string
	zone     string
	sessions map[string]string
	early    bool
}

func (w *profileWatch) start(ctx context.Context, client *cdp, early bool) error {
	w.early = early
	var err error
	if early {
		client.earlyContext = w.context
		client.foreignResume = make(map[int]pendingResume)
		for _, session := range w.sessions {
			if err := autoAttach(ctx, client, session, "iframe", "worker"); err != nil {
				return err
			}
		}
		err = autoAttach(ctx, client, "", "page", "shared_worker", "service_worker")
	} else {
		err = client.call(ctx, "", "Target.setDiscoverTargets", map[string]bool{"discover": true}, nil)
	}
	if err != nil {
		return err
	}
	for len(client.events) != 0 {
		event := client.events[0]
		client.events = client.events[1:]
		if err := w.handle(ctx, client, event); err != nil {
			return err
		}
	}
	return nil
}

// A single-tab trial still needs the tab's out-of-process frames and workers.
// The browser-scoped command is restricted to related targets of this tab.
func (w *profileWatch) startRelated(ctx context.Context, client *cdp, targetID string) error {
	w.early = true
	client.earlyContext = w.context
	client.foreignResume = make(map[int]pendingResume)
	return client.call(ctx, "", "Target.autoAttachRelated", map[string]any{
		"targetId": targetID, "waitForDebuggerOnStart": true,
		"filter": targetFilter("iframe", "worker", "shared_worker", "service_worker"),
	}, nil)
}

// A different profile must not wait for Emulation in the selected profile.
// Send resume as soon as its event is read, even while a command is in flight.
func (c *cdp) releaseForeign(response cdpResponse) (bool, error) {
	if c.earlyContext == "" {
		return false, nil
	}
	if pending, found := c.foreignResume[response.ID]; found {
		delete(c.foreignResume, response.ID)
		if !pending.timer.Stop() {
			return true, errors.New("Chrome target resume timed out")
		}
		if response.Error != nil && !strings.Contains(response.Error.Message, "Session with given id not found") {
			return true, fmt.Errorf("resume Chrome target outside selected profile: %s", response.Error.Message)
		}
		_, err := c.send("", "Target.detachFromTarget", map[string]string{"sessionId": pending.session})
		return true, err
	}
	if response.Method != "Target.attachedToTarget" || response.Params.Info.Context == c.earlyContext {
		return false, nil
	}
	session := response.Params.Session
	if !response.Params.Waiting {
		_, err := c.send("", "Target.detachFromTarget", map[string]string{"sessionId": session})
		return true, err
	}
	if len(c.foreignResume) >= 4096 {
		return true, errors.New("too many paused Chrome targets")
	}
	id, err := c.send(session, "Runtime.runIfWaitingForDebugger", nil)
	if err == nil {
		// An unresponsive resume must release the CDP connection even if
		// no other messages arrive and the client is waiting for events.
		timer := time.AfterFunc(1500*time.Millisecond, func() { _ = c.conn.Close() })
		c.foreignResume[id] = pendingResume{session: session, timer: timer}
	}
	return true, err
}

func autoAttach(ctx context.Context, client *cdp, session string, types ...string) error {
	return client.call(ctx, session, "Target.setAutoAttach", map[string]any{
		"autoAttach": true, "flatten": true, "waitForDebuggerOnStart": true, "filter": targetFilter(types...),
	}, nil)
}

func targetFilter(types ...string) []map[string]any {
	filter := make([]map[string]any, 0, len(types)+1)
	for _, kind := range types {
		filter = append(filter, map[string]any{"type": kind})
	}
	return append(filter, map[string]any{"exclude": true})
}

func (w *profileWatch) handle(ctx context.Context, client *cdp, event targetEvent) error {
	if event.Method == "Target.attachedToTarget" {
		// Explicit attachment emits the same event. Only the automatic watcher
		// consumes it, and only for a session that it has not already accepted.
		if !w.early || w.sessions[event.Params.Info.ID] == event.Params.Session {
			return nil
		}
		return w.handleEarlyTarget(ctx, client, event)
	}
	if event.Method == "Target.detachedFromTarget" {
		for id, session := range w.sessions {
			if session == event.Params.Session {
				delete(w.sessions, id)
			}
		}
		return nil
	}
	if event.Method == "Target.targetDestroyed" {
		delete(w.sessions, event.Params.ID)
		return nil
	}
	if !event.isDiscovery() {
		return nil
	}
	info := event.Params.Info
	if info.Context != w.context || w.sessions[info.ID] != "" || !isWebTarget(info) {
		return nil
	}
	session, err := client.attach(ctx, info, false)
	if err != nil {
		// Normal navigation or closure can replace a target between discovery and
		// attachment. Let a subsequent discovery event observe its new state.
		if strings.Contains(err.Error(), "No target with given id") ||
			strings.Contains(err.Error(), "Chrome target changed during attachment") {
			return nil
		}
		return err
	}
	if err := client.setZone(ctx, session, w.zone); err != nil {
		if errors.Is(err, errTargetDetached) {
			return nil
		}
		return err
	}
	w.sessions[info.ID] = session
	return nil
}

// Allow a slow renderer to start without leaving a stalled target paused indefinitely.
const earlyZoneTimeout = 3 * time.Second

func (w *profileWatch) handleEarlyTarget(ctx context.Context, client *cdp, event targetEvent) error {
	params := event.Params
	info, session := params.Info, params.Session
	use := info.Context == w.context && w.sessions[info.ID] == "" && isEarlyClockTarget(info)
	var applyErr error
	if use {
		if params.Waiting {
			applyErr = client.callWithin(ctx, session, "Emulation.setTimezoneOverride",
				map[string]string{"timezoneId": w.zone}, nil, earlyZoneTimeout)
		} else {
			applyErr = client.setZone(ctx, session, w.zone)
		}
		if applyErr == nil && (info.Type == "page" || info.Type == "iframe") {
			applyErr = autoAttach(ctx, client, session, "iframe", "worker")
		}
		if applyErr == nil {
			w.sessions[info.ID] = session
		}
	}
	var transportErr net.Error
	if errors.As(applyErr, &transportErr) && transportErr.Timeout() {
		return fmt.Errorf("Chrome %s target: %w", info.Type, applyErr)
	}
	if errors.Is(applyErr, errTargetDetached) {
		return nil
	}
	// Every paused target must resume, including targets in other profiles.
	// If CDP becomes unavailable the caller closes the connection.
	var resumeErr error
	if params.Waiting {
		resumeErr = client.call(ctx, session, "Runtime.runIfWaitingForDebugger", nil, nil)
	}
	if errors.Is(resumeErr, errTargetDetached) {
		delete(w.sessions, info.ID)
		resumeErr = nil
	}
	if !use && resumeErr == nil {
		_ = client.call(ctx, "", "Target.detachFromTarget", map[string]string{"sessionId": session}, nil)
	}
	// A read timeout makes the WebSocket unusable. Closing it releases
	// Chrome's paused targets and drops every override from this session.
	if err := errors.Join(applyErr, resumeErr); err != nil {
		return fmt.Errorf("Chrome %s target: %w", info.Type, err)
	}
	return nil
}

func isEarlyClockTarget(info target) bool {
	// Chrome reuses the New Tab page target for the first web navigation.
	// Detaching here leaves no new attachment to pause before that site's scripts.
	if info.Type == "page" && info.URL == "chrome://newtab/" {
		return true
	}
	if (info.Type == "page" || info.Type == "iframe") && (info.URL == "" || info.URL == "about:blank") {
		return true
	}
	return isWebTarget(info)
}

func isWebTarget(info target) bool {
	worker := false
	switch info.Type {
	case "page", "iframe":
	case "worker", "shared_worker", "service_worker":
		worker = true
	default:
		return false
	}
	address, err := url.Parse(info.URL)
	if err != nil {
		return false
	}
	if worker && address.Scheme == "blob" {
		address, err = url.Parse(address.Opaque)
	}
	return err == nil && address.Hostname() != "" && (address.Scheme == "http" || address.Scheme == "https")
}
