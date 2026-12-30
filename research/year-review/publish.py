"""final.json(계산 결과) -> public/year-review.json(화면이 읽는 자료)."""
import datetime, json, pathlib, re, subprocess, sys
here = pathlib.Path(__file__).resolve().parent
root = here.parents[1]
f = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf8"))
METHODS = [("leaders-rest", "FOLLOW", "120"), ("leaders", "FOLLOW", "0"), ("home-core", "HOME_CORE_CAP", "0"),
           ("kospi", "KOSPI", "0"), ("rebound", "RANKING_V2_TOP10", "0"), ("kosdaq", "KOSDAQ", "0")]
# 수급 조건이 든 전략은 지난 수급 자료로 되살렸을 때 실제 기록과 30% 안팎만 맞아 싣지 않는다.
FLOW = re.compile(r"^(ACTIONABLE|FLAG_(?!I$)|COMBINED|SPECIAL|TIMING)|_AND_(R|F2?|B|C|H2|H3|I)$|ACTIONABLE")
names = json.loads(subprocess.run(["node", "--input-type=module", "-e",
    'import{enabledStrategies as e}from"./strategy-oos-registry.js";console.log(JSON.stringify(Object.fromEntries(e().map(s=>[s.id,s.displayName]))))'],
    cwd=root, capture_output=True, text=True, encoding="utf8", check=True).stdout)
def whole(sid, rest, money=10_000_000):
    # 실제 계좌처럼 1주 단위로 산 금액. 지수는 나눠 살 수 있다고 본다.
    if sid in ("KOSPI", "KOSDAQ"): return f["year"][sid][rest]
    x = f["whole"][f"{sid}|{rest}|{money}"]
    return {k: x[k] for k in ("avg", "min", "max", "mdd")}
def long(sid, rest):
    x = f["long"][sid if sid in ("KOSPI", "KOSDAQ") else f"{sid}|{rest}"]
    return {k: x[k] for k in ("winPct", "medianPct", "worstPct", "mddPct", "years")}
listed = [s for s in f["year"] if s in names]
kept = [s for s in listed if not FLOW.search(s)]
empty = [s for s in kept if not any(f["year"][s]["0"].values())]   # 1년 동안 한 종목도 고르지 않은 전략
kept = [s for s in kept if s not in empty]
rows = sorted(({"id": s, "name": names[s], "plain": f["year"][s]["0"], "rest": f["year"][s]["120"]} for s in kept), key=lambda r: -r["rest"]["avg"])
out = {"schemaVersion": "year-review-v1", "madeOn": sys.argv[2] if len(sys.argv) > 2 else datetime.date.today().isoformat(),
       "firstBuy": f["first"], "lastDay": f["last"], "starts": 20, "holdDays": 20, "averageDays": 120,
       "methods": [{"id": i, "year": whole(s, r), "long": long(s, r)} for i, s, r in METHODS],
       "months": {"dates": f["months"]["dates"], "leaders-rest": f["wholeCurves"]["FOLLOW|120"], "rebound": f["wholeCurves"]["RANKING_V2_TOP10|0"], "kospi": f["months"]["KOSPI"]},
       "anyStart": {i: f["starts"][s] for i, s in (("leaders-rest", "FOLLOW|120"), ("rebound", "RANKING_V2_TOP10|0"), ("kospi", "KOSPI"))},
       "universe": {"capped": f["year"]["FOLLOW"]["120"]["avg"], "wide": f["year"]["LEADER_TOP10"]["120"]["avg"], "years": 7, "cappedBetterYears": sum(f["long"]["FOLLOW|120"]["years"][y] > f["long"]["LEADER_TOP10|120"]["years"][y] for y in f["long"]["FOLLOW|120"]["years"])},
       # 처음 산 달마다, 지금까지 왔다면: [달, 시작일 수, 이익, 손해, 평균, 최악, 최고]
       "startMonths": [[m, v["n"], v["win"], v["loss"], v["avg"], v["worst"], v["best"]] for m, v in sorted(f["wholeMonths"].items())],
       "empty": len(empty), "tried": len(listed),
       # 잘게 나눠 살 수 있다고 친 계산: 전략 표와 견줄 때만 쓴다.
       "split": {"best": f["year"]["FOLLOW"]["120"], "coreRest": f["year"]["HOME_CORE_CAP"]["120"], "withoutBest": f["drop"]},
       "averages": {n: whole("FOLLOW", n)["avg"] for n in ("60", "100", "120", "150", "200")}, "skipped": len(listed) - len(kept) - len(empty), "strategies": rows}
(root / "public/year-review.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf8")
print(len(kept), out["skipped"], [s for s in listed if s not in kept], (root / "public/year-review.json").stat().st_size)
