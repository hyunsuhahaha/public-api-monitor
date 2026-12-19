package web

import (
	"sort"
	"time"

	"github.com/hyunsuhahaha/public-api-monitor/internal/config"
)

// The monitor's own record, shown to the people who read its verdicts: a page that says
// "정상" is worth something only if the monitor was checking at the time. Each probe
// location is judged from the minutes it recorded a check in (store.MonitorMinutes).
// The host runs a cycle every 5 minutes and a cycle takes a few; a stretch longer than
// GapAfter with no check at all is time nothing was measured.

// GapAfter: no check for longer than this is a measurement gap.
const GapAfter = 15 * time.Minute

// MonitorWindow is how far back the record goes.
const MonitorWindow = 30 * 24 * time.Hour

// MonitorLocation is one probe location's record over MonitorWindow.
type MonitorLocation struct {
	ID     string     `json:"id"`
	Name   string     `json:"name"`
	LastAt *time.Time `json:"lastAt"` // newest check; nil: none in the window
	// Since: where the record starts (MonitorWindow ago, or the location's first check)
	Since time.Time `json:"since"`
	// Coverage: share of the time since Since that was not inside a gap; -1 without checks
	Coverage   float64 `json:"coverage"`
	GapCount   int     `json:"gapCount"`
	GapMinutes int     `json:"gapMinutes"`
	// Stopped: no check for longer than GapAfter right now (the last gap is still open)
	Stopped bool         `json:"stopped"`
	Gaps    []MonitorGap `json:"gaps"` // newest first, at most 5
}

// MonitorGap is one stretch without any check.
type MonitorGap struct {
	From    time.Time `json:"from"`
	To      time.Time `json:"to"` // now, while Open
	Minutes int       `json:"minutes"`
	Open    bool      `json:"open,omitempty"`
}

// monitorHealth builds the record of every location: the configured ones in their order,
// then any other location that left checks.
func monitorHealth(cfg *config.Config, minutes map[string][]time.Time, now time.Time) []MonitorLocation {
	ids := []string{}
	seen := map[string]bool{}
	for _, l := range cfg.Locations {
		ids, seen[l.ID] = append(ids, l.ID), true
	}
	var extra []string
	for id := range minutes {
		if !seen[id] {
			extra = append(extra, id)
		}
	}
	sort.Strings(extra)
	out := []MonitorLocation{}
	for _, id := range append(ids, extra...) {
		out = append(out, locationHealth(id, cfg.LocationName(id), minutes[id], now))
	}
	return out
}

func locationHealth(id, name string, marks []time.Time, now time.Time) MonitorLocation {
	start := now.Add(-MonitorWindow)
	m := MonitorLocation{ID: id, Name: name, Since: start, Coverage: -1, Gaps: []MonitorGap{}}
	if len(marks) == 0 {
		return m
	}
	if marks[0].After(start) {
		start = marks[0] // a location that began inside the window is judged from its first check
	}
	m.Since = start
	last := marks[len(marks)-1]
	m.LastAt = &last
	var gaps []MonitorGap
	add := func(from, to time.Time, open bool) {
		if from.Before(start) {
			from = start
		}
		if !to.After(from) {
			return
		}
		gaps = append(gaps, MonitorGap{From: from, To: to, Minutes: int(to.Sub(from) / time.Minute), Open: open})
	}
	for i := 1; i < len(marks); i++ {
		// a minute mark stands for the whole minute: the gap starts when that minute ends
		if marks[i].Sub(marks[i-1]) > GapAfter {
			add(marks[i-1].Add(time.Minute), marks[i], false)
		}
	}
	if now.Sub(last) > GapAfter {
		add(last.Add(time.Minute), now, true)
		m.Stopped = true
	}
	var missed time.Duration
	for _, g := range gaps {
		missed += g.To.Sub(g.From)
	}
	m.GapCount, m.GapMinutes = len(gaps), int(missed/time.Minute)
	if span := now.Sub(start); span > 0 {
		m.Coverage = max(0, 1-float64(missed)/float64(span))
	}
	for i := len(gaps) - 1; i >= 0 && len(m.Gaps) < 5; i-- {
		m.Gaps = append(m.Gaps, gaps[i])
	}
	return m
}
