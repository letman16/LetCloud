const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const storageConfig = require('../config/storage');

/**
 * Ensures the physical workspace directory exists.
 */
async function ensureWorkspaceDir(workspaceId) {
  const rootPath = await storageConfig.getStorageConfig();
  const workspacePath = path.join(rootPath, String(workspaceId));
  if (!fs.existsSync(workspacePath)) {
    fs.mkdirSync(workspacePath, { recursive: true });
  }
  return workspacePath;
}

/**
 * Moves an uploaded file from temp storage to the workspace directory.
 * Renames file to UUID to avoid conflicts and path traversals.
 * @returns {string} The physical filename (UUID)
 */
async function saveFile(workspaceId, tempFilePath) {
  const workspacePath = await ensureWorkspaceDir(workspaceId);
  const physicalName = crypto.randomUUID();
  const targetPath = path.join(workspacePath, physicalName);

  // Move file from temp upload location
  fs.renameSync(tempFilePath, targetPath);
  return physicalName;
}

/**
 * Gets the absolute path of a physical file.
 * Automatically verifies that the file doesn't escape the workspace directory.
 */
async function getFilePath(workspaceId, physicalName) {
  const rootPath = await storageConfig.getStorageConfig();
  const workspacePath = path.join(rootPath, String(workspaceId));
  const absolutePath = path.resolve(path.join(workspacePath, physicalName));

  // Traversal prevention: check if absolutePath is inside workspacePath
  if (!absolutePath.startsWith(path.resolve(workspacePath))) {
    throw new Error('Path traversal attempt detected');
  }

  if (!fs.existsSync(absolutePath)) {
    throw new Error('File not found on physical storage');
  }

  return absolutePath;
}

/**
 * Permanently deletes a file from disk.
 */
async function deleteFile(workspaceId, physicalName) {
  try {
    const filePath = await getFilePath(workspaceId, physicalName);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
  } catch (err) {
    console.error(`Failed to delete physical file ${physicalName} from workspace ${workspaceId}:`, err.message);
  }
  return false;
}

/**
 * Zips multiple files and returns the path to the generated zip file in temp.
 * @param {number} workspaceId 
 * @param {Array<{name: string, physical_name: string}>} filesList 
 * @returns {string} Path to the zipped file
 */
async function zipFiles(workspaceId, filesList) {
  const tempDir = path.join(await storageConfig.getStorageConfig(), 'temp');
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  const archiverModule = await import('archiver');
  const archiver = archiverModule.default || archiverModule;

  const zipName = `download_${crypto.randomUUID()}.zip`;
  const zipPath = path.join(tempDir, zipName);
  const output = fs.createWriteStream(zipPath);
  const archive = archiver('zip', { zlib: { level: 9 } });

  return new Promise(async (resolve, reject) => {
    output.on('close', () => resolve(zipPath));
    archive.on('error', (err) => reject(err));

    archive.pipe(output);

    for (const file of filesList) {
      try {
        const filePath = await getFilePath(workspaceId, file.physical_name);
        archive.file(filePath, { name: file.name });
      } catch (err) {
        console.warn(`Skipping missing physical file for zip: ${file.name}`, err.message);
      }
    }

    archive.finalize();
  });
}

module.exports = {
  saveFile,
  getFilePath,
  deleteFile,
  zipFiles
};
