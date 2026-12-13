"""真实创建任务和日程，在新标签页读回，并验证另一位访客看不到。

仅对测试用回环主站、Next 和空白身份库运行。参数与 room_sections.py 相同。
"""

import json
from urllib.parse import urlsplit

from room import AXE, MAIN, OUT, ROOM, WIDTHS, expect, inspect, new, sync_playwright

TASK = "长对话中的时间线"
EVENT = "重听新闻第一题"
VIEWS = {"kanban": 'input[placeholder*="任务"]', "calendar": ".dt-cal-new"}
TAGS = ("filled-task", "edit-event", "filled-event")


def open_room(make):
    page = make()
    page.goto(MAIN + "/?view=study-room", wait_until="domcontentloaded")
    page.frame_locator("#embedded-room iframe").locator("#ty-note").wait_for(timeout=35000)
    return page


def visit(page, section):
    if page.locator("#mobile-menu").is_visible():
        page.locator("#mobile-menu").click()
    page.locator("[data-study-nav-slot] select:visible").first.select_option("/" + section, force=True)
    page.frame_locator("#embedded-room iframe").locator(VIEWS[section]).first.wait_for(timeout=20000)
    frame = next(f for f in page.frames if f.url.startswith(ROOM))
    assert urlsplit(frame.url).path == "/" + section
    return frame


def created(response, path):
    return urlsplit(response.url).path == path and response.request.method == "POST"


def create_items(page, width):
    board = visit(page, "kanban")
    box = board.locator(VIEWS["kanban"]).first
    box.fill(TASK)
    with page.expect_response(lambda r: created(r, "/api/task-board/cards")) as task:
        box.press("Enter")
    assert task.value.status == 201
    expect(board.get_by_text(TASK, exact=True).first).to_be_visible()
    inspect(page, width, "filled-task")

    calendar = visit(page, "calendar")
    calendar.locator(VIEWS["calendar"]).first.click()
    title = calendar.locator(".dt-cal-title-input").first
    title.fill(EVENT)
    inspect(page, width, "edit-event")
    with page.expect_response(lambda r: created(r, "/api/calendar/events")) as event:
        calendar.locator(".dt-cal-editor button[type=submit]").first.click()
    assert event.value.status == 201
    expect(title).to_have_count(0)
    # 月视图中的彩色小条是独立触控目标。只测空月历会遗漏尺寸和间距问题。
    expect(calendar.locator(".dt-cal-chip").first).to_be_visible(timeout=15000)
    inspect(page, width, "filled-event")


def verify_items(page, owner):
    # 先验证持久化后的真实 HTTP 读取，再验证页面显示。异步加载期间的空列表不算隔离通过。
    with page.expect_response(lambda r: urlsplit(r.url).path == "/api/task-board" and
                              r.request.method == "GET") as task:
        board = visit(page, "kanban")
    assert task.value.status == 200 and ((TASK in task.value.text()) == owner)
    card = board.get_by_text(TASK, exact=True)
    if owner:
        expect(card.first).to_be_visible()
    else:
        expect(card).to_have_count(0)
    with page.expect_response(lambda r: urlsplit(r.url).path == "/api/calendar/events" and
                              r.request.method == "GET") as event:
        calendar = visit(page, "calendar")
    assert event.value.status == 200 and ((EVENT in event.value.text()) == owner)
    # 窄屏月视图只露出截断后的名称。进入日程列表核对完整的可读文字。
    calendar.get_by_role("tab", name="日程列表", exact=True).click()
    row = calendar.get_by_text(EVENT, exact=True)
    if owner:
        expect(row.first).to_be_visible()
    else:
        expect(row).to_have_count(0)


def check(browser, width):
    for owner, role in ((True, "owner"), (False, "other")):
        context, make, state = new(browser, width)
        try:
            if owner:
                page = open_room(make)
                create_items(page, width)
                page.close()
            # 新页面共享之前的登录 Cookie，另一个浏览器上下文则完全独立。
            verify_items(open_room(make), owner)
            assert all(not state[key] for key in ("errors", "model", "blocked", "http"))
            print("pass", width, role, "HTTP 读回与页面一致", flush=True)
        finally:
            (OUT / f"{width}-tasks-{role}.json").write_text(
                json.dumps(state, ensure_ascii=False, indent=2), encoding="utf8")
            # 日历与看板重连时可能仍有待推送的事件，先结束页面再释放整个上下文。
            for page in context.pages:
                page.close()
            context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True, args=[
            "--mute-audio", "--disable-background-networking", "--no-proxy-server",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"])
        try:
            for width in WIDTHS:
                check(browser, width)
        finally:
            browser.close()
    if AXE:
        # 所有宽度均跑完后汇总，这样一次回归能同时看见桌面和手机的问题。
        issues = []
        for width in WIDTHS:
            for tag in TAGS:
                findings = json.loads((OUT / f"{width}-{tag}-axe.json").read_text(encoding="utf8"))
                issues.extend((width, tag, item[0], item[2]) for item in findings)
        assert not issues, issues
