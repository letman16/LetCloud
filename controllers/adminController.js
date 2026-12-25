const db = require('../config/db');
const fileHelper = require('../helpers/fileHelper');
const storageService = require('../services/storageService');
const auditHelper = require('../helpers/auditHelper');

/**
 * Super Admin Stats Dashboard
 */
async function index(req, res) {
  try {
    // 1. Gather core system metrics
    const userCount = await db.query('SELECT COUNT(*) as count FROM tbl_users');
    const wsCount = await db.query('SELECT COUNT(*) as count FROM tbl_workspaces');
    const storageSum = await db.query('SELECT SUM(storage_used) as total FROM tbl_workspaces');
    const revenueSum = await db.query('SELECT SUM(amount) as total FROM tbl_transactions WHERE status = "success"');

    const stats = {
      totalUsers: userCount[0].count || 0,
      totalWorkspaces: wsCount[0].count || 0,
      storageUsedStr: fileHelper.formatBytes(storageSum[0].total || 0),
      totalRevenue: revenueSum[0].total || 0.00
    };

    // 2. Fetch recent 5 user signups
    const recentUsers = await db.query(
      `SELECT id, full_name, email, created_at FROM tbl_users 
       ORDER BY created_at DESC LIMIT 5`
    );
    const formattedUsers = recentUsers.map(u => ({
      ...u,
      created_at: new Date(u.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
    }));

    // 3. Fetch recent 5 transactions
    const recentTransactions = await db.query(
      `SELECT transaction_no, amount, status, created_at FROM tbl_transactions 
       ORDER BY created_at DESC LIMIT 5`
    );
    const formattedTxs = recentTransactions.map(tx => ({
      ...tx,
      created_at: new Date(tx.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    }));

    res.render('admin/index', {
      layout: 'layouts/admin',
      activePage: 'admin-dashboard',
      headerTitle: 'Statistik LetCloud',
      stats,
      recentUsers: formattedUsers,
      recentTransactions: formattedTxs,
      user: req.session.user
    });
  } catch (err) {
    console.error('Admin index error:', err.message);
    res.status(500).render('error', { message: 'Gagal memuat admin dashboard.' });
  }
}

/**
 * Manage Users lists
 */
async function listUsers(req, res) {
  try {
    const users = await db.query('SELECT id, full_name, email, role, created_at FROM tbl_users ORDER BY created_at DESC');
    const formattedUsers = await Promise.all(users.map(async (u) => {
      let ownerInfo = null;
      if (u.role === 'member') {
        const owners = await db.query(
          `SELECT u_owner.full_name, u_owner.email 
           FROM tbl_workspace_members wm
           JOIN tbl_workspaces w ON wm.workspace_id = w.id
           JOIN tbl_users u_owner ON w.owner_id = u_owner.id
           WHERE wm.user_id = ? AND wm.status = "active" LIMIT 1`,
          [u.id]
        );
        if (owners.length > 0) {
          ownerInfo = {
            name: owners[0].full_name,
            email: owners[0].email
          };
        }
      }

      return {
        ...u,
        created_at: new Date(u.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }),
        ownerInfo
      };
    }));

    res.render('admin/users', {
      layout: 'layouts/admin',
      activePage: 'admin-users',
      headerTitle: 'Kelola Pengguna',
      usersList: formattedUsers,
      user: req.session.user
    });
  } catch (err) {
    res.status(500).render('error', { message: 'Gagal memuat daftar pengguna.' });
  }
}

/**
 * Update User Role
 */
async function updateUserRole(req, res) {
  const { userId, role } = req.body;
  const adminId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const uid = parseInt(userId);

    await db.query('UPDATE tbl_users SET role = ? WHERE id = ?', [role, uid]);
    await auditHelper.logActivity(adminId, null, 'UpdateRole', `Updated role of user ID ${uid} to ${role}`, ipAddress);

    req.flash('success', 'Role pengguna berhasil diperbarui.');
    res.redirect('/admin/users');
  } catch (err) {
    console.error('Update role error:', err.message);
    req.flash('error', 'Gagal memperbarui role pengguna.');
    res.redirect('/admin/users');
  }
}

