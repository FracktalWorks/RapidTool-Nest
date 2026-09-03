/**
 * Browser file-download utility. The one piece of the sibling repos' cad-core
 * genuinely worth reusing here (see packages/cad-core/CLAUDE.md) — pulled out
 * standalone rather than dragging in the STL/CSG code it otherwise ships
 * alongside in Fixture/SoftJaws/ShadowBox.
 */
export function downloadFile(
  data: ArrayBuffer | string,
  filename: string,
  mimeType: string = 'application/octet-stream'
): void {
  const blob =
    data instanceof ArrayBuffer
      ? new Blob([data], { type: mimeType })
      : new Blob([data], { type: mimeType });

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
