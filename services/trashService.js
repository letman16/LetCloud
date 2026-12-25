const crypto = require('crypto');
const path = require('path');
const db = require('../config/db');
const storageService = require('./storageService');

class TrashConflictError extends Error {
  constructor(message, conflict) {
    super(message);
    this.name = 'TrashConflictError';
    this.conflict = conflict;
  }
}

function placeholders(values) {
  return values.map(() => '?').join(',');
}

function safeRestoredName(name, attempt = 0) {
  const parsed = path.parse(name);
  const suffix = attempt === 0 ? ' (dipulihkan)' : ` (dipulihkan ${attempt + 1})`;
  return `${parsed.name}${suffix}${parsed.ext}`;
}

async function uniqueName(table, workspaceId, parentColumn, parentId, name, excludeId = null) {
  let attempt = 0;
  let candidate = safeRestoredName(name, attempt);
  while (true) {
    const nameColumn = table === 'tbl_files' ? 'original_name' : 'name';
    const rows = await db.query(
      `SELECT id FROM ${table} WHERE workspace_id = ? AND ${parentColumn} <=> ? AND ${nameColumn} = ? AND is_deleted = 0${excludeId ? ' AND id <> ?' : ''} LIMIT 1`,
      excludeId ? [workspaceId, parentId, candidate, excludeId] : [workspaceId, parentId, candidate]
    );
    if (rows.length === 0) return candidate;
    attempt += 1;
    candidate = safeRestoredName(name, attempt);
  }
}

async function getFolderPath(folderId, workspaceId) {
  const parts = [];
  let currentId = folderId;
  const seen = new Set();
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId);
    const rows = await db.query(
      'SELECT id, parent_id, name FROM tbl_folders WHERE id = ? AND workspace_id = ? LIMIT 1',
      [currentId, workspaceId]
    );
    if (rows.length === 0) break;
    parts.unshift(rows[0].name);
    currentId = rows[0].parent_id;
  }
  return parts;
}

