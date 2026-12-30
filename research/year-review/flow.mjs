// 네이버 일별 외국인·기관 순매수(수량). 동시 6개로만 받고, 이미 받은 종목은 건너뛴다.
import {readFileSync,writeFileSync,existsSync,mkdirSync} from "node:fs";
const codes=JSON.parse(readFileSync("flow-codes.json","utf8"));const from="20241101";
mkdirSync("flow",{recursive:true});let i=0,ok=0,bad=[];
const num=v=>Number(String(v??"0").replace(/[,+]/g,""))||0;
async function one(code){const f=`flow/${code}.json`;if(existsSync(f)){ok++;return}
  let end="20261231",out=new Map();
  for(let p=0;p<14;p++){let rows=null;
    for(let t=0;t<3&&!rows;t++){try{const r=await fetch(`https://m.stock.naver.com/api/stock/${code}/trend?pageSize=60&bizdate=${end}`,{headers:{"user-agent":"Mozilla/5.0"},signal:AbortSignal.timeout(10000)});if(r.ok)rows=await r.json();else if(r.status===404||r.status===409)rows=[];else await new Promise(d=>setTimeout(d,800))}catch{await new Promise(d=>setTimeout(d,800))}}
    if(!rows)throw Error("fetch");
    if(!Array.isArray(rows)||!rows.length)break;
    for(const x of rows)out.set(x.bizdate,[num(x.foreignerPureBuyQuant),num(x.organPureBuyQuant)]);
    const last=rows.at(-1).bizdate;if(last<=from||rows.length<2)break;
    const d=new Date(`${last.slice(0,4)}-${last.slice(4,6)}-${last.slice(6)}T00:00:00Z`);d.setUTCDate(d.getUTCDate());const nx=d.toISOString().slice(0,10).replaceAll("-","");if(nx===end)break;end=nx;}
  writeFileSync(f,JSON.stringify([...out].sort()));ok++}
await Promise.all(Array.from({length:8},async()=>{while(i<codes.length){const c=codes[i++];try{await one(c)}catch(e){bad.push(c)}}}));
console.log("ok",ok,"bad",bad.length,bad.join(","));