/**
 * Delete User Account permanently (Releasing storage assets on disk first)
 */
async function deleteUser(req, res) {
  const { userId } = req.body;
  const adminId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const uid = parseInt(userId);

    // 1. Fetch all workspaces owned by user
    const workspaces = await db.query('SELECT id FROM tbl_workspaces WHERE owner_id = ?', [uid]);
    
    for (const ws of workspaces) {
      // Find all files and delete physically from disk
      const files = await db.query('SELECT physical_name FROM tbl_files WHERE workspace_id = ?', [ws.id]);
      for (const f of files) {
        await storageService.deleteFile(ws.id, f.physical_name);
      }
      
      // Delete memberships
      await db.query('DELETE FROM tbl_workspace_members WHERE workspace_id = ?', [ws.id]);
      // Delete workspace folder/file metadata
      await db.query('DELETE FROM tbl_files WHERE workspace_id = ?', [ws.id]);
      await db.query('DELETE FROM tbl_folders WHERE workspace_id = ?', [ws.id]);
      await db.query('DELETE FROM tbl_workspaces WHERE id = ?', [ws.id]);
    }

    // 2. Delete user row
    await db.query('DELETE FROM tbl_users WHERE id = ?', [uid]);

    await auditHelper.logActivity(adminId, null, 'DeleteUser', `Deleted user account ID ${uid}`, ipAddress);
    req.flash('success', 'Pengguna dan datanya berhasil dihapus dari server.');
    res.redirect('/admin/users');
  } catch (err) {
    console.error('Delete user error:', err.message);
    req.flash('error', 'Gagal menghapus pengguna.');
    res.redirect('/admin/users');
  }
}

/**
 * Manage workspaces listing
 */
async function listWorkspaces(req, res) {
  try {
    const workspaces = await db.query(
      `SELECT w.id, w.owner_id, w.name, w.type, w.storage_used, w.storage_capacity, w.status, w.plan_id, u.email as owner_email, p.name as plan_name 
       FROM tbl_workspaces w
       JOIN tbl_users u ON w.owner_id = u.id
       JOIN tbl_subscription_plans p ON w.plan_id = p.id
       ORDER BY w.created_at DESC`
    );

    const formattedWs = await Promise.all(workspaces.map(async (ws) => {
      const pct = Math.round((Number(ws.storage_used) / Number(ws.storage_capacity)) * 100);
      
      const familyMemberships = await db.query(
        `SELECT w.name as family_ws_name, p.name as plan_name 
         FROM tbl_workspace_members wm
         JOIN tbl_workspaces w ON wm.workspace_id = w.id
         JOIN tbl_subscription_plans p ON w.plan_id = p.id
         WHERE wm.user_id = ? AND wm.status = "active" AND w.owner_id != ? LIMIT 1`,
        [ws.owner_id, ws.owner_id]
      );
      
      const familyInfo = familyMemberships.length > 0 ? {
        workspaceName: familyMemberships[0].family_ws_name,
        planName: familyMemberships[0].plan_name
      } : null;

      return {
        ...ws,
        usedStr: fileHelper.formatBytes(ws.storage_used),
        capacityStr: fileHelper.formatBytes(ws.storage_capacity),
        percentage: isNaN(pct) ? 0 : Math.min(100, pct),
        familyInfo
      };
    }));

    const allPlans = await db.query('SELECT id, name FROM tbl_subscription_plans WHERE is_active = 1 ORDER BY price ASC');

    res.render('admin/workspaces', {
      layout: 'layouts/admin',
      activePage: 'admin-workspaces',
      headerTitle: 'Kelola Workspace',
      workspacesList: formattedWs,
      allPlans,
      user: req.session.user
    });
  } catch (err) {
    res.status(500).render('error', { message: 'Gagal memuat daftar workspace.' });
  }
}

/**
 * Update Workspace Status (Active / Suspended)
 */
