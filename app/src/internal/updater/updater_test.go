package updater

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestUpdateLockWaitsAndCancels(t *testing.T) {
	dest := filepath.Join(t.TempDir(), "sing-box.exe")
	release, err := lockUpdate(context.Background(), dest)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	if acquired, err := lockUpdate(ctx, dest); !errors.Is(err, context.DeadlineExceeded) {
		if acquired != nil {
			acquired()
		}
		release()
		t.Fatalf("second owner should time out, got %v", err)
	}
	release()
	acquired, err := lockUpdate(context.Background(), dest)
	if err != nil {
		t.Fatal(err)
	}
	acquired()
}

func zipData(t *testing.T, entries map[string][]byte) []byte {
	t.Helper()
	var data bytes.Buffer
	writer := zip.NewWriter(&data)
	for name, value := range entries {
		f, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = f.Write(value); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}
func TestStageRejectsUntrustedPayload(t *testing.T) {
	for _, scenario := range []struct {
		name      string
		entries   map[string][]byte
		wrongHash bool
		expected  string
	}{
		{"hash", map[string][]byte{"sing-box.exe": []byte("dummy")}, true, "SHA256"},
		{"duplicate", map[string][]byte{"one/sing-box.exe": []byte("dummy"), "two/sing-box.exe": []byte("dummy")}, false, "duplicate"},
		{"notPE", map[string][]byte{"sing-box.exe": []byte("dummy")}, false, "invalid PE"},
		{"missing", map[string][]byte{"readme.txt": []byte("dummy")}, false, "missing"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			data := zipData(t, scenario.entries)
			hash := sha256.Sum256(data)
			expected := hex.EncodeToString(hash[:])
			if scenario.wrongHash {
				expected = strings.Repeat("0", 64)
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write(data) }))
			defer server.Close()
			dir := t.TempDir()
			_, err := downloadStage(context.Background(), server.URL, filepath.Join(dir, "sing-box.exe"), expected)
			if err == nil || !strings.Contains(err.Error(), scenario.expected) {
				t.Fatalf("wanted %q, got %v", scenario.expected, err)
			}
			files, _ := os.ReadDir(dir)
			if len(files) != 0 {
				t.Fatalf("temporary artifacts left: %v", files)
			}
		})
	}
}
func TestStageCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := downloadStage(ctx, "https://github.com/unreachable", filepath.Join(t.TempDir(), "core.exe"), ApprovedSHA256)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("wanted cancellation, got %v", err)
	}
}
func TestVersionPolicy(t *testing.T) {
	for _, invalid := range []string{"1.14.2-beta", "unknown", "prefix 1.14.2", "1.14.2 extra", ""} {
		if NormalizeVersion(invalid) != "" {
			t.Errorf("accepted %q", invalid)
		}
	}
	if NormalizeVersion("v1.13.16") != "1.13.16" {
		t.Fatal("valid version rejected")
	}
}

func TestReplacementRollbackAndCancellation(t *testing.T) {
	for _, scenario := range []string{"success", "staged failure", "activated failure", "cancel during activation"} {
		t.Run(scenario, func(t *testing.T) {
			dir := t.TempDir()
			dest := filepath.Join(dir, "core.exe")
			stage := filepath.Join(dir, "stage.exe")
			if err := os.WriteFile(dest, []byte("old"), 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(stage, []byte("new"), 0600); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			err := commitStage(ctx, stage, dest, func(path string) error {
				if scenario == "staged failure" && path == stage {
					return errors.New("bad staged config")
				}
				if scenario == "activated failure" && path == dest {
					return errors.New("early crash")
				}
				if scenario == "cancel during activation" && path == dest {
					cancel()
				}
				return nil
			})
			actual, readErr := os.ReadFile(dest)
			if readErr != nil {
				t.Fatal("executable missing", readErr)
			}
			if scenario == "success" {
				if err != nil || string(actual) != "new" {
					t.Fatal(err, string(actual))
				}
			} else {
				if err == nil || string(actual) != "old" {
					t.Fatal("failed update did not restore previous binary", err, string(actual))
				}
			}
			entries, _ := os.ReadDir(dir)
			for _, e := range entries {
				if strings.Contains(e.Name(), "rollback") || strings.HasSuffix(e.Name(), ".failed") {
					t.Fatal("transaction artifact left", e.Name())
				}
			}
		})
	}
}

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }
func TestBlockedApprovalDoesNotContactNetwork(t *testing.T) {
	if ApprovedForDistribution {
		t.Skip("Distribution is approved")
	}
	previous := apiClient
	defer func() { apiClient = previous }()
	apiClient = &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		t.Fatal("Blocked approval must not contact network")
		return nil, errors.New("unexpected request")
	})}
	_, err := ApprovedSingBox(context.Background())
	if err == nil || !strings.Contains(err.Error(), "pending") {
		t.Fatal(err)
	}
}
func TestApprovedReleaseRejectsWrongOrigin(t *testing.T) {
	_, err := validateApprovedURL("https://attacker.example/core.zip")
	if err == nil || !strings.Contains(err.Error(), "untrusted") {
		t.Fatal(err)
	}
}
