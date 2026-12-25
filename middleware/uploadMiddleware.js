const multer = require('multer');
const path = require('path');
const fs = require('fs');
const storageConfig = require('../config/storage');

// Custom storage engine that synchronously resolves destination directory
const diskStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      const rootPath = storageConfig.getStorageConfigSync();
      const tempPath = path.join(rootPath, 'temp');
      
      if (!fs.existsSync(tempPath)) {
        fs.mkdirSync(tempPath, { recursive: true });
      }
      cb(null, tempPath);
    } catch (err) {
      cb(err);
    }
  },
  filename: (req, file, cb) => {
    // Generate unique temp name to avoid collisions in temp folder
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

// Configure upload validator and limits
const upload = multer({
  storage: diskStorage,
  limits: {
    fileSize: 100 * 1024 * 1024 // 100 MB default max file size limit for uploads
  },
  fileFilter: (req, file, cb) => {
    // Basic malicious file blocklist (e.g., exe, bat, cmd, sh)
    const blockedExtensions = ['.exe', '.bat', '.cmd', '.sh', '.msi', '.com'];
    const ext = path.extname(file.originalname).toLowerCase();
    
    if (blockedExtensions.includes(ext)) {
      return cb(new Error('File type blocklisted for security reasons.'));
    }
    cb(null, true);
  }
});

module.exports = upload;
