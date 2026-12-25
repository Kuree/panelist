# Panelist

A browser-based comic editor written in Python. Drag images into panels, adjust the borders, and add speech bubbles or captions. Export a page as PNG, SVG, or PDF, or a whole issue as PDF or CBZ.

## Install

Requires Python 3.10+ and Git.

```sh
python -m pip install git+https://github.com/Kuree/panelist.git
panelist
```

Open [http://localhost:8000](http://localhost:8000).

## Usage

```sh
panelist --import-dir ~/art/chapter-01
panelist --memory --port 8001
```

Panelist saves your comics and imported images in `data/panelist.sqlite3` under the directory you start it from. Set `PANELIST_DATA` to change that directory. With `--memory`, everything in the workspace disappears when the server stops.

## Tests

Install the [test dependencies](pyproject.toml) from the project root. UI tests also need Playwright’s Chromium browser.

```sh
python -m pip install -e '.[test]'
python -m pytest -q
```

## License

[MIT](LICENSE). The [fonts](src/panelist/static/fonts/) and [icons](src/panelist/static/lucide-LICENSE) have their own licenses.