async function updateWorkspaceStatus(req, res) {
  const { workspaceId, status } = req.body;
  const adminId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const wsId = parseInt(workspaceId);
    await db.query('UPDATE tbl_workspaces SET status = ? WHERE id = ?', [status, wsId]);
    await auditHelper.logActivity(adminId, wsId, 'UpdateWorkspaceStatus', `Workspace status set to ${status}`, ipAddress);

    req.flash('success', 'Status workspace berhasil diperbarui.');
    res.redirect('/admin/workspaces');
  } catch (err) {
    req.flash('error', 'Gagal memperbarui status workspace.');
    res.redirect('/admin/workspaces');
  }
}

/**
 * Render Server Settings page
 */
async function renderSettings(req, res) {
  try {
    const rows = await db.query('SELECT key_name, value_data FROM tbl_system_settings');
    const settings = {};
    rows.forEach(row => {
      settings[row.key_name] = row.value_data;
    });

    res.render('admin/settings', {
      layout: 'layouts/admin',
      activePage: 'admin-settings',
      headerTitle: 'Pengaturan Server',
      settings,
      user: req.session.user,
      success_msg: req.query.success,
      error_msg: req.query.error
    });
  } catch (err) {
    res.status(500).render('error', { message: 'Gagal memuat pengaturan server.' });
  }
}

/**
 * Update storage root path configuration
 */
async function updateStorageSettings(req, res) {
  const { storage_path } = req.body;
  const adminId = req.session.user.id;

  try {
    const normalizedPath = storage_path.replace(/\\/g, '/');
    await db.query('UPDATE tbl_system_settings SET value_data = ? WHERE key_name = "storage_root_path"', [normalizedPath]);
    
    const fs = require('fs');
    if (!fs.existsSync(normalizedPath)) {
      fs.mkdirSync(normalizedPath, { recursive: true });
    }

    await auditHelper.logActivity(adminId, null, 'UpdateStoragePath', `Storage path updated to: ${normalizedPath}`, req.ip);
    req.flash('success', 'Lokasi root storage berhasil disimpan.');
    res.redirect('/admin/settings');
  } catch (err) {
    req.flash('error', 'Gagal merubah root storage: ' + err.message);
    res.redirect('/admin/settings');
  }
}

/**
 * Update Duitku configuration settings
 */
async function updatePaymentSettings(req, res) {
  const { api_key, secret_key, callback_secret, sandbox_mode, base_url, callback_url } = req.body;
  const adminId = req.session.user.id;

  try {
    const sandbox = sandbox_mode === '1' ? '1' : '0';

    await db.query('UPDATE tbl_system_settings SET value_data = ? WHERE key_name = "letpay_api_key"', [api_key]);
    await db.query('UPDATE tbl_system_settings SET value_data = ? WHERE key_name = "letpay_secret_key"', [secret_key]);
    await db.query('UPDATE tbl_system_settings SET value_data = ? WHERE key_name = "letpay_callback_secret"', [callback_secret]);
    await db.query('UPDATE tbl_system_settings SET value_data = ? WHERE key_name = "letpay_sandbox_mode"', [sandbox]);
    await db.query('UPDATE tbl_system_settings SET value_data = ? WHERE key_name = "letpay_base_url"', [base_url]);
    await db.query('UPDATE tbl_system_settings SET value_data = ? WHERE key_name = "letpay_callback_url"', [callback_url]);

    await auditHelper.logActivity(adminId, null, 'UpdatePaymentSettings', 'LetPay config details updated', req.ip);
    req.flash('success', 'Kredensial payment gateway LetPay berhasil disimpan.');
    res.redirect('/admin/settings');
  } catch (err) {
    req.flash('error', 'Gagal menyimpan kredensial payment LetPay.');
    res.redirect('/admin/settings');
  }
}

/**
 * Toggle maintenance mode
 */
async function toggleMaintenanceMode(req, res) {
  const { maintenance } = req.body;
  const adminId = req.session.user.id;
  const mode = maintenance === '1' ? '1' : '0';

  try {
    await db.query('UPDATE tbl_system_settings SET value_data = ? WHERE key_name = "maintenance_mode"', [mode]);
    await auditHelper.logActivity(adminId, null, 'ToggleMaintenanceMode', `Maintenance mode changed to ${mode}`, req.ip);
    
    req.flash('success', `Maintenance mode ${mode === '1' ? 'diaktifkan' : 'dinonaktifkan'}.`);
    res.redirect('/admin/settings');
  } catch (err) {
    req.flash('error', 'Gagal merubah mode pemeliharaan.');
    res.redirect('/admin/settings');
  }
}

