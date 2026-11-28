"""Local control panel for the Shopee scraper -- a small Flask server you
run on your own PC (never deployed to Vercel; Chrome automation can't run
there). Gives you Start/Pause/Stop buttons instead of the CLI, and inserts
scraped products directly into the live database via the site's admin API.

Usage:
    python panel_app.py
    (then open http://localhost:5000 in your browser)
"""
import atexit
import csv
import io
import logging
import os
import re
import signal
import sys
import threading

import requests
from flask import Flask, jsonify, request, send_from_directory

import run_log
import site_client
from build_payload import build_api_payload, build_refresh_payload
from scrape import (
    OUTCOME_BLOCKED,
    OUTCOME_FAILED,
    OUTCOME_OK,
    OUTCOME_OUT_OF_STOCK,
    ScrapeControl,
    build_driver,
    run_scrape_loop,
)

log = logging.getLogger("panel")
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
# The panel's own log lives in memory and dies with the process, which is why
# a stopped run has never been diagnosable after the fact. Mirror it to disk.
run_log.attach_file_handler(logging.getLogger())

app = Flask(__name__, static_folder="static", static_url_path="")

LINK_COLUMN_GUESS = "Link Produk"
MAX_LOG_LINES = 300

_lock = threading.Lock()
_driver = None
_control: ScrapeControl | None = None
_csv_rows: list[dict] | None = None
_csv_headers: list[str] | None = None

_state = {
    # waiting_verification = Shopee showed its captcha gate and the loop has
    # parked itself; only the person at the browser can clear it.
    "status": "idle",  # idle | browser_ready | running | paused | waiting_verification | stopped | done | error
    "total": 0,
    "current": 0,
    "success": 0,
    "failed": 0,
    "blocked": 0,
    "out_of_stock": 0,
    "log": [],
    "error": None,
}


def _push_log(message: str) -> None:
    with _lock:
        _state["log"].append(message)
        if len(_state["log"]) > MAX_LOG_LINES:
            _state["log"] = _state["log"][-MAX_LOG_LINES:]
    log.info(message)


def _set_status(status: str, **extra) -> None:
    with _lock:
        _state["status"] = status
        _state.update(extra)


@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/status")
def get_status():
    with _lock:
        return jsonify(dict(_state))


@app.post("/api/prepare-browser")
def prepare_browser():
    global _driver
    if _driver is not None:
        return jsonify({"ok": True, "message": "Browser sudah terbuka."})
    try:
        _driver = build_driver()
        _driver.get("https://shopee.co.id/")
        _set_status("browser_ready")
        _push_log("Browser terbuka. Silakan login ke Shopee di jendela Chrome, lalu klik Mulai Scrape.")
        return jsonify({"ok": True})
    except Exception as e:  # noqa: BLE001
        log.exception("Gagal membuka browser")
        return jsonify({"ok": False, "error": str(e)}), 500


def _cleanup_driver() -> None:
    """Closes the Chrome/chromedriver process tree if one is open. Registered
    for normal process exit AND Ctrl+C/kill, since leaving Selenium sessions
    open was leaking Chrome processes every time the panel was restarted."""
    global _driver
    if _driver is not None:
        try:
            _driver.quit()
        except Exception:  # noqa: BLE001 - best-effort on shutdown
            pass
        _driver = None


atexit.register(_cleanup_driver)


def _handle_signal(signum, frame):  # noqa: ARG001
    _cleanup_driver()
    sys.exit(0)


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)


@app.post("/api/close-browser")
def close_browser():
    if _state["status"] == "running":
        return jsonify({"ok": False, "error": "Sedang scraping -- Stop dulu sebelum menutup browser."}), 400
    _cleanup_driver()
    _set_status("idle")
    _push_log("Browser ditutup.")
    return jsonify({"ok": True})


@app.post("/api/upload-csv")
def upload_csv():
    global _csv_rows, _csv_headers
    file = request.files.get("file")
    if not file:
        return jsonify({"ok": False, "error": "Tidak ada file yang diupload."}), 400

    try:
        text = file.read().decode("utf-8-sig")
        reader = csv.DictReader(io.StringIO(text))
        rows = list(reader)
        headers = reader.fieldnames or []
    except Exception as e:  # noqa: BLE001
        return jsonify({"ok": False, "error": f"Gagal membaca CSV: {e}"}), 400

    if not rows:
        return jsonify({"ok": False, "error": "CSV kosong."}), 400

    _csv_rows = rows
    _csv_headers = headers
    detected = LINK_COLUMN_GUESS if LINK_COLUMN_GUESS in headers else None

    return jsonify({
        "ok": True,
        "headers": headers,
        "detected_column": detected,
        "row_count": len(rows),
    })


