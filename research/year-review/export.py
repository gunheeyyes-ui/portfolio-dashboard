import pandas as pd,numpy as np,json
from concurrent.futures import ProcessPoolExecutor
def run(y):
    u=pd.read_parquet("u100.parquet"); u=u[u.ymd.str[:4]==str(y)]
    s=pd.read_parquet("series.parquet",columns=["ymd","Code","Close","Open","High","Low","Volume","Amount","Marcap","adj"])
    s=s[s.Code.isin(set(u.Code))&(s.ymd>=f"{y-3}0901")&(s.ymd<=f"{y}1231")]
    out={}
    for c,g in s.groupby("Code"):
        g=g.sort_values("ymd"); a=g.adj.to_numpy(); 
        # 뒤에서 앞으로 누적: 그날 이전 가격에 이후 모든 조정계수를 곱한다
        f=np.ones(len(a)); f[:-1]=np.cumprod(a[::-1])[::-1][1:]
        out[c]=[[d,round(o*k,4),round(h*k,4),round(l*k,4),round(cl*k,4),v/k,amt,mc,cl,o,v,l] for d,o,h,l,cl,v,amt,mc,k in zip(g.ymd,g.Open,g.High,g.Low,g.Close,g.Volume.fillna(0),g.Amount.fillna(0),g.Marcap,f)]
    json.dump({"universe":u[["ymd","Market","Code","Name","rk","rankType"]].values.tolist(),"series":out},open(f"in-{y}.json","w"),ensure_ascii=False)
    return y,len(out)
if __name__=="__main__":
    with ProcessPoolExecutor(4) as ex:
        for r in ex.map(run,range(2020,2027)): print(r)
