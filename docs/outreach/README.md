# 외부 게시 초안 (검토 후 직접 제출)

여기 있는 글은 모두 **초안**입니다. 아무것도 제출·게시되지 않았습니다. 직접 읽고 고친 뒤 본인 계정으로 올리세요.

## 지금 바로 올릴 수 있는 것

| 파일 | 어디에 | 할 일 |
|---|---|---|
| [geeknews.md](geeknews.md) | GeekNews (news.hada.io) "Show GN" | 제목·URL·본문 붙여넣기 |
| [korean-communities.md](korean-communities.md) | OKKY, 디스콰이엇, 커리어리·LinkedIn, X | 채널별 짧은 글 붙여넣기 |
| [show-hn.md](show-hn.md) | Hacker News "Show HN", Reddit r/sre | 영어 글 붙여넣기 |
| [incident-share.md](incident-share.md) | 장애가 났을 때 그 장애 페이지 공유 | 틀에 장애 내용만 채워서 공유 |
| [awesome-lists.md](awesome-lists.md) | awesome-sre, awesome-status-pages | 저장소 포크 → 한 줄 추가 → PR. **LICENSE 파일이 먼저 필요합니다.** |
| [custom-gpt.md](custom-gpt.md) | ChatGPT GPTs | 새 GPT → 지침 붙여넣기 → Actions에 openapi.json URL |

## Worker를 다시 배포한 뒤에 올릴 것 (지금은 보류)

운영 중인 Cloudflare Worker가 MCP 코드보다 오래된 버전이라 `/mcp`는 모든 요청을 405로 막습니다. Cloudflare 계정을 되찾아 `cd deploy/access && npx wrangler deploy`로 배포한 다음에 올리세요.

| 파일 | 어디에 |
|---|---|
| [server.json](server.json) | 공식 MCP Registry |
| [smithery.md](smithery.md) | Smithery |
| [awesome-lists.md](awesome-lists.md)의 3번 | awesome-mcp-servers |

## 올리는 순서

1. **검색 등록 먼저.** 네이버 서치어드바이저와 Google Search Console에 사이트를 등록합니다. 인증 코드(meta 태그의 content 값)를 받으면 서버의 `pamon.env`에 `PAMON_NAVER_VERIFY`, `PAMON_GOOGLE_VERIFY`로 넣으면 모든 페이지에 붙습니다. 등록 뒤 사이트맵 `https://pamon.hyunsuhahaha.workers.dev/sitemap.xml`을 제출합니다.
2. **GeekNews 하나.** 반응과 댓글을 보고 글을 다듬습니다.
3. **커뮤니티를 하나씩.** 같은 날 여러 곳에 같은 글을 올리면 홍보로 보입니다. 하루 이틀 간격으로, 채널마다 말투를 바꿉니다.
4. **장애가 나면 바로 공유.** 큰 서비스(카카오 로그인, 홈택스, 공공 API 여러 개)가 실패하면 [incident-share.md](incident-share.md) 틀로 그 장애 페이지를 올립니다. 사람들이 "지금 안 되는데 나만 그래?"를 찾는 순간이 가장 많이 들어오는 때입니다.

링크를 붙이면 카카오톡·슬랙·X에서 제목과 요약이 카드로 보입니다(og 태그).

## 성과 확인

`/__access` 관리자 화면의 "사람 페이지뷰"와 "유입 출처"(news.hada.io, okky.kr, github.com 등)를 게시 전후로 비교합니다. 브라우저라고 자기 신고한 요청 중 상당수는 봇이니, 상태판을 열어 둔 채 데이터를 다시 불러오는 요청이 있는지(`data/api/v1/overview.json`)를 함께 봅니다.
