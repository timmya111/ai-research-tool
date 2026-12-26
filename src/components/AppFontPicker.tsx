'use client';

import { useCallback, useEffect, useState } from 'react';
import {
	APP_FONT_PRESETS,
	DEFAULT_PROFILE_DETAIL_FONT_ID,
	applyProfileDetailFont,
	loadProfileDetailFontId,
} from '@/lib/research/appFonts';
import { CONTROL_INPUT, TOP_CHROME_BTN } from '@/lib/research/uiTheme';

type AppFontPickerProps = {
	/** Compact select for top chrome; `panel` for Profiles settings. */
	variant?: 'chrome' | 'panel';
	/**
	 * Font picker only affects the overview summary box.
	 * Main app + dossier body stay on Barlow.
	 */
	scope?: 'profile-detail';
	className?: string;
};

export default function AppFontPicker({
	variant = 'chrome',
	scope: _scope = 'profile-detail',
	className = '',
}: AppFontPickerProps) {
	const [fontId, setFontId] = useState(DEFAULT_PROFILE_DETAIL_FONT_ID);
	const [ready, setReady] = useState(false);

	useEffect(() => {
		const timer = window.setTimeout(() => {
			const id = loadProfileDetailFontId();
			setFontId(id);
			applyProfileDetailFont(id);
			setReady(true);
		}, 0);
		return () => window.clearTimeout(timer);
	}, []);

	const onChange = useCallback((next: string) => {
		setFontId(next);
		applyProfileDetailFont(next);
	}, []);

	const ariaLabel = 'Summary font';
	const title = 'Summary box font';

	if (variant === 'panel') {
		return (
			<label className={`font-picker-panel ${className}`.trim()}>
				<span className='font-picker-panel__label'>summary face</span>
				<select
					value={ready ? fontId : DEFAULT_PROFILE_DETAIL_FONT_ID}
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
				value={ready ? fontId : DEFAULT_PROFILE_DETAIL_FONT_ID}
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
