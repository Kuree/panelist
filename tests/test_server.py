import io

from PIL import Image

from panelist.server import create_app, import_directory


def test_revision_and_restart(tmp_path):
    client = create_app(tmp_path).test_client()
    packet = {"revision": 0, "document": {"series": [{"name": "Ink"}]}}
    assert client.put("/api/workspace", json=packet).json == {"revision": 1}
    assert client.put("/api/workspace", json=packet).status_code == 409
    assert (
        client.put(
            "/api/workspace", json=packet, headers={"Origin": "http://foreign.test"}
        ).status_code
        == 403
    )
    assert client.put("/api/workspace", json={}).status_code == 400
    again = create_app(tmp_path).test_client().get("/api/workspace").json
    assert again["document"] == packet["document"]


def test_image_storage(tmp_path):
    client = create_app(tmp_path).test_client()
    buff = io.BytesIO()
    Image.new("RGBA", (800, 600), (10, 255, 20, 70)).save(buff, "PNG")
    raw = buff.getvalue()
    for _ in range(2):
        response = client.post(
            "/api/assets", data={"file": (io.BytesIO(raw), "pic.png")}
        )
        assert response.status_code == 201
        asset = response.json
        assert asset["alpha"] and asset["width"] == 800
    assert len(client.get("/api/workspace").json["assets"]) == 1
    url = "/media/" + asset["id"]
    assert client.get(url).data == raw
    thumb = Image.open(io.BytesIO(client.get(url + "?thumb").data))
    assert thumb.size == (400, 300)
    assert thumb.getpixel((0, 0))[3] == 70
    fake = {"file": (io.BytesIO(b"<svg/>"), "pic.png")}
    assert client.post("/api/assets", data=fake).status_code == 400


def test_import_dir(tmp_path):
    app = create_app(tmp_path)
    album = tmp_path / "folder"
    album.mkdir()
    Image.new("RGB", (80, 50)).save(album / "a.jpg")
    Image.new("RGB", (40, 40)).save(album / "b.PNG")
    with app.app_context():
        import_directory(tmp_path)
    items = app.test_client().get("/api/workspace").json["assets"]
    assert len(items) == 2 and all(a["folder"] == "folder" for a in items)


def test_pdf_pages_and_validation(tmp_path):
    from pypdf import PdfReader

    client = create_app(tmp_path).test_client()
    assert client.post("/api/pdf").status_code == 400
    assert (
        client.post(
            "/api/pdf", data={"page": (io.BytesIO(b"bad"), "a.jpg")}
        ).status_code
        == 400
    )

    def page(color):
        stream = io.BytesIO()
        Image.new("RGB", (2000, 2680), color).save(stream, "JPEG")
        stream.seek(0)
        return stream, "p.jpg"

    response = client.post(
        "/api/pdf", data={"page": [page("red"), page("blue")], "title": "My issue"}
    )
    assert response.mimetype == "application/pdf"
    reader = PdfReader(io.BytesIO(response.data))
    assert reader.metadata.title == "My issue"
    assert len(reader.pages) == 2 and float(reader.pages[0].mediabox.width) == 480
    pixels = [p.images[0].image.getpixel((0, 0)) for p in reader.pages]
    assert pixels[0][0] > 250 and pixels[1][2] > 250


def test_port_options(monkeypatch):
    import pytest

    from panelist.server import parse_args

    monkeypatch.delenv("PORT", raising=False)
    assert parse_args([]).port == 8000
    monkeypatch.setenv("PORT", "9090")
    assert parse_args([]).port == 9090
    assert parse_args(["--port", "8088"]).port == 8088
    assert parse_args(["-p", "65535"]).port == 65535
    for invalid in ("0", "65536", "-1", "bad"):
        with pytest.raises(SystemExit):
            parse_args(["--port", invalid])


def test_host_binding_and_local_forwarding(tmp_path):
    from panelist.server import parse_args

    assert parse_args([]).host == "127.0.0.1"
    args = parse_args(["--host", "panelist.test", "--local-only", "--port", "8000"])
    assert args.host == "panelist.test" and args.local_only
    host = "192.0.2.20"
    client = create_app(tmp_path, local_address=host).test_client()
    assert (
        client.get(
            "/api/workspace", environ_overrides={"REMOTE_ADDR": host}
        ).status_code
        == 200
    )
    assert client.get("/").status_code == 200
    for url in ["/", "/api/workspace", "/static/demo/akira.png"]:
        response = client.get(
            url,
            environ_overrides={"REMOTE_ADDR": "192.0.2.21"},
            headers={"X-Forwarded-For": host},
        )
        assert response.status_code == 403


