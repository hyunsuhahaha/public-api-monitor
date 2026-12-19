package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

// Litestream writes the same file every second. A transaction that reads before it writes
// (as ObservePaths does) used to fail at once with "database is locked" when that other
// writer held the lock, without waiting: production logged it a dozen times an hour as
// "save shape". It must wait for the lock and then succeed.
func TestWriteWaitsForAnotherProcessesLock(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "b.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// the other process: its own connection, holding the write lock for a moment
	other, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	if _, err := other.Exec(`CREATE TABLE IF NOT EXISTS other_seq(n INTEGER)`); err != nil {
		t.Fatal(err)
	}
	conn, err := other.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, `BEGIN IMMEDIATE`); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, `INSERT INTO other_seq VALUES(1)`); err != nil {
		t.Fatal(err)
	}
	released := make(chan error, 1)
	go func() {
		time.Sleep(300 * time.Millisecond)
		_, err := conn.ExecContext(ctx, `COMMIT`)
		released <- err
	}()

	at := time.Now()
	added, _, err := st.ObservePaths(ctx, "a", []string{"x.y"}, at, 0)
	if err != nil {
		t.Fatalf("ObservePaths while another writer held the lock: %v", err)
	}
	if len(added) != 1 {
		t.Errorf("added %v, want [x.y]", added)
	}
	if err := <-released; err != nil {
		t.Fatal(err)
	}
}
