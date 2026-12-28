// Only the small, locally rendered PNG travels with the payee. An empty string
// explicitly removes it. Omission by older clients must preserve the image.
export const customIconPrefix = "data:image/png;base64,";
export function validCustomIcon(value: string) {
  if (!value) return true;
  if (value.length > 24576 || !value.startsWith(customIconPrefix)) return false;
  const data = value.slice(customIconPrefix.length);
  // Check the 64px IHDR and IEND at each possible base64 alignment. This
  // validator also runs in JavaScriptCore, without atob or Node globals.
  return (
    data.length >= 80 &&
    data.length % 4 === 0 &&
    /(?:AElFTkSuQmCC|AABJRU5ErkJggg==|AAAASUVORK5CYII=)$/.test(data) &&
    /^iVBORw0KGgoAAAANSUhEUgAAAEAAAABA[A-Za-z0-9+/]+={0,2}$/.test(data)
  );
}
