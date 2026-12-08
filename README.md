# Vietnam GDP Observatory — DSDV Project

An interactive exploration of Vietnam's economic structure, GDP and real growth,
using the four supplied datasets for **1990–2024**. All chart values come from
the supplied snapshot. The website does not fetch newer WDI observations.

## Chạy nhanh trên Windows

1. Giải nén **toàn bộ** `Vietnam_GDP_Project.zip` bằng **Extract All**.
2. Mở thư mục `Vietnam_GDP_Project`, nhấp đúp `index.html` bằng Chrome hoặc Edge.
3. Giữ `script.js`, `style.css`, thư mục `data` và `vendor` cùng vị trí đã giải nén.
4. Không cần Internet, tài khoản, database, npm hoặc cài D3 để xem dashboard.

Nếu không muốn giải nén, mở file riêng `Vietnam_GDP_Standalone.html`.
Bản này đã nhúng mã, thư viện, dữ liệu và các file tải xuống cần thiết.
Để chỉnh sửa và học code, dùng bản tách file trong ZIP.

Trong bản tách file, nút tải lại ZIP/HTML trỏ tới website online. Bản standalone
đã nhúng ZIP để tải mã nguồn khi offline.

## Run through a local server

Recommended for coursework and development, because it exercises the actual
`d3.csv()` loading path. With Python installed, run inside the extracted folder:

```bash
python -m http.server 8000
```

Open `http://localhost:8000`. In the hosted source repository the application is
under `dist/`; run `python -m http.server 8000 --directory dist` from that root.

When opened via `file://`, the website uses the same validated observations in
`data/snapshot.js`. A failed HTTP CSV load displays a visible error and a button
to use the bundled snapshot; it never silently substitutes fictional data.

## Files

| File | Purpose |
|---|---|
| `index.html` | Semantic page structure, controls, five sections and accessibility labels |
| `script.js` | Eleven numbered blocks of named functions: loading, calculations, state, charts, tables and export |
| `style.css` | Seven numbered style blocks, responsive layout, focus states and print styles |
| `vendor/d3.v7.js` | Official unminified D3 7.9.0, stored locally for offline use |
| `data/raw/` | The four original files, preserved byte for byte |
| `data/annual.csv` | Integrated 35-row annual dataset with nominal sector values |
| `data/sectors_long.csv` | 105 year–sector records |
| `data/growth_validation.csv` | Supplied checks and locally recomputed 1991–2024 checks |
| `data/snapshot.js`, `data/snapshot.json` | Same observations, metadata, source codes and validation |
| `tools/prepare_data.py` | Reproducible preparation from the actual four supplied inputs |
| `tools/prepare_data_original.py` | Original uploaded preparation script, retained unmodified |
| `tests/data.test.cjs` | Independent numeric oracles and input/edge-case tests |
| `NOTES.md` | Architecture, six-lab mapping and explanation of key functions |
| `EVALUATION_TEMPLATE.csv` | Blank worksheet for the planned human usability study |

The repository uses `dist/` for deployment; the ZIP puts the application files
at the top of its project folder for easy opening. Preparation and tests support
both directory layouts. Generated download files are excluded from the source ZIP
to avoid recursive archives.

## Research questions and functionality

| Proposal question | Working features |
|---|---|
| Q1: How did sector shares change? | Original-share stacked area/lines, persistent sector focus, comparison bars and percentage-point table |
| Q2: Can share fall while sector value rises? | Selected-sector share/value switch, nominal values in the year detail and comparison table |
| Q3: How does composition coincide with growth? | Official growth timeline, selected-sector scatterplot, descriptive Pearson r and growth distribution |
| Q4: How does GDP/person evolve relative to GDP? | Separate real per-capita timeline, endpoint growth/CAGR, common-start index |

Additional controls include period presets, brush range selection, Undo range,
Reset, click-to-pin year, Escape to release, year playback, keyboard inspection,
legend hover and click-lock, sortable/searchable data tables, optional proportional
bubbles, rectangular scatter selection, linked histogram selections, CSV/JSON/SVG
exports, reproducible view links and an offline single-file version.

The provisional dashboard **Design A** is the main experience. Elements of Designs
B and C are integrated as extra views, rather than separate unrelated applications.

## Important analytical definitions

- Sector value (current US$) = original sector share / 100 × current-US$ GDP.
- Shares are never multiplied by constant-price GDP or renormalized to 100%.
- Residual = 100 − the sum of the three original shares. It is not an industry.
- Absolute residuals below `1e-9` pp display as zero; raw values remain unchanged.
- Share change is measured in percentage points, not percent growth.
- Endpoint growth = `(end / start - 1) * 100`.
- CAGR = `((end / start) ** (1 / (endYear - startYear)) - 1) * 100`.
- An index uses `value / selectedStartValue * 100` for both real series.
- A single-year comparison has zero change, index 100 and CAGR N/A.
- The GDP display switch does not change the official annual **real** growth series.
- GDP/person is average output, not household income.
- Scatterplot associations do not establish causation or real-growth contributions.
- The residual change around 2010 is flagged for comparability review.

## Reproduce preparation and tests

Python 3 with pandas and openpyxl is only needed to rebuild the prepared data.
The already-built website itself has no installation requirements.

```bash
python -m pip install -r requirements.txt
python tools/prepare_data.py
node tests/data.test.cjs
```

`prepare_data.py` checks country, 35 unique complete years, missing values, sector
shares, nominal values, residual agreement and official growth consistency. It
preserves source precision and produces 35 annual and 105 sector records.

The uploaded original script depends on raw WDI JSON snapshots, an input manifest,
source metadata and a different directory layout that were not supplied. It is
preserved for reference; this package's active preparer uses the four available
inputs directly. No raw WDI snapshot is fabricated.

Local independent growth recomputation is possible for **1991–2024**. For **1990**,
only the supplied crosscheck is available: the necessary 1989 real GDP observation
was not included. The app does not claim an independent 1990 check, fresh download,
or verification against missing raw-API files.

The technical test suite has 101 assertions, including externally calculated
numeric expectations, invalid inputs, units, CAGR boundaries, growth reconciliation,
histogram observation conservation and zero-variance correlation.

## Technology adjustment and team review

The proposal specified Plotly.js. This implementation deliberately uses **D3 v7**
so the six labs' data binding, scales, SVG paths, transitions and event handling
are actually present in the project. The research objectives and calculations
are preserved. Record this implementation adjustment in the final project report.

The planned human study with 3–5 students and target of 80% unassisted success
has **not been conducted**. The included evaluation worksheet is blank. A completed
technical check is not a fabricated user study or a completed peer review.

AI assistance was used for implementation, documentation and technical checks.
The team should review the code, reproduce the results and be able to explain
and modify the functions during the presentation.

## Team

- Nguyễn Hoàng Thiên Tứ — ITDSIU25050 — Leader & Visualization Lead
- Nguyễn Vinh — ITDSIU25052 — Data & Analysis Lead
- Nguyễn Thị Kim Ngân — ITDSIU25023 — Web & Integration Lead

## Data attribution

World Bank, World Development Indicators, CC BY 4.0. The supplied workbook records
an API update of 13 July 2026 and download on 3 October 2026. The source log and
Data & sources page list the seven exact indicator codes and URLs.

D3 7.9.0 © Mike Bostock, ISC license. See `vendor/LICENSE-D3.txt`.
