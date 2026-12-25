const db = require('../config/db');
const workspaceService = require('../services/workspaceService');
const paymentService = require('../services/paymentService');
const auditHelper = require('../helpers/auditHelper');
const dashboardController = require('./dashboardController');

/**
 * Render subscription & family manager
 */
async function index(req, res) {
  try {
    await dashboardController.loadCommonDashboardData(req, res);
    const userId = req.session.user.id;
    const activeWorkspace = res.locals.activeWorkspace;

    // 1. Check ownership
    let isOwner = false;
    let ownerInfo = null;
    let members = [];
    
    if (activeWorkspace.id) {
      const ownerRows = await db.query('SELECT owner_id FROM tbl_workspaces WHERE id = ? LIMIT 1', [activeWorkspace.id]);
      if (ownerRows.length > 0) {
        isOwner = ownerRows[0].owner_id === userId;
        
        // Fetch owner details
        const oDetails = await db.query('SELECT full_name, email FROM tbl_users WHERE id = ? LIMIT 1', [ownerRows[0].owner_id]);
        if (oDetails.length > 0) {
          ownerInfo = oDetails[0];
        }
      }

      // 2. If family workspace, fetch members list
      if (activeWorkspace.type === 'family') {
        members = await db.query(
          `SELECT wm.id as member_id, wm.status, u.full_name, u.email 
           FROM tbl_workspace_members wm
           JOIN tbl_users u ON wm.user_id = u.id
           WHERE wm.workspace_id = ?`,
          [activeWorkspace.id]
        );
      }
    }

    // 3. Fetch pending invitations received by user
    const pendingInvitations = await db.query(
      `SELECT wm.id as invite_id, w.name as workspace_name, u.full_name as owner_name 
       FROM tbl_workspace_members wm 
       JOIN tbl_workspaces w ON wm.workspace_id = w.id 
       JOIN tbl_users u ON w.owner_id = u.id 
       WHERE wm.user_id = ? AND wm.status = "pending"`,
      [userId]
    );

    // 4. Fetch all available plans
    const plans = await db.query('SELECT * FROM tbl_subscription_plans WHERE is_active = 1 ORDER BY price ASC');

    // 5. Fetch subscription transaction history
    const transactions = await db.query(
      `SELECT tx.*, p.name as plan_name 
       FROM tbl_transactions tx
       JOIN tbl_subscription_plans p ON tx.plan_id = p.id
       WHERE tx.workspace_id = ?
       ORDER BY tx.created_at DESC`,
      [activeWorkspace.id]
    );

    res.render('subscription/index', {
      activePage: 'subscription',
      isOwner,
      ownerInfo,
      members,
      pendingInvitations,
      plans,
      transactions,
      checkoutPlanId: req.query.checkoutPlanId || null,
      title: 'Langganan & Keluarga',
      success_msg: req.query.success,
      error_msg: req.query.error
    });
  } catch (err) {
    console.error('Subscription render error:', err.message);
    res.status(500).render('error', { message: 'Gagal memuat halaman langganan.' });
  }
}

/**
 * Send an invitation to a family member
 */
async function inviteFamilyMember(req, res) {
  const { email } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    await workspaceService.inviteMember(workspaceId, email, userId);
    await auditHelper.logActivity(userId, workspaceId, 'InviteMember', `Invited member: ${email}`, ipAddress);
    
    req.flash('success', 'Undangan keluarga berhasil dikirim.');
    res.redirect('/subscription');
  } catch (err) {
    console.error('Invite member error:', err.message);
    req.flash('error', err.message);
    res.redirect('/subscription');
  }
}

/**
 * Remove a family member from workspace
 */
async function removeFamilyMember(req, res) {
  const { memberId } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const memId = parseInt(memberId);
    
    // Check if user is owner of workspace
    const ws = await db.query('SELECT owner_id FROM tbl_workspaces WHERE id = ? LIMIT 1', [workspaceId]);
    if (ws.length === 0 || ws[0].owner_id !== userId) {
      throw new Error('Hanya pemilik workspace yang dapat menghapus anggota.');
    }

    // Fetch member details
    const memberRows = await db.query('SELECT user_id FROM tbl_workspace_members WHERE id = ? LIMIT 1', [memId]);
    if (memberRows.length > 0) {
      const removedUserId = memberRows[0].user_id;
      
      // Delete membership
      await db.query('DELETE FROM tbl_workspace_members WHERE id = ? AND workspace_id = ?', [memId, workspaceId]);
      
      // Notify removed member
      await db.query(
        'INSERT INTO tbl_notifications (user_id, title, message) VALUES (?, "Dikeluarkan dari Workspace", "Anda telah dikeluarkan dari family workspace oleh pemilik.")',
        [removedUserId]
      );
      
      await auditHelper.logActivity(userId, workspaceId, 'RemoveMember', `Removed workspace member user ID ${removedUserId}`, ipAddress);
    }

    req.flash('success', 'Anggota berhasil dikeluarkan.');
    res.redirect('/subscription');
  } catch (err) {
    console.error('Remove member error:', err.message);
    req.flash('error', err.message);
    res.redirect('/subscription');
  }
}