def _run_loop(todo: list[dict], link_column: str, on_result) -> None:
    """The scrape loop plus everything the panel wraps around it -- counters,
    the captcha hand-off, the closing summary. Shared by the normal scrape
    (create new products) and the refresh mode (update existing ones), so
    both behave identically on blocks, verification, pause and stop."""
    _set_status("running", total=len(todo), current=0, success=0, failed=0, blocked=0, out_of_stock=0)

    # Counter per outcome rather than a single ok/not-ok flag: an
    # out-of-stock skip used to be reported as a success, and a blocked
    # page as a failure, so neither number meant what it said.
    counters = {
        OUTCOME_OK: "success",
        OUTCOME_FAILED: "failed",
        OUTCOME_BLOCKED: "blocked",
        OUTCOME_OUT_OF_STOCK: "out_of_stock",
    }

    def progress_cb(index: int, total: int, message: str, outcome: str) -> None:
        with _lock:
            if index:
                _state["current"] = index
            _state["total"] = total
            # A blocked outcome arrives as "diblokir_<jenis>" from the loop.
            key = counters.get(outcome.split("_")[0] if outcome.startswith(OUTCOME_BLOCKED) else outcome)
            if key:
                _state[key] += 1
        _push_log(f"[{index}/{total}] {message}" if index else message)

    def on_verification(message: str) -> None:
        """Shopee's captcha gate: park the run and hand it to the human at
        the browser. The loop waits on the same pause flag the Pause button
        uses, so clicking Lanjutkan resumes exactly where it stopped."""
        _control.pause()
        _set_status("waiting_verification")
        _push_log("!! " + message)

    stats = run_scrape_loop(
        _driver, todo, link_column, on_result, control=_control,
        progress_cb=progress_cb, on_verification=on_verification,
    )

    final_status = "stopped" if _control.stopped else "done"
    _push_log(
        f"Selesai. Berhasil: {stats.success} ({stats.recovered_on_retry} lewat lintasan ulang), "
        f"Gagal: {stats.failed}, Stok habis: {stats.out_of_stock}, Diblokir: {stats.blocked}. "
        f"Rincian per produk: {run_log.LEDGER_PATH.name}"
    )
    _set_status(final_status)


def _run_worker(link_column: str, base_url: str, username: str, password: str) -> None:
    session = requests.Session()

    try:
        _push_log(f"Login ke {base_url} sebagai {username}...")
        site_client.login(session, base_url, username, password)
        _push_log("Login berhasil.")

        existing_ids = site_client.get_existing_product_ids(session, base_url)
        todo = [r for r in _csv_rows if r.get("ID Produk", "").strip() not in existing_ids]
        skipped = len(_csv_rows) - len(todo)
        _push_log(f"Total baris: {len(_csv_rows)} | sudah ada di database: {skipped} | akan di-scrape: {len(todo)}")

        if not todo:
            _push_log("Tidak ada produk baru untuk di-scrape.")
            _set_status("done", total=0, current=0)
            return

        def on_result(csv_row: dict, scraped: dict) -> None:
            payload = build_api_payload(csv_row, scraped)
            site_client.create_product(session, base_url, payload)

        _run_loop(todo, link_column, on_result)
    except site_client.SiteAuthError as e:
        _push_log(f"Login gagal: {e}")
        _set_status("error", error=str(e))
    except Exception as e:  # noqa: BLE001
        log.exception("Scrape worker gagal")
        _push_log(f"Error tak terduga: {e}")
        _set_status("error", error=str(e))


# Rows built for the refresh mode carry their link under this key.
REFRESH_LINK_COLUMN = "Link Produk"


def _run_refresh_worker(product_ids: list[str], base_url: str, username: str, password: str) -> None:
    """Re-scrapes products that ALREADY exist and writes back only price,
    original price, rating and sold count (see site_client.refresh_product).
    The normal scrape skips existing products entirely, which left no way to
    correct a wrong value short of deleting the product."""
    session = requests.Session()

    try:
        _push_log(f"Login ke {base_url} sebagai {username}...")
        site_client.login(session, base_url, username, password)
        _push_log("Login berhasil.")

        existing = site_client.get_existing_products(session, base_url)
        # A direct product link from an uploaded affiliate CSV is preferred:
        # opening the stored affiliate link works too, but registers an
        # affiliate click each time.
        direct_links = {}
        for r in _csv_rows or []:
            pid = (r.get("ID Produk") or "").strip()
            link = (r.get(LINK_COLUMN_GUESS) or "").strip()
            if pid and link:
                direct_links.setdefault(pid, link)

        todo: list[dict] = []
        not_found: list[str] = []
        via_affiliate = 0
        for pid in product_ids:
            product = existing.get(pid)
            link = direct_links.get(pid) or ((product or {}).get("affiliate_url") or "").strip()
            if not product or not link:
                not_found.append(pid)
                continue
            if pid not in direct_links:
                via_affiliate += 1
            todo.append({"ID Produk": pid, "Nama Produk": product.get("product_name") or "", REFRESH_LINK_COLUMN: link})

        _push_log(
            f"Diminta: {len(product_ids)} | akan diperbarui: {len(todo)} "
            f"({len(todo) - via_affiliate} lewat link langsung CSV, {via_affiliate} lewat link afiliasi) | "
            f"tidak ada di database / tanpa link: {len(not_found)}"
        )
        if not_found:
            _push_log("Dilewati: " + ", ".join(not_found[:20]) + (" ..." if len(not_found) > 20 else ""))
        if not todo:
            _push_log("Tidak ada produk yang bisa diperbarui.")
            _set_status("done", total=0, current=0)
            return

        def on_result(row: dict, scraped: dict) -> None:
            site_client.refresh_product(session, base_url, build_refresh_payload(row, scraped))

        _run_loop(todo, REFRESH_LINK_COLUMN, on_result)
    except site_client.SiteAuthError as e:
        _push_log(f"Login gagal: {e}")
        _set_status("error", error=str(e))
    except Exception as e:  # noqa: BLE001
        log.exception("Refresh worker gagal")
        _push_log(f"Error tak terduga: {e}")
        _set_status("error", error=str(e))


