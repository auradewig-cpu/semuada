"""Builds the JSON payload for POST /api/products (app/api/products/route.ts)
from a scraped product -- the API-contract counterpart to scrape.py's
build_output_row(), which targets the CSV/Import format instead.

Field names here must match what app/api/products/route.ts reads from
`body` (commission, image_urls as an array, etc.) -- NOT the CSV column
names used elsewhere in this scraper.
"""
from parsers import parse_price


def build_api_payload(csv_row: dict, scraped: dict) -> dict:
    product_name = scraped.get("product_name") or csv_row.get("Nama Produk", "").strip()
    commission = parse_price(csv_row.get("Komisi", ""))
    gallery = scraped.get("image_urls") or []

    return {
        "product_id": csv_row.get("ID Produk", "").strip(),
        "product_name": product_name,
        # Always a real price by now: scrape_product() raises MissingPriceError
        # rather than return a product without one, so there is no 0 fallback.
        "price": scraped["price"],
        "original_price": scraped.get("original_price"),
        "sales": scraped.get("sales") or 0,
        "category": scraped.get("category") or "Lainnya",
        "subcategory": scraped.get("subcategory") or "",
        "item": scraped.get("item") or "",
        "affiliate_url": csv_row.get("Link Komisi Ekstra", "").strip(),
        "image_url": gallery[0] if gallery else "",
        "image_urls": gallery[1:5],
        "video_url": "",
        "dikirim_dari": scraped.get("dikirim_dari") or "",
        "toko": csv_row.get("Nama Toko", "").strip(),
        "commission": commission or 0,
        "is_featured": False,
        "rating": scraped.get("rating") or 0,
        "stock_available": True,
    }


def build_refresh_payload(csv_row: dict, scraped: dict) -> dict:
    """Payload for POST /api/products/refresh-scraped -- the refresh mode's
    counterpart to build_api_payload(). Only re-read values are sent:

    - price: always (scrape_product() raises rather than return without one);
    - original_price: always, null included -- it is read from this product's
      own price block, so on a page whose price was found, no struck-through
      amount means the discount has ended;
    - rating / sales: only when found. A product with no reviews yet, or a
      stats row that didn't render, must not wipe a value it already has.
    """
    payload = {
        "product_id": csv_row.get("ID Produk", "").strip(),
        "price": scraped["price"],
        "original_price": scraped.get("original_price"),
    }
    if scraped.get("rating") is not None:
        payload["rating"] = scraped["rating"]
    if scraped.get("sales") is not None:
        payload["sales"] = scraped["sales"]
    return payload
