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
