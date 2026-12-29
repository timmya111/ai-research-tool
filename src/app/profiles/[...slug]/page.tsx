import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import ProfilesClient from '@/components/ProfilesClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export default async function ProfilesCatchAllPage({
	params,
}: {
	params: Promise<{ slug: string[] }>;
}) {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className="localhost-guard">
				<h1 className="localhost-guard__title">Entity Profiles &amp; Alignment</h1>
				<p className="localhost-guard__text">
					This page is available on <code>localhost</code> only.
				</p>
			</main>
		);
	}

	const { slug } = await params;
	const parts = (slug || []).map((s) => decodeURIComponent(s).trim()).filter(Boolean);

	if (parts[0] === 'alignments') {
		return <ProfilesClient initialView="alignments" />;
	}

	if (parts[0] === 'tree') {
		return <ProfilesClient initialView="tree" />;
	}

	if (parts[0] === 'notes') {
		const noteId = parts[1] ? parts.slice(1).join('/') : undefined;
		return <ProfilesClient initialNoteId={noteId} />;
	}

	if (parts[0] === 'pipeline' || parts[0] === 'telemetry') {
		redirect('/profiles/pipeline');
	}

	// /profiles/{type}/{slug}/graph|logistics → typed studio routes (avoid slug mash).
	const trail = parts[parts.length - 1];
	if ((trail === 'graph' || trail === 'logistics') && parts.length >= 3) {
		const type = parts[0];
		const slugPart = parts.slice(1, -1).join('-');
		redirect(`/profiles/${encodeURIComponent(type)}/${encodeURIComponent(slugPart)}/${trail}`);
	}

	const initialProfileSlug =
		parts.length >= 2
			? `${parts[0]}:${parts.slice(1).join('-')}`
			: parts.length === 1
				? parts[0]
				: undefined;

	return <ProfilesClient initialProfileSlug={initialProfileSlug} />;
}
