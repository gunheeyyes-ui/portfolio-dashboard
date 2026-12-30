"""화면에 쓸 최종 숫자. 10거래일마다 갈아타고, 시작일을 하루씩 옮긴 20번을 평균한다."""
from roll import *
import roll, collections, inspect
H=10; P=20; S1=YEAR0-1; W=242
for d,b in SEL.items():                      # 첫 화면 '핵심 후보' = 주도 상위 10 ∩ 전략 5개 이상·3계열 이상
    c=set(b.get("CONSENSUS_5S_3A",[])); b["HOME_CORE"]=[j for j in b.get("LEADER_TOP10",[]) if j in c]
def clean(e): return e[~np.isnan(e)]
def year(a):
    sid,flt,p=a; e=clean(run(sid,H,p,None,flt,first=S1)); return a,(float(e[-1]-1)*100,mdd(e))
def curve(a):
    sid,flt,p=a; e=run(sid,H,p,None,flt,first=S1); return np.where(np.isnan(e),1.0,e)
def long(a):
    sid,flt,p=a; return a,run(sid,H,p,None,flt)
def start(a):
    sid,flt,k=a; return a,float(clean(run(sid,H,0,None,flt,first=S1+k))[-1]-1)*100
def drop(a):
    sid,flt,p,ex=a
    for t in list(SEL):
        if t>=S1-1 and sid in SEL[t]: SEL[t]={**SEL[t],sid+"_X":[j for j in SEL[t][sid] if CS[j] not in ex]}
    return a,float(clean(run(sid+"_X",H,p,None,flt,first=S1))[-1]-1)*100
# 새로 사는 횟수: 갈아타는 날 갖고 있지 않던 종목을 산 것만 센다.
src=inspect.getsource(run); a="                else: hold[j]=w/O[t,j]"; assert src.count(a)==1
NEW=[]; exec(src.replace(a,"                else:\n                    if j not in hold: NEW.append(j)\n                    hold[j]=w/O[t,j]").replace("def run(","def run_counted("))
def bought(a):
    h,p=a; NEW.clear(); e=clean(run_counted("FOLLOW" if h==H else "FOLLOW_ALL",h,p,None,120)); return h,len(NEW)/(len(e)/W)
