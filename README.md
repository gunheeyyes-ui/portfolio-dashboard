# Portfolio Signal Dashboard

## Always-on private cloud mode

Set `DASHBOARD_RUNTIME_MODE=cloud` to serve a persistent last-known-good snapshot while refreshes run in the background. The production deployment uses systemd, `/var/lib/portfolio-dashboard` for snapshot/tracker data, `/etc/portfolio-dashboard.env` for secrets, and Tailscale Serve with the app bound to `127.0.0.1`.

Installation, update, backup, rollback, and private phone access are documented in [`deploy/cloud/README.md`](deploy/cloud/README.md).

국내 주식의 후보와 내 보유 종목을 날마다 한 화면에서 보는 개인용 대시보드입니다. 보유 종목은 잔고, 시세, 수급 같은 사실만 보여 주고 더 사거나 팔라는 말은 하지 않습니다.

## 실행

```powershell
cd C:\Users\gunhe\Documents\Codex\2026-06-21\d\outputs\portfolio-dashboard
Copy-Item .env.example .env
notepad .env
Copy-Item portfolio.example.js portfolio.js
notepad portfolio.js
npm start
```

브라우저에서 `http://localhost:5177`을 엽니다.

`.env`와 `portfolio.js`는 개인 정보(API 키, 보유 수량·평단가)이므로 git에 올라가지 않습니다.
저장소에는 `.env.example`과 `portfolio.example.js`만 들어 있습니다.

비밀번호(`DASHBOARD_PASSWORD`)가 비어 있으면 보유 종목이 든 응답(`/api/snapshot`, `/api/simulation`)은 이 컴퓨터와 사설망(Tailscale)에만 줍니다. 사설망에서 온 요청은 `tailscale serve`가 붙이는 이름(`Tailscale-User-Login`)으로 압니다. 그 밖의 기기, 그리고 이름 없이 중계된 요청(`X-Forwarded-For`만 있는 것, 누구나 여는 Funnel도)에는 403으로 답합니다. 사설망 밖의 기기에서도 보려면 `.env`에 `DASHBOARD_USERNAME`과 `DASHBOARD_PASSWORD`를 정합니다.

## 서버 구조

`server.mjs`는 앱을 만들고 포트를 연 뒤 백그라운드 작업을 시작하는 진입점입니다. 나머지는 `server/`에 역할별로 나뉘어 있고, 순환 import는 두지 않습니다(`server-structure.test.mjs`가 확인).

| 모듈 | 맡은 일 |
| --- | --- |
| `routes.mjs` | 모든 URL이 적힌 경로표와 인증·메서드 처리 순서 |
| `http.mjs` | Basic 인증, JSON 응답, gzip·ETag·304, 정적 파일 |
| `config.mjs` | `.env`, 경로, 상수, 실행 중인 Git commit |
| `kis-client.mjs` | KIS 토큰, 호출 간격, 호출 통계 |
| `ttl-cache.mjs` | 시세·수급 조회용 메모리 캐시 |
| `market-data.mjs`, `market-index.mjs` | 종목 시세·일봉·수급·후보 목록, 지수 일봉 |
| `scout.mjs`, `screener.mjs` | 점수 계산(순수 함수)과 시장 스크리너 조립 |
| `market-views.mjs` | 스크리너·주도주·반등후보·전략 응답. snapshot마다 한 번만 직렬화·압축 |
| `holdings.mjs`, `portfolio.mjs`, `simulation-ledger.mjs` | `portfolio.js` 읽기(없으면 빈 목록), 보유종목 계산, 일일 시뮬레이션 장부 |
| `cloud.mjs` | 저장된 snapshot, 장중·장마감 갱신 일정, 품질 기준 |
| `live-trackers.mjs`, `tracker-worker.mjs` | Ranking V2·전략 OOS 기록과 평가. 큰 파일은 별도 프로세스에서만 읽음 |
| `ai-review.mjs`, `market-statuses.mjs` | AI 검토 요청, 거래정지·경고 상태 읽기 |
| `derived/` | 검증·모의투자 화면용 계산 결과를 미리 만들어 보관 |
| `alerts/` | 텔레그램으로 보낼 레이더 요약문 |

