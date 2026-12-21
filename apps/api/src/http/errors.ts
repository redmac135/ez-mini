export class ApiError extends Error {
	readonly status: number;
	/** Extra fields for the JSON error body, such as a machine-readable `code`. */
	readonly details: Record<string, unknown> | undefined;

	constructor(status: number, message: string, details?: Record<string, unknown>) {
		super(message);
		this.status = status;
		this.details = details;
	}
}

export class UpstreamError extends ApiError {
	readonly publicMessage: string;

	constructor(status: number, message: string, publicMessage: string) {
		super(status, message);
		this.publicMessage = publicMessage;
	}
}

export function publicErrorMessage(
	error: unknown,
	fallback = 'An unexpected error occurred. Please try again.'
) {
	if (error instanceof UpstreamError) return error.publicMessage;
	if (error instanceof ApiError) return error.message;
	return fallback;
}
