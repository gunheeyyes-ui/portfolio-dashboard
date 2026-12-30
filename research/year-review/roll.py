"""아무 날에나 시작해 1년(242거래일) 했다면? 2020~2026 전체 구간. 지수 필터·시장별·개수별 비교."""
from sim import *
ix=json.load(open("index.json"))
def ma_ok(m,n):
    k=sorted(ix[m]);c=np.array([ix[m][d][1] for d in k]);out={}
    for i,d in enumerate(k): out[d]= i>=n and c[i]>c[i-n+1:i+1].mean()
    return [out.get(d,False) for d in D]
OK={(m,n):ma_ok(m,n) for m in("KOSPI","KOSDAQ") for n in (60,100,120,150,200)}
MK={}
for d,m,c in zip(*[pd.read_parquet("u100.parquet")[x] for x in("ymd","Market","Code")]): 
    if d in DI: MK[(DI[d],CI[c])]=m
def run(sid,h,p,mk=None,flt=None,topn=None,first=None,last=None):
    first=(DI["20200102"] if first is None else first)+p; last=END if last is None else last
    cash=1.0;hold={};eq=[];
    contrib={}
    for t in range(first+1,last+1):
        on={m:(flt is None or OK[(m,flt)][t-1]) for m in("KOSPI","KOSDAQ")}
        reb=(t-1-first)%h==0
        # 필터가 꺼지면 그 시장 종목은 다음 날 시가에 바로 판다
        if flt and not reb:
            for j in list(hold):
                if not on[mkof[j]] and B[t,j]: cash+=hold.pop(j)*O[t,j]*(1-SELL)
        if reb:
            src=SEL.get(t-1,{}).get(sid,[]) if sid!="_ALL" else ALLSEL[t-1]
            want=[j for j in src if (mk is None or MK[(t-1,j)]==mk) and on[MK[(t-1,j)]]]
            for j in want: mkof[j]=MK[(t-1,j)]
            nmk=[m for m in("KOSPI","KOSDAQ") if mk in(None,m)]
            val=cash+sum(q*(O[t,j] if B[t,j] else CF[t-1,j]) for j,q in hold.items())
            stuck=[j for j in hold if not B[t,j]]
            tgt={j:0 for j in hold if j not in stuck}
            for m in nmk:
                full=[j for j in src if MK[(t-1,j)]==m]; b=[j for j in want if MK[(t-1,j)]==m and B[t,j] and not(L[t,j] and j not in hold) and j not in stuck]
                if b:
                    w=(val/len(nmk)-sum(hold[j]*CF[t-1,j] for j in stuck if mkof[j]==m))*0.997/len(b)
                    for j in b: tgt[j]=max(w,0)
            for j,w in sorted(tgt.items(),key=lambda x:x[1]):
                cur=hold.get(j,0)*O[t,j];dlt=w-cur
                if w>0 and abs(dlt)<0.15*w and j in hold: continue
                if dlt>0: dlt=min(dlt,cash/(1+BUY)); w=cur+dlt
                if dlt<0: cash+=-dlt*(1-SELL)
                else: cash-=dlt*(1+BUY)
                if w<=0: hold.pop(j,None)
                else: hold[j]=w/O[t,j]
        eq.append(cash+sum(q*CF[t,j] for j,q in hold.items()))
    e=np.full(len(D),np.nan);e[first+1:last+1]=eq;return e
mkof={}
def stat(E):
    W=242;r=[];yr={y:[] for y in range(2020,2027)};dd=[];one=[]
    for e in E:
        v=e[~np.isnan(e)];r+=list(v[W:]/v[:-W]-1);dd.append(mdd(v/v[0]))
        for y in yr:
            i=[k for k,d in enumerate(D) if d[:4]==str(y) and not np.isnan(e[k])];a=e[max(i[0]-1,0)];a=a if not np.isnan(a) else e[i[0]]
            yr[y].append(e[i[-1]]/a-1)
        one.append(e[END]/e[YEAR0-1]-1)
    r=np.array(r)*100
    return dict(win=round((r>0).mean()*100),med=round(np.median(r),1),p10=round(np.percentile(r,10),1),worst=round(r.min(),1),mdd=round(np.mean(dd),1),cagr=round(np.mean([((e[END]/e[~np.isnan(e)][0])**(242/ (~np.isnan(e)).sum())-1)*100 for e in E]),1),one=round(np.mean(one)*100,1),years=[round(np.mean(v)*100) for v in yr.values()])
def job(a):
    sid,h,mk,flt=a; return a,stat([run(sid,h,p,mk,flt) for p in range(0,h,max(1,h//4))])
if __name__=="__main__":
    J=[(s,h,mk,None) for s in("LEADER_TOP3","LEADER_TOP5","LEADER_TOP10","LEADER_TOP20","LEADER_A_AND_RS90","LEADER_A_AND_RS80","RANKING_V2_TOP10","SCOUT_TOP10","RS_TOP10","MTT","_ALL") for h in(10,20) for mk in(None,"KOSPI","KOSDAQ")]
    J+=[(s,20,mk,f) for s in("LEADER_TOP5","LEADER_TOP10","LEADER_A_AND_RS80","RANKING_V2_TOP10","_ALL") for mk in(None,"KOSPI","KOSDAQ") for f in(60,120,200)]
    J+=[(s,60,mk,None) for s in("LEADER_TOP5","LEADER_TOP10") for mk in(None,"KOSPI")]
    for m in("KOSPI","KOSDAQ"):
        e=np.array([ix[m][d][1] if d in ix[m] else np.nan for d in D]);e[:DI["20200102"]]=np.nan;print("지수",m,stat([pd.Series(e).ffill().to_numpy()]))
    with ProcessPoolExecutor(12) as ex:
        R=list(ex.map(job,J))
    R.sort(key=lambda x:-x[1]["win"])
    for a,s in R: print(f"{a[0]:20s} {a[1]:2d}일 {str(a[2]):7s} 필터{str(a[3]):5s} 1년승률 {s['win']:3d}% 중앙 {s['med']:6.1f} 하위10% {s['p10']:6.1f} 최악 {s['worst']:6.1f} 낙폭 {s['mdd']:6.1f} 연평균 {s['cagr']:5.1f} 최근1년 {s['one']:6.1f} 해별 {s['years']}")
