#!/usr/bin/env node
/**
 * Create and update family profiles from Ollama OCR digests under
 * `.data/research-drive/ocr/digests/Family/deaths/`.
 *
 * Usage:
 *   node scripts/import-family-deaths-ocr.mjs --dry-run
 *   node scripts/import-family-deaths-ocr.mjs
 */
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DRY = process.argv.includes('--dry-run');

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.startsWith('@/')) {
			const rel = specifier.slice(2);
			const candidates = [
				path.join(ROOT, 'src', `${rel}.ts`),
				path.join(ROOT, 'src', rel, 'index.ts'),
				path.join(ROOT, 'src', `${rel}.tsx`),
				path.join(ROOT, 'src', rel),
			];
			for (const c of candidates) {
				if (fs.existsSync(c) && fs.statSync(c).isFile()) {
					return { url: pathToFileURL(c).href, shortCircuit: true };
				}
			}
		}
		return nextResolve(specifier, context);
	},
});

const { withProfilesTransaction } = await import('../src/lib/research/profiles/db.ts');
const {
	upsertProfile,
	updateProfileFields,
	getProfile,
	addAlias,
	addLocation,
	upsertProfileLink,
	upsertTimelineEntry,
	upsertSourceRecord,
	touchProfilesForUserAction,
} = await import('../src/lib/research/profiles/store.ts');

const CORPUS = 'family-deaths-ocr-2026-11-28';
const NOW = new Date().toISOString();
const KINSHIP_NOTE =
	'Timothy Duane Adams is adoptive son of Bennie C. Adams & Connie Gale Adams; describe as adoptive son/grandson/great-grandson/nephew/great-nephew — never as son-in-law or other in-law.';

const d = (file) => `.data/research-drive/ocr/digests/Family/deaths/${file}.md`;
const srcPath = (file) => `Family/deaths/${file}`;

/**
 * Unified profile definitions.
 * - `existingSlug`: updates an existing profile in place (preserving curated text unless `replaceSummary: true`)
 * - `slugTail`: creates/upserts `person:<slugTail>` with `skipDuplicateCheck: true` so distinct family members aren't collided with unrelated FINRA/SEC profiles
 */