- 수십 MB짜리 이력 파일은 요청을 처리하는 프로세스에서 읽지 않습니다. 메모리가 큰 작업은 `worker-gate.mjs`가 한 번에 하나만 실행합니다.
- API 응답은 `private, no-cache`와 ETag를 쓰므로 바뀐 것이 없으면 본문 없이 304로 끝납니다.
- `GET /api/radar-digest?slot=morning|close`는 요약문을 JSON으로 돌려줄 뿐 아무것도 보내지 않습니다.

## 화면 역할

| 화면 | 보는 것 |
| --- | --- |
| 후보 (`/`) | 맨 위에 오늘 할 일(1년 검토에서 가장 나았던 방법의 다음 행동과 날짜), 그 아래 그 방법의 목록인 먼저 볼 종목 20개(시장마다 10개). 종목을 누르면 자세한 수치와 AI 검토. 아래에서 시장 전체를 찾고, 보유 종목을 봅니다 |
| 주도주 (`leader.html`) | 장기 가격과 추세로 매긴 주도력 A~D. 진입 타이밍 점수에는 더하지 않습니다 |
| 반등 (`scout.html`, 메뉴에는 없고 후보 화면 아래에서 연결) | 많이 내린 종목의 위험, 하락 멈춤, 반등 상태 |
| 전략 (`strategies.html`, 위와 같음) | 눌림목(CAFE), 장기추세(MTT) 등 조건을 통과한 종목 |
| 모의투자 (`simulator.html`, `strategy-paper-lab.html`, 성적 화면의 연구 자료에서 연결) | 실제 주문 없이 후보를 사고판 계좌의 성적 |
| 성적 (`scoreboard.html`, `ranking-validation.html` 외) | 1년을 따라 했다면 무엇이 나았고 얼마나 나빴는지. 자세한 근거는 접어 둡니다. 이어서 순위와 전략의 그 뒤 수익률, 과거 백테스트, 자료 점검 |

코드의 이름과 화면의 이름은 다릅니다(Leader는 주도력, Scout는 반등, Risk는 위험, Stabilize는 하락 멈춤, Ranking V2 Tier는 반등 우선 단계). 바꾸는 곳은 `public/lib/words.js`이고, 화면 규칙은 [docs/ui.md](docs/ui.md)에 있습니다.

새로고침 한 번으로 두 시장을 함께 계산해 30분 공용 캐시에 저장합니다. 시장 탭, 보기 모드, 컬럼 정렬은 메모리의 같은 행을 사용하므로 KIS 전체 계산을 다시 호출하지 않습니다. 첫 전체 계산은 KIS 호출 제한 때문에 수 분 걸릴 수 있습니다.

## 한국투자 Open API 키

`.env`에 아래 값을 넣으면 서버가 한국투자 Open API를 호출합니다. 키는 브라우저로 내려가지 않습니다.

```env
KIS_APP_KEY=...
KIS_APP_SECRET=...
```

정확한 보유수량, 평균단가, 평가손익까지 실제 계좌와 맞추려면 계좌번호도 넣습니다.

```env
KIS_ACCOUNT_NO=12345678-01
```

또는 아래처럼 나눠서 넣어도 됩니다.

```env
KIS_CANO=12345678
KIS_ACNT_PRDT_CD=01
```

계좌번호가 없으면 현재가만 KIS에서 가져오고, 보유수량/평균단가는 스크린샷에서 만든 `portfolio.js` 기준으로 계산합니다. 이 경우 실제 계좌 손익과 차이가 날 수 있습니다.

계좌번호가 있으면 `portfolio.js`에서 테마 이름표만 쓰고 보유 목록은 쓰지 않습니다. 잔고를 받지 못했을 때 클라우드에서는 앞서 계좌에서 받은 보유 종목을 언제 받은 것인지와 함께 보여 주고, 그것도 없으면 받지 못했다고만 적습니다.

## 신호 기준

