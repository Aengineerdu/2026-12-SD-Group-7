# 1200 John Galt Way — N.J.A.C. 7:8 Stormwater Runoff & Hybrid Storage Simulator

An educational, zero-dependency static web simulation built from an anonymized undergraduate senior design proposal (**Design Team Group 7**, Fall 2026) for a hypothetical phased industrial warehouse at **1200 John Galt Way, Florence Township, Burlington County, NJ**.

> **Academic Notice (NOT Reality):** This site models an undergraduate student engineering concept for classroom trade-off exploration. It is **not** an official project of any private client, developer, Florence Township, or NJDEP, and is **not** a stamped engineering design or permit submittal. **Zero PII** (no student names, emails, IDs, or private records) appears anywhere in this repository.

## Key Features

- **Welcome Page (`index.html`):** Academic context, project overview, and an offline **1 km × 1 km USGS Topographic Location Map** (`topo-map-1km.png`) centered on 1200 John Galt Way (`40.10621° N, 74.80427° W`) with interactive overlay toggles.
- **Interactive Stormwater Simulator (`simulator.html`, `sim.js`, `styles.css`):**
  - Compare **4 alternatives**: *Uncontrolled Baseline*, *Alt A: All-Surface Bioretention (B1–B3 + F1)*, *Alt B: All-Underground Storage (U1)*, and *Alt C: Hybrid Surface + Subsurface (Group 7 Proposed)*.
  - Toggle **Phase 1 (8.87 ac impervious)** vs. **Ultimate Build-Out (13.46 ac)**, **2-, 10-, and 100-year** storms, **NJDEP Current (2023)** vs. **Future Projected (2050–2099)** rainfall, and **Hydrologic Soil Groups A–D** (testing unknown geotechnical conditions).
  - Tweak hybrid surface/subsurface split, basin ponding depth, underground chamber height, LID impervious reduction, and stakeholder priority weights.
  - Real-time animated 2D site layout + 24-hour NRCS runoff/detention hydrograph, **Compare All Alternatives** benchmark modal, and **CSV export**.
- **Methodology & Validation (`methodology.html`):** Explicit NRCS TR-55, NOAA Atlas 14, N.J.A.C. 7:8, and 60-year LCCA equations matching `sim.js`, plus a 4-part validation protocol and future extensions.
- **Credits & Provenance (`credits.html`):** Human–AI division of labor, MIT License & zero-PII statement, and the catalog of four other feasible simulations evaluated from the report.

## GitHub Pages Deployment (Zero Build Step)

This site uses pure HTML5, CSS3, SVG, and vanilla ES6 JavaScript with **zero external dependencies**:

1. Push this folder to a GitHub repository (URL pending).
2. In GitHub, open **Settings → Pages → Build and deployment**.
3. Set **Source** to **Deploy from a branch**, choose `main` and `/ (root)`, and click **Save**.
4. Open `index.html` locally in any modern browser for offline use, or visit your live GitHub Pages URL once published.

## Credits & AI Provenance

- **Concept & Faculty Direction:** Jim Mitchell (Faculty Consultant) — sole legal copyright holder (`LICENSE`).
- **Simulation Modeling, UI & Code:** Google Antigravity (Gemini 4 Neon).
- **License:** MIT License (see `LICENSE`).
- **Public Datasets:** NOAA Atlas 14 Vol. 2, NJDEP N.J.A.C. 7:8 (2023), USDA-NRCS TR-55, USGS National Map (`USGSTopo`).
