<script lang="ts">
	import { onMount } from 'svelte';
	import { bounds, buildScene } from '../distance/shapes.ts';
	import type { GroupStyle, Network, Point, Positions } from '../distance/types.ts';

	let {
		net,
		positions,
		selected = null,
		focusGroup = null,
		groupStyle = 'outline',
		suggest = false,
		fitKey = '',
		onSelect,
		onSelectGroup,
		onDrag,
		onDrop
	}: {
		net: Network;
		positions: Positions;
		selected?: string | null;
		focusGroup?: string | null;
		groupStyle?: GroupStyle;
		suggest?: boolean;
		/** Changing it fits everyone in view again. */
		fitKey?: string;
		onSelect: (id: string | null) => void;
		onSelectGroup: (id: string | null) => void;
		onDrag: (id: string, at: Point) => void;
		onDrop: (id: string, at: Point) => void;
	} = $props();

	let svg: SVGSVGElement | undefined = $state();
	let width = $state(800);
	let height = $state(600);
	let camera = $state({ x: 0, y: 0, scale: 1 });
	let lastFit = '';

	/**
	 * Layouts come out wide. On a tall screen, such as a phone held upright, the map is drawn a
	 * quarter turn round so it fills the screen; saved positions stay as they are.
	 */
	const turned = $derived(height > width * 1.2);
	const turn = (p: Point): Point => ({ x: -p.y, y: p.x });
	const unturn = (p: Point): Point => (turned ? { x: p.y, y: -p.x } : p);
	const shown = $derived.by(() => {
		if (!turned) return positions;
		const out: Positions = {};
		for (const [id, p] of Object.entries(positions)) out[id] = turn(p);
		return out;
	});
	const scene = $derived(
		buildScene(net, shown, { focus: selected, focusGroup, groupStyle, suggest })
	);
	const viewBox = $derived(
		[
			camera.x - width / 2 / camera.scale,
			camera.y - height / 2 / camera.scale,
			width / camera.scale,
			height / camera.scale
		]
			.map((value) => value.toFixed(1))
			.join(' ')
	);

	export function fit() {
		const box = bounds(shown, 70);
		const scale = Math.min(width / box.w, height / box.h, 1.4);
		camera = { x: box.x + box.w / 2, y: box.y + box.h / 2, scale: Math.max(scale, 0.15) };
	}

	let lastTurned = false;
	$effect(() => {
		const key = fitKey;
		const isTurned = turned;
		if ((key !== lastFit || isTurned !== lastTurned) && Object.keys(shown).length && width > 0) {
			lastFit = key;
			lastTurned = isTurned;
			fit();
		}
	});

	// Brings a newly picked person into view if they are off the edge, e.g. under the panel.
	let lastSelected: string | null = null;
	$effect(() => {
		const id = selected;
		if (id === lastSelected) return;
		lastSelected = id;
		const p = id ? shown[id] : undefined;
		if (!p) return;
		const halfW = width / 2 / camera.scale - 60 / camera.scale;
		const halfH = height / 2 / camera.scale - 40 / camera.scale;
		if (Math.abs(p.x - camera.x) > halfW || Math.abs(p.y - camera.y) > halfH) {
			camera = { ...camera, x: p.x, y: p.y };
		}
	});

	function toWorld(clientX: number, clientY: number): Point {
		const rect = svg!.getBoundingClientRect();
		return {
			x: camera.x + (clientX - rect.left - width / 2) / camera.scale,
			y: camera.y + (clientY - rect.top - height / 2) / camera.scale
		};
	}

	type Gesture =
		| { kind: 'node'; id: string; startX: number; startY: number; moved: boolean; offset: Point }
		| { kind: 'pan'; startX: number; startY: number; moved: boolean; camera: typeof camera }
		| {
				kind: 'group';
				id: string;
				startX: number;
				startY: number;
				moved: boolean;
				camera: typeof camera;
		  };
	let gesture: Gesture | null = null;
	// Touch points for pinching; read in handlers only, never drawn.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const pointers = new Map<number, { x: number; y: number }>();
	let pinch: { distance: number; scale: number; world: Point } | null = null;

	function startNode(event: PointerEvent, id: string) {
		event.stopPropagation();
		svg?.setPointerCapture(event.pointerId);
		const at = toWorld(event.clientX, event.clientY);
		const p = shown[id] ?? at;
		gesture = {
			kind: 'node',
			id,
			startX: event.clientX,
			startY: event.clientY,
			moved: false,
			offset: { x: p.x - at.x, y: p.y - at.y }
		};
	}

	function startGroup(event: PointerEvent, id: string) {
		event.stopPropagation();
		svg?.setPointerCapture(event.pointerId);
		gesture = {
			kind: 'group',
			id,
			startX: event.clientX,
			startY: event.clientY,
			moved: false,
			camera: { ...camera }
		};
	}

	function down(event: PointerEvent) {
		pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		svg?.setPointerCapture(event.pointerId);
		if (pointers.size === 2) {
			const [a, b] = [...pointers.values()] as [Point, Point];
			pinch = {
				distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
				scale: camera.scale,
				world: toWorld((a.x + b.x) / 2, (a.y + b.y) / 2)
			};
			gesture = null;
			return;
		}
		if (!gesture) {
			gesture = {
				kind: 'pan',
				startX: event.clientX,
				startY: event.clientY,
				moved: false,
				camera: { ...camera }
			};
		}
	}

	function move(event: PointerEvent) {
		if (pointers.has(event.pointerId)) {
			pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		}
		if (pinch && pointers.size === 2) {
			const [a, b] = [...pointers.values()] as [Point, Point];
			const scale = clampScale((pinch.scale * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance);
			const rect = svg!.getBoundingClientRect();
			const mx = (a.x + b.x) / 2 - rect.left - width / 2;
			const my = (a.y + b.y) / 2 - rect.top - height / 2;
			camera = { x: pinch.world.x - mx / scale, y: pinch.world.y - my / scale, scale };
			return;
		}
		if (!gesture) return;
		const dx = event.clientX - gesture.startX;
		const dy = event.clientY - gesture.startY;
		if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
		gesture.moved = true;
		if (gesture.kind === 'node') {
			const at = toWorld(event.clientX, event.clientY);
			onDrag(gesture.id, unturn({ x: at.x + gesture.offset.x, y: at.y + gesture.offset.y }));
		} else {
			camera = {
				...gesture.camera,
				x: gesture.camera.x - dx / gesture.camera.scale,
				y: gesture.camera.y - dy / gesture.camera.scale
			};
		}
	}

	function up(event: PointerEvent) {
		pointers.delete(event.pointerId);
		if (pointers.size < 2) pinch = null;
		const done = gesture;
		gesture = null;
		if (!done) return;
		if (done.kind === 'node') {
			if (done.moved) {
				const at = toWorld(event.clientX, event.clientY);
				onDrop(done.id, unturn({ x: at.x + done.offset.x, y: at.y + done.offset.y }));
			} else onSelect(selected === done.id ? null : done.id);
		} else if (done.kind === 'group') {
			if (!done.moved) onSelectGroup(focusGroup === done.id ? null : done.id);
		} else if (!done.moved) {
			onSelect(null);
			onSelectGroup(null);
		}
	}

	function cancel(event: PointerEvent) {
		pointers.delete(event.pointerId);
		pinch = null;
		gesture = null;
	}

	function clampScale(scale: number) {
		return Math.min(4, Math.max(0.15, scale));
	}

	onMount(() => {
		// Wheel zooms around the pointer. Registered by hand so it can stop the page scrolling.
		const wheel = (event: WheelEvent) => {
			event.preventDefault();
			const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015));
			const at = toWorld(event.clientX, event.clientY);
			const scale = clampScale(camera.scale * factor);
			const rect = svg!.getBoundingClientRect();
			const mx = event.clientX - rect.left - width / 2;
			const my = event.clientY - rect.top - height / 2;
			camera = { x: at.x - mx / scale, y: at.y - my / scale, scale };
		};
		svg?.addEventListener('wheel', wheel, { passive: false });
		return () => svg?.removeEventListener('wheel', wheel);
	});

	function keyNode(event: KeyboardEvent, id: string) {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			onSelect(selected === id ? null : id);
		}
	}
