const express = require('express');
const router = express.Router();
const fileController = require('../controllers/fileController');
const { requireAuth } = require('../middleware/authMiddleware');
const upload = require('../middleware/uploadMiddleware');
const { uploadLimiter } = require('../middleware/rateLimiter');

router.use(requireAuth);

// Explorer List
router.get('/', fileController.index);

// Folder creation
router.post('/create-folder', uploadLimiter, fileController.createFolder);

// File Upload
router.post('/upload', uploadLimiter, upload.single('file'), fileController.uploadFile);

// File Download & Inline Preview
router.get('/download/:id', fileController.downloadFile);
router.get('/preview/:id', fileController.previewFile);

// Actions: Rename, Move, Delete
router.post('/rename', uploadLimiter, fileController.renameItem);
router.post('/access', uploadLimiter, fileController.updateAccessType);
router.post('/move', uploadLimiter, fileController.moveOrCopyItem);
router.post('/delete', uploadLimiter, fileController.softDeleteItem);
router.post('/bulk-delete', uploadLimiter, fileController.bulkDeleteItems);

// Trash Bin
router.get('/trash', fileController.renderTrash);
router.get('/trash/folder/:rootId', fileController.renderTrashContents);
router.post('/trash/restore', uploadLimiter, fileController.restoreItem);
router.post('/trash/delete-permanent', uploadLimiter, fileController.permanentlyDeleteItem);
router.post('/trash/empty', uploadLimiter, fileController.emptyTrash);

module.exports = router;
