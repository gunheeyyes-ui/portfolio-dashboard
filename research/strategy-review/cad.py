from conf import *
K=(.6,1.)
if __name__=="__main__":
    HS=(5,10,15,20,25,30)
    J=[(K,10,h,B0,p,c,()) for h in HS for c in(1.,2.,3.) for p in P2]+[(K,n,h,B0,p,2.,()) for n in(5,15,20) for h in(10,20) for p in P2]
    with ProcessPoolExecutor(12) as ex: R=dict(ex.map(one,J,chunksize=2))
    g=lambda x:f"{x['cagr']:5.1f}/{x['calmar']:4.2f}"
    for h in HS: print(f"{h:2d}일",*(f"비용{int(c)}배 "+" ".join(g(R[(K,10,h,B0,p,c,())]) for p in P2)+" |" for c in(1.,2.,3.)),"최악1년",*(round(R[(K,10,h,B0,p,1.,())]["worst"],1) for p in P2),"1년이익",*(round(R[(K,10,h,B0,p,1.,())]["win"]) for p in P2),"시작별",*(f"{R[(K,10,h,B0,p,1.,())]['lo']:.0f}~{R[(K,10,h,B0,p,1.,())]['hi']:.0f}" for p in P2))
    for n in(5,15,20): print(n,"종목 비용2배",*(f"{h}일 "+" ".join(g(R[(K,n,h,B0,p,2.,())]) for p in P2) for h in(10,20)))
