# bis_data.py
"""
Real market data from the Bank for International Settlements (BIS).

Fetches daily exchange rates against the US dollar from the public BIS
statistics API and keeps a copy on disk, so the BIS is asked at most a
couple of times a day per currency.

Source: BIS, "Bilateral exchange rates" (dataflow WS_XRU),
https://data.bis.org/topics/XRU
"""

import csv
import io
import json
import os
import time
import urllib.error
import urllib.request

API_URL = (
    "https://stats.bis.org/api/v2/data/dataflow/BIS/WS_XRU/1.0/"
    "D.{area}.{currency}.A?startPeriod={start}&format=csv"
)
SOURCE_NAME = "Bank for International Settlements (BIS), bilateral exchange rates"
SOURCE_URL = "https://data.bis.org/topics/XRU"
START_PERIOD = "2015-01-01"
CACHE_SECONDS = 12 * 60 * 60
REQUEST_TIMEOUT_SECONDS = 30

# The only series the app will fetch. Keys are used in URLs.
DATASETS = {
    "usd-krw": {"area": "KR", "currency": "KRW", "name": "Korean won"},
    "usd-jpy": {"area": "JP", "currency": "JPY", "name": "Japanese yen"},
    "usd-eur": {"area": "XM", "currency": "EUR", "name": "Euro"},
    "usd-gbp": {"area": "GB", "currency": "GBP", "name": "British pound"},
    "usd-chf": {"area": "CH", "currency": "CHF", "name": "Swiss franc"},
    "usd-cny": {"area": "CN", "currency": "CNY", "name": "Chinese yuan"},
    "usd-inr": {"area": "IN", "currency": "INR", "name": "Indian rupee"},
    "usd-brl": {"area": "BR", "currency": "BRL", "name": "Brazilian real"},
}


class DataUnavailable(Exception):
    """The BIS could not be reached and there is no saved copy to fall back on."""


def list_datasets():
    """Describe the available series, without fetching any data."""
    return [
        {
            "id": key,
            "title": "US dollar in {}".format(info["name"]),
            "currency": info["currency"],
            "unit": "{} per US dollar".format(info["currency"]),
        }
        for key, info in DATASETS.items()
    ]


def get_dataset(key, cache_dir):
    """
    Return one series as a dictionary ready to send as JSON.

    Uses the saved copy while it is fresh. If the BIS cannot be reached,
    an older saved copy is returned and marked as stale.
    """
    if key not in DATASETS:
        raise KeyError(key)

    cache_path = os.path.join(cache_dir, key + ".json")
    cached = _read_cache(cache_path)
    if cached and time.time() - cached["fetched_at"] < CACHE_SECONDS:
        return cached

    try:
        fresh = _fetch(key)
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        if cached:
            cached["stale"] = True
            return cached
        raise DataUnavailable(str(error)) from error

    os.makedirs(cache_dir, exist_ok=True)
    temporary_path = cache_path + ".tmp"
    with open(temporary_path, "w", encoding="utf-8") as handle:
        json.dump(fresh, handle)
    os.replace(temporary_path, cache_path)
    return fresh


def _read_cache(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def _fetch(key):
    info = DATASETS[key]
    url = API_URL.format(area=info["area"], currency=info["currency"], start=START_PERIOD)
    request = urllib.request.Request(url, headers={"Accept": "text/csv"})
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
        text = response.read().decode("utf-8")

    observations = []
    for row in csv.DictReader(io.StringIO(text)):
        try:
            value = float(row["OBS_VALUE"])
        except (KeyError, TypeError, ValueError):
            continue
        if value > 0:  # also drops NaN, which fails every comparison
            observations.append([row["TIME_PERIOD"], value])

    if len(observations) < 2:
        raise ValueError("The BIS returned no usable observations for " + key)

    observations.sort(key=lambda item: item[0])
    return {
        "id": key,
        "title": "US dollar in {}".format(info["name"]),
        "currency": info["currency"],
        "unit": "{} per US dollar".format(info["currency"]),
        "frequency": "daily",
        "source": SOURCE_NAME,
        "source_url": SOURCE_URL,
        "fetched_at": time.time(),
        "stale": False,
        "observations": observations,
    }
