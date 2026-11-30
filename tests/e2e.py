import re, sys, json, time
import numpy as np, cv2
from playwright.sync_api import sync_playwright

BASE = "http://localhost:3000"
OUT = "/home/claude/tests/shots"
results = []

def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail else ""))

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    phone = dict(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)

    # --- presenter (separate session, basic auth) ---
    anon = browser.new_context()
    r = anon.request.get(BASE + "/host")
    check("presenter page requires credential", r.status == 401, r.status)
    r = anon.request.get(BASE + "/api/host/state")
    check("presenter API requires credential", r.status == 401, r.status)

    host_ctx = browser.new_context(viewport={"width": 1600, "height": 900},
                                   http_credentials={"username": "host", "password": "testpass"})
    host = host_ctx.new_page()
    host.goto(BASE + "/host")
    host.fill("#new-label", "Test run")
    host.click("#start")
    host.wait_for_selector("#v-voting:not([hidden])")
    join_url = "http://" + host.inner_text("#url")
    code = join_url.rsplit("/", 1)[1]
    host.screenshot(path=f"{OUT}/host_voting.png")

    # QR must decode to the join URL
    png = host.locator("#qr").screenshot()
    img = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
    decoded, _, _ = cv2.QRCodeDetector().detectAndDecode(img)
    check("QR decodes to join URL", decoded == join_url, f"{decoded} vs {join_url}")

    body = host.inner_text("body")
    check("voting screen hides hypothesis/prompts", not re.search(r"anger|gratitude|angry|grateful|average|mean", body, re.I))

    def student(name):
        ctx = browser.new_context(**phone)
        return ctx, ctx.new_page()

    def vote(page, group, rating, shot=None):
        page.goto(join_url)
        page.wait_for_selector("#s-pick:not([hidden])")
        if shot: page.screenshot(path=f"{OUT}/{shot}_1_pick.png")
        page.click(f"[data-group={group}]")
        page.wait_for_function("document.getElementById('prompt-text').textContent.length > 0")
        if shot: page.screenshot(path=f"{OUT}/{shot}_2_prompt.png")
        prompt = page.inner_text("#prompt-text")
        page.click("#continue")
        page.wait_for_selector("#s-question:not([hidden])")
        check(f"{group}: no rating preselected", page.locator('#scale [aria-pressed="true"]').count() == 0)
        check(f"{group}: submit disabled until chosen", page.is_disabled("#submit"))
        page.click(f"#scale button:nth-child({rating})")
        if shot: page.screenshot(path=f"{OUT}/{shot}_3_question.png")
        page.click("#submit")
        page.wait_for_selector("#s-thanks:not([hidden])")
        if shot: page.screenshot(path=f"{OUT}/{shot}_4_thanks.png")
        return prompt

    s1c, s1 = student("s1")
    pA = vote(s1, "A", 2, shot="studentA")
    check("Group A prompt says angry", "made you feel angry" in pA and "grateful" not in pA)
    html = s1.content()
    check("student page source has no other-group prompt", "grateful" not in html.lower())

    # refresh doesn't duplicate and shows thanks
    s1.reload(); s1.wait_for_selector("#s-thanks:not([hidden])")
    check("refresh after submit shows Thanks", True)
    # double submit / replay from same browser
    r1 = s1c.request.post(f"{BASE}/api/poll/{code}/vote", data={"group": "A", "rating": 7})
    check("replayed vote from same browser is ignored", r1.json().get("duplicate") is True, r1.json())

    s2c, s2 = student("s2")
    vote(s2, "A", 4)
    s3c, s3 = student("s3")
    pB = vote(s3, "B", 6, shot="studentB")
    check("Group B prompt identical except grateful", pB == pA.replace("angry", "grateful"))

    # double-tap race: fresh browser fires two submits concurrently
    s5c, s5 = student("s5")
    s5.goto(join_url); s5.wait_for_selector("#s-pick:not([hidden])")
    s5.click("[data-group=B]"); s5.click("#continue"); s5.click("#scale button:nth-child(1)")
    s5.evaluate("() => { const b = document.getElementById('submit'); b.click(); b.click(); b.click(); }")
    s5.wait_for_selector("#s-thanks:not([hidden])")
    # Count should now be B=2; undo this extra voter by using a separate poll? Instead verify via counts then exclude.

    # late student: opens poll and reaches the question before close
    s4c, s4 = student("s4")
    s4.goto(join_url); s4.wait_for_selector("#s-pick:not([hidden])")
    s4.click("[data-group=B]"); s4.click("#continue")
    s4.wait_for_selector("#s-question:not([hidden])")
    s4.click("#scale button:nth-child(7)")

    host.wait_for_timeout(2000)
    a, b = host.inner_text("#cA"), host.inner_text("#cB")
    check("triple-tap counted once (B = 2 incl. tap-tester)", b == "2", f"A={a} B={b}")
    s5c.close()
    host_ctx.close()
    # NOTE: the triple-tap voter is in this poll; spec run below uses a clean poll.
    for c in (s1c, s2c, s3c, s4c): c.close()

    # ================= Spec run on a clean poll =================
    host_ctx = browser.new_context(viewport={"width": 1600, "height": 900},
                                   http_credentials={"username": "host", "password": "testpass"})
    host = host_ctx.new_page()
    host.goto(BASE + "/host")
    host.wait_for_selector("#v-voting:not([hidden])")
    # close the test poll, open a fresh one from the results footer
    host.click("#close"); host.wait_for_selector("#v-results:not([hidden])")
    host.fill("#next-label", "Spec run"); host.click("#restart")
    host.wait_for_function(f"document.getElementById('url').textContent && !document.getElementById('url').textContent.endsWith('{code}')")
    host.wait_for_selector("#v-voting:not([hidden])")
    join_url = "http://" + host.inner_text("#url")
    old_code, code = code, join_url.rsplit("/", 1)[1]
    check("new poll has new code", code != old_code, f"{old_code} -> {code}")

    s1c, s1 = student("s1"); vote(s1, "A", 2)
    s2c, s2 = student("s2"); vote(s2, "A", 4)
    s3c, s3 = student("s3"); vote(s3, "B", 6)
    # refresh each, and replay a submit, to prove no duplicates
    for pg, c, g in ((s1, s1c, "A"), (s2, s2c, "A"), (s3, s3c, "B")):
        pg.reload(); pg.wait_for_selector("#s-thanks:not([hidden])")
        c.request.post(f"{BASE}/api/poll/{code}/vote", data={"group": g, "rating": 1})

    s4c, s4 = student("s4")
    s4.goto(join_url); s4.wait_for_selector("#s-pick:not([hidden])")
    s4.click("[data-group=A]"); s4.click("#continue")
    s4.wait_for_selector("#s-question:not([hidden])"); s4.click("#scale button:nth-child(7)")

    host.wait_for_timeout(2000)
    a, b = host.inner_text("#cA"), host.inner_text("#cB")
    check("open: counts A=2, B=1 (after refreshes + replays)", (a, b) == ("2", "1"), f"A={a} B={b}")
    st = host_ctx.request.get(BASE + "/api/host/state").json()
    check("open: API sends no means", "results" not in st and "mean" not in json.dumps(st))
    host.screenshot(path=f"{OUT}/host_voting_counts.png")

    host.click("#close")
    host.wait_for_selector("#v-results:not([hidden])")
    cards = host.locator(".res")
    tA, tB = cards.nth(0).inner_text(), cards.nth(1).inner_text()
    check("reveal: Group A · Anger 3.0 (2 responses)", "Group A · Anger" in tA and "3.0" in tA and "2 responses" in tA, tA.replace("\n", " | "))
    check("reveal: Group B · Gratitude 6.0 (1 response)", "Group B · Gratitude" in tB and "6.0" in tB and "1 response" in tB, tB.replace("\n", " | "))
    host.screenshot(path=f"{OUT}/host_results.png")

    # late student submits after close
    s4.click("#submit")
    s4.wait_for_selector("#s-msg:not([hidden])")
    msg = s4.inner_text("#msg-text")
    check("late submit rejected", "closed" in msg.lower(), msg)
    s4.screenshot(path=f"{OUT}/student_late.png")
    st = host_ctx.request.get(BASE + "/api/host/state").json()
    check("late submit not counted", st["results"]["A"]["n"] == 2 and st["results"]["B"]["n"] == 1, st["results"])
    # new visitor after close
    s6c, s6 = student("s6"); s6.goto(join_url); s6.wait_for_selector("#s-msg:not([hidden])")
    check("new visitor after close sees Voting is closed", "closed" in s6.inner_text("#msg-text").lower())
    # earlier voter refreshing after close still sees Thanks
    s1.reload(); s1.wait_for_selector("#s-thanks:not([hidden])")
    check("earlier voter still sees Thanks after close", True)

    # empty-group display
    host.click("#restart"); host.wait_for_selector("#v-voting:not([hidden])")
    host.click("#close"); host.wait_for_selector("#v-results:not([hidden])")
    t = host.inner_text("#v-results")
    check("empty groups show 'No responses yet.'", t.count("No responses yet.") == 2)
    host.screenshot(path=f"{OUT}/host_empty.png")

    browser.close()

fails = [r for r in results if not r[1]]
print(f"\n{len(results) - len(fails)}/{len(results)} checks passed")
sys.exit(1 if fails else 0)
