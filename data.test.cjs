/* Independent expected values + edge cases for the actual application helpers. */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const appRoot = fs.existsSync(path.join(root, "dist")) ? path.join(root, "dist") : root;
const d3 = require(path.join(appRoot, "vendor/d3.v7.js"));
const snapshot = JSON.parse(fs.readFileSync(path.join(appRoot, "data/snapshot.json")));
const context = {
  window: { d3 },
  document: { readyState: "loading", addEventListener() {} },
  console,
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(appRoot, "script.js"), "utf8"), context);
const app = context.window.GDPApp;
let assertions = 0;

function near(actual, expected, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
  assertions += 1;
}

function test(name, action) {
  action();
  console.log(`PASS ${name}`);
}

test("All 35 annual keys and supplied metadata validate", () => {
  const rows = app.validateAnnualRows(snapshot.annual);
  assert.equal(rows.length, 35);
  app.validateSnapshotMetadata(snapshot, rows);
  assertions += 2;
});

test("Numeric blanks and malformed values never become zero", () => {
  for (const value of ["", " ", null, undefined, "N/A", "Infinity"]) {
    assert.equal(app.toNumber(value), null);
    assertions += 1;
  }
  assert.equal(app.toNumber("0"), 0);
  assertions += 1;
});

test("Invalid inputs fail explicitly", () => {
  const variants = [
    [],
    snapshot.annual.slice(1),
    [...snapshot.annual.slice(0, -1), snapshot.annual[0]],
    snapshot.annual.map((row, i) => (i ? row : { ...row, gdp_current_usd: "" })),
    snapshot.annual.map((row, i) => (i ? row : { ...row, country_code: "USA" })),
    snapshot.annual.map((row, i) => (i ? row : { ...row, agriculture_share_pct: 101 })),
    snapshot.annual.map((row, i) => (i ? row : { ...row, residual_share_pct: 50 })),
    snapshot.annual.map((row, i) =>
      i
        ? row
        : {
            ...row,
            agriculture_value_added_current_usd:
              (row.agriculture_share_pct / 100) * row.gdp_real_usd_2015,
          },
    ),
  ];
  variants.forEach((rows) => {
    assert.throws(() => app.validateAnnualRows(rows));
    assertions += 1;
  });
});

test("GDP and per-capita CAGR match independent endpoint calculations", () => {
  const first = snapshot.annual[0];
  const base2015 = snapshot.annual.find((row) => row.year === 2015);
  const last = snapshot.annual[34];
  const gdp = app.calculatePeriod(
    first.gdp_real_usd_2015,
    last.gdp_real_usd_2015,
    1990,
    2024,
  );
  near(gdp.change, 799.3165269);
  near(gdp.cagr, 6.673428);
  const pc = app.calculatePeriod(
    first.gdp_real_per_capita_usd_2015,
    last.gdp_real_per_capita_usd_2015,
    1990,
    2024,
  );
  near(pc.change, 483.331776);
  near(pc.cagr, 5.3239);
  const recent = app.calculatePeriod(
    base2015.gdp_real_usd_2015,
    last.gdp_real_usd_2015,
    2015,
    2024,
  );
  near(recent.cagr, 6.028871);
  assert.equal(gdp.elapsed, 34);
  assertions += 1;
});

test("Sector share decline is not confused with nominal value decline", () => {
  const first = snapshot.annual[0];
  const last = snapshot.annual[34];
  near(last.agriculture_share_pct - first.agriculture_share_pct, -26.707808, 1e-6);
  near(app.sectorValue(first, "agriculture") / 1e9, 2.506942, 1e-6);
  near(app.sectorValue(last, "agriculture") / 1e9, 57.296768, 1e-6);
  assert.equal(app.sectorValue(last, "residual"), null);
  assertions += 1;
});

test("Single-year and invalid period boundaries", () => {
  const result = app.calculatePeriod(100, 100, 2024, 2024);
  assert.equal(result.change, 0);
  assert.equal(result.cagr, null);
  assert.equal(app.indexedValue(100, 100), 100);
  assert.equal(app.indexedValue(100, 0), null);
  assert.equal(app.calculatePeriod(0, 100, 1990, 2024).cagr, null);
  assert.equal(app.calculatePeriod(100, 100, 2024, 1990).change, null);
  near(app.displayResidual(5e-14), 0);
  near(app.displayResidual(8.100574), 8.100574);
  assertions += 6;
});

test("Every annual interval reproduces official real growth", () => {
  snapshot.annual.slice(1).forEach((row, index) => {
    const previous = snapshot.annual[index];
    near(
      (row.gdp_real_usd_2015 / previous.gdp_real_usd_2015 - 1) * 100,
      row.gdp_growth_pct,
      1e-9,
    );
  });
  assert.equal(snapshot.growthChecks[0].local_recalculated_growth_pct, null);
  assertions += 1;
});

test("Exact bin count, conserved observations and single-year distribution", () => {
  for (const count of [5, 8, 10]) {
    for (const rows of [
      snapshot.annual,
      snapshot.annual.slice(-1),
      snapshot.annual.slice(-10),
    ]) {
      const bins = app.createGrowthBins(rows, count);
      assert.equal(bins.length, count);
      assert.equal(
        bins.reduce((sum, bin) => sum + bin.length, 0),
        rows.length,
      );
      const keys = bins.flat().map((row) => row.year);
      assert.equal(new Set(keys).size, rows.length);
      assertions += 3;
    }
  }
});

test("Constant-domain and correlation edge cases", () => {
  const domain = app.numericDomain([0, 0]);
  assert.ok(domain[1] > domain[0]);
  assert.equal(
    app.pearsonCorrelation(
      [{ x: 1, y: 2 }],
      (r) => r.x,
      (r) => r.y,
    ),
    null,
  );
  assert.equal(
    app.pearsonCorrelation(
      [
        { x: 1, y: 2 },
        { x: 1, y: 3 },
        { x: 1, y: 4 },
      ],
      (r) => r.x,
      (r) => r.y,
    ),
    null,
  );
  near(
    app.pearsonCorrelation(
      [
        { x: 1, y: 2 },
        { x: 2, y: 4 },
        { x: 3, y: 6 },
      ],
      (r) => r.x,
      (r) => r.y,
    ),
    1,
  );
  assertions += 3;
});

console.log(`\n${assertions} assertions passed. Human usability study remains pending.`);
