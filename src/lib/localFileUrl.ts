/**
 * Build a `localfile:` URL for an image under the active workspace. The path travels as a query
 * value (not URL path segments) so Windows drive paths and relative tool paths survive intact;
 * Electron main resolves it against the workspace and enforces containment.
 */
export function localFileUrl(filePath: string): string {
  return `localfile:///?path=${encodeURIComponent(filePath)}`
}
