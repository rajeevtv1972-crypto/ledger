"""Imported FX candles keep their quote currency and decimal precision."""
import os
from playwright.sync_api import expect, sync_playwright

base=os.getenv("LEDGER_TEST_URL","http://127.0.0.1:8765").rstrip("/")
prod=base.startswith("https://")
with sync_playwright() as w:
    args=dict(executable_path=os.getenv("CHROMIUM_PATH"),args=["--no-sandbox"])
    if prod and os.getenv("https_proxy"):
        args["proxy"]={"server":os.environ["https_proxy"]}
    b=w.chromium.launch(**args)
    p=b.new_page(viewport={"width":390,"height":844},has_touch=True,is_mobile=True,ignore_https_errors=True)
    p.goto(base+"/chart.html?symbol=GBPJPY&period=day",wait_until="commit")
    p.locator("#importOpen").tap()
    p.locator("#csvInterval").select_option("15")
    csv=b"time,open,high,low,close,volume\n2026-11-30T07:45:00Z,212.177,212.184,212.174,212.175,10\n2026-11-30T08:00:00Z,212.175,212.185,212.174,212.179,12\n2026-11-30T08:15:00Z,212.179,212.186,212.175,212.181,20\n"
    p.locator("#csvFile").set_input_files({"name":"gbpjpy-15m.csv","mimeType":"text/csv","buffer":csv})
    p.locator("#csvApply").tap()
    expect(p.locator("#streamState")).to_have_text("CSV · not live")
    expect(p.locator("#quote")).to_have_text("212.181 JPY",timeout=4000)
    expect(p.locator("#ohlc")).to_contain_text("O 212.179")
    expect(p.locator("#ohlc")).to_contain_text("C 212.181")
    p.locator("#replay").tap()
    p.locator("#replayStart").fill("2026-11-30T13:30")
    p.locator("#replayBegin").tap()
    expect(p.locator("#replayProgress")).to_contain_text("13:30 IST")
    expect(p.locator("#quote")).to_have_text("212.179 JPY")
    p.locator("#step").tap()
    expect(p.locator("#quote")).to_have_text("212.181 JPY")
    print("GBP/JPY CSV and replay show distinct three-decimal rates in JPY and IST.")
