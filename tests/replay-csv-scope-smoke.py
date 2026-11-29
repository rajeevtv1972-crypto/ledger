"""Gold replay exports only revealed candles; benchmark replay still exports the full series."""
from playwright.sync_api import sync_playwright, expect
import csv
import os
base=os.environ.get('LEDGER_TEST_URL','http://127.0.0.1:8765').rstrip('/')
def save(page):
 with page.expect_download(timeout=10000) as d: page.locator('#benchmarkExport').tap()
 with open(d.value.path(),newline='') as f: rows=list(csv.reader(f))
 return d.value.suggested_filename,len(rows)-1,rows[0],rows[-1]
with sync_playwright() as w:
 args=dict(executable_path=os.environ.get('CHROMIUM_PATH'),args=['--no-sandbox'])
 if base.startswith('https:'): args['proxy']={'server':os.environ['https_proxy']}
 b=w.chromium.launch(**args)
 p=b.new_page(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,ignore_https_errors=True)
 if not base.startswith('https:'):
  p.route('**/api/commodity-history?symbol=USOIL',lambda r:r.fulfill(json={'points':[[1600000000+j*86400,60+j%10] for j in range(1100)]}))
 def route(query, pattern):
  p.goto(base+'/chart.html?'+query,wait_until='domcontentloaded')
  expect(p.locator('#historyInfo')).to_contain_text(pattern,timeout=40000)
 def replay():
  p.locator('#replay').tap();p.locator('#replayBegin').tap()
  expect(p.locator('#streamState')).to_contain_text('Replay')
 for sym,period,pat in [('XAUUSD','day','bars'),('USOIL','day','observations')]:
  route(f'symbol={sym}&period={period}',pat)
  btn=p.locator('#benchmarkExport')
  name1=btn.inner_text()
  f1,n1,h1,t1=save(p)
  replay()
  name2=btn.inner_text(); title=btn.get_attribute('title')
  f2,n2,h2,t2=save(p)
  assert h1==h2
  if sym=="XAUUSD":
   assert n2<n1 and "replay" in f2 and "tick_volume" in h2
  else:
   assert n2==n1 and t1==t2 and h2==["period","value","unit","source"]
   if not base.startswith("https:"): assert n1==1100
  print(sym,n1,n2,f2,name1,name2,title,flush=True)
  expect(btn).to_have_text('Export replay CSV' if sym=='XAUUSD' else 'Export full CSV')
  assert title==('Download only Gold candles revealed in replay' if sym=='XAUUSD' else 'Download the entire selected historical series')
  p.locator('#live').tap()
  expect(btn).to_have_text('Download CSV')
