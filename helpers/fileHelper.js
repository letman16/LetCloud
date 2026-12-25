/**
 * Formats bytes to human-readable size.
 */
function formatBytes(bytes, decimals = 2) {
  if (bytes === 0) return '0 Bytes';
  if (!bytes) return '0 Bytes';

  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];

  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

/**
 * Returns FontAwesome class or icon name based on mime-type/extension.
 */
function getFileIcon(mimeType) {
  if (!mimeType) return 'bi-file-earmark';

  const mime = mimeType.toLowerCase();
  
  if (mime.startsWith('image/')) return 'bi-file-earmark-image text-success';
  if (mime.startsWith('video/')) return 'bi-file-earmark-play text-danger';
  if (mime.startsWith('audio/')) return 'bi-file-earmark-music text-info';
  if (mime.includes('pdf')) return 'bi-file-earmark-pdf text-danger';
  if (mime.includes('zip') || mime.includes('rar') || mime.includes('tar') || mime.includes('gzip') || mime.includes('7z')) return 'bi-file-earmark-zip text-warning';
  if (mime.includes('word') || mime.includes('officedocument.wordprocessingml')) return 'bi-file-earmark-word text-primary';
  if (mime.includes('excel') || mime.includes('officedocument.spreadsheetml') || mime.includes('sheet')) return 'bi-file-earmark-excel text-success';
  if (mime.includes('powerpoint') || mime.includes('officedocument.presentationml') || mime.includes('presentation')) return 'bi-file-earmark-slides text-warning';
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('javascript') || mime.includes('html')) return 'bi-file-earmark-code text-secondary';

  return 'bi-file-earmark text-muted';
}

/**
 * Sanitizes filenames to prevent path traversals and illegal characters.
 */
function sanitizeFilename(filename) {
  if (!filename) return 'unnamed_file';
  // Remove traversal sequences and replace weird characters
  return filename
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.\.+/g, '.');
}

module.exports = {
  formatBytes,
  getFileIcon,
  sanitizeFilename
};
