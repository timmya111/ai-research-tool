'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import AppFontPicker from '@/components/AppFontPicker';
import {
	CHAT_FONT_PRESETS,
	type ChatFontSelection,
} from '@/lib/research/chatFonts';
import { CONTROL_BTN, CONTROL_INPUT } from '@/lib/research/uiTheme';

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
			className={`ascii-options__toggle${selected ? ' ascii-options__toggle--selected' : ''}`}
		>
			<span className={`ascii-options__mark${checked ? ' ascii-options__mark--checked' : ''}`}>
				{mark}
			</span>
			<span className="ascii-options__label">{label}</span>
			{hint ? <span className="ascii-options__hint">· {hint}</span> : null}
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
			className="ascii-options"
		>
			<pre className="ascii-options__banner">
{`┌─ options ─────────────────────────────────────────
│  ↑↓ select · Enter/Space toggle · / for slash cmds
└───────────────────────────────────────────────────`}
			</pre>
			<div className="ascii-options__group">
				<p className="ascii-options__heading">knowledge</p>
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
			<div className="ascii-options__group ascii-options__group--bordered">
				<p className="ascii-options__heading">app ui font</p>
				<AppFontPicker variant="panel" />
			</div>
			<div className="ascii-options__group ascii-options__group--bordered">
				<p className="ascii-options__heading">chat font</p>
				<label className="ascii-options__field">
					<span className="ascii-options__field-label">face</span>
					<select
						value={chatFont.presetId}
						onChange={(e) =>
							onChatFontChange({
								...chatFont,
								presetId: e.target.value,
							})
						}
						className={`ascii-options__select ${CONTROL_INPUT}`}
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
					<label className="ascii-options__field ascii-options__field--full">
						<span className="ascii-options__field-label">family</span>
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
							className={`ascii-options__input ${CONTROL_INPUT}`}
						/>
					</label>
				) : null}
				<label className="ascii-options__field">
					<span className="ascii-options__field-label">your color</span>
					<input
						type="color"
						value={/^#[0-9a-fA-F]{6}$/.test(chatFont.userColor) ? chatFont.userColor : '#f0b27a'}
						onChange={(e) =>
							onChatFontChange({
								...chatFont,
								userColor: e.target.value,
							})
						}
						className="ascii-options__color"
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
						className={`ascii-options__hex-input ${CONTROL_INPUT}`}
					/>
				</label>
				<p className="ascii-options__note">
					chat only · lighter weight · your prompts use “your color” · saved in this browser
				</p>
			</div>
			<div className="ascii-options__group ascii-options__group--bordered">
				<p className="ascii-options__heading">session</p>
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
					<label className="ascii-options__field ascii-options__field--spaced">
						<span className="ascii-options__field-label">model</span>
						<select
							value={model}
							onChange={(e) => onModel(e.target.value)}
							disabled={busy}
							className={`ascii-options__select ascii-options__select--model ${CONTROL_INPUT}`}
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
						className={`ascii-options__btn ascii-options__btn--mt ${CONTROL_BTN}${
							isSelected('advancedModel') ? ' ascii-options__btn--selected' : ''
						}`}
					>
						[ advanced model… ]
					</button>
				)}
			</div>
			<div className="ascii-options__group ascii-options__group--bordered ascii-options__group--meta">
				<p className="ascii-options__status-mint">{ollamaLine}</p>
				<p className="ascii-options__status-line">{canvasInfo}</p>

				<div className="ascii-options__btn-row">
					<button
						id="opt-connectLive"
						ref={bindRef('connectLive')}
						type="button"
						role="option"
						aria-selected={isSelected('connectLive')}
						disabled={busy}
						onClick={() => activate('connectLive')}
						onMouseEnter={() => focusItem('connectLive')}
						className={`ascii-options__btn ${CONTROL_BTN}${
							isSelected('connectLive') ? ' ascii-options__btn--selected' : ''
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
						className={`ascii-options__btn ${CONTROL_BTN}${
							isSelected('refreshCanvas') ? ' ascii-options__btn--selected' : ''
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
						className={`ascii-options__btn ${CONTROL_BTN}${
							isSelected('pasteSnapshot') ? ' ascii-options__btn--selected' : ''
						}`}
					>
						{showPaste ? '[ hide paste ]' : '[ paste snapshot ]'}
					</button>
				</div>
				{showPaste ? (
					<div className="ascii-options__paste">
						<textarea
							value={pastedJson}
							onChange={(e) => onPastedJson(e.target.value)}
							rows={4}
							placeholder='{"nodeCount":…,"nodes":[…],…}'
							className={`ascii-options__textarea ${CONTROL_INPUT}`}
						/>
						<button
							id="opt-applyPaste"
							ref={bindRef('applyPaste')}
							type="button"
							role="option"
							aria-selected={isSelected('applyPaste')}
							onClick={() => activate('applyPaste')}
							onMouseEnter={() => focusItem('applyPaste')}
							className={`ascii-options__btn ${CONTROL_BTN}${
								isSelected('applyPaste') ? ' ascii-options__btn--selected' : ''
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
