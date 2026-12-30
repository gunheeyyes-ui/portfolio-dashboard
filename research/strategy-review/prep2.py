import pandas as pd,numpy as np,json
S=pd.read_parquet("../series.parquet",columns=["ymd","Code","Open","High","Low","Close","Volume","Amount","adj"])
D=sorted(S.ymd.unique());CS=sorted(S.Code.unique());di={d:i for i,d in enumerate(D)};ci={c:i for i,c in enumerate(CS)}
n=(len(D),len(CS));r=S.ymd.map(di).to_numpy();j=S.Code.map(ci).to_numpy()
def P(col,dt=np.float64):
    a=np.full(n,np.nan,dt);a[r,j]=S[col].to_numpy();return a
Cl,Op,Hi,Lo,Vo=[P(c) for c in("Close","Open","High","Low","Volume")];A=P("adj");A[np.isnan(A)]=1
f=np.ones(n);f[:-1]=np.cumprod(A[::-1],0)[::-1][1:]          # 뒤에 생긴 권리락을 앞 시세에 곱한다
C=Cl*f;O=Op*f;H=Hi*f;tr=(np.nan_to_num(Vo)>0)&(np.nan_to_num(Op)>0);prev=np.vstack([np.full((1,n[1]),np.nan),pd.DataFrame(C).ffill().to_numpy()[:-1]])
lim=tr&(Hi==Lo)&(O/prev>1.285)
CF=pd.DataFrame(C).ffill().to_numpy();last=np.array([np.max(np.nonzero(~np.isnan(C[:,k]))[0]) for k in range(n[1])])
R=C/prev-1;R[~np.isfinite(R)]=0
U=pd.read_parquet("../u100.parquet");U=U[(U.rankType=="시총")&(U.rk<=100)]
M=np.zeros(n,np.int8);K=np.full(n,999,np.int16);ur=U.ymd.map(di).to_numpy();uj=U.Code.map(ci).to_numpy()
M[ur,uj]=np.where(U.Market=="KOSPI",1,2);K[ur,uj]=U.rk
ix=json.load(open("index-long.json"));I={}
for m,q in(("KOSPI",1),("KOSDAQ",2)):
    k=sorted(ix[m]);c=np.array([ix[m][d][1] for d in k],float);pos={d:i for i,d in enumerate(k)};I[f"ic{q}"]=np.array([c[pos[d]] if d in pos else np.nan for d in D]);I[f"io{q}"]=np.array([ix[m][d][0] if d in pos else np.nan for d in D],float)
    for w in(60,100,120,150,200):
        s=np.cumsum(np.r_[0,c]);a=np.full(len(c),np.nan);a[w-1:]=(s[w:]-s[:-w])/w;I[f"g{q}_{w}"]=np.array([c[pos[d]]/a[pos[d]]-1 if d in pos else np.nan for d in D])
np.savez("panel.npz",O=O,CF=CF,tr=tr,lim=lim,last=last,R=R.astype(np.float32),H=H,M=M,K=K,D=np.array(D),CS=np.array(CS),**I)
print(n,D[0],D[-1],"날마다 대상",(M>0).sum(1).min(),(M>0).sum(1).max(),"지수 빈 날",np.isnan(I["ic1"]).sum(),np.isnan(I["ic2"]).sum())
