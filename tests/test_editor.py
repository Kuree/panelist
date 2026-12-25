import io
import shutil
import threading
import xml.etree.ElementTree as ET
import zipfile

import pytest
from PIL import Image
from playwright.sync_api import expect, sync_playwright
from werkzeug.serving import make_server

from panelist.server import create_app


def make_fixtures(folder):
    """Generate disposable test images, independent of local artwork."""
    folder.mkdir()
    sizes = {
        "skyline": (1024, 476),
        "akira": (510, 540),
        "throttle": (510, 540),
        "overdrive": (1024, 512),
        "rider": (1199, 1312),
        "vrooom": (1536, 623),
        "skrrrt": (1120, 401),
    }
    for name in ("downtown", "caller", "interceptor", "pursuit", "leap", "cover"):
        sizes[name] = (507, 507)
    for i, (name, (width, height)) in enumerate(sizes.items()):
        color = (25 + i * 15, 90, 180)
        if name in ("rider", "vrooom", "skrrrt"):
            image = Image.new("RGBA", (width, height))
            image.paste(
                color + (255,),
                (width // 5, height // 5, width * 4 // 5, height * 4 // 5),
            )
        else:
            image = Image.new("RGB", (width, height), color)
            image.paste((220, 120, 20), (width // 3, 0, width // 2, height))
        image.save(folder / (name + ".png"))


@pytest.fixture
def editor(tmp_path, request):
    app = create_app(tmp_path, memory=getattr(request, "param", None) == "memory")
    static = tmp_path / "static"
    shutil.copytree(app.static_folder, static, ignore=shutil.ignore_patterns("demo"))
    if getattr(request, "param", True):
        make_fixtures(static / "demo")
    app.static_folder = str(static)
    server = make_server("127.0.0.1", 0, app, threaded=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    errors = []
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            context = browser.new_context(viewport={"width": 1360, "height": 900})
            p = context.new_page()
            p.set_default_timeout(4500)
            p.on("pageerror", lambda exc: errors.append(exc.stack))
            p.on(
                "console",
                lambda m: errors.append(m.text) if m.type == "error" else None,
            )
            p.goto(f"http://127.0.0.1:{server.server_port}", wait_until="networkidle")
            yield p
            browser.close()
    finally:
        server.shutdown()
        thread.join()
    assert not errors


def button(p, action):
    return p.locator(f'[data-action="{action}"]:visible').first


@pytest.mark.parametrize("editor", [False], indirect=True)
def test_fresh_checkout_without_demo_files(editor):
    expect(editor.locator("#assetCount")).to_have_text("0")
    expect(editor.locator(".pageItem:not(.add)")).to_have_count(2)
    expect(editor.locator("#drawing [data-panel]")).to_have_count(4)
    button(editor, "divide:x").click()
    expect(editor.locator("#save")).to_contain_text("Saved")
    editor.reload(wait_until="networkidle")
    expect(editor.locator("#drawing [data-panel]")).to_have_count(5)


@pytest.mark.parametrize("editor", ["memory"], indirect=True)
def test_memory_workspace_in_browser(editor, tmp_path):
    p = editor
    expect(p.locator("#save b")).to_have_text("RAM")
    expect(p.locator("#save")).to_contain_text("Saved")
    assert "RAM only" in p.title()
    source = tmp_path / "temp.png"
    Image.new("RGBA", (40, 60), (15, 44, 155, 180)).save(source)
    p.locator("#files").set_input_files(source)
    p.locator(".asset").filter(has_text="temp.png").click()
    expect(p.locator("#save")).to_contain_text("Saved")
    p.reload(wait_until="networkidle")
    expect(p.locator(".layer").filter(has_text="temp.png")).to_have_count(1)
    button(p, "undo").click()
    expect(p.locator(".layer").filter(has_text="temp.png")).to_have_count(0)
    button(p, "redo").click()
    expect(p.locator(".layer").filter(has_text="temp.png")).to_have_count(1)
    expect(p.locator("#save")).to_contain_text("Saved")
    for width in (320, 390, 768, 1366):
        p.set_viewport_size({"width": width, "height": 820})
        expect(p.locator("#save b")).to_be_in_viewport()
        assert p.locator("header").evaluate("el=>el.scrollWidth<=el.clientWidth")
    assert not list(tmp_path.glob("*.sqlite3*"))


def drag(p, start, end):
    p.mouse.move(*start)
    p.mouse.down()
    p.mouse.move(*end, steps=9)
    p.mouse.up()


def test_shapes(editor):
    p = editor
    button(p, "tool:shape").first.click()
    handle = p.locator('#handles [data-cut="2"][data-end="a"]')
    edge1 = p.locator('#drawing [data-panel="1"] polygon').first
    edge2 = p.locator('#drawing [data-panel="2"] polygon').first
    a, b = edge1.get_attribute("points"), edge2.get_attribute("points")
    pt = handle.bounding_box()
    x, y = pt["x"] + pt["width"] / 2, pt["y"] + pt["height"] / 2
    drag(p, (x, y), (x - 48, y))
    assert edge1.get_attribute("points") != a and edge2.get_attribute("points") != b
    button(p, "undo").click()
    assert edge1.get_attribute("points") == a and edge2.get_attribute("points") == b
    button(p, "redo").click()
    button(p, "tool:shape").first.click()
    button(p, "divide:x").click()
    assert p.locator("#drawing [data-panel]").count() == 5
    button(p, "merge").click()
    assert p.locator("#drawing [data-panel]").count() == 4
    assert p.locator("#drawing [data-layer]").count() == 6
    button(p, "tab:Layouts").click()
    for name in ("nine", "dual", "full", "four", "chase"):
        button(p, "layout:" + name).click()
        assert p.locator("#drawing [data-layer]").count() == 6


def test_drag_edit_and_snap(editor):
    p = editor
    paper = p.locator("#paper").bounding_box()
    x = paper["x"] + paper["width"] / 2
    y = paper["y"] + paper["height"] * 0.18
    button(p, "tab:Elements").click()
    source = button(p, "add:speech")
    source.drag_to(
        p.locator("#paper"),
        target_position={"x": paper["width"] / 2 + 3, "y": paper["height"] * 0.18},
    )
    expect(p.locator("textarea")).to_have_value("Hey!")
    t = p.locator("#drawing [data-layer]").last
    balloon = p.locator("#drawing [data-layer]").filter(has_text="Hey!")
    b = balloon.bounding_box()
    assert abs(b["x"] + b["width"] / 2 - x) < 2
    p.mouse.move(x, y)
    p.mouse.down()
    p.mouse.move(x + 73, y + 35, steps=7)
    p.mouse.move(x - 3, y + 26, steps=4)
    assert p.locator("#handles line").count() > 0
    p.mouse.up()
    p.locator("textarea").fill("Go! & <run>")
    p.locator("textarea").blur()
    expect(p.locator("#drawing")).to_contain_text("Go! & <run>")
    p.locator("[data-prop=kind]").select_option("thought")
    p.locator("[data-prop=tail][type=number]").fill("81")
    p.locator("[data-prop=tail][type=number]").blur()
    button(p, "add:pow").click()
    expect(p.locator("textarea")).to_have_value("POW!")
    button(p, "add:narrator").click()
    expect(p.locator("textarea")).to_have_value("Meanwhile...")
    expect(p.locator("#save")).to_contain_text("Saved")
    p.reload(wait_until="networkidle")
    expect(p.locator("#drawing")).to_contain_text("Go! & <run>")
    assert t.is_visible()


def test_folder_layers_series(editor, tmp_path):
    p = editor
    folder = tmp_path / "art"
    folder.mkdir()
    Image.new("RGBA", (700, 440), (0, 255, 0, 100)).save(folder / "cutout.png")
    Image.new("RGB", (900, 420), (100, 0, 0)).save(folder / "photo.png")
    button(p, "series").click()
    button(p, "new:series").click()
    p.locator("dialog input").fill("Testing")
    p.locator("dialog button[type=submit]").click()
    p.locator("#directory").set_input_files(folder)
    expect(p.locator("#assetCount")).to_have_text("15")
    rect = p.locator("#paper").bounding_box()
    top = {"x": rect["width"] * 0.5, "y": rect["height"] * 0.2}
    for name in ["photo.png", "cutout.png"]:
        p.locator(".asset").filter(has_text=name).drag_to(
            p.locator("#paper"), target_position=top
        )
    expect(p.locator(".layer")).to_have_count(2)
    p.locator("input[data-prop=overflow]").check()
    target = p.locator("#drawing [data-layer]").last
    pos = target.get_attribute("transform")
    cx, cy = rect["x"] + top["x"], rect["y"] + top["y"]
    drag(p, (cx, cy), (cx + 15, cy + 48))
    assert target.get_attribute("transform") != pos
    button(p, "layerMenu:1").click()
    button(p, "down:1").click()
    expect(p.locator(".layer").last).to_contain_text("cutout.png")
    button(p, "page:0").click()
    p.locator(".asset").filter(has_text="photo.png").click()
    button(p, "newPage").click()
    button(p, "layout:classic").click()
    expect(p.locator("#drawing [data-panel]")).to_have_count(6)
    expect(p.locator("#save")).to_contain_text("Saved")
    p.reload(wait_until="networkidle")
    expect(button(p, "series")).to_contain_text("Testing")
    expect(p.locator(".pageItem:not(.add)")).to_have_count(3)
    button(p, "page:1").click()
    expect(p.locator(".layer")).to_have_count(2)


def test_exports(editor, tmp_path):
    p = editor
    button(p, "preview").click()
    button(p, "nextPreview").click()
    button(p, "close").click()
    for fmt in ("png", "svg", "cbz"):
        button(p, "export").click()
        with p.expect_download(timeout=30000) as event:
            button(p, "download:" + fmt).click()
        event.value.save_as(tmp_path / ("test." + fmt))
    with Image.open(tmp_path / "test.png") as img:
        assert img.size == (2000, 2680)
        assert img.getpixel((700, 400))[:3] != (255, 255, 255)
    svg = (tmp_path / "test.svg").read_text()
    ET.fromstring(svg)
    assert "data:image/png" in svg and "/static/" not in svg
    with zipfile.ZipFile(tmp_path / "test.cbz") as z:
        assert len(z.namelist()) == 6
        assert z.testzip() is None
        assert Image.open(io.BytesIO(z.read("0002.png"))).size == (2000, 2680)


def test_pdf_download(editor, tmp_path):
    from pypdf import PdfReader

    p = editor
    for fmt, count in (("pagePdf", 1), ("pdf", 6)):
        button(p, "export").click()
        with p.expect_download(timeout=30000) as event:
            button(p, "download:" + fmt).click()
        assert event.value.suggested_filename.endswith(".pdf")
        target = tmp_path / (fmt + ".pdf")
        event.value.save_as(target)
        pdf = PdfReader(target)
        assert len(pdf.pages) == count
        assert all(page.images[0].image.size == (2000, 2680) for page in pdf.pages)


def test_geometry_units(editor):
    result = editor.evaluate("""async () => {
        const {layouts,newPage,geometry,valid,leaves,applyLayout,picture}=await import('/static/model.js');
        const page=newPage('columns');
        page.gap=0;
        page.tree.a=.32;
        page.tree.b=.59;
        const [left,right]=geometry(page).panels;
        leaves(page.tree).forEach(p=>p.layers.push(picture('test')));
        applyLayout(page,'full');
        return {
            templates:Object.keys(layouts).filter(key=>valid(newPage(key))),
            top:[left.points[1],right.points[0]],
            bottom:[left.points[2],right.points[3]],
            layers:leaves(page.tree)[0].layers.length
        }
    }""")
    assert len(result["templates"]) == 12
    assert result["top"][0] == result["top"][1]
    assert result["bottom"][0] == result["bottom"][1]
    assert result["top"][0]["x"] < result["bottom"][0]["x"]
    assert result["layers"] == 2


def test_snap_units(editor):
    result = editor.evaluate("""async () => {
        const {snapBox}=await import('/static/model.js');
        const targets=[{x:0,y:0,w:100,h:100}];
        return [1,38,68,82].map(x=>snapBox({x,y:3,w:20,h:20},targets,5))
    }""")
    assert [r["dx"] for r in result] == [-1, 2, 0, -2]
    assert [r["dy"] for r in result] == [-3] * 4
    assert len(result[2]["guides"]) == 1


def test_mobile_elements_and_preview(editor):
    p = editor
    p.set_viewport_size({"width": 390, "height": 844})
    button(p, "tab:Elements").click()
    button(p, "add:pow").click()
    button(p, "inspector").click()
    expect(p.locator("textarea")).to_have_value("POW!")
    p.locator("textarea").fill("KRAK!")
    p.locator("textarea").blur()
    p.locator("#shade").click(position={"x": 10, "y": 90})
    button(p, "preview").click()
    expect(p.locator("dialog")).to_contain_text("KRAK!")
    button(p, "close").click()


def test_ui_svg_edit_and_download(editor, tmp_path):
    p = editor
    button(p, "tab:Elements").click()
    button(p, "add:pow").click()
    p.locator("textarea").fill("WHAM!")
    p.locator("textarea").blur()
    p.locator("[data-prop=spikes][type=number]").fill("17")
    p.locator("[data-prop=spikes][type=number]").blur()
    with p.expect_download() as event:
        button(p, "exportElement").click()
    svg = tmp_path / "wham.svg"
    event.value.save_as(svg)
    root = ET.parse(svg)
    ns = {"s": "http://www.w3.org/2000/svg"}
    assert root.find(".//s:text", ns).text == "WHAM!"
    assert len(root.find(".//s:polygon", ns).attrib["points"].split()) == 34
    p.locator("[data-prop=kind]").select_option("narrator")
    expect(p.locator("textarea")).to_have_value("WHAM!")
    button(p, "undo").click()
    expect(p.locator("[data-prop=kind]")).to_have_value("pow")


def test_chapters_and_filing(editor):
    p = editor
    button(p, "chapters").click()
    button(p, "newChapter").click()
    p.locator("dialog input[name=name]").fill("The escape")
    p.locator("dialog input[value='4']").check()
    p.locator("dialog button[type=submit]").click()
    expect(button(p, "chapters")).to_contain_text("The escape")
    button(p, "scope:chapter").click()
    expect(p.locator("#assetCount")).to_have_text("3")
    button(p, "scope:panel").click()
    expect(p.locator("#assetCount")).to_have_text("2")
    button(p, "organize").click()
    p.locator("#fileImages input[value=skyline]").check()
    p.locator("#filePanel").select_option("0")
    p.locator("#fileImages input[value=caller]").check()
    p.locator("#filePage").select_option("-1")
    p.locator("#fileImages input[value=akira]").check()
    p.locator("dialog button[type=submit]").click()
    expect(p.locator("#assetCount")).to_have_text("3")
    expect(p.locator("#drawing [data-layer]")).to_have_count(3)
    button(p, "panelMenu").click()
    button(p, "select:0").click()
    expect(p.locator("#assetCount")).to_have_text("2")
    expect(p.locator("#libraryGrid")).to_contain_text("caller.png")
    button(p, "scope:page").click()
    expect(p.locator("#assetCount")).to_have_text("5")
    button(p, "scope:chapter").click()
    expect(p.locator("#assetCount")).to_have_text("6")
    expect(p.locator("#libraryGrid")).to_contain_text("akira.png")
    expect(p.locator("#save")).to_contain_text("Saved")
    p.reload(wait_until="networkidle")
    expect(button(p, "chapters")).to_contain_text("The escape")
    button(p, "scope:chapter").click()
    expect(p.locator("#assetCount")).to_have_text("6")
    button(p, "pageMenu").click()
    button(p, "earlier").click()
    button(p, "tab:Layouts").click()
    button(p, "layout:full").click()
    button(p, "tab:Images").click()
    button(p, "scope:panel").click()
    expect(p.locator("#assetCount")).to_have_text("5")
    button(p, "chapters").click()
    button(p, "moveChapter").click()
    button(p, "moveTo:0").click()
    expect(button(p, "chapters")).to_contain_text("Chapter 1")
    expect(p.locator("#assetCount")).to_have_text("5")


def test_overflow_rider_rotation_and_motion(editor):
    p = editor
    button(p, "page:4").click()
    expect(p.locator(".layer.active")).to_contain_text("rider.png")
    expect(p.locator("input[data-prop=overflow]")).to_be_checked()
    image = p.locator('#drawing image[href$="rider.png"]')
    assert image.evaluate("e=>e.closest('[clip-path]')===null")
    b = image.bounding_box()
    center = (b["x"] + b["width"] / 2, b["y"] + b["height"] / 2)
    p.mouse.move(*center)
    p.mouse.down()
    for dx, dy, angle in [
        (61, 2, 0),
        (63, 35, 30),
        (44, 45, 45),
        (32, 56, 60),
        (1, 60, 90),
    ]:
        p.mouse.move(center[0] + dx, center[1] + dy, steps=3)
        expect(p.locator("#handles [data-angle]")).to_have_attribute(
            "data-angle", str(angle)
        )
    p.keyboard.down("Alt")
    p.mouse.move(center[0] + 2, center[1] + 58)
    expect(p.locator("#handles [data-angle]")).to_have_count(0)
    p.mouse.up()
    p.keyboard.up("Alt")
    b = image.bounding_box()
    handle = p.locator("#handles [data-rotate]").bounding_box()
    x = handle["x"] + handle["width"] / 2
    y = handle["y"] + handle["height"] / 2
    cy = b["y"] + b["height"] / 2
    drag(p, (x, y), (x + (cy - y) * 0.71, cy - (cy - y) * 0.69))
    expect(p.locator("input[data-prop=rotation][type=number]")).to_have_value("45")
    button(p, "angle:60").click()
    expect(p.locator("input[data-prop=rotation][type=number]")).to_have_value("60")
    slider = p.locator("input[data-prop=rotation][type=range]")
    slider.evaluate(
        "el=>{el.value='32';el.dispatchEvent(new Event('input',{bubbles:true}))}"
    )
    expect(p.locator("input[data-prop=rotation][type=number]")).to_have_value("30")
    p.locator("input[data-prop=overflow]").uncheck()
    assert image.evaluate("e=>!!e.closest('[clip-path]')")


def test_angle_stops_and_dividers(editor):
    result = editor.evaluate("""async ()=>{
      const {newPage,geometry,moveCut,angleOf,snapAngle,valid}=await import('/static/model.js');
      const checks=[];
      for(const angle of [0,30,45,60,90]){
        const page=newPage(angle<=45?'duo':'columns');
        const vertical=page.tree.axis==='x';
        const {rails}=geometry(page).cuts[0];
        const s=vertical?1/Math.tan(angle*Math.PI/180):Math.tan(angle*Math.PI/180);
        const shift=s*(vertical?1292/952:952/1292)/2;
        page.tree.a=.5-shift;
        const cut=geometry(page).cuts[0];
        const drag={cut,a:page.tree.a,b:page.tree.b,end:'b',start:cut.q};
        const pt={x:rails[1][0].x+(vertical?952*(.5+shift)+6:0),y:rails[1][0].y+(vertical?0:1292*(.5+shift)+6)};
        moveCut(page,drag,pt,true);
        const {p,q}=geometry(page).cuts[0];
        checks.push([angle,angleOf(p,q),valid(page)]);
        moveCut(page,drag,pt,false);
        const free=geometry(page).cuts[0];
        if(Math.abs(angleOf(free.p,free.q)-angle)<.1)throw Error('Alt bypass failed')
      }
      return [checks,[-179,-119,-92,-61,-45,-32,4,16,28,48,57,88,133].map(a=>snapAngle(a))];
    }""")
    for desired, actual, valid in result[0]:
        assert valid and actual == pytest.approx(desired, abs=1e-7)
    assert result[1] == [-180, -120, -90, -60, -45, -30, 0, None, 30, 45, 60, 90, 135]


def test_demo_upgrade_preserves_edits(editor):
    result = editor.evaluate("""async ()=>{
        const {starter,updateSample}=await import('/static/model.js');
        const doc=starter();delete doc.sampleVersion;
        const page=doc.series[0].issues[0].pages[4];
        delete page.chapter;
        page.tree.children[0].layers[0].y=.5;
        const layers=page.tree.children[1].layers;
        layers.pop();
        layers[0].x=.7;
        const skipped=!updateSample(doc);
        layers[0].x=.5;
        const updated=updateSample(doc);
        const asset=layers.pop();
        return [skipped,updated,asset.asset,asset.overflow,updateSample(doc)]
    }""")
    assert result == [True, True, "rider", True, False]


def test_drag_panel_endpoint_and_bypass(editor):
    p = editor
    button(p, "tool:shape").first.click()
    handle = p.locator('#handles [data-cut="2"][data-end="a"]')
    fixed = p.locator('#handles [data-cut="2"][data-end="b"]')

    def center(el):
        b = el.bounding_box()
        return b["x"] + b["width"] / 2, b["y"] + b["height"] / 2

    x, y = center(handle)
    fixed_x, fixed_y = center(fixed)
    p.mouse.move(x, y)
    p.mouse.down()
    p.mouse.move(fixed_x + 4, y, steps=6)
    expect(p.locator("#handles [data-angle]")).to_have_attribute("data-angle", "90")
    assert center(handle)[0] == pytest.approx(fixed_x, abs=0.1)
    p.mouse.move(fixed_x + (fixed_y - y) + 4, y, steps=6)
    expect(p.locator("#handles [data-angle]")).to_have_attribute("data-angle", "45")
    assert center(handle)[0] == pytest.approx(fixed_x + fixed_y - y, abs=0.1)
    p.keyboard.down("Alt")
    p.mouse.move(fixed_x + 5, y)
    expect(p.locator("#handles [data-angle]")).to_have_count(0)
    assert abs(center(handle)[0] - fixed_x) > 3
    p.mouse.up()
    p.keyboard.up("Alt")


def drawing_layers(p):
    return p.locator("#drawing [data-layer]").evaluate_all("""els=>Object.fromEntries(
        els.map(e=>[e.dataset.layer, [e.getAttribute('transform'),
        e.querySelector('image')?.getAttribute('width'),e.querySelector('image')?.getAttribute('height')]])
    )""")


@pytest.mark.parametrize("axis", ["x", "y"])
def test_split_preserves_crop_and_overflow(editor, axis):
    from PIL import ImageChops

    p = editor
    button(p, "flipX").click()
    p.locator("[data-prop=scale][type=number]").fill("122")
    p.locator("[data-prop=scale][type=number]").blur()
    button(p, "angle:30").click()
    button(p, "tool:shape").first.click()
    before = drawing_layers(p)

    def capture():
        raw = p.locator("#paper").screenshot(style="#handles{display:none !important}")
        return Image.open(io.BytesIO(raw)).convert("RGB")

    original = capture()
    button(p, "divide:" + axis).click()
    divided = drawing_layers(p)
    assert len(divided) == len(before) + 1
    assert all(divided[key] == value for key, value in before.items())
    assert p.locator('#drawing image[href$="vrooom.png"]').count() == 1
    assert p.locator('#drawing image[href$="overdrive.png"]').count() == 2
    delta = ImageChops.difference(original, capture())
    # A new SVG clip can change the rounding of a few antialiased edge pixels.
    diff = delta.point(lambda channel: max(0, channel - 4)).getbbox()
    assert diff is not None
    # Only the strip occupied by the gutter and its two borders should change.
    coord = 0 if axis == "x" else 1
    assert diff[coord + 2] - diff[coord] < 20
    cut = p.locator('#handles [data-cut="3"][data-end="a"]').bounding_box()
    x, y = cut["x"] + cut["width"] / 2, cut["y"] + cut["height"] / 2
    drag(p, (x, y), (x + 60, y + 60))
    assert drawing_layers(p) == divided
    expect(p.locator("#save")).to_contain_text("Saved")
    p.reload(wait_until="networkidle")
    assert drawing_layers(p) == divided
    button(p, "tool:shape").first.click()
    button(p, "merge").click()
    assert drawing_layers(p) == before
    assert ImageChops.difference(original, capture()).getbbox() is None


def test_split_child_editing_and_nested_roundtrip(editor):
    p = editor
    button(p, "page:4").click()
    original = drawing_layers(p)
    button(p, "tool:shape").first.click()
    button(p, "divide:x").click()
    assert p.locator('#drawing image[href$="rider.png"]').count() == 1
    expect(p.locator(".layer.active")).to_contain_text("rider.png")
    first = drawing_layers(p)
    button(p, "divide:y").click()
    assert len(drawing_layers(p)) == len(first) + 1
    button(p, "merge").click()
    assert drawing_layers(p) == first
    button(p, "merge").click()
    assert drawing_layers(p) == original
    button(p, "divide:x").click()
    button(p, "panelMenu").click()
    button(p, "select:1").click()
    button(p, "fill").click()
    crops = p.locator('#drawing image[href$="downtown.png"]')
    assert crops.count() == 2
    transforms = crops.evaluate_all(
        "els=>els.map(e=>e.parentNode.getAttribute('transform'))"
    )
    assert transforms[0] != transforms[1]
    button(p, "undo").click()
    assert crops.evaluate_all(
        "els=>els.every(e=>e.parentNode.getAttribute('transform')===els[0].parentNode.getAttribute('transform'))"
    )


def test_recover_old_split_keeps_manual_overlays(editor):
    p = editor
    api = p.url + "api/workspace"
    response = p.request.get(api).json()
    doc = response["document"]
    page = doc["series"][0]["issues"][0]["pages"][1]
    page["layout"] = "custom"
    old = page["tree"]["children"][0]
    old["layers"][1]["x"] = 1.4
    page["tree"]["children"][0] = {
        "axis": "x",
        "a": 0.5,
        "b": 0.4,
        "children": [old, {"id": "empty", "layers": []}],
    }
    assert p.request.put(
        api, data={"revision": response["revision"], "document": doc}
    ).ok
    p.reload(wait_until="networkidle")
    old_state = drawing_layers(p)
    button(p, "restoreSplit").click()
    repaired = drawing_layers(p)
    assert len(repaired) == len(old_state) + 1
    assert [key for key in old_state if old_state[key] != repaired[key]] == [
        old["layers"][0]["id"]
    ]
    assert p.locator('#drawing image[href$="skyline.png"]').count() == 2
    expect(p.locator("[data-action=restoreSplit]")).to_have_count(0)
    button(p, "undo").click()
    assert drawing_layers(p) == old_state
    button(p, "redo").click()
    assert drawing_layers(p) == repaired


def test_split_keeps_stacking_and_duplicate_merges(editor):
    result = editor.evaluate("""async ()=>{
        const {newPage,divide,mergePair,picture,element,demo,duplicatePage,leaves}=await import('/static/model.js');
        const {art}=await import('/static/render.js');
        const assets=new Map(demo.map(a=>[a.id,a]));
        const page=newPage('full');
        page.tree.ink='#abcdef';
        page.tree.stroke=8;
        page.tree.layers=[
          picture('skyline'),
          element('speech',{x:.2,y:.3}),
          picture('rider',{x:.51,y:.55}),
          picture('downtown',{opacity:.3,rotation:25}),
          picture('caller',{hidden:true}),
        ];
        const layers=page.tree.layers.map(l=>({...l}));
        const order=p=>{
            const el=document.createElementNS('http://www.w3.org/2000/svg','svg');
            el.innerHTML=art(p,assets,'demo');
            return [...el.querySelectorAll('[data-layer]')].map(g=>g.querySelector('image')?.getAttribute('href').split('/').pop()??'speech');
        };
        divide(page,0,'x');
        divide(page,1,'y');
        const duplicate=duplicatePage(page);
        const isIndependent=leaves(duplicate.tree).flatMap(p=>p.layers).every(l=>!layers.some(a=>a.id===l.id));
        const style=leaves(duplicate.tree).every(n=>n.ink==='#abcdef'&&n.stroke===8);
        const splitOrder=order(duplicate);
        mergePair(duplicate,duplicate.tree.children[1]);
        mergePair(duplicate,duplicate.tree);
        return [splitOrder,order(duplicate),duplicate.tree.layers.length,isIndependent,style];
    }""")
    assert result == [
        ["skyline.png"] * 3 + ["speech", "rider.png"] + ["downtown.png"] * 3,
        ["skyline.png", "speech", "rider.png", "downtown.png"],
        5,
        True,
        True,
    ]


def test_history_survives_reload_and_branches(editor):
    p = editor
    expect(button(p, "undo")).to_be_disabled()
    expect(button(p, "redo")).to_be_disabled()
    before = drawing_layers(p)
    button(p, "tool:shape").first.click()
    button(p, "divide:x").click()
    split = drawing_layers(p)
    button(p, "flipX").click()
    flipped = drawing_layers(p)
    button(p, "angle:45").click()
    rotated = drawing_layers(p)
    assert len(split) == len(before) + 1 and split != flipped and flipped != rotated
    p.keyboard.press("Control+z")
    assert drawing_layers(p) == flipped
    expect(button(p, "redo")).to_be_enabled()
    expect(p.locator("#save")).to_contain_text("Saved")
    p.reload(wait_until="networkidle")
    expect(button(p, "undo")).to_be_enabled()
    expect(button(p, "redo")).to_be_enabled()
    button(p, "history").click()
    expect(button(p, "jump:2")).to_have_attribute("aria-current", "step")
    expect(button(p, "jump:1")).to_contain_text("Split panel vertically")
    expect(button(p, "jump:3")).to_contain_text("Rotate layer")
    button(p, "jump:0").click()
    assert drawing_layers(p) == before
    expect(button(p, "undo")).to_be_disabled()
    p.keyboard.press("Control+Shift+z")
    assert drawing_layers(p) == split
    p.keyboard.press("Control+y")
    assert drawing_layers(p) == flipped
    button(p, "redo").click()
    assert drawing_layers(p) == rotated
    button(p, "undo").click()
    button(p, "angle:0").click()
    expect(button(p, "redo")).to_be_enabled()
    button(p, "angle:60").click()
    expect(button(p, "redo")).to_be_disabled()
    expect(p.locator("#save")).to_contain_text("Saved")
    p.reload(wait_until="networkidle")
    expect(button(p, "redo")).to_be_disabled()
    button(p, "history").click()
    expect(p.locator(".steps button")).to_have_count(4)
    button(p, "jump:1").click()
    assert drawing_layers(p) == split


def test_history_groups_controls_and_drag(editor):
    p = editor
    button(p, "tab:Elements").click()
    button(p, "add:narrator").click()
    text = p.locator("textarea")
    text.fill("New")
    text.press_sequentially(" caption")
    expect(p.locator("#save")).to_contain_text("Saved")
    text.blur()
    scale = p.locator("[data-prop=scale][type=range]")
    scale.evaluate("""el=>{
      for (const n of [101,106,110,115,120]){
        el.value=n;
        el.dispatchEvent(new Event('input',{bubbles:true}));
      }
      el.dispatchEvent(new Event('change',{bubbles:true}));
    }""")
    b = p.locator("#drawing [data-layer]").filter(has_text="New caption").bounding_box()
    x, y = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
    drag(p, (x, y), (x + 44, y + 30))
    button(p, "history").click()
    expect(p.locator(".steps button")).to_have_count(5)
    expect(button(p, "jump:4")).to_contain_text("Move layer")
    button(p, "jump:2").click()
    expect(p.locator("input[data-prop=scale][type=number]")).to_have_value("100")
    expect(text).to_have_value("New caption")
    button(p, "undo").click()
    expect(text).to_have_value("Meanwhile...")
    button(p, "redo").click()
    expect(text).to_have_value("New caption")


def test_history_across_issues_and_chapters(editor):
    p = editor
    button(p, "issues").click()
    button(p, "new:issues").click()
    p.locator("dialog button[type=submit]").click()
    button(p, "newPage").click()
    button(p, "chapters").click()
    button(p, "newChapter").click()
    p.locator("dialog input[name=name]").fill("The turn")
    p.locator("dialog button[type=submit]").click()
    button(p, "issues").click()
    button(p, "switchissues:0").click()
    button(p, "angle:45").click()
    button(p, "history").click()
    button(p, "jump:1").click()
    expect(button(p, "issues")).to_contain_text("Issue 02")
    expect(p.locator(".pageItem:not(.add)")).to_have_count(2)
    button(p, "history").click()
    button(p, "jump:4").click()
    expect(button(p, "issues")).to_contain_text("Issue 01")
    button(p, "issues").click()
    button(p, "switchissues:1").click()
    expect(button(p, "chapters")).to_contain_text("The turn")
    expect(p.locator(".pageItem:not(.add)")).to_have_count(4)
    button(p, "history").click()
    button(p, "jump:0").click()
    expect(button(p, "issues")).to_contain_text("Issue 01")
    expect(button(p, "redo")).to_be_enabled()


def test_history_limit_and_reversible_delta(editor):
    result = editor.evaluate("""async()=>{
      const {EditHistory}=await import('/static/history.js');
      const {starter}=await import('/static/model.js');
      const doc=starter();
      const focus={series:0,issue:0,page:1,pi:0,li:0};
      let h=new EditHistory();
      for(let i=1;i<=1010;i++){
        // Resume a workspace saved at the previous 100-edit limit.
        if(i===101) h=new EditHistory(JSON.parse(JSON.stringify(h.serialize())));
        const initial=h.begin(doc,focus);
        doc.series[0].issues[0].pages[1].margin=i;
        h.record(initial,doc,focus,'Change margin','Page 1');
      }
      const serialized=JSON.stringify(h.serialize());
      const reloaded=new EditHistory(JSON.parse(serialized));
      const first=reloaded.jump(doc,0);
      const last=reloaded.jump(first.doc,1000);
      return [reloaded.entries.length,first.doc.series[0].issues[0].pages[1].margin,
        last.doc.series[0].issues[0].pages[1].margin,serialized.includes('skyline')];
    }""")
    assert result == [1000, 10, 1010, False]


def test_responsive_layout_and_rotation(editor):
    p = editor

    def resize(width, height):
        p.set_viewport_size({"width": width, "height": height})
        p.evaluate(
            "()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())))"
        )

    for w, h in [
        (320, 568),
        (390, 844),
        (568, 320),
        (640, 360),
        (844, 390),
        (915, 412),
        (768, 1024),
        (861, 720),
        (1024, 768),
        (1366, 768),
        (1920, 1080),
    ]:
        resize(w, h)
        problems = p.evaluate("""()=>{
            const q=s=>document.querySelector(s),r=s=>q(s).getBoundingClientRect();
            const v=r('#viewport'),p=r('#paper'),t=r('#toolbar');
            const issues=[];
            if(p.top<v.top-1||p.left<v.left-1||p.bottom>v.bottom+1||p.right>v.right+1)issues.push('Page not fully visible');
            if(p.top<t.bottom && p.left<t.right)issues.push('Toolbar overlap');
            if(p.height<200)issues.push('Page too small');
            for(const s of ['header','#toolbar','#mobilebar','#inspector','#library'])if(q(s).scrollWidth>q(s).clientWidth+2)issues.push(s);
            return issues;
        }""")
        assert not problems, (w, h, problems)
    button(p, "history").click()
    resize(568, 320)
    expect(p.locator("#menu")).to_be_hidden()
    button(p, "tab:Images").click()
    button(p, "image:skrrrt").click()
    expect(p.locator('#drawing image[href$="skrrrt.png"]')).to_have_count(1)
    button(p, "inspector").click()
    resize(1280, 720)
    resize(390, 844)
    expect(p.locator("#shade")).to_be_hidden()
    expect(p.locator("#inspector")).to_be_hidden()


def test_history_scroll_and_jump_at_capacity(editor):
    p = editor
    p.evaluate("""async()=>{
        const {EditHistory}=await import('/static/history.js');
        const packet=await (await fetch('/api/workspace')).json();
        const doc=packet.document;
        delete doc.editHistory;
        const h=new EditHistory(),focus={series:0,issue:0,page:1,pi:3,li:0};
        for(let i=0;i<1000;i++){
          const start=h.begin(doc,focus);
          doc.series[0].issues[0].pages[1].margin=i%2?32:34;
          h.record(start,doc,focus,'Edit '+i,'Page 1');
        }
        doc.editHistory=h.serialize();
        const reply=await fetch('/api/workspace',{method:'PUT',headers:{'Content-Type':'application/json'},
           body:JSON.stringify({revision:packet.revision,document:doc})});
        if(!reply.ok)throw Error('Failed to set up edit history');
    }""")
    p.reload(wait_until="networkidle")
    button(p, "history").click()
    expect(button(p, "jump:1000")).to_have_attribute("aria-current", "step")
    assert p.locator(".steps button").count() < 30
    p.locator(".steps").evaluate("e=>e.scrollTop=e.scrollHeight")
    button(p, "jump:0").click()
    expect(button(p, "undo")).to_be_disabled()
    button(p, "history").click()
    expect(button(p, "jump:0")).to_have_attribute("aria-current", "step")
    button(p, "jump:0").press("Home")
    button(p, "jump:1000").press("Enter")
    expect(button(p, "redo")).to_be_disabled()


def test_export_reuses_visible_source_pixels_only(editor, tmp_path):
    import base64

    p = editor
    large = Image.new("RGB", (4096, 3072), "red")
    large.paste("blue", (2048, 1536, 4096, 3072))
    raw = io.BytesIO()
    large.save(raw, "PNG")
    asset = p.request.post(
        p.url + "api/assets",
        multipart={
            "file": {
                "name": "large.png",
                "mimeType": "image/png",
                "buffer": raw.getvalue(),
            }
        },
    ).json()
    center = p.evaluate(
        """async id=>{
      const {newPage,picture,leaves,geometry}=await import('/static/model.js');
      const data=await(await fetch('/api/workspace')).json();
      const page=newPage('nine'), nodes=leaves(page.tree);
      page.chapter=data.document.series[0].issues[0].chapters[0].id;
      nodes[0].layers.push(picture(id,{scale:2,rotation:90,flipX:true}));
      nodes[1].layers.push(picture(id,{scale:1.3,rotation:31,flipY:true}));
      nodes[2].layers.push(picture(id,{x:8}),picture(id,{hidden:true}));
      nodes[3].layers.push(picture(id,{scale:.32,x:1.08,overflow:true}));
      data.document.series[0].issues[0].pages[1]=page;
      const reply=await fetch('/api/workspace',{method:'PUT',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({document:data.document,revision:data.revision})});
      if(!reply.ok)throw Error('Failed to set up artwork');
      const panel=geometry(page).panels[0];
      return [Math.round(panel.cx*2),Math.round(panel.cy*2)];
    }""",
        asset["id"],
    )
    p.reload(wait_until="networkidle")
    for fmt in ["svg", "png"]:
        button(p, "export").click()
        with p.expect_download(timeout=20000) as event:
            button(p, "download:" + fmt).click()
        event.value.save_as(tmp_path / ("crop." + fmt))
    root = ET.parse(tmp_path / "crop.svg")
    images = root.findall(".//{http://www.w3.org/2000/svg}image")
    assert len(images) == 3
    bitmaps = [
        Image.open(io.BytesIO(base64.b64decode(img.attrib["href"].split(",")[1])))
        for img in images
    ]
    assert all(max(bitmap.size) < 1150 for bitmap in bitmaps)
    assert bitmaps[1].getchannel("A").getextrema() == (0, 255)
    assert bitmaps[2].width > 300
    with Image.open(tmp_path / "crop.png") as bitmap:
        x, y = center
        assert bitmap.getpixel((x - 60, y - 60))[:3] == (0, 0, 255)
        assert bitmap.getpixel((x + 60, y + 60))[:3] == (255, 0, 0)
        assert bitmap.size == (2000, 2680)
    assert p.request.get(p.url + "media/" + asset["id"]).body() == raw.getvalue()


def test_split_is_visible_and_merge_keeps_selected_crop(editor):
    p = editor
    expect(button(p, "divide:x")).to_be_in_viewport()
    expect(button(p, "divide:y")).to_be_in_viewport()
    p.locator("#inspector").evaluate("el=>el.scrollTop=el.scrollHeight")
    expect(button(p, "divide:x")).to_be_in_viewport()
    button(p, "divide:x").click()
    expect(p.locator("#drawing [data-panel]")).to_have_count(5)
    crops = p.locator('#drawing image[href$="overdrive.png"]')
    expect(crops).to_have_count(2)
    button(p, "panelMenu").click()
    button(p, "select:4").click()
    p.locator(".layer").filter(has_text="overdrive.png").click()
    button(p, "angle:30").click()
    expected = crops.last.evaluate("el=>el.parentNode.getAttribute('transform')")
    assert "rotate(30)" in expected
    button(p, "merge").click()
    expect(crops).to_have_count(1)
    assert (
        crops.first.evaluate("el=>el.parentNode.getAttribute('transform')") == expected
    )
    expect(p.locator('#drawing image[href$="vrooom.png"]')).to_have_count(1)
    expect(p.locator(".layer.active")).to_contain_text("overdrive.png")
    button(p, "undo").click()
    expect(crops).to_have_count(2)
    button(p, "redo").click()
    expect(crops).to_have_count(1)
    expect(p.locator("#save")).to_contain_text("Saved")
    p.reload(wait_until="networkidle")
    expect(crops).to_have_count(1)
    assert (
        crops.first.evaluate("el=>el.parentNode.getAttribute('transform')") == expected
    )


def test_split_from_mobile_properties(editor):
    p = editor
    for width, height in [(390, 844), (568, 320)]:
        p.set_viewport_size({"width": width, "height": height})
        button(p, "inspector").click()
        expect(
            p.get_by_role("button", name="Split panel into rows")
        ).to_be_in_viewport()
        button(p, "divide:y").click()
        expect(p.locator("#inspector")).to_be_hidden()
        expect(p.locator("#drawing [data-panel]")).to_have_count(5)
        button(p, "undo").click()
        expect(p.locator("#drawing [data-panel]")).to_have_count(4)


def test_merge_independent_panels_preserves_unique_art(editor):
    result = editor.evaluate("""async()=>{
      const {newPage,picture,element,mergePair}=await import('/static/model.js');
      return [0,1].map(index=>{
        const page=newPage('duo'), [a,b]=page.tree.children;
        a.layers=[picture('skyline',{scale:1.4}),element('speech'),picture('throttle')];
        b.layers=[picture('skyline',{scale:1.2,rotation:45}),element('narrator'),picture('rider')];
        a.files=['caller'];b.files=['pursuit'];
        mergePair(page,page.tree,page.tree.children[index]);
        return {
          layers:page.tree.layers.map(l=>l.asset||l.kind).sort(),
          chosen:page.tree.layers.find(l=>l.asset==='skyline').scale,
          files:page.tree.files.sort()
        };
      });
    }""")
    assert [pair["chosen"] for pair in result] == [1.4, 1.2]
    for pair in result:
        assert pair["layers"] == ["narrator", "rider", "skyline", "speech", "throttle"]
        assert pair["files"] == ["caller", "pursuit"]


def test_merge_preserves_intentional_layers_order_and_position(editor):
    result = editor.evaluate("""async()=>{
      const {newPage,divide,mergePair,picture,element,geometry,layerBox,applyLayout}=await import('/static/model.js');
      const p=newPage('full');
      p.tree.layers=[picture('skyline'),picture('rider',{overflow:false}),picture('rider',{x:.8,scale:.3})];
      divide(p,0,'x');
      const [left,right]=p.tree.children;
      left.layers.reverse();
      const text=element('narrator',{x:.4,y:.4});
      right.layers.push(text);
      const oldBounds=layerBox(text,geometry(p).panels[1]);
      mergePair(p,p.tree,left);
      const newBounds=layerBox(text,geometry(p).panels[0]);
      const layers=p.tree.layers.map(l=>[l.asset||l.kind,l.overflow]);
      const q=newPage('full');
      q.tree.layers=[picture('skyline')];
      divide(q,0,'x');
      const second=q.tree.children[1];second.ink='#123456';second.stroke=12;
      mergePair(q,q.tree,second);
      const style=[q.tree.ink,q.tree.stroke];
      divide(q,0,'x'); divide(q,0,'y');applyLayout(q,'full');
      return {layers,oldBounds,newBounds,style,count:q.tree.layers.length};
    }""")
    assert result["layers"] == [
        ["rider", False],
        ["skyline", False],
        ["rider", True],
        ["narrator", True],
    ]
    assert result["oldBounds"] == result["newBounds"]
    assert result["style"] == ["#123456", 12]
    assert result["count"] == 1


def test_transparent_cutout_does_not_steal_panel_selection(editor):
    p = editor
    button(p, "page:4").click()
    rider = p.locator('#drawing image[href$="rider.png"]')
    p.wait_for_load_state("networkidle")
    for u, v, name in [
        (0.1, 0.04, "interceptor.png"),
        (0.94, 0.75, "downtown.png"),
        (0.5, 0.5, "rider.png"),
    ]:
        b = rider.bounding_box()
        p.mouse.click(b["x"] + u * b["width"], b["y"] + v * b["height"])
        expect(p.locator(".layer.active")).to_contain_text(name)


def test_history_keys_do_not_edit_comic(editor):
    p = editor
    button(p, "flipX").click()
    button(p, "flipY").click()
    button(p, "undo").click()
    before = drawing_layers(p)
    button(p, "history").click()
    expect(button(p, "jump:1")).to_be_focused()
    for key in ["ArrowLeft", "Delete", "ArrowDown", "ArrowUp"]:
        p.keyboard.press(key)
    assert drawing_layers(p) == before
    expect(button(p, "redo")).to_be_enabled()
    expect(button(p, "jump:1")).to_be_focused()


def test_two_finger_drag_has_single_undo(editor):
    p = editor
    before = drawing_layers(p)
    paper = p.locator("#paper").bounding_box()
    x, y = paper["x"] + paper["width"] * 0.5, paper["y"] + paper["height"] * 0.85
    cdp = p.context.new_cdp_session(p)

    def touch(kind, *coords):
        cdp.send(
            "Input.dispatchTouchEvent",
            {
                "type": kind,
                "touchPoints": [
                    {"x": px, "y": py, "id": i + 1} for i, (px, py) in enumerate(coords)
                ],
            },
        )

    touch("touchStart", (x, y))
    touch("touchMove", (x + 45, y))
    touch("touchStart", (x + 45, y), (x - 55, y))
    touch("touchEnd")
    expect(button(p, "undo")).to_be_enabled()
    assert drawing_layers(p) != before
    button(p, "undo").click()
    assert drawing_layers(p) == before
    expect(button(p, "undo")).to_be_disabled()


def test_browsing_in_other_tab_does_not_prevent_saving(editor):
    p = editor
    other = p.context.new_page()
    other.goto(p.url, wait_until="networkidle")
    revision = p.request.get(p.url + "api/workspace").json()["revision"]
    button(other, "page:2").click()
    button(other, "snap").click()
    other.wait_for_timeout(600)
    assert p.request.get(p.url + "api/workspace").json()["revision"] == revision
    button(p, "flipX").click()
    expect(p.locator("#save")).to_contain_text("Saved")
    assert p.request.get(p.url + "api/workspace").json()["revision"] == revision + 1
    other.close()


def test_reordering_large_issues_stays_compact(editor):
    result = editor.evaluate("""async()=>{
      const {EditHistory}=await import('/static/history.js');
      const {starter,duplicatePage}=await import('/static/model.js');
      const doc=starter(),pages=doc.series[0].issues[0].pages;
      const h=new EditHistory(),focus={series:0,issue:0,page:1};
      while(pages.length<100)pages.push(duplicatePage(pages[1]));
      const order=d=>d.series[0].issues[0].pages.map(p=>p.id).join();
      const before=order(doc);
      for(let i=0;i<180;i++){
        const start=h.begin(doc,focus);
        pages.splice(1,0,pages.pop());
        h.record(start,doc,focus,'Move page','Page 1');
      }
      const history=JSON.stringify(h.serialize());
      const saved=new EditHistory(JSON.parse(history));
      const original=saved.jump(doc,0);
      const final=saved.jump(original.doc,180);
      return [history.length,before===order(original.doc),order(doc)===order(final.doc)];
    }""")
    assert result[0] < 250000
    assert result[1:] == [True, True]
