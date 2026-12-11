/** `text` cut at its first `?` or `#`, in time linear in `text`. */
export declare function cutQueryOrHash(text: string): string
/** Whether `filename` is a `route.*` at or below a `src/app/` directory, in time linear in the path. */
export declare function isRouteFile(filename: string): boolean