/**
 * Respond to pending family workspace invitation
 */
async function respondInvitation(req, res) {
  const { inviteId, action } = req.body;
  const userId = req.session.user.id;
  const ipAddress = req.ip;

  try {
    const invId = parseInt(inviteId);
    
    // Verify invitation belongs to user
    const invites = await db.query('SELECT workspace_id, status FROM tbl_workspace_members WHERE id = ? AND user_id = ? LIMIT 1', [invId, userId]);
    if (invites.length === 0) {
      throw new Error('Undangan tidak ditemukan.');
    }

    const { workspace_id } = invites[0];

    if (action === 'accept') {
      // Update invitation status
      await db.query('UPDATE tbl_workspace_members SET status = "active", joined_at = NOW() WHERE id = ?', [invId]);
      
      // Set this workspace as active in session
      req.session.workspaceId = workspace_id;

      // Notify workspace owner
      const ws = await db.query('SELECT owner_id, name FROM tbl_workspaces WHERE id = ? LIMIT 1', [workspace_id]);
      if (ws.length > 0) {
        await db.query(
          'INSERT INTO tbl_notifications (user_id, title, message) VALUES (?, "Undangan Diterima", ?)',
          [ws[0].owner_id, `${req.session.user.fullName} telah menerima undangan dan bergabung ke workspace ${ws[0].name}.`]
        );
      }

      await auditHelper.logActivity(userId, workspace_id, 'AcceptInvite', `Joined family workspace ID ${workspace_id}`, ipAddress);
      req.flash('success', 'Berhasil bergabung ke family workspace.');
    res.redirect('/subscription');
    } else {
      // Decline: delete row
      await db.query('DELETE FROM tbl_workspace_members WHERE id = ?', [invId]);
      await auditHelper.logActivity(userId, null, 'DeclineInvite', `Declined family workspace ID ${workspace_id} invitation`, ipAddress);
      
      req.flash('success', 'Undangan berhasil ditolak.');
    res.redirect('/subscription');
    }
  } catch (err) {
    console.error('Respond invitation error:', err.message);
    req.flash('error', err.message);
    res.redirect('/subscription');
  }
}

/**
 * Create a subscription checkout payment process
 */
