export type SuggestedExample = {
	label: string;
	question: string;
	/** Capture FINRA canvas + treat as node-graph question when clicked. */
	useCanvas?: boolean;
	/** Prefer this knowledge project name when the chip is clicked. */
	projectName?: string;
};

export type SuggestedExampleGroups = {
	bryan: SuggestedExample[];
	seismic: SuggestedExample[];
	tornado: SuggestedExample[];
	researchDrive: SuggestedExample[];
};

const SEISMIC_PROJECT_NAME = 'OK TX Seismic';
const TORNADO_PROJECT_NAME = 'OK TX Tornadoes';
const RESEARCH_DRIVE_PROJECT_NAME = 'Research Drive';

/**
 * Suggested research chips: Bryan OKCR knowledge (2016→current), charts, and
 * FINRA/SEC canvas ↔ deed / unclaimed-name pattern crosswalks.
 */
const BRYAN_EXAMPLES: SuggestedExample[] = [
	{
		label: 'CRD ↔ deed / unclaimed names',
		useCanvas: true,
		question:
			'Cross-check FINRA/SEC CRD names against Bryan County deed parties and unclaimed-property-style name patterns. Steps: (1) Call search_finra_sidecar for distinctive person/firm names (and variants) to resolve Name :: CRD# from the full prod flat-file index — not only the on-screen canvas. If a canvas snapshot is attached, you may also call inspect_canvas_graph for on-graph context. (2) For each CRD hit, call search_knowledge for grantor/grantee matches on WD, QCD, MTG, REL MTG, and similar deeds. (3) Also search unclaimed / treasurer / escheat / abandoned wording. (4) Report a table: CRD name, CRD#, Bryan instrument + type + recorded + grantor/grantee, match strength. Use caution tiers: observation / worth a closer look / stronger indicators. Do not call anyone a shell, nominee, or fraud unless multiple concrete indicators appear. Say when sidecar or knowledge is empty. Do not invent CRDs or filings.',
	},
	{
		label: 'Latest filings (full fields)',
		question:
			'Using the Bryan County knowledge store (filings roughly 2016 through current), list the 8 most recent Bryan County filings by recorded date. For each, show full details: instrument, type, county, recorded date, instrument date, grantor, grantee, book, pages, legal description, filing fees, mortgage amount, consideration, image count, record id, and detail URL.',
	},
	{
		label: 'MTG vs WD volume (chart)',
		question:
			'Compare Bryan County mortgage (MTG) vs warranty deed (WD) filing volume over time. Call chart_filings twice (or with filters) for kind=volume period=month docType=MTG and docType=WD, embed the chart image(s), and explain months where the two series diverge.',
	},
	{
		label: 'Mortgages to Vision Bank',
		question:
			'Using the Bryan County knowledge store, find MTG (mortgage) filings where the grantee is VISION BANK. For each match, show full filing details: instrument, type, recorded date, grantor, grantee, book, pages, legal description, images, and detail URL.',
	},
	{
		label: 'Recent warranty deeds (WD)',
		question:
			'Using the Bryan County knowledge store, find recent WD (warranty deed) filings. For each, show: instrument, type, recorded date, grantor, grantee, book, pages, legal description, consideration, images, and detail URL.',
	},
	{
		label: 'Search a grantor name',
		question:
			'Using the Bryan County knowledge store, search filings involving grantor WESTSIDE BAPTIST CHURCH (or close variants). For each hit, show complete filing details: instrument, type, recorded, grantor, grantee, book, pages, legal, images, and detail URL.',
	},
	{
		label: 'Possible fraud / nominee patterns',
		question:
			'Using the Bryan County knowledge store, hunt for possible fraud or concealment patterns on WD, QCD, and MTG filings (stay on those types unless you explicitly note extras). Look for: numbered or address-mill LLCs; “as trustee” with no named trust; same grantor=grantee loops; rapid flip chains; generic holding names that repeat across unrelated tracts. For each hit give instrument, type, recorded date, grantor, grantee, detail URL, and how often the name repeats. Structure the answer as (1) observations with counts, (2) worth a closer look, (3) stronger indicators only if multiple concrete signals appear. Do NOT hard-label parties as shells, nominees, or fraudulent from an LLC name alone, oil & gas lessees, restaurants, or high-volume UCC lenders. Prefer “insufficient to conclude” when evidence is thin.',
	},
	{
		label: 'Doc-type mix + examples',
		question:
			'Using the Bryan County knowledge store, summarize which document types are present (MTG, WD, REL MTG, UCC, QCD, etc.) now that 2016→current is backfilled. Call chart_filings with kind=by_type, embed the image, and give 3 example filings with full details each.',
	},
	{
		label: 'Chart: filings by month',
		question:
			'Create a chart of Bryan County filing volume by month across the full stored history. Call chart_filings with kind=volume and period=month, embed the image, and briefly summarize the busiest months.',
	},
	{
		label: 'Chart: filings by type',
		question:
			'Create a chart breaking down Bryan County filings by document type. Call chart_filings with kind=by_type, embed the image, and list the top types with counts.',
	},
];

