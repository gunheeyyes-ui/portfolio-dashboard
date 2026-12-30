"""앱의 전략 전부: 날마다 고른 목록 그대로, 최대 10종목씩, 10거래일마다."""
import re
from grid import *
F=[json.load(open(f"../sel-{y}.json")) for y in range(2020,2027)]
IDS=sorted({k for y in F for d in y for k in d[1]})
A={}
for i in IDS: A[i]=np.full(M.shape,np.nan,np.float32)
for y in F:
    for d,b,_ in y:
        t=DI[d]
        for k,v in b.items():
            for n,x in enumerate(v): A[k][t,CI[x[1]]]=-(x[2] or n)
F=None
def j2(a):
    i,p,r=a;f,l=PER[p];f=at(f);l=max(k for k,d in enumerate(D) if d<=l);return a,stats([simulate(lambda t:(A[i] if i!="_전체" else S["전체"])[t],"each",10 if i!="_전체" else 100,10,r,f+q,l)[0] for q in(0,2,5,7)])
if __name__=="__main__":
    with ProcessPoolExecutor(5) as ex: R=dict(ex.map(j2,[(i,p,r) for i in IDS+["_전체"] for p in("고름b","시험") for r in(None,(120,0,"d"))],chunksize=6))
    json.dump([[*a,s] for a,s in R.items()],open("app.json","w"),ensure_ascii=False)
    b=[R[("_전체",p,None)]["cagr"] for p in("고름b","시험")];print("전체 똑같이",[round(x,1) for x in b])
    for i in sorted(IDS,key=lambda i:-R[(i,"고름b",None)]["cagr"]-R[(i,"시험",None)]["cagr"]):
        c=[R[(i,p,None)]["cagr"] for p in("고름b","시험")];q=[R[(i,p,(120,0,"d"))]["cagr"] for p in("고름b","시험")]
        print(f"{i:44s} {c[0]:6.1f} {c[1]:6.1f} | 쉬기 {q[0]:6.1f} {q[1]:6.1f}  {'둘다 못함' if c[0]<b[0] and c[1]<b[1] else '둘다 나음' if c[0]>b[0] and c[1]>b[1] else ''}")
