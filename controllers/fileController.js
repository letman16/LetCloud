const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const storageService = require('../services/storageService');
const workspaceService = require('../services/workspaceService');
const auditHelper = require('../helpers/auditHelper');
const fileHelper = require('../helpers/fileHelper');
const dashboardController = require('./dashboardController');
const trashService = require('../services/trashService');

/**
 * Helper to fetch folder breadcrumbs
 */
async function getBreadcrumbs(folderId) {
  const crumbs = [];
  let currentId = folderId;

  while (currentId) {
    const folders = await db.query('SELECT id, name, parent_id FROM tbl_folders WHERE id = ? LIMIT 1', [currentId]);
    if (folders.length === 0) break;
    crumbs.unshift(folders[0]);
    currentId = folders[0].parent_id;
  }
  return crumbs;
}

/**
 * Helper to recursively fetch all descendant folder IDs (inclusive)
 */
async function getDescendantFolderIds(folderId, workspaceId) {
  let ids = [folderId];
  let queue = [folderId];

  while (queue.length > 0) {
    const current = queue.shift();
    const children = await db.query('SELECT id FROM tbl_folders WHERE parent_id = ? AND workspace_id = ?', [current, workspaceId]);
    for (const child of children) {
      ids.push(child.id);
      queue.push(child.id);
    }
  }
  return ids;
}

function canAccessWorkspaceItem(item, wsAccess, userId, userRole) {
  if (userRole === 'super_admin') return true;
  if (!wsAccess) return false;
  if (wsAccess.workspaceType !== 'family' || wsAccess.isOwner) return true;
  return item.type === 'shared' || item.owner_id === userId;
}

function canModifyWorkspaceItem(item, wsAccess, userId, userRole) {
  if (userRole === 'super_admin') return true;
  if (!wsAccess) return false;
  if (wsAccess.isOwner) return true;
  return item.owner_id === userId;
}

async function updateFolderAccessRecursively(folderId, workspaceId, accessType) {
  const folderIds = await getDescendantFolderIds(folderId, workspaceId);
  if (folderIds.length === 0) return;

  const placeholders = folderIds.map(() => '?').join(',');
  await db.query(
    `UPDATE tbl_folders SET type = ? WHERE workspace_id = ? AND is_deleted = 0 AND id IN (${placeholders})`,
    [accessType, workspaceId, ...folderIds]
  );
  await db.query(
    `UPDATE tbl_files SET type = ? WHERE workspace_id = ? AND is_deleted = 0 AND folder_id IN (${placeholders})`,
    [accessType, workspaceId, ...folderIds]
  );
}

/**
 * Helper to check if a folder is a descendant of another folder
 */
async function isDescendantFolder(sourceId, destId) {
  if (!destId) return false;
  let currentId = destId;
  while (currentId) {
    if (currentId === sourceId) return true;
    const folders = await db.query('SELECT parent_id FROM tbl_folders WHERE id = ? LIMIT 1', [currentId]);
    if (folders.length === 0) break;
    currentId = folders[0].parent_id;
  }
  return false;
}

/**
 * Render File Manager Explorer
 */
