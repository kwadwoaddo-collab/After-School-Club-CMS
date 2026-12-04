/** Cookie-authenticated destructive actions require the browser's same Origin. */
export function isCentreArchiveSameOrigin(request: Request): boolean {
    const origin = request.headers.get('origin');
    return origin !== null && origin === new URL(request.url).origin;
}
