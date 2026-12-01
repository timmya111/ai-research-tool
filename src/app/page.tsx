import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

/** Base domain lands on Entity Profiles; chat lives at `/chat`. */
export default function HomePage() {
	redirect('/profiles');
}
