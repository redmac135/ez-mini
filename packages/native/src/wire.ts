import { invoke } from '@tauri-apps/api/core';

/**
 * How the page and the app's Rust side pass bytes to each other: a little JSON, then the bytes
 * as they are. The other half is packages/native/rust/src/wire.rs.
 */
export interface Message<T> {
	head: T;
	blobs: Uint8Array[];
}

export function encodeMessage(head: unknown, blobs: readonly Uint8Array[] = []): Uint8Array {
	const json = new TextEncoder().encode(
		JSON.stringify([head, blobs.map((blob) => blob.byteLength)])
	);
	const size = blobs.reduce((total, blob) => total + blob.byteLength, 4 + json.byteLength);
	const message = new Uint8Array(size);
	new DataView(message.buffer).setUint32(0, json.byteLength, true);
	message.set(json, 4);
	let offset = 4 + json.byteLength;
	for (const blob of blobs) {
		message.set(blob, offset);
		offset += blob.byteLength;
	}
	return message;
}

export function decodeMessage<T>(buffer: ArrayBuffer): Message<T> {
	const length = new DataView(buffer).getUint32(0, true);
	const [head, sizes] = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length))) as [
		T,
		number[]
	];
	let offset = 4 + length;
	const blobs = sizes.map((size) => {
		// A copy, so keeping one update doesn't keep the whole message.
		const blob = new Uint8Array(buffer.slice(offset, offset + size));
		offset += size;
		return blob;
	});
	return { head, blobs };
}

/** Calls one of the app's commands with a message, and reads the message it answers with. */
export async function call<T>(
	command: string,
	head: unknown,
	blobs?: readonly Uint8Array[]
): Promise<Message<T>> {
	return decodeMessage<T>(await invoke<ArrayBuffer>(command, encodeMessage(head, blobs)));
}
