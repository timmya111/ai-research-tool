'use client';

import { useCallback, useEffect, useState } from 'react';
import {
	APP_FONT_PRESETS,
	DEFAULT_APP_FONT_ID,
	applyAppFont,
	applyProfileDetailFont,
	loadAppFontId,
	loadProfileDetailFontId,
} from '@/lib/research/appFonts';
import { TOP_CHROME_BTN } from '@/lib/research/uiTheme';

type AppFontPickerProps = {
	/** Compact select for top chrome; `panel` for chat options. */
	variant?: 'chrome' | 'panel';
	/**
	 * `document` — whole app (Dashboard / chat).
	 * `profile-detail` — Profiles right-hand dossier only (left list + chrome unchanged).
	 */
	scope?: 'document' | 'profile-detail';
	className?: string;
};

export default function AppFontPicker({
	variant = 'chrome',
	scope = 'document',
	className = '',
}: AppFontPickerProps) {
	const [fontId, setFontId] = useState(DEFAULT_APP_FONT_ID);
	const [ready, setReady] = useState(false);

	useEffect(() => {
		const timer = window.setTimeout(() => {
			if (scope === 'profile-detail') {
				const id = loadProfileDetailFontId();
				setFontId(id);
				applyProfileDetailFont(id);
			} else {
				const id = loadAppFontId();
				setFontId(id);
				applyAppFont(id);
			}
			setReady(true);
		}, 0);
		return () => window.clearTimeout(timer);
	}, [scope]);

	const onChange = useCallback(
		(next: string) => {
			setFontId(next);
			if (scope === 'profile-detail') applyProfileDetailFont(next);
			else applyAppFont(next);
		},
		[scope],
	);

	const ariaLabel = scope === 'profile-detail' ? 'Profile detail font' : 'App UI font';
	const title = scope === 'profile-detail' ? 'Profile detail font' : 'App UI font';

	if (variant === 'panel') {
		return (
			<label className={`flex flex-wrap items-center gap-2 text-[12px] text-term-fg ${className}`.trim()}>
				<span className='text-app-muted-2'>{scope === 'profile-detail' ? 'detail face' : 'app face'}</span>
				<select
					value={ready ? fontId : DEFAULT_APP_FONT_ID}
					onChange={(e) => onChange(e.target.value)}
					aria-label={ariaLabel}
					className='min-w-[200px] rounded-md border border-app-control-border bg-app-control-bg px-2 py-1 font-mono text-[12px] text-app-fg'>
					{APP_FONT_PRESETS.map((p) => (
						<option key={p.id} value={p.id}>
							{p.label}
						</option>
					))}
				</select>
			</label>
		);
	}

	return (
		<label
			className={`inline-flex h-8 max-w-[20rem] shrink-0 items-center gap-1.5 ${TOP_CHROME_BTN} ${className}`.trim()}
			title={title}>
			<span className='hidden text-[10px] uppercase tracking-wide opacity-70 sm:inline'>Font</span>
			<select
				value={ready ? fontId : DEFAULT_APP_FONT_ID}
				onChange={(e) => onChange(e.target.value)}
				aria-label={ariaLabel}
				className='max-w-[17rem] cursor-pointer border-0 bg-transparent py-0 text-[12px] text-app-fg outline-none'>
				{APP_FONT_PRESETS.map((p) => (
					<option key={p.id} value={p.id} className='bg-app-surface text-app-fg'>
						{p.label}
					</option>
				))}
			</select>
		</label>
	);
}
