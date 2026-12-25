"""Panelist. A local, single-workspace comic editor."""

import argparse
import hashlib
import io
import json
import os
import socket
import sqlite3
import weakref
from pathlib import Path
from threading import RLock
from urllib.parse import urlsplit
from uuid import uuid4

from flask import Flask, abort, g, jsonify, request, send_file
from PIL import Image, ImageOps, UnidentifiedImageError
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from .crop import export_crop, normalize_gray

MAX_FILE = 48 * 1024 * 1024
EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
FORMATS = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}


def db():
    if "db" not in g:
        from flask import current_app

        shared = current_app.extensions.get("panelist_memory")
        if shared is None:
            g.db = sqlite3.connect(current_app.config["DATABASE"], timeout=20)
            g.db.row_factory = sqlite3.Row
        else:
            # A :memory: database belongs to one connection. Serialize access
            # so threaded requests cannot share an unfinished transaction.
            conn, lock = shared
            lock.acquire()
            g.db_lock = lock
            g.db = conn
    return g.db


def close_db(_exc):
    conn = g.pop("db", None)
    if conn is None:
        return
    lock = g.pop("db_lock", None)
    if lock is None:
        conn.close()
    else:
        try:
            if conn.in_transaction:
                conn.rollback()
        finally:
            lock.release()


def add_image(raw, name, folder):
    """Keep the unmodified original (including alpha) and a small library preview."""
    if len(raw) > MAX_FILE:
        raise ValueError("Images must be 48 MB or smaller.")
    key = hashlib.sha256(raw).hexdigest()
    conn = db()
    select = "SELECT id, name, folder, width, height, alpha FROM assets WHERE id=?"
    row = conn.execute(select, (key,)).fetchone()
    if row:
        return dict(row)
    try:
        with Image.open(io.BytesIO(raw), formats=list(FORMATS)) as original:
            mime = FORMATS[original.format]
            if original.width * original.height > 64_000_000:
                raise ValueError("Images must be 64 megapixels or smaller.")
            image = normalize_gray(ImageOps.exif_transpose(original))
            width, height = image.size
            alpha = "A" in image.getbands() or "transparency" in image.info
            image.thumbnail((400, 400))
            thumb = io.BytesIO()
            image.convert("RGBA" if alpha else "RGB").save(thumb, format="PNG")
    except (
        OSError,
        UnidentifiedImageError,
        Image.DecompressionBombError,
        SyntaxError,
    ) as exc:
        raise ValueError("Choose a valid PNG, JPEG or WebP image.") from exc
    with conn:
        conn.execute(
            "INSERT OR IGNORE INTO assets VALUES (?,?,?,?,?,?,?,?,?)",
            (
                key,
                name[:255],
                folder[:255],
                width,
                height,
                alpha,
                mime,
                raw,
                thumb.getvalue(),
            ),
        )
    return dict(conn.execute(select, (key,)).fetchone())


