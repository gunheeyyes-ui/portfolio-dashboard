import {writeFileSync} from "node:fs";
const out={};
for(const m of ["KOSPI","KOSDAQ","KPI200"]){const map={};const one=async p=>{for(let t=0;t<3;t++){try{const r=await fetch(`https://m.stock.naver.com/api/index/${m}/price?pageSize=60&page=${p}`,{headers:{"user-agent":"Mozilla/5.0"}});if(r.ok){for(const x of await r.json())map[x.localTradedAt.replaceAll("-","")]=[+String(x.openPrice).replaceAll(",",""),+String(x.closePrice).replaceAll(",","")];return}}catch{}await new Promise(d=>setTimeout(d,500))}console.log("fail",m,p)};
for(let p=1;p<=32;p+=4)await Promise.all([p,p+1,p+2,p+3].map(one));out[m]=map;const k=Object.keys(map).sort();console.log(m,k.length,k[0],k.at(-1))}
writeFileSync("index.json",JSON.stringify(out));
