"""Prepare the GDP website from the four supplied files, without a live API.

Run: python tools/prepare_data.py
Requires pandas and openpyxl. Original inputs remain unchanged.
"""

from pathlib import Path
import hashlib
import json

import pandas as pd


ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "dist" if (ROOT / "dist").is_dir() else ROOT
DATA = APP / "data"
RAW = DATA / "raw"
YEARS = list(range(1990, 2025))
TOLERANCE_PP = 1e-9
SECTORS = ("agriculture", "industry", "services")


def require(condition, message):
    """Stop on invalid source data instead of generating misleading output."""
    if not condition:
        raise ValueError(message)


def read_csv(name):
    """Keep full source precision and remove a possible UTF-8 BOM."""
    return pd.read_csv(
        RAW / name,
        encoding="utf-8-sig",
        float_precision="round_trip",
    )


def validate_years(frame, name):
    """Check unique, complete annual keys and finite numeric observations."""
    require(not frame["year"].duplicated().any(), f"{name}: duplicate years")
    require(sorted(frame["year"].tolist()) == YEARS, f"{name}: year coverage")
    require(not frame.isna().any().any(), f"{name}: missing input")
    if "country_code" in frame:
        require(frame["country_code"].eq("VNM").all(), f"{name}: country")
    return frame.sort_values("year").reset_index(drop=True)


def source_records():
    """Definitions are from the supplied workbook and proposal."""
    indicators = [
        ("gdp_real_usd_2015", "NY.GDP.MKTP.KD", "Constant 2015 US$"),
        ("gdp_current_usd", "NY.GDP.MKTP.CD", "Current US$"),
        ("gdp_growth_pct", "NY.GDP.MKTP.KD.ZG", "% per year, real"),
        ("gdp_real_per_capita_usd_2015", "NY.GDP.PCAP.KD", "2015 US$/person"),
        ("agriculture_share_pct", "NV.AGR.TOTL.ZS", "% GDP, current prices"),
        ("industry_share_pct", "NV.IND.TOTL.ZS", "% GDP, current prices"),
        ("services_share_pct", "NV.SRV.TOTL.ZS", "% GDP, current prices"),
    ]
    return [
        {
            "field": field,
            "indicator": code,
            "unit": unit,
            "url": f"https://data.worldbank.org/indicator/{code}?locations=VN",
        }
        for field, code, unit in indicators
    ]


def write_json(path, value):
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
    )