async function getDescendantFolders(folderId, workspaceId, onlyActive = false) {
  const result = [];
  const queue = [{ id: folderId, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift();
    const rows = await db.query(
      `SELECT * FROM tbl_folders WHERE id = ? AND workspace_id = ?${onlyActive ? ' AND is_deleted = 0' : ''} LIMIT 1`,
      [current.id, workspaceId]
    );
    if (rows.length === 0) continue;
    result.push({ ...rows[0], depth: current.depth });
    const children = await db.query(
      `SELECT id FROM tbl_folders WHERE parent_id = ? AND workspace_id = ?${onlyActive ? ' AND is_deleted = 0' : ''}`,
      [current.id, workspaceId]
    );
    children.forEach((child) => queue.push({ id: child.id, depth: current.depth + 1 }));
  }
  return result;
}

async function deleteFolderRoot(folder, workspaceId, userId, batchId) {
  const descendants = await getDescendantFolders(folder.id, workspaceId, true);
  if (descendants.length === 0) return;
  const rootPathParts = await getFolderPath(folder.id, workspaceId);
  const rootPath = rootPathParts.join('/');
  const ids = descendants.map((item) => item.id);

  for (const item of descendants) {
    const itemPath = await getFolderPath(item.id, workspaceId);
    const relativePath = itemPath.slice(rootPathParts.length).join('/');
    await db.query(
      `UPDATE tbl_folders
       SET is_deleted = 1, deleted_at = NOW(), trash_batch_id = ?, deleted_root_id = ?,
           deleted_root_type = 'folder', original_parent_id = parent_id, original_path = ?,
           relative_path_from_deleted_root = ?, deleted_by = ?,
           deletion_type = ?, restore_status = 'trashed'
       WHERE id = ? AND workspace_id = ? AND is_deleted = 0`,
      [batchId, folder.id, itemPath.join('/'), relativePath, userId, item.id === folder.id ? 'root' : 'descendant', item.id, workspaceId]
    );
  }

  const files = await db.query(
    `SELECT * FROM tbl_files WHERE workspace_id = ? AND is_deleted = 0 AND folder_id IN (${placeholders(ids)})`,
    [workspaceId, ...ids]
  );
  for (const file of files) {
    const parentPath = await getFolderPath(file.folder_id, workspaceId);
    const relativeParent = parentPath.slice(rootPathParts.length).join('/');
    const relativePath = [relativeParent, file.original_name].filter(Boolean).join('/');
    await db.query(
      `UPDATE tbl_files
       SET is_deleted = 1, deleted_at = NOW(), trash_batch_id = ?, deleted_root_id = ?,
           deleted_root_type = 'folder', original_parent_id = folder_id, original_path = ?,
           relative_path_from_deleted_root = ?, deleted_by = ?,
           deletion_type = 'descendant', restore_status = 'trashed'
       WHERE id = ? AND workspace_id = ? AND is_deleted = 0`,
      [batchId, folder.id, `${rootPath}/${relativePath}`, relativePath, userId, file.id, workspaceId]
    );
  }
}

async function moveToTrash({ workspaceId, userId, folderIds = [], fileIds = [] }) {
  const batchId = crypto.randomUUID();
  const validFolders = [];
  for (const rawId of folderIds) {
    const rows = await db.query(
      'SELECT * FROM tbl_folders WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
      [Number(rawId), workspaceId]
    );
    if (rows.length > 0) validFolders.push(rows[0]);
  }

  // If a selected folder is already inside another selected folder, it is a
  // descendant of that root, not a second root for the same delete action.
  const selectedIds = new Set(validFolders.map((folder) => folder.id));
  const roots = [];
  for (const folder of validFolders) {
    let parentId = folder.parent_id;
    let nested = false;
    while (parentId) {
      if (selectedIds.has(parentId)) {
        nested = true;
        break;
      }
      const parent = await db.query('SELECT parent_id FROM tbl_folders WHERE id = ? AND workspace_id = ? LIMIT 1', [parentId, workspaceId]);
      parentId = parent[0]?.parent_id || null;
    }
    if (!nested) roots.push(folder);
  }

  for (const folder of roots) {
    await deleteFolderRoot(folder, workspaceId, userId, batchId);
  }

  for (const rawId of fileIds) {
    const rows = await db.query(
      'SELECT * FROM tbl_files WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1',
      [Number(rawId), workspaceId]
    );
    if (rows.length === 0) continue;
    const file = rows[0];
    // A file selected together with one of its ancestor folders belongs to
    // that folder root and was already handled above.
    if (file.folder_id) {
      const nowDeleted = await db.query('SELECT is_deleted FROM tbl_files WHERE id = ? LIMIT 1', [file.id]);
      if (nowDeleted[0]?.is_deleted) continue;
    }
    const parentPath = file.folder_id ? await getFolderPath(file.folder_id, workspaceId) : [];
    await db.query(
      `UPDATE tbl_files
       SET is_deleted = 1, deleted_at = NOW(), trash_batch_id = ?, deleted_root_id = id,
           deleted_root_type = 'file', original_parent_id = folder_id, original_path = ?,
           relative_path_from_deleted_root = '', deleted_by = ?,
           deletion_type = 'root', restore_status = 'trashed'
       WHERE id = ? AND workspace_id = ? AND is_deleted = 0`,
      [batchId, [...parentPath, file.original_name].join('/'), userId, file.id, workspaceId]
    );
  }
  return batchId;
}

async function listRoots(workspaceId, filter = 'all') {
  const folders = filter === 'file' ? [] : await db.query(
    `SELECT f.*,
      (SELECT COUNT(*) FROM tbl_folders c WHERE c.workspace_id=f.workspace_id AND c.is_deleted=1
        AND c.trash_batch_id=f.trash_batch_id AND c.deleted_root_id=f.id AND c.id<>f.id) AS subfolder_count,
      (SELECT COUNT(*) FROM tbl_files x WHERE x.workspace_id=f.workspace_id AND x.is_deleted=1
        AND x.trash_batch_id=f.trash_batch_id AND x.deleted_root_id=f.id) AS file_count,
      (SELECT COALESCE(SUM(x.size),0) FROM tbl_files x WHERE x.workspace_id=f.workspace_id AND x.is_deleted=1
        AND x.trash_batch_id=f.trash_batch_id AND x.deleted_root_id=f.id) AS total_size,
      p.name AS original_parent_name
     FROM tbl_folders f
     LEFT JOIN tbl_folders p ON p.id=f.original_parent_id
     WHERE f.workspace_id=? AND f.is_deleted=1 AND f.deletion_type='root'
     ORDER BY f.deleted_at DESC`,
    [workspaceId]
  );
  const files = filter === 'folder' ? [] : await db.query(
    `SELECT f.*, p.name AS original_parent_name
     FROM tbl_files f LEFT JOIN tbl_folders p ON p.id=f.original_parent_id
     WHERE f.workspace_id=? AND f.is_deleted=1 AND f.deletion_type='root'
     ORDER BY f.deleted_at DESC`,
    [workspaceId]
  );
  return { folders, files };
}

async function getTrashContents(workspaceId, rootId, currentFolderId = null) {
  const roots = await db.query(
    `SELECT * FROM tbl_folders WHERE id=? AND workspace_id=? AND is_deleted=1
     AND deletion_type='root' LIMIT 1`,
    [rootId, workspaceId]
  );
  if (roots.length === 0) return null;
  const root = roots[0];
  const folderId = currentFolderId || root.id;
  const currentRows = await db.query(
    `SELECT * FROM tbl_folders WHERE id=? AND workspace_id=? AND is_deleted=1
     AND trash_batch_id=? AND deleted_root_id=? LIMIT 1`,
    [folderId, workspaceId, root.trash_batch_id, root.id]
  );
  if (currentRows.length === 0) return null;

  const folders = await db.query(
    `SELECT * FROM tbl_folders WHERE parent_id=? AND workspace_id=? AND is_deleted=1
     AND trash_batch_id=? AND deleted_root_id=? ORDER BY name`,
    [folderId, workspaceId, root.trash_batch_id, root.id]
  );
  const files = await db.query(
    `SELECT * FROM tbl_files WHERE folder_id=? AND workspace_id=? AND is_deleted=1
     AND trash_batch_id=? AND deleted_root_id=? ORDER BY original_name`,
    [folderId, workspaceId, root.trash_batch_id, root.id]
  );
  const breadcrumbs = [];
  let cursor = currentRows[0];
  while (cursor) {
    breadcrumbs.unshift(cursor);
    if (cursor.id === root.id) break;
    const parent = await db.query(
      `SELECT * FROM tbl_folders WHERE id=? AND workspace_id=? AND trash_batch_id=? LIMIT 1`,
      [cursor.parent_id, workspaceId, root.trash_batch_id]
    );
    cursor = parent[0] || null;
  }
  return { root, currentFolder: currentRows[0], folders, files, breadcrumbs };
}

async function resolveFolder(folder, targetParentId, workspaceId, strategy, parentMap) {
  const mappedParent = parentMap.get(targetParentId) ?? targetParentId;
  const conflicts = await db.query(
    `SELECT id FROM tbl_folders WHERE workspace_id=? AND parent_id <=> ? AND name=?
     AND is_deleted=0 AND id<>? LIMIT 1`,
    [workspaceId, mappedParent, folder.name, folder.id]
  );
  if (conflicts.length > 0) {
    if (strategy === 'merge') {
      parentMap.set(folder.id, conflicts[0].id);
      return conflicts[0].id;
    }
    if (strategy === 'rename') {
      const renamed = await uniqueName('tbl_folders', workspaceId, 'parent_id', mappedParent, folder.name, folder.id);
      await db.query(
        `UPDATE tbl_folders SET name=?, parent_id=?, is_deleted=0, deleted_at=NULL,
         restore_status='restored' WHERE id=? AND workspace_id=?`,
        [renamed, mappedParent, folder.id, workspaceId]
      );
      parentMap.set(folder.id, folder.id);
      return folder.id;
    }
    throw new TrashConflictError(`Folder "${folder.name}" sudah ada di lokasi tujuan.`, {
      type: 'folder', name: folder.name, parentId: mappedParent
    });
  }
  await db.query(
    `UPDATE tbl_folders SET parent_id=?, is_deleted=0, deleted_at=NULL,
     restore_status='restored' WHERE id=? AND workspace_id=?`,
    [mappedParent, folder.id, workspaceId]
  );
  parentMap.set(folder.id, folder.id);
  return folder.id;
}

async function restoreFileRow(file, targetFolderId, workspaceId, strategy) {
  const conflicts = await db.query(
    `SELECT id FROM tbl_files WHERE workspace_id=? AND folder_id <=> ? AND original_name=?
     AND is_deleted=0 AND id<>? LIMIT 1`,
    [workspaceId, targetFolderId, file.original_name, file.id]
  );
  let restoredName = file.original_name;
  if (conflicts.length > 0) {
    if (strategy !== 'rename') {
      throw new TrashConflictError(`File "${file.original_name}" sudah ada di lokasi tujuan.`, {
        type: 'file', name: file.original_name, parentId: targetFolderId
      });
    }
    restoredName = await uniqueName('tbl_files', workspaceId, 'folder_id', targetFolderId, file.original_name, file.id);
  }
  await db.query(
    `UPDATE tbl_files SET folder_id=?, name=?, original_name=?, is_deleted=0,
     deleted_at=NULL, restore_status='restored' WHERE id=? AND workspace_id=?`,
    [targetFolderId, restoredName, restoredName, file.id, workspaceId]
  );
}

async function requiredAncestorFolders(folderId, workspaceId, batchId) {
  const chain = [];
  let cursor = folderId;
  const seen = new Set();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const rows = await db.query(
      'SELECT * FROM tbl_folders WHERE id=? AND workspace_id=? LIMIT 1',
      [cursor, workspaceId]
    );
    if (rows.length === 0 || rows[0].is_deleted === 0) break;
    if (rows[0].trash_batch_id !== batchId) break;
    chain.unshift(rows[0]);
    cursor = rows[0].original_parent_id;
  }
  return chain;
}

