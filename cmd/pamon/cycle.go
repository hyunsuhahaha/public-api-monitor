package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/hyunsuhahaha/public-api-monitor/internal/config"
	"github.com/hyunsuhahaha/public-api-monitor/internal/incident"
	"github.com/hyunsuhahaha/public-api-monitor/internal/monitor"
	"github.com/hyunsuhahaha/public-api-monitor/internal/notify"
	"github.com/hyunsuhahaha/public-api-monitor/internal/official"
	"github.com/hyunsuhahaha/public-api-monitor/internal/probe"
	"github.com/hyunsuhahaha/public-api-monitor/internal/quorum"
	"github.com/hyunsuhahaha/public-api-monitor/internal/store"
	"github.com/hyunsuhahaha/public-api-monitor/internal/web"
)

// runCycle is one beat of a central driven by an outside scheduler (GitHub Actions cron):
// every target checked once into the database, incidents opened and closed as a server
// would, then optionally the pages written out as static files.
func runCycle(log *slog.Logger, cfg *config.Config, prober *probe.Prober, dbPath, location string, keep time.Duration, exportDir string) error {
	ctx := context.Background()
	st, err := store.Open(dbPath)
	if err != nil {
		return err
	}
	defer st.Close()
	c := &monitor.Central{
		Cfg: cfg, Store: st, Log: log, Location: location,
		Board:   quorum.NewBoard(),
		Tracker: incident.NewTracker(2, 2),
	}
	if hook := os.Getenv("PAMON_WEBHOOK_URL"); hook != "" {
		c.Notifier = notify.NewWebhook(hook, os.Getenv("PAMON_PUBLIC_URL"), log)
	}
	// A server keeps each target's run of bad and good verdicts in memory; a process per
	// beat replays the last hour of verdicts first, so "2 bad in a row" spans two runs.
	replayVerdicts(ctx, st, cfg, c.Tracker)
	if err := c.Start(ctx); err != nil {
		return err
	}
	// Remote probes' results arrive between runs (pamon -role ingest writes them); a
	// server would hold them on its board, a run reads them back to vote with its own.
	if byLoc, err := st.LatestByLocation(ctx, time.Now().Add(-time.Hour)); err == nil {
		for _, rs := range byLoc {
			for _, r := range rs {
				if r.Location != location {
					c.Board.Update(r)
				}
			}
		}
	}
	warmBaseline(ctx, st, cfg, prober, location)
	m := &monitor.Monitor{Cfg: cfg, Prober: prober, Sink: c, Log: log, MaxParallel: 4}
	started := time.Now()
	m.Round(ctx)
	log.Info("cycle done", "targets", len(cfg.Targets), "took", time.Since(started).Round(time.Millisecond))
	if n, err := st.Prune(ctx, time.Now().Add(-keep)); err == nil && n > 0 {
		log.Info("pruned old rows", "rows", n)
	}
	// providers' own status pages, read every beat so the lead-time comparison knows when
	// each one changed (and when pamon was not reading it)
	off := official.Fetch(ctx, prober.Client)
	recordOfficial(ctx, log, st, off, cfg.Interval.Duration)
	// and the incidents they posted: exact announcement times, the past included
	recordHistory(ctx, log, st, official.FetchHistory(ctx, prober.Client), time.Now())
	if exportDir == "" {
		return nil
	}
	srv := &web.Server{Cfg: cfg, Store: st, LastCheck: m.LastCheck, SlowLimit: prober.Baseline.Limit,
		Official: off, Snapshot: true,
		PublicURL: os.Getenv("PAMON_PUBLIC_URL"), Version: version, StartedAt: started}
	start := time.Now()
	spent, err := exportSite(srv.Handler(), cfg, exportDir, log)
	attrs := []any{"took", time.Since(start).Round(time.Millisecond)}
	for _, k := range slices.Sorted(maps.Keys(spent)) {
		attrs = append(attrs, k, spent[k].Round(time.Millisecond))
	}
	log.Info("export done", attrs...)
	return err
}

func recordOfficial(ctx context.Context, log *slog.Logger, st *store.Store, off map[string]official.Status, every time.Duration) {
	for _, p := range slices.Sorted(maps.Keys(off)) {
		o := off[p]
		// a run continues across one missed beat, not across a longer hole
		if err := st.RecordOfficial(ctx, p, o.Indicator, o.Description, o.FetchedAt, 3*every); err != nil {
			log.Error("record official status", "provider", p, "err", err)
		}
	}
}