/**
 * USGS ComCat seismic chips (Oklahoma + Texas, M≥2.5 since 2016).
 * Prefer the "OK TX Seismic" knowledge project with Auto-retrieve on.
 */
const SEISMIC_EXAMPLES: SuggestedExample[] = [
	{
		label: 'OK seismic overview since 2016',
		projectName: SEISMIC_PROJECT_NAME,
		question:
			'Using the OK TX Seismic knowledge store (USGS ComCat M≥2.5 since 2016), summarize Oklahoma earthquake activity: total events if stated, strongest years, max magnitudes, and notable M≥4 events. Cite digest titles/months. Do not invent counts.',
	},
	{
		label: 'TX seismic overview since 2016',
		projectName: SEISMIC_PROJECT_NAME,
		question:
			'Using the OK TX Seismic knowledge store (USGS ComCat M≥2.5 since 2016), summarize Texas earthquake activity: yearly pattern, max magnitudes, and notable M≥4 events with place and USGS links when present. Do not invent counts.',
	},
	{
		label: 'Strongest OK/TX quakes',
		projectName: SEISMIC_PROJECT_NAME,
		question:
			'From the OK TX Seismic knowledge store, list the strongest Oklahoma and Texas earthquakes since 2016 (prefer M≥4). For each: time, magnitude, place, depth if present, and USGS event URL.',
	},
	{
		label: 'Compare OK vs TX by year',
		projectName: SEISMIC_PROJECT_NAME,
		question:
			'Using OK TX Seismic yearly summaries in the knowledge store, compare Oklahoma vs Texas earthquake counts and max magnitudes by year since 2016. Make a compact year table from the stored digests only.',
	},
	{
		label: 'Search a place (e.g. Waynoka)',
		projectName: SEISMIC_PROJECT_NAME,
		question:
			'Using the OK TX Seismic knowledge store, search for earthquakes near Waynoka, Oklahoma (and close place-name variants). List time, magnitude, place, depth, and USGS URL for each hit.',
	},
];

/**
 * NOAA SPC + NCEI tornado chips (Oklahoma + Texas since 2016).
 * Prefer the "OK TX Tornadoes" knowledge project with Auto-retrieve on.
 */
