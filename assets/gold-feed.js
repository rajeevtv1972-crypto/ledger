// Fetch directly from the publisher. Ledger displays this feed but does not expose or export its raw API data.
export const root="https://biquote.io";
export const periodByMinutes=Object.freeze({1:"1m",5:"5m",15:"15m",30:"30m",60:"1h",240:"4h",1440:"1d"});
export const maxBars=500;
export function normalizeBars(payload,interval,now=Math.floor(Date.now()/1000)){
 if(!Object.hasOwn(periodByMinutes,interval)||payload?.symbol!=="XAUUSD"||payload.interval!==periodByMinutes[interval]||!Array.isArray(payload.bars)||payload.bars.length>maxBars+1)throw Error("Unexpected Gold candle response");
 const seen=new Map();
 for(const a of payload.bars){
  const time=Date.parse(a?.openTime)/1000,{open,high,low,close}=a||{};
  if(!Number.isSafeInteger(time)||time<=0||time>now+30||![open,high,low,close].every(x=>Number.isFinite(x)&&x>0)||high<Math.max(open,close)||low>Math.min(open,close))continue;
  const volume=Number.isSafeInteger(a.tickVolume)&&a.tickVolume>=0?a.tickVolume:0;
  seen.set(time,{time,open,high,low,close,volume,forming:a.isOpen===true});
 }
 if(!seen.size)throw Error("No valid Gold candles");
 return [...seen.values()].sort((a,b)=>a.time-b.time);
}
export function normalizeQuote(p,now=Math.floor(Date.now()/1000)){
 const time=Date.parse(p?.lastQuoteAt||p?.timestamp)/1000;
 if(p?.symbol!=="XAUUSD"||!Number.isSafeInteger(time)||time<=0||time>now+30||!Number.isFinite(p.mid)||p.mid<=0)return null;
 const fresh=p.marketState==="open"&&p.stale===false&&now-time<90;
 return {time,price:p.mid,state:fresh?"updating":p.marketState==="closed"?"closed":"stale"};
}
export function mergeFeedBars(previous,incoming){
 const rows=new Map(previous.map(b=>[b.time,b]));
 for(const b of incoming)if(!b.forming||rows.get(b.time)?.forming!==false)rows.set(b.time,b);
 return [...rows.values()].sort((a,b)=>a.time-b.time).slice(-maxBars);
}
// Separate the two time budgets so a slow quote never blocks the candle renderer.
export function requestGoldFeed(minutes,{signal,full,barsTimeout=8500,quoteTimeout=8500}){
 const interval=periodByMinutes[minutes];if(!interval)throw Error("Unsupported Gold timeframe");
 const get=async(url,timeout)=>{
  const requestSignal=AbortSignal.any([signal,AbortSignal.timeout(timeout)]);
  const r=await fetch(root+url,{signal:requestSignal,credentials:"omit",cache:"no-cache",referrerPolicy:"no-referrer"});
  if(!r.ok)throw Error("Gold provider unavailable");
  return r.json();
 };
 return {
  bars:get("/api/XAUUSD/ohlc?"+new URLSearchParams({interval,limit:full?String(maxBars):"12"}),barsTimeout)
   .then(p=>normalizeBars(p,minutes)).catch(()=>null),
  quote:get("/api/XAUUSD",quoteTimeout).then(p=>normalizeQuote(p)).catch(()=>null)
 };
}

export function streamTick(p,now=Math.floor(Date.now()/1000)){
 const time=Date.parse(p?.timestamp)/1000,price=p?.mid;
 if(p?.symbol!=="XAUUSD"||!Number.isFinite(time)||time<=0||time>now+15||now-time>=90||!Number.isFinite(price)||price<=0)return null;
 return {time,price,state:"updating"};
}

