"""평균선 아래면 쉬는 규칙을, 규칙을 정할 때 보지 않은 옛 코스피로 시험한다. final.json에 "index"를 더한다.
index-long.json은 research/strategy-review/idx.mjs가 받는다."""
import json,sys
import numpy as np
W=242; BUY,SELL=0.00115,0.00315
X=json.load(open("index-long.json"))["KOSPI"]; K=sorted(X)
O=np.array([X[d][0] for d in K],float); C=np.array([X[d][1] for d in K],float); O=np.where(O>0,O,np.r_[C[0],C[:-1]])
S=np.cumsum(np.r_[0,C]); M=np.full(len(C),np.nan); M[119:]=(S[120:]-S[:-120])/120
ON=np.where(np.isnan(M),True,C>M)
def curve(i0,i1,rest):
    e=[1.0]; held=True
    for i in range(i0+1,i1):
        want=bool(ON[i-1]) if rest else True; v=e[-1]
        if held and want: v*=C[i]/C[i-1]
        elif held: v*=O[i]/C[i-1]*(1-SELL)
        elif want: v*=C[i]/O[i]*(1-BUY)
        e.append(v); held=want
    return np.array(e)
def both(e): return [round(float((e[-1]**(W/len(e))-1)*100),1),round(float((e/np.maximum.accumulate(e)-1).min()*100),1)]
out=[]
for a,b in((1990,1999),(2000,2009),(2010,2019),(2020,2026)):
    i=[k for k,d in enumerate(K) if a<=int(d[:4])<=b]; out.append([a,b,*both(curve(i[0],i[-1]+1,False)),*both(curve(i[0],i[-1]+1,True))])
print(out); F=json.load(open("final.json")); F["index"]=out; json.dump(F,open("final.json","w"),ensure_ascii=False)
