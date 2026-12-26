package core

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

// Pinned Windows client. Only the test binary substitutes its own digest.
var coreDigest = "ff9f322e3affcd3ce591d2515d479d77eec1c43b8b3b6742df370bab8f34f50a"

var (
	errAdapterUnavailable = errors.New("network adapter unavailable")
	errAdapterUnsupported = errors.New("unsupported adapter binding for this profile")
)

func ProfileErrorCode(err error, fallback string) string {
	switch {
	case errors.Is(err, errAdapterUnsupported):
		return "adapter_unsupported"
	case errors.Is(err, errAdapterUnavailable):
		return "adapter_unavailable"
	case errors.Is(err, errInvalidConfig):
		return "invalid_config"
	default:
		return fallback
	}
}

func coreCheckError(output string) error {
	switch strings.TrimSpace(output) {
	case "ADAPTER_UNAVAILABLE":
		return errAdapterUnavailable
	case "ADAPTER_UNSUPPORTED":
		return errAdapterUnsupported
	default:
		return errInvalidConfig
	}
}

// Only forward documented, address-free events to the extension.
func coreDiagnostic(line string) string {
	code, ok := strings.CutPrefix(line, "MAGICPROXY_DIAGNOSTIC_V1 ")
	if !ok {
		return ""
	}
	switch code {
	case "ADAPTER_UNAVAILABLE", "ADAPTER_UNSUPPORTED", "TCP_DIAL_FAILED", "TCP_DIAL_TIMEOUT",
		"TLS_FAILED", "REALITY_HANDSHAKE_FAILED", "REALITY_AUTH_FAILED", "TIMEOUT", "CANCELLED",
		"PROXY_REQUEST_FAILED", "AUTH_FAILED", "PROTOCOL_ERROR", "UDP_UNSUPPORTED", "SS_REMOTE_CLOSED_BEFORE_SALT":
		return code
	}
	return ""
}

func verifyCore(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("MagicCore is missing: %w", err)
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return err
	}
	if fmt.Sprintf("%x", hash.Sum(nil)) != coreDigest {
		return fmt.Errorf("MagicCore integrity check failed")
	}
	return nil
}
