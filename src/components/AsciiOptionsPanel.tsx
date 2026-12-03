'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import AppFontPicker from '@/components/AppFontPicker';
import {
	CHAT_FONT_PRESETS,
	type ChatFontSelection,
} from '@/lib/research/chatFonts';
import { CONTROL_BTN, CONTROL_INPUT, PANEL_DIVIDER } from '@/lib/research/uiTheme';

type AsciiOptionsPanelProps = {
	persistChat: boolean;
	persistFetches: boolean;
	ragAuto: boolean;
	aboutNodeGraph: boolean;
	autoMode: boolean;
	model: string;
	preferredModels: string[];
	projectId: string | null;
	busy: boolean;
	togglesDisabled: boolean;
	showAdvancedModel: boolean;
	canvasInfo: string;
	ollamaLine: string;
	showPaste: boolean;
	pastedJson: string;
	chatFont: ChatFontSelection;
	onPersistChat: (on: boolean) => void;
	onPersistFetches: (on: boolean) => void;
	onRagAuto: (on: boolean) => void;
	onAboutNodeGraph: (on: boolean) => void;
	onAutoMode: (on: boolean) => void;
	onModel: (model: string) => void;
	onShowAdvancedModel: (on: boolean) => void;
	onConnectLiveGraph: () => void;
	onRefreshCanvas: () => void;
	onTogglePaste: () => void;
	onPastedJson: (v: string) => void;
	onApplyPaste: () => void;
	onChatFontChange: (sel: ChatFontSelection) => void;
};

type OptionId =
	| 'persistChat'
	| 'persistFetches'
	| 'ragAuto'
	| 'aboutNodeGraph'
	| 'autoMode'
	| 'advancedModel'
	| 'connectLive'
	| 'refreshCanvas'
	| 'pasteSnapshot'
	| 'applyPaste';

function AsciiToggle({
	checked,
	label,
	hint,
	disabled,
	selected,
	onToggle,
	onFocusItem,
}: {
	checked: boolean;
	label: string;
	hint?: string;
	disabled?: boolean;
	selected?: boolean;
	onToggle: () => void;
	onFocusItem?: () => void;
}) {
	const mark = checked ? '[x]' : '[ ]';
	return (
		<button
			type="button"
			role="option"
			aria-selected={selected}
			disabled={disabled}
			onClick={onToggle}
			onMouseEnter={onFocusItem}
			onKeyDown={(e) => {
				// Let the parent listbox own ↑↓ / Enter / Space so Space does not double-toggle.
				if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
				}
			}}
			className={`flex w-full cursor-pointer items-baseline gap-2 border-0 px-1.5 py-0.5 text-left font-mono text-[12px] text-term-fg disabled:cursor-not-allowed disabled:opacity-40 ${
				selected ? 'bg-[#3b82f6]/30 text-app-fg' : 'bg-transparent'
			}`}
		>
			<span className={checked ? 'text-[#86efac]' : 'text-app-muted-2'}>{mark}</span>
			<span className="text-app-fg">{label}</span>
			{hint ? <span className="truncate text-[11px] text-app-muted-2">· {hint}</span> : null}
		</button>
	);
}

