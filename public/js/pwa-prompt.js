let deferredPrompt = null;

// Helper to hide elements
function hidePwaElements() {
  const installMenus = document.querySelectorAll('.pwa-install-menu');
  const installDividers = document.querySelectorAll('.pwa-install-divider');
  installMenus.forEach(el => el.style.setProperty('display', 'none', 'important'));
  installDividers.forEach(el => el.style.setProperty('display', 'none', 'important'));
}

// Check if app is running as standalone or already marked as installed
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
if (isStandalone) {
  localStorage.setItem('pwaInstalled', 'true');
}

// Service worker registration
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then((reg) => console.log('[PWA] Service Worker registered:', reg.scope))
      .catch((err) => console.error('[PWA] Service Worker registration failed:', err));
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const isInstalled = localStorage.getItem('pwaInstalled') === 'true';
  
  if (isStandalone || isInstalled) {
    hidePwaElements();
    return;
  }

  // Listen to the beforeinstallprompt event
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;

    // Show menu options
    const installMenus = document.querySelectorAll('.pwa-install-menu');
    const installDividers = document.querySelectorAll('.pwa-install-divider');
    installMenus.forEach(el => el.style.removeProperty('display'));
    installDividers.forEach(el => el.style.removeProperty('display'));

    // Check cooldown period
    const lastPrompted = localStorage.getItem('pwaLastPrompted');
    const now = Date.now();
    const cooldownMs = 7 * 24 * 60 * 60 * 1000; // 7 days

    if (!lastPrompted || (now - parseInt(lastPrompted)) > cooldownMs) {
      // Delay prompt by 5 seconds to ensure user is settled
      setTimeout(() => {
        const currentStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
        const currentInstalled = localStorage.getItem('pwaInstalled') === 'true';
        
        if (deferredPrompt && !currentStandalone && !currentInstalled) {
          const bannerEl = document.getElementById('pwaInstallBanner');
          if (bannerEl) {
            bannerEl.style.setProperty('display', 'block', 'important');
            localStorage.setItem('pwaLastPrompted', now.toString());
          }
        }
      }, 5000);
    }
  });

  // Handle "Install" action on the banner or menu dropdown
  document.querySelectorAll('.pwa-install-menu-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      if (deferredPrompt) {
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === 'accepted') {
          localStorage.setItem('pwaInstalled', 'true');
          hidePwaElements();
        }
        deferredPrompt = null;
      } else {
        Swal.fire({
          icon: 'info',
          title: 'Informasi',
          text: 'Aplikasi LetCloud sudah terinstal atau browser Anda tidak mendukung instalasi PWA.',
          confirmButtonColor: '#0b57d0'
        });
      }
    });
  });

  // Handle banner close button
  document.getElementById('pwaBtnBannerClose')?.addEventListener('click', () => {
    const bannerEl = document.getElementById('pwaInstallBanner');
    if (bannerEl) {
      bannerEl.style.setProperty('display', 'none', 'important');
    }
    // Save cooldown timestamp when user dismisses the banner
    localStorage.setItem('pwaLastPrompted', Date.now().toString());
  });

  // Listen to successful installation event
  window.addEventListener('appinstalled', (e) => {
    localStorage.setItem('pwaInstalled', 'true');
    hidePwaElements();
    const bannerEl = document.getElementById('pwaInstallBanner');
    if (bannerEl) {
      bannerEl.style.setProperty('display', 'none', 'important');
    }
    deferredPrompt = null;
    console.log('[PWA] App successfully installed.');
  });
});
