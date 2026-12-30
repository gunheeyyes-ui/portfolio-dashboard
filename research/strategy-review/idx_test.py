"""지수만으로: 평균선 규칙이 옛 자료에서도 통하나. 신호는 종가, 체결은 다음 날 시가."""
import json,numpy as np
X=json.load(open("index-long.json")); W=242; B,Sx=0.00115,0.00315
def load(m):
    k=sorted(X[m]);o=np.array([X[m][d][0] for d in k],float);c=np.array([X[m][d][1] for d in k],float)
    bad=~(o>0); o[bad]=np.r_[c[0],c[:-1]][bad]; return k,o,c
def ma(c,n): s=np.cumsum(np.r_[0,c]);r=np.full(len(c),np.nan);r[n-1:]=(s[n:]-s[:-n])/n;return r
def state(c,rule):
    kind,n,b=rule; m=ma(c,n); s=np.zeros(len(c),bool); on=False
    for i in range(len(c)):
        if np.isnan(m[i]): s[i]=True; on=True; continue
        if kind=="d": on=c[i]>m[i]*(1+b) if not on else c[i]>m[i]*(1-b)
        elif i%20==0: on=c[i]>m[i]
        s[i]=on
    return s
def curve(o,c,s):                     # s=None: 계속 보유
    e=np.empty(len(c));e[0]=1;h=True
    for i in range(1,len(c)):
        w=True if s is None else bool(s[i-1]); v=e[i-1]
        if h and w: v*=c[i]/c[i-1]
        elif h and not w: v*=o[i]/c[i-1]*(1-Sx)
        elif w: v*=c[i]/o[i]*(1-B)
        e[i]=v;h=w
    return e
def st(e):
    y=len(e)/W; r=e[W:]/e[:-W]-1; dd=(e/np.maximum.accumulate(e)-1).min()
    return f"연 {((e[-1]/e[0])**(1/y)-1)*100:6.1f}%  최대낙폭 {dd*100:6.1f}%  1년이익 {np.mean(r>0)*100:4.0f}%  최악1년 {r.min()*100:6.1f}%"
R=[("계속 보유",None)]+[(f"{n}일선",("d",n,0)) for n in(60,100,120,150,200)]+[("120일선 여유2%",("d",120,.02)),("200일선 여유2%",("d",200,.02)),("120일선 20일마다",("m",120,0)),("200일선 20일마다",("m",200,0))]
P=[("옛 자료 전체","0","20191231"),("~1999","0","19991231"),("2000~09","20000101","20091231"),("2010~19","20100101","20191231"),("2020~26","20200101","99999999")]
for m in("KOSPI","KOSDAQ"):
    k,o,c=load(m)
    for pn,a,b in P:
        i=[j for j,d in enumerate(k) if a<=d<=b]; i0,i1=i[0],i[-1]+1; print(f"\n{m} {pn} {k[i0]}~{k[i1-1]}")
        for n,r in R:
            s=None if r is None else state(c,r)[i0:i1]; e=curve(o[i0:i1],c[i0:i1],s)
            print(f"  {n:12s} {st(e)}  쉰날 {0 if s is None else np.mean(~s)*100:3.0f}%  바꿈/년 {0 if s is None else np.sum(s[1:]!=s[:-1])/(len(e)/W):4.1f}")
