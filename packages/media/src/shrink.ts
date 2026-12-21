export type ShrunkPhoto = { blob: Blob; width: number; height: number; contentType: string };

/**
 * Resizes a picked or captured image on the device, so uploads stay small and the original
 * (with its EXIF, including location) never leaves it: re-drawing on a canvas keeps only the
 * pixels. The longest side becomes at most `maxEdge`, encoded as WebP where the browser can
 * (about a quarter smaller), else JPEG. HEIC works where the browser can decode it; iOS hands
 * pages a JPEG copy anyway.
 */
export async function shrinkPhoto(
	file: Blob,
	options: { maxEdge?: number; quality?: number } = {}
): Promise<ShrunkPhoto> {
	const maxEdge = options.maxEdge ?? 2048;
	const quality = options.quality ?? 0.82;
	const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
		throw new Error('This browser can’t open that photo. Try a JPEG or PNG.');
	});
	try {
		const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const contentType = 'image/jpeg';
		if (typeof OffscreenCanvas !== 'undefined') {
			const canvas = new OffscreenCanvas(width, height);
			const context = canvas.getContext('2d');
			if (!context) throw new Error('This browser cannot resize photos.');
			context.drawImage(bitmap, 0, 0, width, height);
			// Browsers that can't write WebP quietly hand back PNG; fall back to JPEG then.
			const webp = await canvas.convertToBlob({ type: 'image/webp', quality });
			if (webp.type === 'image/webp') {
				return { blob: webp, width, height, contentType: 'image/webp' };
			}
			return {
				blob: await canvas.convertToBlob({ type: contentType, quality }),
				width,
				height,
				contentType
			};
		}
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d');
		if (!context) throw new Error('This browser cannot resize photos.');
		context.drawImage(bitmap, 0, 0, width, height);
		const blob = await new Promise<Blob>((resolve, reject) =>
			canvas.toBlob(
				(result) =>
					result ? resolve(result) : reject(new Error('This browser cannot resize photos.')),
				contentType,
				quality
			)
		);
		return { blob, width, height, contentType };
	} finally {
		bitmap.close();
	}
}
