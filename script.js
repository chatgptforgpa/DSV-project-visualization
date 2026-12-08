/* ==========================================================================
   VIETNAM GDP OBSERVATORY
   DSDV project · D3 v7 · supplied snapshot, 1990–2024

   Sections:
   01 Constants and shared state       07 Comparison charts
   02 Data loading and validation     08 Relationship charts
   03 Pure calculations               09 Tables and provenance
   04 Controls and state transitions  10 Export and share
   05 Reusable SVG infrastructure     11 Startup and public test helpers
   06 Overview charts

   Source data is immutable. Sorting/filtering creates new arrays.
   Temporary hover and persistent selections are deliberately separate.
   ========================================================================== */

(function () {
  "use strict";

  // ========================================================================
  // 01. Constants and shared application state
  // ========================================================================

  const MIN_YEAR = 1990;
  const MAX_YEAR = 2024;
  const EPSILON = 1e-9;
  const BILLION = 1e9;

  const SECTORS = [
    { key: "agriculture", name: "Agriculture", color: "#17816c" },
    { key: "industry", name: "Industry & construction", color: "#536bb0" },
    { key: "services", name: "Services", color: "#df9b48" },
    { key: "residual", name: "Calculated residual", color: "#a7afb5" },
  ];

  const FIELD_NAMES = {
    gdp_current_usd: "GDP, current US$",
    gdp_real_usd_2015: "GDP, constant 2015 US$",
    gdp_growth_pct: "Annual real GDP growth",
    gdp_real_per_capita_usd_2015: "Real GDP per capita",
    agriculture_share_pct: "Agriculture, forestry & fishing",
    industry_share_pct: "Industry including construction",
    services_share_pct: "Services",
  };

  const CORE_FIELDS = [
    "gdp_current_usd",
    "gdp_real_usd_2015",
    "gdp_growth_pct",
    "gdp_real_per_capita_usd_2015",
    "agriculture_share_pct",
    "industry_share_pct",
    "services_share_pct",
    "residual_share_pct",
  ];

  const DEFAULTS = {
    view: "overview",
    start: MIN_YEAR,
    end: MAX_YEAR,
    year: MAX_YEAR,
    pinned: false,
    sector: "agriculture",
    sectorLock: null,
    gdpMode: "real",
    compositionMode: "stack",
    sectorMode: "share",
    compareMode: "share",
    compareSort: "original",
    scatterMetric: "growth",
    bubbleSize: false,
    bins: 8,
  };

  const state = {
    ...DEFAULTS,
    hoverYear: null,
    hoverSector: null,
    rangeHistory: [],
    brushEnabled: false,
    brushedYears: [],
    tableMode: "annual",
    tableSearch: "",
    tableAll: false,
    tableSort: "year",
    tableDirection: 1,
  };

  const model = {
    rows: [],
    byYear: new Map(),
    snapshot: null,
    ready: false,
    mode: "",
  };

  const charts = new Map();
  let playbackTimer = null;
  let toastTimer = null;
  let resizeTimer = null;
  let renderToken = 0;

  const $ = (id) => document.getElementById(id);
  const d3lib = () => window.d3;
  const reduceMotion = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const duration = () => (reduceMotion() ? 0 : 280);

  // ========================================================================
  // 02. Loading, numeric parsing and validation
  // ========================================================================

  function toNumber(value) {
    if (value === null || value === undefined || String(value).trim() === "") {
      return null;
    }

    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function requireValue(condition, message) {
    if (!condition) {
      throw new Error(message);
    }
  }

  function parseAnnualRow(raw) {
    const row = { ...raw, year: toNumber(raw.year) };
    const fields = [
      ...CORE_FIELDS,
      "source_residual_share_pct",
      ...SECTORS.slice(0, 3).map((sector) => `${sector.key}_value_added_current_usd`),
    ];

    fields.forEach((field) => {
      row[field] = toNumber(raw[field]);
    });

    return row;
  }

  function validateAnnualRows(input) {
    requireValue(
      Array.isArray(input) && input.length > 0,
      "The annual dataset is empty.",
    );
    const rows = input.map(parseAnnualRow).sort((a, b) => a.year - b.year);
    const seen = new Set();

    rows.forEach((row) => {
      requireValue(
        row.country_code === "VNM",
        "Unexpected country code; VNM is required.",
      );
      requireValue(Number.isInteger(row.year), "An annual record has an invalid year.");
      requireValue(!seen.has(row.year), `Duplicate annual key: ${row.year}.`);
      seen.add(row.year);

      CORE_FIELDS.forEach((field) => {
        requireValue(row[field] !== null, `${row.year}: missing or invalid ${field}.`);
      });

      ["gdp_current_usd", "gdp_real_usd_2015", "gdp_real_per_capita_usd_2015"].forEach(
        (field) => {
          requireValue(row[field] > 0, `${row.year}: ${field} must be positive.`);
        },
      );

      let totalShare = 0;

      SECTORS.slice(0, 3).forEach((sector) => {
        const share = row[`${sector.key}_share_pct`];
        requireValue(share >= 0 && share <= 100, `${row.year}: invalid sector share.`);
        totalShare += share;

        const field = `${sector.key}_value_added_current_usd`;
        const expected = (share / 100) * row.gdp_current_usd;
        requireValue(row[field] !== null, `${row.year}: missing nominal sector value.`);
        requireValue(
          Math.abs(row[field] - expected) <= Math.max(0.001, expected * 1e-12),
          `${row.year}: sector value must use current-price GDP.`,
        );
      });

      requireValue(totalShare <= 100 + EPSILON, `${row.year}: shares exceed 100%.`);
      requireValue(
        Math.abs(100 - totalShare - row.residual_share_pct) <= EPSILON,
        `${row.year}: inconsistent residual.`,
      );
    });

    requireValue(rows.length === 35, "Expected all 35 annual observations, 1990–2024.");
    requireValue(
      rows.every((row, index) => row.year === MIN_YEAR + index),
      "The snapshot has a missing or out-of-range year.",
    );

    return rows.map((row) =>
      Object.freeze({
        ...row,
        date: new Date(row.year, 0, 1),
      }),
    );
  }

  function validateSnapshotMetadata(snapshot, rows) {
    requireValue(snapshot && snapshot.validation, "Snapshot metadata is unavailable.");
    requireValue(snapshot.growthChecks?.length === 35, "Expected 35 growth checks.");
    requireValue(snapshot.sectors?.length === 105, "Expected 105 year–sector records.");

    rows.forEach((row, index) => {
      const check = snapshot.growthChecks.find((item) => item.year === row.year);
      requireValue(Boolean(check), `${row.year}: growth validation record is missing.`);
      requireValue(
        Math.abs(check.official_growth_pct - row.gdp_growth_pct) < EPSILON,
        `${row.year}: official growth series disagree.`,
      );

      if (index > 0) {
        const actual =
          (row.gdp_real_usd_2015 / rows[index - 1].gdp_real_usd_2015 - 1) * 100;
        requireValue(
          Math.abs(actual - row.gdp_growth_pct) < EPSILON,
          `${row.year}: adjacent real GDP levels do not reproduce official growth.`,
        );
      }
    });
  }

  async function loadData(useBundled = false) {
    $("load-state").hidden = false;
    $("error-state").hidden = true;
    $("application").hidden = true;

    try {
      requireValue(
        Boolean(window.d3),
        "D3 is missing. Keep the vendor folder with index.html.",
      );
      const snapshot = window.GDP_SNAPSHOT;
      requireValue(Boolean(snapshot), "The bundled data/snapshot.js file is missing.");
      const fileMode = window.location.protocol === "file:";
      const standalone = document.documentElement.dataset.standalone === "true";
      let rawRows;

      if (useBundled || fileMode || standalone) {
        rawRows = snapshot.annual;
        model.mode = "Bundled offline snapshot";
      } else {
        rawRows = await d3lib().csv("data/annual.csv");
        model.mode = "Local CSV + bundled validation metadata";
      }

      model.rows = validateAnnualRows(rawRows);
      validateSnapshotMetadata(snapshot, model.rows);
      model.snapshot = snapshot;
      model.byYear = new Map(model.rows.map((row) => [row.year, row]));
      model.ready = true;

      restoreFromUrl();
      populateControls();
      renderSources();
      $("data-mode").textContent = `${model.mode} · World Bank WDI · 1990–2024`;
      $("application").hidden = false;
      $("load-state").hidden = true;
      renderAll();
    } catch (error) {
      model.ready = false;
      $("load-state").hidden = true;
      $("error-state").hidden = false;
      $("error-message").textContent = error.message;
      $("use-snapshot").disabled = !window.GDP_SNAPSHOT || !window.d3;
      console.error("GDP dashboard load failed:", error);
    }
  }

  // ========================================================================
  // 03. Pure calculations: unit tests call these same functions
  // ========================================================================

  function displayResidual(value) {
    return Math.abs(value) < EPSILON ? 0 : value;
  }

  function sectorShare(row, key) {
    const value = row[`${key}_share_pct`];
    return key === "residual" ? displayResidual(value) : value;
  }

  function sectorValue(row, key) {
    if (key === "residual") {
      return null;
    }
    return (row[`${key}_share_pct`] / 100) * row.gdp_current_usd;
  }

  function calculatePeriod(startValue, endValue, startYear, endYear) {
    const elapsed = endYear - startYear;

    if (
      !Number.isFinite(startValue) ||
      !Number.isFinite(endValue) ||
      startValue <= 0 ||
      endValue <= 0 ||
      elapsed < 0
    ) {
      return { change: null, cagr: null, elapsed };
    }

    return {
      change: (endValue / startValue - 1) * 100,
      cagr: elapsed === 0 ? null : ((endValue / startValue) ** (1 / elapsed) - 1) * 100,
      elapsed,
    };
  }

  function indexedValue(value, base) {
    return base > 0 && Number.isFinite(value) ? (value / base) * 100 : null;
  }

  function pearsonCorrelation(rows, xValue, yValue) {
    if (rows.length < 3) {
      return null;
    }

    const meanX = rows.reduce((sum, row) => sum + xValue(row), 0) / rows.length;
    const meanY = rows.reduce((sum, row) => sum + yValue(row), 0) / rows.length;
    let numerator = 0;
    let squaresX = 0;
    let squaresY = 0;

    rows.forEach((row) => {
      const dx = xValue(row) - meanX;
      const dy = yValue(row) - meanY;
      numerator += dx * dy;
      squaresX += dx * dx;
      squaresY += dy * dy;
    });

    const denominator = Math.sqrt(squaresX * squaresY);
    return denominator === 0 ? null : numerator / denominator;
  }

  function filteredRows() {
    return model.rows.filter((row) => row.year >= state.start && row.year <= state.end);
  }

  function activeYear() {
    return state.pinned ? state.year : (state.hoverYear ?? state.year);
  }

  function activeRow() {
    return model.byYear.get(activeYear());
  }

  function activeFocus() {
    return state.hoverSector ?? state.sectorLock;
  }

  function format(value, digits = 2) {
    if (!Number.isFinite(value)) {
      return "N/A";
    }
    return new Intl.NumberFormat("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(Math.abs(value) < EPSILON ? 0 : value);
  }

  function signed(value, digits = 2) {
    if (!Number.isFinite(value)) {
      return "N/A";
    }
    return `${value > EPSILON ? "+" : ""}${format(value, digits)}`;
  }

  function escapeHtml(text) {
    return String(text).replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character],
    );
  }

  function sectorDefinition(key = state.sector) {
    return SECTORS.find((sector) => sector.key === key);
  }

  // ========================================================================
  // 04. Controls, range history, selections and navigation
  // ========================================================================

  function populateControls() {
    const options = model.rows
      .map((row) => `<option value="${row.year}">${row.year}</option>`)
      .join("");

    ["start-year", "end-year", "selected-year"].forEach((id) => {
      $(id).innerHTML = options;
    });

    renderLegend();
  }

  function syncControls() {
    $("start-year").value = state.start;
    $("end-year").value = state.end;
    $("selected-year").value = activeYear();
    $("selected-year")
      .querySelectorAll("option")
      .forEach((option) => {
        option.disabled =
          Number(option.value) < state.start || Number(option.value) > state.end;
      });

    const mapping = {
      "gdp-mode": state.gdpMode,
      "composition-mode": state.compositionMode,
      "sector-choice": state.sector,
      "scatter-sector": state.sector,
      "sector-mode": state.sectorMode,
      "compare-mode": state.compareMode,
      "compare-sort": state.compareSort,
      "scatter-metric": state.scatterMetric,
      "histogram-bins": state.bins,
      "table-mode": state.tableMode,
    };

    Object.entries(mapping).forEach(([id, value]) => {
      $(id).value = value;
    });

    $("bubble-size").checked = state.bubbleSize;
    $("scatter-brush").checked = state.brushEnabled;
    $("table-all").checked = state.tableAll;
    $("table-search").value = state.tableSearch;
    $("undo-range").disabled = state.rangeHistory.length === 0;
    $("range-summary").textContent =
      `${state.start}–${state.end} · ${state.end - state.start + 1} annual observations`;

    document.querySelectorAll("[data-range]").forEach((button) => {
      const selected = button.dataset.range === `${state.start},${state.end}`;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", selected);
    });
  }

  function setRange(start, end, recordHistory = true) {
    const normalizedStart = Math.max(MIN_YEAR, Math.min(MAX_YEAR, Math.round(start)));
    const normalizedEnd = Math.max(normalizedStart, Math.min(MAX_YEAR, Math.round(end)));

    if (normalizedStart === state.start && normalizedEnd === state.end) {
      return;
    }

    stopPlayback();
    if (recordHistory) {
      state.rangeHistory.push([state.start, state.end]);
      state.rangeHistory = state.rangeHistory.slice(-12);
    }

    state.start = normalizedStart;
    state.end = normalizedEnd;
    state.year = Math.max(state.start, Math.min(state.end, state.year));
    state.hoverYear = null;
    state.brushedYears = [];
    hideTooltip();
    renderAll();
  }

  function setYear(year, pin = true) {
    state.year = Math.max(state.start, Math.min(state.end, Number(year)));
    state.pinned = pin;
    state.hoverYear = null;
    renderReadout();
    updateYearHighlights();
  }

  function toggleYearPin(year) {
    stopPlayback();
    const alreadyPinned = state.pinned && state.year === year;
    setYear(year, !alreadyPinned);
    hideTooltip();
  }

  function releaseYear() {
    state.pinned = false;
    state.hoverYear = null;
    hideTooltip();
    renderReadout();
    updateYearHighlights();
  }

  function hoverYear(year, event) {
    if (!state.pinned) {
      state.hoverYear = year;
      renderReadout();
      updateYearHighlights();
    }
    showYearTooltip(activeRow(), event);
  }

  function leaveYear() {
    state.hoverYear = null;
    hideTooltip();
    renderReadout();
    updateYearHighlights();
  }

  function setSector(key, lock = true) {
    if (!["agriculture", "industry", "services"].includes(key)) {
      return;
    }
    state.sector = key;
    state.sectorLock = lock ? key : null;
    state.hoverSector = null;
    state.brushedYears = [];
    renderAll();
  }

  function setView(view, updateHash = true) {
    if (!["overview", "compare", "relationships", "data", "about"].includes(view)) {
      view = "overview";
    }

    state.view = view;
    stopPlayback();
    hideTooltip();
    state.hoverYear = null;

    const headings = {
      overview: [
        "How Vietnam’s economy changed.",
        "Explore the shift in economic structure, and the growth behind it.",
      ],
      compare: [
        "Put two years side by side.",
        "Separate changes in sector shares, dollar values and real output.",
      ],
      relationships: [
        "See the patterns in context.",
        "Connect sector composition with economic performance, one year at a time.",
      ],
      data: [
        "Follow the data to its source.",
        "Inspect every observation, definition and calculation behind the charts.",
      ],
      about: [
        "The questions behind the project.",
        "Research goals, methods and the six labs that bring this exploration to life.",
      ],
    };

    $("page-title").textContent = headings[view][0];
    $("page-description").textContent = headings[view][1];
    document.querySelectorAll(".view").forEach((panel) => {
      panel.hidden = panel.id !== `view-${view}`;
    });
    document.querySelectorAll("[data-view]").forEach((button) => {
      const active = button.dataset.view === view;
      button.classList.toggle("active", active);
      if (active) {
        button.setAttribute("aria-current", "page");
      } else {
        button.removeAttribute("aria-current");
      }
    });

    if (updateHash) {
      try {
        history.replaceState(null, "", `${location.pathname}${location.search}#${view}`);
      } catch (error) {
        // Some file:// browsers restrict history. In-page navigation still works.
      }
    }

    renderAll(false);
  }

  function stopPlayback() {
    if (playbackTimer) {
      window.clearInterval(playbackTimer);
      playbackTimer = null;
    }
    $("play-years").textContent = "▷ Play";
    $("play-years").setAttribute("aria-pressed", "false");
  }

  function togglePlayback() {
    if (playbackTimer) {
      stopPlayback();
      return;
    }
    if (state.start === state.end) {
      notify("This period contains one year. Select a wider range to play.");
      return;
    }

    setYear(state.year >= state.end ? state.start : state.year, true);
    $("play-years").textContent = "Ⅱ Pause";
    $("play-years").setAttribute("aria-pressed", "true");
    playbackTimer = window.setInterval(() => {
      if (state.year >= state.end) {
        stopPlayback();
      } else {
        setYear(state.year + 1, true);
      }
    }, 850);
  }

  function resetAll() {
    stopPlayback();
    Object.assign(state, DEFAULTS, {
      hoverYear: null,
      hoverSector: null,
      rangeHistory: [],
      brushEnabled: false,
      brushedYears: [],
      tableMode: "annual",
      tableSearch: "",
      tableAll: false,
      tableSort: "year",
      tableDirection: 1,
    });
    hideTooltip();
    try {
      history.replaceState(null, "", `${location.pathname}#overview`);
    } catch (error) {
      // The reset still works where file:// history replacement is restricted.
    }
    setView("overview");
    notify("Restored the full 1990–2024 overview.");
  }

  function bindControls() {
    $("start-year").addEventListener("change", (event) => {
      const value = Number(event.target.value);
      setRange(value, Math.max(value, state.end));
    });
    $("end-year").addEventListener("change", (event) => {
      const value = Number(event.target.value);
      setRange(Math.min(state.start, value), value);
    });
    $("selected-year").addEventListener("change", (event) => {
      stopPlayback();
      setYear(event.target.value, true);
    });
    $("reset-button").addEventListener("click", resetAll);
    $("unpin-button").addEventListener("click", releaseYear);
    $("play-years").addEventListener("click", togglePlayback);
    $("undo-range").addEventListener("click", () => {
      const previous = state.rangeHistory.pop();
      if (previous) {
        setRange(previous[0], previous[1], false);
      }
    });

    document.querySelectorAll("[data-range]").forEach((button) => {
      button.addEventListener("click", () => {
        const [start, end] = button.dataset.range.split(",").map(Number);
        setRange(start, end);
      });
    });
    document.querySelectorAll("[data-view]").forEach((button) => {
      button.addEventListener("click", () => setView(button.dataset.view));
    });
    document.querySelector(".brand").addEventListener("click", (event) => {
      event.preventDefault();
      setView("overview");
    });

    const selectMapping = {
      "gdp-mode": "gdpMode",
      "composition-mode": "compositionMode",
      "sector-mode": "sectorMode",
      "compare-mode": "compareMode",
      "compare-sort": "compareSort",
      "scatter-metric": "scatterMetric",
      "histogram-bins": "bins",
    };

    Object.entries(selectMapping).forEach(([id, field]) => {
      $(id).addEventListener("change", (event) => {
        state[field] = field === "bins" ? Number(event.target.value) : event.target.value;
        state.brushedYears = [];
        renderAll();
      });
    });

    ["sector-choice", "scatter-sector"].forEach((id) => {
      $(id).addEventListener("change", (event) => setSector(event.target.value));
    });
    $("bubble-size").addEventListener("change", (event) => {
      state.bubbleSize = event.target.checked;
      renderAll();
    });
    $("scatter-brush").addEventListener("change", (event) => {
      state.brushEnabled = event.target.checked;
      state.brushedYears = [];
      renderAll();
    });
    $("clear-brush").addEventListener("click", () => {
      state.brushedYears = [];
      renderAll();
    });
    $("table-mode").addEventListener("change", (event) => {
      state.tableMode = event.target.value;
      state.tableSort = "year";
      state.tableDirection = 1;
      renderDataTable();
    });
    $("table-search").addEventListener("input", (event) => {
      state.tableSearch = event.target.value.trim();
      renderDataTable();
    });
    $("table-all").addEventListener("change", (event) => {
      state.tableAll = event.target.checked;
      renderDataTable();
    });

    $("share-button").addEventListener("click", shareView);
    $("export-csv").addEventListener("click", exportAnnualCsv);
    $("export-table").addEventListener("click", exportCurrentTable);
    $("export-json").addEventListener("click", exportJson);
    $("print-button").addEventListener("click", () => window.print());
    $("retry-load").addEventListener("click", () => loadData(false));
    $("use-snapshot").addEventListener("click", () => loadData(true));
    document.querySelectorAll("[data-export]").forEach((button) => {
      button.addEventListener("click", () => exportChart(button.dataset.export));
    });
    document.querySelectorAll("[data-question]").forEach((button) => {
      button.addEventListener("click", () =>
        openResearchQuestion(button.dataset.question),
      );
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        stopPlayback();
        releaseYear();
        state.hoverSector = null;
        state.sectorLock = null;
        state.brushedYears = [];
        renderAll();
      }
    });
    window.addEventListener("hashchange", () => {
      setView(location.hash.slice(1), false);
    });
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => renderAll(), 140);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        stopPlayback();
      }
    });
  }

  function openResearchQuestion(question) {
    if (question === "q1") {
      state.compareMode = "share";
      setView("compare");
    } else if (question === "q2") {
      state.compareMode = "value";
      setView("compare");
    } else if (question === "q3") {
      state.scatterMetric = "growth";
      setView("relationships");
    } else {
      setView("compare");
    }
    window.scrollTo({ top: 0, behavior: reduceMotion() ? "auto" : "smooth" });
  }

  // ========================================================================
  // 05. Reusable chart infrastructure, shared readout and tooltips
  // ========================================================================

  function chartFrame(id, title, unit, height = 260, margins = {}) {
    const d3 = d3lib();
    const container = $(id);
    const width = Math.max(280, container.clientWidth || 500);
    const margin = { top: 22, right: 15, bottom: 43, left: 53, ...margins };
    const innerWidth = width - margin.left - margin.right;
    const innerHeight = height - margin.top - margin.bottom;
    const svg = d3
      .select(container)
      .selectAll("svg")
      .data([id])
      .join("svg")
      .attr("viewBox", `0 0 ${width} ${height}`)
      .attr("role", "img")
      .attr("tabindex", 0)
      .attr("aria-labelledby", `${id}-title ${id}-description`);

    svg
      .selectAll("title")
      .data([title])
      .join("title")
      .attr("id", `${id}-title`)
      .text((value) => value);
    svg
      .selectAll("desc")
      .data([unit])
      .join("desc")
      .attr("id", `${id}-description`)
      .text(
        `${unit}. Period ${state.start} to ${state.end}. ` +
          "Use arrow keys to inspect years, Enter to pin, Escape to release.",
      );
    svg
      .selectAll("text.axis-title")
      .data([unit])
      .join("text")
      .attr("class", "axis-title")
      .attr("x", margin.left)
      .attr("y", 11)
      .text((value) => value);

    const plot = svg
      .selectAll("g.plot")
      .data([id])
      .join("g")
      .attr("class", "plot")
      .attr("transform", `translate(${margin.left},${margin.top})`);

    [
      "grid",
      "areas",
      "lines",
      "marks",
      "x-axis",
      "y-axis",
      "annotations",
      "guides",
    ].forEach((name) => {
      plot
        .selectAll(`g.${name}`)
        .data([name])
        .join("g")
        .attr("class", name.includes("axis") ? `${name} axis` : name);
    });

    const chart = {
      id,
      svg,
      plot,
      width,
      height,
      innerWidth,
      innerHeight,
      margin,
      title,
      unit,
    };
    charts.set(id, chart);
    bindChartKeyboard(chart);
    return chart;
  }

  function bindChartKeyboard(chart) {
    chart.svg.on("keydown", (event) => {
      const increments = { ArrowLeft: -1, ArrowRight: 1 };
      if (event.key in increments) {
        event.preventDefault();
        stopPlayback();
        setYear(activeYear() + increments[event.key], true);
      } else if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        setYear(event.key === "Home" ? state.start : state.end, true);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleYearPin(activeYear());
      }
    });
  }

  function timeScale(rows, width) {
    const d3 = d3lib();
    const first = rows[0].date;
    const last = rows[rows.length - 1].date;
    const domain =
      rows.length === 1
        ? [new Date(rows[0].year - 1, 6, 1), new Date(rows[0].year, 6, 1)]
        : [first, last];

    return d3.scaleTime().domain(domain).range([0, width]);
  }

  function numericDomain(values, includeZero = true) {
    const valid = values.filter(Number.isFinite);
    if (!valid.length) {
      return [0, 1];
    }

    let minimum = Math.min(...valid);
    let maximum = Math.max(...valid);

    if (includeZero) {
      minimum = Math.min(0, minimum);
      maximum = Math.max(0, maximum);
    }
    if (minimum === maximum) {
      const padding = Math.abs(minimum) * 0.08 || 1;
      return [includeZero ? Math.min(0, minimum) : minimum - padding, maximum + padding];
    }
    return [minimum, maximum];
  }

  function drawTimeAxes(chart, rows, y, tickFormat = null) {
    const d3 = d3lib();
    chart.x = timeScale(rows, chart.innerWidth);
    chart.y = y;
    chart.rows = rows;

    const yearTicks =
      rows.length === 1
        ? [rows[0].date]
        : d3
            .ticks(
              rows[0].year,
              rows[rows.length - 1].year,
              chart.innerWidth < 360 ? 4 : 6,
            )
            .filter(Number.isInteger)
            .map((year) => new Date(year, 0, 1));

    chart.plot
      .select(".x-axis")
      .attr("transform", `translate(0,${chart.innerHeight})`)
      .call(d3.axisBottom(chart.x).tickValues(yearTicks).tickFormat(d3.timeFormat("%Y")));

    const yAxis = d3.axisLeft(y).ticks(4).tickSize(0).tickPadding(8);
    if (tickFormat) {
      yAxis.tickFormat(tickFormat);
    }
    chart.plot.select(".y-axis").call(yAxis).select(".domain").remove();
    chart.plot
      .select(".grid")
      .call(d3.axisLeft(y).ticks(4).tickSize(-chart.innerWidth).tickFormat(""));
  }

  function bindTimeOverlay(chart) {
    const d3 = d3lib();
    const nearest = d3.bisector((row) => row.date).center;
    const overlay = chart.plot
      .selectAll("rect.chart-overlay")
      .data([chart.id])
      .join("rect")
      .attr("class", "chart-overlay")
      .attr("width", chart.innerWidth)
      .attr("height", chart.innerHeight);

    function yearAtPointer(event) {
      const [pixelX] = d3.pointer(event, chart.plot.node());
      const index = nearest(chart.rows, chart.x.invert(pixelX));
      return chart.rows[index].year;
    }

    overlay
      .on("pointermove", (event) => hoverYear(yearAtPointer(event), event))
      .on("pointerleave", leaveYear)
      .on("click", (event) => toggleYearPin(yearAtPointer(event)));
    overlay.raise();
    chart.plot.select(".guides").raise().attr("pointer-events", "none");
  }

  function bindYearMarks(selection) {
    selection
      .on("pointerenter", (event, row) => hoverYear(row.year, event))
      .on("pointermove", (event, row) => hoverYear(row.year, event))
      .on("pointerleave", leaveYear)
      .on("click", (event, row) => {
        event.stopPropagation();
        toggleYearPin(row.year);
      });
  }

  function updateYearHighlights() {
    const year = activeYear();

    charts.forEach((chart) => {
      if (chart.x && chart.rows) {
        const row = model.byYear.get(year);
        const x = chart.x(row.date);
        chart.plot
          .select(".guides")
          .selectAll("line.year-guide")
          .data([year])
          .join("line")
          .attr("class", "year-guide")
          .attr("x1", x)
          .attr("x2", x)
          .attr("y1", 0)
          .attr("y2", chart.innerHeight);
      }
      chart.plot
        .selectAll(".growth-bar, .scatter-dot")
        .classed("selected", (row) => row.year === year);

      if (chart.id === "scatter-chart") {
        chart.plot
          .selectAll(".scatter-dot")
          .classed("brushed", (row) => state.brushedYears.includes(row.year));
      }
    });

    document.querySelectorAll("#data-table tbody tr").forEach((row) => {
      row.classList.toggle("selected-row", Number(row.dataset.year) === year);
    });
  }

  function tooltipMarkup(row) {
    const fields = [
      ["GDP · current US$ bn", format(row.gdp_current_usd / BILLION)],
      ["GDP · constant 2015 US$ bn", format(row.gdp_real_usd_2015 / BILLION)],
      ["Real growth", `${format(row.gdp_growth_pct)}%`],
      ["Real GDP/person · 2015 US$", format(row.gdp_real_per_capita_usd_2015)],
      ...SECTORS.map((sector) => [
        sector.name,
        `${format(sectorShare(row, sector.key))}%`,
      ]),
    ];
    return (
      `<strong>${row.year}${state.pinned ? " · pinned" : ""}</strong>` +
      fields
        .map(
          ([label, value]) =>
            `<div class="tooltip-row"><span>${label}</span><span>${value}</span></div>`,
        )
        .join("") +
      `<div class="tooltip-foot">${state.pinned ? "Escape to unpin" : "Click to pin this year"}</div>`
    );
  }

  function positionTooltip(event) {
    if (!event || !Number.isFinite(event.clientX)) {
      return;
    }
    const element = $("chart-tooltip");
    const bounds = element.getBoundingClientRect();
    let left = event.clientX + 16;
    let top = event.clientY + 15;

    if (left + bounds.width > window.innerWidth - 12) {
      left = event.clientX - bounds.width - 16;
    }
    if (top + bounds.height > window.innerHeight - 12) {
      top = window.innerHeight - bounds.height - 12;
    }
    element.style.left = `${Math.max(8, left)}px`;
    element.style.top = `${Math.max(8, top)}px`;
  }

  function showYearTooltip(row, event) {
    if (!row) {
      return;
    }
    $("chart-tooltip").innerHTML = tooltipMarkup(row);
    $("chart-tooltip").hidden = false;
    positionTooltip(event);
  }

  function hideTooltip() {
    $("chart-tooltip").hidden = true;
  }

  // Chart implementations continue in Sections 06–10 below.

  function renderAll(updateView = true) {
    if (!model.ready) {
      return;
    }
    if (updateView && $("view-" + state.view).hidden) {
      setView(state.view, false);
      return;
    }

    renderToken += 1;
    syncControls();
    renderReadout();

    if (state.view === "overview") {
      renderOverview();
    } else if (state.view === "compare") {
      renderComparison();
    } else if (state.view === "relationships") {
      renderRelationships();
    } else if (state.view === "data") {
      renderDataTable();
    }

    updateSectorFocus();
    updateYearHighlights();
  }

  // ========================================================================
  // 06. Overview: shared values, sector composition and national timelines
  // ========================================================================

  function renderReadout() {
    const row = activeRow();
    if (!row) {
      return;
    }

    const cards = [
      {
        label: "GDP · current prices",
        value: row.gdp_current_usd / BILLION,
        unit: "bn",
        note: "US$ · nominal value",
      },
      {
        label: "GDP · constant prices",
        value: row.gdp_real_usd_2015 / BILLION,
        unit: "bn",
        note: "US$ · constant 2015 prices",
      },
      {
        label: "Annual real GDP growth",
        value: row.gdp_growth_pct,
        unit: "%",
        note: "Official annual real growth",
      },
      {
        label: "Real GDP per capita",
        value: row.gdp_real_per_capita_usd_2015,
        unit: "",
        note: "Constant 2015 US$ / person",
      },
    ];

    d3lib()
      .select("#kpi-grid")
      .selectAll("article.kpi")
      .data(cards, (card) => card.label)
      .join("article")
      .attr("class", "kpi")
      .html(
        (card) =>
          `<div class="kpi-heading"><span>${card.label}</span>` +
          `<span class="kpi-year">${row.year}</span></div>` +
          `<div class="kpi-value">${format(card.value, card.unit === "" ? 0 : 2)}` +
          `<small>${card.unit}</small></div><div class="kpi-note">${card.note}</div>`,
      );

    $("detail-year").textContent = row.year;
    $("pin-status").textContent = state.pinned ? "Pinned" : "Exploring";
    $("selected-year").value = row.year;
    $("unpin-button").hidden = !state.pinned;
    $("selection-mode").textContent = state.pinned
      ? `${row.year} pinned · Hover keeps this year · Esc to release`
      : "Hover to explore · Click to pin a year";

    $("year-sector-details").innerHTML = SECTORS.map((sector) => {
      const share = sectorShare(row, sector.key);
      const value = sectorValue(row, sector.key);
      const detail =
        value === null
          ? "Calculated remainder · not an industry"
          : `US$ ${format(value / BILLION)} bn · current prices`;

      return (
        `<div class="sector-detail" style="--swatch:${sector.color}">` +
        `<div class="sector-detail-title"><span>${sector.name}</span>` +
        `<strong>${format(share)}%</strong></div>` +
        `<div class="sector-detail-track"><span style="width:${Math.max(0, share)}%"></span></div>` +
        `<div class="sector-detail-value">${detail}</div></div>`
      );
    }).join("");

    const first = model.byYear.get(state.start);
    const sector = sectorDefinition();
    const shareChange = sectorShare(row, sector.key) - sectorShare(first, sector.key);
    $("year-insight").innerHTML =
      row.year === state.start
        ? `<strong>${row.year} is the comparison baseline.</strong> Select another year to see how ` +
          `${sector.name.toLowerCase()} changed from this starting point.`
        : `<strong>${sector.name}: ${signed(shareChange)} pp</strong> in GDP share since ` +
          `${state.start}. Its nominal value moved from US$ ` +
          `${format(sectorValue(first, sector.key) / BILLION)} bn to ` +
          `<strong>${format(sectorValue(row, sector.key) / BILLION)} bn</strong>.`;

    $("relationship-detail").innerHTML =
      `<strong>${row.year} in context</strong><br />` +
      `${sector.name} share: ${format(sectorShare(row, sector.key))}% · ` +
      `real GDP growth: ${format(row.gdp_growth_pct)}%<br />` +
      `Real GDP/person: US$ ${format(row.gdp_real_per_capita_usd_2015)} (2015 prices)`;
  }

  function renderLegend() {
    const d3 = d3lib();
    const entries = [...SECTORS, { key: "all", name: "Show all", color: "transparent" }];
    const buttons = d3
      .select("#sector-legend")
      .selectAll("button")
      .data(entries, (sector) => sector.key)
      .join("button")
      .attr("type", "button")
      .attr("data-sector", (sector) => sector.key)
      .html(
        (sector) =>
          `<i style="--swatch:${sector.color}" aria-hidden="true"></i>${sector.name}`,
      );

    buttons
      .on("pointerenter", (event, sector) => {
        state.hoverSector = sector.key === "all" ? null : sector.key;
        updateSectorFocus();
      })
      .on("pointerleave", () => {
        state.hoverSector = null;
        updateSectorFocus();
      })
      .on("focus", (event, sector) => {
        state.hoverSector = sector.key === "all" ? null : sector.key;
        updateSectorFocus();
      })
      .on("blur", () => {
        state.hoverSector = null;
        updateSectorFocus();
      })
      .on("click", (event, sector) => {
        const unlock = sector.key === "all" || state.sectorLock === sector.key;
        state.sectorLock = unlock ? null : sector.key;
        state.hoverSector = null;
        if (sector.key !== "all" && sector.key !== "residual") {
          state.sector = sector.key;
        }
        renderAll();
      });
  }

  function updateSectorFocus() {
    const focus = activeFocus();
    d3lib()
      .selectAll(".sector-series")
      .attr("opacity", function () {
        const key = this.getAttribute("data-sector");
        return !focus || key === focus ? 1 : 0.18;
      });
    d3lib()
      .select("#sector-legend")
      .selectAll("button")
      .attr("aria-pressed", (sector) =>
        sector.key === "all"
          ? state.sectorLock === null
          : state.sectorLock === sector.key,
      );
  }

  function renderOverview() {
    const rows = filteredRows();
    renderComposition(rows);
    renderRangeBrush();

    const useCurrent = state.gdpMode === "current";
    const gdpField = useCurrent ? "gdp_current_usd" : "gdp_real_usd_2015";
    const gdpUnit = `US$ billion · ${useCurrent ? "current prices" : "constant 2015 prices"}`;
    $("gdp-unit").textContent = gdpUnit;
    renderLineChart(
      "gdp-chart",
      rows,
      [
        {
          key: "gdp",
          color: "#13796a",
          value: (row) => row[gdpField] / BILLION,
        },
      ],
      "GDP over time",
      gdpUnit,
      true,
    );

    renderGrowthBars(rows);
    renderLineChart(
      "percapita-chart",
      rows,
      [
        {
          key: "percapita",
          color: "#5266a7",
          value: (row) => row.gdp_real_per_capita_usd_2015,
        },
      ],
      "Real GDP per capita",
      "Constant 2015 US$ / person",
      true,
    );

    const sector = sectorDefinition();
    const valueMode = state.sectorMode === "value";
    const unit = valueMode
      ? "US$ billion · current prices"
      : "Share of GDP (%) · current prices";
    renderLineChart(
      "sector-chart",
      rows,
      [
        {
          key: sector.key,
          color: sector.color,
          value: (row) =>
            valueMode
              ? sectorValue(row, sector.key) / BILLION
              : sectorShare(row, sector.key),
        },
      ],
      `${sector.name}: ${valueMode ? "nominal value" : "GDP share"}`,
      unit,
      true,
    );

    const first = rows[0];
    const last = rows[rows.length - 1];
    const change = sectorShare(last, sector.key) - sectorShare(first, sector.key);
    $("sector-insight").textContent =
      `${sector.name}: ${signed(change)} pp in share, ` +
      `US$ ${format(sectorValue(first, sector.key) / BILLION)} bn → ` +
      `${format(sectorValue(last, sector.key) / BILLION)} bn at current prices. ` +
      "Nominal change is not sector real growth.";
  }

  function renderLineChart(id, rows, series, title, unit, shade = false) {
    const d3 = d3lib();
    const chart = chartFrame(id, title, unit);
    const values = series.flatMap((line) => rows.map(line.value));
    const y = d3
      .scaleLinear()
      .domain(numericDomain(values))
      .nice()
      .range([chart.innerHeight, 0]);

    drawTimeAxes(chart, rows, y, d3.format("~s"));
    const lineGenerator = d3
      .line()
      .defined((point) => Number.isFinite(point.value))
      .x((point) => chart.x(point.date))
      .y((point) => y(point.value));
    const prepared = series.map((line) => ({
      ...line,
      values: rows.map((row) => ({
        year: row.year,
        date: row.date,
        value: line.value(row),
      })),
    }));

    chart.plot
      .select(".lines")
      .selectAll("path.series-line")
      .data(prepared, (line) => line.key)
      .join("path")
      .attr("class", "series-line")
      .attr("fill", "none")
      .attr("stroke", (line) => line.color)
      .attr("stroke-width", 2.5)
      .attr("d", (line) => lineGenerator(line.values));

    const areaGenerator = d3
      .area()
      .x((point) => chart.x(point.date))
      .y0(y(0))
      .y1((point) => y(point.value));
    chart.plot
      .select(".areas")
      .selectAll("path.line-shade")
      .data(shade ? prepared.slice(0, 1) : [], (line) => line.key)
      .join("path")
      .attr("class", "line-shade")
      .attr("fill", (line) => line.color)
      .attr("fill-opacity", 0.07)
      .attr("d", (line) => areaGenerator(line.values));

    const dots = prepared.flatMap((line) =>
      line.values.map((point) => ({
        ...point,
        key: `${line.key}-${point.year}`,
        color: line.color,
      })),
    );
    chart.plot
      .select(".marks")
      .selectAll("circle.line-point")
      .data(dots, (point) => point.key)
      .join("circle")
      .attr("class", "line-point")
      .attr("cx", (point) => chart.x(point.date))
      .attr("cy", (point) => y(point.value))
      .attr("r", rows.length === 1 ? 5 : 2.2)
      .attr("fill", (point) => point.color);

    bindTimeOverlay(chart);
  }

  function renderComposition(rows) {
    const d3 = d3lib();
    const chart = chartFrame(
      "composition-chart",
      "Vietnam economic structure",
      "Share of GDP (%)",
      285,
      { left: 40, right: 12 },
    );
    const y = d3.scaleLinear().domain([0, 100]).range([chart.innerHeight, 0]);
    drawTimeAxes(chart, rows, y, (value) => `${value}%`);
    const stackRows = rows.map((row) => ({
      ...row,
      ...Object.fromEntries(
        SECTORS.map((sector) => [sector.key, sectorShare(row, sector.key)]),
      ),
    }));
    const stacked = d3.stack().keys(SECTORS.map((sector) => sector.key))(stackRows);
    const area = d3
      .area()
      .x((point) => chart.x(point.data.date))
      .y0((point) => y(point[0]))
      .y1((point) => y(point[1]));

    chart.plot
      .select(".areas")
      .selectAll("path.stack-area")
      .data(
        state.compositionMode === "stack" && rows.length > 1 ? stacked : [],
        (layer) => layer.key,
      )
      .join("path")
      .attr("class", "stack-area sector-series")
      .attr("data-sector", (layer) => layer.key)
      .attr("fill", (layer) => sectorDefinition(layer.key).color)
      .attr("fill-opacity", 0.84)
      .attr("d", area);

    // A single-year interval has no area width; draw a real stacked column instead.
    chart.plot
      .select(".areas")
      .selectAll("rect.single-stack")
      .data(
        state.compositionMode === "stack" && rows.length === 1 ? stacked : [],
        (layer) => layer.key,
      )
      .join("rect")
      .attr("class", "single-stack sector-series")
      .attr("data-sector", (layer) => layer.key)
      .attr("x", chart.innerWidth / 2 - 26)
      .attr("width", 52)
      .attr("y", (layer) => y(layer[0][1]))
      .attr("height", (layer) => Math.max(0, y(layer[0][0]) - y(layer[0][1])))
      .attr("fill", (layer) => sectorDefinition(layer.key).color);

    // Lab 06: tidy year–sector records are grouped before one path per sector.
    const tidy = rows.flatMap((row) =>
      SECTORS.map((sector) => ({
        sector: sector.key,
        date: row.date,
        year: row.year,
        share: sectorShare(row, sector.key),
      })),
    );
    const grouped = Array.from(
      d3.group(tidy, (row) => row.sector),
      ([key, values]) => ({
        key,
        values: values.slice().sort((a, b) => a.date - b.date),
      }),
    );
    const lines = state.compositionMode === "lines" ? grouped : [];
    const line = d3
      .line()
      .x((point) => chart.x(point.date))
      .y((point) => y(point.share));

    chart.plot
      .select(".lines")
      .selectAll("path.sector-line")
      .data(lines, (series) => series.key)
      .join("path")
      .attr("class", "sector-line sector-series")
      .attr("data-sector", (series) => series.key)
      .attr("fill", "none")
      .attr("stroke", (series) => sectorDefinition(series.key).color)
      .attr("stroke-width", 2.5)
      .attr("d", (series) => line(series.values));

    chart.plot
      .select(".marks")
      .selectAll("circle.single-sector")
      .data(
        state.compositionMode === "lines" && rows.length === 1 ? tidy : [],
        (row) => row.sector,
      )
      .join("circle")
      .attr("class", "single-sector sector-series")
      .attr("data-sector", (row) => row.sector)
      .attr("cx", (row) => chart.x(row.date))
      .attr("cy", (row) => y(row.share))
      .attr("r", 5)
      .attr("fill", (row) => sectorDefinition(row.sector).color);

    const showBoundary = state.start < 2010 && state.end >= 2010;
    const annotation = chart.plot.select(".annotations");
    annotation
      .selectAll("line.boundary-line")
      .data(showBoundary ? [2010] : [])
      .join("line")
      .attr("class", "boundary-line")
      .attr("x1", chart.x(new Date(2010, 0, 1)))
      .attr("x2", chart.x(new Date(2010, 0, 1)))
      .attr("y1", 0)
      .attr("y2", chart.innerHeight);
    annotation
      .selectAll("text.boundary-label")
      .data(showBoundary ? [2010] : [])
      .join("text")
      .attr("class", "boundary-label")
      .attr("x", chart.x(new Date(2010, 0, 1)) + 5)
      .attr("y", -7)
      .text("2010 · comparability boundary");

    bindTimeOverlay(chart);
  }

  function renderRangeBrush() {
    const d3 = d3lib();
    const width = Math.max(280, $("range-chart").clientWidth);
    const height = 60;
    const x = d3
      .scaleTime()
      .domain([model.rows[0].date, model.rows[model.rows.length - 1].date])
      .range([6, width - 6]);
    const y = d3
      .scaleLinear()
      .domain([0, d3.max(model.rows, (row) => row.gdp_real_usd_2015)])
      .range([42, 5]);
    const svg = d3
      .select("#range-chart")
      .selectAll("svg")
      .data([0])
      .join("svg")
      .attr("viewBox", `0 0 ${width} ${height}`)
      .attr("role", "img")
      .attr(
        "aria-label",
        "Full-period real GDP overview. Use From and To controls for keyboard range selection.",
      );
    const area = d3
      .area()
      .x((row) => x(row.date))
      .y0(42)
      .y1((row) => y(row.gdp_real_usd_2015));
    svg
      .selectAll("path")
      .data([model.rows])
      .join("path")
      .attr("d", area)
      .attr("fill", "#cadccf");

    const brush = d3
      .brushX()
      .extent([
        [6, 2],
        [width - 6, 47],
      ])
      .on("end", (event) => {
        if (!event.sourceEvent) {
          return;
        }
        if (!event.selection) {
          setRange(MIN_YEAR, MAX_YEAR);
          return;
        }
        const nearestYear = (pixel) => {
          const date = x.invert(pixel);
          const year = date.getFullYear();
          const offset = date.getMonth() >= 6 ? 1 : 0;
          return Math.min(MAX_YEAR, Math.max(MIN_YEAR, year + offset));
        };
        setRange(nearestYear(event.selection[0]), nearestYear(event.selection[1]));
      });

    const layer = svg
      .selectAll("g.brush")
      .data([0])
      .join("g")
      .attr("class", "brush")
      .call(brush);
    const left = x(new Date(state.start, 0, 1));
    const right = x(new Date(state.end, 0, 1));
    layer.call(brush.move, [left, state.start === state.end ? left + 1 : right]);
  }

  function renderGrowthBars(rows) {
    const d3 = d3lib();
    const chart = chartFrame(
      "growth-chart",
      "Annual real GDP growth",
      "Annual real growth (%)",
    );
    const domain = numericDomain(rows.map((row) => row.gdp_growth_pct));
    const y = d3.scaleLinear().domain(domain).nice().range([chart.innerHeight, 0]);
    drawTimeAxes(chart, rows, y, (value) => `${value}%`);
    const width = Math.min(32, (chart.innerWidth / Math.max(1, rows.length)) * 0.6);
    const marks = chart.plot.select(".marks");
    marks.selectAll("rect.growth-bar").interrupt("update").interrupt("exit");

    const bars = marks.selectAll("rect.growth-bar").data(rows, (row) => row.year);
    bars
      .exit()
      .transition("exit")
      .duration(duration())
      .attr("height", 0)
      .attr("y", y(0))
      .remove();
    const merged = bars
      .enter()
      .append("rect")
      .attr("class", "growth-bar mark")
      .attr("y", y(0))
      .attr("height", 0)
      .merge(bars)
      .attr("data-year", (row) => row.year)
      .attr(
        "aria-label",
        (row) => `${row.year}: ${format(row.gdp_growth_pct)}% real GDP growth`,
      );

    merged
      .transition("update")
      .duration(duration())
      .on("start", function () {
        d3.select(this).classed("updating", true);
      })
      .attr("x", (row) => chart.x(row.date) - width / 2)
      .attr("width", width)
      .attr("y", (row) => y(Math.max(0, row.gdp_growth_pct)))
      .attr("height", (row) => Math.abs(y(row.gdp_growth_pct) - y(0)))
      .on("end interrupt", function () {
        d3.select(this).classed("updating", false);
      });

    bindTimeOverlay(chart);
  }

  // ========================================================================
  // 07. Endpoint comparisons, CAGR and common-base indexes
  // ========================================================================

  function renderComparison() {
    const rows = filteredRows();
    const first = rows[0];
    const last = rows[rows.length - 1];
    const measures = [
      {
        field: "gdp_real_usd_2015",
        label: "Real GDP",
        divisor: BILLION,
        unit: "bn constant 2015 US$",
        color: "#13796a",
      },
      {
        field: "gdp_real_per_capita_usd_2015",
        label: "Real GDP per capita",
        divisor: 1,
        unit: "constant 2015 US$ / person",
        color: "#5064bd",
      },
    ];

    $("comparison-summary").innerHTML = measures
      .map((measure) => {
        const result = calculatePeriod(
          first[measure.field],
          last[measure.field],
          state.start,
          state.end,
        );
        const cagr =
          result.cagr === null ? "N/A · single year" : `${format(result.cagr)}% CAGR`;
        return (
          `<article class="comparison-stat"><h3>${measure.label} · ${state.start} → ${state.end}</h3>` +
          `<span class="comparison-big">${signed(result.change)}%</span>` +
          `<span class="comparison-cagr">${cagr}</span>` +
          `<p>${format(first[measure.field] / measure.divisor)} → ` +
          `${format(last[measure.field] / measure.divisor)} ${measure.unit}</p></article>`
        );
      })
      .join("");

    $("index-unit").textContent =
      `Index: ${state.start} = 100 · both series use constant 2015 prices`;
    renderLineChart(
      "index-chart",
      rows,
      measures.map((measure) => ({
        key: measure.field,
        color: measure.color,
        value: (row) => indexedValue(row[measure.field], first[measure.field]),
      })),
      "Real GDP and real GDP per capita, indexed",
      `${state.start} = 100`,
    );
    renderEndpointBars(first, last);
    renderComparisonTable(first, last);

    $("comparison-caveat").textContent =
      state.start === state.end
        ? "Single-year interval: endpoint changes are zero, " +
          "both indexes are 100, and CAGR is not applicable."
        : "CAGR uses elapsed years (end − start), not the number of observations. " +
          "A nominal sector increase is not evidence of real sector growth. " +
          (state.start < 2010 && state.end >= 2010
            ? "This comparison crosses the residual comparability boundary around 2010."
            : "");
  }

  function comparisonRecords(first, last) {
    const useValue = state.compareMode === "value";
    const sectors = useValue ? SECTORS.slice(0, 3) : SECTORS;
    const records = sectors.map((sector) => {
      const start = useValue
        ? sectorValue(first, sector.key) / BILLION
        : sectorShare(first, sector.key);
      const end = useValue
        ? sectorValue(last, sector.key) / BILLION
        : sectorShare(last, sector.key);
      return { ...sector, start, end, change: end - start };
    });

    if (state.compareSort === "end") {
      records.sort((a, b) => b.end - a.end);
    } else if (state.compareSort === "change") {
      records.sort((a, b) => b.change - a.change);
    }
    return records;
  }

  function renderEndpointBars(first, last) {
    const d3 = d3lib();
    const valueMode = state.compareMode === "value";
    const unit = valueMode ? "US$ billion · current prices" : "Share of GDP (%)";
    const records = comparisonRecords(first, last);
    const chart = chartFrame(
      "comparison-chart",
      "Sector endpoint comparison",
      unit,
      285,
      { left: 103, right: 40, top: 26, bottom: 32 },
    );
    const x = d3
      .scaleLinear()
      .domain([0, d3.max(records, (row) => Math.max(row.start, row.end)) * 1.12 || 1])
      .nice()
      .range([0, chart.innerWidth]);
    const y = d3
      .scaleBand()
      .domain(records.map((row) => row.key))
      .range([0, chart.innerHeight])
      .padding(0.32);
    const shortName = {
      agriculture: "Agriculture",
      industry: "Industry",
      services: "Services",
      residual: "Residual",
    };

    chart.plot
      .select(".x-axis")
      .attr("transform", `translate(0,${chart.innerHeight})`)
      .call(d3.axisBottom(x).ticks(4));
    chart.plot
      .select(".y-axis")
      .call(
        d3
          .axisLeft(y)
          .tickFormat((key) => shortName[key])
          .tickSize(0)
          .tickPadding(12),
      )
      .select(".domain")
      .remove();
    chart.plot
      .select(".grid")
      .attr("transform", `translate(0,${chart.innerHeight})`)
      .call(d3.axisBottom(x).ticks(4).tickSize(-chart.innerHeight).tickFormat(""));

    const layer = chart.plot.select(".marks");
    layer.selectAll("g.endpoint").interrupt("sort").interrupt("exit");
    const groups = layer.selectAll("g.endpoint").data(records, (row) => row.key);
    groups.exit().transition("exit").duration(duration()).attr("opacity", 0).remove();
    const enter = groups
      .enter()
      .append("g")
      .attr("class", "endpoint")
      .attr("transform", (row) => `translate(0,${y(row.key)})`);
    enter.append("rect").attr("class", "start-bar");
    enter.append("rect").attr("class", "end-bar");
    enter.append("text").attr("class", "value-label");
    const merged = enter.merge(groups).attr("opacity", 1);
    merged
      .transition("sort")
      .duration(duration())
      .attr("transform", (row) => `translate(0,${y(row.key)})`);

    merged
      .select(".start-bar")
      .interrupt("bars")
      .attr("fill", (row) => row.color)
      .attr("fill-opacity", 0.25)
      .attr("x", 0)
      .attr("y", 0)
      .attr("height", y.bandwidth() / 2 - 1)
      .transition("bars")
      .duration(duration())
      .attr("width", (row) => x(row.start));
    merged
      .select(".end-bar")
      .interrupt("bars")
      .attr("fill", (row) => row.color)
      .attr("x", 0)
      .attr("y", y.bandwidth() / 2 + 1)
      .attr("height", y.bandwidth() / 2 - 1)
      .transition("bars")
      .duration(duration())
      .attr("width", (row) => x(row.end));
    merged
      .select(".value-label")
      .attr("x", (row) => x(Math.max(row.start, row.end)) + 6)
      .attr("y", y.bandwidth() / 2 + 4)
      .attr("font-size", 10)
      .text((row) => format(row.end, 1));

    merged
      .on("pointerenter pointermove", (event, row) => {
        if (state.pinned) {
          showYearTooltip(activeRow(), event);
          return;
        }
        $("chart-tooltip").innerHTML =
          `<strong>${row.name}</strong>` +
          `<div>${state.start}: ${format(row.start)} ${valueMode ? "US$ bn" : "%"}</div>` +
          `<div>${state.end}: ${format(row.end)} ${valueMode ? "US$ bn" : "%"}</div>` +
          `<div>Change: ${signed(row.change)} ${valueMode ? "US$ bn" : "pp"}</div>`;
        $("chart-tooltip").hidden = false;
        positionTooltip(event);
      })
      .on("pointerleave", hideTooltip);

    $("comparison-key").textContent =
      `Pale bar: ${state.start} · solid bar: ${state.end} · labels show end values`;
  }

  function renderComparisonTable(first, last) {
    const header =
      `<thead><tr><th>Sector</th>` +
      `<th>${state.start} share (%)</th><th>${state.end} share (%)</th>` +
      `<th>Change (pp)</th><th>${state.start} value (US$ bn)</th>` +
      `<th>${state.end} value (US$ bn)</th></tr></thead>`;
    const body = SECTORS.map((sector) => {
      const start = sectorShare(first, sector.key);
      const end = sectorShare(last, sector.key);
      const startValue =
        sector.key === "residual"
          ? "Not a sector"
          : format(sectorValue(first, sector.key) / BILLION);
      const endValue =
        sector.key === "residual"
          ? "Not a sector"
          : format(sectorValue(last, sector.key) / BILLION);
      return (
        `<tr><td>${sector.name}</td><td>${format(start)}</td><td>${format(end)}</td>` +
        `<td>${signed(end - start)}</td>` +
        `<td>${startValue}</td><td>${endValue}</td></tr>`
      );
    }).join("");
    $("comparison-table").innerHTML = header + `<tbody>${body}</tbody>`;
  }

  // ========================================================================
  // 08. Scatterplot, proportional symbols, brushing and a true histogram
  // ========================================================================

  function renderRelationships() {
    const rows = filteredRows();
    renderScatterplot(rows);
    renderHistogram(rows);
  }

  function renderScatterplot(rows) {
    const d3 = d3lib();
    const sector = sectorDefinition();
    const perCapita = state.scatterMetric === "percapita";
    const yValue = (row) =>
      perCapita ? row.gdp_real_per_capita_usd_2015 : row.gdp_growth_pct;
    const xValue = (row) => sectorShare(row, sector.key);
    const yUnit = perCapita
      ? "Real GDP/person · constant 2015 US$"
      : "Annual real GDP growth (%)";
    const chart = chartFrame(
      "scatter-chart",
      `${sector.name} share and economic performance`,
      yUnit,
      330,
      { left: 53, right: 26, top: 29, bottom: 52 },
    );
    let [minimum, maximum] = numericDomain(rows.map(xValue), false);
    const padding = (maximum - minimum) * 0.1;
    const x = d3
      .scaleLinear()
      .domain([minimum - padding, maximum + padding])
      .nice()
      .range([8, chart.innerWidth - 8]);
    const y = d3
      .scaleLinear()
      .domain(numericDomain(rows.map(yValue)))
      .nice()
      .range([chart.innerHeight - 8, 8]);
    const radius = d3
      .scaleSqrt()
      .domain([0, d3.max(rows, (row) => row.gdp_real_usd_2015)])
      .range([0, 17]);

    chart.plot
      .select(".x-axis")
      .attr("transform", `translate(0,${chart.innerHeight})`)
      .call(d3.axisBottom(x).ticks(5));
    chart.plot
      .select(".y-axis")
      .call(d3.axisLeft(y).ticks(5).tickSize(0).tickPadding(8))
      .select(".domain")
      .remove();
    chart.plot
      .select(".grid")
      .call(d3.axisLeft(y).ticks(5).tickSize(-chart.innerWidth).tickFormat(""));
    chart.svg
      .selectAll("text.scatter-x-title")
      .data([0])
      .join("text")
      .attr("class", "axis-title scatter-x-title")
      .attr("x", chart.margin.left + chart.innerWidth / 2)
      .attr("y", chart.height - 4)
      .attr("text-anchor", "middle")
      .text(`${sector.name} share of GDP (%)`);

    const points = chart.plot
      .select(".marks")
      .selectAll("circle.scatter-dot")
      .data(
        rows.slice().sort((a, b) => b.gdp_real_usd_2015 - a.gdp_real_usd_2015),
        (row) => row.year,
      )
      .join(
        (enter) => enter.append("circle").attr("class", "scatter-dot mark"),
        (update) => update,
        (exit) => exit.remove(),
      )
      .attr("cx", (row) => x(xValue(row)))
      .attr("cy", (row) => y(yValue(row)))
      .attr("r", (row) => (state.bubbleSize ? radius(row.gdp_real_usd_2015) : 6))
      .style("fill", sector.color)
      .attr("fill-opacity", 0.65)
      .attr("data-year", (row) => row.year);
    bindYearMarks(points);

    const brushGroup = chart.plot
      .selectAll("g.scatter-brush")
      .data(state.brushEnabled ? [0] : [])
      .join("g")
      .attr("class", "scatter-brush brush");
    if (state.brushEnabled) {
      const brush = d3
        .brush()
        .extent([
          [0, 0],
          [chart.innerWidth, chart.innerHeight],
        ])
        .on("brush end", (event) => {
          if (!event.sourceEvent) {
            return;
          }
          if (!event.selection) {
            state.brushedYears = [];
          } else {
            const [[x0, y0], [x1, y1]] = event.selection;
            state.brushedYears = rows
              .filter(
                (row) =>
                  x(xValue(row)) >= x0 &&
                  x(xValue(row)) <= x1 &&
                  y(yValue(row)) >= y0 &&
                  y(yValue(row)) <= y1,
              )
              .map((row) => row.year);
          }
          updateBrushSummary();
          updateYearHighlights();
          highlightHistogramBins();
        });
      brushGroup.call(brush).raise();
    }

    const correlation = pearsonCorrelation(rows, xValue, yValue);
    $("scatter-summary").textContent =
      `${rows.length} years · Pearson r = ${format(correlation)}. ` +
      (rows.length < 3
        ? "At least three years are needed for this descriptive statistic. "
        : "") +
      "Serial trends can influence this association; it is not a causal estimate.";
    $("bubble-legend").hidden = !state.bubbleSize;
    if (state.bubbleSize) {
      const maximumGDP = d3.max(rows, (row) => row.gdp_real_usd_2015);
      $("bubble-legend").innerHTML =
        "Area = real GDP (2015 US$ bn): " +
        [maximumGDP / 4, maximumGDP]
          .map(
            (value) =>
              `<span><i style="width:${radius(value) * 2}px;height:${radius(value) * 2}px"></i>` +
              `${format(value / BILLION, 0)}</span>`,
          )
          .join("");
    }
    updateBrushSummary();
  }

  function updateBrushSummary() {
    const selected = state.brushedYears.slice().sort((a, b) => a - b);
    $("brush-summary").textContent = selected.length
      ? `${selected.length} selected years: ${selected.join(", ")}. Highlighted in the distribution.`
      : state.brushEnabled
        ? "Drag a rectangle to select years. Turn off Select points to inspect individual tooltips."
        : "Hover or click a year. Enable Select points to brush a group of observations.";
  }

  function createGrowthBins(rows, binCount) {
    const d3 = d3lib();
    let minimum = d3.min(rows, (row) => row.gdp_growth_pct);
    let maximum = d3.max(rows, (row) => row.gdp_growth_pct);
    if (minimum === maximum) {
      minimum -= 0.5;
      maximum += 0.5;
    }
    const thresholds = d3
      .range(1, binCount)
      .map((index) => minimum + ((maximum - minimum) * index) / binCount);
    return d3
      .bin()
      .domain([minimum, maximum])
      .thresholds(thresholds)
      .value((row) => row.gdp_growth_pct)(rows);
  }

  function renderHistogram(rows) {
    const d3 = d3lib();
    const bins = createGrowthBins(rows, state.bins);
    const chart = chartFrame(
      "histogram-chart",
      "Distribution of annual real GDP growth",
      "Number of years",
      330,
      { left: 40, top: 29, bottom: 52 },
    );
    const x = d3
      .scaleLinear()
      .domain([bins[0].x0, bins[bins.length - 1].x1])
      .range([0, chart.innerWidth]);
    const y = d3
      .scaleLinear()
      .domain([
        0,
        Math.max(
          1,
          d3.max(bins, (bin) => bin.length),
        ),
      ])
      .nice()
      .range([chart.innerHeight, 0]);

    chart.plot
      .select(".x-axis")
      .attr("transform", `translate(0,${chart.innerHeight})`)
      .call(
        d3
          .axisBottom(x)
          .ticks(5)
          .tickFormat((value) => `${format(value, 1)}%`),
      );
    chart.plot
      .select(".y-axis")
      .call(
        d3
          .axisLeft(y)
          .ticks(4)
          .tickFormat((value) => (Number.isInteger(value) ? value : ""))
          .tickSize(0)
          .tickPadding(8),
      )
      .select(".domain")
      .remove();
    chart.plot
      .select(".grid")
      .call(d3.axisLeft(y).ticks(4).tickSize(-chart.innerWidth).tickFormat(""));
    chart.svg
      .selectAll("text.histogram-x-title")
      .data([0])
      .join("text")
      .attr("class", "axis-title histogram-x-title")
      .attr("x", chart.margin.left + chart.innerWidth / 2)
      .attr("y", chart.height - 4)
      .attr("text-anchor", "middle")
      .text("Annual real GDP growth (%)");

    const marks = chart.plot.select(".marks");
    const bars = marks
      .selectAll("rect.histogram-bar")
      .data(bins, (bin) => `${bin.x0}-${bin.x1}`)
      .join("rect")
      .attr("class", "histogram-bar mark")
      .attr("x", (bin) => x(bin.x0) + 1)
      .attr("width", (bin) => Math.max(0, x(bin.x1) - x(bin.x0) - 2))
      .attr("y", (bin) => y(bin.length))
      .attr("height", (bin) => chart.innerHeight - y(bin.length))
      .attr("fill", "#7da58a");
    bars
      .on("pointerenter pointermove", (event, bin) => {
        if (state.pinned) {
          showYearTooltip(activeRow(), event);
          return;
        }
        $("chart-tooltip").innerHTML =
          `<strong>${format(bin.x0)}% to ${format(bin.x1)}%</strong>` +
          `<div>${bin.length} years: ${bin.map((row) => row.year).join(", ") || "none"}</div>` +
          '<div class="tooltip-foot">Click to highlight these years in the scatterplot</div>';
        $("chart-tooltip").hidden = false;
        positionTooltip(event);
      })
      .on("pointerleave", hideTooltip)
      .on("click", (event, bin) => {
        state.brushedYears = bin.map((row) => row.year);
        updateYearHighlights();
        updateBrushSummary();
        highlightHistogramBins();
      });

    marks
      .selectAll("text.bin-count")
      .data(bins, (bin) => `${bin.x0}-${bin.x1}`)
      .join("text")
      .attr("class", "bin-count value-label")
      .attr("x", (bin) => (x(bin.x0) + x(bin.x1)) / 2)
      .attr("y", (bin) => y(bin.length) - 7)
      .attr("text-anchor", "middle")
      .text((bin) => bin.length || "");
    $("histogram-summary").textContent =
      `${bins.length} equal-width bins · ${d3.sum(bins, (bin) => bin.length)} observations in total. ` +
      `Mean growth: ${format(d3.mean(rows, (row) => row.gdp_growth_pct))}%. ` +
      "A bar counts years in a growth interval; it is not one bar per year.";
    highlightHistogramBins();
  }

  function highlightHistogramBins() {
    d3lib()
      .selectAll("rect.histogram-bar")
      .attr("fill", (bin) =>
        bin.some((row) => state.brushedYears.includes(row.year)) ? "#bd8234" : "#7da58a",
      );
  }

  // ========================================================================
  // 09. Data explorer, precise exports, provenance and validation scope
  // ========================================================================

  function tableDefinition() {
    if (state.tableMode === "validation") {
      return {
        rows: model.snapshot.growthChecks,
        columns: [
          { key: "year", label: "Year", digits: 0 },
          { key: "official_growth_pct", label: "Official growth (%)" },
          { key: "recalculated_growth_pct", label: "Supplied recalculation (%)" },
          {
            key: "difference_percentage_points",
            label: "Supplied difference (pp)",
            scientific: true,
          },
          { key: "local_recalculated_growth_pct", label: "Local recalculation (%)" },
          {
            key: "local_difference_pp",
            label: "Local difference (pp)",
            scientific: true,
          },
        ],
      };
    }

    if (state.tableMode === "sectors") {
      return {
        rows: model.rows,
        columns: [
          { key: "year", label: "Year", digits: 0 },
          ...SECTORS.map((sector) => ({
            key: `${sector.key}_share_pct`,
            label: `${sector.name} (%)`,
            value: (row) => sectorShare(row, sector.key),
          })),
          ...SECTORS.slice(0, 3).map((sector) => ({
            key: `${sector.key}_value_added_current_usd`,
            label: `${sector.name} (current US$ bn)`,
            value: (row) => sectorValue(row, sector.key) / BILLION,
          })),
        ],
      };
    }

    return {
      rows: model.rows,
      columns: [
        { key: "year", label: "Year", digits: 0 },
        {
          key: "gdp_current_usd",
          label: "GDP (current US$ bn)",
          value: (row) => row.gdp_current_usd / BILLION,
        },
        {
          key: "gdp_real_usd_2015",
          label: "GDP (2015 US$ bn)",
          value: (row) => row.gdp_real_usd_2015 / BILLION,
        },
        { key: "gdp_growth_pct", label: "Real growth (%)" },
        { key: "gdp_real_per_capita_usd_2015", label: "GDP/person (2015 US$)" },
      ],
    };
  }

  function visibleTableData() {
    const definition = tableDefinition();
    const column =
      definition.columns.find((item) => item.key === state.tableSort) ||
      definition.columns[0];
    const valueOf = column.value || ((row) => row[column.key]);
    const rows = definition.rows
      .filter(
        (row) =>
          (state.tableAll || (row.year >= state.start && row.year <= state.end)) &&
          (!state.tableSearch || String(row.year).includes(state.tableSearch)),
      )
      .slice()
      .sort((a, b) => {
        const first = valueOf(a);
        const last = valueOf(b);
        if (first === null || first === undefined) {
          return 1;
        }
        if (last === null || last === undefined) {
          return -1;
        }
        return (first - last) * state.tableDirection;
      });
    return { columns: definition.columns, rows };
  }

  function renderDataTable() {
    const { columns, rows } = visibleTableData();
    const headers = columns
      .map((column) => {
        const selected = column.key === state.tableSort;
        const direction = state.tableDirection === 1 ? "ascending" : "descending";
        const arrow = selected ? (state.tableDirection === 1 ? " ↑" : " ↓") : " ↕";
        return (
          `<th scope="col" aria-sort="${selected ? direction : "none"}">` +
          `<button data-sort="${column.key}">${column.label}${arrow}</button></th>`
        );
      })
      .join("");
    const body = rows
      .map((row) => {
        const cells = columns
          .map((column) => {
            const value = column.value ? column.value(row) : row[column.key];
            if (column.key === "year") {
              return `<td><button class="year-link" data-year="${row.year}">${row.year}</button></td>`;
            }
            const text =
              value === null || value === undefined
                ? "N/A · no 1989 input"
                : column.scientific
                  ? Number(value).toExponential(3)
                  : format(value, column.digits ?? 2);
            return `<td>${text}</td>`;
          })
          .join("");
        return (
          `<tr data-year="${row.year}" class="${row.year === activeYear() ? "selected-row" : ""}">` +
          `${cells}</tr>`
        );
      })
      .join("");

    $("data-table").innerHTML =
      `<thead><tr>${headers}</tr></thead><tbody>` +
      (body ||
        `<tr><td colspan="${columns.length}" class="empty-chart">` +
          "No years match this search. Clear the search or widen the period.</td></tr>") +
      "</tbody>";
    $("table-count").textContent =
      `${rows.length} rows · ` +
      `${state.tableAll ? "all years" : `${state.start}–${state.end}`} · ` +
      "display rounded to two decimals; exports retain numeric precision.";

    $("data-table")
      .querySelectorAll("[data-sort]")
      .forEach((button) => {
        button.addEventListener("click", () => {
          const key = button.dataset.sort;
          state.tableDirection = state.tableSort === key ? -state.tableDirection : 1;
          state.tableSort = key;
          renderDataTable();
        });
      });
    $("data-table")
      .querySelectorAll("[data-year]")
      .forEach((button) => {
        if (button.tagName !== "BUTTON") {
          return;
        }
        button.addEventListener("click", () => {
          const year = Number(button.dataset.year);
          if (year < state.start || year > state.end) {
            setRange(Math.min(state.start, year), Math.max(state.end, year));
          }
          setYear(year, true);
          notify(`${year} pinned. Open Overview to inspect all linked measures.`);
        });
      });
  }

  function renderSources() {
    const snapshot = model.snapshot;
    const report = snapshot.validation;
    $("validation-cards").innerHTML = [
      ["35", "annual observations · 1990–2024"],
      ["7", "core economic series"],
      ["105", "year–sector observations"],
      ["0", "missing core values / duplicate years"],
    ]
      .map(
        ([value, label]) =>
          `<div class="validation-item"><strong>${value}</strong><span>${label}</span></div>`,
      )
      .join("");
    $("sources-list").innerHTML = snapshot.sources
      .map(
        (source) =>
          `<div class="source-entry"><a href="${escapeHtml(source.url)}" ` +
          `target="_blank" rel="noreferrer">` +
          `${escapeHtml(FIELD_NAMES[source.field] || source.field)} ↗</a>` +
          `<span>${escapeHtml(source.indicator)} · ${escapeHtml(source.unit)}</span></div>`,
      )
      .join("");
    $("validation-details").innerHTML =
      `<p class="small-note"><strong>Internal arithmetic: ${report.status}.</strong> ` +
      "Unique year keys, country scope, complete core values, sector residuals, nominal values " +
      "and the supplied growth table were checked.</p>" +
      `<p class="small-note">Locally recomputed growth: <strong>1991–2024</strong>. ` +
      `Maximum difference: ${report.max_local_growth_difference_pp.toExponential(3)} pp, ` +
      "within the 10⁻⁹ pp tolerance.</p>" +
      '<p class="small-note"><strong>1990 is supplied-crosscheck only.</strong> ' +
      "Independent recomputation needs the missing 1989 real-GDP observation. " +
      "No fresh WDI download or independent raw-API audit is claimed.</p>" +
      '<p class="small-note">Values are not imputed. Raw precision is retained. ' +
      "Residuals smaller than 10⁻⁹ pp display as zero; the original values remain available.</p>";

    const originals = [
      ["vietnam_gdp_1990_2024(2).csv", "Aggregate GDP", "CSV"],
      ["vietnam_gdp_sector_1990_2024(2).xlsx", "Sector composition & metadata", "XLSX"],
      ["vietnam_gdp_per_capita_optional_1990_2024(2).csv", "Real GDP per capita", "CSV"],
      ["growth_crosscheck(2).csv", "Supplied growth crosscheck", "CSV"],
    ];
    $("raw-downloads").innerHTML = originals
      .map(
        ([name, label, type]) =>
          `<a href="data/raw/${encodeURIComponent(name)}" download>${label}<span>${type} ↓</span></a>`,
      )
      .join("");
  }

  // ========================================================================
  // 10. Downloads, standalone compatibility, chart export and shareable state
  // ========================================================================

  function notify(message) {
    clearTimeout(toastTimer);
    $("toast").textContent = message;
    $("toast").hidden = false;
    toastTimer = setTimeout(() => {
      $("toast").hidden = true;
    }, 3800);
  }

  function downloadBlob(contents, name, type) {
    const blob = contents instanceof Blob ? contents : new Blob([contents], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(`Downloaded ${name}`);
  }

  function cleanExportRow(row) {
    const { date, ...values } = row;
    return values;
  }

  function exportAnnualCsv() {
    const csv = d3lib().csvFormat(filteredRows().map(cleanExportRow));
    downloadBlob(
      "\uFEFF" + csv,
      `vietnam_gdp_${state.start}_${state.end}.csv`,
      "text/csv;charset=utf-8",
    );
  }

  function exportCurrentTable() {
    const { columns, rows } = visibleTableData();
    const output = rows.map((row) =>
      Object.fromEntries(
        columns.map((column) => [
          column.label,
          column.value ? column.value(row) : row[column.key],
        ]),
      ),
    );
    const csv = d3lib().csvFormat(
      output,
      columns.map((column) => column.label),
    );
    downloadBlob(
      "\uFEFF" + csv,
      `vietnam_${state.tableMode}_table.csv`,
      "text/csv;charset=utf-8",
    );
  }

  function exportJson() {
    const output = {
      country: "VNM",
      period: { start: state.start, end: state.end },
      source: "World Bank WDI; supplied snapshot",
      units: model.snapshot.sources,
      annual: filteredRows().map(cleanExportRow),
      validation: model.snapshot.validation,
    };
    downloadBlob(
      JSON.stringify(output, null, 2),
      `vietnam_gdp_${state.start}_${state.end}.json`,
      "application/json;charset=utf-8",
    );
  }

  async function exportChart(id) {
    // Let an in-progress data update reach its final geometry before exporting.
    await new Promise((resolve) => setTimeout(resolve, duration() + 40));
    const original = $(id).querySelector("svg");
    const chart = charts.get(id);
    if (!original || !chart) {
      notify("Open this chart before exporting it.");
      return;
    }

    const clone = original.cloneNode(true);
    const originalElements = [original, ...original.querySelectorAll("*")];
    const clonedElements = [clone, ...clone.querySelectorAll("*")];
    const properties = [
      "fill",
      "fill-opacity",
      "stroke",
      "stroke-width",
      "stroke-dasharray",
      "opacity",
      "font-family",
      "font-size",
      "font-weight",
      "text-anchor",
    ];

    originalElements.forEach((element, index) => {
      const computed = getComputedStyle(element);
      properties.forEach((property) => {
        clonedElements[index].style.setProperty(
          property,
          computed.getPropertyValue(property),
        );
      });
    });
    clone
      .querySelectorAll(".chart-overlay, .scatter-brush")
      .forEach((element) => element.remove());

    const namespace = "http://www.w3.org/2000/svg";
    const root = document.createElementNS(namespace, "svg");
    root.setAttribute("xmlns", namespace);
    root.setAttribute("viewBox", `0 0 ${chart.width} ${chart.height + 100}`);
    root.setAttribute("width", chart.width);
    root.setAttribute("height", chart.height + 100);
    const background = document.createElementNS(namespace, "rect");
    background.setAttribute("width", "100%");
    background.setAttribute("height", "100%");
    background.setAttribute("fill", "white");
    root.appendChild(background);

    function addExportText(text, y, size) {
      const label = document.createElementNS(namespace, "text");
      label.setAttribute("x", 12);
      label.setAttribute("y", y);
      label.setAttribute("font-family", "Arial, sans-serif");
      label.setAttribute("font-size", size);
      label.setAttribute("fill", "#203d32");
      label.textContent = text;
      root.appendChild(label);
    }

    addExportText(chart.title, 22, 15);
    addExportText(`${state.start}–${state.end} · inspected year ${activeYear()}`, 42, 11);
    clone.setAttribute("y", "52");
    clone.setAttribute("width", chart.width);
    clone.setAttribute("height", chart.height);
    clone.removeAttribute("tabindex");
    root.appendChild(clone);
    addExportText(
      "Source: World Bank WDI · supplied snapshot · CC BY 4.0",
      chart.height + 77,
      9,
    );
    addExportText(
      "Observational comparison; nominal values are not real sector growth.",
      chart.height + 92,
      9,
    );

    const text = new XMLSerializer().serializeToString(root);
    downloadBlob(
      text,
      `${id}_${state.start}_${state.end}.svg`,
      "image/svg+xml;charset=utf-8",
    );
  }

  function shareParameters() {
    return new URLSearchParams({
      start: state.start,
      end: state.end,
      year: state.year,
      pin: state.pinned ? "1" : "0",
      sector: state.sector,
      focus: state.sectorLock || "all",
      gdp: state.gdpMode,
      composition: state.compositionMode,
      sectorMode: state.sectorMode,
      compare: state.compareMode,
      sort: state.compareSort,
      metric: state.scatterMetric,
      size: state.bubbleSize ? "1" : "0",
      bins: state.bins,
    });
  }

  async function shareView() {
    const parameters = shareParameters();
    const origin = document.documentElement.dataset.siteOrigin || window.location.origin;
    const base =
      location.protocol === "file:"
        ? origin === "null"
          ? location.href.split(/[?#]/)[0]
          : origin + "/"
        : location.href.split(/[?#]/)[0];
    const url = `${base}?${parameters.toString()}#${state.view}`;

    try {
      await navigator.clipboard.writeText(url);
      notify("View link copied, including the period and chart settings.");
    } catch (error) {
      $("share-url").value = url;
      $("share-dialog").showModal();
      $("share-url").focus();
      $("share-url").select();
    }
  }

  function restoreFromUrl() {
    const parameters = new URLSearchParams(location.search);
    const number = (key, fallback) => {
      const value = toNumber(parameters.get(key));
      return value === null ? fallback : value;
    };
    state.start = Math.max(
      MIN_YEAR,
      Math.min(MAX_YEAR, Math.round(number("start", MIN_YEAR))),
    );
    state.end = Math.max(
      state.start,
      Math.min(MAX_YEAR, Math.round(number("end", MAX_YEAR))),
    );
    state.year = Math.max(
      state.start,
      Math.min(state.end, Math.round(number("year", state.end))),
    );
    state.pinned = parameters.get("pin") === "1";

    const choose = (key, choices, fallback) =>
      choices.includes(parameters.get(key)) ? parameters.get(key) : fallback;
    state.sector = choose(
      "sector",
      ["agriculture", "industry", "services"],
      "agriculture",
    );
    state.sectorLock = choose(
      "focus",
      SECTORS.map((sector) => sector.key),
      null,
    );
    state.gdpMode = choose("gdp", ["real", "current"], "real");
    state.compositionMode = choose("composition", ["stack", "lines"], "stack");
    state.sectorMode = choose("sectorMode", ["share", "value"], "share");
    state.compareMode = choose("compare", ["share", "value"], "share");
    state.compareSort = choose("sort", ["original", "end", "change"], "original");
    state.scatterMetric = choose("metric", ["growth", "percapita"], "growth");
    state.bubbleSize = parameters.get("size") === "1";
    state.bins = [5, 8, 10].includes(number("bins", 8)) ? number("bins", 8) : 8;
    const requestedView = location.hash.slice(1);
    state.view = ["overview", "compare", "relationships", "data", "about"].includes(
      requestedView,
    )
      ? requestedView
      : "overview";
  }

  // The standalone build embeds download assets; the ordinary build uses files.
  function bindEmbeddedDownloads() {
    document.addEventListener("click", (event) => {
      const anchor = event.target.closest("a");
      const assets = window.GDP_EMBEDDED_FILES;
      if (!anchor || !assets) {
        return;
      }

      const rawHref = decodeURIComponent(anchor.getAttribute("href") || "");
      const siteOrigin = document.documentElement.dataset.siteOrigin;
      const href =
        siteOrigin && rawHref.startsWith(siteOrigin + "/")
          ? rawHref.slice(siteOrigin.length + 1)
          : rawHref;
      if (
        href === "downloads/Vietnam_GDP_Standalone.html" &&
        document.documentElement.dataset.standalone === "true"
      ) {
        event.preventDefault();
        const html = "<!doctype html>\n" + document.documentElement.outerHTML;
        downloadBlob(html, "Vietnam_GDP_Standalone.html", "text/html;charset=utf-8");
        return;
      }
      const asset = assets[href];
      if (!asset) {
        return;
      }
      event.preventDefault();
      const bytes = Uint8Array.from(atob(asset.base64), (character) =>
        character.charCodeAt(0),
      );
      downloadBlob(new Blob([bytes], { type: asset.mime }), asset.name, asset.mime);
    });
  }

  // ========================================================================
  // 11. Startup and public, read-only helpers for reproducible unit tests
  // ========================================================================

  function initialize() {
    bindControls();
    bindEmbeddedDownloads();
    loadData();
  }

  window.GDPApp = Object.freeze({
    toNumber,
    parseAnnualRow,
    validateAnnualRows,
    validateSnapshotMetadata,
    calculatePeriod,
    indexedValue,
    displayResidual,
    sectorValue,
    numericDomain,
    pearsonCorrelation,
    createGrowthBins,
    getState: () => ({ ...state }),
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize);
  } else {
    initialize();
  }
})();
