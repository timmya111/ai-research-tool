'use client';

import { useEffect, useRef } from 'react';
import type { SlashCommand } from '@/lib/research/slashCommands';
import { INNER_SURFACE, PANEL_DIVIDER } from '@/lib/research/uiTheme';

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
				className={`absolute bottom-full left-0 z-40 mb-1 w-full max-w-xl overflow-hidden shadow-lg ${INNER_SURFACE}`}
			>
				<p className="m-0 px-3 py-2 text-[12px] opacity-60">No matching commands</p>
			</div>
		);
	}

	return (
		<div
			ref={listRef}
			id="slash-command-listbox"
			role="listbox"
			aria-label="Slash commands"
			className={`absolute bottom-full left-0 z-40 mb-1 max-h-64 w-full max-w-xl overflow-y-auto shadow-lg ${INNER_SURFACE}`}
		>
			<p className={`sticky top-0 m-0 border-b px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide opacity-55 ${PANEL_DIVIDER} bg-[#050a1c]/95`}>
				Quick commands · ↑↓ Enter · Esc
			</p>
			<ul className="m-0 list-none p-1">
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
								className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left ${
									selected
										? 'bg-[#3b82f6]/35 text-[#e8eeff]'
										: 'text-[#e8eeff]/90 hover:bg-[#3b82f6]/20'
								}`}
								onMouseEnter={() => onSelectIndex(index)}
								onClick={() => onChoose(cmd)}
							>
								<span className="font-mono text-[12px] font-semibold">{cmd.label}</span>
								<span className="text-[11px] opacity-70">{cmd.description}</span>
							</button>
						</li>
					);
				})}
			</ul>
		</div>
	);
}
