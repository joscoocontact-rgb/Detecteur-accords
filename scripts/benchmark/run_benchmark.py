import json, sys, glob, os
from playwright.sync_api import sync_playwright
PC = {"C":0,"C#":1,"Db":1,"D":2,"D#":3,"Eb":3,"E":4,"F":5,"F#":6,"Gb":6,"G":7,"G#":8,"Ab":8,"A":9,"A#":10,"Bb":10,"B":11}
def norm(l):
    if l in (None, "N"): return l
    r = l[:2] if len(l) > 1 and l[1] in "#b" else l[:1]
    q = l[len(r):]
    q = "m" if q.startswith("m") and not q.startswith("maj") else ""
    return (PC[r], q)
def at(ch, t):
    for c in ch:
        if c["start"] <= t < c["end"]: return c["label"]
page = sys.argv[1]
tot_ok = tot_n = 0
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    for wav in sorted(glob.glob(os.environ.get("BENCH_DIR", "bench_data") + "/*.wav")):
        truth = json.load(open(wav[:-4] + ".json"))
        pg = b.new_page(); pg.goto(page)
        pg.set_input_files("#file", wav); pg.click("#analyzeBtn")
        pg.wait_for_function("window.analysis && document.getElementById('status').textContent.includes('terminée')", timeout=300000)
        a = pg.evaluate("analysis"); pg.close()
        ok = n = 0
        end = truth["chords"][-1]["end"]
        t = 0.05
        while t < end - 0.05:
            n += 1; ok += norm(at(a["chords"], t)) == norm(at(truth["chords"], t)); t += 0.1
        beat = truth["beat"]
        short = sum(1 for c in a["chords"] if c["end"] - c["start"] < 1.5 * beat and c["end"] < end - 0.1)
        print(f"{wav.split('/')[-1]:14} acc {100*ok/n:5.1f}%  segs {len(a['chords']):3} (vrai {len(truth['chords'])})  courts {short:3}  tempo {a['tempo']} (vrai {truth['bpm']})  clé {a['key']}")
        tot_ok += ok; tot_n += n
    print(f"TOTAL {100*tot_ok/tot_n:.1f}%")
