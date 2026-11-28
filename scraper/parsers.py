"""Helper parsers for Shopee's Indonesian number/price notation.

Shopee formats numbers in a few different ways depending on context:
  - Prices: "Rp429.000" or "429,0RB" (thousands separator differs from plain digits)
  - Sold/review counts: "1RB+" (ribu/thousand), "3JT+" (juta/million), or plain "565"
This module centralizes that parsing so scrape.py and the CSV-merge logic
don't have to duplicate regex handling.
"""
import re

_UNIT_MULTIPLIERS = {
    "RB": 1_000,
    "JT": 1_000_000,
}


def parse_price(text: str) -> int | None:
    """'Rp429.000' -> 429000. Returns None if no digits found."""
    if not text:
        return None
    digits = re.sub(r"[^\d]", "", text)
    if not digits:
        return None
    return int(digits)


def parse_count(text: str) -> int | None:
    """Parses Shopee's abbreviated counts.

    Examples: '1RB+ Terjual' -> 1000, '3RB+' -> 3000, '565' -> 565,
    '1,7JT' -> 1700000, '2RB+' -> 2000.
    """
    if not text:
        return None
    text = text.strip().upper()
    match = re.search(r"([\d.,]+)\s*(RB|JT)?", text)
    if not match:
        return None
    number_part, unit = match.groups()
    number_part = number_part.replace(".", "").replace(",", ".")
    try:
        value = float(number_part)
    except ValueError:
        return None
    if unit:
        value *= _UNIT_MULTIPLIERS[unit]
    return int(value)


def parse_rating(text: str) -> float | None:
    """'4.9' or '4,9' -> 4.9"""
    if not text:
        return None
    match = re.search(r"[\d]+[.,]?\d*", text)
    if not match:
        return None
    return float(match.group(0).replace(",", "."))


# Sanity bounds applied to every scraped price and rating before it is stored.
#
# Both exist because of what got into the catalogue without them (audited
# 2026-11-29): 52 ratings that were really numbers out of the product title --
# "Bluetooth 5.3" stored as a 5.3 rating, "Rice Cooker 0.5 Liter" (4,000 sold)
# as 0.5 -- and 7 products priced Rp0 or Rp3. A value outside these bounds is
# never a real Shopee value, so it is treated as "not found" instead.
MIN_VALID_PRICE = 1_000


def valid_rating(value: float | None) -> float | None:
    """A Shopee rating is 1.0-5.0; anything else is not a rating."""
    return value if value is not None and 1.0 <= value <= 5.0 else None


def valid_price(value: int | None) -> int | None:
    return value if value is not None and value >= MIN_VALID_PRICE else None


def parse_first_rupiah(text: str) -> int | None:
    """First 'Rp...' amount in text. A variation range 'Rp100.000 - Rp200.000'
    gives its lower bound -- parse_price() alone strips every non-digit and
    would glue both ends into one 12-digit number."""
    if not text:
        return None
    match = re.search(r"Rp\s*([\d.]+)", text)
    return parse_price(match.group(1)) if match else parse_price(text)
