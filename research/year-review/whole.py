"""한 주 단위로만 살 수 있다면: 1,000만원으로는 비싼 종목을 못 산다. final.json에 "whole"을 더한다."""
from roll import *
import roll,inspect
RO=np.full(O.shape,np.nan)
for c,g in S.groupby("Code"): RO[[DI[x] for x in g.ymd],CI[c]]=g.Open.to_numpy()
src=inspect.getsource(run); a="                if dlt<0: cash+=-dlt*(1-SELL)"; assert src.count(a)==1
# 살 주식 수를 그날 실제 주가로 내림한다. 한 주도 못 사면 그 몫은 현금으로 남는다.
src=src.replace(a,"                if w>0:\n                    u=RO[t,j]/MONEY; w=np.floor(w/u+1e-9)*u; dlt=w-cur\n                    if w<=0: MISS.append((t,j))\n"+a).replace("def run(","def run_whole(")
H=10;MISS=[];MONEY=1e7
exec(src)
def one(a):
    global MONEY; sid,flt,p,money=a; MONEY=money; MISS.clear()
    e=(run if money is None else run_whole)(sid,H,p,None,flt,first=YEAR0-1); e=e[~np.isnan(e)]; return a,float(e[-1]-1)*100,mdd(e),len(MISS)
def start(k):
    global MONEY; MONEY=1e7; e=run_whole("FOLLOW",H,0,None,120,first=YEAR0-1+k); return D[YEAR0+k][:6],float(e[~np.isnan(e)][-1]-1)*100
KEYS=(("FOLLOW",120),("FOLLOW",None),("HOME_CORE_CAP",None),("RANKING_V2_TOP10",None),("FOLLOW",60),("FOLLOW",100),("FOLLOW",150),("FOLLOW",200))
def MONEYS(s,f): return (None,1e7,3e7,1e8) if f in(120,None) else (None,1e7)
def curve(a):                      # 1,000만원, 1주 단위 계좌의 날마다 금액
    global MONEY; MONEY=1e7; sid,flt,p=a; e=run_whole(sid,H,p,None,flt,first=YEAR0-1); return np.where(np.isnan(e),1.0,e)
def main():
    r1=lambda x:round(float(x),1); out={}
    J=[(s,f,p,m) for s,f in KEYS for m in MONEYS(s,f) for p in range(20)]
    with ProcessPoolExecutor(12) as ex: R=list(ex.map(one,J,chunksize=5))
    for s,f in KEYS:
        for m in MONEYS(s,f):
            v=[(x,d,n) for (a,b,_,c),x,d,n in R if (a,b,c)==(s,f,m)]
            q=dict(avg=r1(np.mean([x[0] for x in v])),min=r1(min(x[0] for x in v)),max=r1(max(x[0] for x in v)),mdd=r1(min(x[1] for x in v)),missed=r1(np.mean([x[2] for x in v])))
            out[f"{s}|{f or 0}|{int(m or 0)}"]=q; print(s,f,m,q)
    by={}                              # 처음 산 달마다, 1,000만원으로 1주 단위로: 거래일마다 한 번씩
    with ProcessPoolExecutor(12) as ex:
        for m,v in ex.map(start,[k for k in range(END-YEAR0) if D[YEAR0+k]<"20261201"],chunksize=10): by.setdefault(m,[]).append(v)
    ends=[k for k in(max(k for k,d in enumerate(D) if d[:6]==m) for m in sorted({d[:6] for d in D[YEAR0:END+1]})) if k>YEAR0]
    with ProcessPoolExecutor(12) as ex: CV={f"{s}|{f or 0}":np.mean(list(ex.map(curve,[(s,f,p) for p in range(20)])),axis=0) for s,f in(("FOLLOW",120),("RANKING_V2_TOP10",None))}
    F=json.load(open("final.json")); F["wholeCurves"]={k:[r1((e[t]-1)*100) for t in ends] for k,e in CV.items()}; print(F["wholeCurves"]); F["wholeMonths"]={m:dict(n=len(v),win=sum(x>0.05 for x in v),loss=sum(x<-0.05 for x in v),avg=r1(np.mean(v)),worst=r1(min(v)),best=r1(max(v))) for m,v in by.items()}; print(F["wholeMonths"]); F["whole"]=out; json.dump(F,open("final.json","w"),ensure_ascii=False)
if __name__=="__main__": main()