async function recreateAncestorChain(ancestors, workspaceId, strategy, parentMap) {
  for (const ancestor of ancestors) {
    const mappedParent = parentMap.get(ancestor.original_parent_id) ?? ancestor.original_parent_id;
    const conflicts = await db.query(
      `SELECT id FROM tbl_folders WHERE workspace_id=? AND parent_id <=> ? AND name=?
       AND is_deleted=0 LIMIT 1`,
      [workspaceId, mappedParent, ancestor.name]
    );
    if (conflicts.length > 0) {
      if (strategy === 'merge') {
        parentMap.set(ancestor.id, conflicts[0].id);
        continue;
      }
      if (strategy !== 'rename') {
        throw new TrashConflictError(`Folder "${ancestor.name}" sudah ada di lokasi asal.`, {
          type: 'folder', name: ancestor.name, parentId: mappedParent
        });
      }
    }
    const newName = conflicts.length > 0
      ? await uniqueName('tbl_folders', workspaceId, 'parent_id', mappedParent, ancestor.name)
      : ancestor.name;
    const result = await db.query(
      `INSERT INTO tbl_folders (workspace_id, parent_id, name, type, owner_id)
       VALUES (?, ?, ?, ?, ?)`,
      [workspaceId, mappedParent, newName, ancestor.type, ancestor.owner_id]
    );
    parentMap.set(ancestor.id, result.insertId);
  }
}