// Update the current provider-aligned bucket only. A missing interval is not
// filled from a quote: REST or a provider close event must supply that history.
export function applyGoldTick(bar,tick,minutes){
 const width=minutes*60;
 if(!bar||!Object.hasOwn(periodByMinutes,minutes)||!tick||tick.time<bar.time||tick.time>=bar.time+width||!bar.forming)return bar;
 return {...bar,high:Math.max(bar.high,tick.price),low:Math.min(bar.low,tick.price),close:tick.price};
}

export function preserveStreamTail(bars,previous,tick,requestStartedAt,minutes){
 const old=previous.at(-1),bar=bars.at(-1);
 if(!old?.forming||!bar?.forming||old.time!==bar.time||!tick||tick.receivedAt<requestStartedAt||tick.time<bar.time||tick.time>=bar.time+minutes*60)return bars;
 // REST owns the open and volume; keep extrema and the last tick painted
 // while this request was in flight so its response cannot jump backward.
 return [...bars.slice(0,-1),{...bar,high:Math.max(bar.high,old.high,tick.price),low:Math.min(bar.low,old.low,tick.price),close:tick.price}];
}

// Minimal SignalR JSON-over-WebSocket transport for the public Gold stream.
// The provider accepts direct WebSocket transport; use REST if this fails.
export function openGoldStream(minutes,{onTick,onCandle,onState,onClose,Socket=globalThis.WebSocket}){
 const interval=periodByMinutes[minutes];if(!interval||!Socket)throw Error("Gold stream unavailable");
 const ws=new Socket(root.replace(/^https:/,"wss:")+"/hubs/tick");
 const rs="\x1e"; let ready=false,stopped=false,dead=false,handshakeTimer,ping,watch,last=Date.now();
 const send=x=>ws.send(JSON.stringify(x)+rs);
 const cleanup=()=>{clearTimeout(handshakeTimer);clearInterval(ping);clearInterval(watch)};
 const finish=()=>{if(dead)return;dead=true;cleanup();if(ws.readyState<2)try{ws.close()}catch{}if(!stopped)onClose?.()};
 handshakeTimer=setTimeout(finish,8500);
 ws.onopen=()=>{if(!dead)send({protocol:"json",version:1})};
 ws.onmessage=e=>{
  if(dead||typeof e.data!=="string"||e.data.length>262144)return;
  last=Date.now();
  for(const part of e.data.split(rs)){
   if(!part)continue;
   let m;try{m=JSON.parse(part)}catch{finish();return}
   if(!m||typeof m!=="object"){finish();return}
   if(!ready){
    if(m.error||m.type!==undefined){finish();return}
    ready=true;clearTimeout(handshakeTimer);
    send({type:1,invocationId:"1",target:"Subscribe",arguments:[["XAUUSD"]]});
    send({type:1,invocationId:"2",target:"SubscribeCandles",arguments:[["XAUUSD"],interval]});
    ping=setInterval(()=>{if(!dead&&ws.readyState===1)send({type:6})},15000);
    watch=setInterval(()=>{if(Date.now()-last>40000)finish()},5000);
    continue;
   }
   if(m.type===7||(m.type===3&&m.invocationId==="1"&&m.error)){finish();return}
   if(m.type!==1||!Array.isArray(m.arguments))continue;
   const first=m.arguments[0];
   if(m.target==="ReceiveTick"){
    const tick=streamTick(first);if(tick)onTick?.(tick);
   }else if(m.target==="ReceiveCandle"&&first?.symbol==="XAUUSD"&&first.interval===interval){
    let candle;try{candle=normalizeBars({symbol:"XAUUSD",interval,bars:[{...first,isOpen:false}]},minutes)[0]}catch{}
    if(candle)onCandle?.(candle);
   }else if(m.target==="ReceiveSubscriptionState"&&Array.isArray(first)){
    const state=first.find(x=>x?.symbol==="XAUUSD")?.state;
    if(state==="open"||state==="closed")onState?.(state);
   }
  }
 };
 ws.onerror=ws.onclose=finish;
 return ()=>{stopped=true;finish()};
}
