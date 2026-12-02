'use client';

import { useCallback, useEffect, useState } from 'react';
import {
	APP_FONT_PRESETS,
	DEFAULT_APP_FONT_ID,
	applyAppFont,
	loadAppFontId,
} from '@/lib/research/appFonts';
import { TOP_CHROME_BTN } from '@/lib/research/uiTheme';

type AppFontPickerProps = {
	/** Compact select for top chrome; `panel` for chat options. */
	variant?: 'chrome' | 'panel';
	className?: string;
};

export default function AppFontPicker({ variant = 'chrome', className = '' }: AppFontPickerProps) {
	const [fontId, setFontId] = useState(DEFAULT_APP_FONT_ID);
	const [ready, setReady] = useState(false);

	useEffect(() => {
		const timer = window.setTimeout(() => {
			const id = loadAppFontId();
			setFontId(id);
			applyAppFont(id);
			setReady(true);
		}, 0);
		return () => window.clearTimeout(timer);
	}, []);

	const onChange = useCallback((next: string) => {
		setFontId(next);
		applyAppFont(next);
	}, []);

	if (variant === 'panel') {
		return (
			<label className={`flex flex-wrap items-center gap-2 text-[12px] text-[#c8d7e6] ${className}`.trim()}>
				<span className='text-[#6b8499]'>app face</span>
				<select
					value={ready ? fontId : DEFAULT_APP_FONT_ID}
					onChange={(e) => onChange(e.target.value)}
					aria-label='App UI font'
					className='min-w-[200px] rounded-md border border-[#3b82f6]/40 bg-[lab(5_4.06_-17.11_/0.55)] px-2 py-1 font-mono text-[12px] text-[#e8eeff]'>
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
			className={`inline-flex h-8 max-w-[14rem] shrink-0 items-center gap-1.5 ${TOP_CHROME_BTN} ${className}`.trim()}
			title='App UI font'>
			<span className='hidden text-[10px] uppercase tracking-wide opacity-70 sm:inline'>Font</span>
			<select
				value={ready ? fontId : DEFAULT_APP_FONT_ID}
				onChange={(e) => onChange(e.target.value)}
				aria-label='App UI font'
				className='max-w-[11rem] cursor-pointer border-0 bg-transparent py-0 text-[12px] text-[#e8eeff] outline-none'>
				{APP_FONT_PRESETS.map((p) => (
					<option key={p.id} value={p.id} className='bg-[#0a1430] text-[#e8eeff]'>
						{p.label}
					</option>
				))}
			</select>
		</label>
	);
}