const TORNADO_EXAMPLES: SuggestedExample[] = [
	{
		label: 'OK tornadoes since 2016',
		projectName: TORNADO_PROJECT_NAME,
		question:
			'Using the OK TX Tornadoes knowledge store (NOAA SPC actual tracks + NCEI narratives since 2016), summarize Oklahoma tornado activity: yearly counts if present, EF breakdown, fatalities/injuries, and notable EF2+ or fatal events. Cite digest titles. Do not invent counts.',
	},
	{
		label: 'TX tornadoes since 2016',
		projectName: TORNADO_PROJECT_NAME,
		question:
			'Using the OK TX Tornadoes knowledge store (NOAA SPC + NCEI since 2016), summarize Texas tornado activity: yearly pattern, EF ratings, fatalities, and strongest events with county/date when present. Do not invent counts.',
	},
	{
		label: 'EF2+ / fatal tornadoes',
		projectName: TORNADO_PROJECT_NAME,
		question:
			'From the OK TX Tornadoes knowledge store, list notable Oklahoma and Texas tornadoes that were EF2+ or caused fatalities since 2016. For each: date, state, EF rating, path/length if present, fatalities/injuries, and any NCEI narrative snippets.',
	},
	{
		label: 'Compare OK vs TX tornado years',
		projectName: TORNADO_PROJECT_NAME,
		question:
			'Using OK TX Tornadoes SPC yearly summaries, compare Oklahoma vs Texas tornado counts and fatalities by year since 2016. Make a compact year table from the stored digests only.',
	},
	{
		label: 'Search a county (e.g. Murray OK)',
		projectName: TORNADO_PROJECT_NAME,
		question:
			'Using the OK TX Tornadoes knowledge store, search for tornadoes in Murray County, Oklahoma (and close variants). Prefer NCEI narrative digests for county context and SPC digests for track/EF details.',
	},
];

/**
 * Research Drive OCR / family-record chips (local staging under .data/research-drive/).
 * Prefer the "Research Drive" knowledge project with Auto-retrieve on.
 */
const RESEARCH_DRIVE_EXAMPLES: SuggestedExample[] = [
	{
		label: 'Ella Macek · Fort Bend marriage',
		projectName: RESEARCH_DRIVE_PROJECT_NAME,
		question:
			'Using the Research Drive knowledge store, provide information on Ella Macek associated with marriage in Fort Bend. Prefer OCR digests for IMG_1628 / IMG_1629 (Arthur Timothy King folder) and any Ella Olga Hejl Macek biography notes. Say whether she is a party to a marriage or an official on the license. Cite book/page, dates, and parties from the hits only.',
	},
	{
		label: 'King–Park license: clerk or spouse?',
		projectName: RESEARCH_DRIVE_PROJECT_NAME,
		question:
			'On the Arthur Timothy King and Kui-Suk Park Fort Bend marriage license (Research Drive OCR), was Ella Macek a spouse or the county clerk/deputy? Cite the local OCR evidence (IMG_1628, IMG_1629) with book/page and issue date.',
	},
	{
		label: 'King–Park book / page / issue date',
		projectName: RESEARCH_DRIVE_PROJECT_NAME,
		question:
			'From Research Drive OCR of the King–Park Fort Bend marriage records, what book and page number recorded the marriage, and what date was the license issued in Richmond? Name the clerk who signed.',
	},
	{
		label: 'Ella Olga Hejl · 1940 marriage',
		projectName: RESEARCH_DRIVE_PROJECT_NAME,
		question:
			'When and where did Ella Olga Hejl marry Charles Wesley Macek? How does that relate to Fort Bend County? Use the Research Drive biography note and OCR; distinguish her own marriage from licenses she signed as clerk.',
	},
	{
		label: 'Ella Macek · Fort Bend life beyond clerk',
		projectName: RESEARCH_DRIVE_PROJECT_NAME,
		question:
			'Besides signing Fort Bend marriage licenses as county clerk/deputy, what Fort Bend work or residence is Ella Olga Macek associated with in the Research Drive knowledge store? Summarize birth, marriage, library/bookmobile work, Rosenberg/Needville residence, and death when present.',
	},
	{
		label: 'Ella Macek · clerk vs own marriage summary',
		projectName: RESEARCH_DRIVE_PROJECT_NAME,
		question:
			'Summarize Ella Macek in a short table: (1) clerk/deputy role on the 1974 King–Park Fort Bend license, (2) her own 1940 marriage to Charles Wesley Macek, (3) later Fort Bend life. Cite Research Drive OCR and biography notes only; do not invent details.',
	},
];

export const suggestedExamples: SuggestedExampleGroups = {
	bryan: BRYAN_EXAMPLES,
	seismic: SEISMIC_EXAMPLES,
	tornado: TORNADO_EXAMPLES,
	researchDrive: RESEARCH_DRIVE_EXAMPLES,
};
