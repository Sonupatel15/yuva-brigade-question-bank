# Browser walkthrough of Appendix B step 12 on laptop, tablet and phone viewports.
# Run against a FRESH local database: make setup && make api (with the built web app: go run ./cmd/server -web ../web/dist)
# then: pip install playwright && playwright install chromium && python tests/e2e/walkthrough.py
import json, os, re, sys, zipfile, io, time
from playwright.sync_api import sync_playwright, expect

BASE = "http://localhost:8787"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
vars_ = dict(l.strip().split("=", 1) for l in open(f"{ROOT}/apps/api/.dev.vars") if "=" in l and not l.startswith("#"))
ADMIN_PW = vars_["ADMIN_DEFAULT_PASSWORD"]
seed = json.load(open(f"{ROOT}/config/seed.local.json"))
STUDENT = next(u for u in seed if u["role"] == "student")
shots = os.path.join(ROOT, "test-results", "screenshots"); os.makedirs(shots, exist_ok=True)
log = lambda *a: print("✓", *a, flush=True)
VIEWPORTS = {"phone": (390, 844), "narrow": (360, 740), "tablet": (820, 1180), "laptop": (1440, 900)}

def no_overflow(page, name):
    w = page.evaluate("() => [document.documentElement.scrollWidth, window.innerWidth]")
    assert w[0] <= w[1] + 1, f"{name}: horizontal overflow {w}"