async function index(req, res) {
  try {
    await dashboardController.loadCommonDashboardData(req, res);
    const userId = req.session.user.id;
    const workspaceId = req.session.workspaceId;
    const userRole = req.session.user.role;

    if (!workspaceId) {
      return res.redirect('/dashboard');
    }

    const currentFolderId = req.query.folder ? parseInt(req.query.folder) : null;
    const searchQuery = req.query.search || null;

    // Verify workspace access
    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);
    if (!wsAccess && userRole !== 'super_admin') {
      return res.status(403).render('error', { message: 'Anda tidak memiliki akses ke workspace ini.' });
    }

    // Verify current folder belongs to active workspace
    let currentFolder = null;
    if (currentFolderId) {
      const folderRows = await db.query('SELECT * FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1', [currentFolderId, workspaceId]);
      if (folderRows.length === 0) {
        return res.redirect('/files'); // redirect to root if invalid folder
      }
      currentFolder = folderRows[0];
      if (!canAccessWorkspaceItem(currentFolder, wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'Anda tidak memiliki akses ke folder ini.' });
      }
    }

    // Fetch Breadcrumbs
    const breadcrumbs = await getBreadcrumbs(currentFolderId);

    const sortBy = req.query.sortBy || 'name';
    const sortOrder = req.query.sortOrder === 'desc' ? 'DESC' : 'ASC';

    // Build Folder Query
    let folderQuery = 'SELECT * FROM tbl_folders WHERE workspace_id = ? AND is_deleted = 0 ';
    const folderParams = [workspaceId];

    if (searchQuery) {
      folderQuery += 'AND name LIKE ? ';
      folderParams.push(`%${searchQuery}%`);
    } else {
      if (currentFolderId) {
        folderQuery += 'AND parent_id = ? ';
        folderParams.push(currentFolderId);
      } else {
        folderQuery += 'AND parent_id IS NULL ';
      }
    }

    // Add Order by for Folders
    if (sortBy === 'name') {
      folderQuery += `ORDER BY name ${sortOrder} `;
    } else if (sortBy === 'date') {
      folderQuery += `ORDER BY created_at ${sortOrder} `;
    } else {
      folderQuery += `ORDER BY name ${sortOrder} `;
    }

    // Fetch Folders
    let folders = await db.query(folderQuery, folderParams);

    // Build File Query
    let fileQuery = 'SELECT * FROM tbl_files WHERE workspace_id = ? AND is_deleted = 0 ';
    const fileParams = [workspaceId];

    if (searchQuery) {
      fileQuery += 'AND original_name LIKE ? ';
      fileParams.push(`%${searchQuery}%`);
    } else {
      if (currentFolderId) {
        fileQuery += 'AND folder_id = ? ';
        fileParams.push(currentFolderId);
      } else {
        fileQuery += 'AND folder_id IS NULL ';
      }
    }

    // Add Order by for Files
    if (sortBy === 'name') {
      fileQuery += `ORDER BY original_name ${sortOrder} `;
    } else if (sortBy === 'date') {
      fileQuery += `ORDER BY created_at ${sortOrder} `;
    } else if (sortBy === 'size') {
      fileQuery += `ORDER BY size ${sortOrder} `;
    } else if (sortBy === 'type') {
      fileQuery += `ORDER BY mime_type ${sortOrder} `;
    } else {
      fileQuery += `ORDER BY original_name ${sortOrder} `;
    }

    // Fetch Files
    let files = await db.query(fileQuery, fileParams);

    // Apply Family Workspace Access Restrictions
    // Apply Family Workspace Access Restrictions
    if (wsAccess && wsAccess.workspaceType === 'family' && !wsAccess.isOwner && userRole !== 'super_admin') {
      const visibleFolders = [];
      for (const f of folders) {
        if (f.type === 'shared' || f.owner_id === userId) {
          visibleFolders.push(f);
        } else {
          // Check if it contains any shared or user-owned items
          const descendants = await getDescendantFolderIds(f.id, workspaceId);
          const placeholders = descendants.map(() => '?').join(',');
          
          const sharedFolders = await db.query(
            `SELECT id FROM tbl_folders 
             WHERE workspace_id = ? AND id IN (${placeholders}) AND (type = 'shared' OR owner_id = ?) AND is_deleted = 0 LIMIT 1`,
            [workspaceId, ...descendants, userId]
          );
          
          const sharedFiles = await db.query(
            `SELECT id FROM tbl_files 
             WHERE workspace_id = ? AND folder_id IN (${placeholders}) AND (type = 'shared' OR owner_id = ?) AND is_deleted = 0 LIMIT 1`,
            [workspaceId, ...descendants, userId]
          );

          if (sharedFolders.length > 0 || sharedFiles.length > 0) {
            visibleFolders.push(f);
          }
        }
      }
      folders = visibleFolders;

      // Members can only see their own private files or shared files
      files = files.filter(f => f.type === 'shared' || f.owner_id === userId);
    }

    folders = folders.map(folder => ({
      ...folder,
      canModify: canModifyWorkspaceItem(folder, wsAccess, userId, userRole)
    }));

    // Format file sizes & icons
    const formattedFiles = files.map(file => ({
      ...file,
      canModify: canModifyWorkspaceItem(file, wsAccess, userId, userRole),
      sizeStr: fileHelper.formatBytes(file.size),
      iconClass: fileHelper.getFileIcon(file.mime_type),
      uploadedAt: new Date(file.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
    }));

    // Fetch all folders in workspace (excluding deleted) to populate move destinations
    const allFolders = await db.query(
      `SELECT f1.id, f1.name, f1.type, f1.owner_id, f2.name as parent_name 
       FROM tbl_folders f1 
       LEFT JOIN tbl_folders f2 ON f1.parent_id = f2.id 
       WHERE f1.workspace_id = ? AND f1.is_deleted = 0`,
      [workspaceId]
    );
    const visibleDestinationFolders = allFolders.filter((folder) =>
      folder.id !== currentFolderId && canModifyWorkspaceItem(folder, wsAccess, userId, userRole)
    );
    const canWriteCurrentFolder = !currentFolder || canModifyWorkspaceItem(currentFolder, wsAccess, userId, userRole);
    const canManageSharedAccess = userRole === 'super_admin' || Boolean(wsAccess?.isOwner);

    res.render('file-manager/index', {
      activePage: 'files',
      currentFolderId,
      folders,
      files: formattedFiles,
      breadcrumbs,
      allFolders: visibleDestinationFolders,
      searchQuery,
      sortBy,
      sortOrder: req.query.sortOrder || 'asc',
      canWriteCurrentFolder,
      canManageSharedAccess,
      fileHelper,
      title: 'File Manager'
    });
  } catch (err) {
    console.error('File manager rendering error:', err.message);
    res.status(500).render('error', { layout: false, message: 'Gagal memuat file manager.' });
  }
}

