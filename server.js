const express = require('express');
const path = require('path');
const session = require('express-session');
const cookieParser = require('cookie-parser');
require('dotenv').config();

const db = require('./config/db');
const storageConfig = require('./config/storage');
const routes = require('./routes');

const app = express();
const PORT = process.env.PORT || 3000;

// Initialize Storage Root Path
storageConfig.initStorage();

// Run Workspace Architecture Migration
const workspaceMigration = require('./database/migrations/workspaceMigration');
workspaceMigration.runMigration();

// Set View Engine to EJS
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'ejs');
const expressLayouts = require('express-ejs-layouts');
app.use(expressLayouts);
app.set('layout', 'layouts/main');

// 1. Static Assets Servicers (Must bypass CSRF check)
app.use(express.static(path.join(__dirname, 'public')));

// 2. Parse request payloads
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser(process.env.SESSION_SECRET || 'letcloud_cookie_secret_key'));

// 3. Configure Session Middleware with Database Persistence
const MySQLStore = require('express-mysql-session')(session);
const sessionStore = new MySQLStore({
  createDatabaseTable: true,
  schema: {
    tableName: 'tbl_sessions'
  }
}, db.pool);

app.use(session({
  key: 'letcloud_session',
  secret: process.env.SESSION_SECRET || 'letcloud_session_secret_key',
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 24 * 60 * 60 * 1000 // 1 Day
  }
}));

// 4. Maintenance Mode checker middleware
app.use(async (req, res, next) => {
  try {
    const setting = await db.query('SELECT value_data FROM tbl_system_settings WHERE key_name = "maintenance_mode" LIMIT 1');
    const isMaintenance = setting && setting.length > 0 && setting[0].value_data === '1';
    
    const isLoginPage = req.path.startsWith('/auth');
    const isPaymentCallback = req.path === '/payment/callback';
    const isStatic = req.path.startsWith('/css') || req.path.startsWith('/js') || req.path.startsWith('/images');

    // Bypass check for static assets, auth routes, payment callbacks, and logged-in Super Admins
    if (isMaintenance && !isLoginPage && !isPaymentCallback && !isStatic) {
      if (req.session && req.session.user && req.session.user.role === 'super_admin') {
        return next();
      }
      
      // Render maintenance notice
      return res.status(503).render('error', { 
        layout: false,
        message: 'LetCloud sedang dalam pemeliharaan sistem (Maintenance Mode). Silakan kembali beberapa saat lagi.' 
      });
    }
  } catch (err) {
    console.error('Maintenance check error:', err.message);
  }
  next();
});

// 5. CSRF Double-Submit Verification (Imports csrfMiddleware.js)
const csrfMiddleware = require('./middleware/csrfMiddleware');
app.use(csrfMiddleware);

// 6. Bind Global variable overrides for flash messaging alerts
app.use((req, res, next) => {
  res.locals.success_msg = req.session.success_msg || null;
  res.locals.error_msg = req.session.error_msg || null;
  
  if (req.session.success_msg) delete req.session.success_msg;
  if (req.session.error_msg) delete req.session.error_msg;

  res.locals.activePage = ''; // Safe default fallback value

  req.flash = (type, message) => {
    if (type === 'success') {
      req.session.success_msg = message;
    } else if (type === 'error') {
      req.session.error_msg = message;
    }
  };

  // Override res.redirect to force session save before redirect to prevent race conditions
  const originalRedirect = res.redirect;
  res.redirect = function (...args) {
    if (req.session) {
      req.session.save((err) => {
        if (err) console.error('Session save error during redirect:', err);
        originalRedirect.apply(res, args);
      });
    } else {
      originalRedirect.apply(res, args);
    }
  };

  next();
});

// 7. Register Application Routing index
app.use('/', routes);

// 8. 404 Fallback error handler
app.use((req, res, next) => {
  res.status(404).render('error', {
    layout: false,
    message: `Halaman '${req.originalUrl}' tidak dapat ditemukan.`
  });
});

// 9. Uncaught Exception handler
app.use((err, req, res, next) => {
  console.error('[Fatal Express Error]:', err.stack);
  res.status(500).render('error', {
    layout: false,
    message: err.message || 'Terjadi kesalahan sistem internal.'
  });
});

// Startup listener
app.listen(PORT, () => {
  console.log(`=========================================`);
  console.log(` LetCloud MVP storage server started!`);
  console.log(` Port: ${PORT}`);
  console.log(` Environment: Production-Sandbox`);
  console.log(` Server URL: http://localhost:${PORT}`);
  console.log(`=========================================`);
});
