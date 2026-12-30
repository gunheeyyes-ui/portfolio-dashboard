"""평균선 아래면 쉬는 규칙을, 규칙을 정할 때 보지 않은 옛 지수로 시험한다. final.json에 "index"를 더한다.
화면의 규칙 그대로: 아래로 마감하면 다음 날 아침에 팔고, 다시 위로 올라와도 10거래일마다 오는 날에만 산다.
그 날을 하루씩 옮긴 10번을 계산해 수익은 평균, 가장 크게 빠진 폭은 가장 나쁜 것을 적는다.
index-long.json은 research/strategy-review/idx.mjs가 받는다."""
import json
import numpy as np
W=242; H=10; BUY,SELL=0.00115,0.00315
LONG=json.load(open("index-long.json"))
def series(market):
    X=LONG[market]; K=sorted(X)
    O=np.array([X[d][0] for d in K],float); C=np.array([X[d][1] for d in K],float); O=np.where(O>0,O,np.r_[C[0],C[:-1]])
    S=np.cumsum(np.r_[0,C]); M=np.full(len(C),np.nan); M[119:]=(S[120:]-S[:-120])/120
    return K,O,C,np.where(np.isnan(M),True,C>M)
def curve(O,C,ON,i0,i1,offset):
    """offset이 None이면 들고만 있는다."""
    e=[1.0]; held=True
    for i in range(i0+1,i1):
        on=offset is None or bool(ON[i-1]); want=on and (held or offset is None or (i-1-i0-offset)%H==0); v=e[-1]
        if held and want: v*=C[i]/C[i-1]
        elif held: v*=O[i]/C[i-1]*(1-SELL)
        elif want: v*=C[i]/O[i]*(1-BUY)
        e.append(v); held=want
    return np.array(e)
def said(E):
    yearly=[(e[-1]**(W/len(e))-1)*100 for e in E]; worst=[(e/np.maximum.accumulate(e)-1).min()*100 for e in E]
    return dict(yearly=round(float(np.mean(yearly)),1),worst=round(float(min(worst)),1),times=round(float(np.mean([e[-1] for e in E])),3))
out=[]
for market,spans in(("KOSPI",((1990,1999),(2000,2009),(2010,2019),(2020,2026))),("KOSDAQ",((2000,2009),(2010,2019),(2020,2026)))):
    K,O,C,ON=series(market)
    for a,b in spans:
        i=[k for k,d in enumerate(K) if a<=int(d[:4])<=b]; go=lambda o:curve(O,C,ON,i[0],i[-1]+1,o)
        out.append({"market":market,"from":a,"to":b,"hold":said([go(None)]),"rest":said([go(o) for o in range(H)])}); print(out[-1])
F=json.load(open("final.json")); F["index"]=out; json.dump(F,open("final.json","w"),ensure_ascii=False)