const PROFILES = [
	// =========================================================================
	// A. EXISTING CORE FAMILY PROFILES TO UPDATE / ENRICH
	// =========================================================================
	{
		existingSlug: 'person:bennie-m-adams',
		renameTo: 'Bennie McCurtain Adams',
		startDate: '1922-01-25',
		endDate: '2006-07-05',
		gender: 'male',
		familyRelationToUser: 'grandfather',
		replaceSummary: true,
		summary:
			'**Bennie McCurtain ("Bennie M.") Adams** (printed `Bennie McCurtian Adams` on funeral folder), born **25 January 1922** in Albany, Oklahoma, to **Grover Cleveland Adams** and **Aurilla Loretta (Garland) Adams**; died **5 July 2006** in Albany, Oklahoma (age 84). Funeral **8 July 2006** at Coffey–Murray Chapel, Durant, Oklahoma (Rev. Jackie Robinson, Rev. George Toma); burial Highland Cemetery, Durant.\n\n' +
			'**Military service:** World War II veteran, U.S. Army National Guard 45th Division, 180th Infantry, Tech. Sgt.; served in Sicily (wounded), France, and Italy. Awarded the **Purple Heart**, **Silver Star**, American Defense Service Ribbon, Good Conduct Medal, EAME Service Ribbon, and Distinguished Unit Badge.\n\n' +
			'**Family:** Married **(1) Rufene McGee** on **17 May 1947** in Albany, Oklahoma (she died **27 April 1989**); children **Bennie Clinton ("Bennie C.") Adams**, **Laurie Janet (Adams) Henderson**, and **Kim (Adams) Robinson**. Married **(2) Eza Maye ("Ezza") Cowger** in **October 1991** in Hugo, Oklahoma (she died **19 December 2004**). Siblings: **Grover A. ("G.A.") Adams**, **Lucretia Loretta Adams (Burkhead / Dry)**, **Noweta Skinner**, and **Nora Katherine Brown**.\n\n' +
			'**User relation:** **Adoptive paternal grandfather** of **Timothy Duane Adams** (obituary explicitly names grandson `Tim Adams of Dallas, Texas`, son `Bennie C. Adams and wife Connie of Albany, Oklahoma`). Distinct from his son Bennie Clinton Adams.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3511.JPG`, `IMG_3512.JPG` (Bennie M. Adams funeral folder); `IMG_3431.JPG` (Laura E. McGee); `IMG_3487.JPG` (Laurie Henderson); `IMG_3502.JPG` (Gary Robinson).',
		aliases: ['Bennie M. Adams', 'Bennie McCurtian Adams', 'Bennie Adams', 'Benny Adams'],
		digests: [d('IMG_3511.JPG'), d('IMG_3512.JPG'), d('IMG_3431.JPG'), d('IMG_3487.JPG'), d('IMG_3502.JPG')],
		sources: [srcPath('IMG_3511.JPG'), srcPath('IMG_3512.JPG')],
		locations: [
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Hugo, OK', city: 'Hugo', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1922-01-25', title: 'Born in Albany, Oklahoma', summary: 'Born to Grover Cleveland Adams and Aurilla Loretta (Garland) Adams in Albany, OK. Source: Family/deaths/IMG_3512.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1943', precision: 'year', title: 'WWII Service — 45th Infantry Division, 180th Infantry', summary: 'Served as Tech. Sgt. in Sicily (wounded; Purple Heart), France, and Italy; also awarded Silver Star and Distinguished Unit Badge. Source: Family/deaths/IMG_3512.JPG.', angle: 'defense_dod' },
			{ date: '1947-05-17', title: 'Married Rufene McGee', summary: 'Married Rufene McGee in Albany, Oklahoma. Source: Family/deaths/IMG_3512.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1991-10', precision: 'month', title: 'Married Eza Maye Cowger', summary: 'Married second wife Eza Maye ("Ezza") Cowger in Hugo, Oklahoma. Source: Family/deaths/IMG_3512.JPG.', geoLabel: 'Hugo, OK' },
			{ date: '2006-07-05', title: 'Died in Albany, Oklahoma', summary: 'Passed away at age 84 in Albany, OK; funeral 8 July 2006 at Coffey-Murray Chapel, Durant; interment Highland Cemetery, Durant, OK. Source: Family/deaths/IMG_3511.JPG, IMG_3512.JPG.', geoLabel: 'Albany, OK' },
		],
		clearMetaKeys: ['notBennieClinton'],
	},
	{
		existingSlug: 'person:rufene-adams',
		endDate: '1989-04-27',
		gender: 'female',
		familyRelationToUser: 'grandmother',
		replaceSummary: true,
		summary:
			'**Rufene (McGee) Adams**, daughter of **Oscar Claude McGee** and **Laura E. (Lynn) McGee**, died **27 April 1989**.\n\n' +
			'Married **Bennie McCurtain ("Bennie M.") Adams** on **17 May 1947** in Albany, Oklahoma. Mother of **Bennie Clinton ("Bennie C.") Adams**, **Laurie Janet (Adams) Henderson**, and **Kim (Adams) Robinson**. Siblings: **W.A. McGee**, **Imogene Wilson**, **R.L. "Hopper" McGee**, and **Willard "Bill" McGee**.\n\n' +
			'**User relation:** **Adoptive paternal grandmother** of **Timothy Duane Adams** (mother of adoptive father Bennie Clinton Adams; daughter of great-grandparents Oscar Claude & Laura E. McGee).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3512.JPG` (Bennie M. Adams obituary); `IMG_3487.JPG` (Laurie Henderson); `IMG_3502.JPG` (Gary Robinson); McGee family funeral notices (`IMG_3434`, `IMG_3438`, `IMG_3446`).',
		aliases: ['Rufene McGee', 'Rufene (McGee) Adams'],
		digests: [d('IMG_3512.JPG'), d('IMG_3487.JPG'), d('IMG_3502.JPG'), d('IMG_3446.JPG'), d('IMG_3434.JPG'), d('IMG_3438.JPG')],
		sources: [srcPath('IMG_3512.JPG'), srcPath('IMG_3487.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' }],
		timeline: [
			{ date: '1947-05-17', title: 'Married Bennie McCurtain Adams', summary: 'Married Bennie McCurtain Adams in Albany, Oklahoma. Source: Family/deaths/IMG_3512.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1989-04-27', title: 'Date of death', summary: 'Passed away April 27, 1989 (date recorded in husband Bennie McCurtain Adams obituary). Source: Family/deaths/IMG_3512.JPG.', geoLabel: 'Albany, OK' },
		],
	},
	{
		existingSlug: 'person:bennie-clinton-adams',
		gender: 'male',
		familyRelationToUser: 'adoptive-father',
		appendSummaryHeading: '## Family & Vital Details (Research Drive Family/deaths OCR)',
		appendSummary:
			'- **Parents:** Son of **Bennie McCurtain ("Bennie M.") Adams** (1922–2006) and **Rufene (McGee) Adams** (d. 1989); grandson of **Oscar Claude & Laura E. (Lynn) McGee** and **Grover Cleveland & Aurilla Loretta (Garland) Adams**.\n' +
			'- **Siblings:** Sisters **Laurie Janet (Adams) Henderson** (1950–2020) and **Kim (Adams) Robinson**.\n' +
			'- **Marriage & family:** Married **Connie Gale Smith** on **18 August 1971** in Dallas, Texas (newspaper obituary printed `Aug. 1, 1971`). Adoptive father of **Timothy Duane Adams** (decree 1 September 1978). On Texas Certificate of Birth A-9698 (filed Dec 6, 1978), listed as age 26 at Timothy\'s Feb 1975 birth (born ~1948–1949 in Oklahoma), occupation **Sheetrocker**, residing at `1915 Sandy Lake Rd., Lot 42, Carrollton, Texas`; later resided in Albany, Oklahoma.\n' +
			'- **Sources:** `Family/deaths/IMG_3459.JPG`, `IMG_3462.JPG`, `IMG_3512.JPG`, `IMG_3515.JPG`, `IMG_3516.JPG`, `IMG_3487.JPG`, `IMG_3502.JPG`.',
		aliases: ['Bennie C. Adams', 'Benny C. Adams', 'Benny Adams'],
		digests: [d('IMG_3459.JPG'), d('IMG_3462.JPG'), d('IMG_3512.JPG'), d('IMG_3515.JPG'), d('IMG_3516.JPG'), d('IMG_3487.JPG'), d('IMG_3502.JPG')],
		sources: [srcPath('IMG_3459.JPG'), srcPath('IMG_3512.JPG'), srcPath('IMG_3515.JPG')],
		locations: [
			{ raw: '1915 Sandy Lake Rd., Lot 42, Carrollton, TX 75006', city: 'Carrollton', state: 'TX', country: 'US', role: 'residence' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1971-08-18', title: 'Married Connie Gale Smith', summary: 'Married Connie Gale Smith in Dallas, Texas (funeral folder states Aug 18, 1971; newspaper clipping states Aug 1, 1971). Source: Family/deaths/IMG_3515.JPG, IMG_3516.JPG.', geoLabel: 'Dallas, TX' },
			{ date: '1978-09-01', title: 'Adopted Timothy Duane Adams', summary: 'Adopted Timothy Duane Adams with wife Connie Gale Adams (305th District Court, Dallas County, TX; TX Birth Cert A-9698 filed Dec 6, 1978, listing occupation Sheetrocker). Source: Family/deaths/IMG_3459.JPG.', geoLabel: 'Dallas County, TX' },
		],
	},
	{
		existingSlug: 'person:connie-gale-adams',
		startDate: '1947-07-20',
		endDate: '2010-01-19',
		gender: 'female',
		familyRelationToUser: 'adoptive-mother',
		appendSummaryHeading: '## Vital Dates & Obituary (Research Drive Family/deaths OCR)',
		appendSummary:
			'- **Born:** **20 July 1947** in Mason, Texas, to **Weldon Bailey ("Joe") Smith** (1911–1979) and **Adell Josephine (Burleson) Smith** (1913–2004).\n' +
			'- **Died:** **19 January 2010** in Durant, Oklahoma (age 62 years, 5 months, 29 days); resident of Albany, Oklahoma. Memorial service 2:00 p.m. Friday **22 January 2010** at Coffey–Murray Chapel, Durant, Oklahoma (Rev. Jackie Robinson).\n' +
			'- **Marriage & family:** Married **Bennie Clinton Adams** on **18 August 1971** in Dallas, Texas (newspaper printed `Aug. 1, 1971`); adoptive mother of **Timothy Duane Adams**. Siblings: **Ronnie Dale Smith** (wife Kay, Pleasanton, TX), **Patsy Jo ("Pat") Crouch** (Mason, TX), and **Willene Clark** (d. 1991, husband Don Clark). Worked at **Snap Shots, Inc.** from December 1973 into supervisory administration.\n' +
			'- **Sources:** `Family/deaths/IMG_3514.JPG`, `IMG_3515.JPG`, `IMG_3516.JPG` (funeral folder & Jan 21, 2010 obituary); `IMG_3459.JPG`, `IMG_3464.JPG`–`IMG_3468.JPG`; `IMG_3510.JPG`, `IMG_3521.JPG`, `IMG_3522.JPG`.',
		aliases: ['Connie G. Adams', 'Connie Gale Smith', 'Connie Adams'],
		digests: [d('IMG_3514.JPG'), d('IMG_3515.JPG'), d('IMG_3516.JPG'), d('IMG_3459.JPG'), d('IMG_3464.JPG'), d('IMG_3465.JPG'), d('IMG_3466.JPG'), d('IMG_3468.JPG')],
		sources: [srcPath('IMG_3514.JPG'), srcPath('IMG_3515.JPG'), srcPath('IMG_3516.JPG')],
		locations: [
			{ raw: 'Mason, TX', city: 'Mason', state: 'TX', country: 'US', role: 'birthplace' },
			{ raw: '1915 Sandy Lake Rd., Lot 42, Carrollton, TX 75006', city: 'Carrollton', state: 'TX', country: 'US', role: 'residence' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1947-07-20', title: 'Born in Mason, Texas', summary: 'Born Connie Gale Smith to Weldon Bailey ("Joe") Smith and Adell Josephine (Burleson) Smith in Mason, TX. Source: Family/deaths/IMG_3515.JPG.', geoLabel: 'Mason, TX' },
			{ date: '1971-08-18', title: 'Married Bennie Clinton Adams', summary: 'Married Bennie Adams in Dallas, TX (funeral folder Aug 18, 1971; newspaper clipping Aug 1, 1971). Source: Family/deaths/IMG_3515.JPG, IMG_3516.JPG.', geoLabel: 'Dallas, TX' },
			{ date: '1973-12', precision: 'month', title: 'Began employment at Snap Shots, Inc.', summary: 'Joined Snap Shots, Inc.; progressed to supervisory management administration per President N. L. Williams Aug 10, 1978 letter. Source: Family/deaths/IMG_3468.JPG.' },
			{ date: '2010-01-19', title: 'Died in Durant, Oklahoma', summary: 'Passed away at age 62 in Durant, OK; resident of Albany, OK; memorial service Jan 22, 2010 at Coffey-Murray Chapel, Durant (Rev. Jackie Robinson). Source: Family/deaths/IMG_3514.JPG, IMG_3515.JPG, IMG_3516.JPG.', geoLabel: 'Durant, OK' },
		],
	},
	{
		existingSlug: 'person:imogene-wilson',
		startDate: '1935-01-29',
		endDate: '2026-07-01',
		gender: 'female',
		familyRelationToUser: 'great-aunt',
		replaceSummary: true,
		summary:
			'**Imogene (McGee) Wilson**, born **29 January 1935** in Albany, Oklahoma, to **Oscar Claude McGee** and **Laura Etta (Lynn) McGee** (third of five children); died **1 July 2026** at her home in Albany, Oklahoma (age 91). Service 10:00 a.m. Monday **6 July 2026** at Highland Cemetery Pavilion, Durant, Oklahoma (Clark Harp; Holmes–Coffey–Murray Funeral Home).\n\n' +
			'Attended Albany High School; married **James "Ralph" Wilson** on **14 June 1952** (45 years until his passing in 1998). Farmed and ranched near Albany (cattle, hay, pecans). Children: **Ray Wilson** (spouse Carrie McBride), **Glenn James Wilson** (1960–2022), **Diannia Louise (Wilson) Allen** (1957–2024; husband Tommy Dean Allen), and **Linda Wilson** (d. 1979). Siblings: **Rufene Adams**, **W.A. McGee**, **R.L. "Hopper" McGee**, and **Willard "Bill" McGee**.\n\n' +
			'**User relation:** Great-aunt of **Timothy Duane Adams** (adoptive paternal line via Oscar & Laura McGee / Rufene Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3499.JPG`, `IMG_3500.JPG` (Imogene Wilson funeral folder); `IMG_3490.JPG` (Ralph Wilson); `IMG_3481.JPG` (Glenn Wilson); `IMG_3431.JPG` (Laura E. McGee).',
		aliases: ['Imogene McGee', 'Imogene (McGee) Wilson'],
		digests: [d('IMG_3499.JPG'), d('IMG_3500.JPG'), d('IMG_3490.JPG'), d('IMG_3481.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3499.JPG'), srcPath('IMG_3500.JPG')],
		locations: [
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1935-01-29', title: 'Born in Albany, Oklahoma', summary: 'Born to Oscar Claude McGee and Laura Etta (Lynn) McGee, 3rd of five children. Source: Family/deaths/IMG_3500.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1952-06-14', title: 'Married James "Ralph" Wilson', summary: 'Married James Ralph Wilson in Durant, Oklahoma. Source: Family/deaths/IMG_3490.JPG, IMG_3500.JPG.', geoLabel: 'Durant, OK' },
			{ date: '2026-07-01', title: 'Died in Albany, Oklahoma', summary: 'Passed away at home at age 91; memorial service July 6, 2026 at Highland Cemetery Pavilion, Durant, OK (Clark Harp; Holmes-Coffey-Murray). Source: Family/deaths/IMG_3499.JPG, IMG_3500.JPG.', geoLabel: 'Albany, OK' },
		],
	},
	{
		existingSlug: 'person:grover-adams',
		renameTo: 'Grover A. Adams',
		startDate: '1917-12-17',
		endDate: '2008-01-24',
		gender: 'male',
		familyRelationToUser: 'great-uncle',
		replaceSummary: true,
		summary:
			'**Grover A. ("G.A.") Adams**, born **17 December 1917** in Albany, Oklahoma, to **Grover Cleveland Adams** and **Aurilla Loretta ("Arillia") (Garland) Adams**; died **24 January 2008** at Cleveland Area Hospital (Cleveland, Oklahoma), age 90. Funeral 10:00 a.m. **26 January 2008** at First Baptist Church, Hominy, Oklahoma (Pastor Mark Formby; Chapman–Black Funeral Home); burial Highland Cemetery, Durant, Oklahoma.\n\n' +
			'Married **Gladys Juanita French** on **4 January 1941** (67 years). Worked in California shipyards during WWII (1943); later resided in Durant, California, Oregon, Washington, Nevada, Florida, and Hominy, Oklahoma (from 1972). Carpenter by trade.\n\n' +
			'**Family:** Father of **Danny Lee Adams** (d. 1963 near San Jose, CA) and **Esther Adams** (Mrs. Ron Krushe, Hominy, OK). Siblings: **Bennie McCurtain ("Bennie M.") Adams**, **Lucretia Loretta Adams (Burkhead / Dry)**, **Nora Katherine Brown**, and **Noweta Skinner**. Stepmother **Mary Sapopa Adams**.\n\n' +
			'**User relation:** Great-uncle of **Timothy Duane Adams** (brother of adoptive paternal grandfather Bennie McCurtain Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3503.JPG`, `IMG_3504.JPG`, `IMG_3508.JPG` (G.A. Adams funeral folder & obituary); `IMG_3496.JPG` (Juanita Adams); `IMG_3512.JPG` (Bennie M. Adams); `Screenshot 2026-09-14 at 10.28.57 PM.PNG` (Danny Lee Adams).',
		aliases: ['Grover Adams', 'G.A. Adams', 'G. A. Adams', 'Grover A. Adams'],
		digests: [d('IMG_3503.JPG'), d('IMG_3504.JPG'), d('IMG_3508.JPG'), d('IMG_3496.JPG'), d('IMG_3512.JPG')],
		sources: [srcPath('IMG_3503.JPG'), srcPath('IMG_3504.JPG'), srcPath('IMG_3508.JPG')],
		locations: [
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Hominy, OK', city: 'Hominy', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'associated' },
			{ raw: 'San Jose, CA', city: 'San Jose', state: 'CA', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1917-12-17', title: 'Born in Albany, Oklahoma', summary: 'Born to Grover Cleveland Adams and Aurilla (Garland) Adams in Albany, OK. Source: Family/deaths/IMG_3504.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1941-01-04', title: 'Married Gladys Juanita French', summary: 'Married Gladys Juanita French; moved to California in 1943 for WWII shipyard work. Source: Family/deaths/IMG_3504.JPG, IMG_3496.JPG.' },
			{ date: '1972', precision: 'year', title: 'Relocated to Hominy, Oklahoma', summary: 'Moved to Hominy, OK with wife Juanita where they resided for the rest of their lives. Source: Family/deaths/IMG_3504.JPG.', geoLabel: 'Hominy, OK' },
			{ date: '2008-01-24', title: 'Died in Cleveland, Oklahoma', summary: 'Passed away at age 90 at Cleveland Area Hospital; services Jan 26, 2008 at First Baptist Church, Hominy; burial Highland Cemetery, Durant, OK. Source: Family/deaths/IMG_3503.JPG, IMG_3504.JPG, IMG_3508.JPG.', geoLabel: 'Cleveland, OK' },
		],
	},
	{
		existingSlug: 'person:mrs-grover-adams',
		renameTo: 'Gladys Juanita Adams',
		startDate: '1917-09-17',
		endDate: '2015-03-28',
		gender: 'female',
		familyRelationToUser: 'great-aunt-in-law',
		replaceSummary: true,
		summary:
			'**Gladys Juanita (French) Adams** (known as **Juanita Adams**; listed as `Mrs. Grover Adams` in Danny Lee Adams\'s funeral notice), born **17 September 1917** in rural Bryan County near Wade, Oklahoma, to **Samuel ("Sam") French** and **Zora Belle (Bates) French**; died **28 March 2015** at her home in Hominy, Oklahoma (age 97). Funeral 10:00 a.m. **30 March 2015** at First Baptist Church, Hominy (Gerry Lay; Chapman–Black Funeral Home); burial Highland Cemetery, Durant, Oklahoma.\n\n' +
			'Married **Grover A. ("G.A.") Adams** on **4 January 1941**. Worked in California shipyards during WWII and as a nurse\'s aide in California and Hominy. Mother of **Danny Lee Adams** (d. 1963) and **Esther Adams** (Mrs. Ron Krushe, Hominy, OK). Siblings: Bill French, Cotton French, Roy French, Maydine Carter, Doris Denning, and Lorene Daniels (Hughes Springs, TX).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3495.JPG`, `IMG_3496.JPG` (Juanita Adams funeral program); `IMG_3504.JPG` (G.A. Adams); `Screenshot 2026-09-14 at 10.28.57 PM.PNG`.',
		aliases: ['Mrs. Grover Adams', 'Juanita Adams', 'Gladys Juanita French'],
		digests: [d('IMG_3495.JPG'), d('IMG_3496.JPG'), d('IMG_3504.JPG')],
		sources: [srcPath('IMG_3495.JPG'), srcPath('IMG_3496.JPG')],
		locations: [
			{ raw: 'Wade, Bryan County, OK', city: 'Wade', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Hominy, OK', city: 'Hominy', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1917-09-17', title: 'Born near Wade, Bryan County, Oklahoma', summary: 'Born Gladys Juanita French to Samuel and Zora Belle (Bates) French. Source: Family/deaths/IMG_3496.JPG.', geoLabel: 'Bryan County, OK' },
			{ date: '1941-01-04', title: 'Married Grover A. ("G.A.") Adams', summary: 'Married G.A. Adams; moved to California in 1943 for WWII shipyard work. Source: Family/deaths/IMG_3496.JPG.' },
			{ date: '2015-03-28', title: 'Died in Hominy, Oklahoma', summary: 'Passed away at home at age 97; funeral March 30, 2015 at First Baptist Church, Hominy; interment Highland Cemetery, Durant, OK. Source: Family/deaths/IMG_3495.JPG, IMG_3496.JPG.', geoLabel: 'Hominy, OK' },
		],
	},
	{
		existingSlug: 'person:g-a-adams',
		renameTo: 'Grover Cleveland Adams',
		gender: 'male',
		familyRelationToUser: 'great-grandfather',
		replaceSummary: true,
		summary:
			'**Grover Cleveland Adams** (also listed as `G. A. Adams` / `G. A. Adams Sr.` / `Grover Adams`), patriarch of the Bryan County Adams family and **adoptive paternal great-grandfather** of **Timothy Duane Adams**.\n\n' +
			'Married **(1) Aurilla Loretta ("Arillia") Garland**, mother of his five children: **Grover A. ("G.A.") Adams** (1917–2008), **Bennie McCurtain ("Bennie M.") Adams** (1922–2006), **Lucretia Loretta Adams** (1928–2019), **Nora Katherine (Adams) Brown**, and **Noweta (Adams) Skinner**. Later married **(2) Mary Sapopa Adams** (1900–c. 1961), who is named as stepmother to his five children in her Durant obituary (`IMG_3526.JPG`). Grandfather of **Bennie Clinton Adams** and **Danny Lee Adams**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3504.JPG` (G.A. Adams); `IMG_3512.JPG` (Bennie M. Adams); `IMG_3498.JPG` (Lucretia Adams); `IMG_3526.JPG` (Mary Sapopa Adams); Danny Lee Adams clipping.',
		aliases: ['G. A. Adams', 'G.A. Adams', 'G. A. Adams Sr.', 'Grover Adams Sr.', 'Grover Adams'],
		digests: [d('IMG_3504.JPG'), d('IMG_3512.JPG'), d('IMG_3498.JPG'), d('IMG_3526.JPG')],
		sources: [srcPath('IMG_3504.JPG'), srcPath('IMG_3512.JPG'), srcPath('IMG_3526.JPG')],
		locations: [
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'associated' },
		],
	},
	{
		existingSlug: 'person:mrs-sam-french',
		renameTo: 'Zora Belle French',
		gender: 'female',
		replaceSummary: true,
		summary:
			'**Zora Belle (Bates) French** (listed as `Mrs. Sam French` in the Danny Lee Adams funeral notice), wife of **Samuel ("Sam") French** and mother of **Gladys Juanita (French) Adams** (1917–2015), Bill French, Cotton French, Roy French, Maydine Carter, Doris Denning, and Lorene Daniels. Maternal grandmother of **Danny Lee Adams**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3496.JPG` (Juanita Adams funeral program); `Screenshot 2026-09-14 at 10.28.57 PM.PNG`.',
		aliases: ['Mrs. Sam French', 'Zora Belle Bates'],
		digests: [d('IMG_3496.JPG')],
		sources: [srcPath('IMG_3496.JPG')],
		locations: [{ raw: 'Bryan County, OK', city: null, state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		existingSlug: 'person:mrs-ron-krushe',
		renameTo: 'Esther Adams',
		gender: 'female',
		replaceSummary: true,
		summary:
			'**Esther Adams** (listed as `Mrs. Ron Krushe` of Butte, Montana in her brother Danny Lee Adams\'s funeral notice; later listed as `Esther Adams` of Hominy, Oklahoma in parents G.A. and Juanita Adams\'s 2008 and 2015 obituaries). Daughter of **Grover A. ("G.A.") Adams** and **Gladys Juanita (French) Adams**; sister of **Danny Lee Adams**. Children/family named in Juanita\'s 2015 program include Myron Krush and Erin Krush (grandchildren Ronnie, Julie, Myron, Jolene, John).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3496.JPG`, `IMG_3504.JPG`, `IMG_3508.JPG`, `Screenshot 2026-09-14 at 10.28.57 PM.PNG`.',
		aliases: ['Mrs. Ron Krushe', 'Esther Krush', 'Esther (Adams) Krushe'],
		digests: [d('IMG_3496.JPG'), d('IMG_3504.JPG'), d('IMG_3508.JPG')],
		sources: [srcPath('IMG_3496.JPG'), srcPath('IMG_3504.JPG')],
		locations: [
			{ raw: 'Hominy, OK', city: 'Hominy', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Butte, MT', city: 'Butte', state: 'MT', country: 'US', role: 'associated' },
		],
	},
	{
		existingSlug: 'person:danny-lee-adams',
		gender: 'male',
		appendSummaryHeading: '## Parents & Death Year Note (Family/deaths OCR)',
		appendSummary:
			'- Son of **Grover A. ("G.A.") Adams** (1917–2008) and **Gladys Juanita (French) Adams** (1917–2015); brother of **Esther Adams** (`Mrs. Ron Krushe`).\n' +
			'- Both parents\' obituaries (`IMG_3504.JPG`, `IMG_3508.JPG`, `IMG_3496.JPG`) record his death year as **1963** (earlier clipping metadata estimated 1962). Source: `Family/deaths/Screenshot 2026-09-14 at 10.28.57 PM.PNG`, `IMG_3496.JPG`, `IMG_3504.JPG`.',
		digests: [d('Screenshot 2026-09-14 at 10.28.57_PM.PNG'), d('IMG_3496.JPG'), d('IMG_3504.JPG')],
		sources: [srcPath('Screenshot 2026-09-14 at 10.28.57\u202fPM.PNG')],
	},
	{
		existingSlug: 'person:wayne-brown',
		renameTo: 'Milton Wayne Brown',
		startDate: '1942-11-08',
		endDate: '2019-06-01',
		gender: 'male',
		replaceSummary: true,
		summary:
			'**Milton "Wayne" Brown**, born **8 November 1942** in Bokchito, Oklahoma, to **Charles M. Brown** and **Nora Katherine (Adams) Brown**; died **1 June 2019** in Denison, Texas (age 76). Graveside service 10:00 a.m. **4 June 2019** at Rosewood Cemetery, Achille, Oklahoma (Jan Kelley; Brown\'s Funeral Service, Durant).\n\n' +
			'U.S. Army retiree (served **1964–1991**); retired equipment operator for the City of Achille; proud member of the **Choctaw Nation**. Married **Patricia Ann ("Taters") White** on **29 July 1967** (she died 6 April 2016; Wayne\'s obituary prints April 9, her graveside service date). Father of **Johnathan W. ("John") Brown**; brother of **Edward Brown**.\n\n' +
			'**Family connection:** Nephew of **Bennie McCurtain Adams** and **Grover A. ("G.A.") Adams** (first cousin of Bennie Clinton Adams and Danny Lee Adams; pallbearer at both Danny Lee Adams\'s and Bennie M. Adams\'s funerals).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3493.JPG`, `IMG_3494.JPG` (Wayne Brown funeral folder); `IMG_3485.JPG` (Patricia Ann Brown); `IMG_3512.JPG` (Bennie M. Adams); Danny Lee Adams clipping.',
		aliases: ['Wayne Brown', 'Milton "Wayne" Brown'],
		digests: [d('IMG_3493.JPG'), d('IMG_3494.JPG'), d('IMG_3485.JPG'), d('IMG_3512.JPG')],
		sources: [srcPath('IMG_3493.JPG'), srcPath('IMG_3494.JPG')],
		locations: [
			{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Achille, OK', city: 'Achille', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Denison, TX', city: 'Denison', state: 'TX', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1942-11-08', title: 'Born in Bokchito, Oklahoma', summary: 'Born to Charles M. Brown and Nora Katherine (Adams) Brown in Bokchito, OK. Source: Family/deaths/IMG_3493.JPG.', geoLabel: 'Bokchito, OK' },
			{ date: '1964', precision: 'year', endDate: '1991', title: 'U.S. Army Service (1964–1991)', summary: 'Served in the U.S. Army from 1964 to 1991; retired armed forces member. Source: Family/deaths/IMG_3493.JPG.', angle: 'defense_dod' },
			{ date: '1967-07-29', title: 'Married Patricia Ann ("Taters") White', summary: 'Married Patricia Ann White; son Johnathan W. Brown. Source: Family/deaths/IMG_3493.JPG.' },
			{ date: '2019-06-01', title: 'Died in Denison, Texas', summary: 'Passed away in Denison, TX; graveside service June 4, 2019 at Rosewood Cemetery, Achille, OK (Brown\'s Funeral Service). Source: Family/deaths/IMG_3493.JPG, IMG_3494.JPG.', geoLabel: 'Denison, TX' },
		],
	},
	{
		existingSlug: 'person:r-l-crouch',
		startDate: '1933-03-13',
		endDate: '2008-12-26',
		gender: 'male',
		familyRelationToUser: 'uncle-by-marriage',
		replaceSummary: true,
		summary:
			'**R. L. Crouch**, born **13 March 1933** in Mason County, Texas, to **Ernest Crouch** and **Della Crouch**; died **26 December 2008** in Methodist Hospital (age 75). Funeral services handled by Gentry Funeral Home of Mason, Texas. Worked for the City of Mason for 33 years.\n\n' +
			'Married **Patsy Jo ("Pat") Smith** (sister of **Connie Gale Adams**, making R. L. Crouch an uncle by marriage to Timothy Duane Adams). Children: **Sammy Crouch** (Mason), **Mark Garner** (Roy, WA), **Brenda Lynn (Garner) Hooten** (Plano, TX; m. Duke Elton Hooten), **Pam Beam** (Mason, TX; Mason County/District Clerk), and **Cindy Smith** (Mason, TX). Siblings: Carlton Crouch, Myrtle Durst, Tinny Gentry, and Marvin Crouch.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3480.JPG` (R. L. Crouch obituary); `IMG_3513.JPG` (Brenda Garner engagement); `IMG_3510.JPG`, `IMG_3521.JPG`, `IMG_3522.JPG` (Smith obituaries); `Family/moms/` phone book.',
		aliases: ['R.L. Crouch', 'R L Crouch'],
		digests: [d('IMG_3480.JPG'), d('IMG_3513.JPG'), d('IMG_3510.JPG'), d('IMG_3521.JPG')],
		sources: [srcPath('IMG_3480.JPG'), srcPath('IMG_3513.JPG')],
		locations: [
			{ raw: 'Mason County, TX', city: 'Mason', state: 'TX', country: 'US', role: 'birthplace' },
			{ raw: 'Mason, TX', city: 'Mason', state: 'TX', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1933-03-13', title: 'Born in Mason County, Texas', summary: 'Born to Ernest and Della Crouch in Mason County, TX; worked for City of Mason for 33 years. Source: Family/deaths/IMG_3480.JPG.', geoLabel: 'Mason County, TX' },
			{ date: '2008-12-26', title: 'Died at Methodist Hospital', summary: 'Passed away at age 75; services by Gentry Funeral Home of Mason, TX. Source: Family/deaths/IMG_3480.JPG.', geoLabel: 'Mason, TX' },
		],
	},
	{
		existingSlug: 'person:dusty-henderson',
		renameTo: 'Willard Dusty Henderson',
		gender: 'male',
		familyRelationToUser: 'uncle-by-marriage',
		replaceSummary: true,
		summary:
			'**Willard "Dusty" Henderson** of Calera, Oklahoma — son of **W.E. "Mutt" Henderson** and **Earla Mae (Evans) Henderson** (1926–2012); brother of **Linda Lou Alexander**.\n\n' +
			'Married **Laurie Janet Adams** (1950–2020, sister of **Bennie Clinton Adams** — uncle by marriage of **Timothy Duane Adams**). Father of **Shelly Henderson**, **Curtis Eudene Henderson** (wife Laura Faye Malone), and **Eugene Henderson**; grandfather of **Zachary Ryan Henderson** (1997–2016), Caroline Bennett, Dakota Hammond, Cameron Hammond, Marina Henderson, and Lariatt Henderson.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3487.JPG`, `IMG_3488.JPG` (Laurie Henderson); `IMG_3518.JPG` (Earla Mae Henderson); `IMG_3483.JPG` (Zachary Henderson); `IMG_3512.JPG` (Bennie M. Adams); `Family/moms/` phone book.',
		aliases: ['Dusty Henderson', 'Willard Henderson', 'Willard "Dusty" Henderson'],
		digests: [d('IMG_3487.JPG'), d('IMG_3518.JPG'), d('IMG_3483.JPG'), d('IMG_3512.JPG')],
		sources: [srcPath('IMG_3487.JPG'), srcPath('IMG_3518.JPG')],
		locations: [{ raw: 'Calera, OK', city: 'Calera', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		existingSlug: 'person:allen-farrell',
		gender: 'male',
		appendSummaryHeading: '## Family Details (Family/deaths OCR)',
		appendSummary:
			'- Listed as surviving brother **Allan Farrell** (and wife Cathy, of Mingus, Texas) in the June 2014 obituary of **Lazona Joan (Farrell) Campbell** (`Family/deaths/IMG_3479.JPG`).\n' +
			'- Son of **H.A. Farrell** and **Leona Mae (Adams) Farrell**; brother of **Lazona Joan Campbell** (1933–2014) and **Stella Gean Bateman**.',
		aliases: ['Allan Farrell'],
		digests: [d('IMG_3479.JPG')],
		sources: [srcPath('IMG_3479.JPG')],
		locations: [{ raw: 'Mingus, TX', city: 'Mingus', state: 'TX', country: 'US', role: 'residence' }],
	},
	{
		existingSlug: 'person:don-clark',
		gender: 'male',
		appendSummaryHeading: '## Family Details (Family/deaths OCR)',
		appendSummary:
			'- Husband of **Willene (Smith) Clark** (d. 1991, sister of **Connie Gale Adams**); named as predeceased brother-in-law in Connie G. Adams\'s January 2010 obituary (`Family/deaths/IMG_3515.JPG`, `IMG_3516.JPG`).',
		digests: [d('IMG_3515.JPG'), d('IMG_3516.JPG')],
		sources: [srcPath('IMG_3515.JPG'), srcPath('IMG_3516.JPG')],
		metadataExtra: { deceased: true },
	},
	{
		existingSlug: 'person:duke-e-hooten',
		gender: 'male',
		appendSummaryHeading: '## Family Details (Family/deaths OCR)',
		appendSummary:
			'- **Duke Elton Hooten**, son of Mr. and Mrs. Elton Hooten; engagement to **Brenda Lynn Garner** (daughter of **R. L. Crouch** and **Pat Crouch**) announced in `Family/deaths/IMG_3513.JPG`. Brenda Hooten is listed in Plano, Texas in R. L. Crouch\'s 2008 obituary (`IMG_3480.JPG`).',
		aliases: ['Duke Elton Hooten'],
		digests: [d('IMG_3513.JPG'), d('IMG_3480.JPG')],
		sources: [srcPath('IMG_3513.JPG')],
	},
	{
		existingSlug: 'person:jennie-lynn-mcgee',
		gender: 'female',
		appendSummaryHeading: '## Later Record (Family/deaths OCR)',
		appendSummary:
			'- Preceded her son **Jimmy Layne McGee** (d. **15 January 2019**) in death (`Family/deaths/IMG_3440.JPG`).',
		digests: [d('IMG_3440.JPG'), d('IMG_3446.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3440.JPG')],
		metadataExtra: { deceased: true },
	},
	{
		existingSlug: 'person:w-a-mcgee',
		gender: 'male',
		digests: [d('IMG_3445.JPG'), d('IMG_3446.JPG'), d('IMG_3447.JPG'), d('IMG_3448.JPG'), d('IMG_3440.JPG')],
		sources: [srcPath('IMG_3445.JPG'), srcPath('IMG_3446.JPG'), srcPath('IMG_3447.JPG'), srcPath('IMG_3448.JPG')],
		timeline: [
			{ date: '1931-09-30', title: 'Born in Albany, Oklahoma', summary: 'Born to Oscar Claud and Laura E. (Lynn) McGee. Source: Family/deaths/IMG_3446.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1954-04', precision: 'month', endDate: '1956-01', title: 'U.S. Army Service', summary: 'Served in the United States Army April 1954 to January 1956. Source: Family/deaths/IMG_3446.JPG.', angle: 'defense_dod' },
			{ date: '1956-12-01', title: 'Married Jennie Lynn Howard', summary: 'Married Jennie Lynn Howard in Durant, Oklahoma. Source: Family/deaths/IMG_3446.JPG.', geoLabel: 'Durant, OK' },
			{ date: '1993', precision: 'year', title: 'Retired from Oklahoma Dept. of Transportation (ODOT)', summary: 'Retired from ODOT in 1993 and continued ranching. Source: Family/deaths/IMG_3446.JPG.' },
			{ date: '1998-10-28', title: 'Died in Denison, Texas', summary: 'Died at age 67; graveside service Oct 30, 1998 at Highland Cemetery, Durant, OK (Murray Funeral Home). Source: Family/deaths/IMG_3446.JPG, IMG_3447.JPG.', geoLabel: 'Denison, TX' },
		],
	},
	{
		existingSlug: 'person:willard-bill-mcgee',
		gender: 'male',
		digests: [d('IMG_3436.JPG'), d('IMG_3437.JPG'), d('IMG_3438.JPG')],
		sources: [srcPath('IMG_3436.JPG'), srcPath('IMG_3437.JPG'), srcPath('IMG_3438.JPG')],
		timeline: [
			{ date: '1940-12-03', title: 'Born in Durant, Oklahoma', summary: 'Born to O.C. and Laura McGee of Albany, OK. Source: Family/deaths/IMG_3438.JPG.', geoLabel: 'Durant, OK' },
			{ date: '1963-12-28', title: 'Married Darlene McGee', summary: 'Married Darlene McGee (52 years); worked 35 years in maintenance at Vought Corporation in Grand Prairie, TX (retired 2001). Source: Family/deaths/IMG_3438.JPG.' },
			{ date: '2016-05-08', title: 'Died (age 75)', summary: 'Funeral May 13, 2016 at First Baptist Church Melissa, TX (Pastor Trey Graham; Scoggins Funeral Home); interment Van Alstyne Cemetery, Van Alstyne, TX. Source: Family/deaths/IMG_3437.JPG, IMG_3438.JPG.', geoLabel: 'Melissa, TX' },
		],
	},
	{
		existingSlug: 'person:oscar-claude-mcgee',
		gender: 'male',
		digests: [d('IMG_3429.JPG'), d('IMG_3431.JPG'), d('IMG_3500.JPG')],
		timeline: [
			{ date: '1906-06-05', title: 'Born in Arkansas', summary: 'Date and place of birth listed on funeral card. Source: Family/deaths/IMG_3429.JPG.', geoLabel: 'Arkansas' },
			{ date: '1929-06-02', title: 'Married Laura E. Lynn', summary: 'Married Laura E. Lynn in Albany, Oklahoma. Source: Family/deaths/IMG_3431.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1983-10-19', title: 'Died in Denison, Texas', summary: 'Services Oct 21, 1983 at Albany Baptist Church (Rev. Dave Cone; Murray Funeral Home); burial Highland Cemetery, Durant, OK. Source: Family/deaths/IMG_3429.JPG.', geoLabel: 'Denison, TX' },
		],
	},
	{
		existingSlug: 'person:laura-e-mcgee',
		gender: 'female',
		digests: [d('IMG_3430.JPG'), d('IMG_3431.JPG'), d('IMG_3432.JPG')],
		timeline: [
			{ date: '1910-01-05', title: 'Born in Albany, Oklahoma', summary: 'Born Laura Etta Lynn to Andy L. and Millie (Turney) Lynn in Albany, OK. Source: Family/deaths/IMG_3431.JPG, IMG_3500.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1929-06-02', title: 'Married O.C. "Oscar" McGee', summary: 'Married Oscar Claude McGee in Albany, OK. Source: Family/deaths/IMG_3431.JPG.', geoLabel: 'Albany, OK' },
			{ date: '2002-02-02', title: 'Died in Bokchito, Oklahoma', summary: 'Passed away at age 92; graveside service Feb 4, 2002 at Highland Cemetery, Durant, OK (Rev. Carrell Hooper). Source: Family/deaths/IMG_3430.JPG, IMG_3431.JPG.', geoLabel: 'Bokchito, OK' },
		],
	},
	{
		existingSlug: 'person:r-l-hopper-mcgee',
		gender: 'male',
		digests: [d('IMG_3433.JPG'), d('IMG_3434.JPG'), d('IMG_3435.JPG')],
		timeline: [
			{ date: '1939-07-14', title: 'Born in Albany, Oklahoma', summary: 'Born Richard L. "Hopper" McGee to Oscar Claude and Laura (Lynn) McGee. Source: Family/deaths/IMG_3434.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1960-12-23', title: 'Married Aretta Sue Metcalf', summary: 'Married Aretta Sue Metcalf in Albany, Oklahoma. Source: Family/deaths/IMG_3434.JPG.', geoLabel: 'Albany, OK' },
			{ date: '2019-01-06', title: 'Died in Ardmore, Oklahoma', summary: 'Passed away at age 79 in Ardmore, OK; funeral Jan 11, 2019 at Clay Jones Community Building, Durant (Bro. Donny Custar); interment Highland Cemetery, Durant, OK. Source: Family/deaths/IMG_3434.JPG, IMG_3435.JPG.', geoLabel: 'Ardmore, OK' },
		],
	},
	{
		existingSlug: 'person:sue-mcgee',
		gender: 'female',
		replaceDigests: [d('IMG_3442.JPG'), d('IMG_3443.JPG'), d('IMG_3444.JPG')],
		timeline: [
			{ date: '1942-05-29', title: 'Born in Colbert, Oklahoma', summary: 'Born Aretta Sue Metcalf to Roy Earl and Fay (Reasor) Metcalf. Source: Family/deaths/IMG_3443.JPG.', geoLabel: 'Colbert, OK' },
			{ date: '1960-12-23', title: 'Married R.L. "Hopper" McGee', summary: 'Married R.L. "Hopper" McGee in Albany, Oklahoma. Source: Family/deaths/IMG_3443.JPG.', geoLabel: 'Albany, OK' },
			{ date: '2017-08-14', title: 'Died in Plano, Texas', summary: 'Passed away at age 75 in Plano, TX; funeral Aug 19, 2017 at Holmes-Coffey-Murray Chapel, Durant, OK (Bro. Clark Harp); Highland Cemetery. Source: Family/deaths/IMG_3443.JPG, IMG_3444.JPG.', geoLabel: 'Plano, TX' },
		],
	},
	{
		existingSlug: 'person:kui-suk-king',
		gender: 'female',
		digests: [d('IMG_3457.JPG'), d('IMG_3458.JPG'), d('IMG_3460.JPG'), d('IMG_3461.JPG'), d('IMG_3462.JPG'), d('IMG_3463.JPG'), d('IMG_3467.JPG')],
		sources: [srcPath('IMG_3457.JPG'), srcPath('IMG_3462.JPG'), srcPath('IMG_3463.JPG')],
	},
	{
		existingSlug: 'person:arthur-timothy-king',
		gender: 'male',
		digests: [d('IMG_3457.JPG'), d('IMG_3458.JPG'), d('IMG_3460.JPG'), d('IMG_3466.JPG')],
		sources: [srcPath('IMG_3457.JPG'), srcPath('IMG_3466.JPG')],
	},

	// =========================================================================
	// B. NEW PROFILES — MCGEE / WILSON / ALLEN LINE
	// =========================================================================
	{
		slugTail: 'james-ralph-wilson',
		name: 'James Ralph Wilson',
		startDate: '1931-05-27',
		endDate: '1998-01-04',
		gender: 'male',
		familyRelationToUser: 'great-uncle-in-law',
		summary:
			'**James "Ralph" Wilson**, born **27 May 1931** in Point, Texas, to **Ray Wilson** and **Rillia (Miller) Wilson**; died **4 January 1998** in Albany, Oklahoma (age 66). Graveside service 2:00 p.m. **6 January 1998** at Highland Cemetery, Durant, Oklahoma (State Rep. James Dunegan officiating; military rites by V.F.W. Post 3916; Murray Funeral Home).\n\n' +
			'Graduated Albany High School (1949); U.S. Army Korean War veteran; farmer, rancher, and pecan producer; 24-year member and chairman of the Board of Soil Conservation Service. Married **Imogene McGee** on **14 June 1952** in Durant, Oklahoma. Father of **Glenn James Wilson**, **Ray Wilson**, **Diannia Louise (Wilson) Allen**, and **Linda Wilson** (d. 1979). Siblings: Protus Wilson (Princeton, TX), Ann Phillips (Dallas, TX), and Vera Florine (Ventura, CA).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3489.JPG`, `IMG_3490.JPG` (James Ralph Wilson funeral folder); `IMG_3500.JPG` (Imogene Wilson); `IMG_3481.JPG` (Glenn Wilson).',
		aliases: ['James "Ralph" Wilson', 'Ralph Wilson'],
		digests: [d('IMG_3489.JPG'), d('IMG_3490.JPG'), d('IMG_3500.JPG'), d('IMG_3481.JPG')],
		sources: [srcPath('IMG_3489.JPG'), srcPath('IMG_3490.JPG')],
		locations: [
			{ raw: 'Point, TX', city: 'Point', state: 'TX', country: 'US', role: 'birthplace' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1931-05-27', title: 'Born in Point, Texas', summary: 'Born to Ray Wilson and Rillia (Miller) Wilson in Point, TX. Source: Family/deaths/IMG_3490.JPG.', geoLabel: 'Point, TX' },
			{ date: '1949', precision: 'year', title: 'Graduated Albany High School', summary: 'Graduated Albany High School; served in U.S. Army during Korean War. Source: Family/deaths/IMG_3490.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1952-06-14', title: 'Married Imogene McGee', summary: 'Married Imogene McGee in Durant, Oklahoma. Source: Family/deaths/IMG_3490.JPG.', geoLabel: 'Durant, OK' },
			{ date: '1998-01-04', title: 'Died in Albany, Oklahoma', summary: 'Passed away Jan 4, 1998; graveside service Jan 6, 1998 at Highland Cemetery, Durant, OK (V.F.W. Post 3916 military rites; Murray Funeral Home). Source: Family/deaths/IMG_3489.JPG, IMG_3490.JPG.', geoLabel: 'Albany, OK' },
		],
	},
	{
		slugTail: 'ray-wilson-sr',
		name: 'Ray Wilson',
		gender: 'male',
		summary:
			'**Ray Wilson**, husband of **Rillia (Miller) Wilson** and father of **James "Ralph" Wilson** (1931–1998); grandfather of **Glenn James Wilson**, **Ray Wilson**, **Diannia Louise Allen**, and **Linda Wilson**. Preceded James Ralph Wilson in death prior to January 1998.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3490.JPG`, `IMG_3481.JPG`.',
		digests: [d('IMG_3490.JPG'), d('IMG_3481.JPG')],
		sources: [srcPath('IMG_3490.JPG')],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'rillia-miller-wilson',
		name: 'Rillia Wilson',
		gender: 'female',
		summary:
			'**Rillia (Miller) Wilson** (also spelled `Rilla Wilson`), wife of **Ray Wilson** and mother of **James "Ralph" Wilson** (1931–1998); grandmother of **Glenn James Wilson**, **Ray Wilson**, **Diannia Louise Allen**, and **Linda Wilson**. Preceded James Ralph Wilson in death prior to January 1998.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3490.JPG`, `IMG_3481.JPG`.',
		aliases: ['Rilla Wilson', 'Rillia (Miller) Wilson'],
		digests: [d('IMG_3490.JPG'), d('IMG_3481.JPG')],
		sources: [srcPath('IMG_3490.JPG')],
		metadataExtra: { deceased: true, maidenName: 'Miller' },
	},
	{
		slugTail: 'glenn-james-wilson',
		name: 'Glenn James Wilson',
		startDate: '1960-03-12',
		endDate: '2022-02-02',
		gender: 'male',
		summary:
			'**Glenn James Wilson**, born **12 March 1960** in Durant, Oklahoma, to **James Ralph Wilson** and **Imogene (McGee) Wilson**; died **2 February 2022** at his home in Albany, Oklahoma (age 61). Funeral 10:00 a.m. **7 February 2022** at Albany Baptist Church (Bro. Clark Harp; Brown\'s Funeral Service).\n\n' +
			'Graduated Yuba High School; lifelong Bryan County rancher; volunteer firefighter with Albany FD; member of Millwright Local #1421. Married **Sonja Burns** on **16 August 2017** in Madill, Oklahoma. Children: **Micah Wilson** (spouse Steve Barnes, Sherman, TX) and **Jami Clay** (spouse Randall Clay, Albany, OK); stepchildren Derick Burns and Justin Burns. Siblings: **Diannia (Wilson) Allen**, **Ray Wilson**, and **Linda Wilson** (d. 1979).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3481.JPG`, `IMG_3482.JPG` (Glenn Wilson funeral folder); `IMG_3490.JPG`, `IMG_3500.JPG`, `IMG_3431.JPG`.',
		aliases: ['Glenn Wilson', 'Glen Wilson'],
		digests: [d('IMG_3481.JPG'), d('IMG_3482.JPG'), d('IMG_3490.JPG'), d('IMG_3500.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3481.JPG'), srcPath('IMG_3482.JPG')],
		locations: [
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1960-03-12', title: 'Born in Durant, Oklahoma', summary: 'Born to James Ralph and Imogene (McGee) Wilson in Durant, OK. Source: Family/deaths/IMG_3481.JPG.', geoLabel: 'Durant, OK' },
			{ date: '2017-08-16', title: 'Married Sonja Burns', summary: 'Married Sonja Burns in Madill, Oklahoma. Source: Family/deaths/IMG_3481.JPG.', geoLabel: 'Madill, OK' },
			{ date: '2022-02-02', title: 'Died in Albany, Oklahoma', summary: 'Passed away at home at age 61; funeral Feb 7, 2022 at Albany Baptist Church (Bro. Clark Harp; Brown\'s Funeral Service). Source: Family/deaths/IMG_3481.JPG, IMG_3482.JPG.', geoLabel: 'Albany, OK' },
		],
	},
	{
		slugTail: 'sonja-burns-wilson',
		name: 'Sonja Wilson',
		gender: 'female',
		summary:
			'**Sonja (Burns) Wilson** of Albany, Oklahoma — married **Glenn James Wilson** on **16 August 2017** in Madill, Oklahoma. Surviving wife in Glenn\'s February 2022 obituary and surviving daughter-in-law in Imogene Wilson\'s July 2026 obituary.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3481.JPG`, `IMG_3500.JPG`.',
		aliases: ['Sonja Burns'],
		digests: [d('IMG_3481.JPG'), d('IMG_3500.JPG')],
		sources: [srcPath('IMG_3481.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'ray-wilson-albany',
		name: 'Ray Wilson (Albany)',
		gender: 'male',
		summary:
			'**Ray Wilson** of Albany / Bokchito, Oklahoma — son of **James Ralph Wilson** and **Imogene (McGee) Wilson**; grandson of **Oscar Claude & Laura E. McGee**. Brother of **Glenn James Wilson**, **Diannia Louise Allen**, and **Linda Wilson**. Spouse **Carrie McBride** (named in 2022 and 2026 family obituaries).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3490.JPG`, `IMG_3431.JPG`, `IMG_3481.JPG`, `IMG_3500.JPG`.',
		aliases: ['Ray Wilson'],
		digests: [d('IMG_3490.JPG'), d('IMG_3431.JPG'), d('IMG_3481.JPG'), d('IMG_3500.JPG')],
		sources: [srcPath('IMG_3500.JPG'), srcPath('IMG_3481.JPG')],
		locations: [
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'associated' },
		],
	},
	{
		slugTail: 'diannia-louise-allen',
		name: 'Diannia Louise Allen',
		startDate: '1957-11-03',
		endDate: '2024-10-31',
		gender: 'female',
		summary:
			'**Diannia Louise (Wilson) Allen**, born **3 November 1957** in Durant, Oklahoma, to **James Ralph Wilson** and **Imogene (McGee) Wilson**; died **31 October 2024** in Bokchito, Oklahoma (age 66) on the same day as her husband **Tommy Dean Allen**. Joint funeral service 10:00 a.m. Monday **11 November 2024** at Brown\'s Funeral Chapel, Durant, Oklahoma (Clark Harp officiating); burial Highland Cemetery, Durant, Oklahoma.\n\n' +
			'Resided in Valliant, Albany, and Bokchito, Oklahoma. Sister of **Glenn James Wilson**, **Ray Wilson**, and **Linda Wilson**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_1270.JPG` (joint funeral folder); `IMG_3490.JPG` (Ralph Wilson); `IMG_3481.JPG` (Glenn Wilson); `IMG_3500.JPG` (Imogene Wilson).',
		aliases: ['Diannia Allen', 'Diannia Wilson'],
		digests: [d('IMG_1270.JPG'), d('IMG_3490.JPG'), d('IMG_3481.JPG'), d('IMG_3500.JPG')],
		sources: [srcPath('IMG_1270.JPG')],
		locations: [
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' },
			{ raw: 'Valliant, OK', city: 'Valliant', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1957-11-03', title: 'Born in Durant, Oklahoma', summary: 'Born Diannia Louise Wilson to James Ralph and Imogene (McGee) Wilson in Durant, OK. Source: Family/deaths/IMG_1270.JPG.', geoLabel: 'Durant, OK' },
			{ date: '2024-10-31', title: 'Died in Bokchito, Oklahoma', summary: 'Passed away Oct 31, 2024 in Bokchito, OK alongside husband Tommy Dean Allen; joint funeral Nov 11, 2024 at Brown\'s Funeral Chapel, Durant (Clark Harp); Highland Cemetery. Source: Family/deaths/IMG_1270.JPG.', geoLabel: 'Bokchito, OK' },
		],
	},
	{
		slugTail: 'tommy-dean-allen',
		name: 'Tommy Dean Allen',
		startDate: '1957-01-23',
		endDate: '2024-10-31',
		gender: 'male',
		summary:
			'**Tommy Dean Allen**, born **23 January 1957** in Durant, Oklahoma; died **31 October 2024** in Bokchito, Oklahoma (age 67) on the same day as his wife **Diannia Louise (Wilson) Allen**. Joint funeral service 10:00 a.m. Monday **11 November 2024** at Brown\'s Funeral Chapel, Durant, Oklahoma (Clark Harp officiating); burial Highland Cemetery, Durant, Oklahoma.\n\n' +
			'Son-in-law of **James Ralph Wilson** and **Imogene (McGee) Wilson**. Pallbearers included Terry McGee, Brian Wilson, Brad Wilson, Chris Wilson, Calvin McGee, Tanner McGee, Lee McGee, and William McGee.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_1270.JPG` (joint funeral folder); `IMG_3490.JPG`, `IMG_3481.JPG`, `IMG_3500.JPG`.',
		aliases: ['Tommy Allen'],
		digests: [d('IMG_1270.JPG'), d('IMG_3490.JPG'), d('IMG_3481.JPG'), d('IMG_3500.JPG')],
		sources: [srcPath('IMG_1270.JPG')],
		locations: [
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1957-01-23', title: 'Born in Durant, Oklahoma', summary: 'Born in Durant, Oklahoma. Source: Family/deaths/IMG_1270.JPG.', geoLabel: 'Durant, OK' },
			{ date: '2024-10-31', title: 'Died in Bokchito, Oklahoma', summary: 'Passed away Oct 31, 2024 in Bokchito, OK alongside wife Diannia Louise Allen; joint funeral Nov 11, 2024 at Brown\'s Funeral Chapel, Durant; Highland Cemetery. Source: Family/deaths/IMG_1270.JPG.', geoLabel: 'Bokchito, OK' },
		],
	},
	{
		slugTail: 'linda-wilson-albany',
		name: 'Linda Wilson',
		endDate: '1979',
		gender: 'female',
		summary:
			'**Linda Wilson**, daughter of **James Ralph Wilson** and **Imogene (McGee) Wilson**; died in **1979**. Sister of **Glenn James Wilson**, **Ray Wilson**, and **Diannia Louise (Wilson) Allen**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3490.JPG`, `IMG_3481.JPG`, `IMG_3500.JPG`.',
		digests: [d('IMG_3490.JPG'), d('IMG_3481.JPG'), d('IMG_3500.JPG')],
		sources: [srcPath('IMG_3490.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' }],
		timeline: [{ date: '1979', precision: 'year', title: 'Died (1979)', summary: 'Preceded father James Ralph Wilson in death in 1979. Source: Family/deaths/IMG_3490.JPG.' }],
	},
	{
		slugTail: 'micah-wilson',
		name: 'Micah Wilson',
		summary:
			'**Micah Wilson** of Sherman, Texas (formerly Kemp, Oklahoma) — child of **Glenn James Wilson**; grandchild of **James Ralph Wilson** and **Imogene (McGee) Wilson**; great-grandchild of **Laura E. McGee**. Partner/spouse **Steve Barnes**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3481.JPG`, `IMG_3500.JPG`, `IMG_3490.JPG`, `IMG_3431.JPG`.',
		digests: [d('IMG_3481.JPG'), d('IMG_3500.JPG'), d('IMG_3490.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3481.JPG'), srcPath('IMG_3500.JPG')],
		locations: [
			{ raw: 'Sherman, TX', city: 'Sherman', state: 'TX', country: 'US', role: 'residence' },
			{ raw: 'Kemp, OK', city: 'Kemp', state: 'OK', country: 'US', role: 'associated' },
		],
	},
	{
		slugTail: 'jami-clay',
		name: 'Jami Clay',
		gender: 'female',
		summary:
			'**Jami (Wilson) Clay** of Albany, Oklahoma (formerly Kemp, Oklahoma) — daughter of **Glenn James Wilson**; granddaughter of **James Ralph Wilson** and **Imogene (McGee) Wilson**; great-granddaughter of **Laura E. McGee**. Spouse **Randall Clay**; children Lakyn Clay and Haisley Clay.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3481.JPG`, `IMG_3500.JPG`, `IMG_3490.JPG`, `IMG_3431.JPG`.',
		aliases: ['Jami Wilson'],
		digests: [d('IMG_3481.JPG'), d('IMG_3500.JPG'), d('IMG_3490.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3481.JPG'), srcPath('IMG_3500.JPG')],
		locations: [
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Kemp, OK', city: 'Kemp', state: 'OK', country: 'US', role: 'associated' },
		],
	},
	{
		slugTail: 'jimmy-layne-mcgee',
		name: 'Jimmy Layne McGee',
		startDate: '1962-11-27',
		endDate: '2019-01-15',
		gender: 'male',
		summary:
			'**Jimmy Layne ("Jim") McGee**, born **27 November 1962** in Durant, Oklahoma, to **W.A. McGee** and **Jennie Lynn (Howard) McGee**; died **15 January 2019** in Denison, Texas (age 56), resident of Bokchito, Oklahoma. Celebration of Life 10:00 a.m. Monday **21 January 2019** at Faith Baptist Church, Bokchito (Jackie Robinson, Ross Phillips); interment Bokchito Cemetery.\n\n' +
			'Employed by the Oklahoma Department of Transportation (ODOT); farmed and ranched in Bryan County. Married **Sherrie Ingram** on **17 May 1985** in Bokchito, Oklahoma. Father of **Whitney (McGee) Harrison** (husband Mark Harrison; deceased grandsons Colt Wesley and Remington Layne Harrison). Brother of **Joe McGee** (Boswell, OK; deceased nephew **J.D. McGee**). Parents-in-law **James ("Mickey") Ingram** and **Linda (Robinson) Ingram**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3439.JPG`, `IMG_3440.JPG`, `IMG_3441.JPG` (Jimmy Layne McGee funeral folder); `IMG_3446.JPG` (W.A. McGee); `IMG_3431.JPG` (Laura E. McGee); `IMG_3502.JPG` (Gary Robinson).',
		aliases: ['Jim McGee', 'Jimmy McGee'],
		digests: [d('IMG_3439.JPG'), d('IMG_3440.JPG'), d('IMG_3441.JPG'), d('IMG_3446.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3439.JPG'), srcPath('IMG_3440.JPG'), srcPath('IMG_3441.JPG')],
		locations: [
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Denison, TX', city: 'Denison', state: 'TX', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1962-11-27', title: 'Born in Durant, Oklahoma', summary: 'Born to W.A. and Jennie Lynn (Howard) McGee in Durant, OK. Source: Family/deaths/IMG_3440.JPG.', geoLabel: 'Durant, OK' },
			{ date: '1985-05-17', title: 'Married Sherrie Ingram', summary: 'Married Sherrie Ingram in Bokchito, Oklahoma. Source: Family/deaths/IMG_3440.JPG.', geoLabel: 'Bokchito, OK' },
			{ date: '2019-01-15', title: 'Died in Denison, Texas', summary: 'Passed away at age 56; service Jan 21, 2019 at Faith Baptist Church, Bokchito; interment Bokchito Cemetery. Source: Family/deaths/IMG_3439.JPG, IMG_3440.JPG, IMG_3441.JPG.', geoLabel: 'Denison, TX' },
		],
	},
	{
		slugTail: 'sherrie-ingram-mcgee',
		name: 'Sherrie McGee',
		gender: 'female',
		summary:
			'**Sherrie D. (Ingram) McGee** of Bokchito, Oklahoma — daughter of **James ("Mickey") Ingram** and **Linda (Robinson) Ingram**; niece of **Gary Ray ("Goober") Robinson**. Married **Jimmy Layne ("Jim") McGee** on **17 May 1985** in Bokchito, Oklahoma. Mother of **Whitney (McGee) Harrison**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3440.JPG`, `IMG_3502.JPG`, `IMG_3446.JPG`, `IMG_3431.JPG`.',
		aliases: ['Sherrie Ingram', 'Sherrie D. McGee'],
		digests: [d('IMG_3440.JPG'), d('IMG_3502.JPG'), d('IMG_3446.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3440.JPG'), srcPath('IMG_3502.JPG')],
		locations: [{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'joe-mcgee-bryan-county',
		name: 'Joe McGee',
		gender: 'male',
		summary:
			'**Joe McGee** of Boswell / Utica / Durant, Oklahoma — son of **W.A. McGee** and **Jennie Lynn (Howard) McGee**; grandson of **Oscar Claude & Laura E. McGee**; brother of **Jimmy Layne McGee** (1962–2019). Married **Carol**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3440.JPG`, `IMG_3446.JPG`, `IMG_3431.JPG`.',
		digests: [d('IMG_3440.JPG'), d('IMG_3446.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3440.JPG'), srcPath('IMG_3446.JPG')],
		locations: [
			{ raw: 'Boswell, OK', city: 'Boswell', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Utica, OK', city: 'Utica', state: 'OK', country: 'US', role: 'associated' },
		],
	},
	{
		slugTail: 'whitney-harrison',
		name: 'Whitney Harrison',
		gender: 'female',
		summary:
			'**Whitney Dee (McGee) Harrison** of Bokchito, Oklahoma — daughter of **Jimmy Layne McGee** and **Sherrie (Ingram) McGee**; granddaughter of **W.A. & Jennie Lynn McGee**; great-granddaughter of **Laura E. McGee**. Married **Mark Harrison**; sons Colt Wesley Harrison and Remington Layne Harrison (both preceded Jimmy Layne McGee in death).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3440.JPG`, `IMG_3446.JPG`, `IMG_3431.JPG`, `IMG_3502.JPG`.',
		aliases: ['Whitney McGee', 'Whitney Dee McGee'],
		digests: [d('IMG_3440.JPG'), d('IMG_3446.JPG'), d('IMG_3431.JPG'), d('IMG_3502.JPG')],
		sources: [srcPath('IMG_3440.JPG')],
		locations: [{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'j-d-mcgee',
		name: 'J.D. McGee',
		gender: 'male',
		summary:
			'**J.D. McGee** of Bokchito, Oklahoma — grandson of **W.A. McGee** and **Jennie Lynn McGee**; great-grandson of **Laura E. McGee**; nephew of **Jimmy Layne McGee**. Preceded Jimmy Layne McGee in death prior to January 2019.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3440.JPG`, `IMG_3446.JPG`, `IMG_3431.JPG`.',
		digests: [d('IMG_3440.JPG'), d('IMG_3446.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3440.JPG'), srcPath('IMG_3446.JPG')],
		locations: [{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'terry-mcgee',
		name: 'Terry McGee',
		gender: 'male',
		summary:
			'**Terry McGee** of Ardmore, Oklahoma — son of **R.L. "Hopper" McGee** and **Aretta Sue (Metcalf) McGee**; grandson of **Oscar Claude & Laura E. McGee**. Married **Rita**; brother of **Nancy McGee** and **Roy Earnest McGee**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3434.JPG`, `IMG_3443.JPG`, `IMG_3431.JPG`, `IMG_1270.JPG`, `IMG_3499.JPG`.',
		digests: [d('IMG_3434.JPG'), d('IMG_3443.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3434.JPG'), srcPath('IMG_3443.JPG')],
		locations: [{ raw: 'Ardmore, OK', city: 'Ardmore', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'nancy-mcgee-ardmore',
		name: 'Nancy McGee',
		gender: 'female',
		summary:
			'**Nancy McGee** of Ardmore, Oklahoma — daughter of **R.L. "Hopper" McGee** and **Aretta Sue (Metcalf) McGee**; granddaughter of **Oscar Claude & Laura E. McGee**; sister of **Terry McGee** and **Roy Earnest McGee**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3434.JPG`, `IMG_3443.JPG`, `IMG_3431.JPG`.',
		digests: [d('IMG_3434.JPG'), d('IMG_3443.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3434.JPG'), srcPath('IMG_3443.JPG')],
		locations: [{ raw: 'Ardmore, OK', city: 'Ardmore', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'roy-earnest-mcgee',
		name: 'Roy Earnest McGee',
		gender: 'male',
		summary:
			'**Roy Earnest McGee** (also spelled `Roy Ernest McGee`) — son of **R.L. "Hopper" McGee** and **Aretta Sue (Metcalf) McGee**. Preceded both parents in death prior to August 2017.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3434.JPG`, `IMG_3443.JPG`.',
		aliases: ['Roy Ernest McGee'],
		digests: [d('IMG_3434.JPG'), d('IMG_3443.JPG')],
		sources: [srcPath('IMG_3434.JPG'), srcPath('IMG_3443.JPG')],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'roy-earl-metcalf',
		name: 'Roy Earl Metcalf',
		gender: 'male',
		summary:
			'**Roy Earl Metcalf** — husband of **Fay (Reasor) Metcalf**; father of **Aretta Sue (Metcalf) McGee** (1942–2017) and **Mary England**. Preceded Sue McGee in death prior to August 2017.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3443.JPG`, `IMG_3434.JPG`.',
		aliases: ['Earl Metcalf'],
		digests: [d('IMG_3443.JPG'), d('IMG_3434.JPG')],
		sources: [srcPath('IMG_3443.JPG')],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'fay-reasor-metcalf',
		name: 'Fay Metcalf',
		gender: 'female',
		summary:
			'**Fay (Reasor) Metcalf** — wife of **Roy Earl Metcalf**; mother of **Aretta Sue (Metcalf) McGee** (1942–2017) and **Mary England**. Preceded Sue McGee in death prior to August 2017.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3443.JPG`, `IMG_3434.JPG`.',
		aliases: ['Fay (Reasor) Metcalf'],
		digests: [d('IMG_3443.JPG'), d('IMG_3434.JPG')],
		sources: [srcPath('IMG_3443.JPG')],
		metadataExtra: { deceased: true, maidenName: 'Reasor' },
	},
	{
		slugTail: 'gay-blevins',
		name: 'Gay Blevins',
		gender: 'female',
		summary:
			'**Gay (McGee) Blevins** of Melissa / Allen, Texas — daughter of **Willard "Bill" McGee** and **Darlene McGee**; granddaughter of **Oscar Claude & Laura E. McGee**. Married **Kevin Blevins**; children Rebecca ("Becca") and Kristopher ("Kris") Blevins.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3438.JPG`, `IMG_3431.JPG`.',
		digests: [d('IMG_3438.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3438.JPG')],
		locations: [
			{ raw: 'Melissa, TX', city: 'Melissa', state: 'TX', country: 'US', role: 'residence' },
			{ raw: 'Allen, TX', city: 'Allen', state: 'TX', country: 'US', role: 'associated' },
		],
	},
	{
		slugTail: 'ginger-frizzell',
		name: 'Ginger Frizzell',
		gender: 'female',
		summary:
			'**Ginger (McGee) Frizzell** of Springtown / Euless, Texas — daughter of **Willard "Bill" McGee** and **Darlene McGee**; granddaughter of **Oscar Claude & Laura E. McGee**. Married **Bradford ("Brad") Frizzell**; sons Joe Hinojosa Jr., Cooper, Willard/Hoyt, and Gus Frizzell.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3438.JPG`, `IMG_3431.JPG`.',
		aliases: ['Ginger Frizzel'],
		digests: [d('IMG_3438.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3438.JPG')],
		locations: [
			{ raw: 'Springtown, TX', city: 'Springtown', state: 'TX', country: 'US', role: 'residence' },
			{ raw: 'Euless, TX', city: 'Euless', state: 'TX', country: 'US', role: 'associated' },
		],
	},
	{
		slugTail: 'andy-l-lynn',
		name: 'Andy L. Lynn',
		gender: 'male',
		summary:
			'**Andy L. Lynn**, father of **Laura E. (Lynn) McGee** (1910–2002) with **Millie (Turney) Lynn** of Albany, Oklahoma. Great-great-grandfather (adoptive line) of **Timothy Duane Adams**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3431.JPG`.',
		digests: [d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3431.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'millie-turney-lynn',
		name: 'Millie Lynn',
		gender: 'female',
		summary:
			'**Millie (Turney) Lynn**, mother of **Laura E. (Lynn) McGee** (1910–2002) with **Andy L. Lynn** of Albany, Oklahoma. Great-great-grandmother (adoptive line) of **Timothy Duane Adams**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3431.JPG`.',
		aliases: ['Millie (Turney) Lynn', 'Millie Turney'],
		digests: [d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3431.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true, maidenName: 'Turney' },
	},
	{
		slugTail: 'bryan-howard',
		name: 'Bryan Howard',
		gender: 'male',
		summary:
			'**Bryan Howard**, father of **Jennie Lynn (Howard) McGee** and father-in-law of **W.A. McGee**; husband of **Vivian Howard** of Calera, Oklahoma. Preceded W.A. McGee in death prior to October 1998.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3446.JPG`.',
		digests: [d('IMG_3446.JPG')],
		sources: [srcPath('IMG_3446.JPG')],
		locations: [{ raw: 'Calera, OK', city: 'Calera', state: 'OK', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'vivian-howard',
		name: 'Vivian Howard',
		gender: 'female',
		summary:
			'**Vivian Howard** of Calera, Oklahoma — mother of **Jennie Lynn (Howard) McGee** and mother-in-law of **W.A. McGee** (named as survivor in W.A. McGee\'s October 1998 obituary).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3446.JPG`.',
		digests: [d('IMG_3446.JPG')],
		sources: [srcPath('IMG_3446.JPG')],
		locations: [{ raw: 'Calera, OK', city: 'Calera', state: 'OK', country: 'US', role: 'residence' }],
	},

	// =========================================================================
	// C. NEW PROFILES — ADAMS / HENDERSON / ROBINSON / BROWN / DRY LINE
	// =========================================================================
	{
		slugTail: 'aurilla-loretta-adams',
		name: 'Aurilla Loretta Adams',
		gender: 'female',
		familyRelationToUser: 'great-grandmother',
		summary:
			'**Aurilla Loretta (Garland) Adams** (spelled `Arillia (Garland) Adams`, `Auralla Loretta (Garland) Adams`, and `Aurilla Adams` across children\'s obituaries) — wife of **Grover Cleveland Adams** and mother of **Grover A. ("G.A.") Adams** (1917–2008), **Bennie McCurtain ("Bennie M.") Adams** (1922–2006), **Lucretia Loretta Adams** (1928–2019), **Nora Katherine Brown**, and **Noweta Skinner**.\n\n' +
			'**User relation:** **Adoptive paternal great-grandmother** of **Timothy Duane Adams** (mother of Bennie McCurtain Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3504.JPG`, `IMG_3512.JPG`, `IMG_3498.JPG`, `IMG_3507.JPG`.',
		aliases: ['Arillia Adams', 'Arillia (Garland) Adams', 'Auralla Loretta Adams', 'Aurilla Adams', 'Aurilla Garland'],
		digests: [d('IMG_3504.JPG'), d('IMG_3512.JPG'), d('IMG_3498.JPG'), d('IMG_3507.JPG')],
		sources: [srcPath('IMG_3504.JPG'), srcPath('IMG_3512.JPG'), srcPath('IMG_3498.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true, maidenName: 'Garland' },
	},
	{
		slugTail: 'mary-sapopa-adams',
		name: 'Mary Sapopa Adams',
		startDate: '1900-01-05',
		endDate: '1961',
		gender: 'female',
		summary:
			'**Mary Sapopa Adams** (printed `Mrs. Jary Sapopa Adams` in body text under headline `Rites Held For Mrs. Mary Adams`), born **5 January 1900** in Old Mexico; died at age 61 (~1961) in a Durant/Bryan County hospital after an extended illness. Funeral at Murray Funeral Home Chapel (Father Richard Beckman); burial Highland Cemetery, Durant, Oklahoma. Member of the Catholic Church; lived in Bryan County 56 years (518 S. 5th, Durant).\n\n' +
			'Survived by husband **Grover Cleveland Adams**; son Joseph Martinez (Monett, MO); six daughters (Mrs. Ruth Young, Mrs. Louise Humphrey, Mrs. Gloria Cargal, Mrs. Beta England, Mrs. Anita Marr, Mrs. Nora Jeffreys); **stepsons G. A. Adams and Benny Adams**; **stepdaughters Nora Brown, Noweta Skinner (`Skinny` in clipping), and Lucretia Dry**; and mother Mrs. Mary Armandez (Durant).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3526.JPG` (newspaper obituary); `IMG_3512.JPG` (Bennie M. Adams notes predeceased stepmother).',
		aliases: ['Mrs. Mary Adams', 'Mrs. Jary Sapopa Adams'],
		digests: [d('IMG_3526.JPG'), d('IMG_3512.JPG')],
		sources: [srcPath('IMG_3526.JPG')],
		locations: [
			{ raw: 'Mexico', city: null, state: null, country: 'MX', role: 'birthplace' },
			{ raw: '518 S. 5th, Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1900-01-05', title: 'Born in Mexico', summary: 'Born January 5, 1900 in Old Mexico; lived in Bryan County, OK for 56 years. Source: Family/deaths/IMG_3526.JPG.' },
			{ date: '1961', precision: 'year', title: 'Died in Bryan County, Oklahoma (age 61)', summary: 'Died in a local hospital after an extended illness; services by Father Richard Beckman at Murray Funeral Home; burial Highland Cemetery, Durant, OK. Source: Family/deaths/IMG_3526.JPG.', geoLabel: 'Durant, OK' },
		],
	},
	{
		slugTail: 'eza-maye-adams',
		name: 'Eza Maye Adams',
		startDate: '1923-03-31',
		endDate: '2004-12-19',
		gender: 'female',
		summary:
			'**Eza Maye (Cowger) Adams** (also spelled `Ezza Adams`), born **31 March 1923** in Hugo, Oklahoma; died **19 December 2004** in Hugo, Oklahoma (age 81). Funeral 2:00 p.m. **22 December 2004** at Miller & Miller Funeral Home Chapel, Hugo (Brother Kregg Matson, Sister Cindy Matson); interment Everidge Family Cemetery, Hugo, Oklahoma.\n\n' +
			'Second wife of **Bennie McCurtain ("Bennie M.") Adams** (married **October 1991** in Hugo, Oklahoma).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3505.JPG`, `IMG_3506.JPG` (Eza Maye Adams funeral folder); `IMG_3512.JPG` (Bennie M. Adams).',
		aliases: ['Ezza Adams', 'Ezza Cowger', 'Eza Maye Cowger'],
		digests: [d('IMG_3505.JPG'), d('IMG_3506.JPG'), d('IMG_3512.JPG')],
		sources: [srcPath('IMG_3505.JPG'), srcPath('IMG_3506.JPG')],
		locations: [
			{ raw: 'Hugo, OK', city: 'Hugo', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Hugo, OK', city: 'Hugo', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1923-03-31', title: 'Born in Hugo, Oklahoma', summary: 'Born March 31, 1923 in Hugo, OK. Source: Family/deaths/IMG_3506.JPG.', geoLabel: 'Hugo, OK' },
			{ date: '1991-10', precision: 'month', title: 'Married Bennie McCurtain Adams', summary: 'Married Bennie McCurtain Adams in Hugo, OK. Source: Family/deaths/IMG_3512.JPG.', geoLabel: 'Hugo, OK' },
			{ date: '2004-12-19', title: 'Died in Hugo, Oklahoma', summary: 'Passed away Dec 19, 2004 in Hugo, OK; services Dec 22, 2004 at Miller & Miller Funeral Home; interment Everidge Family Cemetery, Hugo, OK. Source: Family/deaths/IMG_3505.JPG, IMG_3506.JPG.', geoLabel: 'Hugo, OK' },
		],
	},
	{
		slugTail: 'laurie-janet-henderson',
		name: 'Laurie Janet Henderson',
		startDate: '1950-06-28',
		endDate: '2020-06-23',
		gender: 'female',
		familyRelationToUser: 'aunt',
		summary:
			'**Laurie Janet (Adams) Henderson**, born **28 June 1950** in Durant, Oklahoma, to **Bennie McCurtain ("Bennie M.") Adams** and **Rufene (McGee) Adams**; died **23 June 2020** at her home in Calera, Oklahoma (age 69). Funeral 2:00 p.m. **27 June 2020** at Calera First Baptist Church (Pastor Jacob Toews; Brown\'s Funeral Service); interment Rose Hill Cemetery, Calera, Oklahoma.\n\n' +
			'Raised in Albany; lived most of her life in Calera; childcare worker; member of First Baptist Church in Calera and honorary 4-H Alumni. Married **Willard "Dusty" Henderson**. Mother of **Shelly Henderson**, **Curtis Eudene Henderson** (wife Laura Faye Malone), and **Eugene Henderson** (wife Belinda). Grandmother of **Zachary Ryan Henderson** (1997–2016), Caroline Bennett, Dakota Hammond, Cameron Hammond, Marina Henderson, and Lariatt Henderson. Sister of **Bennie Clinton Adams** and **Kim (Adams) Robinson**.\n\n' +
			'**User relation:** **Adoptive paternal aunt** of **Timothy Duane Adams** (sister of Bennie Clinton Adams; Timmy Adams served as pallbearer).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3487.JPG`, `IMG_3488.JPG` (Laurie Henderson funeral folder); `IMG_3512.JPG`, `IMG_3483.JPG`, `IMG_3502.JPG`, `IMG_3431.JPG`.',
		aliases: ['Laurie Henderson', 'Laurie J. Henderson', 'Laurie Janet Adams'],
		digests: [d('IMG_3487.JPG'), d('IMG_3488.JPG'), d('IMG_3512.JPG'), d('IMG_3483.JPG'), d('IMG_3502.JPG')],
		sources: [srcPath('IMG_3487.JPG'), srcPath('IMG_3488.JPG')],
		locations: [
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Calera, OK', city: 'Calera', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1950-06-28', title: 'Born in Durant, Oklahoma', summary: 'Born Laurie Janet Adams to Bennie and Rufene (McGee) Adams in Durant, OK. Source: Family/deaths/IMG_3487.JPG.', geoLabel: 'Durant, OK' },
			{ date: '2020-06-23', title: 'Died in Calera, Oklahoma', summary: 'Passed away at home in Calera, OK; funeral June 27, 2020 at Calera First Baptist Church (Pastor Jacob Toews); interment Rose Hill Cemetery, Calera, OK. Source: Family/deaths/IMG_3487.JPG, IMG_3488.JPG.', geoLabel: 'Calera, OK' },
		],
	},
	{
		slugTail: 'earla-mae-henderson',
		name: 'Earla Mae Henderson',
		startDate: '1926-06-14',
		endDate: '2012-04-10',
		gender: 'female',
		summary:
			'**Earla Mae (Evans) Henderson**, born **14 June 1926** in Denison, Texas, to **M. P. "Stumpy" Evans** and **Florence Mae (Webster) Evans**; died **10 April 2012** in Hugo, Oklahoma (age 85), resident of Finley, Oklahoma. Memorial service 2:00 p.m. **15 April 2012** at Mills & Coffey Chapel, Antlers, Oklahoma (Rev. Jarvis Smith); interment Dela Cemetery, Dela Community, Oklahoma.\n\n' +
			'Worked in a WWII defense plant in Renton, Washington after graduating high school (1944), for the City of Calera, Pushmataha County District Attorney\'s office, and owned/operated Evans DX station in Finley. Married **W.E. "Mutt" Henderson** on **19 July 1947** in Durant, Oklahoma. Mother of **Willard "Dusty" Henderson** (wife Laurie) and **Linda Lou Alexander** (husband Roger Alexander). Sister of Wanda Guiou.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3517.JPG`, `IMG_3518.JPG` (Earla Mae Henderson funeral folder).',
		aliases: ['Earla Mae Evans'],
		digests: [d('IMG_3517.JPG'), d('IMG_3518.JPG')],
		sources: [srcPath('IMG_3517.JPG'), srcPath('IMG_3518.JPG')],
		locations: [
			{ raw: 'Denison, TX', city: 'Denison', state: 'TX', country: 'US', role: 'birthplace' },
			{ raw: 'Finley, OK', city: 'Finley', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Hugo, OK', city: 'Hugo', state: 'OK', country: 'US', role: 'associated' },
			{ raw: 'Calera, OK', city: 'Calera', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1926-06-14', title: 'Born in Denison, Texas', summary: 'Born Earla Mae Evans to M.P. "Stumpy" and Florence Mae (Webster) Evans. Source: Family/deaths/IMG_3518.JPG.', geoLabel: 'Denison, TX' },
			{ date: '1944', precision: 'year', title: 'Worked in Renton, Washington defense plant', summary: 'Worked in a defense plant in Renton, WA after high school graduation in 1944. Source: Family/deaths/IMG_3518.JPG.', geoLabel: 'Renton, WA' },
			{ date: '1947-07-19', title: 'Married W.E. "Mutt" Henderson', summary: 'Married W.E. "Mutt" Henderson in Durant, Oklahoma. Source: Family/deaths/IMG_3518.JPG.', geoLabel: 'Durant, OK' },
			{ date: '2012-04-10', title: 'Died in Hugo, Oklahoma', summary: 'Passed away at age 85; memorial service April 15, 2012 at Mills & Coffey Chapel, Antlers, OK; interment Dela Cemetery. Source: Family/deaths/IMG_3517.JPG, IMG_3518.JPG.', geoLabel: 'Hugo, OK' },
		],
	},
	{
		slugTail: 'w-e-mutt-henderson',
		name: 'W.E. Mutt Henderson',
		gender: 'male',
		summary:
			'**W.E. "Mutt" Henderson** — married **Earla Mae Evans** on **19 July 1947** in Durant, Oklahoma; father of **Willard "Dusty" Henderson** and **Linda Lou Alexander**. Preceded Earla Mae Henderson in death prior to April 2012.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3518.JPG`.',
		aliases: ['Mutt Henderson', 'W.E. "Mutt" Henderson'],
		digests: [d('IMG_3518.JPG')],
		sources: [srcPath('IMG_3518.JPG')],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'curtis-eudene-henderson',
		name: 'Curtis Eudene Henderson',
		gender: 'male',
		summary:
			'**Curtis Eudene Henderson** of Utica, Oklahoma — son of **Willard "Dusty" Henderson** and **Laurie Janet (Adams) Henderson**; grandson of **Bennie McCurtain & Rufene Adams** and **W.E. & Earla Mae Henderson**; first cousin of **Timothy Duane Adams**. Married **Laura Faye Malone**; father of **Zachary Ryan Henderson** (1997–2016).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3483.JPG`, `IMG_3487.JPG`, `IMG_3512.JPG`, `IMG_3518.JPG`, `IMG_3431.JPG`, `IMG_3502.JPG`.',
		aliases: ['Curtis Henderson'],
		digests: [d('IMG_3483.JPG'), d('IMG_3487.JPG'), d('IMG_3512.JPG'), d('IMG_3518.JPG')],
		sources: [srcPath('IMG_3483.JPG'), srcPath('IMG_3487.JPG')],
		locations: [{ raw: 'Utica, OK', city: 'Utica', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'laura-faye-henderson',
		name: 'Laura Faye Henderson',
		gender: 'female',
		summary:
			'**Laura Faye (Malone) Henderson** of Utica, Oklahoma — daughter of Ronnie and Dellena Malone of Albany; wife of **Curtis Eudene Henderson**; mother of **Zachary Ryan Henderson** (1997–2016).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3483.JPG`, `IMG_3487.JPG`, `IMG_3512.JPG`, `IMG_3518.JPG`.',
		aliases: ['Laura Henderson', 'Laura Faye Malone'],
		digests: [d('IMG_3483.JPG'), d('IMG_3487.JPG')],
		sources: [srcPath('IMG_3483.JPG')],
		locations: [{ raw: 'Utica, OK', city: 'Utica', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'eugene-henderson',
		name: 'Eugene Henderson',
		gender: 'male',
		summary:
			'**Eugene Henderson** of Calera / Albany, Oklahoma — son of **Willard "Dusty" Henderson** and **Laurie Janet (Adams) Henderson**; grandson of **Bennie McCurtain & Rufene Adams**; first cousin of **Timothy Duane Adams**. Wife Belinda (earlier Jennifer).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3487.JPG`, `IMG_3483.JPG`, `IMG_3512.JPG`, `IMG_3518.JPG`, `IMG_3431.JPG`.',
		digests: [d('IMG_3487.JPG'), d('IMG_3483.JPG'), d('IMG_3512.JPG'), d('IMG_3518.JPG')],
		sources: [srcPath('IMG_3487.JPG'), srcPath('IMG_3483.JPG')],
		locations: [
			{ raw: 'Calera, OK', city: 'Calera', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' },
		],
	},
	{
		slugTail: 'shelly-henderson',
		name: 'Shelly Henderson',
		gender: 'female',
		summary:
			'**Shelly Henderson** of Calera, Oklahoma — daughter of **Willard "Dusty" Henderson** and **Laurie Janet (Adams) Henderson**; granddaughter of **Bennie McCurtain & Rufene Adams**; first cousin of **Timothy Duane Adams**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3487.JPG`, `IMG_3483.JPG`, `IMG_3512.JPG`, `IMG_3518.JPG`, `IMG_3431.JPG`.',
		digests: [d('IMG_3487.JPG'), d('IMG_3483.JPG'), d('IMG_3512.JPG'), d('IMG_3518.JPG')],
		sources: [srcPath('IMG_3487.JPG'), srcPath('IMG_3483.JPG')],
		locations: [{ raw: 'Calera, OK', city: 'Calera', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'zachary-ryan-henderson',
		name: 'Zachary Ryan Henderson',
		startDate: '1997-10-13',
		endDate: '2016-09-01',
		gender: 'male',
		summary:
			'**Zachary Ryan Henderson**, born **13 October 1997** in Durant, Oklahoma, to **Curtis Eudene Henderson** and **Laura Faye (Malone) Henderson**; died **1 September 2016** at his home in Utica, Oklahoma (age 18). Celebration of Life 2:00 p.m. **10 September 2016** at Bennington High School Gymnasium (Pastor Jay Perry; Brown\'s Funeral Service); interment Bokchito Cemetery, Bokchito, Oklahoma.\n\n' +
			'Attended Calera, Rock Creek, and Bennington schools; member of FFA; worked at Choctaw Casino. Grandson of **Willard "Dusty" & Laurie Janet (Adams) Henderson** and Ronnie & Dellena Malone. Siblings: Dakota Hammond, Cameron Hammond, Caleb Phillips, and Caroline Bennett.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3483.JPG`, `IMG_3484.JPG` (Zachary Henderson funeral folder); `IMG_3487.JPG`, `IMG_3512.JPG`, `IMG_3518.JPG`, `IMG_3431.JPG`.',
		aliases: ['Zachary Henderson', 'Zackery Henderson'],
		digests: [d('IMG_3483.JPG'), d('IMG_3484.JPG'), d('IMG_3487.JPG'), d('IMG_3512.JPG'), d('IMG_3518.JPG')],
		sources: [srcPath('IMG_3483.JPG'), srcPath('IMG_3484.JPG')],
		locations: [
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Utica, OK', city: 'Utica', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1997-10-13', title: 'Born in Durant, Oklahoma', summary: 'Born to Curtis Eudene and Laura Faye (Malone) Henderson in Durant, OK. Source: Family/deaths/IMG_3483.JPG.', geoLabel: 'Durant, OK' },
			{ date: '2016-09-01', title: 'Died in Utica, Oklahoma (age 18)', summary: 'Passed away at home in Utica, OK; Celebration of Life Sept 10, 2016 at Bennington High School Gymnasium (Pastor Jay Perry); Bokchito Cemetery. Source: Family/deaths/IMG_3483.JPG, IMG_3484.JPG.', geoLabel: 'Utica, OK' },
		],
	},
	{
		slugTail: 'kim-robinson',
		name: 'Kim Robinson',
		gender: 'female',
		familyRelationToUser: 'aunt',
		summary:
			'**Kim (Adams) Robinson** of Bokchito / Albany, Oklahoma — daughter of **Bennie McCurtain ("Bennie M.") Adams** and **Rufene (McGee) Adams**; granddaughter of **Oscar Claude & Laura E. McGee**; sister of **Bennie Clinton Adams** and **Laurie Janet (Adams) Henderson**.\n\n' +
			'Married **Gary Ray ("Goober") Robinson** (1956–2006) on **22 December 1982** in Bennington, Oklahoma. Mother of **Ashley (Robinson) Beagle** (husband Jarret Beagle; granddaughter Karlie Michele Beagle).\n\n' +
			'**User relation:** **Adoptive paternal aunt** of **Timothy Duane Adams** (sister of Bennie Clinton Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3502.JPG` (Gary Robinson); `IMG_3512.JPG` (Bennie M. Adams); `IMG_3487.JPG` (Laurie Henderson); `IMG_3431.JPG` (Laura E. McGee).',
		aliases: ['Kim Adams'],
		digests: [d('IMG_3502.JPG'), d('IMG_3512.JPG'), d('IMG_3487.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3502.JPG'), srcPath('IMG_3512.JPG')],
		locations: [
			{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' },
		],
	},
	{
		slugTail: 'gary-ray-robinson',
		name: 'Gary Ray Robinson',
		startDate: '1956-07-19',
		endDate: '2006-11-11',
		gender: 'male',
		familyRelationToUser: 'uncle-by-marriage',
		summary:
			'**Gary Ray ("Goober") Robinson**, born **19 July 1956** in Durant, Oklahoma, to **James Marshall Robinson** and **Beulah Mae (Mock) Robinson**; died **11 November 2006** in Bokchito, Oklahoma (age 50). Funeral 10:00 a.m. **15 November 2006** at First Baptist Church, Bokchito (Rev. Jackie Robinson; Coffey–Murray Funeral Home); burial Highland Cemetery, Durant, Oklahoma.\n\n' +
			'Self-employed mechanic and wrecker service operator; member of First Baptist Church of Bokchito. Married **Kim Adams** (sister of **Bennie Clinton Adams** — uncle by marriage of **Timothy Duane Adams**, who is named in the obituary as nephew `Tim Adams of Dallas, Texas`) on **22 December 1982** in Bennington, Oklahoma. Father of **Ashley (Robinson) Beagle** (husband Jarret Beagle; granddaughter Karlie Michele Beagle). Siblings: **James Michael Robinson** (Mead, OK) and **Linda (Robinson) Ingram** (husband James "Mickey" Ingram, Bokchito, OK).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3501.JPG`, `IMG_3502.JPG` (Gary Robinson funeral folder); `IMG_3512.JPG`, `IMG_3487.JPG`.',
		aliases: ['Gary "Goober" Robinson', 'Gary (Goober) Robinson', 'Goober Robinson', 'Gary Robinson'],
		digests: [d('IMG_3501.JPG'), d('IMG_3502.JPG'), d('IMG_3512.JPG'), d('IMG_3487.JPG')],
		sources: [srcPath('IMG_3501.JPG'), srcPath('IMG_3502.JPG')],
		locations: [
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1956-07-19', title: 'Born in Durant, Oklahoma', summary: 'Born to James Marshall and Beulah Mae (Mock) Robinson in Durant, OK. Source: Family/deaths/IMG_3502.JPG.', geoLabel: 'Durant, OK' },
			{ date: '1982-12-22', title: 'Married Kim Adams', summary: 'Married Kim Adams in Bennington, Oklahoma. Source: Family/deaths/IMG_3502.JPG.', geoLabel: 'Bennington, OK' },
			{ date: '2006-11-11', title: 'Died in Bokchito, Oklahoma', summary: 'Passed away at age 50 in Bokchito, OK; funeral Nov 15, 2006 at First Baptist Church, Bokchito (Rev. Jackie Robinson; Coffey-Murray); Highland Cemetery, Durant, OK. Source: Family/deaths/IMG_3501.JPG, IMG_3502.JPG.', geoLabel: 'Bokchito, OK' },
		],
	},
	{
		slugTail: 'ashley-beagle',
		name: 'Ashley Beagle',
		gender: 'female',
		summary:
			'**Ashley (Robinson) Beagle** of Bokchito / Albany, Oklahoma — daughter of **Gary Ray ("Goober") Robinson** and **Kim (Adams) Robinson**; granddaughter of **Bennie McCurtain & Rufene Adams**; first cousin of **Timothy Duane Adams**. Married **Jarret Beagle**; daughter Karlie Michele Beagle.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3502.JPG`, `IMG_3512.JPG`, `IMG_3431.JPG`.',
		aliases: ['Ashley Robinson'],
		digests: [d('IMG_3502.JPG'), d('IMG_3512.JPG'), d('IMG_3431.JPG')],
		sources: [srcPath('IMG_3502.JPG')],
		locations: [{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'linda-ingram',
		name: 'Linda Ingram',
		gender: 'female',
		summary:
			'**Linda (Robinson) Ingram** of Bokchito, Oklahoma — sister of **Gary Ray ("Goober") Robinson**; wife of **James ("Mickey") Ingram**; mother of **Sherrie (Ingram) McGee** (wife of **Jimmy Layne McGee**).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3502.JPG`, `IMG_3440.JPG`.',
		aliases: ['Linda Robinson'],
		digests: [d('IMG_3502.JPG'), d('IMG_3440.JPG')],
		sources: [srcPath('IMG_3502.JPG'), srcPath('IMG_3440.JPG')],
		locations: [{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'james-mickey-ingram',
		name: 'James Mickey Ingram',
		gender: 'male',
		summary:
			'**James ("Mickey") Ingram** of Bokchito, Oklahoma — husband of **Linda (Robinson) Ingram**; father of **Sherrie (Ingram) McGee** and father-in-law of **Jimmy Layne McGee**; pallbearer for W.A. McGee (1998).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3440.JPG`, `IMG_3502.JPG`, `IMG_3447.JPG`.',
		aliases: ['Mickey Ingram', 'James (Mickey) Ingram'],
		digests: [d('IMG_3440.JPG'), d('IMG_3502.JPG'), d('IMG_3447.JPG')],
		sources: [srcPath('IMG_3440.JPG'), srcPath('IMG_3502.JPG')],
		locations: [{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'lucretia-loretta-adams',
		name: 'Lucretia Loretta Adams',
		startDate: '1928-02-25',
		endDate: '2019-11-20',
		gender: 'female',
		familyRelationToUser: 'great-aunt',
		summary:
			'**Lucretia Loretta Adams** (also known as **Lucretia Dry** and **Lucretia Burkhead**), born **25 February 1928** in Bokchito, Oklahoma, to **Grover Cleveland Adams** and **Aurilla Loretta (Garland) Adams**; died **20 November 2019** (age 91), resident of Durant, Oklahoma. *(Note: a short newspaper notice `IMG_3507.JPG` misprinted her birth date as Sept. 6, 1944 while still stating age 91; her funeral folder `IMG_3497.JPG` gives February 25, 1928 – November 20, 2019.)*\n\n' +
			'**Education & career:** Attended **Goodland Indian School** in Hugo; Southeastern State University (Durant); B.S. in Education from Northeastern State University (Tahlequah); M.A. in Counseling from Southeastern State University. Worked as a Teacher, Counselor, and **Title VI Director at Bacone College** in Muskogee, Oklahoma. Member of the Muskogee Quilting Guild.\n\n' +
			'**Family:** Sister of **Bennie McCurtain ("Bennie M.") Adams**, **Grover A. ("G.A.") Adams**, **Nora Katherine Brown**, and **Noweta Skinner**. Mother of Linda Booker, Ernest Dry Jr. (Pearl), James Dry (LaDona), Doug Dry (Pat), Edward Dry (Stacey), Joe Dry (Shelly), and Kathy Dry (23 grandchildren, 32 great-grandchildren).\n\n' +
			'**User relation:** Great-aunt of **Timothy Duane Adams** (sister of adoptive paternal grandfather Bennie McCurtain Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3497.JPG`, `IMG_3498.JPG`, `IMG_3507.JPG` (Lucretia Adams funeral folder & clipping); `IMG_3512.JPG`, `IMG_3504.JPG`, `IMG_3526.JPG`.',
		aliases: ['Lucretia Adams', 'Lucretia Burkhead', 'Lucretia Dry'],
		digests: [d('IMG_3497.JPG'), d('IMG_3498.JPG'), d('IMG_3507.JPG'), d('IMG_3512.JPG'), d('IMG_3504.JPG'), d('IMG_3526.JPG')],
		sources: [srcPath('IMG_3497.JPG'), srcPath('IMG_3498.JPG'), srcPath('IMG_3507.JPG')],
		locations: [
			{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Muskogee, OK', city: 'Muskogee', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1928-02-25', title: 'Born in Bokchito, Oklahoma', summary: 'Born to Grover Cleveland and Aurilla Adams in Bokchito, OK; attended Goodland Indian School in Hugo. Source: Family/deaths/IMG_3497.JPG, IMG_3498.JPG.', geoLabel: 'Bokchito, OK' },
			{ date: '2019-11-20', title: 'Died (age 91)', summary: 'Passed away Nov 20, 2019; former Teacher, Counselor, and Title VI Director at Bacone College (Muskogee). Source: Family/deaths/IMG_3497.JPG, IMG_3498.JPG, IMG_3507.JPG.', geoLabel: 'Durant, OK' },
		],
	},
	{
		slugTail: 'noweta-skinner',
		name: 'Noweta Skinner',
		gender: 'female',
		familyRelationToUser: 'great-aunt',
		summary:
			'**Noweta (Adams) Skinner** of Muskogee, Oklahoma (formerly Daingerfield, Texas) — daughter of **Grover Cleveland Adams** and **Aurilla Loretta (Garland) Adams**; stepdaughter of **Mary Sapopa Adams**. Sister of **Bennie McCurtain Adams**, **Grover A. ("G.A.") Adams**, **Lucretia Loretta Adams**, and **Nora Katherine Brown**. Survived Bennie M. Adams (July 2006) and preceded G.A. Adams in death (prior to January 2008).\n\n' +
			'**User relation:** Great-aunt of **Timothy Duane Adams** (sister of adoptive paternal grandfather Bennie McCurtain Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3512.JPG`, `IMG_3504.JPG`, `IMG_3498.JPG`, `IMG_3526.JPG`.',
		aliases: ['Noweta Adams', 'Mrs. Noweta Skinny'],
		digests: [d('IMG_3512.JPG'), d('IMG_3504.JPG'), d('IMG_3498.JPG'), d('IMG_3526.JPG')],
		sources: [srcPath('IMG_3512.JPG'), srcPath('IMG_3504.JPG')],
		locations: [
			{ raw: 'Muskogee, OK', city: 'Muskogee', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Daingerfield, TX', city: 'Daingerfield', state: 'TX', country: 'US', role: 'associated' },
		],
		metadataExtra: { deceased: true, maidenName: 'Adams' },
	},
	{
		slugTail: 'nora-katherine-brown',
		name: 'Nora Katherine Brown',
		gender: 'female',
		familyRelationToUser: 'great-aunt',
		summary:
			'**Nora Katherine (Adams) Brown** (also spelled `Nora Kathryn Brown` / `Nora K. (Adams) Brown`) of Bennington, Oklahoma — daughter of **Grover Cleveland Adams** and **Aurilla Loretta (Garland) Adams**; stepdaughter of **Mary Sapopa Adams**. Sister of **Bennie McCurtain Adams**, **Grover A. ("G.A.") Adams**, **Lucretia Loretta Adams**, and **Noweta Skinner**. Married **Charles M. Brown**; mother of **Milton "Wayne" Brown** (1942–2019) and **Edward Brown**. Preceded Bennie M. Adams in death prior to July 2006.\n\n' +
			'**User relation:** Great-aunt of **Timothy Duane Adams** (sister of adoptive paternal grandfather Bennie McCurtain Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3493.JPG`, `IMG_3512.JPG`, `IMG_3504.JPG`, `IMG_3498.JPG`, `IMG_3526.JPG`.',
		aliases: ['Nora Kathryn Brown', 'Nora K. Brown', 'Nora Brown', 'Nora Katherine Adams'],
		digests: [d('IMG_3493.JPG'), d('IMG_3512.JPG'), d('IMG_3504.JPG'), d('IMG_3498.JPG'), d('IMG_3526.JPG')],
		sources: [srcPath('IMG_3493.JPG'), srcPath('IMG_3512.JPG')],
		locations: [{ raw: 'Bennington, OK', city: 'Bennington', state: 'OK', country: 'US', role: 'residence' }],
		metadataExtra: { deceased: true, maidenName: 'Adams' },
	},
	{
		slugTail: 'charles-m-brown',
		name: 'Charles M. Brown',
		gender: 'male',
		summary:
			'**Charles M. Brown** — husband of **Nora Katherine (Adams) Brown**; father of **Milton "Wayne" Brown** (1942–2019) and **Edward Brown**. Preceded Milton "Wayne" Brown in death prior to June 2019.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3493.JPG`.',
		digests: [d('IMG_3493.JPG')],
		sources: [srcPath('IMG_3493.JPG')],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'patricia-ann-brown',
		name: 'Patricia Ann Brown',
		startDate: '1948-03-12',
		endDate: '2016-04-06',
		gender: 'female',
		summary:
			'**Patricia Ann ("Taters") (White) Brown**, born **12 March 1948** in Snow, Oklahoma, to **Abner White Sr.** and **Alice (Baker) White**; died **6 April 2016** in Denison, Texas (age 68). Graveside service 10:00 a.m. **9 April 2016** at Rosewood Cemetery, Achille, Oklahoma (Bro. Jan Kelly; Brown\'s Funeral Service).\n\n' +
			'Graduated Yuba High School; seamstress and Choctaw Nation Travel Plaza employee; proud of her **Choctaw heritage**. Married **Milton "Wayne" Brown** on **29 July 1967**. Mother of **Johnathan W. ("Jonathan") Brown**. Survived by brother Howard Wayne White (wife Neda, Roberta, OK); preceded by seven siblings.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3485.JPG`, `IMG_3486.JPG` (Patricia Ann Brown funeral folder); `IMG_3493.JPG` (Wayne Brown).',
		aliases: ['Patricia Ann White', 'Taters Brown', 'Patricia A. Brown'],
		digests: [d('IMG_3485.JPG'), d('IMG_3486.JPG'), d('IMG_3493.JPG')],
		sources: [srcPath('IMG_3485.JPG'), srcPath('IMG_3486.JPG')],
		locations: [
			{ raw: 'Snow, OK', city: 'Snow', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Achille, OK', city: 'Achille', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Denison, TX', city: 'Denison', state: 'TX', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1948-03-12', title: 'Born in Snow, Oklahoma', summary: 'Born Patricia Ann White to Abner White Sr. and Alice (Baker) White in Snow, OK. Source: Family/deaths/IMG_3485.JPG.', geoLabel: 'Snow, OK' },
			{ date: '1967-07-29', title: 'Married Milton "Wayne" Brown', summary: 'Married Wayne Brown; son Johnathan W. Brown. Source: Family/deaths/IMG_3493.JPG, IMG_3485.JPG.' },
			{ date: '2016-04-06', title: 'Died in Denison, Texas', summary: 'Passed away at age 68 in Denison, TX; graveside service April 9, 2016 at Rosewood Cemetery, Achille, OK (Brown\'s Funeral Service). Source: Family/deaths/IMG_3485.JPG, IMG_3486.JPG.', geoLabel: 'Denison, TX' },
		],
	},
	{
		slugTail: 'johnathan-w-brown',
		name: 'Johnathan W. Brown',
		gender: 'male',
		summary:
			'**Johnathan W. ("Jonathan" / "John") Brown** — son of **Milton "Wayne" Brown** (1942–2019) and **Patricia Ann ("Taters") (White) Brown** (1948–2016).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3485.JPG`, `IMG_3493.JPG`.',
		aliases: ['Jonathan Brown', 'John Brown'],
		digests: [d('IMG_3485.JPG'), d('IMG_3493.JPG')],
		sources: [srcPath('IMG_3493.JPG'), srcPath('IMG_3485.JPG')],
		locations: [{ raw: 'Achille, OK', city: 'Achille', state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'edward-brown-bryan-county',
		name: 'Edward Brown',
		gender: 'male',
		summary:
			'**Edward Brown** — son of **Charles M. Brown** and **Nora Katherine (Adams) Brown**; brother of **Milton "Wayne" Brown** (1942–2019). Preceded Wayne Brown in death prior to June 2019.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3493.JPG`.',
		digests: [d('IMG_3493.JPG')],
		sources: [srcPath('IMG_3493.JPG')],
		metadataExtra: { deceased: true },
	},

	// =========================================================================
	// D. NEW PROFILES — SMITH / BURLESON / CROUCH / BLACK LINE (ADOPTIVE MATERNAL)
	// =========================================================================
	{
		slugTail: 'weldon-bailey-smith',
		name: 'Weldon Bailey Smith',
		startDate: '1911-03-13',
		endDate: '1979-11-20',
		gender: 'male',
		familyRelationToUser: 'grandfather',
		summary:
			'**Weldon Bailey ("W.B." / "Joe") Smith**, born **13 March 1911** in Baird, Texas; died **20 November 1979** at the hospital in Fredericksburg, Texas (age 68) following an apparent heart attack. Funeral 10:30 a.m. Friday **23 November 1979** at Mason Funeral Home Chapel (Rev. H. L. Bingham assisted by Rev. Paul Smith of Coleman); burial Gooch Cemetery, Mason, Texas.\n\n' +
			'Baptist and carpenter; lived in Mason, Texas since 1945. Married **Adell Josephine Burleson** on **15 October 1931** in Gouldbusk, Texas. Father of **Connie Gale (Smith) Adams**, **Patsy Jo ("Pat") (Smith) Crouch**, **Ronnie Dale Smith**, and **Willene (Smith) Clark** (d. 1991). Siblings: David Lee Smith (Valera), Richard Smith (Brownfield), Bennie Smith (Coleman), Walter Smith (Lubbock), Annie Mae Blanton (Coleman), Dora Bell Boatright (Coleman), and **Lucille (Smith) Black** (Mason).\n\n' +
			'**User relation:** **Adoptive maternal grandfather** of **Timothy Duane Adams** (father of adoptive mother Connie Gale Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3522.JPG` (Joe Smith obituary); `IMG_3510.JPG`, `IMG_3521.JPG`, `IMG_3528.JPG` (Adell Smith); `IMG_3515.JPG`, `IMG_3516.JPG` (Connie Adams); `IMG_3519.JPG`.',
		aliases: ['Weldon B. Smith', 'W.B. Smith', 'W. B. Smith', 'Joe Smith', 'Weldon B. (Joe) Smith'],
		digests: [d('IMG_3522.JPG'), d('IMG_3510.JPG'), d('IMG_3521.JPG'), d('IMG_3515.JPG'), d('IMG_3519.JPG')],
		sources: [srcPath('IMG_3522.JPG'), srcPath('IMG_3515.JPG')],
		locations: [
			{ raw: 'Baird, TX', city: 'Baird', state: 'TX', country: 'US', role: 'birthplace' },
			{ raw: 'Mason, TX', city: 'Mason', state: 'TX', country: 'US', role: 'residence' },
			{ raw: 'Fredericksburg, TX', city: 'Fredericksburg', state: 'TX', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1911-03-13', title: 'Born in Baird, Texas', summary: 'Born March 13, 1911 in Baird, TX. Source: Family/deaths/IMG_3522.JPG.', geoLabel: 'Baird, TX' },
			{ date: '1931-10-15', title: 'Married Adell Josephine Burleson', summary: 'Married Adell Burleson in Gouldbusk, Texas. Source: Family/deaths/IMG_3522.JPG, IMG_3521.JPG.', geoLabel: 'Gouldbusk, TX' },
			{ date: '1945', precision: 'year', title: 'Settled in Mason, Texas', summary: 'Lived in Mason, TX from 1945 onward; worked as a carpenter. Source: Family/deaths/IMG_3522.JPG.', geoLabel: 'Mason, TX' },
			{ date: '1979-11-20', title: 'Died in Fredericksburg, Texas', summary: 'Died at age 68 after an apparent heart attack; services at Mason Funeral Home Chapel (Rev. H. L. Bingham & Rev. Paul Smith); burial Gooch Cemetery, Mason, TX. Source: Family/deaths/IMG_3522.JPG.', geoLabel: 'Fredericksburg, TX' },
		],
	},
	{
		slugTail: 'adell-josephine-smith',
		name: 'Adell Josephine Smith',
		startDate: '1913-12-20',
		endDate: '2004-12-27',
		gender: 'female',
		familyRelationToUser: 'grandmother',
		summary:
			'**Adell Josephine (Burleson) Smith**, born **20 December 1913** in San Angelo, Texas, to **Trox Burleson** and **Lena (Eschberger) Burleson**; died **27 December 2004** in Mason, Texas (age 91). Funeral **30 December 2004** at First Baptist Church in Mason (Pastor Bob Cheatheam; Mason Funeral Home); interment Gooch Cemetery, Mason, Texas. Pallbearers included grandson **Tim Adams**.\n\n' +
			'Married **Weldon Bailey ("W.B." / "Joe") Smith** on **15 October 1931** in Gouldbusk, Texas (he died in 1979). Mother of **Connie Gale (Smith) Adams**, **Patsy Jo ("Pat") (Smith) Crouch**, **Ronnie Dale Smith**, and **Willene (Smith) Clark** (d. 1991). Siblings: Clifton Burleson (Houston, TX), Roy Burleson (deceased), Alene Lippe (Odessa, TX), and Ruth Lippe (Odessa, TX).\n\n' +
			'**User relation:** **Adoptive maternal grandmother** of **Timothy Duane Adams** (mother of adoptive mother Connie Gale Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3510.JPG`, `IMG_3520.JPG`, `IMG_3521.JPG`, `IMG_3528.JPG` (Adell Smith funeral folders & obituaries); `IMG_3515.JPG`, `IMG_3522.JPG`.',
		aliases: ['Adell J. Smith', 'Adell Smith', 'Adell Burleson', 'Adell Josephine Burleson'],
		digests: [d('IMG_3510.JPG'), d('IMG_3520.JPG'), d('IMG_3521.JPG'), d('IMG_3528.JPG'), d('IMG_3515.JPG')],
		sources: [srcPath('IMG_3510.JPG'), srcPath('IMG_3520.JPG'), srcPath('IMG_3521.JPG'), srcPath('IMG_3528.JPG')],
		locations: [
			{ raw: 'San Angelo, TX', city: 'San Angelo', state: 'TX', country: 'US', role: 'birthplace' },
			{ raw: 'Mason, TX', city: 'Mason', state: 'TX', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1913-12-20', title: 'Born in San Angelo, Texas', summary: 'Born Adell Josephine Burleson to Trox and Lena (Eschberger) Burleson in San Angelo, TX. Source: Family/deaths/IMG_3510.JPG, IMG_3521.JPG.', geoLabel: 'San Angelo, TX' },
			{ date: '1931-10-15', title: 'Married Weldon Bailey ("Joe") Smith', summary: 'Married W.B. Smith in Gouldbusk, TX. Source: Family/deaths/IMG_3522.JPG, IMG_3521.JPG.', geoLabel: 'Gouldbusk, TX' },
			{ date: '2004-12-27', title: 'Died in Mason, Texas (age 91)', summary: 'Passed away Dec 27, 2004; service Dec 30, 2004 at First Baptist Church, Mason (Pastor Bob Cheatheam; Mason Funeral Home); burial Gooch Cemetery. Source: Family/deaths/IMG_3510.JPG, IMG_3520.JPG, IMG_3521.JPG, IMG_3528.JPG.', geoLabel: 'Mason, TX' },
		],
	},
	{
		slugTail: 'trox-burleson',
		name: 'Trox Burleson',
		gender: 'male',
		familyRelationToUser: 'great-grandfather',
		summary:
			'**Trox Burleson** — husband of **Lena (Eschberger) Burleson** and father of **Adell Josephine (Burleson) Smith** (1913–2004), Clifton Burleson, Roy Burleson, Alene Lippe, and Ruth Lippe.\n\n' +
			'**User relation:** **Adoptive maternal great-grandfather** of **Timothy Duane Adams**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3510.JPG`, `IMG_3521.JPG`, `IMG_3528.JPG`.',
		digests: [d('IMG_3510.JPG'), d('IMG_3521.JPG'), d('IMG_3528.JPG')],
		sources: [srcPath('IMG_3510.JPG')],
		locations: [{ raw: 'San Angelo, TX', city: 'San Angelo', state: 'TX', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'lena-eschberger-burleson',
		name: 'Lena Burleson',
		gender: 'female',
		familyRelationToUser: 'great-grandmother',
		summary:
			'**Lena (Eschberger) Burleson** — wife of **Trox Burleson** and mother of **Adell Josephine (Burleson) Smith** (1913–2004), Clifton Burleson, Roy Burleson, Alene Lippe, and Ruth Lippe.\n\n' +
			'**User relation:** **Adoptive maternal great-grandmother** of **Timothy Duane Adams**.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3510.JPG`, `IMG_3521.JPG`, `IMG_3528.JPG`.',
		aliases: ['Lena Eschberger Burleson', 'Lena Eschberger'],
		digests: [d('IMG_3510.JPG'), d('IMG_3521.JPG'), d('IMG_3528.JPG')],
		sources: [srcPath('IMG_3510.JPG')],
		locations: [{ raw: 'San Angelo, TX', city: 'San Angelo', state: 'TX', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true, maidenName: 'Eschberger' },
	},
	{
		slugTail: 'ronnie-dale-smith',
		name: 'Ronnie Dale Smith',
		gender: 'male',
		familyRelationToUser: 'uncle',
		summary:
			'**Ronnie Dale Smith** of Pleasanton, Texas (formerly Center, Colorado) — son of **Weldon Bailey ("Joe") Smith** and **Adell Josephine (Burleson) Smith**; brother of **Connie Gale Adams**, **Patsy Jo ("Pat") Crouch**, and **Willene Clark**. Wife **Kay**.\n\n' +
			'**User relation:** **Adoptive maternal uncle** of **Timothy Duane Adams** (brother of Connie Gale Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3515.JPG`, `IMG_3516.JPG`, `IMG_3510.JPG`, `IMG_3521.JPG`, `IMG_3522.JPG`.',
		aliases: ['Ronnie Smith', 'Ronnie D. Smith'],
		digests: [d('IMG_3515.JPG'), d('IMG_3516.JPG'), d('IMG_3510.JPG'), d('IMG_3522.JPG')],
		sources: [srcPath('IMG_3515.JPG'), srcPath('IMG_3522.JPG')],
		locations: [
			{ raw: 'Pleasanton, TX', city: 'Pleasanton', state: 'TX', country: 'US', role: 'residence' },
			{ raw: 'Center, CO', city: 'Center', state: 'CO', country: 'US', role: 'associated' },
		],
	},
	{
		slugTail: 'patsy-jo-crouch',
		name: 'Patsy Jo Crouch',
		gender: 'female',
		familyRelationToUser: 'aunt',
		summary:
			'**Patsy Jo ("Pat") (Smith) Crouch** of Mason, Texas — daughter of **Weldon Bailey ("Joe") Smith** and **Adell Josephine (Burleson) Smith**; sister of **Connie Gale Adams**, **Ronnie Dale Smith**, and **Willene Clark**. Wife of **R. L. Crouch** (1933–2008).\n\n' +
			'**User relation:** **Adoptive maternal aunt** of **Timothy Duane Adams** (sister of Connie Gale Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3522.JPG`, `IMG_3510.JPG`, `IMG_3515.JPG`, `IMG_3516.JPG`, `IMG_3480.JPG`.',
		aliases: ['Pat Crouch', 'Patsy Jo Smith'],
		digests: [d('IMG_3522.JPG'), d('IMG_3510.JPG'), d('IMG_3515.JPG'), d('IMG_3480.JPG')],
		sources: [srcPath('IMG_3522.JPG'), srcPath('IMG_3480.JPG')],
		locations: [{ raw: 'Mason, TX', city: 'Mason', state: 'TX', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'willene-clark',
		name: 'Willene Clark',
		endDate: '1991',
		gender: 'female',
		familyRelationToUser: 'aunt',
		summary:
			'**Willene (Smith) Clark** of Tulsa, Oklahoma — daughter of **Weldon Bailey ("Joe") Smith** and **Adell Josephine (Burleson) Smith**; sister of **Connie Gale Adams**, **Patsy Jo ("Pat") Crouch**, and **Ronnie Dale Smith**. Wife of **Don Clark**. Died in **1991**.\n\n' +
			'**User relation:** **Adoptive maternal aunt** of **Timothy Duane Adams** (sister of Connie Gale Adams).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3510.JPG`, `IMG_3521.JPG`, `IMG_3522.JPG`, `IMG_3515.JPG`, `IMG_3516.JPG`.',
		aliases: ['Willene Smith'],
		digests: [d('IMG_3510.JPG'), d('IMG_3521.JPG'), d('IMG_3522.JPG'), d('IMG_3515.JPG')],
		sources: [srcPath('IMG_3510.JPG'), srcPath('IMG_3522.JPG')],
		locations: [{ raw: 'Tulsa, OK', city: 'Tulsa', state: 'OK', country: 'US', role: 'residence' }],
		timeline: [{ date: '1991', precision: 'year', title: 'Died (1991)', summary: 'Preceded mother Adell Josephine Smith in death in 1991. Source: Family/deaths/IMG_3510.JPG, IMG_3521.JPG.' }],
	},
	{
		slugTail: 'brenda-lynn-hooten',
		name: 'Brenda Lynn Hooten',
		gender: 'female',
		summary:
			'**Brenda Lynn (Garner) Hooten** of Plano, Texas — daughter of **R. L. Crouch** and **Pat Crouch**; married **Duke Elton Hooten** (`person:duke-e-hooten`).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3513.JPG` (engagement notice); `IMG_3480.JPG` (R. L. Crouch obituary).',
		aliases: ['Brenda Lynn Garner', 'Brenda Hooten'],
		digests: [d('IMG_3513.JPG'), d('IMG_3480.JPG')],
		sources: [srcPath('IMG_3513.JPG'), srcPath('IMG_3480.JPG')],
		locations: [{ raw: 'Plano, TX', city: 'Plano', state: 'TX', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'pam-beam',
		name: 'Pam Beam',
		gender: 'female',
		summary:
			'**Pam Beam** of Mason, Texas — daughter of **R. L. Crouch** and **Pat Crouch**. Served as **Mason County / District Clerk**; administered the Oath of Office to Mason County Sheriff\'s Department deputies on 1 January 2009.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3480.JPG` (R. L. Crouch obituary); `IMG_3524.JPG` (Mason County Officials Take Office clipping).',
		digests: [d('IMG_3480.JPG'), d('IMG_3524.JPG')],
		sources: [srcPath('IMG_3480.JPG'), srcPath('IMG_3524.JPG')],
		locations: [{ raw: 'Mason, TX', city: 'Mason', state: 'TX', country: 'US', role: 'residence' }],
		timeline: [
			{ date: '2009-01-01', title: 'Mason County/District Clerk — Swearing-In Ceremony', summary: 'Attended Mason County Courthouse Oath of Office ceremony and administered oaths to Sheriff\'s Department deputies. Source: Family/deaths/IMG_3524.JPG.', geoLabel: 'Mason, TX', angle: 'policy' },
		],
	},
	{
		slugTail: 'ernest-crouch',
		name: 'Ernest Crouch',
		gender: 'male',
		summary: '**Ernest Crouch** — husband of **Della Crouch** and father of **R. L. Crouch** (1933–2008), Carlton Crouch, Myrtle Durst, Tinny Gentry, and Marvin Crouch (Mason County, Texas).\n\nSources: Research Drive `Family/deaths/IMG_3480.JPG`.',
		digests: [d('IMG_3480.JPG')],
		sources: [srcPath('IMG_3480.JPG')],
		locations: [{ raw: 'Mason County, TX', city: 'Mason', state: 'TX', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'della-crouch',
		name: 'Della Crouch',
		gender: 'female',
		summary: '**Della Crouch** — wife of **Ernest Crouch** and mother of **R. L. Crouch** (1933–2008), Carlton Crouch, Myrtle Durst, Tinny Gentry, and Marvin Crouch (Mason County, Texas).\n\nSources: Research Drive `Family/deaths/IMG_3480.JPG`.',
		digests: [d('IMG_3480.JPG')],
		sources: [srcPath('IMG_3480.JPG')],
		locations: [{ raw: 'Mason County, TX', city: 'Mason', state: 'TX', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'alfred-lee-black',
		name: 'Alfred Lee Black',
		startDate: '1915-05-28',
		endDate: '1979-12-25',
		gender: 'male',
		summary:
			'**Alfred Lee Black**, born **28 May 1915**, lifelong resident of Mason County, Texas; died **25 December 1979** at home of an apparent heart attack (age 64). Funeral Wednesday **26 December 1979** at First Baptist Church, Mason (Rev. H. L. Bingham; Mason Funeral Home); burial Gooch Cemetery.\n\n' +
			'Baptist, carpenter, and Volunteer Fireman for 27 years. Married **Lucille Smith** (sister of **Weldon Bailey "Joe" Smith**) on **25 July 1936** in Coleman, Texas. Father of Thurman Black (Grapevine) and Garland Black (Harper); brothers Roy, Fred, J. T., and Jess Black.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3523.JPG` (Alfred Lee Black obituary); `IMG_3522.JPG` (Joe Smith).',
		digests: [d('IMG_3523.JPG'), d('IMG_3522.JPG')],
		sources: [srcPath('IMG_3523.JPG')],
		locations: [{ raw: 'Mason, TX', city: 'Mason', state: 'TX', country: 'US', role: 'residence' }],
		timeline: [
			{ date: '1915-05-28', title: 'Born in Mason County, Texas', summary: 'Lifelong resident of Mason County, TX. Source: Family/deaths/IMG_3523.JPG.', geoLabel: 'Mason County, TX' },
			{ date: '1936-07-25', title: 'Married Lucille Smith', summary: 'Married Lucille Smith in Coleman, Texas. Source: Family/deaths/IMG_3523.JPG.', geoLabel: 'Coleman, TX' },
			{ date: '1979-12-25', title: 'Died in Mason, Texas', summary: 'Died at home of an apparent heart attack (age 64); First Baptist Church (Rev. H. L. Bingham); burial Gooch Cemetery. Source: Family/deaths/IMG_3523.JPG.', geoLabel: 'Mason, TX' },
		],
	},
	{
		slugTail: 'lucille-smith-black',
		name: 'Lucille Black',
		gender: 'female',
		summary:
			'**Lucille (Smith) Black** of Mason, Texas — sister of **Weldon Bailey ("Joe") Smith**; married **Alfred Lee Black** (1915–1979) on **25 July 1936** in Coleman, Texas. Mother of Thurman Black and Garland Black.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3523.JPG`, `IMG_3522.JPG`.',
		aliases: ['Mrs. Lucille Black', 'Lucille Smith'],
		digests: [d('IMG_3523.JPG'), d('IMG_3522.JPG')],
		sources: [srcPath('IMG_3523.JPG'), srcPath('IMG_3522.JPG')],
		locations: [{ raw: 'Mason, TX', city: 'Mason', state: 'TX', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'donald-max-burleson',
		name: 'Donald Max Burleson',
		gender: 'male',
		summary:
			'**Donald Max Burleson**, died Wednesday **April 19** (year not printed on funeral card) at age **17 years, 8 months, 19 days** in a San Angelo, Texas hospital. Funeral Friday April 21 at the Methodist Church in Mertzon, Texas (Rev. Lynn McAden officiating); interment Miles Cemetery.\n\n' +
			'Preserved in the Smith / Burleson family funeral collection.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3509.JPG`.',
		digests: [d('IMG_3509.JPG')],
		sources: [srcPath('IMG_3509.JPG')],
		locations: [
			{ raw: 'San Angelo, TX', city: 'San Angelo', state: 'TX', country: 'US', role: 'associated' },
			{ raw: 'Mertzon, TX', city: 'Mertzon', state: 'TX', country: 'US', role: 'associated' },
		],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'paul-smith-coleman',
		name: 'Paul Smith (Rev., Coleman)',
		gender: 'male',
		summary:
			'**Rev. Paul Smith** of Coleman, Texas — pastor of **Coleman Community Baptist Church**; married **Anita Smith** (celebrated 71st wedding anniversary on Feb. 9). Assisted Rev. H. L. Bingham in officiating **Weldon B. ("Joe") Smith**\'s November 1979 funeral in Mason, Texas (handwritten note on clipping to Connie: `"Remember Walter ask him to help Bro. Bingham hold Joe\'s funeral in Mason"`).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3519.JPG`, `IMG_3522.JPG`.',
		aliases: ['Rev. Paul Smith', 'Paul Smith'],
		digests: [d('IMG_3519.JPG'), d('IMG_3522.JPG')],
		sources: [srcPath('IMG_3519.JPG'), srcPath('IMG_3522.JPG')],
		locations: [{ raw: 'Coleman, TX', city: 'Coleman', state: 'TX', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'anita-smith-coleman',
		name: 'Anita Smith (Coleman)',
		gender: 'female',
		summary:
			'**Anita Smith** of Coleman, Texas — wife of **Rev. Paul Smith** (pastor of Coleman Community Baptist Church; celebrated 71st wedding anniversary Feb. 9; worked in the church bookstore).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3519.JPG`.',
		aliases: ['Anita Smith'],
		digests: [d('IMG_3519.JPG')],
		sources: [srcPath('IMG_3519.JPG')],
		locations: [{ raw: 'Coleman, TX', city: 'Coleman', state: 'TX', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'r-e-smith-brownfield',
		name: 'R. E. Smith',
		gender: 'male',
		summary:
			'**R. E. Smith** of 1103 East Hill, Brownfield, Texas — born in Ellis County, Texas; married **Mary Irene Bowen** on **17 November 1919** in Coleman, Texas (celebrated 50th wedding anniversary November 1969 in Brownfield). Farmed in Coleman County until 1943, then Terry County east of Brownfield until retiring in 1969. Father of 13 children (8 daughters, 5 sons).\n\n' +
			'Preserved in the Smith family clippings; aligns closely with `Richard Smith of Brownfield` named as a surviving brother in **Weldon B. ("Joe") Smith**\'s 1979 obituary (`IMG_3522.JPG`).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3525.JPG`, `IMG_3522.JPG`.',
		aliases: ['Mr. R. E. Smith', 'Richard Smith'],
		digests: [d('IMG_3525.JPG'), d('IMG_3522.JPG')],
		sources: [srcPath('IMG_3525.JPG')],
		locations: [
			{ raw: 'Ellis County, TX', city: null, state: 'TX', country: 'US', role: 'birthplace' },
			{ raw: '1103 East Hill, Brownfield, TX', city: 'Brownfield', state: 'TX', country: 'US', role: 'residence' },
			{ raw: 'Coleman County, TX', city: 'Coleman', state: 'TX', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1919-11-17', title: 'Married Mary Irene Bowen', summary: 'Married Mary Irene Bowen in Coleman, Texas. Source: Family/deaths/IMG_3525.JPG.', geoLabel: 'Coleman, TX' },
			{ date: '1943', precision: 'year', title: 'Moved from Coleman County to Terry County (Brownfield)', summary: 'Farmed east of Brownfield until retiring in 1969. Source: Family/deaths/IMG_3525.JPG.', geoLabel: 'Brownfield, TX' },
			{ date: '1969-11', precision: 'month', title: '50th Wedding Anniversary', summary: 'Golden wedding anniversary reception at Terry County Agriculture Building, Brownfield, TX. Source: Family/deaths/IMG_3525.JPG.', geoLabel: 'Brownfield, TX' },
		],
	},
	{
		slugTail: 'mary-irene-smith',
		name: 'Mary Irene Smith',
		gender: 'female',
		summary:
			'**Mary Irene (Bowen) Smith** of Brownfield, Texas — born in Limestone County, Texas; married **R. E. Smith** on **17 November 1919** in Coleman, Texas; celebrated 50th wedding anniversary November 1969 in Brownfield. Mother of 13 children.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3525.JPG`.',
		aliases: ['Mary Irene Bowen', 'Mrs. R. E. Smith'],
		digests: [d('IMG_3525.JPG')],
		sources: [srcPath('IMG_3525.JPG')],
		locations: [
			{ raw: 'Limestone County, TX', city: null, state: 'TX', country: 'US', role: 'birthplace' },
			{ raw: 'Brownfield, TX', city: 'Brownfield', state: 'TX', country: 'US', role: 'residence' },
		],
	},

	// =========================================================================
	// E. EXTENDED BRYAN COUNTY / FARRELL / ANDERSON / CAMPBELL / WRIGHT / DELLINGER / PARKER
	// =========================================================================
	{
		slugTail: 'dorothy-june-anderson',
		name: 'Dorothy June Anderson',
		startDate: '1928-06-20',
		endDate: '2017-12-31',
		gender: 'female',
		summary:
			'**Dorothy June (Farrell) Anderson**, born **20 June 1928** in Albany, Oklahoma, to **Don Farrell** and **Artie (Lynn) Farrell**; died **31 December 2017** in Durant, Oklahoma (age 89). Funeral 2:00 p.m. Wednesday **3 January 2018** (folder misprinted year as `2017`) at Holmes–Coffey–Murray Chapel, Durant (Bro. Lee Couch); burial Highland Cemetery, Durant, Oklahoma.\n\n' +
			'Member of Utica Baptist Church and Home Demonstration Club (50 years). Married **Loyd Russell Anderson** on **20 February 1944** in Durant (50th wedding anniversary celebrated 19 February 1994 at Utica Community Building). Mother of Linda Frost (Jack), Pattie Davis (Charles), and Sue Fravel (Bob). Sister of Wendall Farrell.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3474.JPG`, `IMG_3475.JPG`, `IMG_3476.JPG` (funeral folder); `IMG_3527.JPG` (50th anniversary clipping).',
		aliases: ['Dorothy June Farrell'],
		digests: [d('IMG_3474.JPG'), d('IMG_3475.JPG'), d('IMG_3476.JPG'), d('IMG_3527.JPG')],
		sources: [srcPath('IMG_3474.JPG'), srcPath('IMG_3475.JPG'), srcPath('IMG_3476.JPG'), srcPath('IMG_3527.JPG')],
		locations: [
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Utica, OK', city: 'Utica', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1928-06-20', title: 'Born in Albany, Oklahoma', summary: 'Born Dorothy June Farrell to Don and Artie (Lynn) Farrell in Albany, OK. Source: Family/deaths/IMG_3475.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1944-02-20', title: 'Married Loyd Russell Anderson', summary: 'Married Loyd Russell Anderson in Durant, Oklahoma; settled in Utica in 1947. Source: Family/deaths/IMG_3475.JPG, IMG_3527.JPG.', geoLabel: 'Durant, OK' },
			{ date: '1994-02-19', title: '50th Wedding Anniversary', summary: 'Honored with a 50th anniversary reception at Utica Community Building. Source: Family/deaths/IMG_3527.JPG.', geoLabel: 'Utica, OK' },
			{ date: '2017-12-31', title: 'Died in Durant, Oklahoma (age 89)', summary: 'Passed away Dec 31, 2017 in Durant, OK; service Jan 3, 2018 at Holmes-Coffey-Murray Chapel (Bro. Lee Couch); Highland Cemetery. Source: Family/deaths/IMG_3474.JPG, IMG_3475.JPG.', geoLabel: 'Durant, OK' },
		],
	},
	{
		slugTail: 'loyd-russell-anderson',
		name: 'Loyd Russell Anderson',
		gender: 'male',
		summary:
			'**Loyd Russell ("L.R.") Anderson** of Utica, Oklahoma — married **Dorothy June Farrell** on **20 February 1944** in Durant, Oklahoma (lived in Utica since 1947; 50th anniversary Feb. 1994). Father of Linda Frost, Pattie Davis, and Sue Fravel. Preceded Dorothy June Anderson in death prior to December 2017.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3475.JPG`, `IMG_3527.JPG`.',
		aliases: ['Loyd Anderson', 'L.R. Anderson'],
		digests: [d('IMG_3475.JPG'), d('IMG_3527.JPG')],
		sources: [srcPath('IMG_3475.JPG'), srcPath('IMG_3527.JPG')],
		locations: [{ raw: 'Utica, OK', city: 'Utica', state: 'OK', country: 'US', role: 'residence' }],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'don-farrell',
		name: 'Don Farrell',
		gender: 'male',
		summary: '**Don Farrell** of Albany, Oklahoma — husband of **Artie (Lynn) Farrell**; father of **Dorothy June (Farrell) Anderson** (1928–2017) and Wendall Farrell.\n\nSources: Research Drive `Family/deaths/IMG_3475.JPG`.',
		digests: [d('IMG_3475.JPG')],
		sources: [srcPath('IMG_3475.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'artie-lynn-farrell',
		name: 'Artie Farrell',
		gender: 'female',
		summary: '**Artie (Lynn) Farrell** of Albany, Oklahoma — wife of **Don Farrell**; mother of **Dorothy June (Farrell) Anderson** (1928–2017) and Wendall Farrell.\n\nSources: Research Drive `Family/deaths/IMG_3475.JPG`.',
		aliases: ['Artie (Lynn) Farrell', 'Artie Lynn'],
		digests: [d('IMG_3475.JPG')],
		sources: [srcPath('IMG_3475.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true, maidenName: 'Lynn' },
	},
	{
		slugTail: 'lazona-joan-campbell',
		name: 'Lazona Joan Campbell',
		startDate: '1933-06-18',
		endDate: '2014-06-12',
		gender: 'female',
		summary:
			'**Lazona Joan (Farrell) Campbell**, born **18 June 1933** in Albany, Oklahoma, to **H.A. Farrell** and **Leona Mae (Adams) Farrell**; died **12 June 2014** in Durant, Oklahoma (age 80). Celebration of Life 2:00 p.m. Monday **16 June 2014** at Faith Baptist Church, Bokchito, Oklahoma (Bro. Phillip Rowland, Bro. Scott Melton; Brown\'s Funeral Service); interment Bokchito Cemetery.\n\n' +
			'Attended school in Albany; retired 2003 from Durant Public Schools after 18 years as a cook; member of Faith Baptist Church in Bokchito. Married **J.D. Campbell** on **28 January 1950** in Durant. Mother of Cynthia Masters, Vicki Campbell, Ricky Campbell, Jeff Campbell, and deceased son James Austin Campbell. Sister of **Allen/Allan Farrell** (`person:allen-farrell`, Mingus, TX) and deceased sister Stella Gean Bateman.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3477.JPG`, `IMG_3478.JPG`, `IMG_3479.JPG` (funeral folder).',
		aliases: ['Lazona J. Campbell', 'Joan Campbell', 'Lazona Joan Farrell'],
		digests: [d('IMG_3477.JPG'), d('IMG_3478.JPG'), d('IMG_3479.JPG')],
		sources: [srcPath('IMG_3477.JPG'), srcPath('IMG_3478.JPG'), srcPath('IMG_3479.JPG')],
		locations: [
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Bokchito, OK', city: 'Bokchito', state: 'OK', country: 'US', role: 'residence' },
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '1933-06-18', title: 'Born in Albany, Oklahoma', summary: 'Born Lazona Joan Farrell to H.A. and Leona Mae (Adams) Farrell in Albany, OK. Source: Family/deaths/IMG_3479.JPG.', geoLabel: 'Albany, OK' },
			{ date: '1950-01-28', title: 'Married J.D. Campbell', summary: 'Married J.D. Campbell in Durant, Oklahoma (64+ years). Source: Family/deaths/IMG_3479.JPG.', geoLabel: 'Durant, OK' },
			{ date: '2003', precision: 'year', title: 'Retired from Durant Public Schools', summary: 'Retired after 18 years cooking for Durant Public Schools. Source: Family/deaths/IMG_3479.JPG.', geoLabel: 'Durant, OK' },
			{ date: '2014-06-12', title: 'Died in Durant, Oklahoma (age 80)', summary: 'Passed away June 12, 2014; Celebration of Life June 16, 2014 at Faith Baptist Church, Bokchito; Bokchito Cemetery. Source: Family/deaths/IMG_3478.JPG, IMG_3479.JPG.', geoLabel: 'Durant, OK' },
		],
	},
	{
		slugTail: 'j-d-campbell',
		name: 'J.D. Campbell',
		gender: 'male',
		summary:
			'**J.D. Campbell** of Bryan County, Oklahoma — married **Lazona Joan Farrell** (1933–2014) on **28 January 1950** in Durant, Oklahoma (over 64 years). Father of Cynthia Masters, Vicki Campbell, Ricky Campbell, Jeff Campbell, and James Austin Campbell.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3479.JPG`.',
		digests: [d('IMG_3479.JPG')],
		sources: [srcPath('IMG_3479.JPG')],
		locations: [{ raw: 'Bryan County, OK', city: null, state: 'OK', country: 'US', role: 'residence' }],
	},
	{
		slugTail: 'h-a-farrell',
		name: 'H.A. Farrell',
		gender: 'male',
		summary: '**H.A. Farrell** of Albany, Oklahoma — husband of **Leona Mae (Adams) Farrell**; father of **Lazona Joan (Farrell) Campbell** (1933–2014), **Allen/Allan Farrell**, and Stella Gean Bateman.\n\nSources: Research Drive `Family/deaths/IMG_3479.JPG`.',
		digests: [d('IMG_3479.JPG')],
		sources: [srcPath('IMG_3479.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'leona-mae-farrell',
		name: 'Leona Mae Farrell',
		gender: 'female',
		summary: '**Leona Mae (Adams) Farrell** of Albany, Oklahoma — wife of **H.A. Farrell**; mother of **Lazona Joan (Farrell) Campbell** (1933–2014), **Allen/Allan Farrell**, and Stella Gean Bateman.\n\nSources: Research Drive `Family/deaths/IMG_3479.JPG`.',
		aliases: ['Leona Mae (Adams) Farrell', 'Leona Mae Adams'],
		digests: [d('IMG_3479.JPG')],
		sources: [srcPath('IMG_3479.JPG')],
		locations: [{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'associated' }],
		metadataExtra: { deceased: true, maidenName: 'Adams' },
	},
	{
		slugTail: 'lois-ann-wright',
		name: 'Lois Ann Wright',
		startDate: '1959-10-06',
		endDate: '2010-03-17',
		gender: 'female',
		summary:
			'**Lois Ann (Teague) Wright**, born **6 October 1959** in Lubbock, Texas, to **Ronnie Teague** and **Jackie Lou (Adams) Teague** (later **Jackie Redmon**); died **17 March 2010** in Durant, Oklahoma (age 50). Graveside service 2:00 p.m. **20 March 2010** at Highland Cemetery, Durant (Rev. Dan McLemore; Coffey–Murray Funeral Home).\n\n' +
			'Granddaughter of **B.G. Adams** and **Lois Adams**. Survived by brothers Mike Rhodes (Shirley) and Guy Rhodes (Helen Wagoner) and sister Rhonda McGovern, all of Durant, Oklahoma.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3473.JPG`.',
		aliases: ['Lois Ann Teague'],
		digests: [d('IMG_3473.JPG')],
		sources: [srcPath('IMG_3473.JPG')],
		locations: [
			{ raw: 'Lubbock, TX', city: 'Lubbock', state: 'TX', country: 'US', role: 'birthplace' },
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1959-10-06', title: 'Born in Lubbock, Texas', summary: 'Born Lois Ann Teague to Ronnie and Jackie Lou (Adams) Teague in Lubbock, TX. Source: Family/deaths/IMG_3473.JPG.', geoLabel: 'Lubbock, TX' },
			{ date: '2010-03-17', title: 'Died in Durant, Oklahoma (age 50)', summary: 'Passed away March 17, 2010 in Durant, OK; graveside service March 20, 2010 at Highland Cemetery, Durant (Rev. Dan McLemore; Coffey-Murray). Source: Family/deaths/IMG_3473.JPG.', geoLabel: 'Durant, OK' },
		],
	},
	{
		slugTail: 'jackie-lou-redmon',
		name: 'Jackie Lou Redmon',
		gender: 'female',
		summary:
			'**Jackie Lou (Adams) Teague / Redmon** — mother of **Lois Ann Wright** (1959–2010); daughter of **B.G. Adams** and **Lois Adams** (or Adams parent line). Preceded Lois Ann Wright in death prior to March 2010.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3473.JPG`.',
		aliases: ['Jackie Redmon', 'Jackie Lou Adams', 'Jackie Lou Teague'],
		digests: [d('IMG_3473.JPG')],
		sources: [srcPath('IMG_3473.JPG')],
		metadataExtra: { deceased: true, maidenName: 'Adams' },
	},
	{
		slugTail: 'b-g-adams',
		name: 'B.G. Adams',
		gender: 'male',
		summary: '**B.G. Adams** — husband of **Lois Adams** and grandfather of **Lois Ann Wright** (1959–2010). Preceded Lois Ann Wright in death prior to March 2010.\n\nSources: Research Drive `Family/deaths/IMG_3473.JPG`.',
		digests: [d('IMG_3473.JPG')],
		sources: [srcPath('IMG_3473.JPG')],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'lois-adams-durant',
		name: 'Lois Adams',
		gender: 'female',
		summary: '**Lois Adams** — wife of **B.G. Adams** and grandmother of **Lois Ann Wright** (1959–2010). Preceded Lois Ann Wright in death prior to March 2010.\n\nSources: Research Drive `Family/deaths/IMG_3473.JPG`.',
		digests: [d('IMG_3473.JPG')],
		sources: [srcPath('IMG_3473.JPG')],
		metadataExtra: { deceased: true },
	},
	{
		slugTail: 'johnie-pauline-dellinger',
		name: 'Johnie Pauline Dellinger',
		startDate: '1909-09-17',
		endDate: '2002-03-14',
		gender: 'female',
		summary:
			'**Johnie Pauline Dellinger**, born **17 September 1909** in Albany, Oklahoma; died **14 March 2002** in Durant, Oklahoma (age 92). Funeral 10:00 a.m. Monday **18 March 2002** at Highland Cemetery Chapel, Durant (Rev. Donald McKenzie; Brown\'s Funeral Service); interment Highland Cemetery, Durant, Oklahoma.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_3491.JPG`, `IMG_3492.JPG` (funeral folder).',
		digests: [d('IMG_3491.JPG'), d('IMG_3492.JPG')],
		sources: [srcPath('IMG_3491.JPG'), srcPath('IMG_3492.JPG')],
		locations: [
			{ raw: 'Albany, OK', city: 'Albany', state: 'OK', country: 'US', role: 'birthplace' },
			{ raw: 'Durant, OK', city: 'Durant', state: 'OK', country: 'US', role: 'residence' },
		],
		timeline: [
			{ date: '1909-09-17', title: 'Born in Albany, Oklahoma', summary: 'Born Sept 17, 1909 in Albany, OK. Source: Family/deaths/IMG_3491.JPG.', geoLabel: 'Albany, OK' },
			{ date: '2002-03-14', title: 'Died in Durant, Oklahoma (age 92)', summary: 'Passed away March 14, 2002 in Durant, OK; service March 18, 2002 at Highland Cemetery Chapel (Rev. Donald McKenzie; Brown\'s Funeral Service). Source: Family/deaths/IMG_3491.JPG.', geoLabel: 'Durant, OK' },
		],
	},
	{
		slugTail: 'kui-sue-parker',
		name: 'Kui Sue Parker',
		endDate: '2000-02-23',
		gender: 'female',
		summary:
			'**Kui Sue Parker**, age 48 (born ~1951–1952 in Puson / Busan, Korea), of Tanager Drive, Orlando, Florida; died Wednesday **23 February 2000** in Orlando, Florida. Graveside rites noon Saturday **26 February 2000** at Poplar Arbor Cemetery, Colquitt County (Moultrie), Georgia (Baldwin–Fairchild Funeral Home, Orlando; Harrell–Faircloth Funeral Home, Moultrie).\n\n' +
			'Worked in sales; member of Korean Baptist Church. Survived by husband **William Parker** of Orlando, Florida; son **Tim Parker** of Dallas, Texas; mother, three sisters, and four brothers; brothers-in-law Bobby Parker (Pensacola, FL), Max Parker (Doerun, GA), and Billy Parker (El Paso, TX); sister-in-law Betty McDonald (Albany).\n\n' +
			'**Research note / possible alignment:** Filed in `Family/deaths/IMG_1563.JPG`. Name (`Kui Sue` / `Sue`), age 48 in Feb. 2000 (consistent with birth date Aug. 3, 1951), origin in Busan/Kyongnam-do Korea, and surviving son `Tim` in Dallas, Texas closely overlap with birth mother **Kui Suk King** (`person:kui-suk-king`); kept as a separate profile pending confirmation.\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_1563.JPG` (two Moultrie/Orlando newspaper obituaries).',
		digests: [d('IMG_1563.JPG')],
		sources: [srcPath('IMG_1563.JPG')],
		locations: [
			{ raw: 'Busan (Puson), South Korea', city: 'Busan', state: null, country: 'KR', role: 'birthplace' },
			{ raw: 'Tanager Drive, Orlando, FL', city: 'Orlando', state: 'FL', country: 'US', role: 'residence' },
			{ raw: 'Colquitt County, GA', city: 'Moultrie', state: 'GA', country: 'US', role: 'associated' },
		],
		timeline: [
			{ date: '2000-02-23', title: 'Died in Orlando, Florida (age 48)', summary: 'Passed away Feb 23, 2000 in Orlando, FL; graveside rites Feb 26, 2000 at Poplar Arbor Cemetery, Colquitt County, GA (Baldwin-Fairchild / Harrell-Faircloth). Source: Family/deaths/IMG_1563.JPG.', geoLabel: 'Orlando, FL' },
		],
	},
	{
		slugTail: 'william-parker-orlando',
		name: 'William Parker (Orlando)',
		gender: 'male',
		summary:
			'**William Parker** of Orlando, Florida — surviving husband of **Kui Sue Parker** (d. 23 February 2000, Orlando, FL). Brothers Bobby Parker (Pensacola, FL), Max Parker (Doerun, GA), Billy Parker (El Paso, TX); sister Betty McDonald (Albany).\n\n' +
			'Sources: Research Drive `Family/deaths/IMG_1563.JPG`.',
		aliases: ['William Parker'],
		digests: [d('IMG_1563.JPG')],
		sources: [srcPath('IMG_1563.JPG')],
		locations: [{ raw: 'Orlando, FL', city: 'Orlando', state: 'FL', country: 'US', role: 'residence' }],
	},
];

/**
 * FROM-centric kinship & alignment links (matching normalize-family-kinship.py):
 *   roleLabel describes FROM's relation to TO.
 *   e.g. from=Child -> to=Parent has roleLabel="Son" / "Daughter".
 */
const LINKS = [
	// --- Timothy Duane Adams direct adoptive grandparents, aunts, uncles, great-grandparents ---
	['person:bennie-m-adams', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal grandfather of Timothy Duane Adams', 'Bennie McCurtain Adams obituary (IMG_3512) names son Bennie C. Adams & grandson Tim Adams'],
	['person:rufene-adams', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal grandmother of Timothy Duane Adams', 'Rufene (McGee) Adams married Bennie M. Adams; mother of Bennie C. Adams (IMG_3512, IMG_3487)'],
	['person:weldon-bailey-smith', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive maternal grandfather of Timothy Duane Adams', 'Father of Connie Gale (Smith) Adams (IMG_3515, IMG_3522)'],
	['person:adell-josephine-smith', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive maternal grandmother of Timothy Duane Adams', 'Mother of Connie Gale (Smith) Adams; Tim Adams was pallbearer (IMG_3510, IMG_3521)'],
	['person:g-a-adams', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal great-grandfather of Timothy Duane Adams', 'Father of Bennie McCurtain Adams (IMG_3512, IMG_3504)'],
	['person:aurilla-loretta-adams', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal great-grandmother of Timothy Duane Adams', 'Mother of Bennie McCurtain Adams (IMG_3512, IMG_3504)'],
	['person:laurie-janet-henderson', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal aunt of Timothy Duane Adams', 'Sister of Bennie C. Adams; Timmy Adams served as pallbearer (IMG_3487, IMG_3488)'],
	['person:kim-robinson', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal aunt of Timothy Duane Adams', 'Sister of Bennie C. Adams; Gary Robinson obituary names nephew Tim Adams (IMG_3502, IMG_3512)'],
	['person:ronnie-dale-smith', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive maternal uncle of Timothy Duane Adams', 'Brother of Connie Gale Adams (IMG_3515, IMG_3516)'],
	['person:patsy-jo-crouch', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive maternal aunt of Timothy Duane Adams', 'Sister of Connie Gale Adams (IMG_3515, IMG_3516)'],
	['person:willene-clark', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive maternal aunt of Timothy Duane Adams', 'Sister of Connie Gale Adams (IMG_3515, IMG_3510)'],
	['person:grover-adams', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal great-uncle of Timothy Duane Adams', 'Brother of Bennie McCurtain Adams (IMG_3504, IMG_3512)'],
	['person:lucretia-loretta-adams', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal great-aunt of Timothy Duane Adams', 'Sister of Bennie McCurtain Adams (IMG_3498, IMG_3512)'],
	['person:noweta-skinner', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal great-aunt of Timothy Duane Adams', 'Sister of Bennie McCurtain Adams (IMG_3512, IMG_3504)'],
	['person:nora-katherine-brown', 'person:timothy-duane-adams', 'family_or_associate', 'Adoptive paternal great-aunt of Timothy Duane Adams', 'Sister of Bennie McCurtain Adams (IMG_3512, IMG_3493)'],

	// --- Bennie M. Adams & Rufene (McGee) Adams nuclear family ---
	['person:bennie-m-adams', 'person:rufene-adams', 'family_or_associate', 'Spouse', 'Married May 17, 1947 in Albany, OK (IMG_3512)'],
	['person:eza-maye-adams', 'person:bennie-m-adams', 'family_or_associate', 'Spouse', 'Second wife; married October 1991 in Hugo, OK (IMG_3512, IMG_3506)'],
	['person:bennie-clinton-adams', 'person:bennie-m-adams', 'family_or_associate', 'Son', 'Son of Bennie McCurtain Adams (IMG_3512)'],
	['person:bennie-clinton-adams', 'person:rufene-adams', 'family_or_associate', 'Son', 'Son of Rufene (McGee) Adams (IMG_3512, IMG_3487)'],
	['person:bennie-clinton-adams', 'person:connie-gale-adams', 'family_or_associate', 'Spouse', 'Married August 18, 1971 in Dallas, TX (IMG_3515)'],
	['person:laurie-janet-henderson', 'person:bennie-m-adams', 'family_or_associate', 'Daughter', 'Daughter of Bennie M. Adams (IMG_3487, IMG_3512)'],
	['person:laurie-janet-henderson', 'person:rufene-adams', 'family_or_associate', 'Daughter', 'Daughter of Rufene (McGee) Adams (IMG_3487)'],
	['person:kim-robinson', 'person:bennie-m-adams', 'family_or_associate', 'Daughter', 'Daughter of Bennie M. Adams (IMG_3512, IMG_3502)'],
	['person:kim-robinson', 'person:rufene-adams', 'family_or_associate', 'Daughter', 'Daughter of Rufene (McGee) Adams (IMG_3502)'],

	// --- Grover Cleveland Adams & Aurilla Loretta (Garland) Adams & Mary Sapopa Adams ---
	['person:g-a-adams', 'person:aurilla-loretta-adams', 'family_or_associate', 'Spouse', 'Parents of G.A., Bennie M., Lucretia, Nora, and Noweta Adams (IMG_3504, IMG_3512, IMG_3498)'],
	['person:mary-sapopa-adams', 'person:g-a-adams', 'family_or_associate', 'Spouse', 'Survived by husband Grover Adams; stepmother of his five children (IMG_3526)'],
	['person:bennie-m-adams', 'person:g-a-adams', 'family_or_associate', 'Son', 'Son of Grover Cleveland Adams (IMG_3512)'],
	['person:bennie-m-adams', 'person:aurilla-loretta-adams', 'family_or_associate', 'Son', 'Son of Aurilla Loretta (Garland) Adams (IMG_3512)'],
	['person:grover-adams', 'person:g-a-adams', 'family_or_associate', 'Son', 'Son of Grover Cleveland Adams (IMG_3504, IMG_3508)'],
	['person:grover-adams', 'person:aurilla-loretta-adams', 'family_or_associate', 'Son', 'Son of Aurilla (Garland) Adams (IMG_3504, IMG_3508)'],
	['person:lucretia-loretta-adams', 'person:g-a-adams', 'family_or_associate', 'Daughter', 'Daughter of Grover Adams (IMG_3498, IMG_3507)'],
	['person:lucretia-loretta-adams', 'person:aurilla-loretta-adams', 'family_or_associate', 'Daughter', 'Daughter of Aurilla Adams (IMG_3498, IMG_3507)'],
	['person:noweta-skinner', 'person:g-a-adams', 'family_or_associate', 'Daughter', 'Sister of G.A., Bennie M., Lucretia; stepdaughter of Mary Sapopa Adams (IMG_3512, IMG_3526)'],
	['person:noweta-skinner', 'person:aurilla-loretta-adams', 'family_or_associate', 'Daughter', 'Daughter of Grover & Aurilla Adams (IMG_3504, IMG_3498)'],
	['person:nora-katherine-brown', 'person:g-a-adams', 'family_or_associate', 'Daughter', 'Sister of G.A., Bennie M., Lucretia; stepdaughter of Mary Sapopa Adams (IMG_3512, IMG_3526)'],
	['person:nora-katherine-brown', 'person:aurilla-loretta-adams', 'family_or_associate', 'Daughter', 'Daughter of Grover & Aurilla Adams (IMG_3504, IMG_3498)'],

	// --- G.A. Adams & Gladys Juanita French ---
	['person:mrs-grover-adams', 'person:sam-french', 'family_or_associate', 'Daughter', 'Daughter of Samuel French (IMG_3496)'],
	['person:mrs-grover-adams', 'person:mrs-sam-french', 'family_or_associate', 'Daughter', 'Daughter of Zora Belle (Bates) French (IMG_3496)'],
	['person:mrs-ron-krushe', 'person:grover-adams', 'family_or_associate', 'Daughter', 'Esther Adams, daughter of G.A. Adams (IMG_3504)'],
	['person:mrs-ron-krushe', 'person:mrs-grover-adams', 'family_or_associate', 'Daughter', 'Esther Adams, daughter of Juanita Adams (IMG_3496)'],

	// --- Henderson family ---
	['person:laurie-janet-henderson', 'person:dusty-henderson', 'family_or_associate', 'Spouse', 'Married Willard "Dusty" Henderson (IMG_3487)'],
	['person:dusty-henderson', 'person:w-e-mutt-henderson', 'family_or_associate', 'Son', 'Son of W.E. "Mutt" Henderson (IMG_3518)'],
	['person:dusty-henderson', 'person:earla-mae-henderson', 'family_or_associate', 'Son', 'Son of Earla Mae (Evans) Henderson (IMG_3518)'],
	['person:earla-mae-henderson', 'person:w-e-mutt-henderson', 'family_or_associate', 'Spouse', 'Married July 19, 1947 in Durant, OK (IMG_3518)'],
	['person:curtis-eudene-henderson', 'person:dusty-henderson', 'family_or_associate', 'Son', 'Son of Dusty Henderson (IMG_3487, IMG_3483)'],
	['person:curtis-eudene-henderson', 'person:laurie-janet-henderson', 'family_or_associate', 'Son', 'Son of Laurie Janet Henderson (IMG_3487)'],
	['person:curtis-eudene-henderson', 'person:laura-faye-henderson', 'family_or_associate', 'Spouse', 'Married Laura Faye Malone (IMG_3483, IMG_3487)'],
	['person:eugene-henderson', 'person:dusty-henderson', 'family_or_associate', 'Son', 'Son of Dusty Henderson (IMG_3487)'],
	['person:eugene-henderson', 'person:laurie-janet-henderson', 'family_or_associate', 'Son', 'Son of Laurie Janet Henderson (IMG_3487)'],
	['person:shelly-henderson', 'person:dusty-henderson', 'family_or_associate', 'Daughter', 'Daughter of Dusty Henderson (IMG_3487)'],
	['person:shelly-henderson', 'person:laurie-janet-henderson', 'family_or_associate', 'Daughter', 'Daughter of Laurie Janet Henderson (IMG_3487)'],
	['person:zachary-ryan-henderson', 'person:curtis-eudene-henderson', 'family_or_associate', 'Son', 'Son of Curtis Eudene Henderson (IMG_3483)'],
	['person:zachary-ryan-henderson', 'person:laura-faye-henderson', 'family_or_associate', 'Son', 'Son of Laura Faye (Malone) Henderson (IMG_3483)'],

	// --- Robinson & Ingram family ---
	['person:gary-ray-robinson', 'person:kim-robinson', 'family_or_associate', 'Spouse', 'Married December 22, 1982 in Bennington, OK (IMG_3502)'],
	['person:ashley-beagle', 'person:gary-ray-robinson', 'family_or_associate', 'Daughter', 'Daughter of Gary Ray Robinson (IMG_3502)'],
	['person:ashley-beagle', 'person:kim-robinson', 'family_or_associate', 'Daughter', 'Daughter of Kim (Adams) Robinson (IMG_3502)'],
	['person:linda-ingram', 'person:gary-ray-robinson', 'family_or_associate', 'Sister', 'Sister of Gary Ray Robinson (IMG_3502)'],
	['person:linda-ingram', 'person:james-mickey-ingram', 'family_or_associate', 'Spouse', 'Married James "Mickey" Ingram (IMG_3502, IMG_3440)'],
	['person:sherrie-ingram-mcgee', 'person:linda-ingram', 'family_or_associate', 'Daughter', 'Daughter of Linda (Robinson) Ingram (IMG_3440, IMG_3502)'],
	['person:sherrie-ingram-mcgee', 'person:james-mickey-ingram', 'family_or_associate', 'Daughter', 'Daughter of James "Mickey" Ingram (IMG_3440)'],

	// --- Brown family ---
	['person:nora-katherine-brown', 'person:charles-m-brown', 'family_or_associate', 'Spouse', 'Parents of Milton "Wayne" Brown (IMG_3493)'],
	['person:wayne-brown', 'person:charles-m-brown', 'family_or_associate', 'Son', 'Son of Charles M. Brown (IMG_3493)'],
	['person:wayne-brown', 'person:nora-katherine-brown', 'family_or_associate', 'Son', 'Son of Nora Katherine (Adams) Brown (IMG_3493)'],
	['person:edward-brown-bryan-county', 'person:charles-m-brown', 'family_or_associate', 'Son', 'Brother of Wayne Brown (IMG_3493)'],
	['person:edward-brown-bryan-county', 'person:nora-katherine-brown', 'family_or_associate', 'Son', 'Brother of Wayne Brown (IMG_3493)'],
	['person:patricia-ann-brown', 'person:wayne-brown', 'family_or_associate', 'Spouse', 'Married July 29, 1967 (IMG_3493, IMG_3485)'],
	['person:johnathan-w-brown', 'person:wayne-brown', 'family_or_associate', 'Son', 'Son of Milton "Wayne" Brown (IMG_3493)'],
	['person:johnathan-w-brown', 'person:patricia-ann-brown', 'family_or_associate', 'Son', 'Son of Patricia Ann (White) Brown (IMG_3485, IMG_3493)'],

	// --- McGee / Wilson / Allen / Lynn / Metcalf / Howard families ---
	['person:laura-e-mcgee', 'person:andy-l-lynn', 'family_or_associate', 'Daughter', 'Daughter of Andy L. Lynn (IMG_3431)'],
	['person:laura-e-mcgee', 'person:millie-turney-lynn', 'family_or_associate', 'Daughter', 'Daughter of Millie (Turney) Lynn (IMG_3431)'],
	['person:andy-l-lynn', 'person:millie-turney-lynn', 'family_or_associate', 'Spouse', 'Parents of Laura E. (Lynn) McGee (IMG_3431)'],
	['person:james-ralph-wilson', 'person:imogene-wilson', 'family_or_associate', 'Spouse', 'Married June 14, 1952 in Durant, OK (IMG_3490, IMG_3500)'],
	['person:james-ralph-wilson', 'person:ray-wilson-sr', 'family_or_associate', 'Son', 'Son of Ray Wilson (IMG_3490)'],
	['person:james-ralph-wilson', 'person:rillia-miller-wilson', 'family_or_associate', 'Son', 'Son of Rillia (Miller) Wilson (IMG_3490)'],
	['person:ray-wilson-sr', 'person:rillia-miller-wilson', 'family_or_associate', 'Spouse', 'Parents of James Ralph Wilson (IMG_3490)'],
	['person:glenn-james-wilson', 'person:james-ralph-wilson', 'family_or_associate', 'Son', 'Son of James Ralph Wilson (IMG_3481, IMG_3490)'],
	['person:glenn-james-wilson', 'person:imogene-wilson', 'family_or_associate', 'Son', 'Son of Imogene (McGee) Wilson (IMG_3481, IMG_3500)'],
	['person:sonja-burns-wilson', 'person:glenn-james-wilson', 'family_or_associate', 'Spouse', 'Married August 16, 2017 in Madill, OK (IMG_3481)'],
	['person:ray-wilson-albany', 'person:james-ralph-wilson', 'family_or_associate', 'Son', 'Son of James Ralph Wilson (IMG_3490)'],
	['person:ray-wilson-albany', 'person:imogene-wilson', 'family_or_associate', 'Son', 'Son of Imogene (McGee) Wilson (IMG_3500)'],
	['person:diannia-louise-allen', 'person:james-ralph-wilson', 'family_or_associate', 'Daughter', 'Daughter of James Ralph Wilson (IMG_3490)'],
	['person:diannia-louise-allen', 'person:imogene-wilson', 'family_or_associate', 'Daughter', 'Daughter of Imogene (McGee) Wilson (IMG_3500)'],
	['person:tommy-dean-allen', 'person:diannia-louise-allen', 'family_or_associate', 'Spouse', 'Married; died together Oct 31, 2024 (IMG_1270, IMG_3490)'],
	['person:linda-wilson-albany', 'person:james-ralph-wilson', 'family_or_associate', 'Daughter', 'Daughter of James Ralph Wilson; d. 1979 (IMG_3490)'],
	['person:linda-wilson-albany', 'person:imogene-wilson', 'family_or_associate', 'Daughter', 'Daughter of Imogene Wilson (IMG_3500)'],
	['person:micah-wilson', 'person:glenn-james-wilson', 'family_or_associate', 'Child', 'Child of Glenn James Wilson (IMG_3481)'],
	['person:jami-clay', 'person:glenn-james-wilson', 'family_or_associate', 'Daughter', 'Daughter of Glenn James Wilson (IMG_3481)'],
	['person:jimmy-layne-mcgee', 'person:w-a-mcgee', 'family_or_associate', 'Son', 'Son of W.A. McGee (IMG_3440, IMG_3446)'],
	['person:jimmy-layne-mcgee', 'person:jennie-lynn-mcgee', 'family_or_associate', 'Son', 'Son of Jennie Lynn (Howard) McGee (IMG_3440)'],
	['person:sherrie-ingram-mcgee', 'person:jimmy-layne-mcgee', 'family_or_associate', 'Spouse', 'Married May 17, 1985 in Bokchito, OK (IMG_3440)'],
	['person:whitney-harrison', 'person:jimmy-layne-mcgee', 'family_or_associate', 'Daughter', 'Daughter of Jimmy Layne McGee (IMG_3440)'],
	['person:whitney-harrison', 'person:sherrie-ingram-mcgee', 'family_or_associate', 'Daughter', 'Daughter of Sherrie (Ingram) McGee (IMG_3440)'],
	['person:joe-mcgee-bryan-county', 'person:w-a-mcgee', 'family_or_associate', 'Son', 'Son of W.A. McGee (IMG_3446, IMG_3440)'],
	['person:joe-mcgee-bryan-county', 'person:jennie-lynn-mcgee', 'family_or_associate', 'Son', 'Son of Jennie Lynn McGee (IMG_3446)'],
	['person:j-d-mcgee', 'person:w-a-mcgee', 'family_or_associate', 'Grandson', 'Grandson of W.A. McGee (IMG_3446)'],
	['person:jennie-lynn-mcgee', 'person:bryan-howard', 'family_or_associate', 'Daughter', 'Father-in-law Bryan Howard in W.A. McGee obituary (IMG_3446)'],
	['person:jennie-lynn-mcgee', 'person:vivian-howard', 'family_or_associate', 'Daughter', 'Mother-in-law Vivian Howard in W.A. McGee obituary (IMG_3446)'],
	['person:terry-mcgee', 'person:r-l-hopper-mcgee', 'family_or_associate', 'Son', 'Son of R.L. Hopper McGee (IMG_3434)'],
	['person:terry-mcgee', 'person:sue-mcgee', 'family_or_associate', 'Son', 'Son of Sue McGee (IMG_3443)'],
	['person:nancy-mcgee-ardmore', 'person:r-l-hopper-mcgee', 'family_or_associate', 'Daughter', 'Daughter of R.L. Hopper McGee (IMG_3434)'],
	['person:nancy-mcgee-ardmore', 'person:sue-mcgee', 'family_or_associate', 'Daughter', 'Daughter of Sue McGee (IMG_3443)'],
	['person:roy-earnest-mcgee', 'person:r-l-hopper-mcgee', 'family_or_associate', 'Son', 'Deceased son of R.L. Hopper McGee (IMG_3434)'],
	['person:roy-earnest-mcgee', 'person:sue-mcgee', 'family_or_associate', 'Son', 'Deceased son of Sue McGee (IMG_3443)'],
	['person:sue-mcgee', 'person:roy-earl-metcalf', 'family_or_associate', 'Daughter', 'Daughter of Roy Earl Metcalf (IMG_3443)'],
	['person:sue-mcgee', 'person:fay-reasor-metcalf', 'family_or_associate', 'Daughter', 'Daughter of Fay (Reasor) Metcalf (IMG_3443)'],
	['person:roy-earl-metcalf', 'person:fay-reasor-metcalf', 'family_or_associate', 'Spouse', 'Parents of Sue (Metcalf) McGee (IMG_3443)'],
	['person:gay-blevins', 'person:willard-bill-mcgee', 'family_or_associate', 'Daughter', 'Daughter of Willard "Bill" McGee (IMG_3438)'],
	['person:gay-blevins', 'person:darlene-mcgee', 'family_or_associate', 'Daughter', 'Daughter of Darlene McGee (IMG_3438)'],
	['person:ginger-frizzell', 'person:willard-bill-mcgee', 'family_or_associate', 'Daughter', 'Daughter of Willard "Bill" McGee (IMG_3438)'],
	['person:ginger-frizzell', 'person:darlene-mcgee', 'family_or_associate', 'Daughter', 'Daughter of Darlene McGee (IMG_3438)'],

	// --- Smith / Burleson / Crouch / Black family (adoptive maternal) ---
	['person:weldon-bailey-smith', 'person:adell-josephine-smith', 'family_or_associate', 'Spouse', 'Married October 15, 1931 in Gouldbusk, TX (IMG_3522, IMG_3521)'],
	['person:adell-josephine-smith', 'person:trox-burleson', 'family_or_associate', 'Daughter', 'Daughter of Trox Burleson (IMG_3510, IMG_3521)'],
	['person:adell-josephine-smith', 'person:lena-eschberger-burleson', 'family_or_associate', 'Daughter', 'Daughter of Lena (Eschberger) Burleson (IMG_3510, IMG_3521)'],
	['person:trox-burleson', 'person:lena-eschberger-burleson', 'family_or_associate', 'Spouse', 'Parents of Adell Josephine (Burleson) Smith (IMG_3510)'],
	['person:connie-gale-adams', 'person:weldon-bailey-smith', 'family_or_associate', 'Daughter', 'Daughter of Weldon Bailey ("Joe") Smith (IMG_3515, IMG_3522)'],
	['person:connie-gale-adams', 'person:adell-josephine-smith', 'family_or_associate', 'Daughter', 'Daughter of Adell Josephine (Burleson) Smith (IMG_3515, IMG_3510)'],
	['person:ronnie-dale-smith', 'person:weldon-bailey-smith', 'family_or_associate', 'Son', 'Son of W.B. "Joe" Smith (IMG_3522)'],
	['person:ronnie-dale-smith', 'person:adell-josephine-smith', 'family_or_associate', 'Son', 'Son of Adell Josephine Smith (IMG_3510, IMG_3521)'],
	['person:patsy-jo-crouch', 'person:weldon-bailey-smith', 'family_or_associate', 'Daughter', 'Daughter of W.B. "Joe" Smith (IMG_3522)'],
	['person:patsy-jo-crouch', 'person:adell-josephine-smith', 'family_or_associate', 'Daughter', 'Daughter of Adell Josephine Smith (IMG_3510)'],
	['person:willene-clark', 'person:weldon-bailey-smith', 'family_or_associate', 'Daughter', 'Daughter of W.B. "Joe" Smith (IMG_3522)'],
	['person:willene-clark', 'person:adell-josephine-smith', 'family_or_associate', 'Daughter', 'Daughter of Adell Josephine Smith (IMG_3510)'],
	['person:willene-clark', 'person:don-clark', 'family_or_associate', 'Spouse', 'Connie Adams obituary names sister Willene Clark and brother-in-law Don Clark (IMG_3515)'],
	['person:patsy-jo-crouch', 'person:r-l-crouch', 'family_or_associate', 'Spouse', 'Wife of R. L. Crouch (IMG_3480, IMG_3510)'],
	['person:r-l-crouch', 'person:ernest-crouch', 'family_or_associate', 'Son', 'Son of Ernest Crouch (IMG_3480)'],
	['person:r-l-crouch', 'person:della-crouch', 'family_or_associate', 'Son', 'Son of Della Crouch (IMG_3480)'],
	['person:ernest-crouch', 'person:della-crouch', 'family_or_associate', 'Spouse', 'Parents of R. L. Crouch (IMG_3480)'],
	['person:brenda-lynn-hooten', 'person:r-l-crouch', 'family_or_associate', 'Daughter', 'Daughter of R. L. Crouch (IMG_3480, IMG_3513)'],
	['person:brenda-lynn-hooten', 'person:patsy-jo-crouch', 'family_or_associate', 'Daughter', 'Daughter of Mrs. R. L. Crouch (IMG_3513)'],
	['person:brenda-lynn-hooten', 'person:duke-e-hooten', 'family_or_associate', 'Spouse', 'Engagement/marriage of Brenda Lynn Garner and Duke Elton Hooten (IMG_3513, IMG_3480)'],
	['person:pam-beam', 'person:r-l-crouch', 'family_or_associate', 'Daughter', 'Daughter of R. L. Crouch (IMG_3480)'],
	['person:pam-beam', 'person:patsy-jo-crouch', 'family_or_associate', 'Daughter', 'Daughter of Pat Crouch (IMG_3480)'],
	['person:lucille-smith-black', 'person:weldon-bailey-smith', 'family_or_associate', 'Sister', 'Sister of W.B. "Joe" Smith (IMG_3522)'],
	['person:alfred-lee-black', 'person:lucille-smith-black', 'family_or_associate', 'Spouse', 'Married July 25, 1936 in Coleman, TX (IMG_3523)'],
	['person:paul-smith-coleman', 'person:anita-smith-coleman', 'family_or_associate', 'Spouse', '71st wedding anniversary Feb 9 (IMG_3519)'],
	['person:paul-smith-coleman', 'person:weldon-bailey-smith', 'family_or_associate', 'Officiant (assisted funeral)', 'Rev. Paul Smith of Coleman assisted Rev. H. L. Bingham at Joe Smith funeral in Mason (IMG_3522, IMG_3519)'],
	['person:r-e-smith-brownfield', 'person:mary-irene-smith', 'family_or_associate', 'Spouse', 'Married Nov 17, 1919 in Coleman, TX; 50th anniversary 1969 (IMG_3525)'],
	['person:r-e-smith-brownfield', 'person:weldon-bailey-smith', 'possible_alignment', 'Possible brother (Richard Smith of Brownfield)', 'Joe Smith 1979 obituary lists brother Richard Smith of Brownfield; R. E. Smith clipping of Brownfield saved in family papers (IMG_3522, IMG_3525)'],

	// --- Extended Bryan County families (Farrell, Anderson, Campbell, Wright) ---
	['person:dorothy-june-anderson', 'person:loyd-russell-anderson', 'family_or_associate', 'Spouse', 'Married Feb 20, 1944 in Durant, OK (IMG_3475, IMG_3527)'],
	['person:dorothy-june-anderson', 'person:don-farrell', 'family_or_associate', 'Daughter', 'Daughter of Don Farrell (IMG_3475)'],
	['person:dorothy-june-anderson', 'person:artie-lynn-farrell', 'family_or_associate', 'Daughter', 'Daughter of Artie (Lynn) Farrell (IMG_3475)'],
	['person:don-farrell', 'person:artie-lynn-farrell', 'family_or_associate', 'Spouse', 'Parents of Dorothy June Anderson (IMG_3475)'],
	['person:lazona-joan-campbell', 'person:j-d-campbell', 'family_or_associate', 'Spouse', 'Married Jan 28, 1950 in Durant, OK (IMG_3479)'],
	['person:lazona-joan-campbell', 'person:h-a-farrell', 'family_or_associate', 'Daughter', 'Daughter of H.A. Farrell (IMG_3479)'],
	['person:lazona-joan-campbell', 'person:leona-mae-farrell', 'family_or_associate', 'Daughter', 'Daughter of Leona Mae (Adams) Farrell (IMG_3479)'],
	['person:h-a-farrell', 'person:leona-mae-farrell', 'family_or_associate', 'Spouse', 'Parents of Lazona Joan Campbell and Allen/Allan Farrell (IMG_3479)'],
	['person:allen-farrell', 'person:h-a-farrell', 'family_or_associate', 'Son', 'Brother Allan Farrell in Lazona Joan Campbell obituary (IMG_3479)'],
	['person:allen-farrell', 'person:leona-mae-farrell', 'family_or_associate', 'Son', 'Brother Allan Farrell in Lazona Joan Campbell obituary (IMG_3479)'],
	['person:allen-farrell', 'person:lazona-joan-campbell', 'family_or_associate', 'Brother', 'Surviving brother Allan Farrell of Mingus, TX (IMG_3479)'],
	['person:lois-ann-wright', 'person:jackie-lou-redmon', 'family_or_associate', 'Daughter', 'Daughter of Jackie Lou (Adams) Teague / Redmon (IMG_3473)'],
	['person:lois-ann-wright', 'person:b-g-adams', 'family_or_associate', 'Granddaughter', 'Granddaughter of B.G. Adams (IMG_3473)'],
	['person:lois-ann-wright', 'person:lois-adams-durant', 'family_or_associate', 'Granddaughter', 'Granddaughter of Lois Adams (IMG_3473)'],
	['person:b-g-adams', 'person:lois-adams-durant', 'family_or_associate', 'Spouse', 'Grandparents of Lois Ann Wright (IMG_3473)'],

	// --- Kui Sue Parker (IMG_1563) & cautious alignment lead to Kui Suk King ---
	['person:kui-sue-parker', 'person:william-parker-orlando', 'family_or_associate', 'Spouse', 'Surviving husband William Parker of Orlando, FL (IMG_1563)'],
	['person:kui-sue-parker', 'person:kui-suk-king', 'possible_alignment', 'Possible same person (unconfirmed lead)', 'IMG_1563 in Family/deaths: Kui Sue Parker (age 48, d. 2000-02-23 Orlando FL, born Busan/Puson Korea, surviving son Tim in Dallas TX) closely matches Kui Suk King (b. 1951-08-03 Kyongnam-do Korea, nicknamed Sue King, birth mother of Timothy Duane Adams in Dallas area)'],
];

if (DRY) {
	const existing = PROFILES.filter((p) => p.existingSlug).length;
	const created = PROFILES.filter((p) => !p.existingSlug).length;
	console.log(
		JSON.stringify(
			{
				dryRun: true,
				corpus: CORPUS,
				existingProfilesToUpdate: existing,
				newProfilesToCreate: created,
				totalProfiles: PROFILES.length,
				totalLinks: LINKS.length,
			},
			null,
			2,
		),
	);
	process.exit(0);
}

const stats = {
	updatedExisting: 0,
	createdNew: 0,
	updatedNew: 0,
	aliases: 0,
	locations: 0,
	timeline: 0,
	links: 0,
	missingExisting: [],
	missingLinkEndpoints: [],
};

function mergeUniqueStrings(a, b) {
	return [
		...new Set([
			...(Array.isArray(a) ? a.map(String) : []),
			...(Array.isArray(b) ? b.map(String) : []),
		]),
	];
}

withProfilesTransaction((tx) => {
	tx.exec('PRAGMA busy_timeout = 60000');

	const sourceRecordId = upsertSourceRecord(
		{
			corpus: CORPUS,
			sourceRef: 'research-drive:Family/deaths:ollama-glm-ocr-2026-11-28',
			sourceUrl: null,
			title: 'Research Drive Family/deaths Ollama (glm-ocr) digests — 91 images',
			excerpt:
				'Family funeral folders, obituaries, marriage/anniversary clippings, and birth/adoption packet OCR digests under .data/research-drive/ocr/digests/Family/deaths/.',
			metadata: {
				folder: 'Family/deaths',
				ocrEngine: 'ollama:glm-ocr:latest',
				imageCount: 91,
				importedAt: NOW,
			},
		},
		tx,
	);

	const touchedIds = [];

	for (const spec of PROFILES) {
		let profile = null;

		if (spec.existingSlug) {
			const cur = getProfile(spec.existingSlug, tx);
			if (!cur) {
				stats.missingExisting.push(spec.existingSlug);
				continue;
			}
			const nextMeta = { ...(cur.metadata || {}) };
			for (const k of spec.clearMetaKeys || []) delete nextMeta[k];
			nextMeta.corpora = mergeUniqueStrings(nextMeta.corpora, [CORPUS]);
			if (spec.replaceDigests) {
				nextMeta.ocrDigests = [...spec.replaceDigests];
			} else if (spec.digests?.length) {
				nextMeta.ocrDigests = mergeUniqueStrings(nextMeta.ocrDigests, spec.digests);
			}
			if (spec.sources?.length) {
				nextMeta.researchDriveSources = mergeUniqueStrings(
					nextMeta.researchDriveSources,
					spec.sources,
				);
			}
			if (spec.gender) nextMeta.gender = spec.gender;
			if (spec.familyRelationToUser) {
				nextMeta.familyRelationToUser = spec.familyRelationToUser;
				nextMeta.userKinshipNote = KINSHIP_NOTE;
			}
			if (spec.metadataExtra) Object.assign(nextMeta, spec.metadataExtra);
			nextMeta.userTouchedAt = NOW;

			let nextSummary = cur.summary || '';
			if (spec.replaceSummary && spec.summary) {
				nextSummary = spec.summary;
			} else if (spec.appendSummary) {
				const marker = spec.appendSummaryHeading || 'Family/deaths OCR';
				if (!nextSummary.includes(marker)) {
					nextSummary = `${nextSummary.trim()}\n\n${spec.appendSummaryHeading ? `${spec.appendSummaryHeading}\n` : ''}${spec.appendSummary}`.trim();
				}
			}

			const patch = {
				summary: nextSummary,
				metadata: nextMeta,
			};
			if (spec.renameTo && spec.renameTo !== cur.name) {
				patch.name = spec.renameTo;
				// Preserve old name as alias
				addAlias(
					{ profileId: cur.id, alias: cur.name, aliasKind: 'other_name', sourceCorpus: CORPUS },
					tx,
				);
				stats.aliases += 1;
			}
			if (spec.startDate) patch.startDate = spec.startDate;
			if (spec.endDate) patch.endDate = spec.endDate;

			profile = updateProfileFields(cur.id, patch, tx) || cur;
			stats.updatedExisting += 1;
		} else {
			const fullSlug = `person:${spec.slugTail}`;
			const pre = getProfile(fullSlug, tx);
			const meta = {
				...(pre?.metadata || {}),
				corpora: mergeUniqueStrings(pre?.metadata?.corpora, [CORPUS]),
				ocrDigests: mergeUniqueStrings(pre?.metadata?.ocrDigests, spec.digests || []),
				researchDriveSources: mergeUniqueStrings(
					pre?.metadata?.researchDriveSources,
					spec.sources || [],
				),
				userTouchedAt: NOW,
				...(spec.gender ? { gender: spec.gender } : {}),
				...(spec.familyRelationToUser
					? { familyRelationToUser: spec.familyRelationToUser, userKinshipNote: KINSHIP_NOTE }
					: {}),
				...(spec.metadataExtra || {}),
			};
			if (pre) {
				profile =
					updateProfileFields(
						pre.id,
						{
							name: spec.name,
							summary: spec.summary,
							startDate: spec.startDate ?? pre.startDate,
							endDate: spec.endDate ?? pre.endDate,
							metadata: meta,
						},
						tx,
					) || pre;
				stats.updatedNew += 1;
			} else {
				profile = upsertProfile(
					{
						profileType: 'person',
						name: spec.name,
						slug: spec.slugTail,
						status: 'pinned',
						summary: spec.summary,
						startDate: spec.startDate || null,
						endDate: spec.endDate || null,
						metadata: meta,
						sourceCorpus: CORPUS,
						skipDuplicateCheck: true,
					},
					tx,
				);
				stats.createdNew += 1;
			}
		}

		touchedIds.push(profile.id);

		for (const al of spec.aliases || []) {
			if (!al || al.toLowerCase() === profile.name.toLowerCase()) continue;
			addAlias(
				{ profileId: profile.id, alias: al, aliasKind: 'other_name', sourceCorpus: CORPUS },
				tx,
			);
			stats.aliases += 1;
		}

		for (const loc of spec.locations || []) {
			addLocation(
				{
					profileId: profile.id,
					raw: loc.raw,
					city: loc.city || null,
					state: loc.state || null,
					country: loc.country || 'US',
					role: loc.role || 'associated',
					sourceCorpus: CORPUS,
				},
				tx,
			);
			stats.locations += 1;
		}

		for (const ev of spec.timeline || []) {
			upsertTimelineEntry(
				{
					profileId: profile.id,
					eventDate: ev.date,
					datePrecision: ev.precision || 'day',
					endDate: ev.endDate || null,
					title: ev.title,
					summary: ev.summary || '',
					angle: ev.angle || 'general',
					entryKind: ev.entryKind || 'event',
					geoLabel: ev.geoLabel || null,
					confidence: 0.95,
					sourceCorpus: CORPUS,
					sourceRecordId,
				},
				tx,
			);
			stats.timeline += 1;
		}
	}

	// Update outdated link evidence on Oscar Claude McGee <-> Bennie M. Adams & Rufene Adams if needed
	const bennieM = getProfile('person:bennie-m-adams', tx);
	const oscar = getProfile('person:oscar-claude-mcgee', tx);
	if (bennieM && oscar) {
		tx.prepare(
			`UPDATE profile_links
			 SET evidence_note = ?, updated_at = ?
			 WHERE from_profile_id = ? AND to_profile_id = ? AND evidence_note LIKE '%distinct from grandson%'`,
		).run(
			'Son-in-law of Oscar & Laura McGee; husband of Rufene (McGee) Adams (m. 1947-05-17); father of Bennie C. Adams & adoptive paternal grandfather of Timothy Duane Adams (IMG_3512)',
			NOW,
			bennieM.id,
			oscar.id,
		);
	}

	for (const [fromSlug, toSlug, relationType, roleLabel, evidenceNote] of LINKS) {
		const fromP = getProfile(fromSlug, tx);
		const toP = getProfile(toSlug, tx);
		if (!fromP || !toP) {
			stats.missingLinkEndpoints.push({ fromSlug, toSlug, foundFrom: !!fromP, foundTo: !!toP });
			continue;
		}
		upsertProfileLink(
			{
				fromProfileId: fromP.id,
				toProfileId: toP.id,
				relationType,
				roleLabel,
				status: relationType === 'possible_alignment' ? 'hypothesis' : 'observed',
				confidence: relationType === 'possible_alignment' ? 0.65 : 0.92,
				sourceCorpus: CORPUS,
				sourceRecordId,
				evidenceNote,
			},
			tx,
		);
		stats.links += 1;
	}

	touchProfilesForUserAction([...new Set(touchedIds)], tx);
});

console.log(JSON.stringify({ ok: true, corpus: CORPUS, ...stats }, null, 2));