이 신호들은 스냅숏 자료와 옛 방식 모의투자 기록에만 남아 있습니다. 결과와 이어진다는 증거가 없어 보유 종목 화면에는 보여 주지 않습니다.

- `수급점수`: 외국인·기관·프로그램 순매수, 수급강도, 체결강도, RSI, 거래대금 회전, R2 여유를 종합한 0~100점 점수입니다.
- `추가매수`: 수급점수 75점 이상, 수급우호 2/3 이상, 비중 여유, RSI/가격 위치 과열 아님.
- `분할매수 가능`: 손실 구간이지만 수급점수 50점 이상, 수급강도 0.35% 이상, 외국인+기관 합산 순매수 양수, 비중 8% 이하.
- `물타기 금지`: 손실 구간인데 수급점수 또는 수급우호가 부족하거나 프로그램/외국인/기관 흐름이 약함.
- `익절/축소`: 수익 구간이 크고 비중이 높거나, R2 여유 부족/과열/수급 약화가 겹침.
- `비중축소`: 수익은 있지만 단일 종목 비중이 커졌고 수급점수가 추가 확대를 정당화하지 못함.
- `손절 검토`: 손실이 크고 외국인·기관·프로그램 수급이 동시에 약하거나 하락 추세가 겹침.

### 방어/패닉 모드

포트폴리오 전체가 무너지는 날에는 매수 신호를 자동으로 잠급니다.

- `방어`: 평균 등락률 -3% 이하, 하락 종목 65% 이상, 또는 -5% 이상 급락 종목 30% 이상
- `패닉`: 평균 등락률 -5% 이하, 하락 종목 80% 이상, 또는 -5% 이상 급락 종목 45% 이상
- 방어/패닉 모드에서는 일반 `분할매수 가능`이 거의 꺼지고, 손실 종목은 기본적으로 `물타기 금지` 또는 `방어 관망`으로 이동합니다.
- 예외적으로 수급점수 85점 이상, 외국인·기관·프로그램 우호 2개 이상, 연속 수급, 프로그램 비매도, 낙주반등 확인이 같이 있어야 분할매수 검토가 가능합니다.
- 패닉 모드에서 손실 -18% 이하이면서 당일 -7% 이상 급락하거나 수급이 약하면 `손절 검토`로 올립니다.

### 수급 참고 데이터

- KIS 현재가, 일봉, 체결강도, 투자자 추정, 종목별 일별 투자자, 프로그램 매매를 사용합니다.
- judal.co.kr 외국인/연기금 연속순매수 페이지는 연속 일수 보정용으로만 사용합니다.
- KIS 일부 호출이 실패하면 해당 항목만 비우거나 0으로 두고, 가격/손익은 가능한 실시간 값을 유지합니다. 일봉이 없으면 그것으로 셈하는 값도 없습니다.
- KIS 초당 호출 제한을 피하기 위해 요청 간격을 둡니다. 첫 정밀 로딩은 30초 안팎 걸릴 수 있고, 이후에는 캐시로 빨라집니다.

## 유통시총/거래강도

핵심 4개 지표를 별도 `거래강도` 점수로 계산합니다.

- `거래대금 ÷ 유통시총`: 유동주식비율이 있으면 최우선 사용, 없으면 `거래대금 ÷ 시총`으로 대체
- `오늘 거래대금 ÷ 20일 평균 거래대금`: 평소 대비 돈이 몇 배 붙었는지
- `외인+기관 순매수 ÷ 유통시총`: 큰손 순매수가 종목 몸집 대비 의미 있는지
- `외인+기관 순매수 ÷ 당일 거래대금`: 오늘 거래를 큰손이 주도했는지

유동주식비율을 직접 보정하려면 `free-float.example.json`을 복사해 `free-float.json`을 만들고 종목코드별 비율을 넣습니다.

```json
{
  "094170": 42.5,
  "035420": 82.0
}
```

값은 `42.5`처럼 퍼센트로 넣어도 되고, `0.425`처럼 소수로 넣어도 됩니다.

## 시장 상위 100 스크리너

첫 화면에 `시장 전체에서 찾기` 영역이 있습니다.

