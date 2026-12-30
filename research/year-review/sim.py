"""고른 종목을 실제로 샀다면: H거래일마다 목록을 다시 보고 다음 날 시가에 갈아탄다."""
import json,numpy as np,pandas as pd,sys
from concurrent.futures import ProcessPoolExecutor
BUY,SELL=0.00115,0.00315   # 편도: 수수료 0.015% + 슬리피지 0.1%, 팔 때 세금 0.20%
S=pd.read_parquet("series.parquet",columns=["ymd","Code","Open","High","Low","Close","Volume","adj"]); S=S[S.ymd>="20191201"]
D=sorted(S.ymd.unique()); DI={d:i for i,d in enumerate(D)}; CS=sorted(S.Code.unique()); CI={c:i for i,c in enumerate(CS)}
O=np.full((len(D),len(CS)),np.nan);C=O.copy();B=np.zeros(O.shape,bool);L=B.copy()
for c,g in S.groupby("Code"):
    g=g.sort_values("ymd");a=g.adj.to_numpy();f=np.ones(len(a));f[:-1]=np.cumprod(a[::-1])[::-1][1:]
    r=[DI[x] for x in g.ymd];j=CI[c];cl=g.Close.to_numpy()*f;op=g.Open.to_numpy()*f;C[r,j]=cl
    tr=(g.Volume.fillna(0).to_numpy()>0)&(g.Open.to_numpy()>0);O[r,j]=np.where(tr,op,np.nan);B[r,j]=tr
    pv=np.r_[np.nan,cl[:-1]];one=(g.High.to_numpy()==g.Low.to_numpy());L[r,j]=tr&one&(op/pv>1.285)      # 시가부터 끝까지 상한가: 못 산다
CF=pd.DataFrame(C).ffill().to_numpy()
SEL={}
for y in range(2020,2027):
    for d,b,_ in json.load(open(f"sel-{y}.json")):
        SEL[DI[d]]={k:[CI[m[1]] for m in v] for k,v in b.items()}
# 따라가는 목록: 시총 100위 안(상대강도가 있는 종목)의 주도 점수 순서에서 짧은 동안 크게 오른 종목을 빼고 10개
HOT5,HOT15=0.60,1.00
_h=lambda n:np.vstack([np.full((n,len(CS)),np.nan),CF[n:]/CF[:-n]-1])
with np.errstate(invalid="ignore"): HOT=(_h(5)>=HOT5)|(_h(15)>=HOT15)
for y in range(2020,2027):
    for d,b,rows in json.load(open(f"sel-{y}.json")):
        t=DI[d]; full=b.get("FOLLOW",[]); SEL[t]["FOLLOW_ALL"]=[CI[m[1]] for m in full]; SEL[t]["FOLLOW"]=[]
        for k in(0,1):
            rank={m[1]:m[2] for m in b.get("LEADER_TOP20",[])+full if m[0]==k}      # 동점은 앱이 매긴 순위대로
            r=sorted((x for x in rows if x[0]==k and x[2] is not None and x[3] is not None),key=lambda x:(-x[2],rank.get(x[1],99),x[1]))
            SEL[t]["FOLLOW"]+=[CI[x[1]] for x in r if not HOT[t,CI[x[1]]]][:10]