/**
 * Create a new folder
 */
async function createFolder(req, res) {
  const { name, parent_id, type } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const ipAddress = req.ip;

  try {
    const parentFolderId = parent_id ? parseInt(parent_id) : null;
    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);
    if (!wsAccess && userRole !== 'super_admin') {
      return res.status(403).render('error', { message: 'Anda tidak memiliki akses ke workspace ini.' });
    }

    if (parentFolderId) {
      const parentRows = await db.query(
        'SELECT id, type, owner_id FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [parentFolderId, workspaceId]
      );
      if (parentRows.length === 0) {
        return res.status(400).render('error', { message: 'Folder tujuan tidak valid.' });
      }
      if (!canModifyWorkspaceItem(parentRows[0], wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'Folder shared hanya dapat dilihat oleh member.' });
      }
    }

    // In family workspace, folders default to 'shared'. In personal workspace, default to 'private'.
    let folderType = 'private';
    if (wsAccess && wsAccess.workspaceType === 'family') {
      folderType = 'shared';
    } else if (type === 'shared' && (userRole === 'super_admin' || Boolean(wsAccess?.isOwner))) {
      folderType = 'shared';
    }

    // Validate name
    const sanitizedName = fileHelper.sanitizeFilename(name);
    if (!sanitizedName) {
      return res.redirect(req.headers.referer || '/files');
    }

    // Insert folder
    await db.query(
      'INSERT INTO tbl_folders (workspace_id, parent_id, name, type, owner_id) VALUES (?, ?, ?, ?, ?)',
      [workspaceId, parentFolderId, sanitizedName, folderType, userId]
    );

    await auditHelper.logActivity(userId, workspaceId, 'CreateFolder', `Folder "${sanitizedName}" created`, ipAddress);

    req.flash('success', 'Folder berhasil dibuat.');
    res.redirect(req.headers.referer || '/files');
  } catch (err) {
    console.error('Create folder error:', err.message);
    req.flash('error', 'Gagal membuat folder: ' + err.message);
    res.redirect(req.headers.referer || '/files');
  }
}

/**
 * Handle File Upload (Multer Middleware processes storage temporarily first)
 */
