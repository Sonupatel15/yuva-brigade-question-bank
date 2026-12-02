# Browser walkthrough of Appendix B step 12 on laptop, tablet and phone viewports.
# See README.md for running the walkthrough against a disposable local database.
import json, os, re, sys, zipfile, io, time
import xml.etree.ElementTree as ET
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("QPP_E2E_URL", "http://localhost:8787")
origin = urlsplit(BASE)
if origin.scheme != "http" or origin.hostname not in {"localhost", "127.0.0.1", "::1"}:
    raise SystemExit("QPP_E2E_URL must be a loopback HTTP address for a disposable database.")
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
local_vars = {}
vars_path = os.path.join(ROOT, ".dev.vars")
if not os.path.exists(vars_path):
    vars_path = os.path.join(ROOT, "apps", "api", ".dev.vars")
if os.path.exists(vars_path):
    with open(vars_path, encoding="utf-8") as f:
        for line in f:
            if "=" in line and not line.lstrip().startswith("#"):
                key, value = (part.strip() for part in line.split("=", 1))
                local_vars[key] = value[1:-1] if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'" else value
ADMIN_PW = os.environ.get("ADMIN_DEFAULT_PASSWORD") or local_vars["ADMIN_DEFAULT_PASSWORD"]
ADMIN_EMAIL = os.environ.get("ADMIN_EMAIL") or local_vars["ADMIN_EMAIL"]
with open(os.environ.get("QPP_E2E_SEED", f"{ROOT}/config/seed.local.json")) as f:
    seed = json.load(f)
STUDENT = next(u for u in seed if u["role"] == "student")
shots = os.environ.get("QPP_E2E_SCREENSHOTS", os.path.join(ROOT, "test-results", "screenshots")); os.makedirs(shots, exist_ok=True)
log = lambda *a: print("✓", *a, flush=True)
VIEWPORTS = {"phone": (390, 844), "narrow": (360, 740), "landscape": (844, 390), "tablet": (820, 1180), "laptop": (1440, 900)}

def no_overflow(page, name):
    w = page.evaluate("() => [document.documentElement.scrollWidth, window.innerWidth]")
    assert w[0] <= w[1] + 1, f"{name}: horizontal overflow {w}"

def remaining_seconds(page):
    parts = page.get_by_role("timer").inner_text().split(":")
    return sum(int(part) * 60**i for i, part in enumerate(reversed(parts)))