func recordHistory(ctx context.Context, log *slog.Logger, st *store.Store, hist map[string]official.History, at time.Time) {
	n := 0
	for _, p := range slices.Sorted(maps.Keys(hist)) {
		h := hist[p]
		list := make([]store.OfficialIncident, 0, len(h.Incidents))
		for _, in := range h.Incidents {
			list = append(list, store.OfficialIncident{Provider: p, ID: in.ID, Name: in.Name, Impact: in.Impact, Created: in.Created, Resolved: in.Resolved, URL: in.URL})
		}
		if err := st.SaveOfficialIncidents(ctx, p, list, h.Since, at); err != nil {
			log.Error("record official incidents", "provider", p, "err", err)
			continue
		}
		n++
	}
	log.Info("official incidents read", "providers", n)
}

// removeOldVersions deletes earlier builds' hashed copies of an asset (app.<8 hex>.css)
// other than keep, so the export directory does not collect one per build.
func removeOldVersions(dir, f, keep string) {
	ext := path.Ext(f)
	old, _ := filepath.Glob(filepath.Join(dir, filepath.FromSlash(strings.TrimSuffix(f, ext)+".????????"+ext)))
	for _, o := range old {
		if filepath.ToSlash(o) != filepath.ToSlash(filepath.Join(dir, filepath.FromSlash(keep))) {
			os.Remove(o)
		}
	}
}

// embedFiles: each target's badges and widget.
func embedFiles(cfg *config.Config) []string {
	var out []string
	for _, t := range cfg.Targets {
		out = append(out, "badge/"+t.ID+".svg", "badge/"+t.ID+"-status.svg", "w/"+t.ID+".html")
	}
	return out
}

func targetIDs(cfg *config.Config) []string {
	ids := make([]string, len(cfg.Targets))
	for i, t := range cfg.Targets {
		ids[i] = t.ID
	}
	return ids
}

// exportKind groups an exported URL for the timing log: the path, plus the range for series.
func exportKind(u string) string {
	p, q, _ := strings.Cut(u, "?")
	switch {
	case strings.HasPrefix(p, "/api/v1/series"):
		v, _ := url.ParseQuery(q)
		k := "series_" + v.Get("range")
		if v.Get("shift") != "" {
			k += "_shift"
		}
		return k
	case strings.HasPrefix(p, "/api/v1/incidents/"):
		return "incident"
	case strings.HasPrefix(p, "/ai/targets/"):
		return "ai_target"
	case strings.HasPrefix(p, "/feed/"):
		return "feed"
	case strings.HasPrefix(p, "/badge/"), strings.HasPrefix(p, "/w/"):
		return "embed"
	case strings.HasPrefix(p, "/s/"):
		return "answer"
	case strings.HasPrefix(p, "/report/"):
		return "report"
	case p == "/":
		return "dashboard"
	}
	return strings.Trim(strings.ReplaceAll(p, "/", "_"), "_")
}

func replayVerdicts(ctx context.Context, st *store.Store, cfg *config.Config, tr *incident.Tracker) {
	now := time.Now()
	for _, t := range cfg.Targets {
		vs, err := st.VerdictsBetween(ctx, t.ID, now.Add(-time.Hour), now, 100)
		if err != nil {
			continue
		}
		for _, v := range vs {
			tr.Observe(probe.Result{TargetID: v.TargetID, At: v.At, Status: v.Status, Reason: v.Reason})
		}
	}
}

// ranges and comparison shifts the dashboard asks for (app.js RANGES and its shift map)
var (
	exportRanges = []string{"1h", "6h", "24h", "7d", "30d"}
	// how often a running export logs its totals so far
	exportProgressEvery = time.Minute
	exportShifts        = map[string]string{"1h": "1d", "6h": "1d", "24h": "1d", "7d": "7d"}
	unsafeChars         = regexp.MustCompile(`[^A-Za-z0-9._-]`)
)

var incidentLink = regexp.MustCompile(`href="(\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*-\d+\.html)"`)

