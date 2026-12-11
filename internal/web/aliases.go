package web

import (
	"bytes"
	"encoding/xml"
	"html/template"
	"net/url"
	"strings"
)

// Addresses that assistants and crawlers ask for but the static site had no file for.
// The feeds' entry ids look like pages (/incidents/3442, /schema/17, /maintenance/x),
// so fetchers follow them; assistants also guess /status before reading llms.txt. Each
// one gets a small page that says what it is, links to the real page and refreshes there.
// Caddy serves {path}/index.html for {path} (after a redirect to {path}/).

// Alias is one such address (no leading slash) and the page it stands for (root-relative).
type Alias struct {
	Path, Title, Summary, To string
}

// GuessAliases: the addresses assistants try first for "is it up?".
var GuessAliases = []Alias{{
	Path: "status", Title: "pamon 공개 상태 요약", To: "/status.html",
	Summary: "약 160개 API·서비스를 5분마다 서울과 미국 서부에서 직접 확인한 결과입니다. " +
		"사람용 상태판은 /status.html, AI·스크립트용은 /ai/diagnostics.json(전체)과 /ai/targets/{id}.json(서비스 하나), " +
		"서비스별 답 페이지는 /s/{id}.html, 안내는 /llms.txt입니다.",
}}

// aliasPrefixes: the feed entry ids that get a page.
var aliasPrefixes = []string{"incidents/", "schema/", "maintenance/"}

// FeedAliases reads an exported Atom feed and returns one alias per entry whose id is
// an address on the site, pointing at the entry's link.
func FeedAliases(feed []byte) []Alias {
	var f struct {
		Entries []struct {
			Title   string `xml:"title"`
			ID      string `xml:"id"`
			Summary string `xml:"summary"`
			Link    struct {
				Href string `xml:"href,attr"`
			} `xml:"link"`
		} `xml:"entry"`
	}
	if xml.Unmarshal(feed, &f) != nil {
		return nil
	}
	var out []Alias
	for _, e := range f.Entries {
		id, err1 := url.Parse(e.ID)
		to, err2 := url.Parse(e.Link.Href)
		if err1 != nil || err2 != nil || to.Path == "" {
			continue
		}
		p := strings.TrimPrefix(id.Path, "/")
		for _, pre := range aliasPrefixes {
			rest, ok := strings.CutPrefix(p, pre)
			if ok && rest != "" && !strings.ContainsAny(rest, "/.") {
				out = append(out, Alias{Path: p, Title: e.Title, Summary: e.Summary, To: to.Path})
				break
			}
		}
	}
	return out
}

var aliasTmpl = template.Must(template.New("alias").Parse(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{.Title}} | pamon</title>
<meta name="robots" content="noindex"><link rel="canonical" href="{{.To}}">
<meta http-equiv="refresh" content="0; url={{.To}}">
</head><body><main>
<h1>{{.Title}}</h1>
{{if .Summary}}<p>{{.Summary}}</p>
{{end}}<p>자세히: <a href="{{.To}}">{{.To}}</a></p>
</main></body></html>
`))

// AliasPage is the HTML served at a.Path.
func AliasPage(a Alias) []byte {
	var b bytes.Buffer
	aliasTmpl.Execute(&b, a)
	return b.Bytes()
}
