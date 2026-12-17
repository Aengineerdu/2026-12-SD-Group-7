/* ==========================================================================
   1200 John Galt Way — N.J.A.C. 7:8 Stormwater Runoff & Hybrid Storage Engine
   Pure Vanilla ES6 JavaScript (Zero External Dependencies)
   Matches equations documented in methodology.html exactly.
   ========================================================================== */
(function () {
  'use strict';

  // ---------- Engineering Constants & Public Dataset Parameters ----------
  const CATCHMENT_ACRES = 22.0; // Developed drainage envelope on 58.03-ac parcel
  const TRUCK_COURT_ACRES = 2.65; // Approx. paved truck court + apron area available for U1
  const DISCOUNT_RATE = 0.04; // 4% real discount rate (Report Section 4.7)
  const SERVICE_LIFE_YR = 60; // 60-year design life (Report Section 2.1)

  // Phase impervious coverage directly from Report Table 7
  const PHASES = {
    phase1: {
      name: 'Phase 1 (90,000 SF)',
      short: 'Phase 1 (8.87 ac)',
      buildingSf: 90000,
      impAcres: 8.87,
      docks: 19,
      parking: 150
    },
    ultimate: {
      name: 'Ultimate Build-Out (360,000 SF)',
      short: 'Ultimate (13.46 ac)',
      buildingSf: 360000,
      impAcres: 13.46,
      docks: 76,
      parking: 300
    }
  };

  // NOAA Atlas 14 Vol. 2 Burlington County 24-hr rainfall (in)
  // Current NJDEP factors (0.99, 1.01, 1.04) & Future 2050-2099 N.J.A.C. 7:8-5.7(d) (1.17, 1.18, 1.32)
  const RAINFALL = {
    current: { 2: 3.33, 10: 5.23, 100: 9.16, label: 'Current (2023)' },
    future:  { 2: 3.93, 10: 6.11, 100: 11.63, label: 'Future (2050–2099)' }
  };

  // NJDEP N.J.A.C. 7:8-5.6(b)3 peak rate reduction multipliers
  const NJDEP_PEAK_FACTOR = { 2: 0.50, 10: 0.75, 100: 0.80 };

  // Hydrologic Soil Group properties (USDA-NRCS TR-55 Table 2-2c & NJDEP BMP Manual)
  const SOILS = {
    A: { name: 'HSG A (Sand)',       cnPre: 39, cnPerv: 39, infilInHr: 2.00 },
    B: { name: 'HSG B (Sandy Loam)', cnPre: 61, cnPerv: 61, infilInHr: 0.80 },
    C: { name: 'HSG C (Silt Loam)',  cnPre: 74, cnPerv: 74, infilInHr: 0.25 },
    D: { name: 'HSG D (Clay/High WT)', cnPre: 80, cnPerv: 80, infilInHr: 0.05 }
  };

  // Alternatives definition
  const ALTS = {
    baseline:    { id: 'baseline',    name: 'Baseline (No BMP)',           surfFrac: 0.0, subFrac: 0.0, controlled: false },
    surface:     { id: 'surface',     name: 'Alt A: All-Surface (B1–B3)',  surfFrac: 1.0, subFrac: 0.0, controlled: true },
    underground: { id: 'underground', name: 'Alt B: All-Underground (U1)', surfFrac: 0.0, subFrac: 1.0, controlled: true },
    hybrid:      { id: 'hybrid',      name: 'Alt C: Hybrid (Proposed)',    surfFrac: 0.6, subFrac: 0.4, controlled: true }
  };

  // Unit costs (2026 conceptual USD, aligned with Report Section 4.7)
  const COST_SURF_PER_CF = 18.0; // Bioretention excavation, soil media, underdrain, outlet, planting
  const COST_SUB_PER_CF  = 46.0; // H-20 traffic-rated subsurface chambers, stone bed, MTD pre-treatment
  const OM_RATE_SURF = 0.015;    // 1.5%/yr of surface CapEx
  const OM_RATE_SUB  = 0.022;    // 2.2%/yr of subsurface CapEx
  const REHAB_FRAC_SURF = 0.20;  // Major rehabilitation at Year 30 & Year 60
  const REHAB_FRAC_SUB  = 0.30;

  // ---------- Mutable Simulator State ----------
  const state = {
    alt: 'hybrid',
    phase: 'phase1',
    storm: 10,
    climate: 'current',
    soil: 'B',
    hybridSplit: 60,   // % surface in hybrid mode
    pondDepth: 2.5,    // ft
    chamberH: 4.5,     // ft
    lidPct: 0,         // % impervious reduction
    weights: { reg: 30, cost: 25, land: 20, wq: 15, om: 10 },
    simHour: 12.2,
    playing: true
  };

  // ---------- NRCS TR-55 Hydrologic Equations ----------
  function runoffDepthIn(P, CN) {
    const S = (1000 / CN) - 10;
    const Ia = 0.2 * S;
    if (P <= Ia) return 0;
    return Math.pow(P - Ia, 2) / (P + 0.8 * S);
  }

  // NRCS TR-55 Type III Unit Peak Discharge q_u (csm/in)
  // Fitted to TR-55 Exhibit 4-III for Tc (hr) and Ia/P ratio
  function unitPeakDischarge(TcHr, IaOverP) {
    const r = Math.max(0.10, Math.min(0.50, IaOverP));
    const logTc = Math.log10(TcHr);
    // Interpolate C0, C1, C2 between Ia/P = 0.10 and Ia/P = 0.50 (Type III)
    const t = (r - 0.10) / 0.40;
    const C0 = 2.47317 * (1 - t) + 2.14712 * t;
    const C1 = -0.51848 * (1 - t) + -0.59200 * t;
    const C2 = -0.17083 * (1 - t) + -0.11900 * t;
    return Math.pow(10, C0 + C1 * logTc + C2 * logTc * logTc);
  }

  // Compute pre- and post-development hydrology for a given storm return period
  function computeStormHydrology(stormYr, phaseKey, climateKey, soilKey, lidPct) {
    const P = RAINFALL[climateKey][stormYr];
    const soil = SOILS[soilKey];
    const phase = PHASES[phaseKey];

    const effImpAc = phase.impAcres * (1 - lidPct / 100);
    const pervAc = Math.max(0.5, CATCHMENT_ACRES - effImpAc);

    // Pre-development (22.0 ac open meadow/brush, Tc = 0.45 hr)
    const Qpre = runoffDepthIn(P, soil.cnPre);
    const Spre = (1000 / soil.cnPre) - 10;
    const quPre = unitPeakDischarge(0.45, (0.2 * Spre) / P);
    const qPre = quPre * (CATCHMENT_ACRES / 640) * Qpre;
    const volPreCf = (Qpre / 12) * CATCHMENT_ACRES * 43560;

    // Post-development (Discrete-area NRCS method: CN=98 impervious + CN_perv pervious, Tc = 0.18 hr)
    const Qimp = runoffDepthIn(P, 98);
    const Qperv = runoffDepthIn(P, soil.cnPerv);
    const Qpost = (Qimp * effImpAc + Qperv * pervAc) / CATCHMENT_ACRES;
    const cnEff = (98 * effImpAc + soil.cnPerv * pervAc) / CATCHMENT_ACRES;
    const Spost = (1000 / cnEff) - 10;
    const quPost = unitPeakDischarge(0.18, (0.2 * Spost) / P);
    const qPost = quPost * (CATCHMENT_ACRES / 640) * Qpost;
    const volPostCf = (Qpost / 12) * CATCHMENT_ACRES * 43560;

    // NJDEP N.J.A.C. 7:8-5.6 allowable peak discharge
    const qAllow = NJDEP_PEAK_FACTOR[stormYr] * qPre;

    // Required detention storage volume via TR-55 Chapter 6 Type III curve
    let reqStorageCf = 0;
    if (qPost > qAllow && qPost > 0.01) {
      const ratio = Math.max(0.05, Math.min(0.95, qAllow / qPost));
      const vsOverVr = Math.max(0.08, Math.min(0.85,
        0.682 - 1.43 * ratio + 1.64 * ratio * ratio - 0.804 * Math.pow(ratio, 3)
      ));
      reqStorageCf = vsOverVr * volPostCf;
    }

    return {
      stormYr, P, effImpAc, pervAc, Qpre, Qpost, qPre, qPost, qAllow,
      volPreCf, volPostCf, reqStorageCf
    };
  }

  // Present Value factor for uniform annual series over N years at rate i
  function pvAnnuityFactor(rate, years) {
    return (1 - Math.pow(1 + rate, -years)) / rate;
  }

  // Evaluate a complete alternative across 2-, 10-, and 100-year storms
  function evaluateAlternative(altKey) {
    const altDef = ALTS[altKey];
    const soil = SOILS[state.soil];

    const h2   = computeStormHydrology(2,   state.phase, state.climate, state.soil, state.lidPct);
    const h10  = computeStormHydrology(10,  state.phase, state.climate, state.soil, state.lidPct);
    const h100 = computeStormHydrology(100, state.phase, state.climate, state.soil, state.lidPct);
    const storms = { 2: h2, 10: h10, 100: h100 };
    const activeStorm = storms[state.storm];

    // Governing required storage across 2-, 10-, and 100-year events
    let govStorm = 100;
    let govStorageCf = h100.reqStorageCf;
    if (h10.reqStorageCf > govStorageCf) { govStorageCf = h10.reqStorageCf; govStorm = 10; }
    if (h2.reqStorageCf > govStorageCf)  { govStorageCf = h2.reqStorageCf;  govStorm = 2; }

    let surfFrac = altDef.surfFrac;
    let subFrac  = altDef.subFrac;
    if (altKey === 'hybrid') {
      surfFrac = state.hybridSplit / 100;
      subFrac  = 1 - surfFrac;
    }

    const totalStorageCf = altDef.controlled ? govStorageCf : 0;
    const surfVolCf = totalStorageCf * surfFrac;
    const subVolCf  = totalStorageCf * subFrac;

    // Footprints (acres)
    // Surface bioretention side-slope efficiency = 0.82; Subsurface stone/chamber void efficiency = 0.65
    const surfFootprintAc = surfVolCf > 0 ? surfVolCf / (43560 * state.pondDepth * 0.82) : 0;
    const subFootprintAc  = subVolCf  > 0 ? subVolCf  / (43560 * state.chamberH * 0.65) : 0;
    const u1CoveragePct   = (subFootprintAc / TRUCK_COURT_ACRES) * 100;

    // Outflows: controlled systems are designed to meet NJDEP allowable limits (with small outlet margin)
    const out2   = altDef.controlled ? Math.min(h2.qPost,   h2.qAllow * 0.96)   : h2.qPost;
    const out10  = altDef.controlled ? Math.min(h10.qPost,  h10.qAllow * 0.96)  : h10.qPost;
    const out100 = altDef.controlled ? Math.min(h100.qPost, h100.qAllow * 0.96) : h100.qPost;
    const outActive = state.storm === 2 ? out2 : (state.storm === 10 ? out10 : out100);

    // Drain-down time (hr): infiltration + engineered underdrain/orifice drawdown
    // In HSG D clay (f = 0.05 in/hr), pure infiltration is slow so underdrains are required for surface basins
    let drainHr = 0;
    if (altDef.controlled) {
      const effInfilSurf = soil.infilInHr + (state.soil === 'D' ? 0.35 : 0.15); // underdrain + soil
      const effInfilSub  = Math.max(0.45, soil.infilInHr * 0.75 + 0.35);       // orifice + bed infiltration
      const surfDrain = surfVolCf > 0 ? (state.pondDepth * 12) / effInfilSurf : 0;
      const subDrain  = subVolCf  > 0 ? (state.chamberH * 12 * 0.65) / effInfilSub : 0;
      drainHr = Math.max(surfDrain, subDrain);
    }

    // Water Quality (TSS removal %) & Annual Recharge Credit (%)
    let tssPct = 0;
    let rechargePct = 0;
    if (altDef.controlled) {
      // Surface bioretention: 90% TSS (NJDEP BMP Manual Table 5-2); Underground + MTD: 80% TSS
      tssPct = surfFrac * 90 + subFrac * 80;
      const soilFactor = state.soil === 'A' ? 1.0 : (state.soil === 'B' ? 0.88 : (state.soil === 'C' ? 0.55 : 0.25));
      rechargePct = Math.min(100, (surfFrac * 95 + subFrac * 55) * soilFactor);
    }

    // Costs & 60-Year PV Lifecycle Cost (4% real discount rate)
    const surfCapex = surfVolCf * COST_SURF_PER_CF;
    const subCapex  = subVolCf  * COST_SUB_PER_CF;
    const capex     = surfCapex + subCapex;
    const annualOm  = surfCapex * OM_RATE_SURF + subCapex * OM_RATE_SUB;
    const pvOm      = annualOm * pvAnnuityFactor(DISCOUNT_RATE, SERVICE_LIFE_YR);
    const rehab30   = (surfCapex * REHAB_FRAC_SURF + subCapex * REHAB_FRAC_SUB) / Math.pow(1 + DISCOUNT_RATE, 30);
    const rehab60   = (surfCapex * REHAB_FRAC_SURF + subCapex * REHAB_FRAC_SUB) / Math.pow(1 + DISCOUNT_RATE, 60);
    const lccaPv    = capex + pvOm + rehab30 + rehab60;

    // Maintainability rating (0-100): surface basins easy to inspect; underground chambers require vac-truck/confined space
    const omScore = !altDef.controlled ? 20 : Math.round(surfFrac * 92 + subFrac * 56);

    // Compliance checks
    const passQty   = (out2 <= h2.qAllow + 0.05) && (out10 <= h10.qAllow + 0.05) && (out100 <= h100.qAllow + 0.05);
    const passTss   = tssPct >= 80;
    const passDrain = !altDef.controlled ? true : drainHr <= 72.0;
    const passU1    = u1CoveragePct <= 115; // Warn if subsurface chambers exceed available truck court + apron area
    const passAll   = passQty && passTss && passDrain;

    // Normalized sub-scores (0-100) for Multi-Criteria Weighted Score
    const regScore  = passAll ? (passU1 ? 96 : 82) : (passQty ? 55 : 10);
    // Cost score scaled against $0.4M (100 pts) to $12M (10 pts); Baseline gets 0 compliance penalty so capex=0 isn't rewarded unfairly
    const costScore = !altDef.controlled ? 35 : Math.max(10, Math.min(100, 105 - (lccaPv / 1e6) * 8.2));
    // Land preserved score: 0 ac used = 100, 4.5 ac used = 15
    const landScore = Math.max(10, Math.min(100, 100 - surfFootprintAc * 20));
    const wqScore   = !altDef.controlled ? 0 : Math.round(0.65 * tssPct + 0.35 * rechargePct);

    const wSum = Math.max(1, state.weights.reg + state.weights.cost + state.weights.land + state.weights.wq + state.weights.om);
    const weightedScore = (
      regScore  * state.weights.reg +
      costScore * state.weights.cost +
      landScore * state.weights.land +
      wqScore   * state.weights.wq +
      omScore   * state.weights.om
    ) / wSum;

    return {
      altKey,
      name: altDef.name,
      controlled: altDef.controlled,
      storms,
      activeStorm,
      govStorm,
      govStorageCf,
      totalStorageCf,
      surfVolCf,
      subVolCf,
      surfFrac,
      subFrac,
      surfFootprintAc,
      subFootprintAc,
      u1CoveragePct,
      out2, out10, out100, outActive,
      drainHr,
      tssPct,
      rechargePct,
      capex,
      annualOm,
      lccaPv,
      omScore,
      passQty, passTss, passDrain, passU1, passAll,
      weightedScore
    };
  }

  // ---------- Synthetic 24-Hour NRCS Type III Hydrograph Shape ----------
  // Peaks around hour 12.2 (post-dev) / 12.6 (pre-dev) / 13.4 (detained outflow)
  function hydrographFlow(tHr, qPeak, tPeak, spreadLeft, spreadRight) {
    if (qPeak <= 0.01) return 0;
    const dt = tHr - tPeak;
    const s = dt < 0 ? spreadLeft : spreadRight;
    return qPeak * Math.exp(-0.5 * Math.pow(dt / s, 2));
  }

  // Instantaneous basin fill fraction (0 to 1) at simHour
  function basinFillFraction(tHr, res) {
    if (!res.controlled || res.totalStorageCf <= 0) return 0;
    const stormScale = res.activeStorm.reqStorageCf / Math.max(1, res.govStorageCf);
    const fillPeak = Math.min(1.0, Math.max(0.18, stormScale));
    if (tHr < 8.0) return 0.03 * fillPeak;
    if (tHr <= 13.2) {
      const u = (tHr - 8.0) / 5.2;
      return fillPeak * (0.03 + 0.97 * Math.pow(u, 2.2));
    }
    const decayRate = Math.max(0.05, 1.4 / Math.max(6, res.drainHr * 0.35));
    return fillPeak * Math.exp(-decayRate * (tHr - 13.2));
  }

  // ---------- Canvas Rendering (2D Site Plan + Live Hydrograph) ----------
  const canvas = document.getElementById('stormCanvas');
  const ctx = canvas.getContext('2d');
  const raindrops = Array.from({ length: 75 }, () => ({
    x: Math.random(),
    y: Math.random(),
    len: 8 + Math.random() * 10,
    spd: 0.4 + Math.random() * 0.6
  }));

  function resizeCanvas() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(300, Math.floor(rect.width * dpr));
    canvas.height = Math.max(260, Math.floor(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function drawSiteAndHydrograph(res) {
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    ctx.clearRect(0, 0, W, H);

    // Split layout: left 56% = scaled site plan, right 44% = 24-hr hydrograph
    const splitX = Math.floor(W * 0.56);
    const pad = 16;

    // ===== LEFT PANEL: 1200 JOHN GALT WAY SITE STORMWATER PLAN =====
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, splitX, H);

    const fillFrac = basinFillFraction(state.simHour, res);
    const isUlt = state.phase === 'ultimate';

    // Site coordinate transform (matches Report Figure 4 orientation: John Galt Way at top)
    const siteX = pad + 8;
    const siteY = pad + 26;
    const siteW = splitX - pad * 2 - 16;
    const siteH = H - pad * 2 - 52;

    // Panel title
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 12px sans-serif';
    ctx.fillText('Scaled Site Stormwater Layout (Ref. Report Fig. 4)', siteX, pad + 12);

    // Parcel ground background
    ctx.fillStyle = '#1e2d24';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.fillRect(siteX, siteY, siteW, siteH);
    ctx.strokeRect(siteX, siteY, siteW, siteH);

    // John Galt Way (North Road)
    const roadH = Math.max(20, siteH * 0.08);
    ctx.fillStyle = '#334155';
    ctx.fillRect(siteX, siteY, siteW, roadH);
    ctx.strokeStyle = '#fbbf24';
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(siteX + 6, siteY + roadH / 2);
    ctx.lineTo(siteX + siteW - 6, siteY + roadH / 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 10px sans-serif';
    ctx.fillText('JOHN GALT WAY (PRIVATE ROAD — 25 MPH)', siteX + 10, siteY + roadH / 2 + 3.5);

    // Employee Parking Lot (West side)
    const parkX = siteX + siteW * 0.06;
    const parkY = siteY + roadH + siteH * 0.17;
    const parkW = siteW * 0.21;
    const parkH = siteH * 0.56;
    ctx.fillStyle = '#475569';
    ctx.fillRect(parkX, parkY, parkW, parkH);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1;
    ctx.strokeRect(parkX, parkY, parkW, parkH);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '10px sans-serif';
    ctx.fillText(isUlt ? 'Parking (300*)' : 'Parking (150)', parkX + 6, parkY + parkH / 2);

    // Truck Court (North of Warehouse, 180 ft deep)
    const tcX = siteX + siteW * 0.31;
    const tcY = siteY + roadH + siteH * 0.14;
    const tcW = siteW * (isUlt ? 0.50 : 0.33);
    const tcH = siteH * 0.16;
    ctx.fillStyle = '#64748b';
    ctx.fillRect(tcX, tcY, tcW, tcH);
    ctx.strokeStyle = '#cbd5e1';
    ctx.strokeRect(tcX, tcY, tcW, tcH);

    // Underground Storage U1 (beneath Truck Court)
    if (res.subVolCf > 0) {
      const u1Scale = Math.min(1.0, Math.max(0.25, res.u1CoveragePct / 100));
      const u1W = tcW * 0.88 * Math.sqrt(u1Scale);
      const u1H = tcH * 0.78 * Math.sqrt(u1Scale);
      const u1X = tcX + (tcW - u1W) / 2;
      const u1Y = tcY + (tcH - u1H) / 2;

      ctx.fillStyle = `rgba(56, 189, 248, ${0.22 + 0.55 * fillFrac})`;
      ctx.fillRect(u1X, u1Y, u1W, u1H);
      ctx.strokeStyle = res.passU1 ? '#38bdf8' : '#f87171';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(u1X, u1Y, u1W, u1H);
      ctx.setLineDash([]);
      ctx.fillStyle = '#f0f9ff';
      ctx.font = 'bold 10px sans-serif';
      ctx.fillText(`U1 Subsurface (${Math.round(fillFrac * 100)}%)`, u1X + 4, u1Y + u1H / 2 + 3);
    } else {
      ctx.fillStyle = '#f1f5f9';
      ctx.font = '10px sans-serif';
      ctx.fillText('180-ft Truck Court', tcX + 8, tcY + tcH / 2 + 3);
    }

    // Warehouse Building (Phase 1 = 300x300, Ultimate = 600x600)
    const bldX = tcX;
    const bldY = tcY + tcH + 4;
    const p1W = siteW * 0.25;
    const p1H = siteH * 0.28;
    const ultW = siteW * 0.50;
    const ultH = siteH * 0.54;

    // Ultimate expansion footprint
    ctx.fillStyle = isUlt ? '#334155' : 'rgba(34, 197, 94, 0.16)';
    ctx.fillRect(bldX, bldY, ultW, ultH);
    ctx.strokeStyle = isUlt ? '#94a3b8' : '#4ade80';
    ctx.lineWidth = 1.5;
    if (!isUlt) ctx.setLineDash([6, 4]);
    ctx.strokeRect(bldX, bldY, ultW, ultH);
    ctx.setLineDash([]);

    // Phase 1 building
    ctx.fillStyle = '#475569';
    ctx.fillRect(bldX, bldY, p1W, p1H);
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bldX, bldY, p1W, p1H);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 10px sans-serif';
    ctx.fillText('Phase 1', bldX + 8, bldY + 18);
    ctx.font = '9.5px sans-serif';
    ctx.fillText('90,000 SF', bldX + 8, bldY + 31);
    ctx.fillText('19 Docks', bldX + 8, bldY + 44);

    ctx.fillStyle = isUlt ? '#f8fafc' : '#86efac';
    ctx.font = '10px sans-serif';
    ctx.fillText(isUlt ? 'Phase 2 Built (+270 KSF)' : 'Future Expansion (+270 KSF)', bldX + 8, bldY + ultH - 12);

    // Surface Bioretention Basins B1, B2, B3 & Future Reserve F1
    const drawBasin = (label, bx, by, bw, bh, active, isReserve) => {
      if (active) {
        const scale = Math.min(1.45, Math.max(0.55, Math.sqrt(res.surfFootprintAc / 1.5)));
        const w = bw * scale;
        const h = bh * scale;
        ctx.fillStyle = '#14532d';
        ctx.fillRect(bx, by, w, h);
        // Animated water fill rising from bottom of basin
        const waterH = h * fillFrac;
        ctx.fillStyle = `rgba(14, 165, 233, ${0.45 + 0.45 * fillFrac})`;
        ctx.fillRect(bx, by + h - waterH, w, waterH);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.8;
        ctx.strokeRect(bx, by, w, h);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 10px sans-serif';
        ctx.fillText(label, bx + 5, by + 13);
      } else {
        ctx.fillStyle = isReserve ? 'rgba(245, 158, 11, 0.14)' : 'rgba(148, 163, 184, 0.10)';
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = isReserve ? '#f59e0b' : '#475569';
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.setLineDash([]);
        ctx.fillStyle = isReserve ? '#fde68a' : '#94a3b8';
        ctx.font = '9.5px sans-serif';
        ctx.fillText(label, bx + 4, by + 13);
      }
    };

    const surfActive = res.surfVolCf > 0;
    // B1: Along John Galt Way NW
    drawBasin('B1', siteX + siteW * 0.06, siteY + roadH + 8, siteW * 0.16, siteH * 0.09, surfActive, false);
    // B2: Along John Galt Way NE
    drawBasin('B2', siteX + siteW * 0.72, siteY + roadH + 8, siteW * 0.19, siteH * 0.11, surfActive, false);
    // B3: South of Employee Parking
    drawBasin('B3', siteX + siteW * 0.06, parkY + parkH + 10, siteW * 0.19, siteH * 0.10, surfActive, false);
    // F1: East reserve (activated in All-Surface mode or Ultimate Hybrid)
    const f1Active = surfActive && (state.alt === 'surface' || (state.alt === 'hybrid' && isUlt));
    drawBasin(f1Active ? 'F1 (Active)' : 'F1 Reserve', siteX + siteW * 0.83, tcY + tcH + 18, siteW * 0.13, siteH * 0.24, f1Active, !f1Active);

    // Animated Rainfall Particles (intensity proportional to NRCS storm timing around hr 10-14)
    const rainIntensity = Math.exp(-0.5 * Math.pow((state.simHour - 12.0) / 2.2, 2));
    if (rainIntensity > 0.05) {
      ctx.strokeStyle = `rgba(125, 211, 252, ${0.15 + 0.55 * rainIntensity})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < raindrops.length; i++) {
        const d = raindrops[i];
        const rx = siteX + d.x * siteW;
        const ry = siteY + d.y * siteH;
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - 3, ry + d.len);
        if (state.playing) {
          d.y += 0.015 * d.spd * (0.5 + rainIntensity);
          d.x -= 0.003 * d.spd;
          if (d.y > 1) { d.y = 0; d.x = Math.random(); }
          if (d.x < 0) d.x = 1;
        }
      }
      ctx.stroke();
    }

    // Scale Bar & Legend at bottom of left panel
    const legY = H - 20;
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(siteX, legY - 4, 70, 3);
    ctx.font = '10px sans-serif';
    ctx.fillText('0        300 ft', siteX, legY + 10);
    ctx.fillStyle = '#7dd3fc';
    ctx.fillText('Blue = Active Water Storage', siteX + 105, legY + 6);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`Fill: ${Math.round(fillFrac * 100)}%`, siteX + siteW - 62, legY + 6);

    // ===== RIGHT PANEL: 24-HOUR RUNOFF & DETENTION HYDROGRAPH =====
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(splitX, 0, W - splitX, H);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(splitX, 0);
    ctx.lineTo(splitX, H);
    ctx.stroke();

    const gx = splitX + 48;
    const gy = pad + 36;
    const gw = W - splitX - 66;
    const gh = H - pad * 2 - 92;

    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 12px sans-serif';
    ctx.fillText(`24-Hour Runoff Hydrograph (${state.storm}-Yr, ${res.activeStorm.P.toFixed(2)} in)`, splitX + 16, pad + 12);

    const s = res.activeStorm;
    const yMax = Math.max(10, Math.ceil((Math.max(s.qPost, s.qPre) * 1.18) / 5) * 5);

    // Grid lines
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const yy = gy + (gh * i) / 4;
      ctx.beginPath();
      ctx.moveTo(gx, yy);
      ctx.lineTo(gx + gw, yy);
      ctx.stroke();
      const val = yMax * (1 - i / 4);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '10px monospace';
      ctx.textAlign = 'right';
      ctx.fillText(val.toFixed(0), gx - 6, yy + 3);
    }
    ctx.textAlign = 'left';

    // X-axis ticks (0 to 24 hr)
    for (let hr = 0; hr <= 24; hr += 4) {
      const xx = gx + (hr / 24) * gw;
      ctx.beginPath();
      ctx.moveTo(xx, gy);
      ctx.lineTo(xx, gy + gh);
      ctx.stroke();
      ctx.fillStyle = '#94a3b8';
      ctx.font = '10px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${hr}h`, xx, gy + gh + 14);
    }
    ctx.textAlign = 'left';

    // Axis titles
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '10px sans-serif';
    ctx.fillText('Discharge (cfs)', splitX + 10, gy - 10);

    // NJDEP Allowable Peak Limit Line
    const allowY = gy + gh * (1 - s.qAllow / yMax);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(gx, allowY);
    ctx.lineTo(gx + gw, allowY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#fbbf24';
    ctx.font = 'bold 10px sans-serif';
    ctx.fillText(`NJDEP Limit (${s.qAllow.toFixed(1)} cfs)`, gx + 6, Math.max(gy + 12, allowY - 5));

    // Helper to plot curve
    const plotCurve = (color, width, dashed, fn) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dashed ? [4, 4] : []);
      ctx.beginPath();
      for (let i = 0; i <= 120; i++) {
        const hr = (i / 120) * 24;
        const q = fn(hr);
        const x = gx + (hr / 24) * gw;
        const y = gy + gh * (1 - Math.min(yMax, q) / yMax);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    // 1. Post-Dev Uncontrolled (red dashed)
    plotCurve('#f87171', 1.8, true, hr => hydrographFlow(hr, s.qPost, 12.1, 1.35, 2.0));
    // 2. Pre-Dev (green)
    plotCurve('#4ade80', 1.8, false, hr => hydrographFlow(hr, s.qPre, 12.5, 1.8, 2.7));
    // 3. Controlled Outflow (cyan thick)
    plotCurve('#38bdf8', 2.8, false, hr =>
      res.controlled
        ? hydrographFlow(hr, res.outActive, 13.3, 2.1, 4.2)
        : hydrographFlow(hr, s.qPost, 12.1, 1.35, 2.0)
    );

    // Current Storm Hour Vertical Cursor
    const curX = gx + (state.simHour / 24) * gw;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(curX, gy);
    ctx.lineTo(curX, gy + gh);
    ctx.stroke();

    // Hydrograph Legend
    const hLegY = H - 18;
    const drawLegItem = (x, color, text) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, hLegY - 7, 12, 4);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '10px sans-serif';
      ctx.fillText(text, x + 16, hLegY - 2);
    };
    drawLegItem(gx, '#f87171', 'Post-Dev');
    drawLegItem(gx + 74, '#4ade80', 'Pre-Dev');
    drawLegItem(gx + 142, '#38bdf8', 'BMP Outflow');
  }

  // ---------- DOM Updates ----------
  function fmtMoney(v) {
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
    return '$' + Math.round(v / 1000) + 'k';
  }

  function updateUI() {
    const res = evaluateAlternative(state.alt);
    const s = res.activeStorm;

    // Control value labels
    document.getElementById('lblPhase').textContent = PHASES[state.phase].short;
    document.getElementById('lblStorm').textContent = `${state.storm}-Yr (${s.P.toFixed(2)} in)`;
    document.getElementById('lblClimate').textContent = RAINFALL[state.climate].label;
    document.getElementById('lblSoil').textContent = `${SOILS[state.soil].name.split(' ')[1]} (${SOILS[state.soil].infilInHr.toFixed(2)} in/hr)`;
    document.getElementById('lblHybridSplit').textContent = `${state.hybridSplit}% Surf / ${100 - state.hybridSplit}% Sub`;
    document.getElementById('lblPondDepth').textContent = `${state.pondDepth.toFixed(2)} ft`;
    document.getElementById('lblChamberH').textContent = `${state.chamberH.toFixed(1)} ft`;
    document.getElementById('lblLid').textContent = `${state.lidPct}%`;
    document.getElementById('lblTime').textContent = `${state.simHour.toFixed(1)} hr`;

    // Weight labels
    document.getElementById('lblWReg').textContent  = `${state.weights.reg}%`;
    document.getElementById('lblWCost').textContent = `${state.weights.cost}%`;
    document.getElementById('lblWLand').textContent = `${state.weights.land}%`;
    document.getElementById('lblWWq').textContent   = `${state.weights.wq}%`;
    document.getElementById('lblWOm').textContent   = `${state.weights.om}%`;

    // Disable hybrid slider if not hybrid
    document.getElementById('rngHybridSplit').disabled = (state.alt !== 'hybrid');

    // Compliance pill
    const pill = document.getElementById('compliancePill');
    if (res.passAll && res.passU1) {
      pill.className = 'status-pill status-pass';
      pill.textContent = 'N.J.A.C. 7:8 COMPLIANT';
    } else if (res.passAll && !res.passU1) {
      pill.className = 'status-pill status-warn';
      pill.textContent = 'PASS (U1 EXCEEDS TRUCK COURT)';
    } else {
      pill.className = 'status-pill status-fail';
      pill.textContent = 'N.J.A.C. 7:8 NON-COMPLIANT';
    }

    // KPI Cards
    document.getElementById('kpiPeak').textContent = `${res.outActive.toFixed(1)} cfs`;
    document.getElementById('kpiPeakSub').textContent = `NJDEP Limit: ${s.qAllow.toFixed(1)} cfs`;
    document.getElementById('kpiPeakCard').className = `kpi-card ${res.outActive <= s.qAllow + 0.05 ? 'ok' : 'bad'}`;

    document.getElementById('kpiScore').textContent = `${res.weightedScore.toFixed(1)} / 100`;
    document.getElementById('kpiScoreCard').className = `kpi-card ${res.weightedScore >= 75 ? 'ok' : (res.weightedScore >= 55 ? 'warn' : 'bad')}`;

    document.getElementById('kpiCapex').textContent = fmtMoney(res.capex);
    document.getElementById('kpiCapexSub').textContent = `60-yr PV: ${fmtMoney(res.lccaPv)}`;

    document.getElementById('kpiLand').textContent = `${res.surfFootprintAc.toFixed(2)} ac`;
    document.getElementById('kpiLandSub').textContent = res.subFootprintAc > 0 ? `U1 Sub: ${res.subFootprintAc.toFixed(2)} ac` : 'Surface only';

    document.getElementById('kpiTss').textContent = `${res.tssPct.toFixed(0)}%`;
    document.getElementById('kpiTssCard').className = `kpi-card ${res.passTss ? 'ok' : 'bad'}`;

    document.getElementById('kpiDrain').textContent = res.controlled ? `${res.drainHr.toFixed(1)} hr` : 'N/A';
    document.getElementById('kpiDrainCard').className = `kpi-card ${res.passDrain ? 'ok' : 'bad'}`;

    // Detailed Metrics Table
    document.getElementById('mRain').textContent = `${s.P.toFixed(2)} in (${state.storm}-Yr)`;
    document.getElementById('mImp').textContent  = `${s.effImpAc.toFixed(2)} ac (${((s.effImpAc / CATCHMENT_ACRES) * 100).toFixed(1)}%)`;
    document.getElementById('mQpre').textContent  = `${s.qPre.toFixed(1)} cfs`;
    document.getElementById('mQpost').textContent = `${s.qPost.toFixed(1)} cfs`;
    document.getElementById('m2yr').textContent   = `${res.out2.toFixed(1)} / ${res.storms[2].qAllow.toFixed(1)} cfs`;
    document.getElementById('m10yr').textContent  = `${res.out10.toFixed(1)} / ${res.storms[10].qAllow.toFixed(1)} cfs`;
    document.getElementById('m100yr').textContent = `${res.out100.toFixed(1)} / ${res.storms[100].qAllow.toFixed(1)} cfs`;
    document.getElementById('mStorage').textContent = `${Math.round(res.totalStorageCf).toLocaleString()} cf (${res.govStorm}-Yr)`;
    document.getElementById('mSplitVol').textContent = `${Math.round(res.surfVolCf).toLocaleString()} / ${Math.round(res.subVolCf).toLocaleString()} cf`;
    document.getElementById('mU1Cov').textContent = `${res.u1CoveragePct.toFixed(0)}% of truck court`;
    document.getElementById('mOm').textContent    = `${fmtMoney(res.annualOm)}/yr`;
    document.getElementById('mLcca').textContent  = fmtMoney(res.lccaPv);

    drawSiteAndHydrograph(res);
  }

  // ---------- Compare All Alternatives Modal & CSV Export ----------
  let lastBenchmarkRows = [];

  function openCompareModal() {
    const results = ['baseline', 'surface', 'underground', 'hybrid'].map(evaluateAlternative);
    const tbl = document.getElementById('compareTable');
    document.getElementById('compareSubtitle').textContent =
      `Scenario: ${PHASES[state.phase].name} · ${state.storm}-Yr Storm (${RAINFALL[state.climate].label}) · ${SOILS[state.soil].name} · Hybrid Split ${state.hybridSplit}%/${100 - state.hybridSplit}% · LID ${state.lidPct}%`;

    const metrics = [
      { label: 'N.J.A.C. 7:8 Compliant?', key: r => r.passAll ? 'PASS' : 'FAIL', num: r => r.passAll ? 1 : 0, hiGood: true },
      { label: `${state.storm}-Yr Peak Outflow (cfs)`, key: r => r.outActive.toFixed(1), num: r => r.outActive, hiGood: false },
      { label: 'Governing Storage (cf)', key: r => Math.round(r.totalStorageCf).toLocaleString(), num: r => r.totalStorageCf, hiGood: false },
      { label: 'Surface Land Used (ac)', key: r => r.surfFootprintAc.toFixed(2), num: r => r.surfFootprintAc, hiGood: false },
      { label: 'U1 Truck Court Coverage (%)', key: r => r.u1CoveragePct.toFixed(0) + '%', num: r => r.u1CoveragePct, hiGood: false },
      { label: 'TSS Water Quality Removal (%)', key: r => r.tssPct.toFixed(0) + '%', num: r => r.tssPct, hiGood: true },
      { label: 'Drain-Down Time (hr, max 72)', key: r => r.controlled ? r.drainHr.toFixed(1) : 'N/A', num: r => r.controlled ? r.drainHr : 999, hiGood: false },
      { label: 'Stormwater CapEx (USD)', key: r => fmtMoney(r.capex), num: r => r.capex, hiGood: false },
      { label: '60-Yr PV Lifecycle Cost (4%)', key: r => fmtMoney(r.lccaPv), num: r => r.lccaPv, hiGood: false },
      { label: 'Maintainability Rating (/100)', key: r => r.omScore.toString(), num: r => r.omScore, hiGood: true },
      { label: 'Weighted Overall Score (/100)', key: r => r.weightedScore.toFixed(1), num: r => r.weightedScore, hiGood: true }
    ];

    let html = '<thead><tr><th>Evaluation Criterion</th>';
    results.forEach(r => { html += `<th>${r.name}</th>`; });
    html += '</tr></thead><tbody>';

    lastBenchmarkRows = [['Evaluation Criterion', ...results.map(r => r.name)]];

    metrics.forEach(m => {
      const vals = results.map(m.num);
      const best = m.hiGood ? Math.max(...vals) : Math.min(...vals);
      const worst = m.hiGood ? Math.min(...vals) : Math.max(...vals);
      html += `<tr><td>${m.label}</td>`;
      const csvRow = [m.label];
      results.forEach((r, idx) => {
        const txt = m.key(r);
        csvRow.push(txt);
        let cls = '';
        if (vals[idx] === best && best !== worst) cls = 'cell-best';
        else if (vals[idx] === worst && best !== worst) cls = 'cell-worst';
        html += `<td class="${cls}">${txt}</td>`;
      });
      html += '</tr>';
      lastBenchmarkRows.push(csvRow);
    });

    html += '</tbody>';
    tbl.innerHTML = html;
    document.getElementById('compareModal').classList.add('open');
  }

  function exportCsv() {
    const csv = lastBenchmarkRows.map(row =>
      row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')
    ).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `john-galt-way-stormwater-benchmark-${state.phase}-${state.storm}yr.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ---------- Event Wiring ----------
  document.querySelectorAll('.sim-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.sim-tab').forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');
      state.alt = btn.dataset.alt;
      updateUI();
    });
  });

  document.querySelectorAll('[data-phase]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-phase]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.phase = btn.dataset.phase;
      updateUI();
    });
  });

  document.querySelectorAll('[data-storm]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-storm]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.storm = Number(btn.dataset.storm);
      updateUI();
    });
  });

  document.querySelectorAll('[data-climate]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-climate]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.climate = btn.dataset.climate;
      updateUI();
    });
  });

  document.getElementById('selSoil').addEventListener('change', e => {
    state.soil = e.target.value;
    updateUI();
  });

  document.getElementById('rngHybridSplit').addEventListener('input', e => {
    state.hybridSplit = Number(e.target.value);
    updateUI();
  });
  document.getElementById('rngPondDepth').addEventListener('input', e => {
    state.pondDepth = Number(e.target.value);
    updateUI();
  });
  document.getElementById('rngChamberH').addEventListener('input', e => {
    state.chamberH = Number(e.target.value);
    updateUI();
  });
  document.getElementById('rngLid').addEventListener('input', e => {
    state.lidPct = Number(e.target.value);
    updateUI();
  });

  const weightMap = { wReg: 'reg', wCost: 'cost', wLand: 'land', wWq: 'wq', wOm: 'om' };
  Object.keys(weightMap).forEach(id => {
    document.getElementById(id).addEventListener('input', e => {
      state.weights[weightMap[id]] = Number(e.target.value);
      updateUI();
    });
  });

  document.getElementById('rngTime').addEventListener('input', e => {
    state.simHour = Number(e.target.value);
    state.playing = false;
    document.getElementById('btnPlayPause').textContent = 'Play';
    updateUI();
  });

  document.getElementById('btnPlayPause').addEventListener('click', () => {
    state.playing = !state.playing;
    document.getElementById('btnPlayPause').textContent = state.playing ? 'Pause' : 'Play';
  });

  document.getElementById('btnReset').addEventListener('click', () => {
    state.alt = 'hybrid';
    state.phase = 'phase1';
    state.storm = 10;
    state.climate = 'current';
    state.soil = 'B';
    state.hybridSplit = 60;
    state.pondDepth = 2.5;
    state.chamberH = 4.5;
    state.lidPct = 0;
    state.weights = { reg: 30, cost: 25, land: 20, wq: 15, om: 10 };
    state.simHour = 12.2;
    state.playing = true;

    document.querySelectorAll('.sim-tab').forEach(b => b.classList.toggle('active', b.dataset.alt === 'hybrid'));
    document.querySelectorAll('[data-phase]').forEach(b => b.classList.toggle('active', b.dataset.phase === 'phase1'));
    document.querySelectorAll('[data-storm]').forEach(b => b.classList.toggle('active', b.dataset.storm === '10'));
    document.querySelectorAll('[data-climate]').forEach(b => b.classList.toggle('active', b.dataset.climate === 'current'));
    document.getElementById('selSoil').value = 'B';
    document.getElementById('rngHybridSplit').value = 60;
    document.getElementById('rngPondDepth').value = 2.5;
    document.getElementById('rngChamberH').value = 4.5;
    document.getElementById('rngLid').value = 0;
    document.getElementById('wReg').value = 30;
    document.getElementById('wCost').value = 25;
    document.getElementById('wLand').value = 20;
    document.getElementById('wWq').value = 15;
    document.getElementById('wOm').value = 10;
    document.getElementById('btnPlayPause').textContent = 'Pause';
    updateUI();
  });

  document.getElementById('btnCompare').addEventListener('click', openCompareModal);
  document.getElementById('btnCloseModal').addEventListener('click', () => document.getElementById('compareModal').classList.remove('open'));
  document.getElementById('btnCloseModal2').addEventListener('click', () => document.getElementById('compareModal').classList.remove('open'));
  document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
  document.getElementById('compareModal').addEventListener('click', e => {
    if (e.target.id === 'compareModal') document.getElementById('compareModal').classList.remove('open');
  });

  // Animation loop
  let lastTs = 0;
  function tick(ts) {
    if (!lastTs) lastTs = ts;
    const dt = (ts - lastTs) / 1000;
    lastTs = ts;
    if (state.playing) {
      state.simHour += dt * 1.6; // 15 sec per 24-hr storm cycle
      if (state.simHour > 24) state.simHour = 0;
      document.getElementById('rngTime').value = state.simHour.toFixed(1);
      document.getElementById('lblTime').textContent = `${state.simHour.toFixed(1)} hr`;
      drawSiteAndHydrograph(evaluateAlternative(state.alt));
    }
    requestAnimationFrame(tick);
  }

  window.addEventListener('resize', () => {
    resizeCanvas();
    updateUI();
  });

  resizeCanvas();
  updateUI();
  requestAnimationFrame(tick);
})();
