"""Gold live stream, slow REST reconciliation, timeframe change, and reconnect on mobile."""
import json
import os
from pathlib import Path
from datetime import datetime, timezone
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import expect, sync_playwright

home = Path(__file__).resolve().parents[1]
prod = os.getenv("LEDGER_TEST_URL")
host = "https://ledger-fixture.example"
RS = "\x1e"
now = 1796014857
minute = now // 60 * 60
sockets, subscribed, snapshots, held = [], [], [], []

def iso(t):
    return datetime.fromtimestamp(t,timezone.utc).isoformat()

def raw(t,close=3500,forming=False):
    return dict(openTime=iso(t),open=3500,high=max(3500,close),low=min(3500,close),
                close=close,tickVolume=11,isOpen=forming)

def send(ws,target,arg):
    ws.send(json.dumps(dict(type=1,target=target,arguments=[arg]))+RS)

def tick(ws,t,p):
    send(ws,"ReceiveTick",dict(symbol="XAUUSD",timestamp=iso(t),mid=p))

def socket(ws):
    sockets.append(ws)
    def message(data):
        m=json.loads(data.rstrip(RS))
        if m.get("protocol")=="json":
            ws.send("{}"+RS)
        elif m.get("target"):
            subscribed.append((len(sockets),m["target"],m["arguments"]))
            ws.send(json.dumps(dict(type=3,invocationId=m["invocationId"],result=None))+RS)
    ws.on_message(message)

def resource(r):
    u=urlparse(r.request.url)
    if u.hostname=="biquote.io":
        h={"Access-Control-Allow-Origin":"*"}
        if u.path.endswith("/ohlc"):
            i=parse_qs(u.query)["interval"][0];step={"1m":60,"15m":900}[i]; start=now//step*step
            payload=dict(symbol="XAUUSD",interval=i,bars=[raw(start-j*step,forming=j==0) for j in range(30)])
            snapshots.append(i)
            if len(snapshots)==2:
                held.append((r,payload,h));return
            r.fulfill(json=payload,headers=h)
        else:
            r.fulfill(json=dict(symbol="XAUUSD",mid=3500,timestamp=iso(now),
                                marketState="open",stale=False),headers=h)
        return
    p=home/(u.path.lstrip("/") or "index.html")
    if u.hostname=="ledger-fixture.example" and p.is_file():
        r.fulfill(path=p);return
    r.abort()

with sync_playwright() as w:
    launch=dict(executable_path=os.getenv("CHROMIUM_PATH"),args=["--no-sandbox"])
    if prod and os.getenv("https_proxy"):launch["proxy"]={"server":os.environ["https_proxy"]}
    browser=w.chromium.launch(**launch)
    p=browser.new_page(viewport={"width":390,"height":844},has_touch=True,is_mobile=True,ignore_https_errors=True)
    errors=[]
    p.on("pageerror",lambda e:errors.append(str(e)))
    if prod:
        p.goto(prod.rstrip("/")+"/chart?symbol=XAUUSD&period=feed&interval=1",wait_until="domcontentloaded")
        expect(p.locator("#historyInfo")).to_contain_text("provider bars",timeout=30000)
        expect(p.locator("#streamState")).to_have_text("Live · Gold stream",timeout=30000)
        before=p.locator("#tradeInfo").inner_text()
        p.wait_for_function("(before)=>document.querySelector('#tradeInfo').textContent!==before",arg=before,timeout=12000)
        expect(p.locator("#streamState")).to_have_text("Live · Gold stream",timeout=10000)
        assert not errors,errors
        print("Production Gold OHLC received advancing Gold ticks on a 390px screen")
    else:
        p.clock.install(time=datetime.fromtimestamp(now,timezone.utc))
        p.route("**/*",resource)
        p.route_web_socket("wss://biquote.io/hubs/tick",socket)
        p.goto(host+"/chart.html?symbol=XAUUSD&period=feed&interval=1",wait_until="domcontentloaded")
        expect(p.locator("#historyInfo")).to_contain_text("provider bars")
        expect(p.locator("#quote")).to_have_text("$3,500.00")
        p.wait_for_timeout(200)
        assert subscribed[-1]==(1,"SubscribeCandles",[["XAUUSD"],"1m"]),subscribed
        initial=sockets[-1]
        tick(initial,now,3510);tick(initial,now,3505)
        expect(p.locator("#streamState")).to_have_text("Live · Gold stream")
        expect(p.locator("#quote")).to_have_text("$3,505.00")
        expect(p.locator("#ohlc")).to_contain_text("H 3,510.00")
        p.clock.fast_forward(3500)
        tick(initial,minute+60,3520)
        expect(p.locator("#ohlc")).to_contain_text("C 3,520.00")
        # Official previous candle can arrive after the first tick of the new candle.
        send(initial,"ReceiveCandle",dict(raw(minute,3515),symbol="XAUUSD",interval="1m"))
        for _ in range(10):
            if held:break
            p.wait_for_timeout(100)
        assert held
        tick(initial,minute+61,3530)
        route,payload,headers=held.pop()
        payload["bars"]=[raw(minute+60,3525,True),raw(minute,3515)]+payload["bars"][1:]
        route.fulfill(json=payload,headers=headers)
        expect(p.locator("#quote")).to_have_text("$3,530.00")
        expect(p.locator("#ohlc")).to_contain_text("C 3,530.00")
        expect(p.locator("#tradeInfo")).to_contain_text("IST")
        initial.close()
        expect(p.locator("#streamState")).not_to_have_text("Live · Gold stream")
        for _ in range(20):
            if len(sockets)>=2:break
            p.wait_for_timeout(150)
        assert len(sockets)>=2
        # Switch intervals; the old socket cannot keep mutating the new chart.
        p.locator('[data-i="15"]').tap()
        expect(p.locator('[data-i="15"]')).to_have_class("active")
        for _ in range(15):
            if any(a==[["XAUUSD"],"15m"] for _,_,a in subscribed):break
            p.wait_for_timeout(150)
        assert subscribed[-1][2]==[["XAUUSD"],"15m"],subscribed
        active=sockets[-1]
        tick(active,minute+61,3540)
        expect(p.locator("#quote")).to_have_text("$3,540.00")
        send(active,"ReceiveSubscriptionState",[{"symbol":"XAUUSD","state":"closed"}])
        expect(p.locator("#streamState")).to_have_text("Market closed · last candle")
        expect(p.locator("#benchmarkExport")).to_be_hidden()
        assert not errors,errors
        print("Mobile fixture passed: same-second ticks, rollover, late REST, reconnect, timeframe, closed state")
    browser.close()
