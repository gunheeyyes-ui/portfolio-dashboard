import pandas as pd,json,re
u=pd.read_parquet("universe130.parquet")
ex=["KODEX","TIGER","ACE","SOL","KBSTAR","HANARO","RISE","PLUS","TIMEFOLIO","ETF","ETN","인버스","레버리지","선물","스팩","SPAC"]
v=pd.read_parquet("amount30.parquet")
def excluded(nm): return nm.str.upper().str.replace(r"\s","",regex=True).apply(lambda s:any(k in s for k in ex))|nm.str.strip().str.contains(r"우(?:B|C)?$",regex=True)
nm=u.Name.astype(str); bad=excluded(nm)
print("excluded",sorted(set(nm[bad]))[:60])
u=u[~bad].sort_values(["ymd","Market","rk"]).groupby(["ymd","Market"]).head(100).copy()
u["rk"]=u.groupby(["ymd","Market"]).cumcount()+1
assert (u.groupby(["ymd","Market"]).size()==100).all()
u["rankType"]="시총"
v=v[~excluded(v.Name.astype(str))]; inside=set(zip(u.ymd,u.Code)); v=v[[k not in inside for k in zip(v.ymd,v.Code)]].copy()
v["rk"]=v.groupby(["ymd","Market"]).cumcount()+1; v["rankType"]="거래"
print("거래대금 종목 하루 평균",v.groupby("Market").size()/u.ymd.nunique())
u=pd.concat([u,v[["ymd","Market","Code","Name","rk","Marcap","rankType"]]],ignore_index=True).sort_values(["ymd","Market","rankType","rk"])
u.to_parquet("u100.parquet")
c=sorted(set(u[u.ymd>="20241201"].Code)); json.dump(c,open("flow-codes.json","w")); print(len(c),u.Code.nunique())