def create_app(directory=None, *, local_address=None, memory=False):
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = MAX_FILE + 16384
    workspace_id = uuid4().hex if memory else "disk"
    if memory:
        app.config["DATABASE"] = ":memory:"
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA temp_store=MEMORY")
        app.extensions["panelist_memory"] = (conn, RLock())
        weakref.finalize(app, conn.close)
    else:
        data = Path(directory or os.getenv("PANELIST_DATA", Path.cwd() / "data"))
        data.mkdir(parents=True, exist_ok=True)
        app.config["DATABASE"] = data / "panelist.sqlite3"
    app.teardown_appcontext(close_db)
    with app.app_context():
        if not memory:
            db().execute("PRAGMA journal_mode=WAL")
        db().executescript("""
            CREATE TABLE IF NOT EXISTS workspace (
                id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, document TEXT);
            INSERT OR IGNORE INTO workspace VALUES (1,0,NULL);
            CREATE TABLE IF NOT EXISTS assets (
                id TEXT PRIMARY KEY, name TEXT, folder TEXT, width INTEGER,
                height INTEGER, alpha INTEGER, mime TEXT, original BLOB, thumb BLOB);
        """)

    @app.before_request
    def check_request():
        # sshd opens the forwarded connection locally. Check the TCP peer,
        # ignoring HTTP forwarding headers provided by the browser.
        if local_address and request.remote_addr not in {
            local_address,
            "127.0.0.1",
            "::1",
        }:
            abort(403)
        if request.endpoint == "pdf":
            request.max_content_length = 256 * 1024 * 1024
        if request.endpoint == "crop":
            request.max_content_length = 4096
        origin = request.headers.get("Origin")
        if (
            request.method in ("POST", "PUT")
            and origin
            and urlsplit(origin).netloc != request.host
        ):
            abort(403)
        # Revision numbers can repeat after restarting a temporary workspace.
        # Don't let a stale editor write to the replacement database.
        if (
            request.method in ("POST", "PUT")
            and request.headers.get("X-Panelist-Workspace", workspace_id)
            != workspace_id
        ):
            return jsonify(
                error="The server changed workspaces. Reload before editing."
            ), 409

    @app.after_request
    def headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; font-src 'self' data:; "
            "object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
        )
        if request.path == "/api/workspace" or (
            memory and request.endpoint != "static"
        ):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/")
    def index():
        return app.send_static_file("index.html")

    @app.get("/api/workspace")
    def workspace():
        row = db().execute("SELECT * FROM workspace WHERE id=1").fetchone()
        assets = db().execute(
            "SELECT id,name,folder,width,height,alpha FROM assets ORDER BY rowid DESC"
        )
        return jsonify(
            document=json.loads(row["document"] or "null"),
            revision=row["revision"],
            storage="memory" if memory else "disk",
            workspaceId=workspace_id,
            assets=[dict(asset) for asset in assets],
            demoFiles=sorted(
                p.name for p in (Path(app.static_folder) / "demo").glob("*.png")
            ),
        )

    @app.put("/api/workspace")
    def save():
        body = request.get_json()
        if not isinstance(body, dict) or not isinstance(body.get("revision"), int):
            abort(400)
        doc = body.get("document")
        if (
            not isinstance(doc, dict)
            or not isinstance(doc.get("series"), list)
            or not doc["series"]
        ):
            abort(400)
        try:
            raw = json.dumps(doc, separators=(",", ":"), allow_nan=False)
        except ValueError:
            abort(400)
        revision = body["revision"]
        with db() as conn:
            change = conn.execute(
                "UPDATE workspace SET document=?,revision=revision+1 "
                "WHERE id=1 AND revision=?",
                (raw, revision),
            )
            if not change.rowcount:
                return jsonify(
                    error="Another tab saved changes. Reload to open its version."
                ), 409
        return jsonify(revision=revision + 1)

    @app.post("/api/assets")
    def upload():
        file = request.files.get("file")
        if not file or not file.filename:
            abort(400)
        try:
            return jsonify(
                add_image(
                    file.read(),
                    Path(file.filename).name,
                    request.form.get("folder") or "Uploads",
                )
            ), 201
        except ValueError as exc:
            return jsonify(error=str(exc)), 400

    @app.get("/media/<key>")
    def media(key):
        preview = "thumb" in request.args
        column = "thumb" if preview else "original"
        row = (
            db()
            .execute(f"SELECT {column},mime FROM assets WHERE id=?", (key,))
            .fetchone()
        )
        if row is None:
            abort(404)
        return send_file(
            io.BytesIO(row[column]),
            mimetype="image/png" if preview else row["mime"],
            max_age=31536000,
            etag=key + column,
        )

    @app.post("/api/crop/<key>")
    def crop(key):
        spec = request.get_json()
        if len(key) == 64:
            row = (
                db()
                .execute("SELECT original FROM assets WHERE id=?", (key,))
                .fetchone()
            )
            if row is None:
                abort(404)
            source = io.BytesIO(row["original"])
        elif key.isascii() and key.isalpha():
            source = Path(app.static_folder) / "demo" / (key + ".png")
            if not source.is_file():
                abort(404)
        else:
            abort(404)
        try:
            data, mime = export_crop(source, spec)
        except (TypeError, ValueError, OSError) as exc:
            return jsonify(error=str(exc)), 400
        return app.response_class(data, mimetype=mime)

    @app.post("/api/pdf")
    def pdf():
        # The client uses the same SVG renderer as the editor. Embed the rendered
        # JPEGs without a second lossy conversion, in the submitted page order.
        pages = request.files.getlist("page")
        if not pages:
            return jsonify(error="No pages submitted."), 400
        output = io.BytesIO()
        width, height = 2000 * 72 / 300, 2680 * 72 / 300
        canvas = Canvas(output, pagesize=(width, height), pageCompression=1)
        canvas.setTitle(request.form.get("title", "Comic")[:200])
        canvas.setCreator("Panelist")
        for page in pages:
            try:
                data = io.BytesIO(page.read())
                with Image.open(data, formats=["JPEG"]) as image:
                    if image.size != (2000, 2680) or image.mode != "RGB":
                        return jsonify(
                            error="Unexpected PDF page dimensions or color mode."
                        ), 400
                    image.load()
                data.seek(0)
                canvas.drawImage(ImageReader(data), 0, 0, width, height)
                canvas.showPage()
            except (OSError, ValueError, Image.DecompressionBombError) as exc:
                return jsonify(error=f"Invalid PDF page: {exc}"), 400
        canvas.save()
        output.seek(0)
        return send_file(
            output,
            mimetype="application/pdf",
            as_attachment=True,
            download_name="comic.pdf",
        )

    return app