/**
 * Audit log viewer
 */
async function listLogs(req, res) {
  try {
    const logs = await db.query(
      `SELECT al.*, 
              CASE WHEN al.user_type = 'admin' THEN adm.full_name ELSE u.full_name END as user_name, 
              CASE WHEN al.user_type = 'admin' THEN adm.email ELSE u.email END as user_email 
       FROM tbl_activity_logs al
       LEFT JOIN tbl_users u ON al.user_id = u.id AND al.user_type = 'user'
       LEFT JOIN tbl_admin adm ON al.user_id = adm.id AND al.user_type = 'admin'
       ORDER BY al.created_at DESC LIMIT 200`
    );

    const formattedLogs = logs.map(log => ({
      ...log,
      created_at: new Date(log.created_at).toLocaleString('id-ID')
    }));

    res.render('admin/logs', {
      layout: 'layouts/admin',
      activePage: 'admin-logs',
      headerTitle: 'Log Aktivitas Sistem',
      logsList: formattedLogs,
      user: req.session.user
    });
  } catch (err) {
    res.status(500).render('error', { message: 'Gagal memuat log audit.' });
  }
}

async function listPlans(req, res) {
  try {
    const plans = await db.query('SELECT * FROM tbl_subscription_plans ORDER BY price ASC');
    res.render('admin/plans', {
      layout: 'layouts/admin',
      activePage: 'admin-plans',
      headerTitle: 'Paket Langganan',
      plans,
      user: req.session.user,
      success_msg: req.query.success,
      error_msg: req.query.error
    });
  } catch (err) {
    res.status(500).render('error', { message: 'Gagal memuat paket langganan.' });
  }
}

async function createPlan(req, res) {
  const { name, slug, storage_gb, max_members, price, features, is_active } = req.body;
  const adminId = req.session.user.id;
  try {
    const storageBytes = BigInt(storage_gb) * 1024n * 1024n * 1024n;
    const activeVal = is_active === '1' ? 1 : 0;
    const featuresArray = features.split('\n').map(f => f.trim()).filter(f => f.length > 0);
    
    await db.query(
      'INSERT INTO tbl_subscription_plans (name, slug, storage_capacity, max_members, price, features, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [name, slug, storageBytes, max_members, price, JSON.stringify(featuresArray), activeVal]
    );
    await auditHelper.logActivity(adminId, null, 'CreatePlan', `Created subscription plan: ${name}`, req.ip);
    req.flash('success', 'Paket langganan berhasil ditambahkan.');
    res.redirect('/admin/plans');
  } catch (err) {
    req.flash('error', 'Gagal menambahkan paket: ' + err.message);
    res.redirect('/admin/plans');
  }
}

async function updatePlan(req, res) {
  const { id, name, slug, storage_gb, max_members, price, features, is_active } = req.body;
  const adminId = req.session.user.id;
  try {
    const storageBytes = BigInt(storage_gb) * 1024n * 1024n * 1024n;
    const activeVal = is_active === '1' ? 1 : 0;
    const featuresArray = features.split('\n').map(f => f.trim()).filter(f => f.length > 0);
    
    await db.query(
      'UPDATE tbl_subscription_plans SET name = ?, slug = ?, storage_capacity = ?, max_members = ?, price = ?, features = ?, is_active = ? WHERE id = ?',
      [name, slug, storageBytes, max_members, price, JSON.stringify(featuresArray), activeVal, parseInt(id)]
    );
    await auditHelper.logActivity(adminId, null, 'UpdatePlan', `Updated subscription plan ID ${id}`, req.ip);
    req.flash('success', 'Paket langganan berhasil diperbarui.');
    res.redirect('/admin/plans');
  } catch (err) {
    req.flash('error', 'Gagal memperbarui paket: ' + err.message);
    res.redirect('/admin/plans');
  }
}

