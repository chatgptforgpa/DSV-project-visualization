"""Rebuild the proposal's datasets from frozen WDI snapshots, without network access."""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
YEARS = list(range(1990, 2025))
SECTORS = [
    ('agriculture', 'Nông, lâm nghiệp và thủy sản', 'NV.AGR.TOTL.ZS'),
    ('industry', 'Công nghiệp và xây dựng', 'NV.IND.TOTL.ZS'),
    ('services', 'Dịch vụ', 'NV.SRV.TOTL.ZS'),
]
NATIONAL = {
    'gdp_real_usd_2015': 'NY.GDP.MKTP.KD',
    'gdp_growth_pct': 'NY.GDP.MKTP.KD.ZG',
    'gdp_current_usd': 'NY.GDP.MKTP.CD',
    'gdp_real_per_capita_usd_2015': 'NY.GDP.PCAP.KD',
}
VERSION = 'g2.02-v1'
PP_TOLERANCE = 1e-9


class ValidationError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise ValidationError(message)


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def write_bytes(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.read_bytes() == content:
        return
    temp = path.with_name(path.name + '.tmp')
    temp.write_bytes(content)
    temp.replace(path)


def write_json(path, content):
    write_bytes(path, (json.dumps(content, ensure_ascii=False, indent=2,
                                 allow_nan=False) + '\n').encode('utf-8'))


def write_csv(path, records):
    require(bool(records), f'Cannot export empty table: {path.name}')
    buffer = io.StringIO(newline='')
    writer = csv.DictWriter(buffer, fieldnames=list(records[0]), lineterminator='\n')
    writer.writeheader()
    writer.writerows(records)
    write_bytes(path, buffer.getvalue().encode('utf-8-sig'))


def load_snapshot(path, start_year):
    payload = read_json(path)
    require(isinstance(payload, list) and len(payload) == 2,
            f'{path.name}: expected [metadata, observations].')
    header, observations = payload
    require(int(header['pages']) == 1, f'{path.name}: incomplete API pagination.')
    require(len(observations) == int(header['total']),
            f'{path.name}: observation count does not match metadata.')
    lookup = {}
    for obs in observations:
        require(obs['countryiso3code'] == 'VNM', f'{path.name}: country must be VNM.')
        year = int(obs['date'])
        require(start_year <= year <= 2024, f'{path.name}: unexpected year {year}.')
        key = (obs['indicator']['id'], year)
        require(key not in lookup, f'{path.name}: duplicate indicator/year {key}.')
        value = obs['value']
        require(value is None or (type(value) in (int, float) and math.isfinite(value)),
                f'{path.name}: invalid numeric value at {key}.')
        lookup[key] = value
    return header, lookup


def source_value(lookup, code, year):
    require((code, year) in lookup, f'Missing observation: {code}, {year}.')
    value = lookup[code, year]
    require(value is not None, f'Missing required value: {code}, {year}; do not fill with zero.')
    return value


def validate_years(frame, label, country=True):
    require('year' in frame, f'{label}: missing year column.')
    require(not frame['year'].isna().any(), f'{label}: missing year.')
    values = pd.to_numeric(frame['year'], errors='raise')
    require(all(float(v).is_integer() for v in values), f'{label}: year must be integer.')
    frame['year'] = values.astype('int64')
    require(len(frame) == 35 and not frame['year'].duplicated().any(),
            f'{label}: expected 35 unique years.')
    require(sorted(frame['year'].tolist()) == YEARS, f'{label}: expected 1990-2024.')
    if country:
        require('country_code' in frame and frame['country_code'].eq('VNM').all(),
                f'{label}: country_code must be VNM.')
    return frame.sort_values('year').reset_index(drop=True)


def compare_numbers(actual, expected, columns, label, tolerance=0.0):
    require(actual['year'].tolist() == expected['year'].tolist(), f'{label}: year mismatch.')
    max_diff = 0.0
    for column in columns:
        require(column in actual and column in expected, f'{label}: missing column {column}.')
        left = pd.to_numeric(actual[column], errors='raise')
        right = pd.to_numeric(expected[column], errors='raise')
        require(not left.isna().any() and not right.isna().any(),
                f'{label}: missing values in {column}.')
        require(all(math.isfinite(float(v)) for v in [*left, *right]),
                f'{label}: non-finite values in {column}.')
        for year, a, b in zip(actual['year'], left, right):
            diff = abs(float(a) - float(b))
            max_diff = max(max_diff, diff)
            require(diff <= tolerance,
                    f'{label}: {column}/{year} differs from v1 by {diff}. Review before changing v1.')
    return max_diff


def records(frame):
    return frame.to_dict(orient='records')


def build(output):
    manifest = read_json(ROOT / 'data/input_manifest.json')
    for relative, expected in manifest['sha256'].items():
        path = ROOT / relative
        require(path.is_file(), f'Missing input file: {relative}')
        require(sha256(path) == expected, f'Input changed: {relative}. Review and version the input first.')

    national_header, national = load_snapshot(ROOT / 'data/raw/world_bank_gdp_raw.json', 1989)
    sector_header, sector = load_snapshot(ROOT / 'data/raw/world_bank_sector_raw.json', 1990)
    annual_rows = []
    sector_rows = []
    growth_rows = []
    max_nominal_difference = 0.0
    max_share_ratio_difference = 0.0

    for year in YEARS:
        row = {'country_code': 'VNM', 'year': year}
        for field, code in NATIONAL.items():
            row[field] = source_value(national, code, year)
            if field != 'gdp_growth_pct':
                require(row[field] > 0, f'{field}/{year}: expected a positive GDP level.')
        sector_gdp = source_value(sector, 'NY.GDP.MKTP.CD', year)
        require(row['gdp_current_usd'] == sector_gdp,
                f'GDP snapshots disagree at {year}; do not mix source revisions.')
        shares = []
        for key, label, code in SECTORS:
            share = source_value(sector, code, year)
            require(0 <= share <= 100, f'{code}/{year}: share outside 0-100%.')
            nominal = share / 100 * row['gdp_current_usd']
            reported_nominal = source_value(sector, code.replace('.ZS', '.CD'), year)
            require(math.isclose(nominal, reported_nominal, rel_tol=1e-10, abs_tol=0.01),
                    f'{key}/{year}: derived nominal value disagrees with raw WDI value added.')
            max_nominal_difference = max(max_nominal_difference, abs(nominal - reported_nominal))
            max_share_ratio_difference = max(max_share_ratio_difference,
                                            abs(share - reported_nominal / sector_gdp * 100))
            shares.append(share)
            row[f'{key}_share_pct'] = share
            row[f'{key}_value_added_current_usd'] = nominal
            sector_rows.append({'country_code': 'VNM', 'year': year, 'sector': key,
                                'sector_name_vi': label, 'share_pct': share,
                                'value_added_current_usd': nominal})
        row['residual_share_pct'] = 100 - sum(shares)
        require(row['residual_share_pct'] >= -PP_TOLERANCE, f'{year}: sector shares exceed 100%.')
        annual_rows.append(row)
        previous = source_value(national, 'NY.GDP.MKTP.KD', year - 1)
        require(previous > 0, f'{year - 1}: GDP must be positive to calculate growth.')
        growth = (row['gdp_real_usd_2015'] / previous - 1) * 100
        difference = growth - row['gdp_growth_pct']
        require(abs(difference) <= PP_TOLERANCE, f'{year}: growth crosscheck failed.')
        growth_rows.append({'year': year, 'official_growth_pct': row['gdp_growth_pct'],
                            'recalculated_growth_pct': growth,
                            'difference_percentage_points': difference})

    annual = pd.DataFrame(annual_rows)
    baseline_dir = ROOT / 'data/v1'
    baseline_gdp = validate_years(pd.read_csv(baseline_dir / 'vietnam_gdp_1990_2024.csv',
                                            float_precision='round_trip'), 'GDP v1')
    baseline_pc = validate_years(pd.read_csv(baseline_dir / 'vietnam_gdp_per_capita_optional_1990_2024.csv',
                                           float_precision='round_trip'), 'Per capita v1')
    baseline_growth = validate_years(pd.read_csv(baseline_dir / 'growth_crosscheck.csv',
                                               float_precision='round_trip'), 'Growth v1', country=False)
    workbook = pd.ExcelFile(baseline_dir / 'vietnam_gdp_sector_1990_2024.xlsx', engine='openpyxl')
    require({'Co cau GDP', 'Nguon va dinh nghia'} <= set(workbook.sheet_names),
            'Sector workbook: required sheets are missing.')
    metadata = pd.read_excel(workbook, sheet_name='Nguon va dinh nghia', header=2)
    scope = metadata.loc[metadata.iloc[:, 0].eq('Phạm vi')].iloc[:, 1].tolist()
    require(len(scope) == 1 and 'VNM' in str(scope[0]), 'Sector metadata must identify Vietnam/VNM.')
    baseline_sector = pd.read_excel(workbook, sheet_name='Co cau GDP', header=3)
    require(baseline_sector.shape[1] == 6, 'Sector workbook: expected six columns.')
    baseline_sector.columns = ['year', 'agriculture_share_pct', 'industry_share_pct',
                               'services_share_pct', 'residual_share_pct', 'source_url']
    baseline_sector = validate_years(baseline_sector, 'Sector v1', country=False)
    workbook.close()
    baseline_checks = {
        'gdp_max_abs_difference': compare_numbers(annual, baseline_gdp, list(NATIONAL)[:3], 'GDP v1'),
        'per_capita_max_abs_difference': compare_numbers(annual, baseline_pc,
                                                        [list(NATIONAL)[3]], 'Per capita v1'),
        'sector_share_max_abs_difference_pp': compare_numbers(annual, baseline_sector,
                                                             [f'{s[0]}_share_pct' for s in SECTORS],
                                                             'Sector shares v1'),
        'residual_max_abs_difference_pp': compare_numbers(annual, baseline_sector,
                                                         ['residual_share_pct'], 'Residual v1', PP_TOLERANCE),
        'growth_max_abs_difference_pp': compare_numbers(pd.DataFrame(growth_rows), baseline_growth,
                                                        list(growth_rows[0])[1:], 'Growth v1', PP_TOLERANCE),
    }
    require(source_value(national, 'NY.GDP.MKTP.KD', 2015) ==
            source_value(national, 'NY.GDP.MKTP.CD', 2015), 'Reference-year GDP check failed.')
    source_log = read_json(ROOT / 'data/source_info.json')['series']
    field_dictionary = [
        {'field': 'country_code', 'type': 'string', 'unit': None, 'meaning_vi': 'Mã ISO3 VNM'},
        {'field': 'year', 'type': 'integer', 'unit': 'calendar year', 'meaning_vi': 'Năm 1990-2024'},
    ]
    national_definitions = [
        ('gdp_real_usd_2015', 'constant 2015 US$', 'GDP thực theo giá cố định 2015'),
        ('gdp_growth_pct', 'percent per year', 'Tăng trưởng GDP thực hằng năm; 7.04 nghĩa là 7.04%'),
        ('gdp_current_usd', 'current US$', 'GDP theo giá hiện hành'),
        ('gdp_real_per_capita_usd_2015', 'constant 2015 US$ per person', 'GDP thực bình quân đầu người; thuộc core scope'),
    ]
    for field, unit, meaning in national_definitions:
        field_dictionary.append({'field': field, 'type': 'number', 'unit': unit,
                                 'meaning_vi': meaning, 'indicator_code': NATIONAL[field]})
    for key, label, code in SECTORS:
        field_dictionary.extend([
            {'field': f'{key}_share_pct', 'type': 'number', 'unit': 'percent of GDP at current prices',
             'meaning_vi': f'Tỷ trọng {label}', 'indicator_code': code},
            {'field': f'{key}_value_added_current_usd', 'type': 'number', 'unit': 'current US$',
             'meaning_vi': f'Giá trị tăng thêm {label}, tính từ tỷ trọng và GDP hiện hành',
             'formula': f'{key}_share_pct / 100 * gdp_current_usd'},
        ])
    field_dictionary.append({'field': 'residual_share_pct', 'type': 'number', 'unit': 'percent of GDP at current prices',
                             'meaning_vi': 'Phần dư tính toán, không phải ngành thứ tư',
                             'formula': '100 - (agriculture_share_pct + industry_share_pct + services_share_pct)'})
    dictionary = {
        'dataset_version': VERSION, 'country_code': 'VNM', 'year_start': 1990, 'year_end': 2024,
        'annual_rows': 35, 'sector_rows': 105, 'annual_key': ['country_code', 'year'],
        'sector_key': ['country_code', 'year', 'sector'], 'all_seven_series_are_core': True,
        'annual_fields': field_dictionary,
        'sector_fields': [
            {'field': 'country_code', 'type': 'string', 'meaning_vi': 'Mã ISO3 VNM'},
            {'field': 'year', 'type': 'integer', 'meaning_vi': 'Năm 1990-2024'},
            {'field': 'sector', 'type': 'string', 'allowed': [s[0] for s in SECTORS]},
            {'field': 'sector_name_vi', 'type': 'string', 'meaning_vi': 'Tên ngành tiếng Việt'},
            {'field': 'share_pct', 'type': 'number', 'unit': 'percent of GDP at current prices'},
            {'field': 'value_added_current_usd', 'type': 'number', 'unit': 'current US$',
             'formula': 'share_pct / 100 * gdp_current_usd from annual table for the same year'},
        ],
        'growth_validation_fields': {
            'year': 'Calendar year; includes 1990 using auxiliary GDP 1989.',
            'official_growth_pct': 'Official annual real growth; percent.',
            'recalculated_growth_pct': '(real_gdp_t / real_gdp_previous - 1) * 100; percent.',
            'difference_percentage_points': 'recalculated_growth_pct - official_growth_pct; percentage points.',
        },
        'source_snapshots': [
            {'file': 'data/raw/world_bank_gdp_raw.json', 'api_last_updated': national_header['lastupdated']},
            {'file': 'data/raw/world_bank_sector_raw.json', 'api_last_updated': sector_header['lastupdated']},
        ],
        'license': 'CC BY 4.0', 'source_name': 'World Bank World Development Indicators',
        'display_rules': {
            'gdp_billions': 'Divide USD values by 1e9 only when displaying; retain full source precision.',
            'percent_values': '7.04 is 7.04%; do not multiply by 100 again.',
            'residual_zero_tolerance_pp': PP_TOLERANCE,
            'residual': 'Display abs(residual) < 1e-9 pp as zero; preserve stored source precision.',
            'missing_values': 'Do not impute or convert missing observations to zero. This version requires complete core inputs.',
            'comparability_boundary_year': 2010,
            'comparability_note_vi': 'Phần dư thay đổi quanh 2010. Cần lưu ý tính so sánh; không suy ra có ngành mới hay thuế trước đó bằng 0.',
            'causal_note_vi': 'Biểu đồ thể hiện quan hệ quan sát, không chứng minh tác động nhân quả hay đóng góp vào tăng trưởng GDP thực.',
            'per_capita_note_vi': 'GDP/người là sản lượng bình quân, không phải thu nhập hộ gia đình.',
        },
        'transformations': [
            'Keep VNM and years 1990-2024; preserve auxiliary 1989 real GDP for validation.',
            'Read the supplied sector workbook header on row 4 and verify VNM metadata.',
            'Integrate seven core economic series on country_code/year; sort years ascending.',
            'Calculate three current-US$ sector values using current-price GDP only.',
            'Retain 100 minus the original three sector shares as a separate residual.',
            'Create 105 year-sector records; retain official growth as the chart series.',
        ],
        'v1_change_log': [
            'No changes to the seven source economic series; baseline matches checked before export.',
            'Add integrated annual/sector CSV and JSON tables and derived nominal sector values.',
            'Treat real GDP per capita as core according to the supplied proposal; keep original filename intact.',
            'Residual differences up to 1e-9 percentage points may result from floating-point arithmetic.',
        ],
        'deferred_workflow_tasks': {'G2.04': 'Descriptive analysis and numeric answers, due 2026-10-10.',
                                    'G2.07': 'Endpoint comparison, cumulative growth and CAGR, due 2026-10-16.'},
    }
    outputs = {
        'annual_1990_2024.csv': records(annual), 'annual_1990_2024.json': records(annual),
        'sectors_long_1990_2024.csv': sector_rows, 'sectors_long_1990_2024.json': sector_rows,
        'growth_crosscheck.csv': growth_rows, 'source_log.csv': source_log,
    }
    for filename, rows in outputs.items():
        if filename.endswith('.csv'):
            write_csv(output / filename, rows)
        else:
            write_json(output / filename, rows)
    write_json(output / 'metadata_and_dictionary.json', dictionary)
    # Verify serialized numeric data, year/sector keys and JSON strictness after export.
    for filename, expected in [('annual_1990_2024.json', records(annual)),
                               ('sectors_long_1990_2024.json', sector_rows)]:
        require(read_json(output / filename) == expected, f'{filename}: JSON roundtrip mismatch.')
    for filename, expected in [('annual_1990_2024.csv', annual),
                               ('sectors_long_1990_2024.csv', pd.DataFrame(sector_rows)),
                               ('growth_crosscheck.csv', pd.DataFrame(growth_rows))]:
        readback = pd.read_csv(output / filename, float_precision='round_trip')
        pd.testing.assert_frame_equal(readback, expected, check_dtype=False)
    report = {
        'status': 'PASS', 'dataset_version': VERSION, 'annual_rows': len(annual),
        'sector_rows': len(sector_rows), 'year_start': 1990, 'year_end': 2024,
        'missing_core_values': 0, 'duplicate_annual_keys': int(annual.duplicated(['country_code', 'year']).sum()),
        'duplicate_sector_keys': int(pd.DataFrame(sector_rows).duplicated(['country_code', 'year', 'sector']).sum()),
        'source_input_integrity': 'PASS', 'v1_numeric_checks': baseline_checks,
        'growth_checked_years': [1990, 2024], 'auxiliary_1989_real_gdp_used': True,
        'max_growth_difference_pp': max(abs(r['difference_percentage_points']) for r in growth_rows),
        'max_derived_nominal_vs_raw_difference_usd': max_nominal_difference,
        'max_share_vs_raw_value_ratio_difference_pp': max_share_ratio_difference,
        'source_snapshot_agreement': 'PASS', 'csv_json_roundtrip': 'PASS',
        'imputed_values': 0, 'source_values_rounded': 0,
        'scope': 'Frozen WDI snapshot, baseline agreement and internal arithmetic; no new download or independent NSO/IMF audit.',
        'peer_review_by_ngan': 'PENDING',
        'output_sha256': {name: sha256(output / name) for name in [*outputs, 'metadata_and_dictionary.json']},
    }
    write_json(output / 'validation_report.json', report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'data/processed',
                        help='Output directory; default: package/data/processed.')
    args = parser.parse_args()
    output = args.output.resolve()
    protected = [ROOT / 'data/raw', ROOT / 'data/v1', ROOT / 'scripts']
    for folder in protected:
        require(output != folder and folder not in output.parents,
                f'Output directory must not overwrite inputs or scripts: {output}')
    try:
        report = build(output)
    except (ValidationError, KeyError, ValueError, OSError, AssertionError, IndexError) as error:
        failure = {'status': 'FAIL', 'dataset_version': VERSION, 'error': str(error),
                   'peer_review_by_ngan': 'PENDING',
                   'instruction': 'Do not use previously generated output after a failed run; review the input or error and rerun.'}
        write_json(output / 'validation_report.json', failure)
        print(json.dumps(failure, ensure_ascii=False, indent=2))
        return 1
    print(f"PASS: {report['annual_rows']} annual rows, {report['sector_rows']} sector rows.")
    print(f"Growth checked for 1990-2024 using GDP 1989; max difference {report['max_growth_difference_pp']:.3g} pp.")
    print(f'Output: {output}')
    print('Peer review by Ngan: PENDING. Local PASS does not complete the peer-review step.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
