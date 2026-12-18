# Show HN · Reddit 초안 (영어)

## Hacker News

**Title** (80자 이내)

> Show HN: Pamon – outside checks of 160 APIs every 5 min, incl. Korean public data APIs

**URL**: https://github.com/hyunsuhahaha/public-api-monitor

**First comment** (올린 직후 본인 댓글로)

```
I built this because most outages I debugged started with "is it us or them?", and for Korean public data APIs (data.go.kr) there is no status page at all.

pamon calls one fixed, read-only function of 160 services every 5 minutes from Seoul and US West: Korean government data APIs, Kakao/Naver login, tax and government portals, banks and payment gateways, AI APIs, clouds, package registries. It judges the response content, not only the status code: a maintenance page served as 200, or an error code wrapped in a 200 body (common in Korean public APIs), counts as a failure. A failure shows which step broke (DNS, connect, TLS, server wait, HTTP code, data).

Every real outage gets a dated page, so "was X down on <date>?" has an answer. On Nov 27 four Ministry of Land real-estate APIs failed together for two hours with no announcement; the next day an AI assistant fetched that page while someone was debugging it.

Stack: one Go binary + SQLite (Litestream to GCS) on a GCP e2-micro, a 5-minute systemd timer exports a static site behind a Cloudflare Worker. SLOs, error budgets, multi-window burn-rate alerts, postmortems and runbooks are in the repo.

Live: https://pamon.hyunsuhahaha.workers.dev/
Happy to answer questions about probing public APIs that lie with HTTP 200.
```

## Reddit r/sre

**Title**: External dependency monitoring for 160 third-party APIs, judged by content (not status codes)

**Body**: 위 HN 첫 댓글에서 첫 문단과 마지막 줄을 빼고 그대로 씁니다. r/sre는 자기 홍보 규칙이 있으니 올리기 전에 사이드바 규칙을 읽으세요.
