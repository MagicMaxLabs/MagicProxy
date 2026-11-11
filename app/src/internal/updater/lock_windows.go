//go:build windows

package updater

import (
	"context"
	"errors"
	"syscall"
	"time"
)

// A share-denied handle serializes replacement across browser host processes.
// Closing the handle (including on process death) releases the lock. Retain the
// empty lock file: removing it after close would race with the next owner.
func lockUpdate(ctx context.Context, dest string) (func(), error) {
	name, err := syscall.UTF16PtrFromString(dest + ".magicproxy-update.lock")
	if err != nil {
		return nil, err
	}
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		handle, err := syscall.CreateFile(name, syscall.GENERIC_READ|syscall.GENERIC_WRITE, 0, nil, syscall.OPEN_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
		if err == nil {
			return func() { syscall.CloseHandle(handle) }, nil
		}
		if !errors.Is(err, syscall.Errno(32)) && !errors.Is(err, syscall.Errno(33)) {
			return nil, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}