async function checkout(req, res) {
  const { planId } = req.body;
  const workspaceId = req.session.workspaceId;
  const userId = req.session.user.id;
  const userEmail = req.session.user.email;
  const ipAddress = req.ip;

  try {
    const pid = parseInt(planId);
    
    // Fetch plan details
    const plans = await db.query('SELECT * FROM tbl_subscription_plans WHERE id = ? AND is_active = 1 LIMIT 1', [pid]);
    if (plans.length === 0) {
      throw new Error('Paket langganan tidak valid.');
    }
    const plan = plans[0];

    // Fetch active workspace and its plan price to prevent downgrade
    const wsDetails = await db.query(
      `SELECT w.id, p.price as current_price 
       FROM tbl_workspaces w
       JOIN tbl_subscription_plans p ON w.plan_id = p.id
       WHERE w.id = ? LIMIT 1`, 
      [workspaceId]
    );
    if (wsDetails.length > 0) {
      const currentPrice = Number(wsDetails[0].current_price);
      if (Number(plan.price) < currentPrice) {
        throw new Error('Anda hanya diperbolehkan untuk melakukan upgrade paket langganan. Downgrade langsung tidak didukung.');
      }
    }

    // Handle Free Plan checkout (Direct Downgrade / Activation)
    if (plan.price == 0) {
      const ws = await db.query('SELECT storage_used FROM tbl_workspaces WHERE id = ? LIMIT 1', [workspaceId]);
      if (ws.length > 0 && BigInt(ws[0].storage_used) > BigInt(plan.storage_capacity)) {
        throw new Error(`Gagal downgrade. Penyimpanan terpakai Anda (${Math.round(Number(ws[0].storage_used) / 1024 / 1024)}MB) melebihi kapasitas Free (${Math.round(Number(plan.storage_capacity) / 1024 / 1024)}MB). Hapus file terlebih dahulu.`);
      }

      // Revert workspace name to Personal Workspace - [User Name]
      const users = await db.query('SELECT full_name FROM tbl_users WHERE id = ? LIMIT 1', [userId]);
      const ownerName = users.length > 0 ? users[0].full_name : 'User';
      const wsName = `Personal Workspace - ${ownerName}`;

      await db.query(
        'UPDATE tbl_workspaces SET plan_id = ?, type = "personal", name = ?, storage_capacity = ? WHERE id = ?',
        [plan.id, wsName, plan.storage_capacity, workspaceId]
      );
      
      await auditHelper.logActivity(userId, workspaceId, 'SubscriptionDowngrade', `Workspace plan changed to Free`, ipAddress);
      req.flash('success', 'Paket penyimpanan berhasil diubah ke Free.');
      return res.redirect('/subscription');
    }

    // Cancel any previous pending transactions for this workspace
    await db.query('UPDATE tbl_transactions SET status = "failed" WHERE workspace_id = ? AND status = "pending"', [workspaceId]);

    // Generate Invoice Transaction Number
    const transactionNo = 'INV-' + Date.now() + '-' + Math.round(Math.random() * 1000);

    // Save pending Transaction row to DB
    await db.query(
      `INSERT INTO tbl_transactions (transaction_no, workspace_id, user_id, plan_id, amount, status) 
       VALUES (?, ?, ?, ?, ?, 'pending')`,
      [transactionNo, workspaceId, userId, plan.id, plan.price]
    );

    await auditHelper.logActivity(userId, workspaceId, 'InvoiceInitiated', `Payment invoice created for: ${plan.name}`, ipAddress);

    // Call payment invoice API Client
    const checkoutUrl = await paymentService.createInvoice(transactionNo, plan.price, plan.name, userEmail);
    
    // Redirect to sandbox/mock payment gateway
    res.redirect(checkoutUrl);
  } catch (err) {
    console.error('Subscription checkout error:', err.message);
    req.flash('error', err.message);
    res.redirect('/subscription');
  }
}

async function payPendingTransaction(req, res) {
  const { transactionNo } = req.params;
  const workspaceId = req.session.workspaceId;
  const userEmail = req.session.user.email;

  try {
    // Fetch transaction details
    const txRows = await db.query(
      `SELECT tx.*, p.name as plan_name 
       FROM tbl_transactions tx
       JOIN tbl_subscription_plans p ON tx.plan_id = p.id
       WHERE tx.transaction_no = ? AND tx.workspace_id = ? AND tx.status = "pending" LIMIT 1`,
      [transactionNo, workspaceId]
    );

    if (txRows.length === 0) {
      throw new Error('Transaksi pending tidak ditemukan atau sudah diproses.');
    }

    const tx = txRows[0];

    // Call payment invoice API Client to regenerate the checkout link
    const checkoutUrl = await paymentService.createInvoice(tx.transaction_no, tx.amount, tx.plan_name, userEmail);

    // Redirect user to the payment link
    res.redirect(checkoutUrl);
  } catch (err) {
    console.error('Pay pending transaction error:', err.message);
    req.flash('error', err.message);
    res.redirect('/subscription');
  }
}

async function showTransactionDetail(req, res) {
  try {
    await dashboardController.loadCommonDashboardData(req, res);
    const { transactionNo } = req.params;
    const workspaceId = req.session.workspaceId;

    // Fetch transaction details
    const txRows = await db.query(
      `SELECT tx.*, p.name as plan_name, p.slug as plan_slug
       FROM tbl_transactions tx
       JOIN tbl_subscription_plans p ON tx.plan_id = p.id
       WHERE tx.transaction_no = ? AND tx.workspace_id = ? LIMIT 1`,
      [transactionNo, workspaceId]
    );

    if (txRows.length === 0) {
      req.flash('error', 'Transaksi tidak ditemukan.');
      return res.redirect('/subscription');
    }

    const transaction = txRows[0];

    res.render('subscription/detail', {
      activePage: 'subscription',
      transaction,
      title: 'Detail Transaksi',
      csrfToken: req.session.csrfToken || ''
    });
  } catch (err) {
    console.error('Show transaction detail error:', err.message);
    res.status(500).render('error', { message: 'Gagal memuat detail transaksi.' });
  }
}

module.exports = {
  index,
  inviteFamilyMember,
  removeFamilyMember,
  respondInvitation,
  checkout,
  payPendingTransaction,
  showTransactionDetail
};
