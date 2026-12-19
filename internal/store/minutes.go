package store

import (
	"context"
	"time"
)

// Which minutes each probe location recorded at least one check in: the monitor's own
// record of when it was running. A stretch with no minute is a stretch it measured
// nothing, and the public page says so instead of letting it pass for "no outage".
// One small row per location and minute (a month is ~43k rows at most), so the 30-day
// view never scans the raw checks.
const minutesSchema = `
CREATE TABLE IF NOT EXISTS monitor_minutes (
	location TEXT    NOT NULL,
	minute   INTEGER NOT NULL, -- unix ms at the start of the minute
	PRIMARY KEY (location, minute)
) WITHOUT ROWID;
`

func minuteOf(t time.Time) int64 { return t.Truncate(time.Minute).UnixMilli() }

func markMinute(ctx context.Context, x execer, location string, at time.Time) error {
	_, err := x.ExecContext(ctx, `INSERT OR IGNORE INTO monitor_minutes(location, minute) VALUES(?,?)`, location, minuteOf(at))
	return err
}

// backfillMinutes fills monitor_minutes once from the raw checks (a database from before it).
func (s *Store) backfillMinutes(ctx context.Context) error {
	var have int
	s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM monitor_minutes`).Scan(&have)
	if have > 0 {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO monitor_minutes(location, minute)
		SELECT DISTINCT location, (at/60000)*60000 FROM checks`)
	return err
}

// MonitorMinutes: per location, the minutes since a time with at least one check, oldest first.
func (s *Store) MonitorMinutes(ctx context.Context, since time.Time) (map[string][]time.Time, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT location, minute FROM monitor_minutes WHERE minute>=? ORDER BY location, minute`, ms(since))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]time.Time{}
	for rows.Next() {
		var loc string
		var m int64
		if err := rows.Scan(&loc, &m); err != nil {
			return nil, err
		}
		out[loc] = append(out[loc], time.UnixMilli(m))
	}
	return out, rows.Err()
}
