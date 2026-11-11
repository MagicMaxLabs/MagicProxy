// Package updater installs only archives explicitly approved with this host.
package updater

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"debug/pe"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const releaseAPI = "https://api.github.com/repos/SagerNet/sing-box/releases/"
const maxArchive = int64(256 * 1024 * 1024)
const maxExecutable = int64(128 * 1024 * 1024)

var apiClient = &http.Client{Timeout: 30 * time.Second}
var downloadClient = &http.Client{Timeout: 10 * time.Minute, CheckRedirect: func(req *http.Request, via []*http.Request) error {
	if len(via) >= 8 {
		return fmt.Errorf("too many download redirects")
	}
	if req.URL.Scheme != "https" || !allowedDownloadHost(req.URL.Hostname()) {
		return fmt.Errorf("untrusted download redirect")
	}
	return nil
}}

func allowedDownloadHost(host string) bool {
	return host == "github.com" || host == "release-assets.githubusercontent.com" || host == "objects.githubusercontent.com"
}

type asset struct {
	Name string `json:"name"`
	URL  string `json:"browser_download_url"`
}
type release struct {
	TagName string  `json:"tag_name"`
	Assets  []asset `json:"assets"`
}

func httpGet(ctx context.Context, client *http.Client, address string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "MagicProxy-Updater")
	return client.Do(req)
}
func fetchRelease(ctx context.Context, tag string) (string, string, error) {
	resp, err := httpGet(ctx, apiClient, releaseAPI+tag)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", "", fmt.Errorf("github api status %d", resp.StatusCode)
	}
	var rel release
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2*1024*1024)).Decode(&rel); err != nil {
		return "", "", err
	}
	name := "sing-box-" + NormalizeVersion(rel.TagName) + "-windows-amd64.zip"
	for _, a := range rel.Assets {
		if a.Name == name {
			return rel.TagName, a.URL, nil
		}
	}
	return "", "", fmt.Errorf("no exact windows-amd64 asset")
}
func LatestSingBox() (string, string, error) { return fetchRelease(context.Background(), "latest") }

var versionRe = regexp.MustCompile(`(?:^v?)(\d+\.\d+\.\d+)$`)

func NormalizeVersion(s string) string {
	match := versionRe.FindStringSubmatch(strings.TrimSpace(s))
	if len(match) == 2 {
		return match[1]
	}
	return ""
}
func Major(v string) string { return strings.Split(v, ".")[0] }
func ApprovedSingBox(ctx context.Context) (string, error) {
	if !ApprovedForDistribution {
		return "", fmt.Errorf("core distribution approval is pending security acceptance")
	}
	tag, address, err := fetchRelease(ctx, "tags/v"+ApprovedVersion)
	if err != nil {
		return "", err
	}
	if NormalizeVersion(tag) != ApprovedVersion {
		return "", fmt.Errorf("release version differs from approval")
	}
	return validateApprovedURL(address)
}
func validateApprovedURL(address string) (string, error) {
	u, err := url.Parse(address)
	if err != nil {
		return "", err
	}
	expected := "/SagerNet/sing-box/releases/download/v" + ApprovedVersion + "/sing-box-" + ApprovedVersion + "-windows-amd64.zip"
	if u.Scheme != "https" || u.Host != "github.com" || u.Path != expected || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("untrusted archive URL")
	}
	return address, nil
}
func downloadStage(ctx context.Context, address, dest, expectedHash string) (string, error) {
	resp, err := httpGet(ctx, downloadClient, address)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("download status %d", resp.StatusCode)
	}
	if resp.ContentLength > maxArchive {
		return "", fmt.Errorf("archive too large")
	}
	archive, err := os.CreateTemp(filepath.Dir(dest), ".magicproxy-core-*.zip")
	if err != nil {
		return "", err
	}
	defer os.Remove(archive.Name())
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(archive, hash), io.LimitReader(resp.Body, maxArchive+1))
	closeErr := archive.Close()
	if err != nil {
		return "", err
	}
	if closeErr != nil {
		return "", closeErr
	}
	if size > maxArchive {
		return "", fmt.Errorf("archive too large")
	}
	if hex.EncodeToString(hash.Sum(nil)) != expectedHash {
		return "", fmt.Errorf("archive SHA256 mismatch")
	}
	zr, err := zip.OpenReader(archive.Name())
	if err != nil {
		return "", err
	}
	defer zr.Close()
	var found *zip.File
	for _, f := range zr.File {
		if filepath.Base(strings.ReplaceAll(f.Name, "\\", "/")) == "sing-box.exe" {
			if found != nil {
				return "", fmt.Errorf("duplicate core executable")
			}
			found = f
		}
	}
	if found == nil || found.FileInfo().IsDir() || found.UncompressedSize64 > uint64(maxExecutable) {
		return "", fmt.Errorf("missing or oversized executable")
	}
	rc, err := found.Open()
	if err != nil {
		return "", err
	}
	defer rc.Close()
	stage, err := os.CreateTemp(filepath.Dir(dest), ".magicproxy-core-*.exe")
	if err != nil {
		return "", err
	}
	ok := false
	defer func() {
		stage.Close()
		if !ok {
			os.Remove(stage.Name())
		}
	}()
	size, err = io.Copy(stage, io.LimitReader(rc, maxExecutable+1))
	if err != nil {
		return "", err
	}
	if size > maxExecutable {
		return "", fmt.Errorf("executable too large")
	}
	if err = stage.Close(); err != nil {
		return "", err
	}
	binary, err := pe.Open(stage.Name())
	if err != nil {
		return "", fmt.Errorf("invalid PE executable: %w", err)
	}
	machine := binary.FileHeader.Machine
	binary.Close()
	if machine != pe.IMAGE_FILE_MACHINE_AMD64 {
		return "", fmt.Errorf("wrong core architecture")
	}
	if err = ctx.Err(); err != nil {
		return "", err
	}
	ok = true
	return stage.Name(), nil
}

