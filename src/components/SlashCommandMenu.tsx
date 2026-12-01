'use client';

import { useEffect, useRef } from 'react';
import type { SlashCommand } from '@/lib/research/slashCommands';
import { PANEL_DIVIDER } from '@/lib/research/uiTheme';

type SlashCommandMenuProps = {
	items: SlashCommand[];
	selectedIndex: number;
	onSelectIndex: (index: number) => void;
	onChoose: (cmd: SlashCommand) => void;
};

export default function SlashCommandMenu({
	items,
	selectedIndex,
	onSelectIndex,
	onChoose,
}: SlashCommandMenuProps) {
	const listRef = useRef<HTMLDivElement | null>(null);
	const selectedRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		selectedRef.current?.scrollIntoView({ block: 'nearest' });
	}, [selectedIndex, items]);

	if (!items.length) {
		return (
			<div
				id="slash-command-listbox"
				role="listbox"
				aria-label="Slash commands"
				className="absolute bottom-full left-0 z-40 mb-1 w-full max-w-xl overflow-hidden border border-[rgba(94,234,212,0.35)] bg-[#02080f] shadow-lg"
			>
				<p className="m-0 px-3 py-2 font-mono text-[12px] text-[#6b8499]">No matching commands</p>
			</div>
		);
	}

	return (
		<div
			ref={listRef}
			id="slash-command-listbox"
			role="listbox"
			aria-label="Slash commands"
			className="absolute bottom-full left-0 z-40 mb-1 max-h-64 w-full max-w-xl overflow-y-auto border border-[rgba(94,234,212,0.35)] bg-[#02080f] shadow-lg"
		>
			<p className={`sticky top-0 m-0 border-b px-3 py-1.5 font-mono text-[10px] uppercase tracking-wide text-[#6b8499] ${PANEL_DIVIDER} bg-[#02080f]`}>
				commands · ↑↓ Enter · Esc
			</p>
			<ul className="m-0 list-none p-0">
				{items.map((cmd, index) => {
					const selected = index === selectedIndex;
					return (
						<li key={cmd.id} role="presentation">
							<button
								ref={selected ? selectedRef : undefined}
								type="button"
								role="option"
								aria-selected={selected}
								id={`slash-cmd-${cmd.id}`}
								className={`flex w-full cursor-pointer flex-col gap-0.5 border-0 px-2.5 py-1.5 text-left ${
									selected
										? 'bg-[rgba(45,212,191,0.18)] text-[#e8eeff]'
										: 'bg-transparent text-[#c8d7e6] hover:bg-[rgba(45,212,191,0.1)]'
								}`}
								onMouseEnter={() => onSelectIndex(index)}
								onClick={() => onChoose(cmd)}
							>
								<span className="font-mono text-[13px]">{cmd.label}</span>
								<span className="font-mono text-[11px] text-[#6b8499]">{cmd.description}</span>
							</button>
						</li>
					);
				})}
			</ul>
		</div>
	);
}
