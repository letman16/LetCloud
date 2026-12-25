const path = require('path');
const fs = require('fs');
const db = require('./db');

// Cache variable for synchronous usage
let resolvedRootPath = path.resolve(process.env.STORAGE_ROOT || 'C:/LetCloudStorage');

/**
 * Resolves the root path for local file storage (Async).
 * Updates cache.
 */
async function getStorageConfig() {
  let rootPath = process.env.STORAGE_ROOT || 'C:/LetCloudStorage';
  try {
    const setting = await db.query('SELECT value_data FROM tbl_system_settings WHERE key_name = "storage_root_path" LIMIT 1');
    if (setting && setting.length > 0 && setting[0].value_data) {
      rootPath = setting[0].value_data;
    }
  } catch (err) {
    console.error('Failed to load storage settings from DB, using env fallback:', err.message);
  }
  
  resolvedRootPath = path.resolve(rootPath);
  return resolvedRootPath;
}

/**
 * Returns the cached storage root path (Sync).
 */
function getStorageConfigSync() {
  return resolvedRootPath;
}

/**
 * Initializes the root storage folder.
 */
async function initStorage() {
  try {
    const rootPath = await getStorageConfig();
    if (!fs.existsSync(rootPath)) {
      fs.mkdirSync(rootPath, { recursive: true });
      console.log(`Initialized storage root directory at: ${rootPath}`);
    }
  } catch (err) {
    console.error('Failed to initialize storage directory:', err.message);
  }
}

module.exports = {
  getStorageConfig,
  getStorageConfigSync,
  initStorage
};
