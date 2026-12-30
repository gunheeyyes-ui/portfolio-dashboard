import sys
from more import *
L=S["주도"];P5=CF/lag(CF,5)-1;P15=CF/lag(CF,15)-1
def score(k): return L if k is None else np.where((P5>=k[0])|(P15>=k[1]),np.nan,L)
def one(a):
    k,n,h,r,p,c,drop=a;f,l=PER[p];f=at(f);l=max(i for i,d in enumerate(D) if d<=l);s=score(k)
    return a,stats([simulate(lambda t:s[t],"each",n,h,r,f+q,l,c,drop)[0] for q in range(0,h,max(1,h//10))])
def show(R,mk,rows):
    for nm,v in rows:
        a=[R[mk(None,v,p)] for p in P2]; print(nm,"기준",*(f"{x['cagr']:.1f}/{x['calmar']:.2f}" for x in a))
BR=(120,.02,"d")
if __name__=="__main__":
    w=sys.argv[1]
    with ProcessPoolExecutor(5) as ex:
        go=lambda J:dict(ex.map(one,J,chunksize=2));g=lambda x:f"{x['cagr']:5.1f}/{x['calmar']:4.2f}"
        if w=="thr":
            K=[None,(.4,.7),(.5,.8),(.6,1.0),(.7,1.2),(.8,1.5),(.6,9),(9,1.0),(.3,.5)]
            R=go([(k,10,20,r,p,1.,()) for k in K for r in(B0,BR) for p in P2])
            for k in K: print("과열 문턱",k,*(g(R[(k,10,20,r,p,1.,())]) for r in(B0,BR) for p in P2),sep="  ")
        if w=="nh":
            V=[(n,h) for n in(5,10,15,20) for h in(10,20,40)]
            R=go([(k,n,h,r,p,1.,()) for k in(None,(.6,1.)) for n,h in V for r in(B0,BR) for p in P2]);c=[0]*3
            for n,h in V:
                b=[R[(None,n,h,B0,p,1.,())] for p in P2];x=[R[((.6,1.),n,h,B0,p,1.,())] for p in P2];y=[R[(None,n,h,BR,p,1.,())] for p in P2];z=[R[((.6,1.),n,h,BR,p,1.,())] for p in P2]
                print(n,h,"지금",*map(g,b),"| 과열뺌",*map(g,x),"| 여유2%",*map(g,y),"| 둘다",*map(g,z))
                for i,q in enumerate((x,y,z)): c[i]+=sum(q[m][t]>b[m][t] for m in(0,1) for t in("cagr","calmar"))
            print("지금보다 나은 칸(48칸 중): 과열뺌, 여유, 둘다",c)
        if w=="drop":
            for k,r in((None,B0),((.6,1.),B0),(None,BR),((.6,1.),BR)):
                for p in P2:
                    f,l=PER[p];f0=at(f);l0=max(i for i,d in enumerate(D) if d<=l);s=score(k);names={}
                    for t in range(f0,l0):
                        for q in(1,2):
                            c=np.nonzero((M[t]==q)&~np.isnan(s[t]))[0]
                            for j in c[np.argsort(-s[t,c])][:10]: names[int(j)]=names.get(int(j),0)+1
                    cand=sorted(names,key=lambda j:-names[j]*0-np.nanmax(CF[f0:l0+1,j])/np.nanmin(CF[f0:l0+1,j]))[:60]
                    base=one((k,10,20,r,p,1.,()))[1]["cagr"];R=go([(k,10,20,r,p,1.,(j,)) for j in cand])
                    top=sorted(cand,key=lambda j:R[(k,10,20,r,p,1.,(j,))]["cagr"])[:3];z=one((k,10,20,r,p,1.,tuple(top)))[1];print(k,r,p,"그대로",round(base,1),"상위3 빼면",g(z),[CS[j] for j in top])
        if w=="info":
            s0,s1=score(None),score((.6,1.));n=0;days=0;ch={}
            for t in range(at("20200102"),len(D)):
                for q in(1,2):
                    c=np.nonzero((M[t]==q)&~np.isnan(s0[t]))[0];top=c[np.argsort(-s0[t,c])][:10];b=[j for j in top if np.isnan(s1[t,j])];n+=len(b);days+=1
                    for j in b: ch.setdefault(D[t][:4],[]).append((CF[min(t+20,len(D)-1),j]/CF[t,j]-1)*100)
                    
            print("하루 한 시장 10종목 중 평균",round(n/days,2),"빠짐");[print(y,len(v),"그 뒤 20일 평균",round(np.mean(v),1),"중앙",round(np.median(v),1)) for y,v in sorted(ch.items())]