async function uploadFile(req, res) {
  const file = req.file;
  const { folder_id, relativePath, access_type } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const ipAddress = req.ip;

  if (!file) {
    return res.status(400).json({ error: 'Tidak ada file yang diupload.' });
  }

  try {
    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);
    if (!wsAccess && userRole !== 'super_admin') {
      return res.status(403).json({ error: 'Anda tidak memiliki akses ke workspace ini.' });
    }

    let targetFolderId = folder_id ? parseInt(folder_id) : null;
    // In family workspace, root uploads default to 'shared'. In personal, default to 'private'.
    let requestedRootAccess = 'private';
    if (wsAccess && wsAccess.workspaceType === 'family') {
      requestedRootAccess = 'shared';
    } else if (access_type === 'shared' && (userRole === 'super_admin' || Boolean(wsAccess?.isOwner))) {
      requestedRootAccess = 'shared';
    }

    if (targetFolderId) {
      const targetRows = await db.query(
        'SELECT id, type, owner_id FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [targetFolderId, workspaceId]
      );
      if (targetRows.length === 0) {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
        return res.status(400).json({ error: 'Folder tujuan tidak valid.' });
      }
      if (!canModifyWorkspaceItem(targetRows[0], wsAccess, userId, userRole)) {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
        return res.status(403).json({ error: 'Folder shared hanya dapat dilihat oleh member.' });
      }
    }

    // Handle relative path (recursive folder upload structure creation)
    if (relativePath) {
      const parts = relativePath.split('/');
      // Remove filename
      parts.pop();
      
      let currentParentId = targetFolderId;
      for (const folderName of parts) {
        if (!folderName) continue;

        if (currentParentId) {
          const parentRows = await db.query(
            'SELECT id, type, owner_id FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
            [currentParentId, workspaceId]
          );
          if (parentRows.length === 0 || !canModifyWorkspaceItem(parentRows[0], wsAccess, userId, userRole)) {
            if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
            return res.status(403).json({ error: 'Folder shared hanya dapat dilihat oleh member.' });
          }
        }

        // Check if folder already exists under the current parent folder
        const existing = await db.query(
          'SELECT id FROM tbl_folders WHERE workspace_id = ? AND parent_id <=> ? AND name = ? AND is_deleted = 0 LIMIT 1',
          [workspaceId, currentParentId, folderName]
        );

        if (existing.length > 0) {
          currentParentId = existing[0].id;
        } else {
          // Resolve access type inheritance
          let inheritanceType = currentParentId ? 'private' : requestedRootAccess;
          if (currentParentId) {
            const p = await db.query('SELECT type FROM tbl_folders WHERE id = ? LIMIT 1', [currentParentId]);
            if (p.length > 0) {
              inheritanceType = p[0].type;
            }
          }

          // Create new subfolder
          const result = await db.query(
            'INSERT INTO tbl_folders (workspace_id, parent_id, name, type, owner_id) VALUES (?, ?, ?, ?, ?)',
            [workspaceId, currentParentId, folderName, inheritanceType, userId]
          );

          currentParentId = result.insertId;
        }
      }
      targetFolderId = currentParentId;
    }

    if (targetFolderId) {
      const finalTargetRows = await db.query(
        'SELECT id, type, owner_id FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [targetFolderId, workspaceId]
      );
      if (finalTargetRows.length === 0 || !canModifyWorkspaceItem(finalTargetRows[0], wsAccess, userId, userRole)) {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
        return res.status(403).json({ error: 'Folder shared hanya dapat dilihat oleh member.' });
      }
    }

    // 1. Check workspace storage capacity limits
    const capacityCheck = await workspaceService.hasAvailableCapacity(workspaceId, file.size);
    if (!capacityCheck) {
      // Remove temp file
      if (fs.existsSync(file.path)) {
        fs.unlinkSync(file.path);
      }
      return res.status(400).json({ error: 'Kapasitas penyimpanan workspace penuh. Upgrade paket Anda!' });
    }

    // 2. Resolve access type (inherit from parent folder, if parent is shared, file becomes shared)
    let accessType = requestedRootAccess;
    if (targetFolderId) {
      const parent = await db.query('SELECT type FROM tbl_folders WHERE id = ? LIMIT 1', [targetFolderId]);
      if (parent.length > 0) {
        accessType = parent[0].type;
      }
    }

    // 3. Move temp file to final storage using UUID
    const physicalName = await storageService.saveFile(workspaceId, file.path);
    const sanitizedOriginalName = fileHelper.sanitizeFilename(file.originalname);

    // 4. Save metadata to DB
    await db.query(
      `INSERT INTO tbl_files (workspace_id, folder_id, name, original_name, physical_name, size, mime_type, type, owner_id) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        workspaceId,
        targetFolderId,
        sanitizedOriginalName,
        sanitizedOriginalName,
        physicalName,
        file.size,
        file.mimetype,
        accessType,
        userId
      ]
    );

    // 5. Update Workspace used storage size
    await workspaceService.recalculateStorageUsed(workspaceId);

    // 6. Log audit
    await auditHelper.logActivity(userId, workspaceId, 'Upload', `File "${sanitizedOriginalName}" uploaded`, ipAddress);

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('File upload controller error:', err.message);
    if (file && fs.existsSync(file.path)) {
      fs.unlinkSync(file.path);
    }
    return res.status(500).json({ error: 'Gagal mengupload file ke storage.' });
  }
}

/**
 * Handle single file download
 */
async function downloadFile(req, res) {
  const fileId = parseInt(req.params.id);
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const ipAddress = req.ip;

  try {
    // 1. Fetch file info
    const fileRows = await db.query('SELECT * FROM tbl_files WHERE id = ? AND is_deleted = 0 LIMIT 1', [fileId]);
    if (fileRows.length === 0) {
      return res.status(404).render('error', { message: 'File tidak ditemukan.' });
    }
    const file = fileRows[0];

    // 2. Validate workspace access
    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, file.workspace_id);
    if (!wsAccess && userRole !== 'super_admin') {
      return res.status(403).render('error', { message: 'Anda tidak memiliki akses ke file ini.' });
    }
    if (!canAccessWorkspaceItem(file, wsAccess, userId, userRole)) {
      return res.status(403).render('error', { message: 'Anda tidak memiliki akses ke file ini.' });
    }

    // 3. Obtain physical file path
    const filePath = await storageService.getFilePath(file.workspace_id, file.physical_name);

    // 4. Log audit download
    await auditHelper.logActivity(userId, file.workspace_id, 'Download', `File downloaded: "${file.original_name}"`, ipAddress);

    // 5. Stream download
    res.download(filePath, file.original_name);
  } catch (err) {
    console.error('Download error:', err.message);
    res.status(500).render('error', { message: 'Gagal memproses download file.' });
  }
}

/**
 * Rename file or folder
 */
async function renameItem(req, res) {
  const { id, name, isFolder } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const ipAddress = req.ip;

  try {
    const itemId = parseInt(id);
    const isFolderFlag = isFolder === 'true' || isFolder === true;
    const sanitizedName = fileHelper.sanitizeFilename(name);

    if (!sanitizedName) {
      return res.redirect(req.headers.referer || '/files');
    }

    if (isFolderFlag) {
      const folderRows = await db.query(
        'SELECT id, type, owner_id FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [itemId, workspaceId]
      );
      if (folderRows.length === 0) {
        return res.status(404).render('error', { message: 'Folder tidak ditemukan.' });
      }
      const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);
      if (!canModifyWorkspaceItem(folderRows[0], wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'Folder shared hanya dapat dilihat oleh member.' });
      }
      await db.query('UPDATE tbl_folders SET name = ? WHERE id = ? AND workspace_id = ?', [sanitizedName, itemId, workspaceId]);
      await auditHelper.logActivity(userId, workspaceId, 'Rename', `Folder renamed to "${sanitizedName}"`, ipAddress);
      req.flash('success', 'Folder berhasil diubah namanya.');
    } else {
      const fileRows = await db.query(
        'SELECT id, type, owner_id FROM tbl_files WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [itemId, workspaceId]
      );
      if (fileRows.length === 0) {
        return res.status(404).render('error', { message: 'File tidak ditemukan.' });
      }
      const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);
      if (!canModifyWorkspaceItem(fileRows[0], wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'File shared hanya dapat dilihat dan diunduh oleh member.' });
      }
      await db.query('UPDATE tbl_files SET original_name = ?, name = ? WHERE id = ? AND workspace_id = ?', [sanitizedName, sanitizedName, itemId, workspaceId]);
      await auditHelper.logActivity(userId, workspaceId, 'Rename', `File renamed to "${sanitizedName}"`, ipAddress);
      req.flash('success', 'File berhasil diubah namanya.');
    }

    res.redirect(req.headers.referer || '/files');
  } catch (err) {
    console.error('Rename error:', err.message);
    req.flash('error', 'Gagal mengubah nama item: ' + err.message);
    res.redirect(req.headers.referer || '/files');
  }
}

async function updateAccessType(req, res) {
  const { id, isFolder, type } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const ipAddress = req.ip;

  try {
    const itemId = parseInt(id);
    const isFolderFlag = isFolder === 'true' || isFolder === true;
    const accessType = type === 'shared' ? 'shared' : 'private';

    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);
    if (!wsAccess && userRole !== 'super_admin') {
      return res.status(403).render('error', { message: 'Anda tidak memiliki akses ke workspace ini.' });
    }
    if (wsAccess?.workspaceType !== 'family' && userRole !== 'super_admin') {
      return res.status(400).render('error', { message: 'Jenis akses hanya tersedia untuk Family Workspace.' });
    }

    if (isFolderFlag) {
      const folders = await db.query(
        'SELECT * FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [itemId, workspaceId]
      );
      if (folders.length === 0) {
        return res.status(404).render('error', { message: 'Folder tidak ditemukan.' });
      }
      const folder = folders[0];
      if (!canModifyWorkspaceItem(folder, wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'Hanya pemilik item atau pemilik workspace yang dapat mengubah jenis akses.' });
      }

      await updateFolderAccessRecursively(itemId, workspaceId, accessType);
      await auditHelper.logActivity(userId, workspaceId, 'UpdateAccess', `Folder ID ${itemId} set to ${accessType} recursively`, ipAddress);
    } else {
      const files = await db.query(
        'SELECT * FROM tbl_files WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [itemId, workspaceId]
      );
      if (files.length === 0) {
        return res.status(404).render('error', { message: 'File tidak ditemukan.' });
      }
      const file = files[0];
      if (!canModifyWorkspaceItem(file, wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'Hanya pemilik item atau pemilik workspace yang dapat mengubah jenis akses.' });
      }

      await db.query(
        'UPDATE tbl_files SET type = ? WHERE id = ? AND workspace_id = ? AND is_deleted = 0',
        [accessType, itemId, workspaceId]
      );
      await auditHelper.logActivity(userId, workspaceId, 'UpdateAccess', `File ID ${itemId} set to ${accessType}`, ipAddress);
    }

    res.redirect(req.headers.referer || '/files');
  } catch (err) {
    console.error('Update access type error:', err.message);
    res.status(500).render('error', { message: 'Gagal mengubah jenis akses.' });
  }
}

/**
 * Move or Copy item
 */
async function moveOrCopyItem(req, res) {
  const { id, isFolder, destinationFolderId, operation } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const ipAddress = req.ip;

  try {
    const itemId = parseInt(id);
    const destFolderId = destinationFolderId ? parseInt(destinationFolderId) : null;
    const isFolderFlag = isFolder === 'true' || isFolder === true;
    const isCopy = operation === 'copy';
    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);
    if (!wsAccess && userRole !== 'super_admin') {
      return res.status(403).render('error', { message: 'Anda tidak memiliki akses ke workspace ini.' });
    }

    // Verify destination folder belongs to same workspace if it's not root
    if (destFolderId) {
      const destRows = await db.query('SELECT id, type, owner_id FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1', [destFolderId, workspaceId]);
      if (destRows.length === 0) {
        return res.status(400).render('error', { message: 'Folder tujuan tidak valid.' });
      }
      if (!canAccessWorkspaceItem(destRows[0], wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'Anda tidak memiliki akses ke folder tujuan.' });
      }
    }

    if (isFolderFlag) {
      const folderRows = await db.query(
        'SELECT id, type, owner_id FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [itemId, workspaceId]
      );
      if (folderRows.length === 0) {
        return res.status(404).render('error', { message: 'Folder tidak ditemukan.' });
      }
      if (!canModifyWorkspaceItem(folderRows[0], wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'Folder shared hanya dapat dilihat oleh member.' });
      }

      // 1. Move Folder Check: Prevent cyclic reference (moving folder inside its own child)
      if (!isCopy && destFolderId) {
        const isCyclic = await isDescendantFolder(itemId, destFolderId);
        if (isCyclic) {
          return res.status(400).render('error', { message: 'Tidak dapat memindahkan folder ke dalam subfoldernya sendiri.' });
        }
      }

      if (isCopy) {
        // Copying folder recursively is complex, for MVP we copy the folder structure and duplicate files
        return res.status(400).render('error', { message: 'Penyalinan folder penuh belum didukung di versi MVP.' });
      } else {
        // Move Folder
        await db.query('UPDATE tbl_folders SET parent_id = ? WHERE id = ? AND workspace_id = ?', [destFolderId, itemId, workspaceId]);
        await auditHelper.logActivity(userId, workspaceId, 'Move', `Folder ID ${itemId} moved to folder ID ${destFolderId}`, ipAddress);
      }
    } else {
      const fileRows = await db.query('SELECT * FROM tbl_files WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1', [itemId, workspaceId]);
      if (fileRows.length === 0) {
        return res.status(404).render('error', { message: 'File tidak ditemukan.' });
      }
      const file = fileRows[0];
      if (!canModifyWorkspaceItem(file, wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'File shared hanya dapat dilihat dan diunduh oleh member.' });
      }

      // Move / Copy File
      if (isCopy) {
        // Copy File
        // Verify storage capacity limit for copy
        const capacityCheck = await workspaceService.hasAvailableCapacity(workspaceId, file.size);
        if (!capacityCheck) {
          return res.status(400).render('error', { message: 'Kapasitas penyimpanan workspace tidak mencukupi untuk menduplikat file.' });
        }

        // Duplicate physical file on disk
        const sourcePath = await storageService.getFilePath(workspaceId, file.physical_name);
        const physicalName = require('crypto').randomUUID();
        const destPath = path.join(path.dirname(sourcePath), physicalName);
        fs.copyFileSync(sourcePath, destPath);

        // Save new file metadata
        await db.query(
          `INSERT INTO tbl_files (workspace_id, folder_id, name, original_name, physical_name, size, mime_type, type, owner_id) 
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [workspaceId, destFolderId, `Salinan - ${file.original_name}`, `Salinan - ${file.original_name}`, physicalName, file.size, file.mime_type, file.type, userId]
        );

        await workspaceService.recalculateStorageUsed(workspaceId);
        await auditHelper.logActivity(userId, workspaceId, 'Copy', `File copied: "${file.original_name}"`, ipAddress);
      } else {
        // Move File
        await db.query('UPDATE tbl_files SET folder_id = ? WHERE id = ? AND workspace_id = ?', [destFolderId, itemId, workspaceId]);
        await auditHelper.logActivity(userId, workspaceId, 'Move', `File ID ${itemId} moved to folder ID ${destFolderId}`, ipAddress);
      }
    }

    req.flash('success', isCopy === '1' ? 'Item berhasil disalin.' : 'Item berhasil dipindahkan.');
    res.redirect('/files' + (destFolderId ? `?folder=${destFolderId}` : ''));
  } catch (err) {
    console.error('Move or Copy error:', err.message);
    req.flash('error', 'Gagal memindahkan atau menyalin item: ' + err.message);
    res.redirect('/files' + (destFolderId ? `?folder=${destFolderId}` : ''));
  }
}