async function restoreItem({ workspaceId, id, isFolder, mode = 'structure', destinationId = null, conflictStrategy = 'cancel' }) {
  const table = isFolder ? 'tbl_folders' : 'tbl_files';
  const rows = await db.query(
    `SELECT * FROM ${table} WHERE id=? AND workspace_id=? AND is_deleted=1 LIMIT 1`,
    [id, workspaceId]
  );
  if (rows.length === 0) throw new Error('Item trash tidak ditemukan.');
  const item = rows[0];
  const parentMap = new Map();
  const targetDestination = destinationId ? Number(destinationId) : null;

  if (!isFolder) {
    let targetFolderId = targetDestination;
    if (mode === 'structure') {
      const ancestors = await requiredAncestorFolders(item.original_parent_id, workspaceId, item.trash_batch_id);
      await recreateAncestorChain(ancestors, workspaceId, conflictStrategy, parentMap);
      targetFolderId = parentMap.get(item.original_parent_id) ?? item.original_parent_id;
    }
    await restoreFileRow(item, targetFolderId, workspaceId, conflictStrategy);
  } else {
    let subtree = await getDescendantFolders(item.id, workspaceId);
    subtree = subtree.filter((folder) => folder.is_deleted === 1 && folder.trash_batch_id === item.trash_batch_id);
    if (mode === 'structure') {
      const ancestors = await requiredAncestorFolders(item.original_parent_id, workspaceId, item.trash_batch_id);
      await recreateAncestorChain(ancestors, workspaceId, conflictStrategy, parentMap);
    }
    for (const folder of subtree.sort((a, b) => a.depth - b.depth)) {
      let targetParent = folder.id === item.id
        ? (mode === 'location' ? targetDestination : folder.original_parent_id)
        : folder.original_parent_id;
      await resolveFolder(folder, targetParent, workspaceId, conflictStrategy, parentMap);
    }
    const subtreeIds = subtree.map((folder) => folder.id);
    if (subtreeIds.length > 0) {
      const files = await db.query(
        `SELECT * FROM tbl_files WHERE workspace_id=? AND is_deleted=1
         AND trash_batch_id=? AND folder_id IN (${placeholders(subtreeIds)})`,
        [workspaceId, item.trash_batch_id, ...subtreeIds]
      );
      for (const file of files) {
        const targetFolder = parentMap.get(file.original_parent_id) ?? file.original_parent_id;
        await restoreFileRow(file, targetFolder, workspaceId, conflictStrategy);
      }
    }
    // A merged root is represented by the already-active destination folder.
    // Its now-empty deleted metadata row must not remain as a ghost trash item.
    if (item.deletion_type === 'root') {
      const mergedFolders = subtree
        .filter((folder) => parentMap.has(folder.id) && parentMap.get(folder.id) !== folder.id)
        .sort((a, b) => b.depth - a.depth);
      for (const folder of mergedFolders) {
        await db.query(
          `DELETE target FROM tbl_folders target
           LEFT JOIN tbl_folders child ON child.parent_id=target.id
           WHERE target.id=? AND target.workspace_id=? AND target.is_deleted=1 AND child.id IS NULL`,
          [folder.id, workspaceId]
        );
      }
    }
  }

  // Mark a partially restored group while any descendants remain in trash.
  const remainingFolders = await db.query(
    'SELECT COUNT(*) count FROM tbl_folders WHERE workspace_id=? AND trash_batch_id=? AND deleted_root_id=? AND is_deleted=1',
    [workspaceId, item.trash_batch_id, item.deleted_root_id]
  );
  const remainingFiles = await db.query(
    'SELECT COUNT(*) count FROM tbl_files WHERE workspace_id=? AND trash_batch_id=? AND deleted_root_id=? AND is_deleted=1',
    [workspaceId, item.trash_batch_id, item.deleted_root_id]
  );
  if (Number(remainingFolders[0].count) + Number(remainingFiles[0].count) > 0) {
    await db.query(
      `UPDATE tbl_folders SET restore_status='partial'
       WHERE workspace_id=? AND trash_batch_id=? AND deleted_root_id=?`,
      [workspaceId, item.trash_batch_id, item.deleted_root_id]
    );
  }
}