def import_directory(directory):
    if not directory.is_dir():
        raise SystemExit(f"No such directory: {directory}")
    for path in sorted(directory.rglob("*")):
        if (
            path.suffix.lower() in EXTENSIONS
            and path.is_file()
            and not path.is_symlink()
        ):
            try:
                with path.open("rb") as file:
                    add_image(file.read(MAX_FILE + 1), path.name, path.parent.name)
            except (OSError, ValueError) as exc:
                print(f"Skipped {path}: {exc}")


def port_number(text):
    port = int(text)
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("Choose a port from 1 to 65535.")
    return port


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help="Hostname or IPv4 address to bind (default: 127.0.0.1)",
    )
    parser.add_argument(
        "--local-only",
        action="store_true",
        help="Accept only local connections, including forwarded SSH connections",
    )
    parser.add_argument(
        "-p",
        "--port",
        type=port_number,
        default=os.getenv("PORT", "8000"),
        help="Local HTTP port (default: PORT environment variable or 8000)",
    )
    parser.add_argument(
        "--import-dir", type=Path, help="Copy a server directory into the image library"
    )
    parser.add_argument(
        "--memory",
        "--in-memory",
        action="store_true",
        help="Use a temporary SQLite workspace in RAM. All edits and imports are lost on exit.",
    )
    return parser.parse_args(argv)


def main():
    args = parse_args()
    try:
        address = socket.gethostbyname(args.host)
    except socket.gaierror as exc:
        raise SystemExit(f"Cannot resolve {args.host}: {exc}") from exc
    if args.local_only and address == "0.0.0.0":
        raise SystemExit("--local-only needs a specific hostname or interface address")
    if args.memory:
        print(
            "Temporary workspace in RAM. Edits and imports disappear when this server stops."
        )
    application = create_app(
        local_address=address if args.local_only else None, memory=args.memory
    )
    if args.import_dir:
        with application.app_context():
            import_directory(args.import_dir.resolve())
    application.run(host=address, port=args.port, threaded=True)
