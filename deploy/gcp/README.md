# GCP 운영 서버

e2-micro 한 대(무료 한도: us-west1, 표준 디스크 30GB)에서 5분마다 `pamon -cycle -export`를 돌리고, DB는 디스크에 둔 채 Litestream으로 Cloud Storage에 실시간 복제합니다. 공개 주소는 Cloudflare Worker(`deploy/access`)이고, 이 서버는 Worker가 붙이는 비밀 헤더가 있는 요청만 받습니다.

## 처음부터 다시 만들기

GCP 리소스(API 활성화, 서비스 계정, DB 버킷과 쓰기 권한, 비밀 3개와 읽기 권한, `allow-web` 방화벽, 고정 IP, VM)는 [deploy/terraform/gcp](../terraform/gcp)에 있습니다. 상태 파일은 관리자 PC에만 두고(gitignore), 비밀의 **값**은 Terraform을 거치지 않습니다.

```sh
cd deploy/terraform/gcp
cp terraform.tfvars.example terraform.tfvars          # project = "<프로젝트 ID>"
export GOOGLE_OAUTH_ACCESS_TOKEN=$(gcloud auth print-access-token)   # 또는 gcloud auth application-default login
terraform init && terraform apply
```

SSH는 IAP 터널로만 들어갑니다. 22번은 Google IAP 대역(`35.235.240.0/20`)에만 열려 있고, 네트워크 기본 규칙 `default-allow-ssh`와 `default-allow-rdp`는 지웠습니다. 새 프로젝트에서도 그 둘은 지우세요.

```sh
gcloud compute ssh pamon-host --zone us-west1-b --tunnel-through-iap
```

VM에는 `deletion_protection`이 켜져 있어 `terraform destroy`나 콘솔 삭제가 막힙니다. 일부러 지울 때만 먼저 끄세요.

Secret Manager(설정의 유일한 원본, VM 서비스 계정에는 앞의 둘만 읽기 권한). 비밀 자체는 Terraform이 만들고, 값은 `gcloud secrets versions add <이름> --data-file=<파일>`로 넣습니다.

| 이름 | 내용 |
|---|---|
| `pamon-env` | API 키, `PAMON_WEBHOOK_URL`, `PAMON_PUBLIC_URL`, `PAMON_SITE_URL`, 공개값(`PAMON_CF_BEACON` 등). docker `--env-file` 형식 |
| `caddy-env` | `PAMON_HOST=<terraform output pamon_host>`, `PAMON_GATEWAY_SECRET=<Worker의 GATEWAY_SECRET과 같은 값>` |
| `pamon-seed-key` | 옛 `db-seed` 릴리스 백업의 gpg 암호 (서버는 읽지 않음) |

서버에 [host](host)를 `/opt/pamon`으로 복사하고 `sudo bash /opt/pamon/setup.sh`. 디스크가 비어 있으면 `restore` 컨테이너가 Cloud Storage 복제본에서 DB를 되살린 뒤 시작합니다. Worker는 `wrangler.jsonc`의 `ORIGIN_URL`을 이 주소로 두고 배포합니다.

## 확인

```sh
systemctl list-timers pamon-cycle.timer
journalctl -u pamon-cycle.service -o cat | grep -E '"cycle done"|"export done"' | tail -2
docker logs pamon-litestream-1 --tail 3                       # wal segment written
docker run --rm --env-file /opt/pamon/host.env -v /tmp:/out -v /opt/pamon/litestream.yml:/etc/litestream.yml:ro \
  litestream/litestream:0.3.13 restore -config /etc/litestream.yml -o /out/restored.db /data/pamon.db   # 복원 연습
```