/**
 * Soft Delete item (Move to Trash)
 */
async function softDeleteItem(req, res) {
  const { id, isFolder } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const ipAddress = req.ip;

  try {
    const itemId = parseInt(id);
    const isFolderFlag = isFolder === 'true' || isFolder === true;
    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);

    if (isFolderFlag) {
      const folderRows = await db.query(
        'SELECT id, type, owner_id FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [itemId, workspaceId]
      );
      if (folderRows.length === 0) {
        return res.status(404).render('error', { message: 'Folder tidak ditemukan.' });
      }
      if (!canModifyWorkspaceItem(folderRows[0], wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'Folder shared hanya dapat dilihat oleh member.' });
      }
    } else {
      const fileRows = await db.query(
        'SELECT id, type, owner_id FROM tbl_files WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
        [itemId, workspaceId]
      );
      if (fileRows.length === 0) {
        return res.status(404).render('error', { message: 'File tidak ditemukan.' });
      }
      if (!canModifyWorkspaceItem(fileRows[0], wsAccess, userId, userRole)) {
        return res.status(403).render('error', { message: 'File shared hanya dapat dilihat dan diunduh oleh member.' });
      }
    }

    await trashService.moveToTrash({
      workspaceId,
      userId,
      folderIds: isFolderFlag ? [itemId] : [],
      fileIds: isFolderFlag ? [] : [itemId]
    });
    await auditHelper.logActivity(
      userId,
      workspaceId,
      'Delete',
      `${isFolderFlag ? 'Folder' : 'File'} ID ${itemId} moved to grouped trash`,
      ipAddress
    );

    await workspaceService.recalculateStorageUsed(workspaceId);
    req.flash('success', 'Item berhasil dipindahkan ke Recycle Bin.');
    res.redirect(req.headers.referer || '/files');
  } catch (err) {
    console.error('Soft delete error:', err.message);
    req.flash('error', 'Gagal memindahkan item ke Recycle Bin: ' + err.message);
    res.redirect(req.headers.referer || '/files');
  }
}

