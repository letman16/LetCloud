const db = require('../config/db');
const fileHelper = require('../helpers/fileHelper');

/**
 * Common helper to populate workspace listings, active workspace info, storage details, and notifications.
 * Attaches these details directly to res.locals for EJS templates.
 */
async function loadCommonDashboardData(req, res) {
  const userId = req.session.user.id;
  const isSuperAdmin = req.session.user.role === 'super_admin';
  let activeWorkspaceId = req.session.workspaceId;

  // 1. If Super Admin, fetch all workspaces directly or simulate
  let workspaces = [];
  if (isSuperAdmin) {
    // Super Admins don't have workspaces, but let's query all workspaces for debug switcher
    workspaces = await db.query(
      `SELECT w.id, w.owner_id, w.name, w.type, p.name as plan_name, p.slug as plan_slug, p.price as plan_price 
       FROM tbl_workspaces w 
       JOIN tbl_subscription_plans p ON w.plan_id = p.id`
    );
  } else {
    // Fetch all workspaces user owns OR belongs to
    const ownedWs = await db.query(
      `SELECT w.id, w.owner_id, w.name, w.type, p.name as plan_name, p.slug as plan_slug, p.price as plan_price 
       FROM tbl_workspaces w 
       JOIN tbl_subscription_plans p ON w.plan_id = p.id 
       WHERE w.owner_id = ?`, 
      [userId]
    );
    
    const memberWs = await db.query(
      `SELECT w.id, w.owner_id, w.name, w.type, p.name as plan_name, p.slug as plan_slug, p.price as plan_price 
       FROM tbl_workspace_members wm
       JOIN tbl_workspaces w ON wm.workspace_id = w.id
       JOIN tbl_subscription_plans p ON w.plan_id = p.id
       WHERE wm.user_id = ? AND wm.status = "active"`,
      [userId]
    );
    workspaces = [...ownedWs, ...memberWs];
  }
  
  const formattedWorkspaces = workspaces.map(ws => ({
    id: ws.id,
    owner_id: ws.owner_id,
    name: ws.name,
    type: ws.type,
    planName: ws.plan_name,
    planSlug: ws.plan_slug,
    planPrice: Number(ws.plan_price || 0)
  }));

  res.locals.workspaces = formattedWorkspaces;

  // 2. Resolve Active Workspace Information
  let activeWorkspace = formattedWorkspaces.find(ws => ws.id === activeWorkspaceId);
  if (!activeWorkspace && formattedWorkspaces.length > 0) {
    activeWorkspace = formattedWorkspaces[0];
    req.session.workspaceId = activeWorkspace.id;
  }

  res.locals.activeWorkspace = activeWorkspace || { id: null, owner_id: null, name: 'Tanpa Workspace', type: 'personal', planName: 'Free', planSlug: 'free', planPrice: 0 };

  // 3. Resolve Storage Info for active workspace
  let storageInfo = { usedBytes: 0, capacityBytes: 0, usedStr: '0 Bytes', capacityStr: '0 Bytes', percentage: 0 };
  if (activeWorkspace && activeWorkspace.id) {
    const wsDetails = await db.query('SELECT storage_capacity, storage_used FROM tbl_workspaces WHERE id = ? LIMIT 1', [activeWorkspace.id]);
    if (wsDetails.length > 0) {
      const used = wsDetails[0].storage_used || 0;
      const capacity = wsDetails[0].storage_capacity || 5368709120;
      
      const pct = Math.round((Number(used) / Number(capacity)) * 100);
      storageInfo = {
        usedBytes: used,
        capacityBytes: capacity,
        usedStr: fileHelper.formatBytes(used),
        capacityStr: fileHelper.formatBytes(capacity),
        percentage: isNaN(pct) ? 0 : Math.min(100, pct)
      };
    }
  }
  res.locals.storageInfo = storageInfo;

  // 4. Fetch User Notifications
  let notifications = [];
  if (!isSuperAdmin) {
    notifications = await db.query(
      'SELECT * FROM tbl_notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 10', 
      [userId]
    );
  }
  res.locals.notifications = notifications;
}

/**
 * Renders the dashboard index page
 */
