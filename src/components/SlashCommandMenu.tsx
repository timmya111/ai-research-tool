'use client';

import { useEffect, useRef } from 'react';
import type { SlashCommand } from '@/lib/research/slashCommands';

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
				className="slash-menu"
			>
				<p className="slash-menu__empty">No matching commands</p>
			</div>
		);
	}

	return (
		<div
			ref={listRef}
			id="slash-command-listbox"
			role="listbox"
			aria-label="Slash commands"
			className="slash-menu"
		>
			<p className="slash-menu__header">
				commands · ↑↓ Enter · Esc
			</p>
			<ul className="slash-menu__list">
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
								className={`slash-menu__item${selected ? ' slash-menu__item--selected' : ''}`}
								onMouseEnter={() => onSelectIndex(index)}
								onClick={() => onChoose(cmd)}
							>
								<span className="slash-menu__label">{cmd.label}</span>
								<span className="slash-menu__desc">{cmd.description}</span>
							</button>
						</li>
					);
				})}
			</ul>
		</div>
	);
}
