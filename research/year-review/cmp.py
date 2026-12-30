import json,os,collections
rec=collections.defaultdict(dict)
for l in open(os.environ["RADAR_DATA"]+"/strategy-oos-history.jsonl",encoding="utf8"):
    x=json.loads(l); rec[x["signalDate"].replace("-","")][x["code"]]=x["factors"]
sel=collections.defaultdict(dict)
for l in open(os.environ["RADAR_DATA"]+"/strategy-oos-selections.jsonl",encoding="utf8"):
    x=json.loads(l); sel[x["signalDate"].replace("-","")].setdefault(x["strategyId"],set()).update(m["code"] for m in x["members"])
mine={d:(b,f) for d,b,f in json.load(open("sel-2026.json"))}
ids=["LEADER_TOP5","LEADER_TOP10","RS_TOP10","RANKING_V2_TOP10","SCOUT_TOP10","TIMING_TOP10","ACTIONABLE_ALL","MTT","CAFE","REBOUND_STOPPED","LEADER_A_AND_RS90","COMBINED_TOP","FLAG_F2","DRAWDOWN_30_40","CONSENSUS_5S_4A","LEADER_REBOUND"]
for s in ids:
    i=a=b=0
    for d in sel:
        if d not in mine: continue
        A=sel[d].get(s,set()); B={m[1] for m in mine[d][0].get(s,[])}
        i+=len(A&B);a+=len(A);b+=len(B)
    print(f"{s:22s} live {a:5d} mine {b:5d} overlap {i:5d}  recall {i/max(a,1):.2f} prec {i/max(b,1):.2f}")
cols=["mk","code","leaderScore","rs20","rankingV2Rank","rankingV2Tier","scoutRank","combinedScore","combinedRank","riskScore","stabilizeScore","liquidityScore","drawdownPct","mtt","cafe","reboundStatus"]
import statistics as st
for c in ["leaderScore","rs20","riskScore","stabilizeScore","liquidityScore","drawdownPct","combinedScore","rankingV2Rank"]:
    k=cols.index(c); D=[]
    for d in rec:
        if d not in mine: continue
        for f in mine[d][1]:
            r=rec[d].get(f[1])
            if r and r.get(c) is not None and f[k] is not None: D.append(abs(r[c]-f[k]))
    D.sort(); print(c,len(D),"median",round(st.median(D),3),"p90",round(D[int(.9*len(D))],3),"exact%",round(100*sum(x<=1.0 for x in D)/len(D)))
print(len([d for d in sel if d in mine]),"days")
