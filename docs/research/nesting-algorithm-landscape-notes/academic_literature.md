# Academic/OR Literature: 2D Irregular Nesting, NFP, and Metaheuristics

## What are the standard benchmark instances, and what utilization/density is state-of-the-art in the last ~10 years?

### Takeaway
The field's benchmark set is a fixed, decades-old pool of ESICUP-hosted named instances (ALBANO, DAGLI, FU, JAKOBS1/2, MAO, MARQUES, SHAPES0/1/2, SHIRTS, SWIM, TROUSERS). A September 2025 arXiv paper ("sparrow") gives the most complete, directly comparable recent benchmark table against four other named methods (ROMA, GCS, FLD, ELS) plus an open-source baseline (PackingSolver) — this is the best single source found for "what's SOTA right now" with concrete numbers.

### Cited Findings
- Standard ESICUP-hosted named irregular strip-packing instances: ALBANO, DAGLI, FU, JAKOBS1, JAKOBS2, MAO, MARQUES, SHAPES0, SHAPES1, SHAPES2, SHIRTS, SWIM, TROUSERS — [sparrow / An open-source heuristic to reboot 2D nesting research, arXiv:2509.13329](https://arxiv.org/html/2509.13329v3)
- Per Umetani's benchmark description page: SHAPES0 has 4 distinct shapes / 43 pieces, avg. 8.75 vertices, rotation fixed at 0°; SHAPES1 is the same shape set but allows 0°/180° rotation; SWIM has 10 shapes / 48 pieces, avg. ~21.9 vertices, 0°/180° rotation; ALBANO has 8 shapes/24 pieces, 0°/180° rotation; MARQUES has 8 shapes/24 pieces with 0°/90°/180°/270° rotation; JAKOBS1 and JAKOBS2 each have 25 shapes/25 pieces; DAGLI has 10 shapes/30 pieces — [Umetani benchmark page](https://sites.google.com/view/umepon/benchmark)
- ESICUP's own hosted irregular-strip-packing datasets include the Albano/Sapuppo (1980) instance and the Jakobs (1996) set, plus a Dagli set drawn from the textile industry (scanned by E. Hopper) — [ESICUP dataset page](https://www.euro-online.org/websites/esicup/?p=257)
- Recent published best-known densities (ρ, %) per instance, "sparrow" vs. prior literature methods, from the sparrow paper's results table (100 runs × 20 min for sparrow; comparison figures as reported in that paper):

| Instance | sparrow (E[ρ]) | ROMA | GCS | FLD | ELS | PackingSolver |
|---|---|---|---|---|---|---|
| ALBANO | 89.47 | 87.55 | 87.47 | 88.01 | 87.38 | 84.95 |
| DAGLI | 89.26 | 87.50 | 87.06 | 87.14 | 86.27 | 84.17 |
| FU | 92.24 | 91.95 | 90.68 | 91.17 | 90.00 | 90.39 |
| JAKOBS1 | 89.09 | 89.09 | 88.90 | 88.96 | 88.35 | 81.67 |
| JAKOBS2 | 84.77 | 83.56 | 81.14 | 83.41 | 80.97 | 80.42 |
| MAO | 86.14 | 83.76 | 82.93 | 82.28 | 82.57 | 75.94 |
| MARQUES | 90.93 | 89.97 | 89.40 | 88.38 | 88.32 | 85.48 |
| SHAPES0 | 68.60 | 68.73 | 67.26 | 67.39 | 66.85 | 66.50 |
| SHAPES1 | 75.69 | 75.86 | 73.79 | 73.91 | 74.24 | 72.55 |
| SHAPES2 | 84.68 | 83.02 | 82.40 | – | 82.55 | 85.49 |
| SHIRTS | 89.66 | 87.62 | 87.59 | 88.21 | 87.20 | 85.99 |
| SWIM | 78.26 | 74.29 | 74.49 | 74.66 | 74.10 | 71.44 |
| TROUSERS | 91.73 | 90.48 | 89.02 | 89.17 | 88.29 | 89.30 |

  — [sparrow, arXiv:2509.13329](https://arxiv.org/html/2509.13329v3)
- Best-ever (not expected-value) density achieved by sparrow vs. previous best-known-in-literature, same paper: ALBANO 89.82 vs 89.58; DAGLI 90.17 vs 89.51; FU 92.41 vs 92.41 (tied); JAKOBS1 89.26 vs 89.09; JAKOBS2 87.73 vs 87.73 (tied); MAO 86.87 vs 86.05; MARQUES 92.02 vs 91.02; SHAPES0 69.98 vs 68.79; SHAPES1 76.73 vs 76.73 (tied); SHAPES2 86.23 vs 84.84; SHIRTS 90.92 vs 88.96; **SWIM 79.83 vs 75.94 (sparrow's own characterization: "about 5% more compact than the previous best")**; TROUSERS 92.62 vs 91.06 — [sparrow, arXiv:2509.13329](https://arxiv.org/html/2509.13329v3)
- The comparison methods named in that table are: ROMA (Sato et al., 2019), GCS = guided cuckoo search (Elkeran, 2013 — "A new approach for sheet nesting problem using guided cuckoo search and pairwise clustering," *European Journal of Operational Research* 231(3), pp. 757–769), FLD (Wang et al., 2017), ELS = extended local search (Leung, Lin & Zhang, "Extended local search algorithm based on nonlinear programming for two-dimensional irregular strip packing problem," *Computers & OR* 39(3), pp. 678–686, 2012), and PS = PackingSolver (Fontan, 2023) — [sparrow, arXiv:2509.13329](https://arxiv.org/html/2509.13329v3); [Elkeran 2013 citation](https://ideas.repec.org/a/eee/ejores/v231y2013i3p757-769.html); [Leung 2012 citation](https://www.econbiz.de/Record/extended-local-search-algorithm-based-on-nonlinear-programming-for-two-dimensional-irregular-strip-packing-problem/10009384602)
- ELS (Leung et al. 2012) itself uses local search to minimize overlap, an unconstrained nonlinear-programming model to further reduce overlap mid-search, tabu search to escape local minima, and a compaction step — [Leung 2012 abstract via econbiz](https://www.econbiz.de/Record/extended-local-search-algorithm-based-on-nonlinear-programming-for-two-dimensional-irregular-strip-packing-problem/10009384602)
- Historically foundational result: Burke, Hellier, Kendall & Whitwell's bottom-left-fill + hill-climbing/tabu-search algorithm (*Operations Research* 54(3), 2006, pp. 587–601) produced 25 new best solutions out of 26 previously-reported benchmark problems spanning "over 20 years" of cutting-and-packing research, most solved within 5 minutes — [Burke et al. 2006 citation/abstract](https://ideas.repec.org/a/inm/oropre/v54y2006i3p587-601.html)
- Imamichi, Yagiura & Nagamochi's iterated-local-search algorithm (ILSQN, *Discrete Optimization*, 2009) is described (per its abstract, not independently verified in full text) as minimizing total overlap/protrusion and being competitive with / updating several best-known results on representative benchmark instances — [Imamichi et al. 2009, core.ac.uk mirror](https://core.ac.uk/download/39217432.pdf)
- A 2026 arXiv preprint, "MergeDJD," reports computational experiments on 1,089 benchmark instances, outperforming the DJD heuristic on 1,083 of them and setting new best-known values on 515 instances — [MergeDJD, arXiv:2603.00484](https://arxiv.org/abs/2603.00484) (title/topic inferred from search snippet only — full text not opened; treat problem-class scope, i.e. whether this is strip-packing or a related packing variant, as unconfirmed)

### Inferences
- "Strong" utilization in the current (2020s) literature clusters around: low-70s% for the hardest/most irregular instance (SHAPES0, ~69–70%), high-80s to low-90s% for most named instances (ALBANO/DAGLI/MARQUES/SHIRTS/TROUSERS ~89–93%), and the SWIM instance moved from a long-standing ~74–76% plateau to ~78–80% with the 2025 sparrow method — i.e., recent gains of a few points on "easy" instances and a meaningfully larger (~4–5 point) jump specifically on SWIM.
- The field treats "beating the previous best known on a named ESICUP instance by >1%" as a notable, publishable result — margins between competitive modern methods (ROMA, GCS, FLD, ELS, sparrow) are typically within 1-3 percentage points of each other on most instances.

### Gaps
- Could not independently verify Imamichi et al.'s exact per-instance density numbers (SWIM/SHAPES0) from primary text — only abstract-level framing found; the sparrow paper's own historical "previous best" column is the most reliable per-instance figure available here.
- Could not confirm what underlying method MergeDJD addresses (genuinely the same irregular nesting problem class, or a related packing variant) — flagging as unconfirmed since only a search snippet was available, not the paper body.
- Did not find a figure for "typical" utilization achieved by a basic/naive bottom-left-fill without metaheuristic refinement, which would have been a useful lower-bound baseline for comparison.

---

## How is NFP typically computed, and what are the tradeoffs (exact vs. approximate, speed vs. precision)?

### Takeaway
The literature's standard taxonomy (per the Bennell & Oliveira "geometry of nesting problems" tutorial) is: (1) raster/pixel approximation, (2) direct trigonometry / the "D-function" and "phi-function," and (3) the no-fit polygon itself, computed either via an orbital/sliding algorithm or via Minkowski sums (optionally through convex decomposition for non-convex shapes). Exact polygon-based NFP (sliding or Minkowski) is geometrically precise but harder to implement robustly (degenerate cases, holes, slits); raster/approximate methods trade precision for speed and implementation simplicity, and some recent high-performance methods (e.g., "sparrow," 2025) skip NFP computation entirely in favor of direct trigonometric collision detection.

### Cited Findings
- The Bennell & Oliveira tutorial, "The geometry of nesting problems: a tutorial" (*European Journal of Operational Research* 184(2), 2008, pp. 397–415), structures the field's geometric methods under these headings: Pixel/raster method; Direct trigonometry and the D-function; The no-fit polygon (what it is, Decomposition, Minkowski sums, Sliding algorithm); Phi-function — [EJOR tutorial, PDF outline](https://cs-gent.cs.kuleuven.be/vakgroepcw/sites/cs-gent.cs.kuleuven.be/files/nesting_problems_tutorialEJOR-184-2008.pdf) (Note: I could only extract the bookmark/section outline from this PDF, not body text — the body is embedded as compressed image/stream data that did not decode via fetch. The headings are confirmed; detailed tradeoff language inside each section is NOT independently verified here — flagged as a gap.)
- Bennell & Song's "comprehensive and robust procedure for obtaining the no-fit polygon using Minkowski sums" (*Computers & Operations Research*, 2008) explicitly targets robustness problems in earlier NFP methods — handling holes, slits, and "lock-and-key" positions that naive implementations miss — [Bennell & Song, Portsmouth research portal](https://researchportal.port.ac.uk/en/publications/a-comprehensive-and-robust-procedure-for-obtaining-the-nofit-poly/)
- An earlier (2005) CORMSIS discussion paper presents the same Minkowski-sum NFP procedure, tests it on benchmark datasets, and describes adapting it to compute the inner-fit polygon (IFP, used for fitting a part inside a container boundary) — [CORMSIS DP via search snippet, Southampton eprints]
- A 2020 IEEE TVCG review covers Minkowski-sum algorithms for both convex and non-convex polygons/polyhedra generally, explicitly identifying no-fit polygons and robotics' configuration-space obstacles as the same underlying geometric construct — [IEEE TVCG 2020 review, unpaywall mirror](https://unpaywall.org/10.1109%2FTVCG.2020.2976922)
- A practical open-source implementation (Rust crate `u-nesting-d2`) computes NFP for convex-polygon pairs via Minkowski sum in O(n+m) time, and for non-convex shapes falls back to convex decomposition of each polygon plus a union of the pairwise convex NFPs — [u-nesting-d2 source](https://docs.rs/u-nesting-d2/0.3.1/src/u_nesting_d2/nfp.rs.html)
- A 2022 arXiv paper (Lastra-Díaz & Ortuño) builds a mixed-integer-programming model for irregular strip packing using a convex decomposition of feasible NFP regions into vertical slices, and frames itself as including "a reproducible survey of nesting" — [arXiv:2206.00032](https://pdf.arxiv.org/pdf/2206.00032)
- The 2025 "sparrow" paper explicitly departs from NFP-based collision checking: "other methods (Umetani et al., 2009; Elkeran, 2013) use NFPs, while sparrow avoids them through trigonometric collision detection," using a jagua-rs collision detection engine and "pole of inaccessibility" overlap proxies for its guided-local-search placement — [sparrow, arXiv:2509.13329](https://arxiv.org/html/2509.13329v3)

### Inferences
- The exact/approximate tradeoff described across these sources maps to: raster methods are fast and simple to implement robustly (bitmap intersection) but lose precision/resolution-dependent accuracy and scale poorly with part size/resolution; polygon-exact NFP (sliding algorithm or Minkowski sum) gives exact geometric placement but is historically notorious for brittleness on degenerate cases (collinear edges, holes, concave "lock-and-key" fits) — which is precisely the robustness problem Bennell & Song's 2008 procedure and convex-decomposition approaches were built to fix.
- The emergence of NFP-free collision detection (sparrow, 2025) suggests a recent trend where trading exact-NFP precomputation for direct geometric collision/overlap queries (at each candidate placement) can be competitive or superior in modern high-performance nesting, at least for guided-local-search-style placement rather than classic orbital/sliding placement.

### Gaps
- Could not extract the EJOR tutorial's actual prose on exact-vs-approximate tradeoffs (PDF body text was unreadable via fetch — only section headings were recoverable). A reader wanting the tutorial's own framing should obtain plain text of this PDF directly.
- Did not find a dedicated, recent (post-2015) survey paper solely on NFP computation algorithms with runtime/complexity benchmarks comparing raster vs. Minkowski-sum vs. sliding approaches head-to-head.

---

## Has late-acceptance hill-climbing (LAHC) been applied to nesting/cutting-and-packing, and what's the original paper?

### Takeaway
The original/canonical LAHC paper is confirmed: Burke, E.K. & Bykov, Y., "The Late Acceptance Hill-Climbing Heuristic," *European Journal of Operational Research* 258(1), 2017, pp. 70–78 (preceded by a 2012 University of Stirling technical report CSM-192, and an even earlier 2008 PATAT conference extended abstract). **No published application of LAHC specifically to 2D irregular nesting or cutting-and-packing was found** across multiple targeted searches — this appears to be a genuine gap in the literature, not just a search-coverage miss (LAHC is well-studied for TSP, exam timetabling, and knapsack/bin-packing-adjacent domains, but not for irregular/true-shape nesting).

### Cited Findings
- Canonical citation: Burke, Edmund K. & Bykov, Yuri (2017). "The late acceptance Hill-Climbing heuristic." *European Journal of Operational Research*, 258(1), 70–78. DOI: 10.1016/j.ejor.2016.07.012 — [IDEAS/RePEc citation](https://ideas.repec.org/a/eee/ejores/v258y2017i1p70-78.html); [MaRDI portal entry](https://portal.mardi4nfdi.de/wiki/Publication:1698884)
- Earlier technical-report version: University of Stirling Computing Science & Mathematics Technical Report CSM-192, June 2012, same title/authors — [TR192 PDF](https://www.cs.stir.ac.uk/~kjt/techreps/pdf/TR192.pdf)
- Earliest documented version: Burke & Bykov presented "A late acceptance strategy in hill-climbing for exam timetabling problems" as an extended abstract at the 7th PATAT conference, 2008 — [search result index citing PATAT 2008]
- The LAHC mechanism: a single-point local search that accepts a worsening move if it is no worse than the solution found a fixed number L of iterations earlier (not simply the current-best), rather than using a temperature schedule (SA) or tabu list (TS) — [Wikipedia summary, cross-checked against EJOR 2017 abstract framing](https://en.wikipedia.org/wiki/Late_acceptance_hill_climbing)
- The EJOR 2017 paper's own experiments are on Travelling Salesman Problem and Exam Timetabling benchmarks only — no cutting/packing instances — [EJOR 2017 abstract via RePEc](https://ideas.repec.org/a/eee/ejores/v258y2017i1p70-78.html)
- A hyper-heuristic study using late-acceptance as its move-acceptance criterion lists "bin packing" among problem domains hyper-heuristics have generally been applied to, but its own reported experiments are on the multidimensional knapsack problem, not nesting/packing — [search snippet, ICGEC-2014-0025 PDF reference]
- A related 2018 variant, "Diversified Late Acceptance Search," reports experiments on TSP and Quadratic Assignment Problem benchmarks — again not cutting-and-packing — [arXiv:1806.09328](https://arxiv.org/abs/1806.09328)

### Inferences
- Given LAHC's simplicity (one tunable parameter L, no cooling schedule) and its proven effectiveness on combinatorial scheduling/routing problems, its apparent absence from the nesting literature looks like an open research gap/opportunity rather than a sign it was tried and found ineffective — nothing in the literature argues against its applicability to nesting's placement-order or part-sequencing search space.

### Gaps
- No published LAHC-for-nesting or LAHC-for-cutting-and-packing paper was located despite multiple targeted search phrasings ("late acceptance hill climbing" + cutting/packing/nesting variants). This should be reported as a genuine literature gap, not a research-coverage failure — if the engineering team is considering LAHC as a metaheuristic for part-ordering in `nest-core`, they would likely be applying a known-good general metaheuristic to this problem class for probably the first time in published literature, rather than replicating prior art.

---

## State of the art for nesting parts inside the holes of other parts (hole sub-nesting)

### Takeaway
This is a recognized practical sub-problem but does **not** have a single widely-used academic name (no term like "sub-nesting" or "hole-nesting" was found established in the literature) — the closest formal academic treatment is Burke, Hellier, Kendall & Whitwell (2006), whose bottom-left-fill algorithm explicitly handles shapes with circular arcs AND holes, backfilling existing holes in the layout before extending the leading edge, and who published 10 new benchmark problems specifically involving arcs+holes. Outside academia, the open-source tools SVGNest/Deepnest implement an explicit "part-in-part" placement option (off by default due to cost) using NFP + genetic algorithm.

### Cited Findings
- Burke, Hellier, Kendall & Whitwell (2006), *Operations Research* 54(3): the algorithm "can handle shapes defined by line segments, and also handles shapes containing circular arcs and holes" — described in the abstract as itself "a significant improvement upon the state of the art." The approach (per literature-review framing, tracing back to Albano & Sapuppo 1980) "tries to back-fill holes in the existing layout before placing a shape on the leading edge of the nest," using tabu search to generate moves between candidate nest layouts. The authors also contributed 10 new benchmark problems explicitly involving both circular arcs and holes — [Burke et al. 2006 abstract/citation](https://ideas.repec.org/a/inm/oropre/v54y2006i3p587-601.html); related thesis: [Hellier PhD thesis, U. Nottingham, 2013 — "The industrial application of new irregular cutting and packing algorithms"](https://eprints.nottingham.ac.uk/52345)
- SVGNest (open-source) has a "part-in-part" feature for placing parts inside the holes of other parts; it is disabled by default because it is "resource intensive." Its core method is described as combining an orbital NFP approach with a genetic algorithm for global (part-ordering) optimization — [SVGNest docs/repo](https://github.com/bacoln/SVGnest)
- Deepnest, built on SVGNest, uses the same NFP + genetic-algorithm strategy — [Deepnest docs](https://docsearch.algolia.com/mcp/docs/repo/jack000/deepnest)
- Ordering heuristic used by SVGNest/Deepnest-style tools: start from a first-fit-decreasing part ordering; smaller parts function as "sand" filling gaps (including holes) left by larger parts already placed — [search-synthesized from SVGNest/Deepnest documentation]
- A 2D free-form bin-packing paper explicitly flags this as an open limitation of most prior approaches: "the above approaches do not allow items to contain holes; however, in practical applications, small items are sometimes required to be placed inside holes in large items" — [search snippet referencing a free-form bin packing paper; exact citation/DOI not independently recovered — flagged as a gap]
- A PhD thesis on nesting with continuous rotations describes a general two-phase strategy: holes/gaps are identified between already-placed pieces in phase one, then remaining small pieces are assigned and placed into those holes in phase two (described generically, not confirmed as that thesis's own novel contribution) — [search snippet, thesis source not fully resolved — flagged as a gap]
- No dedicated, named academic sub-field paper purely on "nesting inside holes" (as its own studied sub-problem with its own body of comparative benchmarks) was found, despite multiple search phrasings — [multiple searches, see Gaps]

### Inferences
- The practical/industrial path (SVGNest/Deepnest's NFP+GA with an explicit part-in-part toggle, and Burke et al.'s hole-backfilling tabu search) suggests the dominant technique for this sub-problem is: treat already-placed parts' holes as additional candidate "containers" within the same NFP/placement search, rather than requiring a structurally different algorithm — i.e., it is usually folded into the main placement metaheuristic as an extra candidate-position source, not solved as an independent problem.
- This matches `RapidTool-Nest`'s own `NestResult.placements[].nestedInHoleOfPartId` design (per the project's own CLAUDE.md) and its ordering invariant (sub-nested instance's placement entry must precede its host's) — the literature doesn't surface a standard name or dedicated benchmark for this, so the project's own invariant appears to be filling a genuine documentation/naming gap in the field rather than contradicting an established convention.

### Gaps
- Could not locate a canonical academic name for the "nest inside another part's hole" sub-problem — may simply not have one; this should be reported to the team as "no standard term found," not guessed at.
- Could not verify exact citation/DOI for the "2D free-form bin packing" paper that explicitly calls out the hole-limitation, nor for the "continuous rotations" thesis describing the two-phase hole-filling strategy — both came through as search-result paraphrase without a resolvable primary source; treat with lower confidence than the Burke et al. 2006 and SVGNest/Deepnest findings.
- Could not determine whether any published benchmark results specifically quantify utilization gains attributable to hole sub-nesting (e.g., "+X% density when part-in-part is enabled") — no such number was found.

---

## Survey papers summarizing the field's taxonomy (Bennell & Oliveira and others)

### Takeaway
The two standard, most-cited survey/tutorial pairs are both by Julia Bennell and José Oliveira: "The geometry of nesting problems: a tutorial" (*EJOR* 184(2), 2008) covering geometric/computational-geometry methods, and "A tutorial in irregular shape packing problems" (*Journal of the Operational Research Society* 60(S1), 2009) covering the broader problem landscape and future research challenges. Multiple more recent (post-2020) survey-type papers exist but were only found at the abstract/title level here.

### Cited Findings
- Bennell, J.A. & Oliveira, J.F. (2008). "The geometry of nesting problems: a tutorial." *European Journal of Operational Research*, 184(2), 397–415. DOI: 10.1016/j.ejor.2006.11.038. Per its own abstract framing (via secondary citation): aims to cover the core geometric methodologies currently employed by researchers in cutting and packing of irregular shapes — [citation/abstract via search](https://cs-gent.cs.kuleuven.be/vakgroepcw/sites/cs-gent.cs.kuleuven.be/files/nesting_problems_tutorialEJOR-184-2008.pdf). Confirmed section structure (from PDF bookmarks): Introduction; Problem definition (incl. "why geometry matters," "how nesting differs from other cutting/packing problems"); Pixel/raster method; Direct trigonometry and the D-function; the no-fit polygon (definition, decomposition, Minkowski sums, sliding algorithm); Phi-function; Conclusion.
- Bennell, J.A. & Oliveira, J.F. (2009). "A tutorial in irregular shape packing problems." *Journal of the Operational Research Society*, 60(S1), 93–105. DOI: 10.1057/jors.2008.169 — [researchr citation](https://researchr.org/publication/BennellO09/bibtex); [IDEAS/RePEc](https://ideas.repec.org/a/pal/jorsoc/v60y2009i1d10.1057_jors.2008.169.html). Per secondary description, this companion tutorial proposes where the authors see future challenges for researchers in the field (algorithmic and problem-landscape focus, complementing the 2008 paper's geometric focus).
- Bennell & Oliveira's terminology note (surfaced via a different search): nesting problems go by many synonyms in the literature — "irregular shape stock cutting," "irregular packing," "polygon placement," "marker making," "non-convex cutting stock," "2-D packing problems" — and their survey explicitly adopts "nesting problems" as the preferred umbrella term — [search-synthesized, sourced to Bennell & Oliveira framing]
- A separate, earlier survey specifically on metaheuristics: "A review of the application of meta-heuristic methods to 2D regular and irregular strip packing problems," *Artificial Intelligence Review*, 2001 — [search result reference; full citation/authors not independently confirmed — flagged as lower confidence]
- A 2022 review article, "Irregular packing problems: a review of mathematical models," appears in a mathematics-methods indexing site (MaRDI) and a related piece appears in *Frontiers in Mechanical Engineering* (2022) — titles/venues confirmed via search but full content not reviewed here — [MaRDI entry](https://portal.mardi4nfdi.de/wiki/Publication:2286866); [Frontiers 2022 review](https://www.frontiersin.org/articles/10.3389/fmech.2022.966691)
- A University of Bologna-hosted survey PDF ("2D-Survey-Rev2.pdf") was identified as a candidate comprehensive survey but returned HTTP 403 Forbidden on fetch attempt — could not be read; flagged as inaccessible (paywalled/access-restricted), not analyzed — [cris.unibo.it survey, inaccessible](https://cris.unibo.it/retrieve/3b6e27f0-0c69-45bd-ba4c-bcb7da43596e/2D-Survey-Rev2.pdf)

### Inferences
- The Bennell & Oliveira pair (2008 geometric tutorial + 2009 problem-landscape tutorial) functions as the field's de facto standard reference pair — nearly every other paper and tool found during this research (EJOR tutorial headings, terminology conventions, etc.) traces back to or cites this pairing, making it the single best starting point for an engineer wanting the field's shared vocabulary and method taxonomy.

### Gaps
- Could not read full body text of either Bennell & Oliveira tutorial (2008 EJOR PDF yielded only bookmarks/outline via fetch — body was undecodable compressed stream data; 2009 JORS eprint page returned HTTP 403). An engineer with institutional/library access to EJOR or JORS, or the Southampton eprints repository directly, should pull full text for the detailed geometric-method tradeoff discussion and the 2009 paper's specific "future challenges" list — neither was recoverable through the tools available in this research session.
- Could not confirm full authorship/content of the 2001 *Artificial Intelligence Review* metaheuristics survey beyond its title.
- The 2022 "Irregular packing problems: a review of mathematical models" and the *Frontiers in Mechanical Engineering* 2022 review were identified but not read in full — their specific taxonomy/claims are not reflected in this report beyond their existence and venue.
