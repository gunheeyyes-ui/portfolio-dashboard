from conf import *
import eng
K=(.6,1.);HOT=(P5>=.6)|(P15>=1.)
PER["전체"]=("20190102","20261228")
s_=pd.read_parquet("../series.parquet",columns=["ymd","Code","Open"]);RO=np.full(M.shape,np.nan);RO[s_.ymd.map(DI).to_numpy(),s_.Code.map(CI).to_numpy()]=s_.Open.to_numpy();del s_
import inspect
src=inspect.getsource(eng.simulate).replace("def simulate(","def whole(").replace("                if j in H and abs(d)<.15*x: continue","                u=RO[t,j]/MONEY\n                if j in H and abs(d)<.15*x: continue\n                x=np.floor(x/u+1e-9)*u;d=x-cur\n                if x<=0 and cur<=0: continue")
src=src.replace("H[j]=(cur+d)/O[t,j]","H[j]=(cur+d)/O[t,j]\n                if H[j]<=0: del H[j]")
MONEY=1e7;exec(src)
def a1(a):
    kind,nm,hot,h,r,p,money=a;global MONEY;f,l=PER[p];f=at(f);l=max(i for i,d in enumerate(D) if d<=l);s=S[nm];s=np.where(HOT,np.nan,s) if hot else s
    if kind=="1년": f=at("20251230")-1
    fn=simulate
    if money: MONEY=money;fn=whole
    return a,stats([fn(lambda t:s[t],"each",10,h,r,f+q,l)[0] for q in (range(20) if kind=="1년" else range(0,h,max(1,h//10)))]) if kind!="1년" else (lambda E:dict(avg=np.mean([e[-1] for e in E])*1000,lo=min(e[-1] for e in E)*1000,hi=max(e[-1] for e in E)*1000,mdd=min((np.r_[1,e]/np.maximum.accumulate(np.r_[1,e])-1).min() for e in E)*100))([fn(lambda t:s[t],"each",10,h,r,f+q,l)[0] for q in range(20)])
def dropone(a):
    h,hot,p,dr=a;return a,one((K if hot else None,10,h,B0,p,1.,dr))[1]
if __name__=="__main__":
    g=lambda x:f"{x['cagr']:5.1f}/{x['calmar']:4.2f}"
    with ProcessPoolExecutor(12) as ex:
        J=[("x",nm,hot,h,B0,p,None) for nm in("hi52","12-1","6-1","mom/vol","cap") for hot in(0,1) for h in(10,20) for p in("고름","시험")]
        J+=[("x","주도",hot,h,B0,p,m) for hot,h in((0,20),(1,20),(1,10)) for p in P2 for m in(1e7,3e7)]+[("1년","주도",hot,h,r,"시험",1e7) for hot,h in((0,20),(1,20),(1,10)) for r in(B0,None)]
        R=dict(ex.map(a1,J,chunksize=2))
        print("다른 고르는 법: 연/비  (고름 2019~22 | 시험)")
        for nm in("hi52","12-1","6-1","mom/vol","cap"): print(f"  {nm:8s}",*(f"{'과열뺌' if hot else '그대로'} {h}일 "+" | ".join(g(R[("x",nm,hot,h,B0,p,None)]) for p in("고름","시험"))+"   " for hot in(0,1) for h in(20,10)))
        for m in(1e7,3e7): print("한 주 단위",int(m/1e4),"만원",*(f"{'과열뺌' if hot else '지금'} {h}일 "+" | ".join(g(R[("x","주도",hot,h,B0,p,m)]) for p in P2)+"   " for hot,h in((0,20),(1,20),(1,10))))
        for (k,nm,hot,h,r,p,m),v in R.items():
            if k=="1년": print("지난 1년 1,000만원 → 만원",'과열뺌' if hot else '그대로',h,"일","쉬기" if r else "안쉼",{a:round(b,1) for a,b in v.items()})
        for hot,h in((0,20),(1,20),(1,10)):
            for p in P2:
                base=dropone((h,hot,p,()))[1];f0,l0=at(PER[p][0]),max(i for i,d in enumerate(D) if d<=PER[p][1]);s=score(K if hot else None);nn=set()
                for t in range(f0,l0,2):
                    for q in(1,2):
                        c=np.nonzero((M[t]==q)&~np.isnan(s[t]))[0];nn|=set(int(j) for j in c[np.argsort(-s[t,c])][:10])
                cand=sorted(nn,key=lambda j:-np.nanmax(CF[f0:l0+1,j])/np.nanmin(CF[f0:l0+1,j]))[:36]
                Q=dict(ex.map(dropone,[(h,hot,p,(j,)) for j in cand],chunksize=3));top=sorted(cand,key=lambda j:Q[(h,hot,p,(j,))]["cagr"])[:3]
                print("상위3 빼기",'과열뺌' if hot else '지금',h,"일",p,g(base),"→",g(dropone((h,hot,p,tuple(top)))[1]))