async function collectPermanentTargets(workspaceId, id, isFolder) {
  if (!isFolder) {
    const rows = await db.query('SELECT * FROM tbl_files WHERE id=? AND workspace_id=? AND is_deleted=1 LIMIT 1', [id, workspaceId]);
    return { folders: [], files: rows };
  }
  const rows = await db.query('SELECT * FROM tbl_folders WHERE id=? AND workspace_id=? AND is_deleted=1 LIMIT 1', [id, workspaceId]);
  if (rows.length === 0) return { folders: [], files: [] };
  const item = rows[0];
  let folders;
  let files;
  if (item.deletion_type === 'root') {
    folders = await db.query(
      'SELECT * FROM tbl_folders WHERE workspace_id=? AND trash_batch_id=? AND deleted_root_id=? AND is_deleted=1',
      [workspaceId, item.trash_batch_id, item.id]
    );
    files = await db.query(
      'SELECT * FROM tbl_files WHERE workspace_id=? AND trash_batch_id=? AND deleted_root_id=? AND is_deleted=1',
      [workspaceId, item.trash_batch_id, item.id]
    );
  } else {
    folders = (await getDescendantFolders(item.id, workspaceId)).filter(
      (folder) => folder.is_deleted === 1 && folder.trash_batch_id === item.trash_batch_id
    );
    const ids = folders.map((folder) => folder.id);
    files = ids.length === 0 ? [] : await db.query(
      `SELECT * FROM tbl_files WHERE workspace_id=? AND is_deleted=1 AND folder_id IN (${placeholders(ids)})`,
      [workspaceId, ...ids]
    );
  }
  return { folders, files };
}