export default function AsciiOptionsPanel(props: AsciiOptionsPanelProps) {
	const {
		persistChat,
		persistFetches,
		ragAuto,
		aboutNodeGraph,
		autoMode,
		model,
		preferredModels,
		projectId,
		busy,
		togglesDisabled,
		showAdvancedModel,
		canvasInfo,
		ollamaLine,
		showPaste,
		pastedJson,
		chatFont,
		onPersistChat,
		onPersistFetches,
		onRagAuto,
		onAboutNodeGraph,
		onAutoMode,
		onModel,
		onShowAdvancedModel,
		onConnectLiveGraph,
		onRefreshCanvas,
		onTogglePaste,
		onPastedJson,
		onApplyPaste,
		onChatFontChange,
	} = props;

	const rootRef = useRef<HTMLDivElement | null>(null);
	const selectedRef = useRef<HTMLElement | null>(null);
	const selectedIndexRef = useRef(0);
	const [selectedIndex, setSelectedIndex] = useState(0);

	const showModelPicker = !autoMode || showAdvancedModel;

	const optionIds = useMemo((): OptionId[] => {
		const ids: OptionId[] = [
			'persistChat',
			'persistFetches',
			'ragAuto',
			'aboutNodeGraph',
			'autoMode',
		];
		if (!showModelPicker) ids.push('advancedModel');
		ids.push('connectLive', 'refreshCanvas', 'pasteSnapshot');
		if (showPaste) ids.push('applyPaste');
		return ids;
	}, [showModelPicker, showPaste]);

	const optionIdsRef = useRef(optionIds);
	optionIdsRef.current = optionIds;

	const moveSelect = useCallback((next: number) => {
		selectedIndexRef.current = next;
		setSelectedIndex(next);
	}, []);

	useEffect(() => {
		const capped = Math.min(selectedIndexRef.current, Math.max(0, optionIds.length - 1));
		moveSelect(capped);
	}, [moveSelect, optionIds.length]);

	useEffect(() => {
		selectedRef.current?.scrollIntoView({ block: 'nearest' });
	}, [selectedIndex, optionIds]);

	useEffect(() => {
		const el = rootRef.current;
		if (!el) return;
		const t = window.setTimeout(() => el.focus(), 0);
		return () => window.clearTimeout(t);
	}, []);

	const activate = useCallback(
		(id: OptionId) => {
			switch (id) {
				case 'persistChat':
					if (!togglesDisabled) onPersistChat(!persistChat);
					break;
				case 'persistFetches':
					if (!togglesDisabled) onPersistFetches(!persistFetches);
					break;
				case 'ragAuto':
					if (!togglesDisabled) onRagAuto(!ragAuto);
					break;
				case 'aboutNodeGraph':
					if (!busy) onAboutNodeGraph(!aboutNodeGraph);
					break;
				case 'autoMode':
					if (!busy) onAutoMode(!autoMode);
					break;
				case 'advancedModel':
					if (!busy) {
						onShowAdvancedModel(true);
						onAutoMode(false);
					}
					break;
				case 'connectLive':
					if (!busy) onConnectLiveGraph();
					break;
				case 'refreshCanvas':
					if (!busy) onRefreshCanvas();
					break;
				case 'pasteSnapshot':
					if (!busy) onTogglePaste();
					break;
				case 'applyPaste':
					onApplyPaste();
					break;
			}
		},
		[
			aboutNodeGraph,
			autoMode,
			busy,
			onAboutNodeGraph,
			onApplyPaste,
			onAutoMode,
			onConnectLiveGraph,
			onPersistChat,
			onPersistFetches,
			onRagAuto,
			onRefreshCanvas,
			onShowAdvancedModel,
			onTogglePaste,
			persistChat,
			persistFetches,
			ragAuto,
			togglesDisabled,
		],
	);

	const activateRef = useRef(activate);
	activateRef.current = activate;

	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		const target = e.target as HTMLElement | null;
		if (target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT' || target?.tagName === 'INPUT') {
			return;
		}
		const ids = optionIdsRef.current;
		if (!ids.length) return;
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			e.stopPropagation();
			moveSelect((selectedIndexRef.current + 1) % ids.length);
			return;
		}
		if (e.key === 'ArrowUp') {
			e.preventDefault();
			e.stopPropagation();
			moveSelect((selectedIndexRef.current - 1 + ids.length) % ids.length);
			return;
		}
		if (e.key === 'Enter' || e.key === ' ') {
			// Prevent Space from also synthesizing a click on a nested <button> (double-toggle).
			e.preventDefault();
			e.stopPropagation();
			const id = ids[selectedIndexRef.current];
			if (id) activateRef.current(id);
		}
	};

	const onKeyUp = (e: KeyboardEvent<HTMLDivElement>) => {
		if (e.key === ' ' || e.key === 'Enter') {
			e.preventDefault();
			e.stopPropagation();
		}
	};

	const isSelected = (id: OptionId) => optionIds[selectedIndex] === id;
	const focusItem = (id: OptionId) => {
		const idx = optionIds.indexOf(id);
		if (idx >= 0) moveSelect(idx);
	};
	const bindRef = (id: OptionId) => (el: HTMLElement | null) => {
		if (isSelected(id)) selectedRef.current = el;
	};

	return (
		<div
			ref={rootRef}
			tabIndex={0}
			role="listbox"
			aria-label="Options"
			aria-activedescendant={optionIds[selectedIndex] ? `opt-${optionIds[selectedIndex]}` : undefined}
			onKeyDown={onKeyDown}
			onKeyUp={onKeyUp}
			className="overflow-visible font-mono text-[12px] leading-relaxed outline-none focus-visible:ring-1 focus-visible:ring-[#2dd4bf]/35"
		>
			<pre className={`m-0 border-b px-0 py-2 text-app-muted-2 ${PANEL_DIVIDER}`}>
{`┌─ options ─────────────────────────────────────────
│  ↑↓ select · Enter/Space toggle · / for slash cmds
└───────────────────────────────────────────────────`}
			</pre>
			<div className="space-y-0.5 px-0 py-2">
				<p className="m-0 text-[10px] uppercase tracking-wide text-app-muted-2">knowledge</p>
				<div id="opt-persistChat" ref={bindRef('persistChat')}>
					<AsciiToggle
						checked={persistChat}
						disabled={togglesDisabled}
						selected={isSelected('persistChat')}
						label="remember answers"
						hint="save Q+A to auto-resolved project"
						onToggle={() => activate('persistChat')}
						onFocusItem={() => focusItem('persistChat')}
					/>
				</div>
				<div id="opt-persistFetches" ref={bindRef('persistFetches')}>
					<AsciiToggle
						checked={persistFetches}
						disabled={togglesDisabled}
						selected={isSelected('persistFetches')}
						label="save successful fetches"
						hint="index fetch_url bodies"
						onToggle={() => activate('persistFetches')}
						onFocusItem={() => focusItem('persistFetches')}
					/>
				</div>
				<div id="opt-ragAuto" ref={bindRef('ragAuto')}>
					<AsciiToggle
						checked={ragAuto}
						disabled={togglesDisabled}
						selected={isSelected('ragAuto')}
						label="auto-retrieve"
						hint="inject local snippets before answer"
						onToggle={() => activate('ragAuto')}
						onFocusItem={() => focusItem('ragAuto')}
					/>
				</div>
			</div>
			<div className={`space-y-1 border-t px-0 py-2 ${PANEL_DIVIDER}`}>
				<p className="m-0 text-[10px] uppercase tracking-wide text-app-muted-2">app ui font</p>
				<AppFontPicker variant="panel" />
			</div>
			<div className={`space-y-1 border-t px-0 py-2 ${PANEL_DIVIDER}`}>
				<p className="m-0 text-[10px] uppercase tracking-wide text-app-muted-2">chat font</p>
				<label className="flex flex-wrap items-center gap-2 text-[12px] text-term-fg">
					<span className="text-app-muted-2">face</span>
					<select
						value={chatFont.presetId}
						onChange={(e) =>
							onChatFontChange({
								...chatFont,
								presetId: e.target.value,
							})
						}
						className={`min-w-[200px] px-2 py-1 font-mono text-[12px] ${CONTROL_INPUT}`}
					>
						{CHAT_FONT_PRESETS.map((p) => (
							<option key={p.id} value={p.id}>
								{p.label}
							</option>
						))}
						<option value="custom">Custom Google Font…</option>
					</select>
				</label>
				{chatFont.presetId === 'custom' ? (
					<label className="flex w-full flex-wrap items-center gap-2 text-[12px] text-term-fg">
						<span className="text-app-muted-2">family</span>
						<input
							type="text"
							value={chatFont.customFamily}
							placeholder='e.g. Space Mono'
							onChange={(e) =>
								onChatFontChange({
									...chatFont,
									presetId: 'custom',
									customFamily: e.target.value,
								})
							}
							className={`min-w-[200px] flex-1 px-2 py-1 font-mono text-[12px] ${CONTROL_INPUT}`}
						/>
					</label>
				) : null}
				<label className="flex flex-wrap items-center gap-2 text-[12px] text-term-fg">
					<span className="text-app-muted-2">your color</span>
					<input
						type="color"
						value={/^#[0-9a-fA-F]{6}$/.test(chatFont.userColor) ? chatFont.userColor : '#f0b27a'}
						onChange={(e) =>
							onChatFontChange({
								...chatFont,
								userColor: e.target.value,
							})
						}
						className="h-7 w-10 cursor-pointer border border-[#2dd4bf]/30 bg-transparent p-0"
						title="Your message color"
					/>
					<input
						type="text"
						value={chatFont.userColor}
						onChange={(e) =>
							onChatFontChange({
								...chatFont,
								userColor: e.target.value,
							})
						}
						placeholder="#f0b27a"
						className={`w-[7.5rem] px-2 py-1 font-mono text-[12px] ${CONTROL_INPUT}`}
					/>
				</label>
				<p className="m-0 text-[10px] text-app-muted-2">
					chat only · lighter weight · your prompts use “your color” · saved in this browser
				</p>
			</div>
			<div className={`space-y-0.5 border-t px-0 py-2 ${PANEL_DIVIDER}`}>
				<p className="m-0 text-[10px] uppercase tracking-wide text-app-muted-2">session</p>
				<div id="opt-aboutNodeGraph" ref={bindRef('aboutNodeGraph')}>
					<AsciiToggle
						checked={aboutNodeGraph}
						disabled={busy}
						selected={isSelected('aboutNodeGraph')}
						label="question about node graph"
						hint="attach FINRA canvas snapshot"
						onToggle={() => activate('aboutNodeGraph')}
						onFocusItem={() => focusItem('aboutNodeGraph')}
					/>
				</div>
				<div id="opt-autoMode" ref={bindRef('autoMode')}>
					<AsciiToggle
						checked={autoMode}
						disabled={busy}
						selected={isSelected('autoMode')}
						label="auto model"
						hint={autoMode ? 'GPU-resident tools model' : 'manual override'}
						onToggle={() => activate('autoMode')}
						onFocusItem={() => focusItem('autoMode')}
					/>
				</div>
				{showModelPicker ? (
					<label className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-term-fg">
						<span className="text-app-muted-2">model</span>
						<select
							value={model}
							onChange={(e) => onModel(e.target.value)}
							disabled={busy}
							className={`min-w-[180px] px-2 py-1 font-mono text-[12px] ${CONTROL_INPUT}`}
						>
							{preferredModels.map((m) => (
								<option key={m} value={m}>
									{m}
								</option>
							))}
						</select>
					</label>
				) : (
					<button
						id="opt-advancedModel"
						ref={bindRef('advancedModel')}
						type="button"
						role="option"
						aria-selected={isSelected('advancedModel')}
						disabled={busy}
						onClick={() => activate('advancedModel')}
						onMouseEnter={() => focusItem('advancedModel')}
						className={`mt-1 cursor-pointer px-2 py-1 text-[11px] ${CONTROL_BTN} ${
							isSelected('advancedModel') ? 'ring-1 ring-[#3b82f6]/60' : ''
						}`}
					>
						[ advanced model… ]
					</button>
				)}
			</div>
			<div className={`space-y-1 border-t px-0 py-2 text-[11px] text-app-muted-2 ${PANEL_DIVIDER}`}>
				<p className="m-0 truncate text-term-mint">{ollamaLine}</p>
				<p className="m-0 truncate">{canvasInfo}</p>

				<div className="flex flex-wrap gap-2 pt-1">
					<button
						id="opt-connectLive"
						ref={bindRef('connectLive')}
						type="button"
						role="option"
						aria-selected={isSelected('connectLive')}
						disabled={busy}
						onClick={() => activate('connectLive')}
						onMouseEnter={() => focusItem('connectLive')}
						className={`cursor-pointer px-2 py-1 text-[11px] ${CONTROL_BTN} ${
							isSelected('connectLive') ? 'ring-1 ring-[#3b82f6]/60' : ''
						}`}
					>
						[ connect live graph ]
					</button>
					<button
						id="opt-refreshCanvas"
						ref={bindRef('refreshCanvas')}
						type="button"
						role="option"
						aria-selected={isSelected('refreshCanvas')}
						disabled={busy}
						onClick={() => activate('refreshCanvas')}
						onMouseEnter={() => focusItem('refreshCanvas')}
						className={`cursor-pointer px-2 py-1 text-[11px] ${CONTROL_BTN} ${
							isSelected('refreshCanvas') ? 'ring-1 ring-[#3b82f6]/60' : ''
						}`}
					>
						[ refresh canvas ]
					</button>
					<button
						id="opt-pasteSnapshot"
						ref={bindRef('pasteSnapshot')}
						type="button"
						role="option"
						aria-selected={isSelected('pasteSnapshot')}
						disabled={busy}
						onClick={() => activate('pasteSnapshot')}
						onMouseEnter={() => focusItem('pasteSnapshot')}
						className={`cursor-pointer px-2 py-1 text-[11px] ${CONTROL_BTN} ${
							isSelected('pasteSnapshot') ? 'ring-1 ring-[#3b82f6]/60' : ''
						}`}
					>
						{showPaste ? '[ hide paste ]' : '[ paste snapshot ]'}
					</button>
				</div>
				{showPaste ? (
					<div className="pt-2">
						<textarea
							value={pastedJson}
							onChange={(e) => onPastedJson(e.target.value)}
							rows={4}
							placeholder='{"nodeCount":…,"nodes":[…],…}'
							className={`mb-2 w-full resize-y p-2 font-mono text-[11px] ${CONTROL_INPUT}`}
						/>
						<button
							id="opt-applyPaste"
							ref={bindRef('applyPaste')}
							type="button"
							role="option"
							aria-selected={isSelected('applyPaste')}
							onClick={() => activate('applyPaste')}
							onMouseEnter={() => focusItem('applyPaste')}
							className={`cursor-pointer px-2 py-1 text-[11px] ${CONTROL_BTN} ${
								isSelected('applyPaste') ? 'ring-1 ring-[#3b82f6]/60' : ''
							}`}
						>
							[ apply pasted snapshot ]
						</button>
					</div>
				) : null}
			</div>
		</div>
	);
}