// dataFile is where a GET of u is stored; the fetch shim in the pages maps the same way.
func dataFile(u string) string {
	p, q, _ := strings.Cut(strings.TrimPrefix(u, "/"), "?")
	if q != "" {
		p += "_" + unsafeChars.ReplaceAllString(q, "_")
	}
	return "data/" + p + ".json"
}

// fetchShim sends the pages' GETs of /api/... and /version to the exported files.
const fetchShim = `<script>/* static export: GETs read the snapshot files */
(() => { const f = window.fetch;
  window.fetch = (u, o) => {
    if (typeof u === "string" && u.startsWith("/") && (!o || !o.method || o.method === "GET")) {
      let [p, q] = u.slice(1).split("?");
      if (q) p += "_" + q.replace(/[^A-Za-z0-9._-]/g, "_");
      // Pages caches files for 10 minutes; a per-minute query keeps polls current
      u = "data/" + p + ".json?m=" + Math.floor(Date.now() / 60000);
    }
    return f(u, o);
  };
})();</script>
`

var linkFixes = strings.NewReplacer(
	`href="/"`, `href="./"`, `href="/status"`, `href="status.html"`, `href="/report"`, `href="report.html"`,
	`href="/feed.xml"`, `href="feed.xml"`, `href="/api/v1/overview"`, `href="data/api/v1/overview.json"`,
	`location.href = "/status"`, `location.href = "status.html"`, `location.href = "/report"`, `location.href = "report.html"`,
	`location.href = "/feed.xml"`, `location.href = "feed.xml"`, "${location.origin}/#i=", "${location.origin}${location.pathname}#i=",
)

// decorate adds what only the static site carries: a canonical link to the
// address handed out (PAMON_SITE_URL), search-engine ownership tags
// (PAMON_GOOGLE_VERIFY, PAMON_NAVER_VERIFY) and the Cloudflare Web Analytics
// beacon (PAMON_CF_BEACON). The server's own pages keep their strict CSP.
func decorate(s, name string) string {
	token := regexp.MustCompile(`^[A-Za-z0-9_-]{8,128}$`)
	var head string
	if base := siteURL(); base != "" {
		url := base + strings.TrimSuffix(name, "index.html")
		head += `<link rel="canonical" href="` + url + `">` + "\n"
		head += shareCard(s, name, base, url)
	}
	for _, m := range []struct{ meta, env string }{{"google-site-verification", "PAMON_GOOGLE_VERIFY"}, {"naver-site-verification", "PAMON_NAVER_VERIFY"}} {
		if v := os.Getenv(m.env); token.MatchString(v) {
			head += `<meta name="` + m.meta + `" content="` + v + `">` + "\n"
		}
	}
	if i := strings.Index(s, "</head>"); i >= 0 && head != "" {
		s = s[:i] + head + s[i:]
	}
	if tok := os.Getenv("PAMON_CF_BEACON"); regexp.MustCompile(`^[0-9a-f]{32}$`).MatchString(tok) {
		tag := `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "` + tok + `"}'></script>` + "\n"
		if i := strings.LastIndex(s, "</body>"); i >= 0 {
			s = s[:i] + tag + s[i:]
		} else {
			s += tag
		}
	}
	return s
}

var (
	pageTitle = regexp.MustCompile(`<title>([^<]+)</title>`)
	pageDesc  = regexp.MustCompile(`<meta name="description" content="([^"]+)"`)
)

// shareCard: Open Graph and Twitter tags, so a link pasted into KakaoTalk, Slack, X or
// a messenger shows the page's own title and summary over the site's card image
// (static/og.png) instead of a bare URL. Taken from the page's <title> and description.
func shareCard(s, name, base, url string) string {
	m := pageTitle.FindStringSubmatch(s)
	if m == nil || strings.Contains(s, `property="og:title"`) {
		return ""
	}
	attr := strings.NewReplacer(`"`, "&quot;", "\n", " ").Replace
	title, kind := attr(strings.TrimSpace(m[1])), "website"
	if strings.HasPrefix(name, "i/") && name != "i/index.html" {
		kind = "article"
	}
	tags := `<meta property="og:site_name" content="pamon">` + "\n" +
		`<meta property="og:locale" content="ko_KR">` + "\n" +
		`<meta property="og:type" content="` + kind + `">` + "\n" +
		`<meta property="og:url" content="` + url + `">` + "\n" +
		`<meta property="og:title" content="` + title + `">` + "\n" +
		`<meta property="og:image" content="` + base + `og.png">` + "\n" +
		`<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">` + "\n" +
		`<meta name="twitter:card" content="summary_large_image">` + "\n"
	if d := pageDesc.FindStringSubmatch(s); d != nil {
		tags += `<meta property="og:description" content="` + d[1] + `">` + "\n"
	}
	return tags
}

