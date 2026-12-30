import sys,json
from grid import *
B0=(120,0,"d");f1=lambda r:f"연 {r['cagr']:5.1f} 낙폭 {r['mdd']:6.1f} 비 {r['calmar']:5.2f} 1년이익 {r['win']:3.0f} 최악 {r['worst']:6.1f} 시작별 {r['lo']:3.0f}~{r['hi']:3.0f}"
def rk(a):
    o=np.full(a.shape,np.nan,np.float32)
    for t in range(len(D)):
        for k in(1,2):
            c=np.nonzero((M[t]==k)&~np.isnan(a[t]))[0]
            if len(c): o[t,c]=np.argsort(np.argsort(a[t,c]))/len(c)
    return o
X={}
def get(n):
    if n in S: return S[n]
    if n in X: return X[n]
    L=S["주도"]
    if n=="섞음": v=rk(L)+rk(S["hi52"])
    if n=="과열뺌":
        l5=CF/lag(CF,5)-1;l15=CF/lag(CF,15)-1;v=np.where((l5>=.6)|(l15>=1.0),np.nan,L)
    X[n]=v;return v
def run1(a):
    name,n,h,rule,per,cost=a;f,l=PER[per];f=at(f);l=max(i for i,d in enumerate(D) if d<=l);s=get(name)
    E=[simulate(lambda t:s[t],"each",n,h,rule,f+p,l,cost)[0] for p in range(0,h,max(1,h//10))];return a,stats(E),E
P2=("고름b","시험")
if __name__=="__main__":
    what=sys.argv[1]; ex=ProcessPoolExecutor(5)
    if what=="near":
        J=[("주도",n,h,r,p,1.) for n in(5,10,15,20) for h in(10,20,40,60) for r in(None,B0,(100,0,"d"),(150,0,"d"),(200,0,"d")) for p in P2]
        R={a:s for a,s,_ in ex.map(run1,J,chunksize=3)}
        for r in(None,B0,(100,0,"d"),(150,0,"d"),(200,0,"d")):
            print("쉬기",r)
            for n in(5,10,15,20): print(f"  {n:2d}종목 "+"  ".join(f"{h}일 {R[('주도',n,h,r,'고름b',1.)]['cagr']:5.1f}/{R[('주도',n,h,r,'고름b',1.)]['calmar']:4.2f}|{R[('주도',n,h,r,'시험',1.)]['cagr']:5.1f}/{R[('주도',n,h,r,'시험',1.)]['calmar']:4.2f}" for h in(10,20,40,60)))
    if what=="band":
        V=[("주도",10,20,(w,b,"d")) for w in(100,120,150) for b in(0,.01,.02,.03)]+[(s,n,20,B0) for s in("과열뺌","섞음","hi52") for n in(10,20)]+[("섞음",10,20,(120,.02,"d")),("과열뺌",10,20,(120,.02,"d"))]
        R={a:s for a,s,_ in ex.map(run1,[v+(p,c) for v in V for p in P2 for c in(1.,2.)],chunksize=3)}
        for v in V: print(v,"\n    고름b",f1(R[v+("고름b",1.)]),"\n    시험 ",f1(R[v+("시험",1.)]),"\n    비용2배",*(f"{R[v+(p,2.)]['cagr']:.1f}/{R[v+(p,2.)]['calmar']:.2f}" for p in P2))
    if what=="tranche":
        for p in P2:
            _,s,E=run1(("주도",10,20,B0,p,1.)); print(p,"한 번에",f1(s))
            L=min(map(len,E));T=[]
            f,l=PER[p];f=at(f);l=max(i for i,d in enumerate(D) if d<=l);s0=S["주도"]
            EE={q:simulate(lambda t:s0[t],"each",10,20,B0,f+q,l)[0] for q in range(20)}
            for q in range(5): T.append(np.mean([np.r_[np.ones(len(EE[q])-len(EE[q+5*i])),EE[q+5*i]] for i in range(4)],0))
            print(p,"넷으로",f1(stats(T)))
        a=at("20200102");e=np.mean([np.r_[np.ones(q),simulate(lambda t:S["주도"][t],"each",10,20,B0,a+q,len(D)-1)[0]] for q in range(0,20,2)],0)
        k=np.r_[1,Z["ic1"][a+1:len(D)]/Z["ic1"][a]];x=np.diff(np.log(np.r_[1,e]));y=np.diff(np.log(k));m=min(len(x),len(y));x,y=x[:m],y[:m];g=np.random.default_rng(1);n=m//20;w=[]
        for _ in range(2000):
            i=(g.integers(0,m-20,n)[:,None]+np.arange(20)).ravel();w.append((x[i].sum()-y[i].sum())*242/len(i))
        w=np.array(w)*100;print("코스피보다 나을 비율",round((w>0).mean()*100,1),"연 차이(로그 %) 5/50/95",np.percentile(w,[5,50,95]).round(1))
        for q in("2020","2021","2022","2023","2024","2025","2026"):
            i=[t for t in range(m) if D[a+1+t][:4]==q];print(q,round((np.exp(x[i].sum())-1)*100,1),"코스피",round((np.exp(y[i].sum())-1)*100,1),end=" | ")
    ex.shutdown()
