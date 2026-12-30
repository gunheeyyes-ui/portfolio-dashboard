import numpy as np,pandas as pd,json
Z=np.load("panel.npz");O,CF,TR,LIM,LAST,M,K=[Z[k] for k in("O","CF","tr","lim","last","M","K")];D=list(Z["D"]);CS=list(Z["CS"]);DI={d:i for i,d in enumerate(D)};CI={c:i for i,c in enumerate(CS)}
G={(q,w):Z[f"g{q}_{w}"] for q in(1,2) for w in(60,100,120,150,200)}
TAX={"2018":.0030,"2019":.0025,"2020":.0025,"2021":.0023,"2022":.0023,"2023":.0020,"2024":.0018,"2025":.0015,"2026":.0020}
def at(d): return next(i for i,x in enumerate(D) if x>=d)
def on_table(rule):
    out={}
    for q in(1,2):
        if rule is None: out[q]=np.ones(len(D),bool);continue
        w,b,_=rule;g=np.nan_to_num(G[(q,w)]);s=np.zeros(len(D),bool);x=g[0]>0
        for i in range(len(D)):
            x=(g[i]>b) if not x else (g[i]>-b); s[i]=x
        out[q]=s
    return out
def simulate(rank,uni,n,h,rule,first,last,cost=1.0,drop=()):
    """rank(t)-> 점수 배열(클수록 좋음, nan 제외). 신호 t-1, 체결 t 시가."""
    ON=on_table(rule);daily=rule is not None and rule[2]=="d";cash=1.0;H={};MK={};eq=[];tr=0
    for t in range(first+1,last+1):
        slip=.00115*cost;tax=TAX[D[t][:4]]
        def sell(j):
            nonlocal cash; cash+=H.pop(j)*(O[t,j] if TR[t,j] else CF[t,j])*(1-slip-tax)
        for j in list(H):
            if LAST[j]<t: cash+=H.pop(j)*CF[t,j]*(1-slip-tax)       # 상장폐지: 마지막 값
        if (t-1-first)%h==0:
            s=rank(t-1);mk=M[t-1];w={}
            tot=cash+sum(q*(O[t,j] if TR[t,j] else CF[t-1,j]) for j,q in H.items())
            def pick(mask,k):
                c=np.nonzero(mask&~np.isnan(s))[0]; c=[j for j in c if j not in drop]; return sorted(c,key=lambda j:-s[j])[:k]
            groups=[(pick(mk==1,n),.5),(pick(mk==2,n),.5)] if uni=="each" else [(pick(mk==1,n),1.)] if uni=="kospi" else [(pick(mk>0,2*n),1.)]
            stuck={j for j in H if not TR[t,j]}
            for full,share in groups:
                b=[j for j in full if ON[int(mk[j])][t-1]]
                ok=[j for j in b if TR[t,j] and j not in stuck and not(LIM[t,j] and j not in H)]
                if not ok: continue
                frac=len(b)/len(full) if uni=="all" else 1.0
                blocked=sum(H[j]*CF[t-1,j] for j in stuck if (uni!="each" or MK[j]==int(mk[full[0]])))
                x=max(tot*share*frac-blocked,0)*.997/len(ok)
                for j in ok: w[j]=x;MK[j]=int(mk[j])
            for j in list(H):
                if j not in w and j not in stuck: sell(j)
            for j,x in sorted(w.items(),key=lambda q:q[1]-H.get(q[0],0)*O[t,q[0]]):
                cur=H.get(j,0)*O[t,j];d=x-cur
                if j in H and abs(d)<.15*x: continue
                if d<0: cash+=-d*(1-slip-tax)
                else: d=min(d,cash/(1+slip));cash-=d*(1+slip)
                if j not in H: tr+=1
                H[j]=(cur+d)/O[t,j]
        elif daily:
            for j in list(H):
                if not ON[MK[j]][t-1] and TR[t,j]: sell(j)
        eq.append(cash+sum(q*CF[t,j] for j,q in H.items()))
    return np.array(eq),tr
def stats(E):
    W=242;r=np.concatenate([e[W:]/e[:-W]-1 for e in E if len(e)>W]);cg=np.mean([e[-1]**(W/len(e))-1 for e in E]);dd=np.mean([(np.r_[1,e]/np.maximum.accumulate(np.r_[1,e])-1).min() for e in E])
    return dict(cagr=cg*100,mdd=dd*100,calmar=cg/-dd if dd<0 else 0,win=np.mean(r>0)*100,worst=r.min()*100,med=np.median(r)*100,lo=min(e[-1]**(W/len(e))-1 for e in E)*100,hi=max(e[-1]**(W/len(e))-1 for e in E)*100)
# ---- 점수 ----
def lag(a,k): x=np.full(a.shape,np.nan);x[k:]=a[:-k];return x
_has=~np.isnan(CF)
def build():
    s={};L1=lag(CF,20);s["12-1"]=L1/lag(CF,242)-1;s["6-1"]=L1/lag(CF,121)-1;s["3m"]=CF/lag(CF,60)-1
    s["hi52"]=CF/pd.DataFrame(CF).rolling(242,min_periods=242).max().to_numpy()
    lr=np.log(CF/lag(CF,1));v=pd.DataFrame(lr).rolling(121,min_periods=121).std().to_numpy().copy();v[v<=0]=np.nan
    s["lowvol"]=-v;s["mom/vol"]=s["12-1"]/v;s["rev1m"]=-(CF/L1-1)
    m=s["12-1"].copy();q=np.full(m.shape,np.nan)
    for t in range(242,len(D)):
        for k in(1,2):
            c=np.nonzero((M[t]==k)&~np.isnan(m[t])&~np.isnan(v[t]))[0];top=c[np.argsort(-m[t,c])][:30];q[t,top]=-v[t,top]
    s["mom30→lowvol"]=q;s["cap"]=-K.astype(float);s["cap"][M==0]=np.nan
    return {k:np.where(M>0,x,np.nan).astype(np.float32) for k,x in s.items()}