/**
 * Render Trash Bin
 */
async function renderTrash(req, res) {
  try {
    await dashboardController.loadCommonDashboardData(req, res);
    const workspaceId = req.session.workspaceId;

    if (!workspaceId) {
      return res.redirect('/dashboard');
    }

    await trashService.purgeExpired(workspaceId);
    const filter = ['all', 'folder', 'file'].includes(req.query.filter) ? req.query.filter : 'all';
    const { folders, files } = await trashService.listRoots(workspaceId, filter);
    const formattedFolders = folders.map(folder => ({
      ...folder,
      totalSizeStr: fileHelper.formatBytes(folder.total_size),
      deletedAt: new Date(folder.deleted_at).toLocaleString('id-ID'),
      originalLocation: folder.original_parent_name || 'File Saya'
    }));
    const formattedFiles = files.map(file => ({
      ...file,
      sizeStr: fileHelper.formatBytes(file.size),
      iconClass: fileHelper.getFileIcon(file.mime_type),
      deletedAt: new Date(file.deleted_at).toLocaleString('id-ID'),
      originalLocation: file.original_parent_name || 'File Saya'
    }));

    res.render('file-manager/trash', {
      activePage: 'trash',
      folders: formattedFolders,
      files: formattedFiles,
      filter,
      trashContent: null,
      allFolders: await db.query(
        'SELECT id, name FROM tbl_folders WHERE workspace_id=? AND is_deleted=0 ORDER BY name',
        [workspaceId]
      ),
      title: 'Recycle Bin'
    });
  } catch (err) {
    console.error('Trash rendering error:', err.message);
    res.status(500).render('error', { message: 'Gagal memuat Recycle Bin.' });
  }
}