</script>

<div class="map" bind:clientWidth={width} bind:clientHeight={height}>
	<svg
		bind:this={svg}
		{viewBox}
		role="application"
		aria-label="Map of who is close to whom"
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={cancel}
	>
		{#each scene.shapes as shape (shape.id)}
			<path
				class="shape"
				class:focused={shape.focused}
				class:dim={shape.dim}
				d={shape.d}
				fill-rule="evenodd"
			/>
		{/each}
		{#each scene.suggestions as suggestion (suggestion.key)}
			<path class="suggestion" d={suggestion.d} />
			<text
				class="suggestion-label"
				x={suggestion.labelX}
				y={suggestion.labelY}
				text-anchor="middle">Suggested group</text
			>
		{/each}
		{#each scene.edges as edge (edge.key)}
			<line
				class="edge"
				x1={edge.x1}
				y1={edge.y1}
				x2={edge.x2}
				y2={edge.y2}
				stroke-width={edge.width}
				stroke-opacity={edge.opacity}
				stroke-dasharray={edge.dash || undefined}
			/>
		{/each}
		{#each scene.shapes as shape (shape.id)}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<text
				class="group-label"
				class:dim={shape.dim}
				x={shape.labelX}
				y={shape.labelY}
				text-anchor="middle"
				onpointerdown={(event) => startGroup(event, shape.id)}>{shape.name}</text
			>
		{/each}
		{#each scene.nodes as node (node.id)}
			<g
				class="node"
				class:dim={node.dim}
				class:selected={selected === node.id}
				role="button"
				tabindex="0"
				aria-label={node.name}
				aria-pressed={selected === node.id}
				onpointerdown={(event) => startNode(event, node.id)}
				onkeydown={(event) => keyNode(event, node.id)}
			>
				<circle class="hit" cx={node.x} cy={node.y} r="18" />
				{#if selected === node.id}
					<circle class="ring" cx={node.x} cy={node.y} r={node.r + 4} />
				{/if}
				<circle class="dot" class:leader={node.leader} cx={node.x} cy={node.y} r={node.r} />
				<text x={node.x} y={node.y + node.r + 14} text-anchor="middle">{node.name}</text>
			</g>
		{/each}
	</svg>
</div>

<style>
	.map {
		position: absolute;
		inset: 0;
		overflow: hidden;
	}

	svg {
		display: block;
		width: 100%;
		height: 100%;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
		font-family: var(--font-family-mono);
	}

	.shape {
		fill: var(--dt-line);
		fill-opacity: 0.035;
		stroke: var(--dt-line);
		stroke-opacity: 0.3;
		stroke-width: 1;
		transition: opacity var(--duration-fast, 0.15s);
	}

	.shape.focused {
		fill-opacity: 0.08;
		stroke-opacity: 0.6;
	}

	.suggestion {
		fill: none;
		stroke: var(--dt-leader);
		stroke-width: 1;
		stroke-dasharray: 4 4;
	}

	.suggestion-label {
		fill: var(--dt-leader);
		font-size: 11px;
	}

	.edge {
		stroke: var(--dt-line);
		stroke-linecap: round;
	}

	.group-label {
		fill: var(--color-muted);
		font-size: 12px;
		letter-spacing: 0.04em;
		cursor: pointer;
	}

	.node {
		cursor: grab;
		outline: none;
	}

	.node text {
		fill: var(--color-fg);
		font-size: 12px;
		paint-order: stroke;
		stroke: var(--color-bg);
		stroke-width: 3px;
		stroke-linejoin: round;
	}

	.node:focus-visible .ring,
	.node:focus-visible .dot {
		stroke: var(--color-fg);
		stroke-width: 2;
	}

	.hit {
		fill: transparent;
	}

	.dot {
		fill: var(--dt-line);
	}

	.dot.leader {
		fill: var(--dt-leader);
	}

	.ring {
		fill: none;
		stroke: var(--dt-line);
		stroke-width: 1;
	}

	.dim {
		opacity: 0.18;
	}
</style>