with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))

    # 1. admin login + forced password change
    page.goto(BASE + "/login")
    page.get_by_label("Email").fill("sonu.patel@jtdfoundation.org")
    page.get_by_label("Password").fill(ADMIN_PW)
    page.get_by_role("button", name="Log in").click()
    page.wait_for_url("**/change-password")
    page.get_by_label("Current password").fill(ADMIN_PW)
    page.get_by_label("New password", exact=True).fill("Kaveri#2027")
    page.get_by_label("Confirm new password").fill("Kaveri#2027")
    page.get_by_role("button", name="Change password").click()
    page.wait_for_url(BASE + "/")
    expect(page.get_by_role("heading", name=re.compile("Welcome"))).to_be_visible()
    page.screenshot(path=f"{shots}/01-dashboard-laptop.png", full_page=True)
    log("admin login, forced password change, dashboard")

    # 2. import sample workbook
    page.goto(BASE + "/imports/new")
    with page.expect_file_chooser() as fc:
        page.get_by_role("button", name=re.compile("Drop an .xlsx")).click()
    fc.value.set_files(f"{ROOT}/data/samples/sample_question_bank_indian_history.xlsx")
    expect(page.get_by_role("button", name=re.compile(r"Add 120 new question"))).to_be_visible(timeout=30000)
    page.screenshot(path=f"{shots}/02-import-preview.png", full_page=True)
    page.get_by_role("button", name=re.compile(r"Add 120 new question")).click()
    expect(page.get_by_text("Import finished")).to_be_visible(timeout=30000)
    log("imported sample workbook: 120 questions")

    # duplicates workbook: preview tabs
    page.goto(BASE + "/imports/new")
    with page.expect_file_chooser() as fc:
        page.get_by_role("button", name=re.compile("Drop an .xlsx")).click()
    fc.value.set_files(f"{ROOT}/data/samples/sample_import_duplicates_test.xlsx")
    expect(page.get_by_role("tab", name=re.compile("Answer conflicts"))).to_be_visible(timeout=30000)
    counts = page.locator(".tabs .count").all_inner_texts()
    assert counts[:5] == ["4", "5", "1", "0", "3"], counts
    page.get_by_role("tab", name=re.compile("Invalid")).click()
    page.screenshot(path=f"{shots}/03-import-duplicates-invalid.png", full_page=True)
    log("duplicates workbook preview: new 4, duplicates 5, conflicts 1, invalid 3")

    # 3. question bank
    page.goto(BASE + "/questions")
    expect(page.get_by_text("100 question(s)")).to_be_visible()
    page.get_by_label(re.compile("Untagged")).check()
    expect(page.get_by_text("7 question(s)")).to_be_visible()
    page.screenshot(path=f"{shots}/04-question-bank.png", full_page=True)
    page.goto(BASE + "/questions/new")
    page.get_by_label("Question", exact=True).fill("Which fort is known as the capital of the Maratha navy under Kanhoji Angre?")
    for i, t in enumerate(["Vijaydurg", "Colaba (Alibag)", "Sindhudurg", "Janjira"]):
        page.get_by_label(f"Option {i+1}", exact=True).fill(t)
    page.get_by_label("Option 1 is correct").uncheck()
    page.get_by_label("Option 2 is correct").check()
    page.get_by_role("button", name="Add question").click()
    page.wait_for_url(re.compile(r"/questions/[0-9a-f-]{36}$"))
    log("question bank filters (untagged = 7) and new question editor")

    # 4. paper wizard: mixed, 40 MCQ + 5 descriptive, level 3, 2 sets
    page.goto(BASE + "/papers/new")
    page.get_by_label("Title").fill("Indian History Mid-term")
    page.get_by_label("Exam name").fill("Mid-term examination 2026")
    page.get_by_label("Number of sets").select_option("2")
    page.get_by_role("button", name="Next").click()
    page.get_by_role("button", name="Mixed (pin + fill)").click()
    page.get_by_label("Number of MCQs").fill("40")
    page.get_by_label("Number of descriptive questions").fill("5")
    page.get_by_role("button", name="Next").click()
    expect(page.locator(".avail")).to_be_visible()
    page.screenshot(path=f"{shots}/05-wizard-scope.png", full_page=True)
    page.get_by_role("button", name="Next").click()
    page.locator(".item-row input[type=checkbox]").first.check()
    page.locator(".item-row input[type=checkbox]").nth(1).check()
    expect(page.get_by_role("heading", name="Selected (2)")).to_be_visible()
    page.screenshot(path=f"{shots}/06-wizard-pick.png", full_page=True)
    page.get_by_role("button", name="Next").click()
    page.get_by_role("button", name="Generate paper").click()
    page.wait_for_url(re.compile(r"/papers/[0-9a-f-]{36}$"), timeout=30000)
    expect(page.get_by_text(re.compile(r"QP-\d{4}-\d{6}")).first).to_be_visible()
    expect(page.locator(".paper-sheet")).to_be_visible(timeout=15000)
    paper_url = page.url
    page.screenshot(path=f"{shots}/07-paper-preview.png", full_page=False)
    page.get_by_role("tab", name="Answer key").click()
    expect(page.get_by_text("Answer Key - For Evaluator Use Only")).to_be_visible()
    page.get_by_role("tab", name="Side by side").click()
    page.screenshot(path=f"{shots}/08-paper-side-by-side.png", full_page=False)
    log("paper generated (mixed 40+5, level 3, 2 sets); preview and answer key")

    # editor operations
    page.get_by_role("tab", name="Edit questions").click()
    first_stem = page.locator(".item-row .body").first.inner_text()
    page.get_by_role("button", name="Move down").first.click()
    page.wait_for_timeout(800)
    page.get_by_role("button", name="Replace").first.click()
    page.wait_for_timeout(800)
    page.get_by_role("button", name="Edit", exact=True).first.click()
    page.get_by_role("dialog").get_by_label("Marks").fill("2")
    page.get_by_role("dialog").get_by_role("button", name="Save").click()
    expect(page.get_by_text("Question updated")).to_be_visible()
    page.screenshot(path=f"{shots}/09-paper-editor.png", full_page=False)
    log("editor: reorder, replace, edit item")

    # downloads
    page.get_by_role("button", name="Keep").click()
    expect(page.get_by_text("Paper kept")).to_be_visible()
    with page.expect_download() as dl:
        page.get_by_role("button", name="Paper DOCX").click()
    d = dl.value; data = open(d.path(), "rb").read()
    z = zipfile.ZipFile(io.BytesIO(data)); xml = z.read("word/document.xml").decode()
    assert "Mid-term examination 2026" in xml and "Answer Key" not in xml, "paper docx"
    with page.expect_download() as dl:
        page.get_by_role("button", name="Key DOCX").click()
    kd = dl.value; kxml = zipfile.ZipFile(io.BytesIO(open(kd.path(), "rb").read())).read("word/document.xml").decode()
    assert "Answer Key - For Evaluator Use Only" in kxml and "Answer:" in kxml
    open(os.path.join(shots, "paper.docx"), "wb").write(data); open(os.path.join(shots, "key.docx"), "wb").write(open(kd.path(), "rb").read())
    with page.expect_download(timeout=60000) as dl:
        page.get_by_role("button", name="All sets (ZIP)").click()
    names = zipfile.ZipFile(io.BytesIO(open(dl.value.path(), "rb").read())).namelist()
    assert len(names) == 4, names
    log("downloads: paper DOCX, key DOCX", d.suggested_filename, kd.suggested_filename, "| ZIP", names)
    with ctx.expect_page() as np:
        page.get_by_role("button", name="Paper PDF").click()
    pv = np.value; pv.wait_for_selector(".paper-sheet")
    pv.pdf(path=os.path.join(shots, "paper.pdf"), format="A4") if hasattr(pv, "pdf") else None
    pv.screenshot(path=f"{shots}/10-print-view.png", full_page=False); pv.close()
    log("print view for PDF")

    # 5. session
    page.get_by_role("link", name="Online session", exact=True).click()
    page.get_by_label("Time limit per student (minutes, optional)").fill("60")
    page.get_by_label("Show results").select_option("immediate")
    page.get_by_label("Show correct answers with results").check()
    page.get_by_role("button", name="Create session").click()
    page.wait_for_url(re.compile(r"/sessions/[0-9a-f-]{36}$"))
    page.get_by_role("button", name="Open now").click()
    expect(page.get_by_text("Session is open")).to_be_visible()
    code = page.locator(".big-code").inner_text().strip()
    session_url = page.url
    page.screenshot(path=f"{shots}/11-session.png", full_page=True)
    log("session created and opened, code", code)

    # 6. guest on a phone
    g = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    gp = g.new_page(); gp.on("pageerror", lambda e: errors.append("guest: " + str(e)))
    gp.goto(f"{BASE}/join/{code}")
    gp.get_by_label("Your name").fill("Asha Rao")
    gp.get_by_label("Roll number (optional)").fill("17")
    gp.get_by_role("button", name="Start as guest").click()
    expect(gp.get_by_text("Your resume key")).to_be_visible()
    gp.screenshot(path=f"{shots}/12-guest-resume-key-phone.png")
    gp.get_by_role("button", name="Start the test").click()
    gp.wait_for_url(re.compile("/test/"))
    expect(gp.locator(".timer")).to_be_visible()
    no_overflow(gp, "player phone")
    gp.screenshot(path=f"{shots}/13-player-phone.png")
    for i in range(5):
        gp.locator(".choice").first.click()
        gp.get_by_role("button", name="Next").click()
    gp.reload()  # resume: answers come back from local backup/server
    expect(gp.locator(".timer")).to_be_visible()
    gp.get_by_role("button", name=re.compile(r"^\d+.45$")).click()
    expect(gp.locator(".palette button.answered")).to_have_count(5)
    gp.get_by_role("button", name=re.compile("Question 43")).click()
    gp.get_by_label("Your answer").fill("The Cellular Jail in Port Blair held political prisoners in solitary cells.")
    gp.get_by_role("button", name=re.compile(r"^\d+.45$")).click()
    gp.locator(".player-side").get_by_role("button", name="Submit test").click()
    gp.get_by_role("dialog").get_by_role("button", name="Submit").click()
    expect(gp.get_by_text("Your answers have been submitted")).to_be_visible()
    gp.screenshot(path=f"{shots}/14-guest-result-phone.png", full_page=True)
    log("guest joined on phone, answered, reload resumed, submitted, saw result")

    # logged-in student joins on tablet
    s = b.new_context(viewport={"width": 820, "height": 1180})
    sp = s.new_page(); sp.on("pageerror", lambda e: errors.append("student: " + str(e)))
    sp.goto(f"{BASE}/join/{code}")
    sp.get_by_role("link", name="Log in to join").first.click()
    sp.get_by_label("Email").fill(STUDENT["email"]); sp.get_by_label("Password").fill(STUDENT["password"])
    sp.get_by_role("button", name="Log in").click()
    sp.wait_for_url(re.compile("/join/"))
    sp.get_by_role("button", name=re.compile("Start as")).click()
    sp.wait_for_url(re.compile("/test/"))
    sp.locator(".choice").first.click()
    sp.screenshot(path=f"{shots}/15-player-tablet.png")
    log("student logged in on tablet and started")

    # 7. close now auto-submits the student; grade; results
    page.goto(session_url)
    page.get_by_role("button", name="Close now").click()
    page.get_by_role("dialog").get_by_role("button", name="Close now").click()
    expect(page.get_by_text("Session closed; attempts submitted")).to_be_visible()
    page.get_by_role("link", name="Grade descriptive answers").click()
    page.get_by_label(re.compile(r"Marks \(0-")).first.fill("4")
    page.get_by_role("button", name="Save grades").click()
    expect(page.get_by_text(re.compile("Saved. Total"))).to_be_visible()
    page.screenshot(path=f"{shots}/16-grading.png", full_page=True)
    page.goto(session_url + "/results")
    expect(page.get_by_text("Asha Rao")).to_be_visible()
    with page.expect_download() as dl:
        page.get_by_role("button", name="Export to Excel").click()
    assert dl.value.suggested_filename.endswith("_results.xlsx")
    page.screenshot(path=f"{shots}/17-results.png", full_page=True)
    sp.reload(); expect(sp.get_by_text("Your answers have been submitted")).to_be_visible()
    log("close now auto-submitted the student; grading saved; results exported")

    # 8. admin pages + responsive checks
    for path, name in [("/admin/users", "users"), ("/admin/templates", "templates"), ("/admin/settings", "settings"), ("/admin/mail-senders", "senders"), ("/admin/audit", "audit"), ("/test-data", "testdata")]:
        page.goto(BASE + path); page.wait_for_timeout(700)
        page.screenshot(path=f"{shots}/20-{name}.png", full_page=False)
    for vp, (w, h) in VIEWPORTS.items():
        c = b.new_context(viewport={"width": w, "height": h}); pg = c.new_page()
        pg.goto(BASE + "/login"); pg.get_by_label("Email").fill("sonu.patel@jtdfoundation.org"); pg.get_by_label("Password").fill("Kaveri#2027")
        pg.get_by_role("button", name="Log in").click(); pg.wait_for_url(BASE + "/")
        for path, name in [("/", "dashboard"), ("/questions", "questions"), (paper_url.replace(BASE, ""), "paper"), ("/papers/new", "wizard"), ("/sessions", "sessions"), ("/admin/users", "users"), ("/admin/audit", "audit"), ("/test-data", "testdata"), ("/admin/templates", "templates"), ("/admin/settings", "settings"), ("/imports/new", "import"), ("/questions/new", "editor"), (session_url.replace(BASE, ""), "session"), (session_url.replace(BASE, "") + "/results", "results"), ("/join", "join")]:
            pg.goto(BASE + path); pg.wait_for_timeout(900)
            if vp in ("phone", "narrow"): no_overflow(pg, f"{name} {vp}")
            pg.screenshot(path=f"{shots}/30-{vp}-{name}.png", full_page=False)
        c.close()
    log("responsive: no horizontal overflow at 360/390 px; screenshots for phone, tablet, laptop")
    assert not [e for e in errors if "favicon" not in e], errors
    log("no JavaScript errors in the browser console")
    b.close()