def build():
    """Integrate all inputs and verify the observable arithmetic."""
    gdp = validate_years(read_csv("vietnam_gdp_1990_2024(2).csv"), "GDP")
    pc = validate_years(
        read_csv("vietnam_gdp_per_capita_optional_1990_2024(2).csv"),
        "Per capita",
    )
    crosscheck = validate_years(
        read_csv("growth_crosscheck(2).csv"),
        "Supplied crosscheck",
    )
    workbook = RAW / "vietnam_gdp_sector_1990_2024(2).xlsx"
    metadata = pd.read_excel(workbook, sheet_name="Nguon va dinh nghia", header=2)
    require(
        any("VNM" in str(value) for value in metadata.iloc[:, 1]),
        "Workbook metadata must identify Vietnam / VNM",
    )
    sectors = pd.read_excel(workbook, sheet_name="Co cau GDP", header=3)
    require(sectors.shape[1] == 6, "Unexpected sector workbook schema")
    sectors.columns = [
        "year", "agriculture_share_pct", "industry_share_pct",
        "services_share_pct", "source_residual_share_pct", "source_url",
    ]
    sectors = validate_years(sectors, "Sectors")
    annual = gdp.merge(pc, on=["country_code", "year"], validate="one_to_one")
    annual = annual.merge(sectors, on="year", validate="one_to_one")

    for sector in SECTORS:
        share = annual[f"{sector}_share_pct"]
        require(share.between(0, 100).all(), f"Invalid share: {sector}")
        annual[f"{sector}_value_added_current_usd"] = (
            share / 100 * annual["gdp_current_usd"]
        )

    annual["residual_share_pct"] = 100 - annual[
        [f"{sector}_share_pct" for sector in SECTORS]
    ].sum(axis=1)
    require(
        annual["residual_share_pct"].ge(-TOLERANCE_PP).all(),
        "Sector shares exceed the GDP denominator",
    )
    residual_error = (
        annual["residual_share_pct"] - annual["source_residual_share_pct"]
    ).abs().max()
    require(residual_error < TOLERANCE_PP, "Residual mismatch")
    local_rates = annual["gdp_real_usd_2015"].pct_change() * 100
    differences = local_rates - annual["gdp_growth_pct"]
    require(differences.iloc[1:].abs().max() < TOLERANCE_PP, "Local growth mismatch")
    require(
        (crosscheck["official_growth_pct"] - annual["gdp_growth_pct"])
        .abs().max() < TOLERANCE_PP,
        "Supplied growth does not match GDP table",
    )
    calculated_difference = (
        crosscheck["recalculated_growth_pct"] - crosscheck["official_growth_pct"]
    )
    require(
        (calculated_difference - crosscheck["difference_percentage_points"])
        .abs().max() < TOLERANCE_PP,
        "Supplied crosscheck differences are inconsistent",
    )
    require(
        calculated_difference.abs().max() < TOLERANCE_PP,
        "Supplied growth check exceeds tolerance",
    )
    numeric = annual.select_dtypes(include="number")
    require(not numeric.isin([float("inf"), -float("inf")]).any().any(), "Infinite value")
    for field in ("gdp_real_usd_2015", "gdp_current_usd", "gdp_real_per_capita_usd_2015"):
        require(annual[field].gt(0).all(), f"Nonpositive GDP: {field}")

    rows = annual.to_dict(orient="records")
    long_rows = [
        {
            "country_code": "VNM", "year": row["year"], "sector": sector,
            "share_pct": row[f"{sector}_share_pct"],
            "value_added_current_usd": row[f"{sector}_value_added_current_usd"],
        }
        for row in rows
        for sector in SECTORS
    ]
    checks = crosscheck.to_dict(orient="records")
    for index, row in enumerate(checks):
        row["local_recalculated_growth_pct"] = (
            None if index == 0 else float(local_rates.iloc[index])
        )
        row["local_difference_pp"] = (
            None if index == 0 else float(differences.iloc[index])
        )

    report = {
        "status": "PASS", "annual_rows": len(rows), "sector_rows": len(long_rows),
        "missing_core_values": 0, "duplicate_years": 0,
        "local_growth_years": "1991–2024 (34 comparisons)",
        "max_local_growth_difference_pp": float(differences.iloc[1:].abs().max()),
        "max_supplied_growth_difference_pp": float(calculated_difference.abs().max()),
        "max_residual_difference_pp": float(residual_error),
        "tolerance_pp": TOLERANCE_PP,
        "first_year_check": "1990: supplied crosscheck only; 1989 GDP not provided.",
        "source_scope": "Internal checks on supplied files; no new WDI download or raw API audit.",
        "source_metadata": "Workbook: API updated 2026-07-13; downloaded 2026-10-03.",
        "user_study": "Not conducted. Template supplied for 3–5 students.",
        "peer_review": "Pending team review.",
        "sha256": {
            path.name: hashlib.sha256(path.read_bytes()).hexdigest()
            for path in sorted(RAW.iterdir())
        },
    }
    snapshot = {
        "annual": rows, "sectors": long_rows, "growthChecks": checks,
        "validation": report, "sources": source_records(),
    }
    annual.to_csv(DATA / "annual.csv", index=False, encoding="utf-8")
    pd.DataFrame(long_rows).to_csv(DATA / "sectors_long.csv", index=False)
    pd.DataFrame(checks).to_csv(DATA / "growth_validation.csv", index=False)
    pd.DataFrame(source_records()).to_csv(DATA / "source_log.csv", index=False)
    write_json(DATA / "snapshot.json", snapshot)
    write_json(DATA / "validation_report.json", report)
    (DATA / "snapshot.js").write_text(
        "// Generated from the supplied files; source precision retained.\n"
        + "window.GDP_SNAPSHOT = "
        + json.dumps(snapshot, ensure_ascii=False, indent=2, allow_nan=False)
        + ";\n",
        encoding="utf-8",
    )
    require(len(long_rows) == 105, "Unexpected long-table size")
    require(json.loads((DATA / "snapshot.json").read_text()) == snapshot, "JSON roundtrip")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    build()