def test_lan_access_with_host_binding(tmp_path):
    from panelist.server import parse_args

    args = parse_args(["--host", "panelist.test", "--port", "8000"])
    assert not args.local_only
    client = create_app(tmp_path).test_client()
    remote = {"REMOTE_ADDR": "192.0.2.21"}
    for origin in ("http://panelist.test:8000", "http://192.0.2.20:8000"):
        response = client.get(
            "/api/workspace", base_url=origin, environ_overrides=remote
        )
        assert response.status_code == 200
        save = client.put(
            "/api/workspace",
            base_url=origin,
            environ_overrides=remote,
            headers={"Origin": origin},
            json={
                "revision": response.json["revision"],
                "document": {"series": [{"name": "Test"}]},
            },
        )
        assert save.status_code == 200


def test_export_crop_masks_and_preserves_source_alpha(tmp_path):
    client = create_app(tmp_path).test_client()
    buf = io.BytesIO()
    Image.new("RGBA", (750, 620), (241, 111, 36, 101)).save(buf, "PNG")
    raw = buf.getvalue()
    key = client.post(
        "/api/assets", data={"file": (io.BytesIO(raw), "alpha.png")}
    ).json["id"]
    path = "/api/crop/" + key
    spec = {
        "box": [100, 80, 700, 600],
        "size": [300, 260],
        "mask": [[0, 0], [1, 0.6], [1, 1], [0, 1]],
    }
    result = client.post(path, json=spec)
    assert result.status_code == 200 and result.mimetype == "image/png"
    bitmap = Image.open(io.BytesIO(result.data))
    assert bitmap.size == (300, 260)
    assert bitmap.getpixel((280, 10)) == (0, 0, 0, 0)
    assert bitmap.getpixel((25, 210))[3] == 101
    assert client.get("/media/" + key).data == raw
    for invalid in (
        {"box": [0, 0, 751, 620]},
        {"size": [700, 260]},
        {"size": [0, 90]},
        {"mask": [[0, 2], [0, 1], [0, 0]]},
    ):
        assert client.post(path, json=spec | invalid).status_code == 400
    assert client.post("/api/crop/unknown", json=spec).status_code == 404


def test_export_crop_honors_exif(tmp_path):
    client = create_app(tmp_path).test_client()
    raw = io.BytesIO()
    image = Image.new("RGB", (120, 60), "red")
    image.paste("blue", (60, 0, 120, 60))
    exif = Image.Exif()
    exif[274] = 6
    image.save(raw, format="JPEG", exif=exif)
    raw.seek(0)
    asset = client.post("/api/assets", data={"file": (raw, "rotated.jpg")}).json
    assert (asset["width"], asset["height"]) == (60, 120)
    result = client.post(
        "/api/crop/" + asset["id"], json={"box": [0, 70, 60, 120], "size": [30, 25]}
    )
    assert result.mimetype == "image/jpeg"
    with Image.open(io.BytesIO(result.data)) as out:
        assert out.size == (30, 25)
        assert out.getpixel((15, 10))[2] > 240
        assert out.getexif().get(274) is None


def test_16bit_gray_png_export_and_thumbnail(tmp_path):
    client = create_app(tmp_path).test_client()
    original = Image.new("I;16", (256, 8))
    original.putdata([x * 257 for x in range(256)] * 8)
    # Match the original transparent sample even when two shades both become 100.
    original.putpixel((101, 0), 25701)
    buf = io.BytesIO()
    original.save(buf, "PNG", transparency=25700)
    buf.seek(0)
    asset = client.post("/api/assets", data={"file": (buf, "inking.png")}).json
    key = asset["id"]
    assert asset["alpha"]
    thumb = client.get("/media/" + key + "?thumb")
    crop = client.post(
        "/api/crop/" + key, json={"box": [0, 0, 220, 8], "size": [220, 8]}
    )
    for response in (thumb, crop):
        image = Image.open(io.BytesIO(response.data))
        for x in [0, 20, 50, 160]:
            assert image.getpixel((x, 0)) == (x, x, x, 255)
        assert image.getpixel((100, 0))[3] == 0
        assert image.getpixel((101, 0)) == (100, 100, 100, 255)


