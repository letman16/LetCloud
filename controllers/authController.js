const db = require('../config/db');
const authHelper = require('../helpers/authHelper');
const auditHelper = require('../helpers/auditHelper');
const crypto = require('crypto');

/**
 * Renders the login page
 */
function renderLogin(req, res) {
  if (req.query.planId) {
    req.session.selectedPlanId = parseInt(req.query.planId);
  }
  res.render('auth/login', { 
    layout: 'layouts/auth', 
    title: 'Login',
    success_msg: req.query.success,
    error_msg: req.query.error
  });
}

/**
 * Process Login Request
 */
async function processLogin(req, res) {
  const { email, password, remember } = req.body;
  const ipAddress = req.ip;

  try {
    // 1. Check in tbl_admin first (Super Admins)
    const admins = await db.query('SELECT * FROM tbl_admin WHERE email = ? LIMIT 1', [email]);
    if (admins.length > 0) {
      const admin = admins[0];
      const match = await authHelper.comparePassword(password, admin.password);
      if (match) {
        req.session.user = {
          id: admin.id,
          email: admin.email,
          fullName: admin.full_name,
          role: 'super_admin'
        };
        req.session.workspaceId = null; // Super Admin has no personal workspace size constraint

        await auditHelper.logActivity(admin.id, null, 'Login', `Super Admin logged in`, ipAddress, 'admin');
        return res.redirect('/admin');
      }
    }

    // 2. Check in tbl_users (Workspace Owners & Members)
    const users = await db.query('SELECT * FROM tbl_users WHERE email = ? LIMIT 1', [email]);
    if (users.length === 0) {
      return res.render('auth/login', { 
        layout: 'layouts/auth', 
        title: 'Login', 
        error_msg: 'Email atau password salah.' 
      });
    }

    const user = users[0];

    // Validate Password
    const match = await authHelper.comparePassword(password, user.password);
    if (!match) {
      return res.render('auth/login', { 
        layout: 'layouts/auth', 
        title: 'Login', 
        error_msg: 'Email atau password salah.' 
      });
    }

    // Set User Session
    req.session.user = {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      role: user.role // 'workspace_owner' or 'member'
    };

    // Resolve Active Workspace (default to personal, or first found)
    const workspaces = await db.query('SELECT id FROM tbl_workspaces WHERE owner_id = ? AND type = "personal" LIMIT 1', [user.id]);
    if (workspaces.length > 0) {
      req.session.workspaceId = workspaces[0].id;
    } else {
      // Fallback: search member workspace
      const memberWs = await db.query('SELECT workspace_id FROM tbl_workspace_members WHERE user_id = ? AND status = "active" LIMIT 1', [user.id]);
      if (memberWs.length > 0) {
        req.session.workspaceId = memberWs[0].workspace_id;
      }
    }

    // Handle Remember Me Cookie
    if (remember) {
      const token = crypto.randomBytes(32).toString('hex');
      await db.query('UPDATE tbl_users SET remember_token = ? WHERE id = ?', [token, user.id]);
      res.cookie('remember_token', token, { maxAge: 30 * 24 * 60 * 60 * 1000, httpOnly: true }); // 30 days
    }

    // Log Activity
    await auditHelper.logActivity(user.id, req.session.workspaceId, 'Login', `User ${user.email} logged in`, ipAddress);

    if (req.session.selectedPlanId) {
      const planId = req.session.selectedPlanId;
      delete req.session.selectedPlanId;
      return res.redirect(`/subscription?checkoutPlanId=${planId}`);
    }

    res.redirect('/dashboard');
  } catch (err) {
    console.error('Login process error:', err.message);
    res.status(500).render('error', { layout: false, message: 'Masalah koneksi database.' });
  }
}

/**
 * Renders the registration page
 */
function renderRegister(req, res) {
  if (req.query.planId) {
    req.session.selectedPlanId = parseInt(req.query.planId);
  }
  res.render('auth/register', { 
    layout: 'layouts/auth', 
    title: 'Daftar Akun Baru'
  });
}

/**
 * Process Registration Request
 */