// siteURL is the public address with a trailing slash, or "" when unset.
func siteURL() string {
	u := os.Getenv("PAMON_SITE_URL")
	if !strings.HasPrefix(u, "https://") {
		return ""
	}
	return strings.TrimSuffix(u, "/") + "/"
}

// indexNowKey proves to IndexNow engines (Bing, Naver, Yandex) that sitemap
// submissions come from this site's owner. Public by design; it must match
// INDEXNOW_KEY in deploy/access/wrangler.jsonc.
const indexNowKey = "d3ac14bfae636add48647c052865b44a"

// sitemap lists the pages a search engine should index.
func sitemap(base string, pages []string) []byte {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n" + `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` + "\n")
	day := time.Now().UTC().Format("2006-01-02")
	for _, p := range pages {
		b.WriteString("  <url><loc>" + base + strings.TrimSuffix(p, "index.html") + "</loc><lastmod>" + day + "</lastmod></url>\n")
	}
	b.WriteString("</urlset>\n")
	return []byte(b.String())
}

// exportSite returns the time spent per kind of URL (exportKind), for the cycle log.
// With a log it also reports the running totals every exportProgressEvery, so a run the
// scheduler kills for taking too long still says where its time went.
func exportSite(h http.Handler, cfg *config.Config, dir string, log *slog.Logger) (map[string]time.Duration, error) {
	spent := map[string]time.Duration{}
	started, reported, n := time.Now(), time.Now(), 0
	get := func(u string) ([]byte, error) {
		rec := httptest.NewRecorder()
		t0 := time.Now()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, u, nil))
		spent[exportKind(u)] += time.Since(t0)
		n++
		if log != nil && time.Since(reported) >= exportProgressEvery {
			reported = time.Now()
			attrs := []any{"urls", n, "took", time.Since(started).Round(time.Second), "at", exportKind(u)}
			for _, k := range slices.Sorted(maps.Keys(spent)) {
				attrs = append(attrs, k, spent[k].Round(time.Millisecond))
			}
			log.Info("export progress", attrs...)
		}
		if rec.Code != http.StatusOK {
			return nil, fmt.Errorf("GET %s: %d", u, rec.Code)
		}
		return rec.Body.Bytes(), nil
	}
	put := func(name string, b []byte) error {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		return os.WriteFile(p, b, 0o644)
	}
	versioned := strings.NewReplacer() // set once the assets are read, before any page
	page := func(u, name string) error {
		b, err := get(u)
		if err != nil {
			return err
		}
		s := versioned.Replace(linkFixes.Replace(string(b)))
		if i := strings.Index(s, "<script"); i >= 0 {
			s = s[:i] + fetchShim + s[i:]
		}
		return put(name, []byte(decorate(s, name)))
	}
	// Stylesheets and scripts first: pages ask for them by a name carrying their content
	// hash (app.3fa2b1c4.css), so a new build is a new address. A query (?v=) is not
	// enough: the Cloudflare gateway passes no query but ?m= to the origin, and Cloudflare
	// kept serving the old app.css from its cache for hours (a header fix that never
	// showed). The plain names are written too, for anything that links them directly.
	assets := map[string][]byte{}
	var bust []string
	for _, f := range []string{"app.css", "app.js", "ops.js", "trace.js", "status.js", "report.js", "vendor/uPlot.min.css", "vendor/uPlot.iife.min.js", "vendor/uPlot.LICENSE", "og.png"} {
		b, err := get("/" + f)
		if err != nil {
			return spent, err
		}
		if strings.HasSuffix(f, ".js") {
			b = []byte(linkFixes.Replace(string(b)))
		}
		assets[f] = b
		ext := path.Ext(f)
		if ext != ".css" && ext != ".js" {
			continue
		}
		sum := sha256.Sum256(b)
		named := strings.TrimSuffix(f, ext) + "." + hex.EncodeToString(sum[:4]) + ext
		assets[named] = b
		removeOldVersions(dir, f, named)
		for _, attr := range []string{`src="`, `href="`, `src="../`, `href="../`} {
			bust = append(bust, attr+f+`"`, attr+named+`"`)
		}
	}
	versioned = strings.NewReplacer(bust...)
	if err := page("/", "index.html"); err != nil {
		return spent, err
	}
	if err := page("/status", "status.html"); err != nil {
		return spent, err
	}
	// Keep agent-facing URLs identical on the live server and GitHub Pages.
	for _, path := range []string{"llms.txt", "ai/index.html", "ai/diagnostics.json", "openapi.json"} {
		requestPath := "/" + path
		if path == "ai/index.html" {
			requestPath = "/ai/"
		}
		b, err := get(requestPath)
		if err != nil {
			return spent, err
		}
		if path == "ai/index.html" {
			b = []byte(decorate(string(b), path))
		}
		if err := put(path, b); err != nil {
			return spent, err
		}
	}
	for _, t := range cfg.Targets {
		path := "ai/targets/" + t.ID + ".json"
		b, err := get("/" + path)
		if err != nil {
			return spent, err
		}
		if err := put(path, b); err != nil {
			return spent, err
		}
	}
	for f, b := range assets {
		if err := put(f, b); err != nil {
			return spent, err
		}
	}
	indexed := []string{"index.html", "status.html", "ai/index.html", "llms.txt", "s/index.html"}
	// answer pages, the ones people land on from "is X down?"
	if err := page("/s/", "s/index.html"); err != nil {
		return spent, err
	}
	for _, t := range cfg.Targets {
		if err := page("/s/"+t.ID, "s/"+t.ID+".html"); err != nil {
			return spent, err
		}
		indexed = append(indexed, "s/"+t.ID+".html")
	}
	// their Markdown twins, for assistants that read text (linked rel=alternate)
	for _, id := range append([]string{"index"}, targetIDs(cfg)...) {
		b, err := get("/s/" + id + ".md")
		if err != nil {
			return spent, err
		}
		if err := put("s/"+id+".md", b); err != nil {
			return spent, err
		}
		indexed = append(indexed, "s/"+id+".md")
	}
	// dated outage pages, the ones that match "2026년 10월 27일 카카오 로그인 장애"; the
	// listing names them. New ones are announced to IndexNow at once (indexnow.go).
	var fresh []string
	if b, err := get("/i/"); err == nil {
		if err := page("/i/", "i/index.html"); err != nil {
			return spent, err
		}
		indexed = append(indexed, "i/index.html")
		for _, m := range incidentLink.FindAllStringSubmatch(string(b), -1) {
			name := "i/" + m[1]
			if _, err := os.Stat(filepath.Join(dir, filepath.FromSlash(name))); err != nil {
				fresh = append(fresh, name)
			}
			if err := page("/"+name, name); err != nil {
				return spent, err
			}
			indexed = append(indexed, name)
		}
	}
	if base := siteURL(); base != "" && len(fresh) > 0 {
		announce(base, fresh)
	}
	if err := page("/lead-time", "lead-time.html"); err != nil {
		return spent, err
	}
	if err := page("/maintenance.html", "maintenance.html"); err != nil {
		return spent, err
	}
	if err := page("/retry-advice", "retry-advice.html"); err != nil {
		return spent, err
	}
	indexed = append(indexed, "lead-time.html", "maintenance.html", "retry-advice.html")
	for _, f := range []string{"maintenance.json", "maintenance.ics"} {
		b, err := get("/" + f)
		if err != nil {
			return spent, err
		}
		if err := put(f, b); err != nil {
			return spent, err
		}
	}
	month := time.Now().In(config.KST)
	for i, m := range []string{month.Format("2006-01"), month.AddDate(0, -1, 0).Format("2006-01")} {
		b, err := get("/report/" + m)
		if err != nil {
			continue // a month with no data yet
		}
		s := strings.ReplaceAll(linkFixes.Replace(string(b)), `href="/report/`, `href="../report/`)
		s = regexp.MustCompile(`href="\.\./report/(\d{4}-\d{2})"`).ReplaceAllString(s, `href="$1.html"`)
		s = strings.ReplaceAll(s, `href="./"`, `href="../"`)
		if err := put("report/"+m+".html", []byte(decorate(s, "report/"+m+".html"))); err != nil {
			return spent, err
		}
		indexed = append(indexed, "report/"+m+".html")
		if i == 0 {
			put("report.html", []byte(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=report/`+m+`.html">`))
		}
	}
	// Feed entry ids (/incidents/{id}, ...) and the addresses assistants guess (/status)
	// get a page each, collected from the feeds as they are written (web/aliases.go).
	aliases := map[string]web.Alias{}
	for _, a := range web.GuessAliases {
		aliases[a.Path] = a
	}
	if b, err := get("/feed.xml"); err == nil {
		put("feed.xml", b)
		for _, a := range web.FeedAliases(b) {
			aliases[a.Path] = a
		}
	}
	// badges and the iframe card, for other people's READMEs and blogs
	for _, f := range append([]string{"badge/summary.svg"}, embedFiles(cfg)...) {
		b, err := get("/" + f)
		if err != nil {
			return spent, err
		}
		if err := put(f, b); err != nil {
			return spent, err
		}
	}
	for _, t := range cfg.Targets {
		b, err := get("/feed/" + t.ID + ".xml")
		if err != nil {
			return spent, err
		}
		if err := put("feed/"+t.ID+".xml", b); err != nil {
			return spent, err
		}
		for _, a := range web.FeedAliases(b) {
			aliases[a.Path] = a
		}
	}
	// about one per incident of 90 days (2,000+): an unchanged one keeps its file and
	// mtime, so the rsync that publishes the export skips it
	for _, p := range slices.Sorted(maps.Keys(aliases)) {
		name, b := p+"/index.html", web.AliasPage(aliases[p])
		if old, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(name))); err == nil && bytes.Equal(old, b) {
			continue
		}
		if err := put(name, b); err != nil {
			return spent, err
		}
	}
	urls := []string{"/api/v1/status", "/api/v1/incidents", "/api/v1/schema-events", "/api/v1/silences", "/api/v1/overview", "/api/v1/lead-time", "/api/v1/retry-advice", "/version"}
	for _, t := range cfg.Targets { // the drawer's 더 보기 under 최근 확인
		urls = append(urls, "/api/v1/checks?target="+t.ID)
	}
	for _, r := range exportRanges {
		urls = append(urls, "/api/v1/overview?range="+r)
		for _, t := range cfg.Targets {
			urls = append(urls, "/api/v1/series?target="+t.ID+"&range="+r)
			if s := exportShifts[r]; s != "" {
				urls = append(urls, "/api/v1/series?target="+t.ID+"&range="+r+"&shift="+s)
			}
		}
	}
	for _, u := range urls {
		b, err := get(u)
		if err != nil {
			return spent, err
		}
		if err := put(dataFile(u), b); err != nil {
			return spent, err
		}
		// the API address itself too, for assistants that guess it (no extension: the
		// static host sends it without a type, which JSON readers take as it is)
		if u == "/api/v1/status" || u == "/api/v1/incidents" {
			if err := put(strings.TrimPrefix(u, "/"), b); err != nil {
				return spent, err
			}
		}
		if u == "/api/v1/incidents" {
			var list []struct {
				ID int64 `json:"id"`
			}
			if json.Unmarshal(b, &list) == nil {
				for i, in := range list {
					if i == 50 { // the drawer opens recent ones; older stay in the list
						break
					}
					d := fmt.Sprintf("/api/v1/incidents/%d", in.ID)
					if b, err := get(d); err == nil {
						put(dataFile(d), b)
					}
				}
			}
		}
	}
	if base := siteURL(); base != "" {
		if err := put("sitemap.xml", sitemap(base, indexed)); err != nil {
			return spent, err
		}
		if err := put(indexNowKey+".txt", []byte(indexNowKey)); err != nil {
			return spent, err
		}
		// Once a UTC day every indexed page goes to IndexNow too: verdicts change all the
		// time, and this runs on the host, so it needs no gateway (Worker) deploy.
		day := time.Now().UTC().Format("2006-01-02")
		if b, _ := os.ReadFile(filepath.Join(dir, ".indexnow-day")); string(b) != day {
			all := make([]string, len(indexed))
			for i, p := range indexed {
				all[i] = strings.TrimSuffix(p, "index.html")
			}
			announce(base, all)
			if err := put(".indexnow-day", []byte(day)); err != nil {
				return spent, err
			}
		}
	}
	return spent, put(".nojekyll", nil)
}
