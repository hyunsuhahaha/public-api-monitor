package probe

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/codes"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

// The service key must never reach a span: data.go.kr puts it in the query, Seoul's open
// API in the path (/{key}/json/...). Found when the first traces showed the path.
func TestSpansNeverCarryTheKey(t *testing.T) {
	rec := tracetest.NewSpanRecorder()
	prev := otel.GetTracerProvider()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	defer otel.SetTracerProvider(prev)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"RESULT":{"CODE":"INFO-000"}}`)
	}))
	defer srv.Close()
	const key = "Sup3rS3cretKey"
	t.Setenv("PAMON_TRACE_KEY", key)
	p := New("test")
	for _, url := range []string{srv.URL + "/api?serviceKey={{.Key}}", srv.URL + "/{{.Key}}/json/bikeList/1/5/"} {
		tg := target(t, "targets:\n  - id: a\n    key_env: PAMON_TRACE_KEY\n    url: "+url+"\n")
		if r := p.Check(context.Background(), tg); r.Status != StatusOK {
			t.Fatalf("%s: %+v", url, r)
		}
	}
	spans := rec.Ended()
	var gets int
	for _, s := range spans {
		if strings.HasPrefix(s.Name(), "GET ") {
			gets++
		}
	}
	if gets != 2 {
		t.Fatalf("want 2 HTTP spans, got %d", gets)
	}
	for _, s := range spans {
		if strings.Contains(s.Name(), key) {
			t.Errorf("span name has the key: %s", s.Name())
		}
		for _, a := range s.Attributes() {
			if strings.Contains(a.Value.Emit(), key) {
				t.Errorf("attribute %s has the key: %s", a.Key, a.Value.Emit())
			}
		}
	}
}

// The HTTP span has its steps under it: on a fresh connection to a TLS server, DNS is
// skipped (an IP address), then connect, tls, send, wait and body, in order, inside the
// HTTP span, and their lengths are on it too.
func TestHTTPSpanHasItsSteps(t *testing.T) {
	rec := tracetest.NewSpanRecorder()
	prev := otel.GetTracerProvider()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	defer otel.SetTracerProvider(prev)

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"ok":true}`)
	}))
	defer srv.Close()
	p := New("test")
	p.Client = srv.Client()
	tg := target(t, "targets:\n  - id: a\n    auth: none\n    url: "+srv.URL+"/x\n")
	if r := p.Check(context.Background(), tg); r.Status != StatusOK {
		t.Fatalf("%+v", r)
	}

	var get sdktrace.ReadOnlySpan
	var names []string
	for _, s := range rec.Ended() {
		if strings.HasPrefix(s.Name(), "GET ") {
			get = s
		}
	}
	if get == nil {
		t.Fatal("no HTTP span")
	}
	for _, s := range rec.Ended() {
		if s.Parent().SpanID() != get.SpanContext().SpanID() {
			continue
		}
		names = append(names, s.Name())
		if s.StartTime().Before(get.StartTime()) || s.EndTime().After(get.EndTime()) || s.EndTime().Before(s.StartTime()) {
			t.Errorf("%s runs %v..%v, outside the HTTP span %v..%v", s.Name(), s.StartTime(), s.EndTime(), get.StartTime(), get.EndTime())
		}
		if s.Status().Code != codes.Unset {
			t.Errorf("%s: status %v", s.Name(), s.Status())
		}
	}
	if got, want := strings.Join(names, " "), "connect tls send wait body"; got != want {
		t.Errorf("steps %q, want %q", got, want)
	}
	attrs := map[string]bool{}
	for _, a := range get.Attributes() {
		attrs[string(a.Key)] = true
	}
	for _, k := range []string{"pamon.dns_ms", "pamon.connect_ms", "pamon.tls_ms", "pamon.wait_ms", "pamon.reused"} {
		if !attrs[k] {
			t.Errorf("HTTP span has no %s", k)
		}
	}
}

// A request that runs out of time while waiting for the server ends with an unfinished
// wait step, marked an error: the trace shows where it stopped.
func TestTimedOutStepIsAnError(t *testing.T) {
	rec := tracetest.NewSpanRecorder()
	prev := otel.GetTracerProvider()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	defer otel.SetTracerProvider(prev)

	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(release)
	p := New("test")
	tg := target(t, "targets:\n  - id: a\n    auth: none\n    timeout: 200ms\n    url: "+srv.URL+"/x\n")
	p.Check(context.Background(), tg)

	for _, s := range rec.Ended() {
		if s.Name() == "wait" {
			if s.Status().Code != codes.Error {
				t.Errorf("wait status %v, want an error", s.Status())
			}
			return
		}
	}
	t.Error("no wait step")
}