// InstallApproved keeps the old executable until staged validation and a controlled
// start of the replacement both succeed. Callbacks must stop their probe processes.
func InstallApproved(ctx context.Context, dest string, validate func(string) error) error {
	address, err := ApprovedSingBox(ctx)
	if err != nil {
		return err
	}
	stage, err := downloadStage(ctx, address, dest, ApprovedSHA256)
	if err != nil {
		return err
	}
	defer os.Remove(stage)
	return commitStage(ctx, stage, dest, validate)
}

func commitStage(ctx context.Context, stage, dest string, validate func(string) error) error {
	releaseLock, err := lockUpdate(ctx, dest)
	if err != nil {
		return err
	}
	defer releaseLock()
	if err = validate(stage); err != nil {
		return err
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	backup, err := os.CreateTemp(filepath.Dir(dest), ".magicproxy-rollback-*.exe")
	if err != nil {
		return err
	}
	bak := backup.Name()
	backup.Close()
	os.Remove(bak)
	if err = renameRetry(dest, bak); err != nil {
		return err
	}
	committed := false
	defer func() {
		if committed {
			os.Remove(bak)
		}
	}()
	if err = renameRetry(stage, dest); err != nil {
		if restoreErr := renameRetry(bak, dest); restoreErr != nil {
			return fmt.Errorf("replacement failed: %v; rollback failed: %v; retained backup %s", err, restoreErr, bak)
		}
		return err
	}
	if err = ctx.Err(); err == nil {
		err = validate(dest)
	}
	if err == nil {
		err = ctx.Err()
	}
	if err != nil {
		failed := stage + ".failed"
		if moveErr := renameRetry(dest, failed); moveErr != nil {
			return fmt.Errorf("validation failed: %v; cannot remove failed core: %v; retained backup %s", err, moveErr, bak)
		}
		defer os.Remove(failed)
		if restoreErr := renameRetry(bak, dest); restoreErr != nil {
			return fmt.Errorf("validation failed: %v; rollback failed: %v; retained backup %s", err, restoreErr, bak)
		}
		return fmt.Errorf("core update rolled back: %w", err)
	}
	committed = true
	return nil
}
func renameRetry(from, to string) error {
	var err error
	for i := 0; i < 12; i++ {
		if err = os.Rename(from, to); err == nil {
			return nil
		}
		time.Sleep(300 * time.Millisecond)
	}
	return err
}