async function index(req, res) {
  try {
    await loadCommonDashboardData(req, res);
    const activeWorkspaceId = req.session.workspaceId;

    if (!activeWorkspaceId) {
      return res.render('dashboard/index', {
        activePage: 'dashboard',
        stats: { fileCount: 0, folderCount: 0, shareCount: 0, memberCount: 1 },
        recentFiles: [],
        sharedLinks: [],
        title: 'Dashboard'
      });
    }

    const activeWorkspace = res.locals.activeWorkspace;
    const userId = req.session.user.id;
    const userRole = req.session.user.role;
    
    // Check if we need to filter for family workspace member
    const isFamilyMember = activeWorkspace.type === 'family' && activeWorkspace.owner_id !== userId && userRole !== 'super_admin';

    // 1. Gather stats
    let fileCountQuery = 'SELECT COUNT(*) as count FROM tbl_files WHERE workspace_id = ? AND is_deleted = 0';
    let folderCountQuery = 'SELECT COUNT(*) as count FROM tbl_folders WHERE workspace_id = ? AND is_deleted = 0';
    const countParams = [activeWorkspaceId];
    
    if (isFamilyMember) {
      fileCountQuery += ' AND (type = "shared" OR owner_id = ?)';
      folderCountQuery += ' AND (type = "shared" OR owner_id = ?)';
      countParams.push(userId);
    }

    const fileCountRes = await db.query(fileCountQuery, countParams);
    const folderCountRes = await db.query(folderCountQuery, countParams);
    const shareCountRes = await db.query('SELECT COUNT(*) as count FROM tbl_share_links WHERE workspace_id = ?', [activeWorkspaceId]);
    
    // Count family workspace members (including owner)
    let memberCount = 1;
    if (res.locals.activeWorkspace.type === 'family') {
      const memRes = await db.query('SELECT COUNT(*) as count FROM tbl_workspace_members WHERE workspace_id = ? AND status = "active"', [activeWorkspaceId]);
      memberCount = (memRes[0].count || 0) + 1; // +1 for owner
    }

    const stats = {
      fileCount: fileCountRes[0].count || 0,
      folderCount: folderCountRes[0].count || 0,
      shareCount: shareCountRes[0].count || 0,
      memberCount
    };

    // 2. Fetch Recent Files (last 5 uploads)
    let recentFilesQuery = 
      `SELECT id, original_name, size, mime_type, created_at 
       FROM tbl_files 
       WHERE workspace_id = ? AND is_deleted = 0`;
    const recentParams = [activeWorkspaceId];
    
    if (isFamilyMember) {
      recentFilesQuery += ' AND (type = "shared" OR owner_id = ?)';
      recentParams.push(userId);
    }
    
    recentFilesQuery += ' ORDER BY created_at DESC LIMIT 5';
    
    const recentFilesRaw = await db.query(recentFilesQuery, recentParams);
    
    const recentFiles = recentFilesRaw.map(file => ({
      ...file,
      sizeStr: fileHelper.formatBytes(file.size),
      iconClass: fileHelper.getFileIcon(file.mime_type),
      uploadedAt: new Date(file.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
    }));

    // 3. Fetch Active Shared Links
    const sharedLinks = await db.query(
      `SELECT sl.*, f.original_name as item_name 
       FROM tbl_share_links sl 
       LEFT JOIN tbl_files f ON sl.file_id = f.id 
       WHERE sl.workspace_id = ? 
       ORDER BY sl.created_at DESC LIMIT 5`, 
      [activeWorkspaceId]
    );

    res.render('dashboard/index', {
      activePage: 'dashboard',
      stats,
      recentFiles,
      sharedLinks,
      title: 'Dashboard'
    });
  } catch (err) {
    console.error('Dashboard rendering error:', err.message);
    res.status(500).render('error', { layout: false, message: 'Gagal memuat halaman dashboard.' });
  }
}

/**
 * Handle switching active Workspace ID
 */
function switchWorkspace(req, res) {
  const wsId = parseInt(req.params.id);
  if (wsId) {
    req.session.workspaceId = wsId;
  }
  res.redirect(req.headers.referer || '/dashboard');
}

/**
 * Mark notification as read
 */
async function readNotification(req, res) {
  const notifId = parseInt(req.params.id);
  const userId = req.session.user.id;
  try {
    await db.query('UPDATE tbl_notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [notifId, userId]);
  } catch(e){}
  
  res.redirect(req.headers.referer || '/dashboard');
}

/**
 * Mark all notifications as read for active user
 */
async function readAllNotifications(req, res) {
  const userId = req.session.user.id;
  try {
    await db.query('UPDATE tbl_notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [userId]);
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('Read all notifications error:', err.message);
    return res.status(500).json({ error: 'Gagal memproses notifikasi.' });
  }
}

module.exports = {
  loadCommonDashboardData,
  index,
  switchWorkspace,
  readNotification,
  readAllNotifications
};