with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox"], executable_path=os.environ.get("QPP_E2E_BROWSER"))
    ctx = b.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))

    # 1. admin login + forced password change
    page.goto(BASE + "/")
    expect(page.get_by_role("heading", name="Vande Mataram Rathayatra")).to_be_visible()
    expect(page.get_by_role("img")).to_have_count(0)
    expect(page.get_by_text("About Vande Mataram", exact=True)).to_have_count(0)
    expect(page.get_by_role("link", name="Join a test")).to_have_attribute("href", "/join")
    page.get_by_role("link", name="Admin & staff login").click()
    expect(page.get_by_label("Account type")).to_have_value("admin")
    expect(page.get_by_label("Account type").get_by_role("option", name="Manager", exact=True)).to_have_count(0)
    expect(page.get_by_label("Account type").get_by_role("option", name="Teacher", exact=True)).to_have_count(1)
    expect(page.get_by_role("link", name="Forgot password?")).to_have_class(re.compile("btn"))
    page.get_by_label("Email").fill(ADMIN_EMAIL)
    page.get_by_label("Password").fill(ADMIN_PW)
    page.get_by_role("button", name="Log in").click()
    page.wait_for_url("**/change-password")
    page.get_by_label("Current password").fill(ADMIN_PW)
    page.get_by_label("New password", exact=True).fill("Kaveri#2027")
    page.get_by_label("Confirm new password").fill("Kaveri#2027")
    page.get_by_role("button", name="Change password").click()
    page.wait_for_url(BASE + "/dashboard")
    expect(page.get_by_role("heading", name=re.compile("Welcome"))).to_be_visible()
    expect(page.get_by_role("heading", name="Quick links")).to_have_count(0)
    page.get_by_role("button", name="Log out").click()
    expect(page.get_by_role("dialog", name="Log out?")).to_be_visible()
    page.get_by_role("button", name="Cancel", exact=True).click()
    page.locator(".dashboard-card").filter(has_text="Recent question papers").click(position={"x": 14, "y": 45})
    page.wait_for_url(BASE + "/papers")
    page.goto(BASE + "/dashboard")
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
    expect(page.get_by_text("25 on this page · 100 matching")).to_be_visible()
    page.get_by_role("button", name="Next page").click()
    expect(page.get_by_role("spinbutton", name="Page of 4")).to_have_value("2")
    expect(page.get_by_role("row")).to_have_count(26)
    page.get_by_role("button", name="Previous page").click()
    expect(page.get_by_text("25 on this page · 100 matching")).to_be_visible()
    page.get_by_text("Difficulty: All", exact=True).click()
    difficulty = page.get_by_role("group", name="Difficulty", exact=True)
    difficulty.get_by_role("checkbox", name="1", exact=True).check()
    difficulty.get_by_role("checkbox", name="2", exact=True).check()
    expect(page.get_by_text("Difficulty: 2 selected", exact=True)).to_be_visible()
    expect(page.get_by_text(re.compile(r"matching$"))).not_to_have_text(re.compile(r"100 matching$"))
    difficulty.get_by_role("checkbox", name="1", exact=True).uncheck()
    difficulty.get_by_role("checkbox", name="2", exact=True).uncheck()
    page.get_by_text("Difficulty: All", exact=True).click()
    page.get_by_text("Subject: All", exact=True).click()
    page.get_by_role("group", name="Subject", exact=True).get_by_role("checkbox", name="Other", exact=True).check()
    expect(page.get_by_text("7 on this page · 7 matching")).to_be_visible()
    page.screenshot(path=f"{shots}/04-question-bank.png", full_page=True)
    page.goto(BASE + "/questions/new")
    page.get_by_label("Question", exact=True).fill("Which fort is known as the capital of the Maratha navy under Kanhoji Angre?")
    for i, t in enumerate(["Vijaydurg", "Colaba (Alibag)", "Sindhudurg", "Janjira"]):
        page.get_by_label(f"Option {i+1}", exact=True).fill(t)
    page.get_by_label("Option 1 is correct").uncheck()
    page.get_by_label("Option 2 is correct").check()
    page.get_by_label("Subjects", exact=True).fill("History; Civics")
    page.get_by_label("Topics", exact=True).fill("History > Maratha Navy; Civics > Leadership")
    page.get_by_label("Tags", exact=True).fill("navy; leadership")
    page.get_by_label("Deduction per wrong answer").fill("0.75")
    page.get_by_role("button", name="Add question").click()
    page.wait_for_url(re.compile(r"/questions/[0-9a-f-]{36}$"))
    expect(page.get_by_text("Civics; History", exact=True)).to_be_visible()
    expect(page.get_by_text("0.75", exact=True)).to_be_visible()
    log("question bank filters (Other = 7), multiple classifications and MCQ deduction")

    # 4. paper wizard: mixed, 40 MCQ + 5 descriptive, level 3, 2 sets
    page.goto(BASE + "/papers/new")
    page.get_by_label("Title").fill("Indian History Mid-term")
    page.get_by_label("Exam name").fill("Mid-term examination 2026")
    page.get_by_label("Number of sets").select_option("2")
    expect(page.get_by_label("Shuffle question order across sets")).to_be_checked()
    expect(page.get_by_label("Shuffle answer options across sets")).to_be_checked()
    page.get_by_role("button", name="Next", exact=True).click()
    expect(page.get_by_label("Number of descriptive questions")).to_have_value("0")
    expect(page.get_by_label("Enable negative marking for MCQs")).not_to_be_checked()
    page.get_by_role("button", name="Mixed (pin + fill)").click()
    page.get_by_label("Number of MCQs").fill("40")
    page.get_by_label("Number of descriptive questions").fill("5")
    page.get_by_role("button", name="Next", exact=True).click()
    expect(page.locator(".avail")).to_be_visible()
    page.screenshot(path=f"{shots}/05-wizard-scope.png", full_page=True)
    page.get_by_role("button", name="Next", exact=True).click()
    page.locator(".item-row input[type=checkbox]").first.check()
    page.locator(".item-row input[type=checkbox]").nth(1).check()
    expect(page.get_by_role("heading", name="Selected (2)")).to_be_visible()
    page.screenshot(path=f"{shots}/06-wizard-pick.png", full_page=True)
    page.get_by_role("button", name="Next", exact=True).click()
    expect(page.get_by_role("checkbox", name="Set up sharing after saving")).to_be_checked()
    page.get_by_role("button", name="Generate paper").click()
    page.get_by_role("dialog", name="Share access").get_by_role("button", name="Cancel").click()
    page.wait_for_url(re.compile(r"/papers/[0-9a-f-]{36}$"), timeout=30000)
    expect(page.get_by_text(re.compile(r"QP-\d{4}-\d{6}")).first).to_be_visible()
    expect(page.locator(".paper-sheet")).to_be_visible(timeout=15000)
    paper_url = page.url
    expect(page.locator(".paper-sheet .q")).to_have_count(10)
    page.get_by_role("navigation", name="Question paper pages").get_by_role("button", name="Next page").click()
    expect(page.locator(".paper-sheet .q .num").first).to_have_text("11.")
    page.screenshot(path=f"{shots}/07-paper-preview.png", full_page=False)
    page.get_by_role("tab", name="Answer key").click()
    expect(page.get_by_text("Answer Key - For Evaluator Use Only")).to_be_visible()
    page.get_by_role("tab", name="Side by side").click()
    page.screenshot(path=f"{shots}/08-paper-side-by-side.png", full_page=False)
    page.goto(BASE + "/dashboard")
    page.locator(".dashboard-items li").filter(has_text="Indian History Mid-term").locator(".small").click()
    page.wait_for_url(paper_url)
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
    word = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    key_document = ET.fromstring(kxml)
    first_item = key_document.findall(".//w:tbl/w:tr", word)[0].findall("w:tc", word)
    assert len(first_item) == 3, "answer key uses separate columns for number, question and marks"
    assert first_item[0].find(".//w:t", word).text == "1."
    assert first_item[2].find(".//w:jc", word).attrib[f"{{{word['w']}}}val"] == "right"
    with page.expect_download(timeout=60000) as dl:
        page.get_by_role("button", name="Key PDF").click()
    with open(dl.value.path(), "rb") as pdf:
        assert pdf.read(5) == b"%PDF-"
    open(os.path.join(shots, "paper.docx"), "wb").write(data); open(os.path.join(shots, "key.docx"), "wb").write(open(kd.path(), "rb").read())
    with page.expect_download(timeout=60000) as dl:
        page.get_by_role("button", name="All sets (ZIP)").click()
    names = zipfile.ZipFile(io.BytesIO(open(dl.value.path(), "rb").read())).namelist()
    assert len(names) == 4, names
    log("downloads: paper DOCX, key DOCX", d.suggested_filename, kd.suggested_filename, "| ZIP", names)
    with page.expect_download(timeout=60000) as dl:
        page.get_by_role("button", name="Paper PDF").click()
    with open(dl.value.path(), "rb") as pdf:
        assert pdf.read(5) == b"%PDF-"
    log("downloaded question paper and answer key PDFs")

    # 5. session
    page.get_by_role("link", name="Online session", exact=True).click()
    page.get_by_label("Time limit per student (minutes, optional)").fill("60")
    page.get_by_label("Show results").select_option("immediate")
    page.get_by_label("Show correct answers with results").check()
    expect(page.get_by_role("checkbox", name="Set up sharing after saving")).to_be_checked()
    page.get_by_role("button", name="Create session").click()
    page.get_by_role("dialog", name="Share access").get_by_role("button", name="Cancel").click()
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
    guest_key = gp.locator(".big-code").inner_text().strip()
    gp.screenshot(path=f"{shots}/12-guest-resume-key-phone.png")
    gp.get_by_role("button", name="Start the test").click()
    gp.wait_for_url(re.compile("/test/"))
    expect(gp.locator(".timer")).to_be_visible()
    no_overflow(gp, "player phone")
    gp.screenshot(path=f"{shots}/13-player-phone.png")
    gp.get_by_role("button", name="Questions 0/45").click()
    expect(gp.get_by_role("button", name="Question 1, Not answered", exact=True)).to_be_visible()
    expect(gp.get_by_role("button", name="Question 2, Not visited", exact=True)).to_be_visible()
    gp.get_by_role("button", name="Close", exact=True).click()
    gp.get_by_role("button", name="Mark for review", exact=True).click()
    gp.get_by_role("button", name="Questions 0/45").click()
    expect(gp.get_by_role("button", name="Question 1, Marked for review", exact=True)).to_be_visible()
    gp.get_by_role("button", name="Close", exact=True).click()
    for i in range(5):
        gp.locator(".choice").first.click()
        gp.get_by_role("navigation", name="Test navigation").get_by_role("button", name="Next", exact=True).click()
    expect(gp.get_by_role("timer")).not_to_have_text("1:00:00")
    before_refresh = remaining_seconds(gp)
    gp.reload()  # resume: answers come back from local backup/server
    expect(gp.locator(".timer")).to_be_visible()
    after_refresh = remaining_seconds(gp)
    assert after_refresh <= before_refresh, (before_refresh, after_refresh)
    gp.get_by_role("button", name="Questions 5/45").click()
    expect(gp.locator(".palette button.answered")).to_have_count(5)
    gp.get_by_role("button", name="Question 1, Answered and marked for review", exact=True).click()
    gp.get_by_role("button", name="Remove review mark", exact=True).click()
    gp.get_by_role("button", name="Questions 5/45").click()
    expect(gp.get_by_role("button", name="Question 1, Answered", exact=True)).to_be_visible()
    gp.get_by_role("button", name=re.compile("Question 43")).click()
    gp.get_by_label("Your answer").fill("The Cellular Jail in Port Blair held political prisoners in solitary cells.")
    gp.get_by_role("button", name="Questions 6/45").click()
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
    with b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as returning_guest:
        results = returning_guest.new_page()
        results.goto(f"{BASE}/join/{code}")
        results.get_by_label("Resume key").fill(guest_key)
        results.get_by_role("button", name="View test results", exact=True).click()
        expect(results.get_by_role("heading", name="Test results")).to_be_visible()
        expect(results.get_by_text("Total score", exact=True)).to_be_visible()
        expect(results.get_by_text("(your answer)", exact=True).first).to_be_visible()
        no_overflow(results, "recovered guest results")
    page.goto(session_url + "/results")
    expect(page.get_by_text("Asha Rao")).to_be_visible()
    with page.expect_download() as dl:
        page.get_by_role("button", name="Export to Excel").click()
    assert dl.value.suggested_filename.endswith("_results.xlsx")
    page.screenshot(path=f"{shots}/17-results.png", full_page=True)
    sp.reload(); expect(sp.get_by_text("Your answers have been submitted")).to_be_visible()
    log("close now auto-submitted the student; grading saved; results exported")

    # 8. admin pages + responsive checks
    for path, name in [("/admin/users", "users"), ("/admin/templates", "templates"), ("/admin/settings", "settings"), ("/admin/mail-senders", "senders"), ("/admin/audit", "audit")]:
        page.goto(BASE + path); page.wait_for_timeout(700)
        page.screenshot(path=f"{shots}/20-{name}.png", full_page=False)
    for vp, (w, h) in VIEWPORTS.items():
        c = b.new_context(viewport={"width": w, "height": h}); pg = c.new_page()
        pg.goto(BASE + "/")
        expect(pg.get_by_role("heading", name="Vande Mataram Rathayatra")).to_be_visible()
        no_overflow(pg, f"landing {vp}")
        pg.get_by_role("link", name="Admin & staff login").click()
        pg.get_by_label("Email").fill("sonu.patel@jtdfoundation.org"); pg.get_by_label("Password").fill("Kaveri#2027")
        pg.get_by_role("button", name="Log in").click(); pg.wait_for_url(BASE + "/dashboard")
        for path, name in [("/dashboard", "dashboard"), ("/questions", "questions"), (paper_url.replace(BASE, ""), "paper"), ("/papers/new", "wizard"), ("/sessions", "sessions"), ("/admin/users", "users"), ("/admin/audit", "audit"), ("/admin/templates", "templates"), ("/admin/settings", "settings"), ("/imports/new", "import"), ("/questions/new", "editor"), (session_url.replace(BASE, ""), "session"), (session_url.replace(BASE, "") + "/results", "results"), ("/join", "join")]:
            pg.goto(BASE + path); pg.wait_for_timeout(900)
            if vp in ("phone", "narrow"): no_overflow(pg, f"{name} {vp}")
            if name == "audit":
                expect(pg.get_by_role("searchbox", name="Action starts with")).to_be_visible()
                sizes = pg.locator(".audit-filters input, .audit-filters select").evaluate_all(
                    "(fields) => fields.map((el) => [el.offsetWidth, el.offsetHeight])"
                )
                assert len(sizes) == 4 and len({h for _, h in sizes}) == 1, (vp, sizes)
                assert max(w for w, _ in sizes) - min(w for w, _ in sizes) <= 1, (vp, sizes)
            pg.screenshot(path=f"{shots}/30-{vp}-{name}.png", full_page=False)
        c.close()
    log("responsive: landing checked at five sizes and workspace checked on narrow phones")

    for collection, item_url in [("/sessions", session_url), ("/papers", paper_url)]:
        page.goto(BASE + collection)
        row = page.get_by_role("row").filter(has=page.locator(f'a[href="{item_url.removeprefix(BASE)}"]'))
        row.get_by_role("button", name="Delete", exact=True).click()
        page.get_by_role("dialog").get_by_role("button", name="Delete", exact=True).click()
        expect(row).to_have_count(0)
    page.goto(BASE + "/questions")
    page.get_by_label("Search", exact=True).fill("capital of the Maratha navy")
    row = page.get_by_role("row").filter(has_text="capital of the Maratha navy")
    row.get_by_role("button", name="Delete", exact=True).click()
    page.get_by_role("dialog").get_by_role("button", name="Delete", exact=True).click()
    expect(row).to_have_count(0)
    page.get_by_role("link", name="Recycle bin").click()
    expect(page.get_by_text(re.compile("capital of the Maratha navy"))).to_be_visible()
    log("deleted session, paper and question directly from their lists")

    page.goto(BASE + "/admin/templates")
    library = page.get_by_role("region", name="Saved paper templates")
    expect(library.get_by_role("button", pressed=True)).to_be_visible()
    before = library.get_by_role("button").count()
    with page.expect_download() as dl:
        page.get_by_role("link", name="Question bank Excel template").click()
    assert dl.value.suggested_filename == "question_bank_template.xlsx"
    page.get_by_role("button", name="New template").click()
    page.get_by_label("Starting layout").select_option("Worksheet")
    page.get_by_role("button", name="Create template").click()
    expect(library.get_by_role("button")).to_have_count(before + 1)
    expect(library.get_by_role("button", name="Worksheet", exact=True)).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_label("Answer lines for descriptive questions")).to_have_value("5")
    page.get_by_label("Logo size").select_option("75")
    page.get_by_role("button", name="Save template").click()
    expect(page.get_by_text("Template saved", exact=True)).to_be_visible()
    page.get_by_role("button", name="Set as my default").click()
    expect(page.get_by_role("button", name="Worksheet (my default)", exact=True)).to_be_visible()
    page.goto(BASE + "/papers/new")
    expect(page.get_by_label("Template", exact=True).locator("option:checked")).to_have_text("Worksheet (my default)")
    page.get_by_label("Title").fill("Quick worksheet")
    page.get_by_role("button", name="Next", exact=True).click()
    page.get_by_role("button", name="Review with default scope").click()
    expect(page.get_by_role("heading", name="Review", exact=True)).to_be_visible()
    log("worksheet preset, saved template default and quick generation review")

    assert not [e for e in errors if "favicon" not in e], errors
    log("no JavaScript errors in the browser console")
    b.close()