async function deletePlan(req, res) {
  const { id } = req.body;
  const adminId = req.session.user.id;
  try {
    await db.query('DELETE FROM tbl_subscription_plans WHERE id = ?', [parseInt(id)]);
    await auditHelper.logActivity(adminId, null, 'DeletePlan', `Deleted subscription plan ID ${id}`, req.ip);
    req.flash('success', 'Paket langganan berhasil dihapus.');
    res.redirect('/admin/plans');
  } catch (err) {
    req.flash('error', 'Gagal menghapus paket: ' + err.message);
    res.redirect('/admin/plans');
  }
}

async function listTransactions(req, res) {
  try {
    const transactions = await db.query(
      `SELECT tx.*, u.email as user_email, w.name as workspace_name, p.name as plan_name 
       FROM tbl_transactions tx
       JOIN tbl_users u ON tx.user_id = u.id
       JOIN tbl_workspaces w ON tx.workspace_id = w.id
       JOIN tbl_subscription_plans p ON tx.plan_id = p.id
       ORDER BY tx.created_at DESC`
    );
    const formattedTxs = transactions.map(tx => ({
      ...tx,
      created_at: new Date(tx.created_at).toLocaleString('id-ID')
    }));
    res.render('admin/transactions', {
      layout: 'layouts/admin',
      activePage: 'admin-transactions',
      headerTitle: 'Transaksi Langganan',
      transactions: formattedTxs,
      user: req.session.user,
      success_msg: req.query.success,
      error_msg: req.query.error
    });
  } catch (err) {
    console.error('List transactions error:', err.message);
    res.status(500).render('error', { message: 'Gagal memuat transaksi.' });
  }
}

async function updateTransactionStatus(req, res) {
  const { transactionNo, amount, status } = req.body;
  const adminId = req.session.user.id;
  try {
    const md5 = require('md5');
    const paymentConfig = require('../config/payment');
    const paymentController = require('./paymentController');
    const config = await paymentConfig.getDuitkuConfig();
    const signature = md5(config.merchantCode + String(Math.round(amount)) + transactionNo + config.apiKey);

    const payload = {
      merchantCode: config.merchantCode,
      amount: String(Math.round(amount)),
      merchantOrderId: transactionNo,
      signature: signature,
      resultCode: status === 'success' ? '00' : '01',
      reference: 'REF-ADMIN-' + Date.now(),
      paymentMethod: 'QRIS'
    };

    const success = await paymentController.processCallbackLogic(payload);
    if (success) {
      await auditHelper.logActivity(adminId, null, 'ApproveTransaction', `Admin simulated callback approve for tx: ${transactionNo}`, req.ip);
      req.flash('success', `Simulasi callback status ${status.toUpperCase()} untuk transaksi ${transactionNo} sukses.`);
    res.redirect('/admin/transactions');
    } else {
      req.flash('error', 'Simulasi callback gagal diproses oleh engine.');
    res.redirect('/admin/transactions');
    }
  } catch (err) {
    console.error('Admin transaction simulation error:', err.message);
    req.flash('error', 'Error simulasi: ' + err.message);
    res.redirect('/admin/transactions');
  }
}

/**
 * Add a new user (Admin action)
 */
async function createUser(req, res) {
  const { fullName, email, password, role } = req.body;
  const adminId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const bcrypt = require('bcrypt');
    
    // Check if email already exists
    const existing = await db.query('SELECT id FROM tbl_users WHERE email = ? LIMIT 1', [email]);
    if (existing.length > 0) {
      throw new Error('Email sudah terdaftar.');
    }

    if (password.length < 6) {
      throw new Error('Password minimal 6 karakter.');
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    // Insert user and create their default workspace in a transaction
    await db.transaction(async (conn) => {
      // 1. Insert user
      const [userResult] = await conn.execute(
        'INSERT INTO tbl_users (full_name, email, password, role) VALUES (?, ?, ?, ?)',
        [fullName, email, hashedPassword, role]
      );
      const newUserId = userResult.insertId;

      // 2. Fetch default free plan
      const [planRows] = await conn.execute('SELECT * FROM tbl_subscription_plans WHERE slug = "free" LIMIT 1');
      if (planRows.length === 0) {
        throw new Error('Paket Free dasar tidak ditemukan di database.');
      }
      const freePlan = planRows[0];

      // 3. Create personal workspace for the user
      await conn.execute(
        'INSERT INTO tbl_workspaces (owner_id, name, type, plan_id, storage_capacity) VALUES (?, ?, "personal", ?, ?)',
        [newUserId, `Personal Workspace - ${fullName}`, freePlan.id, freePlan.storage_capacity]
      );
    });

    await auditHelper.logActivity(adminId, null, 'CreateUser', `Admin created new user account: ${email} (${role})`, ipAddress);

    req.flash('success', 'Pengguna baru berhasil ditambahkan beserta personal workspace miliknya.');
    res.redirect('/admin/users');
  } catch (err) {
    console.error('Create user error:', err.message);
    req.flash('error', 'Gagal menambahkan pengguna: ' + err.message);
    res.redirect('/admin/users');
  }
}

