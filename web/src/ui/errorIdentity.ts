/** Identifies an error, so the page can show it once even when it reaches it twice (as a failed call and as the branch's state). */
export const errorKey = (error: { name: string; message: string } | null): string | null => (error ? `${error.name}:${error.message}` : null);
