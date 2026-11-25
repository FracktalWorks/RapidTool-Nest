# Commercial sheet-metal/CNC nesting software: algorithms and published claims (SigmaNEST, ProNest, Lantek)

Scope: current (≈2023–2025) public claims only, from vendor pages, datasheets, and vendor-published customer stories. No independent benchmarking was found for any of the three vendors — every number below is self-reported by the vendor or a vendor-published testimonial unless explicitly marked otherwise.

## What specific algorithmic terms does each vendor use publicly? (NFP / GA / SA / BLF / heuristic/AI)

### Takeaway
None of the three vendors publishes the actual algorithm family (no-fit-polygon, genetic algorithm, simulated annealing, bottom-left-fill) by name in current marketing material. All three describe their engines only at the level of branded module names ("TrueShape," "HD SuperNest," "Nesting System Optimization," "Lantek KAI") plus generic phrases like "advanced algorithms," "mathematical nesting algorithms," or "artificial intelligence." Where a real algorithmic term ("mathematical morphology," genetic/SA) appears, it is in an older (2013) article or a third-party academic collaboration announcement (Lantek+BCAM, 2019), not in current (last ~3 years) vendor copy.

### Cited Findings
- SigmaNEST (SigmaTEK/Hypertherm): "The TrueShape module offers algorithms for nesting part-by-part in the order that works best for you, as well as an advanced part fitting algorithm for superior yield." No algorithm family is named. — [SigmaTEK Features](https://www.sigmateksystems.com/features)
- SigmaNEST: "Advanced algorithms used in SigmaNEST software optimize material savings," using part rotation and mirroring; no NFP/GA/SA/BLF terminology used. — [SigmaTEK Features](https://www.sigmateksystems.com/features)
- SigmaNEST HD SuperNest is described only operationally, not algorithmically: it "continuously nests and renests parts until the yield cannot be improved within the set time interval," e.g. "if the selected time interval is 30 seconds, SigmaNEST will immediately create a nest." This is a time-boxed iterative-improvement description consistent with a heuristic/metaheuristic search, but the vendor does not use the words "genetic algorithm," "simulated annealing," or "heuristic." — [SigmaTEK Features](https://www.sigmateksystems.com/features)
- SigmaNEST separately brands a non-true-shape engine: "The HD Rectangular nesting engine offers high-efficiency nesting of rectangular parts," and "Shear Nesting... nests rectangular parts similarly to the Rectangular algorithm." — [SigmaTEK Features](https://www.sigmateksystems.com/features)
- ProNest (Hypertherm): "Automatic nesting uses one or more mathematical nesting algorithms to automatically add shapes to the nest while rotating and moving parts for the best overall fit and tightest material usage." No specific algorithm is named. — [Hypertherm nesting software](https://www.hypertherm.com/solutions/technology/cam-software/nesting-software/)
- ProNest's true-shape engine is branded "Nesting System Optimization": it evaluates "every possible combination of parts, plates, remnants, and different nesting strategies," described functionally (combinatorial search over scenarios), not by metaheuristic name. — [Hypertherm optional modules](https://www.hypertherm.com/products/software/pronest-optional-modules/)
- Lantek: "Lantek develops its own nesting algorithms and improves them regularly." "New technologies, including artificial intelligence, are applied to analyze production data and refine results." No NFP/GA/SA/BLF terminology. — [Lantek sheet metal nesting](https://www.lantek.com/uk/sheet-metal-nesting)
- Lantek KAI (current AI brand): "incorporates AI algorithms to optimize nesting with each version" and "identifies patterns of inefficiency and recommends automatic adjustments." Framed as a self-adjusting/learning layer on top of the "Lantek Nesting Engine," not as a named metaheuristic. — [Lantek sheet metal nesting](https://www.lantek.com/uk/sheet-metal-nesting)
- A 2026 trade-press piece on Lantek's V45 suite describes KAI differently — as "Lantek's new transversal digital assistant, integrated across multiple applications... meant to simplify routine tasks for technicians, improve decision-making and increase consistency" — suggesting KAI the "digital assistant" and the nesting-engine optimization are described as separate things in places, which is a minor internal inconsistency in Lantek's own messaging. — [Manufacturing Today, via search snippet](https://magazine.manufacturing-today.com/manufacturing-today-issue-247-april-2026/0260217001777417862/p194)
- Older (2013, outside the 3-year window, included only for contrast) Lantek release used an explicitly named technology: "The new system, based on artificial intelligence 'ThinkingMetal' technology, incorporates algorithms and mathematical morphology strategies which enable sheets to be optimized." This is the one instance found anywhere in Lantek's public communications of a specific mathematical technique ("mathematical morphology") being named — and it is over a decade old, so should not be assumed to describe current Lantek Expert/iQuoting nesting. — [The Fabricator, 2013](https://www.thefabricator.com/thefabricator/news/cadcamsoftware/cadcam-software-based-on-artificial-intelligence)
- 2019 Lantek/BCAM (Basque Center for Applied Mathematics) collaboration announcement: the goal was "the development of an advanced algorithm that achieves the optimization of 2D nesting from the different possible approaches" — again no GA/SA/NFP/BLF terminology; this is a research partnership announcement, not a shipped-feature claim, and no later article confirms what resulted from it or whether it reached a shipped product. — [The Fabricator](https://www.thefabricator.com/thefabricator/news/cadcamsoftware/lantek-and-bcam-collaborate-on-part-nesting-calculation-for-sheet-metal-cutting) *(fetch of full article returned HTTP 403; quote is from search-result snippet only — treat as lower-confidence)*
- Generic nesting-reference material (not vendor-specific) independently confirms the "true-shape vs. block/rectangular nesting" distinction all three vendors use: "In block nesting an imaginary rectangle is drawn around the shape," advising buyers to "verify that the software in question actually performs true profile nesting and not just block nesting (rectangular)." — [GlobalSpec nesting software overview](https://www.globalspec.com/learnmore/industrial_engineering_software/engineering_scientific_software/nesting_software)

### Inferences
- All three vendors treat their core placement algorithm as proprietary IP and deliberately avoid naming the underlying technique (NFP, GA, SA, BLF) in public marketing — the specificity stops at a branded module name. This is consistent across all three, suggesting an industry-wide practice rather than a gap in search coverage.
- SigmaNEST's HD SuperNest "time interval" framing (keep improving the nest until a time budget expires) is the clearest behavioral fingerprint of a metaheuristic (iterative improvement under a time/quality tradeoff) among the three, even though the vendor never names it as such.
- "AI" as used by Lantek (KAI) and SigmaNEST's laser-cutting third-party description ("learning agents trained on thousands of historical nests" — low-confidence, unreliable source) likely refers to a learned heuristic/parameter-tuning layer on top of a conventional geometric nesting engine, not a from-scratch AI-driven placement method — but this is inference, not a sourced vendor claim.

### Gaps
- No vendor documentation (white paper, technical manual, patent) was found that names NFP, genetic algorithm, simulated annealing, or bottom-left-fill explicitly for SigmaNEST, ProNest, or Lantek's current products. Vendor technical/engineering documentation (not public marketing pages) or a direct vendor technical contact would be needed to confirm the actual underlying method.
- Could not confirm what became of the 2019 Lantek/BCAM algorithm research collaboration — whether it shipped into Lantek Expert/iQuoting, and under what name.
- Could not fetch https://www.thefabricator.com/thefabricator/news/cadcamsoftware/lantek-and-bcam-collaborate-on-part-nesting-calculation-for-sheet-metal-cutting directly (403 Forbidden); quote is from the search snippet only.

---

## Do they publish concrete material-utilization/yield percentages or before/after case studies?

### Takeaway
Yes, all three vendors publish numbers, but they are overwhelmingly self-reported, vendor-published customer-story figures rather than independently audited benchmarks, and the metrics are inconsistent in kind (utilization %, scrap %, cost %, waste %, sheet count) across cases, which makes cross-vendor comparison unreliable.

### Cited Findings
**SigmaNEST:**
- "Most customers save more than 4% on material when switching to SigmaNEST." / "Smart nesting saves 4% average on new and remnant use." — [SigmaTEK Features](https://www.sigmateksystems.com/features)
- Customer story (BST): "Material utilization ratio was improved by 3%." — [SigmaNEST customer stories listing, via search](https://sigmanest.com/en/customer-stories/bst)
- Customer story (Otis): skeleton/scrap waste projection "had been 19.2%," and "after adopting SigmaNEST, scrap slashed to 13%"; stated internal goal was "to exceed 95% utilization facility-wide" (not confirmed as achieved in the material retrieved). — [SigmaNEST customer stories, via search](https://www.sigmanest.com/en/customer-stories/otis)
- Customer story (Metal Bernard): "a 50% reduction in material waste" plus "100% material traceability" after automated remnant management. — [SigmaNEST customer stories, via search](https://www.sigmanest.com/en/customer-stories/metal-bernard)
- Customer story (Prodrive): material usage on a test job dropped "from 6 sheets to 4"; initial waste rate "around 40%" is mentioned with no stated post-implementation waste %. — [SigmaNEST customer stories, via search](https://www.sigmanest.com/en/customer-stories/prodrive)
- Customer story (Veriform): "costs fell 15%," framed as a cost reduction rather than a utilization percentage. — [SigmaNEST customer stories, via search](https://www.sigmanest.com/en/customer-stories/veriform)
- Customer story (Service Steel): "saving 15% to 20% on material costs." — [SigmaNEST customer stories, via search](https://www.sigmanest.com/en/customer-stories/service-steel)
- Customer story (Liebovich Steel & Aluminum): "a 30%–40% increase in production without adding personnel or machinery" (a throughput claim, not a material-utilization %). — [SigmaNEST customer stories, via search](https://www.sigmanest.com/en/customer-stories/liebovich-steel-aluminum-company)

**ProNest:**
- Generic industry baseline (not ProNest-specific, stated on Hypertherm's own ProNest marketing page): "a typical industry nest may result in 70% material utilization with 30% scrap," framed as the problem ProNest solves rather than ProNest's own achieved number. — [Hypertherm nesting software](https://www.hypertherm.com/solutions/technology/cam-software/nesting-software/)
- No ProNest-specific utilization percentage (e.g., "ProNest achieves X% utilization") was found in current vendor material; the case studies found (Craig Manufacturing, Olympic Steel, Mitchell Mill) report production-time and cutting-time ratios, not material-utilization percentages (see speed section below).

**Lantek:**
- "Lantek Expert can achieve material savings of up to 20 percent." — [Lantek Reduce Scrap](https://www.lantek.com/us/reduce-scrap)
- "Lantek Nesting Engine improves material performance by up to 10–15% compared to manual [nesting]." — [Lantek sheet metal nesting](https://www.lantek.com/uk/sheet-metal-nesting)
- Customer-attributed figure (dated September 2020 per the page): "8.2% Gain in raw material utilization," alongside a separate "30% inventory reduction" figure. — [Lantek Reduce Scrap](https://www.lantek.com/ae/reduce-scrap)

### Inferences
- The spread of self-reported figures (3% to 20%+ "utilization"/"savings" claims) across and even within each vendor's own case studies suggests these are case-by-case outcomes (dependent on prior baseline, part mix, and how "savings" is defined — cost vs. material vs. scrap vs. sheet count) rather than a reproducible, standardized benchmark any vendor is claiming as universal.
- Hypertherm/ProNest's choice to cite only a generic "70% utilization / 30% scrap" industry baseline, without a matching "ProNest achieves X%" counter-figure in the material found, is notable — it may mean ProNest's own marketing leans on time-saved/productivity-ratio claims (see next section) rather than utilization-percentage claims, unlike SigmaNEST and Lantek which both publish utilization/waste percentages directly.

### Gaps
- No like-for-like, independently verified benchmark comparing utilization % across SigmaNEST, ProNest, and Lantek on the same part set was found; none appears to exist publicly.
- Could not find a ProNest-specific (as opposed to generic industry) material-utilization percentage claim in current Hypertherm marketing material.

---

## Do they publish nesting-speed or solver-runtime claims (e.g., "nests in under X seconds for Y parts")?

### Takeaway
None of the three vendors publishes a runtime-vs-part-count curve (e.g., "nests N parts in T seconds"). All speed claims found are either (a) a configurable time-budget mechanism (SigmaNEST), or (b) downstream productivity/time-savings ratios from customer case studies (ProNest), not raw solver-runtime benchmarks.

### Cited Findings
- SigmaNEST HD SuperNest uses a user-set time budget, not a fixed runtime claim: "if the selected time interval is 30 seconds, SigmaNEST will immediately create a nest," continuing to renest "until the yield cannot be improved within the set time interval." — [SigmaTEK Features](https://www.sigmateksystems.com/features)
- ProNest/Hypertherm frames automatic nesting as a time-savings ratio, not a solver-runtime spec: "reduce programming time from minutes to seconds." — [Hypertherm nesting software](https://www.hypertherm.com/solutions/technology/cam-software/nesting-software/)
- ProNest customer story (Craig Manufacturing): "19 hours of cutting for each hour spent nesting, a 19X productivity boost" — a cutting-to-nesting time ratio, not nesting solver runtime. — [Hypertherm Craig Manufacturing case study](https://www.hypertherm.com/resources/more-resources/customer-stories/craig-manufacturing/)
- ProNest LT customer story (Mitchell Mill): "nesting time was cut by over nine minutes, a 74% reduction," and the shop "could finish a job from drawing to finished program in just three minutes." Note this is ProNest LT (the lighter tier), not full ProNest. — [Hypertherm Mitchell Mill case study](https://www.hypertherm.com/resources/more-resources/customer-stories/lean-with-pronest-lt/)
- ProNest customer story (Olympic Steel): "saves over one hour of production per laser per day," with "production time by 40%" cited in the page title — again a workflow/throughput claim, not a solver-runtime number. — [Hypertherm Olympic Steel case study](https://www.hypertherm.com/resources/more-resources/customer-stories/olympic-steel/)
- Hypertherm explicitly frames nesting speed and material yield as a user-controlled tradeoff rather than claiming both simultaneously: "users choose a nesting strategy to control the balance between nesting speed and material utilization." — [Hypertherm nesting software](https://www.hypertherm.com/solutions/technology/cam-software/nesting-software/)
- No Lantek speed/runtime claim was found; the only Lantek throughput number found concerns the iQuoting quoting workflow, not the nesting solver: a customer (A13 Engineering) reported quoting time dropping from "over 20 minutes using spreadsheets" to "about 5 minutes with iQuoting" — this is quote-turnaround time, not nest-solve time. — [Machinery Market, A13 Engineering](https://www.machinery-market.co.uk/news/37559/Lantek-is-proving-indispensable-at-A13-Engineering)

### Inferences
- The absence of any "X parts in Y seconds" claim from all three vendors, despite extensive marketing material being available for each, strongly suggests this specific type of claim is not part of any of the three vendors' current public messaging — the gap is unlikely to be a search-coverage artifact.
- SigmaNEST's time-interval mechanism is the closest any vendor comes to a "runtime" claim, but it is a user-configurable stopping condition, not a performance guarantee.

### Gaps
- No vendor publishes a solver-runtime-vs-part-count benchmark. This appears to be a genuine absence in public claims across the category, not a sourcing gap — none of ~10 search queries across the three vendors surfaced one.

---

## Do they offer a separate guillotine-cut/rectangular-only mode distinct from true-shape nesting, and how do they describe when each applies?

### Takeaway
SigmaNEST clearly documents a separate rectangular/shear nesting engine alongside its true-shape (TrueShape) engine, aimed at straight-line/shear-cut production. ProNest draws the same conceptual distinction (true-shape vs. "rectangular nesting... which places an imaginary rectangular border around each part") but without a named separate product mode in the material found. Lantek has a dedicated hardware-tied product (Expert Quattro) "optimized for nesting rectangular parts" for shear machines, implying the same split, though no page explicitly uses the word "guillotine."

### Cited Findings
- SigmaNEST: "The HD Rectangular nesting engine offers high-efficiency nesting of rectangular parts." Separately, "Shear Nesting... nests rectangular parts similarly to the Rectangular algorithm" — both distinct from "TrueShape," which handles irregular/true-shape parts. The term "guillotine" itself was not found on SigmaNEST's own pages. — [SigmaTEK Features](https://www.sigmateksystems.com/features)
- ProNest: Hypertherm's page contrasts true-shape nesting ("recognize the actual part geometry and interlock parts together") against "rectangular nesting which places an imaginary rectangular border around each part before nesting and may leave valuable material on the table" — explicitly describing rectangular nesting as the lower-yield fallback mode. The word "guillotine" was not found on Hypertherm/ProNest pages searched. — [Hypertherm nesting software](https://www.hypertherm.com/solutions/technology/cam-software/nesting-software/)
- Lantek: "Lantek Expert Quattro" is described as "a software system designed for shear machines and optimized for nesting rectangular parts" — a separate product/mode tied to shear (guillotine-type) cutting hardware, distinct from Lantek Expert's general true-shape nesting for laser/plasma/waterjet. The literal word "guillotine" was not found in current Lantek material searched. — [Lantek Expert Quattro](https://www.lantek.com/us/lantek-expert-quattro)
- Generic industry framing (not vendor-specific) confirms when each mode is used: true-shape/"profile nesting" is for irregular parts to maximize yield; "block nesting (rectangular)" draws a bounding rectangle and is implied to be used for simpler/faster layouts or shear/guillotine-cut equipment, at a yield cost. — [GlobalSpec nesting software overview](https://www.globalspec.com/learnmore/industrial_engineering_software/engineering_scientific_software/nesting_software)

### Inferences
- The term "guillotine" appears to be industry/academic vocabulary (and used by at least one adjacent vendor, T-FLEX Nesting, and Biesse's wood-nesting line) rather than the term SigmaNEST, ProNest, or Lantek use for themselves — all three instead say "rectangular" and tie the rectangular mode to shear/punch hardware rather than to a cutting-pattern label.
- All three vendors position the rectangular/shear mode as a hardware-driven necessity (shearing machines can only make straight through-cuts) rather than a speed/yield optimization choice for laser/plasma/waterjet, where true-shape is presented as strictly better when geometry allows it.

### Gaps
- No vendor page using the literal word "guillotine" was found for SigmaNEST, ProNest, or Lantek; this may be a genuine terminology gap (industry/academic term not adopted in these vendors' marketing) rather than a missing mode.

---

## Do they mention common-line-cutting/shared-edge cutting as a feature?

### Takeaway
SigmaNEST and ProNest both explicitly and repeatedly advertise common-line cutting as a named feature with clear mechanics and benefits described. Lantek's current marketing pages do not mention common-line cutting by name in the material found, despite it being a standard feature in this product category.

### Cited Findings
- SigmaNEST: "Automates common line profile cutting for select surfaces to minimize cutting time and material use." Also: "Common line cutting, bridge cutting, and chain cutting reduce cut distance." — [SigmaTEK Features](https://www.sigmateksystems.com/features)
- SigmaNEST is marketed with common-line cutting across multiple machine types — e.g. the router and knife product pages list "common-line nesting/cutting for material yield," and on laser machines it is grouped with "chain, bridge, and common-line cutting for production speed and material usage." — [SigmaNEST router](https://www.sigmanest.com/en/supported-machine-types/router), [SigmaNEST laser](https://www.sigmanest.com/en/supported-machine-types/laser)
- SigmaNEST's version-23 ("SigmaSuite") release notes mention ongoing investment specifically in "improvements to Common Line nesting" for HD TrueShape/HD Advanced TrueShape users, alongside stack nesting and multitorch nesting. — [The Fabricator, SigmaSuite v23](https://www.thefabricator.com/thefabricator/product/cadcamsoftware/sigmasuite-version-23-from-sigmanest-redefines-nesting-strategies)
- ProNest: "Common line cutting refers to any time that you have two parts sharing the same edge," and Hypertherm states it "reduces pierces and cutting distance" and "also reduces scrap." — [Hypertherm nesting software](https://www.hypertherm.com/solutions/technology/cam-software/nesting-software/)
- Lantek: no mention of common-line or shared-edge cutting was found on the Lantek pages fetched (sheet-metal-nesting, reduce-scrap, Expert Quattro, the "smart nesting" blog post) in this research pass.

### Inferences
- Common-line cutting is treated by both SigmaNEST and ProNest as a mainstream, named, long-standing feature (not new/AI-branded), consistent with general trade-press background found earlier in this research (shared cut lines raise yield and cut pierce count, with a tradeoff of possible edge angularity on one side of the shared cut).
- Lantek's silence on the term in the pages found is more likely a gap in the specific pages searched than an actual product gap, given common-line/shared-edge cutting is near-universal in this software category — this should be treated as unconfirmed rather than "Lantek lacks the feature."

### Gaps
- Could not confirm whether Lantek offers common-line/shared-edge cutting; the pages searched did not mention it either way. A search of Lantek's own help documentation or a feature-comparison trade article would be needed to resolve this.

---

## Any mention of GPU acceleration, cloud compute, or multi-core/multi-processing for the nesting solve itself?

### Takeaway
No vendor publicly claims GPU acceleration, multi-core parallelism, or cloud-based compute for the nesting *solve* itself. Lantek's iQuoting is cloud-hosted, but as a quoting/SaaS delivery mechanism, not as a claim about distributed or accelerated nesting computation; SigmaNEST's "multi-head" language refers to cutting-machine hardware, not compute parallelism.

### Cited Findings
- No GPU claim was found for SigmaNEST, ProNest, or Lantek in any vendor page fetched or searched.
- SigmaNEST's "multi-head" and "high-volume" language describes support for multi-head cutting machines (a hardware/machine-tooling concept), not multi-core/parallel nesting computation — conflating the two would be a misreading. — [search synthesis of SigmaNEST product pages]
- Lantek iQuoting is described as a "cloud SaaS quoting tool" that "can run cloud nesting simulations using machine configurations and cutting parameters" — this confirms cloud *delivery* of the nesting-simulation feature inside a quoting product, but no claim of distributed/parallel compute, speed benefit, or scale benefit from being cloud-hosted was found. — [Lantek iQuoting](https://lantek.com/us/iquoting)
- One third-party, non-vendor comparison site (lower reliability — not an official vendor source) states advanced nesting software "requires modern workstations (16GB+ RAM, dedicated GPU)" — this is a hardware recommendation from an unverified third party, not a vendor claim that the nesting algorithm itself is GPU-accelerated, and should not be cited as a vendor claim. — [laser-spec-hub.vercel.app, unverified third-party site]

### Inferences
- The complete absence of GPU/multi-core/cloud-compute claims for the nesting solve across all three vendors, despite each vendor publishing extensively on performance/efficiency elsewhere, suggests their nesting engines are currently marketed as single-threaded/CPU-bound desktop computations (at least in public messaging) — cloud, where it appears at all (Lantek iQuoting), is positioned as a deployment/access model (SaaS quoting) rather than a compute-scaling story for the solver.

### Gaps
- No primary-source confirmation either way on whether any of the three actually uses multi-core parallelism internally (it would be unusual for a modern desktop application not to use some multi-threading, but none of the three chooses to market it as a performance differentiator for the nesting solve specifically).
- Could not verify the unreliable third-party "dedicated GPU" hardware-requirement claim against any vendor's own system-requirements documentation.

---

## Overall sourcing caveats

- All vendor-published customer-story/case-study figures (BST, Otis, Metal Bernard, Prodrive, Veriform, Service Steel, Liebovich, Craig Manufacturing, Mitchell Mill, Olympic Steel, A13 Engineering) are self-selected success stories published by the vendor itself. None was corroborated by an independent trade-press investigation or third-party audit in this research pass.
- The Lantek/BCAM academic-collaboration quote and the laser-spec-hub.vercel.app citations are lower-confidence (search-snippet-only, or an unverified third-party aggregator site, respectively) and are flagged inline above.
- Two fetch attempts failed with HTTP 403 (thefabricator.com full article pages) and were covered only via search-result snippets — flagged inline.
- The SigmaNEST domain sigmanest.com 308-redirects to sigmateksystems.com; sources cited as "SigmaTEK Features" reflect the live, current redirected page.
