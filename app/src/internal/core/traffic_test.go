package core

import (
	"os"
	"os/exec"
	"testing"
	"time"
)

func TestTrafficReportsOnlyCurrentFreshCore(t *testing.T) {
	active := &exec.Cmd{Process: &os.Process{Pid: 1234}}
	old := &exec.Cmd{Process: &os.Process{Pid: 4321}}
	manager := &Manager{cmd: active, ready: true, startedAt: time.Now()}

	manager.recordTraffic(old, trafficPrefix+"1000 500 600")
	if manager.Traffic() != nil {
		t.Fatal("accepted a sample from the previous core")
	}

	manager.recordTraffic(active, trafficPrefix+"1000 15 30")
	sample := manager.Traffic()
	if sample == nil || sample.ElapsedMS != 1000 || sample.UploadBytes != 15 || sample.DownloadBytes != 30 || sample.Session == "" {
		t.Fatalf("unexpected first sample: %+v", sample)
	}

	for _, invalid := range []string{"1000 45 60", "2000 14 60", "3000 20 -1", "broken", "2000 45 60 extra"} {
		manager.recordTraffic(active, trafficPrefix+invalid)
	}
	if manager.Traffic() != sample {
		t.Fatal("replaced a valid sample with invalid or out-of-order data")
	}

	manager.recordTraffic(active, trafficPrefix+"2000 25 40")
	if next := manager.Traffic(); next == nil || next.Session != sample.Session || next.ElapsedMS != 2000 {
		t.Fatalf("new sample lost session identity: %+v", next)
	}
	manager.trafficAt = time.Now().Add(-4 * time.Second)
	if manager.Traffic() != nil {
		t.Fatal("reported stale data")
	}
}
