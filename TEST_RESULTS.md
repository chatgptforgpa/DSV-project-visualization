# Technical validation record

Test date: 12 November 2026. This record describes technical checks, not a human study.

## Automated data and calculation checks

Command: `node tests/data.test.cjs` — **101 assertions passed**.

Checks cover 35 annual records, 105 sector rows, country/year keys, blank/invalid
numeric fields, duplicate/missing years, out-of-range shares, residual arithmetic,
nominal-price sector values, endpoint percentage changes, 34-year CAGR, single-year
N/A, base-100 indexes, 34 adjacent-year growth computations, histogram conservation
for 5/8/10 bins and correlation edge cases.

Independent expected values used by the tests include:

| Measure | Expected result |
|---|---:|
| 1990–2024 real GDP CAGR | 6.673428% |
| 1990–2024 real GDP/person CAGR | 5.323900% |
| 2015–2024 real GDP CAGR | 6.028871% |
| Agriculture share change, 1990–2024 | −26.707808 pp |
| Agriculture nominal value, 2024 | US$57.296768bn |

Preparation report: PASS. Maximum local growth difference: approximately
6.173 × 10⁻¹³ pp. Original files are retained with SHA-256 hashes.

## Browser observations

| Scenario | Observed result |
|---|---|
| Initial overview | Four correct 2024 KPIs; linked composition and national timelines |
| 2015–2024 comparison | GDP CAGR 6.03%; GDP/person CAGR 5.04%; endpoint changes correct |
| Single year 2024 | Zero endpoint change; index 100; CAGR N/A; visible point/column |
| Relationship view | 35 circles; adjustable measure and proportional area legend |
| Histogram | Eight bins initially; counts sum to 35 |
| Data search 2024 | One row with 476.32bn, 405.21bn, 7.04%, 4012.51/person |
| Search no-match | Explicit empty result message |
| Keyboard year selection | Right arrow advances 2009 to 2010 and pins the readout |
| GDP price switch | GDP unit changes to current US$; real growth stays 6.42% for 2010 |
| Share link | Reload restores 2010 pin, current-price GDP and sector-line view |
| CSV download | Browser produced a valid numeric 35-row CSV |
| SVG download | Browser produced a standalone SVG with title, period, units and source |
| 390px viewport | Navigation scrolls; controls wrap; metric cards become two columns |
| Missing HTTP CSV | Visible 404 load error; explicit bundled-snapshot button restores dashboard |
| Undo range | 2010–2020 returned to 2010–2024 without altering source records |
| Sector lock / Escape | Services opacity 1, other sectors 0.18; Escape restored all to 1 |
| Standalone build | No external script or stylesheet references; bundled snapshot loaded |
| Offline source download | Embedded ZIP downloaded and matched the original archive byte for byte |
| Extracted source ZIP | Successfully extracted; all 101 assertions passed in the portable folder layout |

During packaging QA, a formatted multiline `<html>` tag prevented the standalone
flag from being inserted. The packager was changed to match the HTML tag rather
than a fixed one-line string. The standalone load, comparison and embedded ZIP
download were then rechecked successfully.

## Scope limits

- The 1990 independent growth check remains unavailable without GDP 1989.
- No fresh WDI download or agreement with unavailable raw API files is claimed.
- The proposal's 3–5-person user study, 80% success target and team peer review
  remain pending. `EVALUATION_TEMPLATE.csv` contains blank observation fields.
- This is a frozen historical snapshot, not a forecasting or live-update system.
