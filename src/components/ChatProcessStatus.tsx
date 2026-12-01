'use client';

import { useEffect, useMemo, useState } from 'react';

export type ChatProcessPhase =
	| 'idle'
	| 'routing'
	| 'retrieving'
	| 'thinking'
	| 'tool'
	| 'answering'
	| 'done'
	| 'error';

export type ChatProcessStep = {
	id: string;
	icon: string;
	label: string;
	detail?: string;
	at: number;
};

export type ChatProcessState = {
	phase: ChatProcessPhase;
	label: string;
	detail?: string;
	model?: string | null;
	tool?: string | null;
	startedAt: number;
	steps: ChatProcessStep[];
	partialAnswer?: string;
};

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
const PULSE = ['·', '•', '●', '•'] as const;

const PHASE_ICON: Record<ChatProcessPhase, string> = {
	idle: '◇',
	routing: '⟳',
	retrieving: '📚',
	thinking: '◈',
	tool: '⚙',
	answering: '◆',
	done: '✓',
	error: '✗',
};

const PHASE_STATUS: Record<ChatProcessPhase, string> = {
	idle: 'ready',
	routing: 'routing',
	retrieving: 'retrieving',
	thinking: 'thinking',
	tool: 'using tools',
	answering: 'answering',
	done: 'done',
	error: 'error',
};

export function formatElapsedMs(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return '0.0s';
	const sec = ms / 1000;
	if (sec < 60) return `${sec.toFixed(1)}s`;
	const min = Math.floor(sec / 60);
	const rem = sec - min * 60;
	return `${min}m ${rem.toFixed(0)}s`;
}

export function phaseStatusLabel(phase: ChatProcessPhase): string {
	return PHASE_STATUS[phase] || phase;
}

export function phaseIcon(phase: ChatProcessPhase): string {
	return PHASE_ICON[phase] || '◇';
}

/** Compact Grok-style overall status chip (header / near input). */
export function ChatConvoStatusPill({
	phase,
	elapsedMs,
	label,
}: {
	phase: ChatProcessPhase;
	elapsedMs?: number;
	label?: string;
}) {
	const [frame, setFrame] = useState(0);
	const active = phase !== 'idle' && phase !== 'done';

	useEffect(() => {
		if (!active) return;
		const id = window.setInterval(() => setFrame((n) => n + 1), 120);
		return () => window.clearInterval(id);
	}, [active]);

	const spin = SPINNER[frame % SPINNER.length];
	const pulse = PULSE[frame % PULSE.length];
	const text = label || phaseStatusLabel(phase);

	return (
		<span
			className={`chat-convo-status ${active ? 'chat-convo-status--live' : 'chat-convo-status--idle'}`}
			title={active ? `${text}${elapsedMs != null ? ` · ${formatElapsedMs(elapsedMs)}` : ''}` : 'Conversation ready'}
			role="status"
			aria-live="polite"
		>
			<span className="chat-convo-status-dot" aria-hidden>
				{active ? spin : pulse}
			</span>
			<span className="chat-convo-status-text">{active ? text : 'ready'}</span>
			{active && elapsedMs != null ? (
				<span className="chat-convo-status-time">{formatElapsedMs(elapsedMs)}</span>
			) : null}
		</span>
	);
}

/** Live ASCII process block shown in the transcript while the agent answers. */
export default function ChatProcessStatus({ state }: { state: ChatProcessState }) {
	const [frame, setFrame] = useState(0);
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => {
		const spinId = window.setInterval(() => setFrame((n) => n + 1), 90);
		const tickId = window.setInterval(() => setNow(Date.now()), 200);
		return () => {
			window.clearInterval(spinId);
			window.clearInterval(tickId);
		};
	}, []);

	const elapsed = formatElapsedMs(now - state.startedAt);
	const spin = SPINNER[frame % SPINNER.length];
	const icon = phaseIcon(state.phase);
	const recentSteps = useMemo(() => state.steps.slice(-5), [state.steps]);

	return (
		<div className="chat-term-process" role="status" aria-live="polite">
			<pre className="chat-term-process-head m-0 whitespace-pre-wrap">
				{`${spin} ${icon} ${state.label}`}
				{state.model ? `  [${state.model}]` : ''}
				{`  ·  ${elapsed}`}
			</pre>
			{state.detail ? (
				<p className="chat-term-process-detail m-0 mt-1">{state.detail}</p>
			) : null}
			{recentSteps.length > 0 ? (
				<ul className="chat-term-process-steps m-0 mt-2 list-none space-y-0.5 p-0">
					{recentSteps.map((step) => (
						<li key={step.id} className="chat-term-process-step">
							<span aria-hidden>{step.icon}</span>
							<span>{step.label}</span>
							{step.detail ? <span className="opacity-60"> · {step.detail}</span> : null}
						</li>
					))}
				</ul>
			) : null}
			{state.partialAnswer ? (
				<pre className="chat-term-process-partial mt-2 max-h-40 overflow-auto whitespace-pre-wrap">
					{state.partialAnswer}
					<span className="chat-term-process-caret" aria-hidden>
						{' '}
						█
					</span>
				</pre>
			) : (
				<pre className="chat-term-process-bar m-0 mt-2 overflow-hidden whitespace-pre">
					{`[${'='.repeat((frame % 12) + 1)}${' '.repeat(12 - (frame % 12))}]`}
				</pre>
			)}
		</div>
	);
}
