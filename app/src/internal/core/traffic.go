package core

import (
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

const trafficPrefix = "MAGICPROXY_TRAFFIC_V1 "

type TrafficSample struct {
	Session       string `json:"session"`
	ElapsedMS     int64  `json:"elapsedMs"`
	UploadBytes   int64  `json:"uploadBytes"`
	DownloadBytes int64  `json:"downloadBytes"`
}

func (m *Manager) recordTraffic(cmd *exec.Cmd, line string) {
	fields := strings.Fields(strings.TrimPrefix(line, trafficPrefix))
	if len(fields) != 3 {
		return
	}
	elapsed, elapsedErr := strconv.ParseInt(fields[0], 10, 64)
	upload, uploadErr := strconv.ParseInt(fields[1], 10, 64)
	download, downloadErr := strconv.ParseInt(fields[2], 10, 64)
	if elapsedErr != nil || uploadErr != nil || downloadErr != nil || elapsed <= 0 || upload < 0 || download < 0 {
		return
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cmd != cmd {
		return
	}
	previous := m.traffic
	if previous != nil && (elapsed <= previous.ElapsedMS || upload < previous.UploadBytes || download < previous.DownloadBytes) {
		return
	}
	m.traffic = &TrafficSample{
		Session:       fmt.Sprintf("%d-%d", cmd.Process.Pid, m.startedAt.UnixNano()),
		ElapsedMS:     elapsed,
		UploadBytes:   upload,
		DownloadBytes: download,
	}
	m.trafficAt = time.Now()
}

func (m *Manager) Traffic() *TrafficSample {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.ready || m.traffic == nil || time.Since(m.trafficAt) > 3*time.Second {
		return nil
	}
	// recordTraffic replaces the pointer and never mutates a published sample.
	return m.traffic
}
