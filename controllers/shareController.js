const db = require('../config/db');
const fileHelper = require('../helpers/fileHelper');
const storageService = require('../services/storageService');
const auditHelper = require('../helpers/auditHelper');
const dashboardController = require('./dashboardController');
const workspaceService = require('../services/workspaceService');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

function canModifySharedItem(item, wsAccess, userId, userRole) {
  if (userRole === 'super_admin') return true;
  if (!wsAccess) return false;
  if (wsAccess.workspaceType !== 'family' || wsAccess.isOwner) return true;
  return item.owner_id === userId && item.type !== 'shared';
}

/**
 * Lists all active shared links created by the current user
 */
async function index(req, res) {
  try {
    await dashboardController.loadCommonDashboardData(req, res);
    const workspaceId = req.session.workspaceId;
    const userId = req.session.user.id;

    if (!workspaceId) {
      return res.redirect('/dashboard');
    }

    const shares = await db.query(
      `SELECT sl.*, f.original_name as item_name, f.mime_type as item_mime_type 
       FROM tbl_share_links sl 
       LEFT JOIN tbl_files f ON sl.file_id = f.id 
       WHERE sl.workspace_id = ? AND sl.created_by = ? 
       ORDER BY sl.created_at DESC`,
      [workspaceId, userId]
    );

    // Format dates
    const formattedShares = shares.map(share => ({
      ...share,
      expires_at: share.expires_at 
        ? new Date(share.expires_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
        : null
    }));

    res.render('shares', {
      activePage: 'shares',
      shares: formattedShares,
      title: 'Link Berbagi'
    });
  } catch (err) {
    console.error('Shares list rendering error:', err.message);
    res.status(500).render('error', { message: 'Gagal memuat daftar link berbagi.' });
  }
}

/**
 * API to generate a new share link token
 */
async function createShareLink(req, res) {
  const { fileId, accessType, password, expiresInDays, downloadLimit } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const ipAddress = req.ip;

  try {
    const fid = parseInt(fileId);
    
    // Verify file belongs to workspace
    const files = await db.query('SELECT original_name, type, owner_id FROM tbl_files WHERE id = ? AND workspace_id = ? AND is_deleted = 0 LIMIT 1', [fid, workspaceId]);
    if (files.length === 0) {
      return res.status(404).json({ error: 'File tidak ditemukan.' });
    }
    const wsAccess = await workspaceService.verifyWorkspaceAccess(userId, workspaceId);
    if (!canModifySharedItem(files[0], wsAccess, userId, userRole)) {
      return res.status(403).json({ error: 'File shared hanya dapat dilihat dan diunduh oleh member.' });
    }

    const access = accessType || 'public';
    const limit = downloadLimit ? parseInt(downloadLimit) : null;
    
    let expiresAt = null;
    if (expiresInDays && parseInt(expiresInDays) > 0) {
      const date = new Date();
      date.setDate(date.getDate() + parseInt(expiresInDays));
      expiresAt = date;
    }

    // Look for existing active sharing link with matching settings to reuse it
    const existingLinks = await db.query(
      `SELECT * FROM tbl_share_links 
       WHERE workspace_id = ? AND file_id = ? AND access_type = ? AND created_by = ? AND download_limit <=> ?`,
      [workspaceId, fid, access, userId, limit]
    );

    let matchingLink = null;
    for (const link of existingLinks) {
      // 1. Verify expires_at similarity (both null, or same calendar day within 5 mins)
      let expiresMatch = false;
      if (!expiresAt && !link.expires_at) {
        expiresMatch = true;
      } else if (expiresAt && link.expires_at) {
        const diffMs = Math.abs(new Date(expiresAt).getTime() - new Date(link.expires_at).getTime());
        if (diffMs < 5 * 60 * 1000) {
          expiresMatch = true;
        }
      }

      if (!expiresMatch) continue;

      // 2. Verify password similarity
      if (access === 'password') {
        if (password && link.password_hash) {
          const passMatch = await bcrypt.compare(password, link.password_hash);
          if (passMatch) {
            matchingLink = link;
            break;
          }
        }
      } else {
        matchingLink = link;
        break;
      }
    }

    if (matchingLink) {
      // Reuse existing active link!
      const shareUrl = `/shares/view/${matchingLink.share_token}`;
      return res.status(200).json({ url: shareUrl });
    }

    // Generate clean short Base62 token (8 characters)
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const shareToken = Array.from(crypto.randomBytes(8))
      .map(x => chars[x % chars.length])
      .join('');
    
    let passwordHash = null;
    if (access === 'password' && password) {
      passwordHash = await bcrypt.hash(password, 10);
    }

    // Save to DB
    await db.query(
      `INSERT INTO tbl_share_links (workspace_id, file_id, share_token, access_type, password_hash, expires_at, download_limit, created_by) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [workspaceId, fid, shareToken, access, passwordHash, expiresAt, limit, userId]
    );

    await auditHelper.logActivity(userId, workspaceId, 'CreateShareLink', `Shared link created for file: "${files[0].original_name}"`, ipAddress);

    // Return full URL path
    const shareUrl = `/shares/view/${shareToken}`;
    return res.status(200).json({ url: shareUrl });
  } catch (err) {
    console.error('Create share link error:', err.message);
    return res.status(500).json({ error: 'Gagal membuat link berbagi.' });
  }
}

/**
 * Public Landing page to view/download shared file
 */
async function renderPublicShare(req, res) {
  const { token } = req.params;
  const csrfToken = req.session.csrfToken || '';

  try {
    // 1. Fetch share link details
    const shares = await db.query('SELECT * FROM tbl_share_links WHERE share_token = ? LIMIT 1', [token]);
    if (shares.length === 0) {
      return res.render('share/index', { layout: false, error: 'Link tidak valid atau telah dihapus.' });
    }
    const share = shares[0];

    // Increment click count
    await db.query('UPDATE tbl_share_links SET click_count = click_count + 1 WHERE id = ?', [share.id]);

    // 2. Check expiry limits
    if (share.expires_at && new Date(share.expires_at) < new Date()) {
      return res.render('share/index', { layout: false, error: 'Link ini telah kadaluarsa.' });
    }

    // 3. Check download limit
    if (share.download_limit && share.download_count >= share.download_limit) {
      return res.render('share/index', { layout: false, error: 'Batas download link ini telah habis.' });
    }

    // 4. Fetch File details
    const fileRows = await db.query('SELECT * FROM tbl_files WHERE id = ? AND is_deleted = 0 LIMIT 1', [share.file_id]);
    if (fileRows.length === 0) {
      return res.render('share/index', { layout: false, error: 'File sumber telah dihapus.' });
    }
    const file = fileRows[0];

    // 5. Check password protection
    let requirePassword = false;
    if (share.access_type === 'password') {
      const sessionVerified = req.session.verifiedShares && req.session.verifiedShares[token];
      if (!sessionVerified) {
        requirePassword = true;
      }
    }

    res.render('share/index', {
      layout: false,
      token,
      file,
      requirePassword,
      csrfToken,
      sizeStr: fileHelper.formatBytes(file.size),
      iconClass: fileHelper.getFileIcon(file.mime_type),
      uploadedAt: new Date(file.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })
    });
  } catch (err) {
    console.error('Public share render error:', err.message);
    res.status(500).render('error', { layout: false, message: 'Gagal memuat link download.' });
  }
}

/**
 * Handle password verification for shared files
 */
async function verifySharePassword(req, res) {
  const { token } = req.params;
  const { password } = req.body;

  try {
    const shares = await db.query('SELECT password_hash FROM tbl_share_links WHERE share_token = ? LIMIT 1', [token]);
    if (shares.length === 0) {
      return res.redirect(`/shares/view/${token}`);
    }

    const match = await bcrypt.compare(password, shares[0].password_hash);
    if (match) {
      req.session.verifiedShares = req.session.verifiedShares || {};
      req.session.verifiedShares[token] = true;
    }

    res.redirect(`/shares/view/${token}`);
  } catch (err) {
    res.status(500).send('Verification Error.');
  }
}

/**
 * Handle public file download
 */
async function downloadSharedFile(req, res) {
  const { token } = req.params;
  const ipAddress = req.ip;

  try {
    // 1. Fetch share link
    const shares = await db.query('SELECT * FROM tbl_share_links WHERE share_token = ? LIMIT 1', [token]);
    if (shares.length === 0) {
      return res.status(404).send('Invalid Link.');
    }
    const share = shares[0];

    // Check expiry
    if (share.expires_at && new Date(share.expires_at) < new Date()) {
      return res.status(403).send('Expired Link.');
    }

    // Check limits
    if (share.download_limit && share.download_count >= share.download_limit) {
      return res.status(403).send('Download Limit Reached.');
    }

    // Check password if applicable
    if (share.access_type === 'password') {
      const sessionVerified = req.session.verifiedShares && req.session.verifiedShares[token];
      if (!sessionVerified) {
        return res.status(403).send('Unauthorized: Password check failed.');
      }
    }

    // 2. Fetch File
    const fileRows = await db.query('SELECT * FROM tbl_files WHERE id = ? AND is_deleted = 0 LIMIT 1', [share.file_id]);
    if (fileRows.length === 0) {
      return res.status(404).send('Source File Deleted.');
    }
    const file = fileRows[0];

    // 3. Resolve path & Stream
    const filePath = await storageService.getFilePath(file.workspace_id, file.physical_name);

    // 4. Increment download counter
    await db.query('UPDATE tbl_share_links SET download_count = download_count + 1 WHERE id = ?', [share.id]);

    // 5. Log audit
    await auditHelper.logActivity(share.created_by, file.workspace_id, 'DownloadShared', `Shared file downloaded: "${file.original_name}" via link`, ipAddress);

    res.download(filePath, file.original_name);
  } catch (err) {
    console.error('Shared download error:', err.message);
    res.status(500).send('Internal Server Error.');
  }
}

/**
 * Revoke/delete a shared link
 */
async function revokeShareLink(req, res) {
  const { id } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const linkId = parseInt(id);
    await db.query('DELETE FROM tbl_share_links WHERE id = ? AND workspace_id = ? AND created_by = ?', [linkId, workspaceId, userId]);
    
    await auditHelper.logActivity(userId, workspaceId, 'RevokeShareLink', `Shared link ID ${linkId} revoked`, ipAddress);

    res.redirect('/shares');
  } catch (err) {
    console.error('Revoke share link error:', err.message);
    res.status(500).render('error', { message: 'Gagal membatalkan link berbagi.' });
  }
}

async function previewSharedFile(req, res) {
  const { token } = req.params;
  try {
    // 1. Fetch share link
    const shares = await db.query('SELECT * FROM tbl_share_links WHERE share_token = ? LIMIT 1', [token]);
    if (shares.length === 0) {
      return res.status(404).send('Invalid Link.');
    }
    const share = shares[0];

    // Check expiry
    if (share.expires_at && new Date(share.expires_at) < new Date()) {
      return res.status(403).send('Expired Link.');
    }

    // Check limits
    if (share.download_limit && share.download_count >= share.download_limit) {
      return res.status(403).send('Download Limit Reached.');
    }

    // Check password if applicable
    if (share.access_type === 'password') {
      const sessionVerified = req.session.verifiedShares && req.session.verifiedShares[token];
      if (!sessionVerified) {
        return res.status(403).send('Unauthorized: Password check failed.');
      }
    }

    // 2. Fetch File
    const fileRows = await db.query('SELECT * FROM tbl_files WHERE id = ? AND is_deleted = 0 LIMIT 1', [share.file_id]);
    if (fileRows.length === 0) {
      return res.status(404).send('Source File Deleted.');
    }
    const file = fileRows[0];

    // 3. Resolve path & Stream
    const filePath = await storageService.getFilePath(file.workspace_id, file.physical_name);

    // 4. Send inline preview headers
    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('Content-Disposition', 'inline; filename="' + encodeURIComponent(file.original_name) + '"');
    
    res.sendFile(filePath);
  } catch (err) {
    console.error('Shared preview error:', err.message);
    res.status(500).send('Internal Server Error.');
  }
}

module.exports = {
  index,
  createShareLink,
  renderPublicShare,
  verifySharePassword,
  downloadSharedFile,
  revokeShareLink,
  previewSharedFile
};
