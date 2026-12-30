import json,sys,itertools,time
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from eng import *
S={k.replace("_over_","/"):v for k,v in np.load("scores.npz").items()}
# 앱의 주도 순위(시총 100위 안). 2020년부터.
def lead():
    a=np.full(M.shape,np.nan,np.float32)
    for y in range(2020,2027):
        for d,b,l in json.load(open(f"../sel-{y}.json")):
            t=DI[d]
            for x in l:
                j=CI[x[1]]
                if x[2] is not None and M[t,j]>0: a[t,j]=x[2]/1000-100
            for x in b.get("FOLLOW",[]): a[t,CI[x[1]]]=-x[2]
    return a
S["주도"]=lead(); S["전체"]=np.where(M>0,0,np.nan).astype(np.float32)
PER={"고름":("20190102","20221229"),"고름b":("20200102","20221229"),"시험":("20230102","20261228")}
RULES=[None,(60,0,"d"),(100,0,"d"),(120,0,"d"),(150,0,"d"),(200,0,"d"),(120,.02,"d"),(200,0,"m")]
def job(a):
    name,uni,n,h,rule,per,cost=a; f,l=PER[per]; f=at(f);l=max(i for i,d in enumerate(D) if d<=l); s=S[name]
    return a,stats([simulate(lambda t:s[t],uni,n,h,rule,f+p,l,cost)[0] for p in range(0,h,h//5)])
if __name__=="__main__":
    if sys.argv[1]=="check":
        f=at("20200102"); s=S["주도"]
        for r in((120,0,"d"),None):
            t=time.time();E=[simulate(lambda t:s[t],"each",10,20,r,f+p,len(D)-1)[0] for p in range(0,20,2)];print(r,{k:round(v,1) for k,v in stats(E).items()},round((time.time()-t)/10,2),"초/회")
    else:
        J=[(s,u,100 if s=="전체" else n,h,r,p,1.0) for s in S for u in("each","kospi","all") for n in((10,) if s=="전체" else (10,20)) for h in(20,40,60) for r in RULES for p in PER if not(s=="주도" and p=="고름")]
        k=int(sys.argv[2]);J=J[k::3]; t=time.time()
        with ProcessPoolExecutor(12) as ex: R=list(ex.map(job,J,chunksize=4))
        json.dump(R,open(f"grid-{k}.json","w"),ensure_ascii=False);print(k,len(J),round(time.time()-t),"초")
