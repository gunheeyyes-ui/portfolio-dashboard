import {writeFileSync} from "node:fs";
const num=(s)=>+String(s).replaceAll(",","");const out={};
await Promise.all(["KOSPI","KOSDAQ"].map(async(m)=>{const map={};let done=false;
 const one=async(p)=>{for(let t=0;t<4;t++){try{const r=await fetch(`https://m.stock.naver.com/api/index/${m}/price?pageSize=60&page=${p}`,{headers:{"user-agent":"Mozilla/5.0"}});if(r.ok){const j=await r.json();if(!j.length)done=true;for(const x of j)map[x.localTradedAt.slice(0,10).replaceAll("-","")]=[num(x.openPrice),num(x.closePrice)];return}if(r.status<500&&r.status!==429){done=true;return}}catch{}await new Promise(d=>setTimeout(d,600))}console.log("fail",m,p)};
 for(let p=1;p<=200&&!done;p+=3)await Promise.all([p,p+1,p+2].map(one));
 out[m]=map;const k=Object.keys(map).sort();console.log(m,k.length,k[0],k.at(-1))}));
writeFileSync("index-long.json",JSON.stringify(out));