async function renderTrashContents(req, res) {
  try {
    await dashboardController.loadCommonDashboardData(req, res);
    const workspaceId = req.session.workspaceId;
    const rootId = Number(req.params.rootId);
    const currentFolderId = req.query.folder ? Number(req.query.folder) : null;
    const trashContent = await trashService.getTrashContents(workspaceId, rootId, currentFolderId);
    if (!trashContent) {
      return res.status(404).render('error', { message: 'Isi folder di Recycle Bin tidak ditemukan.' });
    }
    trashContent.files = trashContent.files.map((file) => ({
      ...file,
      sizeStr: fileHelper.formatBytes(file.size),
      iconClass: fileHelper.getFileIcon(file.mime_type)
    }));
    res.render('file-manager/trash', {
      activePage: 'trash',
      folders: [],
      files: [],
      filter: 'all',
      trashContent,
      allFolders: await db.query(
        'SELECT id, name FROM tbl_folders WHERE workspace_id=? AND is_deleted=0 ORDER BY name',
        [workspaceId]
      ),
      title: `Isi ${trashContent.root.name}`
    });
  } catch (err) {
    console.error('Trash content rendering error:', err.message);
    res.status(500).render('error', { message: 'Gagal memuat isi folder terhapus.' });
  }
}

/**
 * Restore soft-deleted item
 */
async function restoreItem(req, res) {
  const { id, isFolder, restoreMode, destinationFolderId, conflictStrategy } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const itemId = parseInt(id);
    const isFolderFlag = isFolder === 'true' || isFolder === true;

    await trashService.restoreItem({
      workspaceId,
      id: itemId,
      isFolder: isFolderFlag,
      mode: restoreMode === 'location' ? 'location' : 'structure',
      destinationId: destinationFolderId || null,
      conflictStrategy: ['merge', 'rename', 'cancel'].includes(conflictStrategy) ? conflictStrategy : 'cancel'
    });
    await auditHelper.logActivity(userId, workspaceId, 'Restore', `${isFolderFlag ? 'Folder' : 'File'} ID ${itemId} restored from grouped trash`, ipAddress);

    await workspaceService.recalculateStorageUsed(workspaceId);
    req.flash('success', 'Item berhasil dipulihkan.');
    res.redirect('/files/trash');
  } catch (err) {
    console.error('Restore error:', err.message);
    if (err instanceof trashService.TrashConflictError) {
      req.flash('error', err.message + ' Pilih strategi konflik sebelum melanjutkan.');
      return res.redirect('/files/trash');
    }
    res.status(500).render('error', { message: 'Gagal memulihkan item.' });
  }
}

/**
 * Permanently delete item
 */
