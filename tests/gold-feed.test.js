import test from "node:test";
import assert from "node:assert/strict";
import {normalizeBars,normalizeQuote,mergeFeedBars,requestGoldFeed,streamTick,applyGoldTick,preserveStreamTail,openGoldStream} from "../assets/gold-feed.js";
const readGoldFeed=async(...args)=>{const req=requestGoldFeed(...args);return {bars:await req.bars,quote:await req.quote}};
const t=1795609800,stamp=v=>new Date(v*1000).toISOString();
const raw=(time,more={})=>({openTime:stamp(time),open:3500,high:3520,low:3490,close:3510,tickVolume:6,isOpen:false,...more});
test("provider OHLC sorts, rejects invalid extrema, and preserves gaps",()=>{
 const payload={symbol:"XAUUSD",interval:"1m",bars:[raw(t,{isOpen:true}),raw(t-60,{high:3455}),raw(t-180)]};
 const bars=normalizeBars(payload,1,t);
 assert.deepEqual(bars.map(v=>[v.time,v.forming,v.volume]),[[t-180,false,6],[t,true,6]]);
 assert.throws(()=>normalizeBars(payload,5,t));
 assert.equal(mergeFeedBars(bars,[{...bars.at(-1),close:3515}]).at(-1).close,3515);
});
test("quotes distinguish fresh, closed and stale",()=>{
 const q={symbol:"XAUUSD",mid:3511,lastQuoteAt:stamp(t),marketState:"open",stale:false};
 assert.equal(normalizeQuote(q,t).state,"updating");
 assert.equal(normalizeQuote(q,t+90).state,"stale");
 assert.equal(normalizeQuote({...q,marketState:"closed"},t).state,"closed");
 assert.equal(normalizeQuote({...q,mid:0},t),null);
});
test("uses public provider directly without credentials or export proxy",async(t)=>{
 const now=Math.floor(Date.now()/1000);
 const fetch=t.mock.method(globalThis,"fetch",async url=>Response.json(String(url).includes("/ohlc")?{symbol:"XAUUSD",interval:"1m",bars:[raw(now)]}:{symbol:"XAUUSD",mid:3500,lastQuoteAt:stamp(now),marketState:"open",stale:false}));
 const r=await readGoldFeed(1,{signal:new AbortController().signal,full:true});
 assert.equal(r.bars.length,1);assert.equal(r.quote.state,"updating");
 assert.ok(fetch.mock.calls.every(({arguments:[u,o]})=>String(u).startsWith("https://biquote.io/")&&o.credentials==="omit"));
});
test("empty or failed candles preserve a fresh quote",async(t)=>{
 const now=Math.floor(Date.now()/1000);
 let fail=false;
 t.mock.method(globalThis,"fetch",async url=>String(url).includes("/ohlc")?
 (fail?Response.json({}, {status:502}):Response.json({symbol:"XAUUSD",interval:"1m",bars:[]})):
 Response.json({symbol:"XAUUSD",mid:3505,lastQuoteAt:stamp(now),marketState:"open",stale:false}));
 for(fail of [false,true]){
  const r=await readGoldFeed(1,{signal:new AbortController().signal,full:true});
  assert.equal(r.bars,null);assert.equal(r.quote?.price,3505);assert.equal(r.quote?.state,"updating");
 }
});
test("same-time live ticks preserve forming extrema and reject off-bucket ticks",()=>{
 const start=Math.floor(t/60)*60;
 let bar={time:start,open:3500,high:3510,low:3490,close:3505,volume:10,forming:true};
 const a=streamTick({symbol:"XAUUSD",timestamp:stamp(start+40),mid:3550},start+40);
 assert.equal(a.price,3550);
 const first=applyGoldTick(bar,a,1);
 const second=applyGoldTick(first,{...a,price:3450},1);
 assert.deepEqual([second.high,second.low,second.close,second.volume],[3550,3450,3450,10]);
 assert.equal(applyGoldTick(second,{...a,time:start+60},1),second);
 assert.equal(streamTick({symbol:"XAUUSD",timestamp:stamp(start),mid:3500},start+90),null);
 const reconciled=preserveStreamTail([bar],[second],{...a,price:3450,receivedAt:105},100,1)[0];
 assert.deepEqual([reconciled.open,reconciled.high,reconciled.low,reconciled.close,reconciled.volume],[3500,3550,3450,3450,10]);
 assert.equal(preserveStreamTail([bar],[second],{...a,receivedAt:95},100,1)[0],bar);
 assert.equal(mergeFeedBars([{...bar,forming:false}],[bar])[0].forming,false);
});
test("SignalR uses public subscriptions and accepts only matching ticks and closes",()=>{
 const sent=[],events=[];let ws;
 class Socket{
  constructor(url){assert.equal(url,"wss://biquote.io/hubs/tick");ws=this;this.readyState=1}
  send(s){assert.equal(s.at(-1),"\x1e");sent.push(JSON.parse(s.slice(0,-1)))}
  close(){this.readyState=3;this.onclose?.()}
  receive(...m){this.onmessage({data:m.map(x=>JSON.stringify(x)+"\x1e").join("")})}
 }
 const stop=openGoldStream(1,{Socket,onTick:x=>events.push(x),onCandle:x=>events.push(x),onState:x=>events.push(x),onClose:()=>events.push("close")});
 try{
  ws.onopen();assert.deepEqual(sent[0],{protocol:"json",version:1});
  ws.receive({});
  assert.deepEqual(sent.slice(1).map(x=>[x.target,x.arguments]),[["Subscribe",[["XAUUSD"]]],["SubscribeCandles",[["XAUUSD"],"1m"]]]);
  const now=Math.floor(Date.now()/1000),tick={symbol:"XAUUSD",timestamp:stamp(now),mid:3498};
  const message=(target,value)=>({type:1,target,arguments:[value]});
  ws.receive(message("ReceiveTick",{...tick,symbol:"EURUSD"}),message("ReceiveTick",tick),
    message("ReceiveCandle",{...raw(now-60),symbol:"XAUUSD",interval:"15m"}),
    message("ReceiveCandle",{...raw(now-60),symbol:"XAUUSD",interval:"1m"}),
    message("ReceiveSubscriptionState",[{symbol:"XAUUSD",state:"closed"}]));
  assert.equal(events.length,3);
  assert.equal(events[0].price,3498);assert.equal(events[1].forming,false);assert.equal(events[2],"closed");
 }finally{stop()}
 assert.ok(!events.includes("close"));
});