- 네이버 증권 시총 상위 화면에서 KOSPI 100개, KOSDAQ 100개 기업 후보를 가져오고, 부족하면 KIS 거래대금 랭킹 후보로 보충합니다.
- ETF, ETN, 레버리지, 인버스, 스팩, 우선주는 기본 보정/제외합니다.
- 각 후보에 `거래강도`, `거래대금 ÷ 시총/유통시총`, `20일 평균 거래대금 대비`, `외인+기관 순매수 ÷ 시총/유통시총`, `외인+기관 순매수 ÷ 당일 거래대금`, `낙주반등 체크`를 붙입니다.
- 유동주식비율이 `free-float.json`에 있는 종목은 유통시총 기준으로 계산하고, 없으면 시총 기준으로 대체합니다.
- 첫 실행은 KIS 호출량 때문에 수 분 걸릴 수 있습니다. 이후 30분 동안은 두 시장 공용 캐시를 사용합니다.

신규 매수 후보를 볼 때는 `거래강도 70점 이상`, `회전 5% 이상`, `거래대금 3배 이상`, `외인+기관 몸집 0.3% 이상`, `큰손 주도 10% 이상`이 겹치는 종목부터 확인하는 방식으로 설계했습니다.

## 낙주반등 체크

`README_낙주반등_백테스트.md`의 confirmed 전략을 현재가 기반으로 간이 적용합니다.

- 낙폭: 전일 종가 대비 `-5% 이하`, `-12% 미만 급락은 제외/복기`
- 장중 진입 시간: `09:30~14:30`
- 반등 확인: 당일 저점 대비 `+1.2% 이상`
- 양봉 전환: 현재가가 당일 시가 이상
- VWAP 회복: 현재가가 누적 거래대금/거래량 기준 VWAP 이상
- 수급 확인: 수급점수 50점 이상 또는 외국인/기관/프로그램 우호 2개 이상
- 거래대금: 당일 누적 거래대금 30억 이상
- 장마감 이후: 신규 진입이 아니라 `장마감 복기`로 표시

자료에 남는 검토가는 현재가 ±0.5%, 손절은 -5%, 익절은 +3%/+5%/+7% 기준이고, 화면에는 보여 주지 않습니다.

투자 판단을 대신하는 자동 추천이 아니라, 매일 같은 기준으로 포트폴리오를 점검하기 위한 도구입니다.

## Chrome으로 열기

```powershell
cd C:\Users\gunhe\Documents\Codex\2026-06-21\d\outputs\portfolio-dashboard
.\start-dashboard-chrome.cmd
```

서버가 이미 켜져 있으면 `open-dashboard-chrome.cmd`만 실행해도 Chrome으로 `http://localhost:5177`을 엽니다.

## Ranking V2 실전 추적

전체 KOSPI·KOSDAQ screener가 정상 완료되면 당시 Ranking V2 결과를 `data/ranking-live-history.jsonl`에 저장합니다. 이 파일과 집계 캐시 `data/ranking-live-summary.json`은 개인 실시간 기록이므로 Git에서 제외됩니다.

- 중복 방지 키: `signalDate + market + ticker`
- 진입 기준: 신호일 장마감 확인 후 다음 거래일 시가
- 평가 기준: 진입 후 3·5·10거래일 종가
- 비용: historical V2.1과 동일한 왕복 0.23%
- MFE/MAE: 진입일부터 각 평가일까지의 일봉 고가·저가 기준
- 시장내 초과: 동일 신호일·동일 시장 추적 universe의 평균 순수익 대비

기록 당시 순위와 Tier, Leader, Scout, Risk, Stabilize, CAFE/MTT 값은 미래 결과를 채울 때 변경하지 않습니다. 대시보드가 실행되지 않았던 거래일의 Ranking을 현재 데이터로 사후 생성하지도 않습니다.

실전검증 화면은 `http://localhost:5177/ranking-validation.html`에서 확인합니다.

### 선택사항: 장마감 후 자동 기록