def main():
    r1=lambda x:round(float(x),1)
    ids=IDS+["HOME_CORE","HOME_CORE_CAP","FOLLOW","FOLLOW_ALL","_ALL"]; KEY=[("FOLLOW",120),("FOLLOW",None),("RANKING_V2_TOP10",None),("HOME_CORE_CAP",None),("HOME_CORE",None),("HOME_CORE_CAP",120),("LEADER_TOP10",120),("LEADER_TOP10",None),("_ALL",None),("LEADER_TOP5",120),("LEADER_TOP20",120),("FOLLOW",60),("FOLLOW",200),("FOLLOW",100),("FOLLOW",150),("RANKING_V2_TOP10",120),("LEADER_TOP5",None),("LEADER_TOP20",None),("FOLLOW_ALL",120)]
    out={}
    with ProcessPoolExecutor(12) as ex:
        Y=dict(ex.map(year,[(s,f,p) for s in ids for f in(None,120) for p in range(P)]+[(s,f,p) for s,f in KEY if f not in(None,120) for p in range(P)],chunksize=20))
        L=dict(ex.map(long,[(s,f,p) for s,f in KEY for p in range(0,P,2)],chunksize=2))
        BY=list(ex.map(bought,[(h,p) for h in(10,20) for p in range(0,h,2)]))
        CV={s+"|"+str(f or 0):np.mean(list(ex.map(curve,[(s,f,p) for p in range(P)])),axis=0) for s,f in KEY[:3]}
        K=dict(ex.map(start,[(s,f,k) for s,f in KEY[:4] for k in range(0,222)],chunksize=10))
        picks=sorted({CS[j] for t in SEL if t>=S1 for j in SEL[t].get("FOLLOW",[])})
        base={p:Y[("FOLLOW",120,p)][0] for p in(0,5,10,15)}
        LO=list(ex.map(drop,[("FOLLOW",120,p,(c,)) for c in picks for p in(0,5,10,15)],chunksize=8))
        eff=collections.defaultdict(float)
        for (s,f,p,x),v in LO: eff[x[0]]+=(base[p]-v)/4
        top=sorted(eff,key=lambda c:-eff[c])[:3]
        DR={n:np.mean([v for _,v in ex.map(drop,[("FOLLOW",120,p,tuple(top[:n])) for p in range(P)])]) for n in(1,3)}
    nm=dict(pd.read_parquet("u100.parquet",columns=["Code","Name"]).drop_duplicates("Code",keep="last").values)
    print("종목 수",len(picks),"영향 큰 종목",[(nm[c],round(eff[c],1)) for c in sorted(eff,key=lambda c:-eff[c])[:6]],"빼면",{k:round(v,1) for k,v in DR.items()})
    out["year"]={s:{str(f or 0):dict(avg=r1(np.mean([Y[(s,f,p)][0] for p in range(P)])),min=r1(min(Y[(s,f,p)][0] for p in range(P))),max=r1(max(Y[(s,f,p)][0] for p in range(P))),mdd=r1(min(Y[(s,f,p)][1] for p in range(P)))) for f in(None,120)} for s in ids}
    for n in (60,100,150,200): 
        a=[Y[("FOLLOW",n,p)][0] for p in range(P)]; out["year"]["FOLLOW"][str(n)]=dict(avg=r1(np.mean(a)),min=r1(min(a)),max=r1(max(a)),mdd=r1(min(Y[("FOLLOW",n,p)][1] for p in range(P))))
    def st(E):
        r=np.concatenate([clean(e)[W:]/clean(e)[:-W]-1 for e in E])*100; yr={}
        for y in range(2020,2027):
            i=[k for k,d in enumerate(D) if d[:4]==str(y)]; v=[]
            for e in E:
                a=e[i[0]-1] if not np.isnan(e[i[0]-1]) else clean(e)[0]; v.append((e[i[-1]]/a-1)*100)
            yr[y]=r1(np.mean(v))
        return dict(winPct=r1((r>0).mean()*100),medianPct=r1(np.median(r)),worstPct=r1(r.min()),p10=r1(np.percentile(r,10)),mddPct=r1(min(mdd(clean(e)/clean(e)[0]) for e in E)),cagrPct=r1(np.mean([((clean(e)[-1]/clean(e)[0])**(W/len(clean(e)))-1)*100 for e in E])),years=yr)
    out["long"]={f"{s}|{f or 0}":st([L[(s,f,p)] for p in range(0,P,2)]) for s,f in KEY}
    out["starts"]={f"{s}|{f or 0}":(lambda v:dict(winPct=r1(np.mean(np.array(v)>0)*100),zeroPct=r1(np.mean(np.abs(v)<0.05)*100),lossPct=r1(np.mean(np.array(v)<=-0.05)*100),worstPct=r1(min(v)),medianPct=r1(np.median(v))))([K[(s,f,k)] for k in range(222)]) for s,f in KEY[:4]}
    by=collections.defaultdict(list)                     # 처음 산 달마다: 지금까지 왔다면
    for k in range(222): by[D[S1+1+k][:6]].append(K[("FOLLOW",120,k)])
    out["startMonths"]={m:dict(n=len(v),win=sum(x>0.05 for x in v),loss=sum(x<-0.05 for x in v),avg=r1(np.mean(v)),worst=r1(min(v)),best=r1(max(v))) for m,v in by.items()}
    for m in("KOSPI","KOSDAQ"):
        e=pd.Series([ix[m][d][1] if d in ix[m] else np.nan for d in D]).ffill().to_numpy().astype(float); full=e.copy(); e[:DI["20200102"]]=np.nan
        x=st([e]); 
        for y in range(2020,2027):
            i=[k for k,d in enumerate(D) if d[:4]==str(y)]; x["years"][y]=r1((full[i[-1]]/full[i[0]-1]-1)*100)
        out["long"][m]=x; a=np.array([ix[m][D[S1+1+k]][0] for k in range(222)]); v=(full[END]/a-1)*100
        out["starts"][m]=dict(winPct=r1((v>0).mean()*100),worstPct=r1(v.min()),medianPct=r1(np.median(v)))
        a=[(full[END]/ix[m][D[S1+1+k]][0]-1)*100 for k in range(P)]; q=full[S1+1:END+1]
        out["year"][m]={"0":dict(avg=r1(np.mean(a)),min=r1(min(a)),max=r1(max(a)),mdd=r1(mdd(q/ix[m][D[S1+1]][0])))}
    ends=[max(k for k,d in enumerate(D) if d[:6]==m) for m in sorted({d[:6] for d in D[S1+1:END+1]})]
    out["months"]={"dates":[D[k] for k in ends if k>S1+1],**{n:[r1((e[k]-1)*100) for k in ends if k>S1+1] for n,e in CV.items()}}
    a0=[(S1+1+k,ix["KOSPI"][D[S1+1+k]][0]) for k in range(P)]
    out["months"]["KOSPI"]=[r1((np.mean([ix["KOSPI"][D[e]][1]/v if e>=k else 1 for k,v in a0])-1)*100) for e in ends if e>S1+1]
    out["bought"]={str(h):round(float(np.mean([v for x,v in BY if x==h]))) for h in(10,20)}; print("한 해 새로 사는 횟수",out["bought"])
    out["drop"]={str(k):r1(v) for k,v in DR.items()}; out["first"]=D[S1+1]; out["last"]=D[END]
    json.dump(out,open("final.json","w"),ensure_ascii=False)
    for k in("FOLLOW","HOME_CORE_CAP","LEADER_TOP10","LEADER_TOP5","LEADER_TOP20","RANKING_V2_TOP10","HOME_CORE","_ALL","KOSPI","KOSDAQ"): print(k,out["year"][k])
    for k,v in out["long"].items(): print(k,v)
    print(out["starts"]); print(out["startMonths"])
    g=sorted(((s,v["0"]["avg"],v["0"]["min"],v["120"]["avg"],v["120"]["min"]) for s,v in out["year"].items() if "120" in v),key=lambda x:-x[3]); print(len(g)); print("\n".join(map(str,g[:22]+g[-12:])))
if __name__=="__main__": main()
