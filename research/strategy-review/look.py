import json,numpy as np
R=[]
for k in range(3): R+=json.load(open(f"grid-{k}.json"))
T={(a[0],a[1],a[2],a[3],tuple(a[4]) if a[4] else None,a[5]):r for a,r in R}
BASE=("주도","each",10,20,(120,0,"d"))
f=lambda r:f"연 {r['cagr']:6.1f} 낙폭 {r['mdd']:6.1f} 비 {r['calmar']:5.2f} 1년이익 {r['win']:4.0f} 최악 {r['worst']:6.1f} 시작별 {r['lo']:.0f}~{r['hi']:.0f}"
print("지금 방법 고름b",f(T[BASE+("고름b",)]));print("지금 방법 시험  ",f(T[BASE+("시험",)]))
keys=[k[:5] for k in T if k[5]=="고름b"]
for nm,key in(("연복리","cagr"),("비","calmar")):
    print("\n고름b(2020~22) 상위 12 —",nm)
    for k in sorted(keys,key=lambda k:-T[k+("고름b",)][key])[:12]: print(" ",k,"|",f(T[k+("고름b",)]),"|| 시험",f(T[k+("시험",)]))
print("\n고름(2019~22) 상위 12 — 비")
k2=[k[:5] for k in T if k[5]=="고름"]
for k in sorted(k2,key=lambda k:-T[k+("고름",)]["calmar"])[:12]: print(" ",k,"|",f(T[k+("고름",)]),"|| 시험",f(T[k+("시험",)]))
for key in("cagr","calmar"):
    a=np.array([T[k+("고름",)][key] for k in k2]);b=np.array([T[k+("시험",)][key] for k in k2]);rk=lambda x:np.argsort(np.argsort(x));print("고름 순위와 시험 순위의 상관",key,round(np.corrcoef(rk(a),rk(b))[0,1],2),len(k2))
print("\n점수마다 평균(개수·주기·쉬기 전부 평균): 고름b | 시험")
for s in sorted({k[0] for k in keys}):
    for u in("each","kospi"):
        q=[k for k in keys if k[0]==s and k[1]==u];g=lambda p,c:np.mean([T[k+(p,)][c] for k in q]);print(f"  {s:10s}{u:6s} 연 {g('고름b','cagr'):6.1f} 비 {g('고름b','calmar'):5.2f} | 연 {g('시험','cagr'):6.1f} 비 {g('시험','calmar'):5.2f}")
print("\n쉬기마다 평균(each)")
for r in sorted({k[4] for k in keys},key=str):
    q=[k for k in keys if k[4]==r and k[1]=="each"];g=lambda p,c:np.mean([T[k+(p,)][c] for k in q]);print(f"  {str(r):16s} 연 {g('고름b','cagr'):6.1f} 낙폭 {g('고름b','mdd'):6.1f} 비 {g('고름b','calmar'):5.2f} | 연 {g('시험','cagr'):6.1f} 낙폭 {g('시험','mdd'):6.1f} 비 {g('시험','calmar'):5.2f}")
print("후보 수",len(keys),"시험에서 지금 방법보다 연·비 모두 나은 수",sum(T[k+("시험",)]["cagr"]>T[BASE+("시험",)]["cagr"] and T[k+("시험",)]["calmar"]>T[BASE+("시험",)]["calmar"] for k in keys))