async function processRegister(req, res) {
  const { fullName, email, password, confirmPassword } = req.body;
  const ipAddress = req.ip;

  if (password !== confirmPassword) {
    return res.render('auth/register', { 
      layout: 'layouts/auth', 
      title: 'Daftar Akun Baru', 
      error_msg: 'Konfirmasi password tidak cocok.' 
    });
  }

  try {
    // 1. Verify email uniqueness across both tables
    const adminCheck = await db.query('SELECT id FROM tbl_admin WHERE email = ? LIMIT 1', [email]);
    const emailCheck = await db.query('SELECT id FROM tbl_users WHERE email = ? LIMIT 1', [email]);
    
    if (emailCheck.length > 0 || adminCheck.length > 0) {
      return res.render('auth/register', { 
        layout: 'layouts/auth', 
        title: 'Daftar Akun Baru', 
        error_msg: 'Email sudah terdaftar. Gunakan email lain.' 
      });
    }

    // 2. Hash Password
    const hashedPassword = await authHelper.hashPassword(password);

    // 3. Create User & Assign default Personal Workspace on Free Plan (ID 1)
    await db.transaction(async (conn) => {
      // a. Insert User
      const [userResult] = await conn.execute(
        'INSERT INTO tbl_users (email, password, full_name, role) VALUES (?, ?, ?, "workspace_owner")',
        [email, hashedPassword, fullName]
      );
      const userId = userResult.insertId;

      // b. Fetch Free Plan capacities
      const [planRows] = await conn.execute('SELECT id, storage_capacity FROM tbl_subscription_plans WHERE slug = "free" LIMIT 1');
      const planId = planRows[0].id;
      const capacity = planRows[0].storage_capacity;

      // c. Create Personal Workspace
      const workspaceName = `Personal Workspace - ${fullName}`;
      const [wsResult] = await conn.execute(
        'INSERT INTO tbl_workspaces (name, owner_id, type, plan_id, storage_capacity, storage_used, status) VALUES (?, ?, "personal", ?, ?, 0, "active")',
        [workspaceName, userId, planId, capacity]
      );
      
      // Log registered audit
      await conn.execute(
        'INSERT INTO tbl_activity_logs (user_id, workspace_id, activity, details, ip_address) VALUES (?, ?, "Register", ?, ?)',
        [userId, wsResult.insertId, `User registered account under: ${email}`, ipAddress]
      );
    });

    req.flash('success', 'Pendaftaran berhasil! Silakan masuk dengan akun baru Anda.');
    res.redirect('/auth/login');
  } catch (err) {
    console.error('Registration processing error:', err.message);
    res.status(500).render('error', { layout: false, message: 'Gagal melakukan pendaftaran akun.' });
  }
}

/**
 * Renders forgot password form
 */
function renderForgotPassword(req, res) {
  res.render('auth/forgot-password', { 
    layout: 'layouts/auth', 
    title: 'Lupa Password' 
  });
}

/**
 * Process forgot password request (Simulation)
 */
async function processForgotPassword(req, res) {
  const { email } = req.body;
  try {
    const adminUser = await db.query('SELECT id FROM tbl_admin WHERE email = ? LIMIT 1', [email]);
    const normalUser = await db.query('SELECT id FROM tbl_users WHERE email = ? LIMIT 1', [email]);
    
    if (adminUser.length > 0) {
      await auditHelper.logActivity(adminUser[0].id, null, 'ForgotPassword', `Forgot password simulated request for admin: ${email}`, req.ip);
    } else if (normalUser.length > 0) {
      await auditHelper.logActivity(normalUser[0].id, null, 'ForgotPassword', `Forgot password simulated request for user: ${email}`, req.ip);
    }
    
    res.render('auth/forgot-password', { 
      layout: 'layouts/auth', 
      title: 'Lupa Password', 
      success_msg: 'Instruksi pemulihan password berhasil dikirim (Simulasi).' 
    });
  } catch (err) {
    res.status(500).render('error', { layout: false, message: 'Terjadi kegagalan server.' });
  }
}

/**
 * Logs out user and clears cookies/sessions
 */
async function logout(req, res) {
  if (req.session && req.session.user) {
    const userId = req.session.user.id;
    const isSuperAdmin = req.session.user.role === 'super_admin';
    
    try {
      if (!isSuperAdmin) {
        await db.query('UPDATE tbl_users SET remember_token = NULL WHERE id = ?', [userId]);
      }
    } catch(e){}
    
    req.session.destroy((err) => {
      res.clearCookie('remember_token');
      res.redirect('/auth/login');
    });
  } else {
    res.redirect('/auth/login');
  }
}

module.exports = {
  renderLogin,
  processLogin,
  renderRegister,
  processRegister,
  renderForgotPassword,
  processForgotPassword,
  logout
};
