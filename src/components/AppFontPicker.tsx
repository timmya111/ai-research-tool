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
import { CONTROL_INPUT, TOP_CHROME_BTN } from '@/lib/research/uiTheme';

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
			<label className={`font-picker-panel ${className}`.trim()}>
				<span className='font-picker-panel__label'>{scope === 'profile-detail' ? 'detail face' : 'app face'}</span>
				<select
					value={ready ? fontId : DEFAULT_APP_FONT_ID}
					onChange={(e) => onChange(e.target.value)}
					aria-label={ariaLabel}
					className={`${CONTROL_INPUT} font-picker-panel__select`}>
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
		<label className={`${TOP_CHROME_BTN} font-picker-chrome ${className}`.trim()} title={title}>
			<span className='font-picker-chrome__label'>Font</span>
			<select
				value={ready ? fontId : DEFAULT_APP_FONT_ID}
				onChange={(e) => onChange(e.target.value)}
				aria-label={ariaLabel}
				className='font-picker-chrome__select'>
				{APP_FONT_PRESETS.map((p) => (
					<option key={p.id} value={p.id} className='font-picker-chrome__option'>
						{p.label}
					</option>
				))}
			</select>
		</label>
	);
}