/**
 * Update Workspace Plan manually (Admin action)
 */
async function updateWorkspacePlan(req, res) {
  const { workspaceId, planId } = req.body;
  const adminId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const wsId = parseInt(workspaceId);
    const pid = parseInt(planId);

    // Fetch new plan details
    const plans = await db.query('SELECT * FROM tbl_subscription_plans WHERE id = ? LIMIT 1', [pid]);
    if (plans.length === 0) {
      throw new Error('Paket tidak valid.');
    }
    const plan = plans[0];

    // Determine type (family/personal) based on plan slug
    const workspaceType = plan.slug === 'family' ? 'family' : 'personal';

    // Update workspace settings
    await db.query(
      'UPDATE tbl_workspaces SET plan_id = ?, type = ?, storage_capacity = ? WHERE id = ?',
      [plan.id, workspaceType, plan.storage_capacity, wsId]
    );

    await auditHelper.logActivity(adminId, wsId, 'ManualPlanUpgrade', `Manually changed plan of workspace ${wsId} to ${plan.name}`, ipAddress);

    req.flash('success', `Paket workspace berhasil diubah ke ${plan.name} secara manual.`);
    res.redirect('/admin/workspaces');
  } catch (err) {
    console.error('Update workspace plan error:', err.message);
    req.flash('error', 'Gagal merubah paket workspace: ' + err.message);
    res.redirect('/admin/workspaces');
  }
}

async function updateUser(req, res) {
  const { userId, fullName, email, password } = req.body;
  const adminId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const uid = parseInt(userId);
    
    // Verify if email is already taken by another user
    const existing = await db.query('SELECT id FROM tbl_users WHERE email = ? AND id != ? LIMIT 1', [email, uid]);
    if (existing.length > 0) {
      throw new Error('Email sudah terdaftar pada pengguna lain.');
    }

    if (password && password.trim().length > 0) {
      const bcrypt = require('bcrypt');
      const hashedPassword = await bcrypt.hash(password, 10);
      await db.query(
        'UPDATE tbl_users SET full_name = ?, email = ?, password = ? WHERE id = ?',
        [fullName, email, hashedPassword, uid]
      );
    } else {
      await db.query(
        'UPDATE tbl_users SET full_name = ?, email = ? WHERE id = ?',
        [fullName, email, uid]
      );
    }

    // Log activity
    await auditHelper.logActivity(adminId, null, 'UpdateUser', `Updated user ID ${uid} details (${email})`, ipAddress);

    req.flash('success', 'Detail pengguna berhasil diperbarui.');
    res.redirect('/admin/users');
  } catch (err) {
    console.error('Update user error:', err.message);
    req.flash('error', 'Gagal memperbarui pengguna: ' + err.message);
    res.redirect('/admin/users');
  }
}

module.exports = {
  index,
  listUsers,
  createUser,
  updateUser,
  updateUserRole,
  deleteUser,
  listWorkspaces,
  updateWorkspaceStatus,
  updateWorkspacePlan,
  renderSettings,
  updateStorageSettings,
  updatePaymentSettings,
  toggleMaintenanceMode,
  listLogs,
  listPlans,
  createPlan,
  updatePlan,
  deletePlan,
  listTransactions,
  updateTransactionStatus
};
