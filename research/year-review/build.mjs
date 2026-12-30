// 하루하루 앱의 실제 모듈로 후보를 다시 뽑는다. 그날까지의 자료만 넣는다.
import {readFileSync,writeFileSync,existsSync} from "node:fs";
const R=new URL("../../",import.meta.url).href;
const {classifyHolding,buildIndicators}=await import(R+"signals.js");
const {calcScoutBase,enrichScoutScores,buildCombinedDecision,compareReboundCandidate}=await import(R+"server/scout.mjs");
const {calcLeaderBase,enrichLeaderScores}=await import(R+"leader.js");
const {buildStrategyConfirmation}=await import(R+"strategy-confirmation.js");
const {buildRelativeStrength20}=await import(R+"relative-strength.js");
const {buildFeatureRows,buildSelections}=await import(R+"strategy-oos-tracker.js");
const {rankMarketRowsV2}=await import(R+"public/rebound-ranking-v2.js");
const {enabledStrategies,BASE_STRATEGY_REGISTRY}=await import(R+"strategy-oos-registry.js");
const {strategyMatchesFeature}=await import(R+"public/strategy-consensus.js");
const {freezeBaseConsensus,evaluateBaseConsensus}=await import(R+"public/strategy-consensus.js");
const y=process.argv[2],from=process.argv[3]||"0",to=process.argv[4]||"99999999",tag=process.argv[5]||y;
const inp=JSON.parse(readFileSync(`in-${y}.json`,"utf8"));
const ff=JSON.parse(readFileSync(new URL("free-float.example.json",R),"utf8"));
const S=new Map();
for(const [c,rows] of Object.entries(inp.series)){
  const idx=new Map(rows.map((r,i)=>[r[0],i]));
  const fl=existsSync(`flow/${c}.json`)?new Map(JSON.parse(readFileSync(`flow/${c}.json`,"utf8"))):null;
  let fs=0,is=0;const st=rows.map(r=>{const q=fl?.get(r[0]);if(!q)return null;const f=q[0]*r[8],n=q[1]*r[8];fs=f>0?fs+1:0;is=n>0?is+1:0;return[f,n,fs,is]});
  S.set(c,{rows,idx,st,hist:rows.map(r=>({date:r[0],open:r[1]||r[4],high:r[2]||r[4],low:r[3]||r[4],close:r[4],volume:r[5]}))});
}
const days=new Map();for(const [d,m,c,n,k,rt] of inp.universe){if(d<from||d>to)continue;if(!days.has(d))days.set(d,[]);days.get(d).push({market:m,code:c,name:n,rank:k,rankType:rt})}
const out=fsOut();function fsOut(){return[]}
const strategies=enabledStrategies(),baseIds=new Set(BASE_STRATEGY_REGISTRY.map(s=>s.id));let samples=[];
for(const d of [...days.keys()].sort()){
  const rows=[];
  for(const c of days.get(d)){const s=S.get(c.code),i=s?.idx.get(d);if(i===undefined||i<25)continue;
    const r=s.rows[i],p=s.rows[i-1],k=r[4]/r[8]||1; // 수정배율
    const st=s.st[i];const five=s.st.slice(i-4,i+1);
    const h=s.hist.slice(Math.max(0,i-494),i+1),h100=s.hist.slice(Math.max(0,i-99),i+1);
    const quote={price:r[4],prevClose:p[4],changeRate:(r[4]/p[4]-1)*100,open:r[1]||null,high:r[2]||null,low:r[3]||null,volume:r[5],tradingValue:r[6],marketCap:r[7]};
    // vwap = 거래대금/거래량: 거래량을 수정배율로 나눠 두어 가격과 단위가 맞는다
    quote.volume=r[5];
    const inv=st?{foreignNetAmount:st[0],instNetAmount:st[1],foreignStreak:st[2],instStreak:st[3],available:true,foreignNetAmount5d:five.every(Boolean)?five.reduce((a,x)=>a+x[0],0):0,instNetAmount5d:five.every(Boolean)?five.reduce((a,x)=>a+x[1],0):0}:{};
    const ind={...buildIndicators(h100),synthetic:false};
    const c3=i>=3?(r[4]/s.rows[i-3][4]-1)*100:0;
    const a=classifyHolding({name:c.name,code:c.code,qty:0,avgPrice:r[4],fallbackPrice:r[4],freeFloatRate:null,price:r[4],changeRate3d:c3,quote,investor:inv,program:null,execution:null,judal:null,indicators:ind,live:true},1,{mode:"중립"});
    rows.push({...c,price:r[4],quote,live:true,changeRate:quote.changeRate,changeRate3d:c3,tradingValue:r[6],marketCap:r[7],indicators:ind,supply:a.supply,investor:inv,nakju:a.nakju,strategy:a.strategy,_s:calcScoutBase(c,h,quote),_l:calcLeaderBase(c,h,quote),flow:Boolean(st)});
  }
  const lead=new Map(enrichLeaderScores(rows.map(r=>r._l)).map(l=>[l.code,l]));
  const avg=v=>{v=v.filter(Number.isFinite);return v.length?v.reduce((a,b)=>a+b,0)/v.length:null};
  const pay={marketDataAsOf:`${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6)}`,rows:{}};
  const rs=buildRelativeStrength20(rows.filter(r=>r.rankType==="시총").map(r=>({code:r.code,market:r.market,ret20:r._s.ret20})));
  for(const m of ["KOSPI","KOSDAQ"]){
    const g=rows.filter(r=>r.market===m),cap=g.filter(r=>r.rankType==="시총"),ms={avgRet5:avg(cap.map(r=>r._s.ret5)),avgRet20:avg(cap.map(r=>r._s.ret20)),avgDist120:avg(cap.map(r=>r._s.dist120))};
    for(const r of g){const sc=enrichScoutScores(r._s,ms);r.scout={...sc,rs20:rs.get(r.code)??null};r.combined=buildCombinedDecision(r,sc);r.leader=lead.get(r.code)??null;r.confirmation=buildStrategyConfirmation(r)}
    g.filter(r=>r.scout).sort(compareReboundCandidate).forEach((r,i)=>r.scout.reboundRank=i+1);
    g.filter(r=>r.combined.rankable).sort((a,b)=>b.combined.tier-a.combined.tier||b.combined.score-a.combined.score||b.combined.mainScore-a.combined.mainScore||(a.scout.reboundRank??999)-(b.scout.reboundRank??999)).forEach((r,i)=>r.combined.rank=i+1);
    g.filter(r=>Number.isFinite(r.leader?.score)).sort((a,b)=>b.leader.score-a.leader.score||b.leader.relativeStrengthScore-a.leader.relativeStrengthScore||b.leader.trendScore-a.leader.trendScore).forEach((r,i)=>r.leader.rank=i+1);
    pay.rows[m]=g;
  }
  const built=buildFeatureRows(pay),list=[...built.byMarket.KOSPI,...built.byMarket.KOSDAQ];
  if(!samples.length)samples.push(list[0]);
  const byS={};
  for(const x of buildSelections(built,{signalDate:pay.marketDataAsOf,recordedAt:null}))for(const m of x.members)(byS[x.strategyId]??=[]).push([x.market==="KOSPI"?0:1,m.code,m.rank??0]);
  // 따라가는 목록: 거래대금으로 들어온 종목을 뺀 시총 100위 안에서 주도 순위 상위 10
  const capCodes=new Set(rows.filter(r=>r.rankType==="시총").map(r=>r.code));byS.FOLLOW=[];
  ["KOSPI","KOSDAQ"].forEach((m,k)=>pay.rows[m].filter(r=>r.leader?.rank&&capCodes.has(r.code)).sort((x,y)=>x.leader.rank-y.leader.rank).slice(0,10).forEach((r,i)=>byS.FOLLOW.push([k,r.code,i+1])));
  const five=new Set((byS.CONSENSUS_5S_3A??[]).map(x=>x[1]));
  byS.HOME_CORE_CAP=(byS.LEADER_TOP10??[]).filter(x=>five.has(x[1])&&capCodes.has(x[1]));
  out.push([d,byS,list.map(f=>[f.market==="KOSPI"?0:1,f.code,f.leaderScore,f.rs20,f.rankingV2Rank,f.rankingV2Tier,f.scoutRank,f.combinedScore,f.combinedRank,f.riskScore,f.stabilizeScore,f.liquidityScore,f.drawdownPct,f.mtt?1:0,f.cafe?1:0,f.reboundStatus])]);
}
writeFileSync(`sel-${tag}.json`,JSON.stringify(out));
console.log(tag,"days",out.length,JSON.stringify(samples[0]).slice(0,900));
