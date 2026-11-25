/**
 * Main-workspace preview for the Import step: one card per uploaded DXF,
 * drawn as the file itself. Clicking a card opens the full drawing.
 */
import { useCallback, useState } from 'react';
import { ImportFileCard } from './ImportFileCard';
import { FileDetailModal } from './FileDetailModal';
import { useImportedFiles } from '../hooks/useImportedFiles';
import { useRemoveImportedFile } from '../hooks/useRemoveImportedFile';

export function ImportThumbnailGrid() {
  const { files, partCount } = useImportedFiles();
  const [openFile, setOpenFile] = useState<string | null>(null);
  const removeFile = useRemoveImportedFile();

  const handleRemove = useCallback(
    (fileName: string) => {
      setOpenFile((open) => (open === fileName ? null : open));
      removeFile(fileName);
    },
    [removeFile],
  );

  return (
    <div className="h-full w-full overflow-auto bg-secondary/30">
      <div className="sticky top-0 z-10 border-b border-border bg-card/90 px-4 py-2 text-xs text-muted-foreground backdrop-blur-sm">
        {files.length} file{files.length === 1 ? '' : 's'} · {partCount} part{partCount === 1 ? '' : 's'}
      </div>

      {files.length === 0 ? (
        <div className="flex min-h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
          Upload DXF files to preview them.
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3 p-4 sm:p-6">
          {files.map((file) => (
            <ImportFileCard key={file.fileName} fileName={file.fileName} parts={file.parts} onOpen={setOpenFile} onRemove={handleRemove} />
          ))}
        </div>
      )}

      <FileDetailModal
        fileName={openFile}
        parts={files.find((f) => f.fileName === openFile)?.parts ?? []}
        onClose={() => setOpenFile(null)}
      />
    </div>
  );
}
