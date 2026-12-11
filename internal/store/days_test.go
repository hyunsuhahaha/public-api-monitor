package store

import (
	"context"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/hyunsuhahaha/public-api-monitor/internal/probe"
)

// Days reads the hourly rollups; it must give what grouping the raw verdicts by KST day
// gives, across a KST midnight (15:00 UTC) and for every kind of status.
func TestDaysMatchesRawVerdicts(t *testing.T) {
	ctx := context.Background()
	st, err := Open(filepath.Join(t.TempDir(), "d.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	statuses := []probe.Status{probe.StatusOK, probe.StatusSlow, probe.StatusStale, probe.StatusError, probe.StatusDown, probe.StatusClient, probe.StatusMaint}
	start := time.Date(2026, 12, 1, 13, 0, 0, 0, time.UTC) // 22:00 KST
	for i := 0; i < 3*24*12; i++ {                         // three days of 5-minute verdicts
		at := start.Add(time.Duration(i) * 5 * time.Minute)
		for j, id := range []string{"a", "b"} {
			v := Verdict{TargetID: id, At: at, Status: statuses[(i*(j+2))%len(statuses)]}
			if err := st.SaveVerdict(ctx, v); err != nil {
				t.Fatal(err)
			}
		}
	}
	since := start.Add(90 * time.Minute) // mid-hour: Days starts at that hour
	got, err := st.Days(ctx, since)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := st.db.QueryContext(ctx, `
		SELECT target, date(at/1000, 'unixepoch', '+9 hours') AS d,
		       SUM(status NOT IN ('client','maint')), SUM(status IN ('ok','slow','stale')),
		       SUM(status IN ('slow','stale')), SUM(status IN ('error','down'))
		FROM verdicts WHERE at>=? GROUP BY target, d ORDER BY target, d`, hourOf(since))
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	want := map[string][]Day{}
	for rows.Next() {
		var id string
		var d Day
		if err := rows.Scan(&id, &d.Date, &d.Counted, &d.Healthy, &d.Degraded, &d.Outage); err != nil {
			t.Fatal(err)
		}
		want[id] = append(want[id], d)
	}
	if len(want["a"]) != 4 || !reflect.DeepEqual(got, want) {
		t.Fatalf("got  %+v\nwant %+v", got, want)
	}
}

// The daily and latency queries must read only their time range: on the e2-micro host's
// disk a whole-table walk made one export run past its time limit.
func TestRangeQueriesUseTimeIndexes(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "p.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	for q, want := range map[string]string{
		`SELECT target, date(hour/1000, 'unixepoch', '+9 hours') AS d, SUM(counted) FROM hourly WHERE location='*' AND hour>=1 GROUP BY target, d`: "COVERING INDEX hourly_verdict_days",
		`SELECT target, latency_ms FROM checks INDEXED BY checks_at WHERE at>=1 AND status IN ('ok') ORDER BY target, at`:                          "INDEX checks_at",
	} {
		rows, err := st.db.Query("EXPLAIN QUERY PLAN " + q)
		if err != nil {
			t.Fatal(err)
		}
		var plan string
		for rows.Next() {
			var id, parent, notused int
			var detail string
			rows.Scan(&id, &parent, &notused, &detail)
			plan += detail + "; "
		}
		rows.Close()
		if !strings.Contains(plan, want) {
			t.Errorf("%s\nplan %q, want %q", q, plan, want)
		}
	}
}
