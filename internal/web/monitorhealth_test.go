package web

import (
	"testing"
	"time"

	"github.com/hyunsuhahaha/public-api-monitor/internal/config"
)

// every minute from..to (inclusive), like a monitor checking without pause
func run(from, to time.Time) []time.Time {
	var out []time.Time
	for t := from; !t.After(to); t = t.Add(time.Minute) {
		out = append(out, t)
	}
	return out
}

func TestLocationHealthGaps(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	start := now.Add(-MonitorWindow)
	// checking all month except a 60-minute hole; cycles 8 minutes apart are not gaps
	marks := run(start, now.Add(-48*time.Hour))
	for t := now.Add(-48 * time.Hour).Add(8 * time.Minute); t.Before(now.Add(-24 * time.Hour)); t = t.Add(8 * time.Minute) {
		marks = append(marks, t)
	}
	holeFrom := now.Add(-24 * time.Hour)
	marks = append(marks, holeFrom)
	marks = append(marks, run(holeFrom.Add(61*time.Minute), now)...)

	m := locationHealth("us", "미국 서부", marks, now)
	if m.Stopped || m.GapCount != 1 || m.GapMinutes != 60 {
		t.Fatalf("one 60-minute gap, not stopped: %+v", m)
	}
	if g := m.Gaps[0]; !g.From.Equal(holeFrom.Add(time.Minute)) || g.Minutes != 60 || g.Open {
		t.Fatalf("gap: %+v", g)
	}
	want := 1 - 60.0/(30*24*60)
	if m.Coverage < want-1e-9 || m.Coverage > want+1e-9 {
		t.Fatalf("coverage %v, want %v", m.Coverage, want)
	}
}

func TestLocationHealthStopped(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	// a location that began 2 days ago and has said nothing for 40 minutes
	m := locationHealth("kr", "한국 서울", run(now.Add(-48*time.Hour), now.Add(-41*time.Minute)), now)
	if !m.Stopped || m.GapCount != 1 || !m.Gaps[0].Open || m.Gaps[0].Minutes != 40 {
		t.Fatalf("stopped 40 minutes: %+v", m)
	}
	if !m.Since.Equal(now.Add(-48 * time.Hour)) {
		t.Fatalf("judged from its first check, not 30 days back: %v", m.Since)
	}
	if m.Coverage <= 0.98 || m.Coverage >= 0.99 {
		t.Fatalf("40 of 2880 minutes missed: %v", m.Coverage)
	}
}

func TestMonitorHealthLocations(t *testing.T) {
	now := time.Now()
	cfg := &config.Config{Locations: []config.Location{{ID: "us", Name: "미국 서부"}, {ID: "kr", Name: "한국 서울"}}}
	got := monitorHealth(cfg, map[string][]time.Time{"us": {now}, "zz": {now}}, now)
	if len(got) != 3 || got[0].ID != "us" || got[1].ID != "kr" || got[2].ID != "zz" {
		t.Fatalf("configured in order, then the rest: %+v", got)
	}
	if got[1].LastAt != nil || got[1].Coverage != -1 {
		t.Fatalf("a location with no checks has no record: %+v", got[1])
	}
}