def test_angled_crop_keeps_jpeg_and_rgb_profile(tmp_path):
    from PIL import ImageCms

    client = create_app(tmp_path).test_client()
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    for fmt, mode in [("JPEG", "RGB"), ("JPEG", "L"), ("PNG", "RGBA")]:
        buf = io.BytesIO()
        image = Image.new(mode, (320, 320), "white")
        image.save(buf, fmt, icc_profile=profile if mode != "L" else None)
        buf.seek(0)
        asset = client.post(
            "/api/assets", data={"file": (buf, "sample." + fmt.lower())}
        ).json
        res = client.post(
            "/api/crop/" + asset["id"],
            json={
                "box": [40, 40, 300, 300],
                "size": [180, 180],
                "mask": [[0, 0], [1, 0.6], [1, 1], [0, 1]],
            },
        )
        assert res.status_code == 200
        with Image.open(io.BytesIO(res.data)) as out:
            assert out.format == fmt
            if mode != "L":
                assert out.info.get("icc_profile") == profile
            if fmt == "JPEG":
                assert out.convert("RGB").getpixel((150, 10))[0] < 5


def test_memory_database_lifetime_and_disk_isolation(tmp_path, monkeypatch):
    from panelist.server import db, parse_args

    assert not parse_args([]).memory
    assert parse_args(["--memory"]).memory and parse_args(["--in-memory"]).memory
    data = tmp_path / "disk"
    monkeypatch.setenv("PANELIST_DATA", str(data))
    app = create_app(memory=True)
    with app.app_context():
        assert db().execute("PRAGMA database_list").fetchone()["file"] == ""
        assert db().execute("PRAGMA journal_mode").fetchone()[0] == "memory"
        assert db().execute("PRAGMA temp_store").fetchone()[0] == 2
    first = app.test_client()
    second = app.test_client()
    workspace = first.get("/api/workspace").json
    assert workspace["storage"] == "memory"
    header = {"X-Panelist-Workspace": workspace["workspaceId"]}
    doc = {"series": [{"name": "Unsaved issue"}], "editHistory": {"entries": []}}
    packet = {"revision": 0, "document": doc}
    assert first.put("/api/workspace", json=packet, headers=header).status_code == 200
    assert second.get("/api/workspace").json["document"] == doc
    assert second.put("/api/workspace", json=packet, headers=header).status_code == 409

    raw = io.BytesIO()
    Image.new("RGBA", (200, 160), (21, 36, 49, 103)).save(raw, "PNG")
    blob = raw.getvalue()
    response = first.post(
        "/api/assets", headers=header, data={"file": (io.BytesIO(blob), "art.png")}
    )
    key = response.json["id"]
    assert second.get("/api/workspace").json["assets"][0]["id"] == key
    media = second.get("/media/" + key)
    assert media.data == blob and media.cache_control.no_store
    assert (
        second.post(
            "/api/crop/" + key, json={"box": [20, 20, 120, 120], "size": [30, 30]}
        ).status_code
        == 200
    )

    restarted = create_app(memory=True).test_client()
    fresh = restarted.get("/api/workspace").json
    assert fresh["workspaceId"] != workspace["workspaceId"]
    assert (
        fresh["revision"] == 0 and fresh["document"] is None and fresh["assets"] == []
    )
    assert restarted.get("/media/" + key).status_code == 404
    assert (
        restarted.put("/api/workspace", json=packet, headers=header).status_code == 409
    )
    assert not data.exists()

    disk = create_app().test_client()
    assert disk.get("/api/workspace").json["storage"] == "disk"
    assert disk.put("/api/workspace", json=packet, headers=header).status_code == 409
    assert (
        disk.post(
            "/api/assets", headers=header, data={"file": (io.BytesIO(blob), "art.png")}
        ).status_code
        == 409
    )
    packet["document"] = {"series": [{"name": "Persistent"}]}
    assert disk.put("/api/workspace", json=packet).status_code == 200
    another = create_app(data, memory=True).test_client()
    assert another.get("/api/workspace").json["document"] is None
    assert (
        create_app().test_client().get("/api/workspace").json["document"]
        == packet["document"]
    )


def test_threaded_memory_saves_and_import(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    app = create_app(tmp_path / "unused", memory=True)
    Image.new("RGB", (12, 12), "blue").save(tmp_path / "page.png")
    with app.app_context():
        import_directory(tmp_path)
    wait = Barrier(6)

    def compete(i):
        with app.test_client() as client:
            wait.wait(timeout=5)
            return client.put(
                "/api/workspace",
                json={"revision": 0, "document": {"series": [{"name": str(i)}]}},
            ).status_code

    with ThreadPoolExecutor(max_workers=6) as pool:
        outcomes = list(pool.map(compete, range(6)))
    assert sorted(outcomes) == [200, 409, 409, 409, 409, 409]
    current = app.test_client().get("/api/workspace").json
    assert current["revision"] == 1 and current["assets"][0]["name"] == "page.png"
    assert list(tmp_path.iterdir()) == [tmp_path / "page.png"]