async function permanentlyDelete({ workspaceId, id, isFolder }) {
  const targets = await collectPermanentTargets(workspaceId, id, isFolder);
  for (const file of targets.files) {
    await storageService.deleteFile(workspaceId, file.physical_name);
  }
  if (targets.files.length > 0) {
    await db.query(
      `DELETE FROM tbl_files WHERE workspace_id=? AND id IN (${placeholders(targets.files.map((file) => file.id))})`,
      [workspaceId, ...targets.files.map((file) => file.id)]
    );
  }
  const sortedFolders = targets.folders.sort((a, b) => (b.depth || 0) - (a.depth || 0));
  for (const folder of sortedFolders) {
    await db.query('DELETE FROM tbl_folders WHERE id=? AND workspace_id=? AND is_deleted=1', [folder.id, workspaceId]);
  }
}

async function emptyTrash(workspaceId) {
  const files = await db.query('SELECT id, physical_name FROM tbl_files WHERE workspace_id=? AND is_deleted=1', [workspaceId]);
  for (const file of files) await storageService.deleteFile(workspaceId, file.physical_name);
  await db.query('DELETE FROM tbl_files WHERE workspace_id=? AND is_deleted=1', [workspaceId]);
  // Repeated leaf deletion avoids depending on textual paths and respects FK hierarchy.
  let removed = 1;
  while (removed > 0) {
    const result = await db.query(
      `DELETE f FROM tbl_folders f
       LEFT JOIN tbl_folders c ON c.parent_id=f.id
       WHERE f.workspace_id=? AND f.is_deleted=1 AND c.id IS NULL`,
      [workspaceId]
    );
    removed = result.affectedRows || 0;
  }
}

async function purgeExpired(workspaceId) {
  const roots = await db.query(
    `SELECT id, 'folder' item_type FROM tbl_folders
     WHERE workspace_id=? AND is_deleted=1 AND deletion_type='root' AND deleted_at < DATE_SUB(NOW(), INTERVAL 30 DAY)
     UNION ALL
     SELECT id, 'file' item_type FROM tbl_files
     WHERE workspace_id=? AND is_deleted=1 AND deletion_type='root' AND deleted_at < DATE_SUB(NOW(), INTERVAL 30 DAY)`,
    [workspaceId, workspaceId]
  );
  for (const root of roots) {
    await permanentlyDelete({ workspaceId, id: root.id, isFolder: root.item_type === 'folder' });
  }
}

module.exports = {
  TrashConflictError,
  moveToTrash,
  listRoots,
  getTrashContents,
  restoreItem,
  permanentlyDelete,
  emptyTrash,
  purgeExpired
};
