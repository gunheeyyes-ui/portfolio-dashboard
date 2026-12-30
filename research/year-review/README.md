# 1년 검토 다시 계산하기

`public/year-review.json`(성적 화면 맨 위 숫자)을 만드는 스크립트다. 서버에서는 돌지 않는다. 메모리를 많이 써서 PC에서 손으로 돌린다.

빈 폴더를 하나 만들어 그 안에서 순서대로 실행한다. 스크립트를 그 폴더로 복사해 쓰되 `build.mjs`는 이 자리에서 실행한다(앱의 계산 모듈을 그대로 불러온다).

1. `marcap/marcap-YYYY.parquet`: GitHub `FinanceData/marcap`에서 받은 전체 시장 일별 시세(상장폐지 종목 포함)
2. `prep.py`, `uni.py`: 수정주가와 날마다의 후보 목록. 앱과 같이 시장별 시가총액 상위 100에 거래대금 상위 30 가운데 빠진 종목을 더한다
3. `flow.mjs`: 외국인, 기관 순매수. `index.mjs`: 코스피, 코스닥 지수
4. `export.py`, `build.mjs <연도>`: 그날까지의 자료만 넣어 전략마다 고른 종목
5. `cmp.py`: 서버가 실제로 남긴 기록과 얼마나 같은지(`RADAR_DATA`에 기록 폴더)
6. `python -X utf8 final.py`: 계좌 계산. `python -X utf8 whole.py`: 한 주 단위로만 살 때(final.json에 더함). `python -X utf8 index_test.py`: 옛 코스피로 한 시험(final.json에 더함). `python -X utf8 publish.py final.json`: 화면 자료로 저장

`sim.py`는 시세와 고른 종목을 읽는 공통 모듈이다.

`final.py`의 `FOLLOW`는 화면의 '주도주'다. 거래대금으로만 들어온 종목을 뺀 시총 100위 안에서, 5거래일에 60% 이상이나 15거래일에 100% 이상 오른 종목을 건너뛰고 고른 주도 순위 상위 10이다(`sim.py`). 이 규칙과 10거래일 주기를 정한 과정은 `research/strategy-review/README.md`에 있다. `LEADER_TOP10`은 빼지 않은 앱의 순위 그대로다. `HOME_CORE_CAP`은 예전 첫 화면의 핵심 후보다. 화면의 1년 금액, 달별 선, 평균선 비교는 모두 `whole.py`의 한 주 단위 계산이고, `split`에 든 값만 잘게 나눠 산 `final.py`의 계산이다.

계좌 계산 규칙: 신호 다음 날 시가에 사고, 10거래일마다 갈아타며, 살 때 0.115%, 팔 때 0.315%를 뺀다. 거래정지와 상한가 시가는 체결하지 않는다. 배당은 뺐다. 화면의 '내릴 때 쉬기'는 지수가 120일 평균 아래로 닫으면 다음 날 시가에 그 시장 종목을 모두 파는 규칙이다.