@app.post("/api/start-refresh")
def start_refresh():
    global _control

    if _driver is None:
        return jsonify({"ok": False, "error": "Browser belum disiapkan. Klik 'Siapkan Browser' dulu."}), 400

    body = request.get_json(force=True)
    # One ID per line, or separated by commas/spaces; duplicates dropped,
    # order kept.
    product_ids = list(dict.fromkeys(t for t in re.split(r"[\s,;]+", body.get("product_ids") or "") if t))
    base_url = (body.get("base_url") or "").rstrip("/")
    username = body.get("username") or ""
    password = body.get("password") or ""

    if not product_ids:
        return jsonify({"ok": False, "error": "Isi daftar ID produk yang mau diperbarui."}), 400
    if not base_url or not username or not password:
        return jsonify({"ok": False, "error": "Base URL, username, dan password wajib diisi."}), 400

    # Same claim as start_scrape: one worker at a time on the one browser.
    with _lock:
        if _state["status"] in ("starting", "running", "paused", "waiting_verification"):
            return jsonify({"ok": False, "error": "Scraping sudah berjalan -- tunggu selesai atau klik Stop dulu."}), 409
        _state["status"] = "starting"

    _control = ScrapeControl()
    thread = threading.Thread(
        target=_run_refresh_worker, args=(product_ids, base_url, username, password), daemon=True
    )
    thread.start()

    return jsonify({"ok": True, "count": len(product_ids)})


@app.post("/api/start-scrape")
def start_scrape():
    global _control

    if _driver is None:
        return jsonify({"ok": False, "error": "Browser belum disiapkan. Klik 'Siapkan Browser' dulu."}), 400
    if not _csv_rows:
        return jsonify({"ok": False, "error": "Belum ada CSV yang diupload."}), 400

    body = request.get_json(force=True)
    link_column = body.get("link_column") or LINK_COLUMN_GUESS
    base_url = (body.get("base_url") or "").rstrip("/")
    username = body.get("username") or ""
    password = body.get("password") or ""

    if link_column not in (_csv_headers or []):
        return jsonify({"ok": False, "error": f"Kolom '{link_column}' tidak ada di CSV."}), 400
    if not base_url or not username or not password:
        return jsonify({"ok": False, "error": "Base URL, username, dan password wajib diisi."}), 400

    # Atomically claim the "starting" state under the lock so two rapid
    # clicks (or a slow double-submit) can't both pass this check and spawn
    # two worker threads sharing the same Selenium session.
    with _lock:
        if _state["status"] in ("starting", "running", "paused", "waiting_verification"):
            return jsonify({"ok": False, "error": "Scraping sudah berjalan -- tunggu selesai atau klik Stop dulu."}), 409
        _state["status"] = "starting"

    _control = ScrapeControl()
    thread = threading.Thread(
        target=_run_worker, args=(link_column, base_url, username, password), daemon=True
    )
    thread.start()

    return jsonify({"ok": True})


@app.post("/api/pause")
def pause():
    if _control is None:
        return jsonify({"ok": False, "error": "Belum ada proses scraping yang berjalan."}), 400
    _control.pause()
    _set_status("paused")
    _push_log("Dijeda oleh pengguna.")
    return jsonify({"ok": True})


@app.post("/api/resume")
def resume():
    if _control is None:
        return jsonify({"ok": False, "error": "Belum ada proses scraping yang berjalan."}), 400
    _control.resume()
    _set_status("running")
    _push_log("Dilanjutkan oleh pengguna.")
    return jsonify({"ok": True})


@app.post("/api/stop")
def stop():
    if _control is None:
        return jsonify({"ok": False, "error": "Belum ada proses scraping yang berjalan."}), 400
    _control.stop()
    _push_log("Menghentikan... (selesai setelah produk yang sedang diproses kelar)")
    return jsonify({"ok": True})


if __name__ == "__main__":
    # 127.0.0.1 only -- this panel must never be reachable from outside your PC,
    # since /api/start-scrape takes your admin password.
    # Port is overridable (PANEL_PORT env var) in case something else already
    # holds 5000 -- e.g. a stale/killed process leaving a lingering socket.
    port = int(os.environ.get("PANEL_PORT", 5000))
    app.run(host="127.0.0.1", port=port, threaded=True)