Windows 작업 스케줄러를 직접 설정하려면 평일 `15:45~16:10` 사이에 아래 PowerShell 명령을 실행하도록 등록할 수 있습니다. 서버 실행 후 브라우저 또는 HTTP 요청으로 전체 screener를 한 번 새로고침해야 그날 snapshot이 기록됩니다.

```powershell
cd C:\Users\gunhe\Documents\Codex\2026-06-21\d\outputs\portfolio-dashboard
.\start-dashboard-server.ps1
Start-Process "http://localhost:5177"
```

이번 프로젝트는 작업 스케줄러를 자동으로 설치하거나 변경하지 않습니다.

## 전략 실전검증 (Strategy OOS)

기존 지표를 **바꾸지 않고**, 앞으로 쌓이는 미래 데이터에서 어떤 전략이 실제로 좋았는지만 기록하는 관찰 시스템입니다. 새 점수를 만들지 않고, Leader·RS20·종합타이밍·Ranking V2·반등후보·R/F/F2/B/C/H2/H3/I·CAFE·MTT·진입판정 등 **이미 계산된 결과를 그대로 재사용**합니다.

- 전략 정의: `strategy-oos-registry.js` (중앙 registry, 94개 · 순위형 21 / 조건형 73)
- 기록·평가: `strategy-oos-tracker.js`
- 진입판정 공용 모듈: `simulation-category.js` (시뮬레이터가 쓰던 함수를 그대로 분리한 것)
- 화면: `/strategy-validation.html` (성적 화면의 `연구 자료`)
- API: `GET /api/strategy-validation?market=ALL|KOSPI|KOSDAQ`, `GET /api/strategy-validation/detail?id=<전략ID>&market=&limit=`

### 저장 위치

`DASHBOARD_DATA_DIR`(로컬 `data/`, 클라우드 `/var/lib/portfolio-dashboard`) 아래에 저장하며 Git에는 올리지 않습니다.

| 파일 | 내용 |
| --- | --- |
| `strategy-oos-history.jsonl` | 거래일·시장·종목별 당시 factor snapshot과 이후 성과(1/3/5/10/20D, 진행중 liveReturn) |
| `strategy-oos-selections.jsonl` | 거래일·시장·전략별 선정 종목과 당시 순위, `validCount/targetCount` |
| `strategy-oos-summary.json` | 전략별 집계 캐시(trade/cohort, 초과수익, 표본등급) |
| `strategy-oos-state.json` | 기록일 목록, 누락 평일, 건너뛴 사유, 일자별 diagnostics |

전략마다 종목을 복사 저장하지 않고 종목 snapshot 1건을 여러 전략이 참조하므로, 전략을 늘려도 저장량과 계산량이 선형으로 늘지 않습니다.

### 흐름

```text
장마감 EOD 전체 refresh (15:50 KST~)
→ 이미 계산된 factor로 종목 snapshot 저장 (signalDate = 해당 거래일)
→ 전략별 선정 저장 (순위형은 TOP-N, 조건형은 충족 종목 전부)
→ 다음 거래일 시가로 진입가 확정
→ 1·3·5·10·20 거래일 종가로 확정 성과, 매 거래일 종가로 진행중 수익 갱신
→ 같은 날 같은 시장 universe 평균 대비 초과수익 계산
→ summary 재생성
```

- 장마감 이전, 당일 확정 데이터가 아닌 refresh에서는 snapshot을 만들지 않습니다.
- 같은 거래일을 두 번 실행해도 `signalDate+market+code`, `signalDate+market+strategyId` 키로 중복 저장되지 않습니다.
- 서버가 꺼져 있던 날은 이후 데이터로 소급 생성하지 않고 `strategy-oos-state.json`에 기록 없음으로 남깁니다.
- KIS 실패 등으로 factor가 없으면 0으로 바꾸지 않고 해당 전략에서 제외하며 `validCount/targetCount`로 표시합니다.
- 표본 등급: N<10 표본 부족 · 10~19 초기 참고 · 20~49 비교 가능 · 50+ 누적 의미 있음.
- 실전검증 결과로 라이브 전략(배점·Gate·cutoff)을 자동으로 바꾸지 않습니다. 관찰·연구용입니다.
