# GeekNews 초안 (Show GN)

**제목**

> Show GN: pamon – 공공 API·카카오 로그인·홈택스 등 160개 서비스가 지금 되는지 5분마다 밖에서 확인하는 상태판

**URL**: https://pamon.hyunsuhahaha.workers.dev/

**본문**

---

장애 대응하다 보면 "우리 문제인가, 저쪽 문제인가"를 가리는 데 시간을 제일 많이 씁니다. 공식 상태 페이지는 늦게 바뀌거나 아예 없습니다. 공공데이터포털 API는 대부분 없습니다.

pamon은 개발자가 의존하는 서비스 160개를 5분마다 서울과 미국 서부에서 직접 호출해 봅니다.

- 공공데이터포털·서울 열린데이터 API, 카카오·네이버 로그인, 홈택스·정부24, 은행·PG, OpenAI·Anthropic 등 AI API, 클라우드, Slack·Discord, npm·PyPI
- 응답 코드만 보지 않고 내용까지 봅니다. 점검 페이지가 200으로 와도, 공공 API가 HTTP 200 안에 오류 코드를 넣어 보내도 실패로 잡습니다.
- 실패하면 어느 단계에서 실패했는지(DNS·연결·TLS·서버 대기·HTTP 코드·데이터) 보여 줍니다.
- 공식 상태 페이지가 있는 곳은 나란히 보여 주고, 공식 발표보다 몇 분 먼저/늦게 잡았는지 기록합니다.

실제 사례: 11월 27일 21:11~23:12 국토교통부 실거래가 API 4종이 동시에 내부 서버 연결 거부로 실패했습니다. 공지는 없었습니다. 다음 날 누군가 AI 어시스턴트로 원인을 조사하면서 pamon의 장애 기록을 근거로 읽어 갔습니다.
https://pamon.hyunsuhahaha.workers.dev/i/2026-11-27-molit-apt-trade-3442.html

서비스마다 "OO 지금 되나요?" 답 페이지(`/s/{id}.html`)와 날짜별 장애 기록(`/i/`)이 있고, 같은 내용을 JSON·Atom 피드·README 배지로도 받을 수 있습니다. AI 어시스턴트용 안내(`/llms.txt`)와 OpenAPI(`/openapi.json`)도 있습니다.

구조는 Go 단일 바이너리 + SQLite(Litestream으로 GCS 복제), GCP e2-micro 한 대의 5분 cron, 앞단 Cloudflare Worker입니다. SLO·에러 버짓·번 레이트 알림, 포스트모템, 런북을 같이 운영합니다.

- 상태판: https://pamon.hyunsuhahaha.workers.dev/
- 서비스별 답 페이지: https://pamon.hyunsuhahaha.workers.dev/s/
- 최근 장애 기록: https://pamon.hyunsuhahaha.workers.dev/i/
- 소스: https://github.com/hyunsuhahaha/public-api-monitor

추가했으면 하는 서비스가 있으면 알려 주세요.

---

메모 (게시 전 삭제):
- 숫자(160개)는 올리기 직전 상태판에서 확인하세요.
- 최근에 더 눈에 띄는 장애(카카오, 홈택스 등)가 있었다면 국토부 사례 대신 그 장애 페이지를 넣으세요.
