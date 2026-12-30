"""전체 시장(상장폐지 포함) 일별 자료 -> 날짜별 시총 상위 100(시장별) 후보와 수정주가."""
import pandas as pd, numpy as np, json, sys, re
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
C=["Date","Code","Name","Market","Close","Changes","ChangesRatio","Open","High","Low","Volume","Amount","Marcap","Stocks"]
def rd(y):
    d=pd.read_parquet(f"marcap/marcap-{y}.parquet",columns=C); d["Date"]=pd.to_datetime(d.Date).astype("datetime64[ns]"); return d
with ThreadPoolExecutor(5) as ex: d=pd.concat(ex.map(rd,range(2018,2027)),ignore_index=True)
d=d[d.Market.isin(["KOSPI","KOSDAQ","KOSDAQ GLOBAL"])].copy()
d.loc[d.Market=="KOSDAQ GLOBAL","Market"]="KOSDAQ"
d["Code"]=d.Code.astype(str).str.zfill(6)
print("rows",len(d),"dup",d.duplicated(["Date","Code"]).sum(),d.Date.max())
d=d.drop_duplicates(["Date","Code"]).sort_values(["Code","Date"])
d["ymd"]=d.Date.dt.strftime("%Y%m%d")
# 후보: 앱과 같이 6자리 숫자 코드(우선주 포함 여부는 앱과 같이 이름 규칙), 시장별 시총 100위
u=d[d.Code.str.fullmatch(r"\d{6}")]
u=u.sort_values(["ymd","Market","Marcap"],ascending=[True,True,False]).groupby(["ymd","Market"]).head(130)
u["rk"]=u.groupby(["ymd","Market"]).cumcount()+1
u[["ymd","Market","Code","Name","rk","Marcap"]].to_parquet("universe130.parquet")
# 앱은 거래대금 상위 30(시장별)에서 시총 100위 밖 종목도 후보에 넣는다
v=d[d.Code.str.fullmatch(r"\d{6}")].sort_values(["ymd","Market","Amount"],ascending=[True,True,False]).groupby(["ymd","Market"]).head(30)
v[["ymd","Market","Code","Name","Marcap","Amount"]].to_parquet("amount30.parquet")
codes=set(u.Code)|set(v.Code); s=d[d.Code.isin(codes)].copy()
# 수정계수: 기준가(=종가-전일대비)와 전일 종가의 비율
g=s.groupby("Code"); s["prev"]=g.Close.shift(1)
chg=np.where(s.Changes.isna(),0,s.Changes)
s["base"]=s.Close-chg
r=(s.base/s.prev)
s["adj"]=np.where(s.prev.isna()|(r-1).abs().lt(0.004)|~np.isfinite(r)|(r<=0),1.0,r)
print("adjust events",(s.adj!=1).sum())
print(s[s.adj!=1][["ymd","Code","Name","prev","base","Close","ChangesRatio","adj"]].query("ymd>'20250101'").to_string()[:6000])
s.to_parquet("series.parquet")
print("codes",len(codes),"dates",d.ymd.nunique())