async function permanentlyDeleteItem(req, res) {
  const { id, isFolder } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const itemId = parseInt(id);
    const isFolderFlag = isFolder === 'true' || isFolder === true;

    await trashService.permanentlyDelete({ workspaceId, id: itemId, isFolder: isFolderFlag });
    await auditHelper.logActivity(userId, workspaceId, 'DeletePermanent', `${isFolderFlag ? 'Folder group' : 'File'} ID ${itemId} permanently deleted`, ipAddress);

    await workspaceService.recalculateStorageUsed(workspaceId);
    req.flash('success', 'Item berhasil dihapus secara permanen.');
    res.redirect('/files/trash');
  } catch (err) {
    console.error('Permanent delete error:', err.message);
    req.flash('error', 'Gagal menghapus item secara permanen: ' + err.message);
    res.redirect('/files/trash');
  }
}

/**
 * Empty all items from Recycle Bin
 */
async function emptyTrash(req, res) {
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    await trashService.emptyTrash(workspaceId);
    await workspaceService.recalculateStorageUsed(workspaceId);

    await auditHelper.logActivity(userId, workspaceId, 'EmptyTrash', `Recycle Bin emptied`, ipAddress);

    req.flash('success', 'Recycle Bin berhasil dikosongkan.');
    res.redirect('/files/trash');
  } catch (err) {
    console.error('Empty trash error:', err.message);
    req.flash('error', 'Gagal mengosongkan Recycle Bin: ' + err.message);
    res.redirect('/files/trash');
  }
}

async function previewFile(req, res) {
  const fileId = parseInt(req.params.id);
  const userId = req.session.user.id;
  const userRole = req.session.user.role;

  try {
    // 1. Fetch file info
    const fileRows = await db.query('SELECT * FROM tbl_files WHERE id = ? AND is_deleted = 0 LIMIT 1', [fileId]);
    if (fileRows.length === 0) {
      return res.status(404).send('File tidak ditemukan.');
    }
    const file = fileRows[0];

    // 2. Validate workspace access
    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, file.workspace_id);
    if (!wsAccess && userRole !== 'super_admin') {
      return res.status(403).send('Unauthorized access to this file.');
    }
    if (!canAccessWorkspaceItem(file, wsAccess, userId, userRole)) {
      return res.status(403).send('Unauthorized access to this file.');
    }

    // 3. Obtain physical file path
    const filePath = await storageService.getFilePath(file.workspace_id, file.physical_name);

    // 4. Send inline preview headers
    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('Content-Disposition', 'inline; filename="' + encodeURIComponent(file.original_name) + '"');
    
    // Stream file
    res.sendFile(filePath);
  } catch (err) {
    console.error('Preview error:', err.message);
    res.status(500).send('Gagal memproses pratinjau file.');
  }
}

async function bulkDeleteItems(req, res) {
  const { folderIds, fileIds } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const ipAddress = req.ip;

  try {
    const folders = Array.isArray(folderIds) ? folderIds.map(id => parseInt(id)) : [];
    const files = Array.isArray(fileIds) ? fileIds.map(id => parseInt(id)) : [];
    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);

    if (folders.length > 0) {
      const placeholders = folders.map(() => '?').join(',');
      const folderRows = await db.query(
        `SELECT id, type, owner_id FROM tbl_folders WHERE workspace_id = ? AND is_deleted = 0 AND id IN (${placeholders})`,
        [workspaceId, ...folders]
      );
      if (folderRows.length !== folders.length || folderRows.some(folder => !canModifyWorkspaceItem(folder, wsAccess, userId, userRole))) {
        return res.status(403).json({ error: 'Item shared hanya dapat dilihat oleh member dan tidak bisa dihapus.' });
      }
    }

    if (files.length > 0) {
      const placeholders = files.map(() => '?').join(',');
      const fileRows = await db.query(
        `SELECT id, type, owner_id FROM tbl_files WHERE workspace_id = ? AND is_deleted = 0 AND id IN (${placeholders})`,
        [workspaceId, ...files]
      );
      if (fileRows.length !== files.length || fileRows.some(file => !canModifyWorkspaceItem(file, wsAccess, userId, userRole))) {
        return res.status(403).json({ error: 'Item shared hanya dapat dilihat oleh member dan tidak bisa dihapus.' });
      }
    }

    await trashService.moveToTrash({ workspaceId, userId, folderIds: folders, fileIds: files });
    await auditHelper.logActivity(userId, workspaceId, 'BulkDelete', `Grouped trash action for folders ${folders.join(', ')} and files ${files.join(', ')}`, ipAddress);

    await workspaceService.recalculateStorageUsed(workspaceId);
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('Bulk delete error:', err.message);
    return res.status(500).json({ error: 'Gagal melakukan hapus massal.' });
  }
}

module.exports = {
  index,
  createFolder,
  uploadFile,
  downloadFile,
  previewFile,
  updateAccessType,
  renameItem,
  moveOrCopyItem,
  softDeleteItem,
  bulkDeleteItems,
  renderTrash,
  renderTrashContents,
  restoreItem,
  permanentlyDeleteItem,
  emptyTrash
};