IDS=sorted({k for v in SEL.values() for k in v if k!="FOLLOW_ALL"})
def sim(sid,h,first,last):
    """first: 첫 신호일 색인. 다음 날 시가에 산다. 반환: 날짜별 평가액(첫 매수일부터 last까지)."""
    cash=1.0;hold={};eq=[];trades=0;cnt=[]
    for t in range(first+1,last+1):
        if (t-1-first)%h==0:
            want=SEL.get(t-1,{}).get(sid,[]) if sid!="_ALL" else ALLSEL[t-1]
            val=cash+sum(q*(O[t,j] if B[t,j] else CF[t-1,j]) for j,q in hold.items())
            stuck=[j for j in hold if not B[t,j]]
            buyable=[j for j in want if B[t,j] and not(L[t,j] and j not in hold)]
            sv=sum(hold[j]*CF[t-1,j] for j in stuck)
            tgt={j:0 for j in hold if j not in stuck}
            if buyable:
                w=(val-sv)*0.997/len(buyable)
                for j in buyable:
                    if j not in stuck: tgt[j]=w
            for j,w in sorted(tgt.items(),key=lambda x:x[1]):
                cur=hold.get(j,0)*O[t,j];dlt=w-cur
                if w>0 and abs(dlt)<0.15*w and j in hold: continue      # 조금 어긋난 비중은 그대로 둔다
                if dlt<0: cash+=-dlt*(1-SELL)
                else: cash-=dlt*(1+BUY)
                if j not in hold and w>0: trades+=1
                if w<=0: hold.pop(j,None)
                else: hold[j]=w/O[t,j]
            cnt.append(len(hold))
        eq.append(cash+sum(q*CF[t,j] for j,q in hold.items()))
    return np.array(eq),trades,float(np.mean(cnt)) if cnt else 0
U=pd.read_parquet("u100.parquet",columns=["ymd","Code"]);U=U[U.ymd>="20200101"]
ALLSEL={DI[d]:[CI[c] for c in g.Code] for d,g in U.groupby("ymd")}
def mdd(e): return float((e/np.maximum.accumulate(np.r_[1.0,e])[1:]-1).min()*100)
YEAR0=DI["20251230"]; END=len(D)-1
def work(sid):
    r={"id":sid,"h":{}}
    for h in (5,10,20):
        runs=[]
        for p in range(0,h,max(1,h//5)):
            e,n,c=sim(sid,h,YEAR0-1+p,END); runs.append((float((e[-1]-1)*100),mdd(e),n,c))
        # 해마다 따로(첫 신호일을 2~5번 어긋나게)
        yr={}
        for y in range(2020,2027):
            ds=[i for i,d in enumerate(D) if d[:4]==str(y)]
            v=[]
            for p in range(0,h,max(1,h//3)): 
                e,_,_=sim(sid,h,max(ds[0]-1,DI["20200102"])+p,ds[-1]); v.append(float((e[-1]-1)*100))
            yr[y]=round(float(np.mean(v)),1)
        a=[x[0] for x in runs]
        r["h"][h]={"avg":round(np.mean(a),1),"min":round(min(a),1),"max":round(max(a),1),"mdd":round(np.mean([x[1] for x in runs]),1),"trades":round(np.mean([x[2] for x in runs])),"names":round(np.mean([x[3] for x in runs]),1),"years":yr}
    return r
if __name__=="__main__":
    ids=IDS+["_ALL"]
    with ProcessPoolExecutor(10) as ex: R=list(ex.map(work,ids,chunksize=3))
    json.dump(R,open("year.json","w"))
    ix=json.load(open("index.json"))
    for m,v in ix.items():
        k=sorted(v);print(m,"1년",round((v["20261228"][1]/v["20251230"][1]-1)*100,1),{y:round((v[[d for d in k if d[:4]==str(y)][-1]][1]/v[[d for d in k if d[:4]==str(y-1)][-1]][1]-1)*100,1) for y in range(2020,2027) if any(d[:4]==str(y-1) for d in k)})
    rows=[(x["id"],h,q) for x in R for h,q in x["h"].items()]
    rows.sort(key=lambda r:-r[2]["avg"])
    for i,h,q in rows[:30]+[r for r in rows if r[0] in("_ALL","RANKING_V2_TOP10","REBOUND_STOPPED","LEADER_TOP10","SCOUT_TOP10","MTT")]: print(f"{i:36s} {h:2d}일 1년평균 {q['avg']:7.1f} (최소 {q['min']:6.1f} 최대 {q['max']:6.1f}) 낙폭 {q['mdd']:6.1f} 종목 {q['names']:5.1f} 해별 {list(q['years'].values())}")
