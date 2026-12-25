// Global Queue tracking
let uploadQueue = [];
let activeUploads = 0;
const MAX_CONCURRENT_UPLOADS = 2;

function triggerUpload() {
  document.getElementById('hidden-file-input').click();
}

function triggerFolderUpload() {
  document.getElementById('hidden-folder-input').click();
}

function handleFileSelect(event) {
  const files = event.target.files;
  if (files.length > 0) {
    prepareUpload(files, 'file');
  }
}

function handleFolderSelect(event) {
  const files = event.target.files;
  if (files.length > 0) {
    prepareUpload(files, 'folder');
  }
}

async function prepareUpload(files, kind) {
  const accessType = await resolveUploadAccess(kind);
  enqueueFiles(files, accessType);
}

async function resolveUploadAccess(kind) {
  if (!window.isFamilyWorkspace || !window.canManageSharedAccess || currentFolderId) {
    return '';
  }

  const label = kind === 'folder' ? 'folder' : 'file';
  const result = await Swal.fire({
    title: 'Jenis Akses',
    text: `Pilih akses untuk ${label} yang akan diupload ke root workspace.`,
    icon: 'question',
    showCancelButton: true,
    showDenyButton: true,
    confirmButtonText: 'Shared',
    denyButtonText: 'Private',
    cancelButtonText: 'Batal',
    confirmButtonColor: '#0b57d0',
    denyButtonColor: '#6c757d'
  });

  if (result.isConfirmed) return 'shared';
  if (result.isDenied) return 'private';
  return null;
}

// File Queue Processing
function enqueueFiles(files, accessType = '') {
  if (accessType === null) return;

  toggleProgressPanel(true);
  
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const queueId = 'upload-' + Date.now() + '-' + Math.round(Math.random() * 1000);
    
    const queueItem = {
      id: queueId,
      file: file,
      status: 'pending', // pending, uploading, paused, cancelled, success, failed
      progress: 0,
      xhr: null,
      accessType
    };
    
    uploadQueue.push(queueItem);
    renderQueueItem(queueItem);
  }
  
  processQueue();
}

function toggleProgressPanel(show) {
  const panel = document.getElementById('upload-progress-panel');
  if (show) {
    panel.classList.remove('d-none');
  } else {
    panel.classList.add('d-none');
  }
}

function renderQueueItem(item) {
  const container = document.getElementById('upload-queue-container');
  const div = document.createElement('div');
  div.id = `item-${item.id}`;
  div.className = 'upload-queue-item mb-2 border-bottom pb-2';
  div.innerHTML = `
    <div class="d-flex justify-content-between align-items-center mb-1">
      <span class="small fw-semibold text-truncate d-inline-block" style="max-width: 200px;" title="${item.file.name}">${item.file.name}</span>
      <span class="small text-muted" id="status-${item.id}">Tunggu...</span>
    </div>
    <div class="progress mb-2" style="height: 6px;">
      <div class="progress-bar progress-bar-striped progress-bar-animated" id="bar-${item.id}" role="progressbar" style="width: 0%"></div>
    </div>
    <div class="d-flex justify-content-end gap-1">
      <button class="btn btn-light btn-xs p-1 py-0 border" style="font-size: 0.75rem;" id="btn-pause-${item.id}" onclick="pauseUpload('${item.id}')">Pause</button>
      <button class="btn btn-light btn-xs p-1 py-0 border" style="font-size: 0.75rem;" id="btn-resume-${item.id}" onclick="resumeUpload('${item.id}')" style="display:none;">Resume</button>
      <button class="btn btn-light btn-xs p-1 py-0 border text-danger" style="font-size: 0.75rem;" onclick="cancelUpload('${item.id}')">Batal</button>
    </div>
  `;
  container.appendChild(div);
}

function processQueue() {
  if (activeUploads >= MAX_CONCURRENT_UPLOADS) return;
  
  const nextItem = uploadQueue.find(item => item.status === 'pending');
  if (!nextItem) {
    if (activeUploads === 0 && uploadQueue.length > 0) {
      // All completed, reload Explorer to show new files after short delay
      setTimeout(() => {
        window.location.reload();
      }, 1500);
    }
    return;
  }
  
  startUpload(nextItem);
}

function startUpload(item) {
  item.status = 'uploading';
  activeUploads++;
  
  const statusEl = document.getElementById(`status-${item.id}`);
  const barEl = document.getElementById(`bar-${item.id}`);
  
  if (statusEl) statusEl.textContent = 'Uploading...';
  
  const xhr = new XMLHttpRequest();
  item.xhr = xhr;
  
  const formData = new FormData();
  formData.append('file', item.file);
  formData.append('folder_id', currentFolderId);
  if (item.file.webkitRelativePath) {
    formData.append('relativePath', item.file.webkitRelativePath);
  }
  if (item.accessType) {
    formData.append('access_type', item.accessType);
  }
  
  // Get CSRF Token
  const csrfToken = document.querySelector('input[name="_csrf"]')?.value;
  
  xhr.open('POST', '/files/upload', true);
  xhr.setRequestHeader('x-csrf-token', csrfToken);
  
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) {
      const percentage = Math.round((e.loaded / e.total) * 100);
      item.progress = percentage;
      if (barEl) {
        barEl.style.width = `${percentage}%`;
      }
      if (statusEl) {
        statusEl.textContent = `${percentage}%`;
      }
    }
  };
  
  xhr.onload = () => {
    activeUploads--;
    if (xhr.status === 200) {
      item.status = 'success';
      if (statusEl) statusEl.className = 'small text-success fw-bold';
      if (statusEl) statusEl.textContent = 'Selesai';
      if (barEl) {
        barEl.className = 'progress-bar bg-success';
        barEl.style.width = '100%';
      }
    } else {
      item.status = 'failed';
      let errText = 'Gagal';
      try {
        const resJson = JSON.parse(xhr.responseText);
        errText = resJson.error || errText;
      } catch(e){}
      if (statusEl) statusEl.className = 'small text-danger fw-bold';
      if (statusEl) statusEl.textContent = errText;
      if (barEl) barEl.className = 'progress-bar bg-danger';
    }
    processQueue();
  };
  
  xhr.onerror = () => {
    activeUploads--;
    item.status = 'failed';
    if (statusEl) statusEl.className = 'small text-danger fw-bold';
    if (statusEl) statusEl.textContent = 'Koneksi Putus';
    if (barEl) barEl.className = 'progress-bar bg-danger';
    processQueue();
  };
  
  xhr.send(formData);
  
  // Update buttons
  document.getElementById(`btn-pause-${item.id}`).style.display = 'inline-block';
  document.getElementById(`btn-resume-${item.id}`).style.display = 'none';
}

function pauseUpload(itemId) {
  const item = uploadQueue.find(i => i.id === itemId);
  if (item && item.status === 'uploading') {
    item.xhr.abort();
    item.status = 'paused';
    activeUploads--;
    
    document.getElementById(`status-${itemId}`).textContent = 'Ditunda (Paused)';
    document.getElementById(`bar-${itemId}`).className = 'progress-bar bg-warning';
    document.getElementById(`btn-pause-${itemId}`).style.display = 'none';
    document.getElementById(`btn-resume-${itemId}`).style.display = 'inline-block';
    
    processQueue();
  }
}

function resumeUpload(itemId) {
  const item = uploadQueue.find(i => i.id === itemId);
  if (item && item.status === 'paused') {
    item.status = 'pending';
    document.getElementById(`status-${itemId}`).textContent = 'Tunggu...';
    document.getElementById(`bar-${itemId}`).className = 'progress-bar progress-bar-striped progress-bar-animated';
    processQueue();
  }
}

function cancelUpload(itemId) {
  const itemIndex = uploadQueue.findIndex(i => i.id === itemId);
  if (itemIndex > -1) {
    const item = uploadQueue[itemIndex];
    if (item.status === 'uploading') {
      item.xhr.abort();
      activeUploads--;
    }
    
    item.status = 'cancelled';
    const element = document.getElementById(`item-${itemId}`);
    if (element) {
      element.remove();
    }
    
    uploadQueue.splice(itemIndex, 1);
    processQueue();
  }
}

// Action triggers
function deleteItem(id, isFolder) {
  Swal.fire({
    title: 'Hapus Item?',
    text: "Item akan dipindahkan ke Recycle Bin dan dihapus permanen dalam 30 hari.",
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#0b57d0',
    cancelButtonColor: '#aaa',
    confirmButtonText: 'Ya, Hapus',
    cancelButtonText: 'Batal'
  }).then((result) => {
    if (result.isConfirmed) {
      const csrf = document.querySelector('input[name="_csrf"]')?.value;
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = '/files/delete';
      
      const inputId = document.createElement('input');
      inputId.type = 'hidden';
      inputId.name = 'id';
      inputId.value = id;
      
      const inputFolder = document.createElement('input');
      inputFolder.type = 'hidden';
      inputFolder.name = 'isFolder';
      inputFolder.value = isFolder;
      
      const inputCsrf = document.createElement('input');
      inputCsrf.type = 'hidden';
      inputCsrf.name = '_csrf';
      inputCsrf.value = csrf;
      
      form.appendChild(inputId);
      form.appendChild(inputFolder);
      form.appendChild(inputCsrf);
      document.body.appendChild(form);
      form.submit();
    }
  });
}

function openRenameModal(id, currentName, isFolder) {
  document.getElementById('rename-item-id').value = id;
  document.getElementById('rename-is-folder').value = isFolder;
  document.getElementById('rename-name-input').value = currentName;
  new bootstrap.Modal(document.getElementById('renameModal')).show();
}

function openMoveModal(id, isFolder) {
  document.getElementById('move-item-id').value = id;
  document.getElementById('move-is-folder').value = isFolder;
  new bootstrap.Modal(document.getElementById('moveModal')).show();
}

function openAccessModal(id, name, isFolder, currentType) {
  document.getElementById('access-item-id').value = id;
  document.getElementById('access-is-folder').value = isFolder;
  document.getElementById('access-type-select').value = currentType === 'shared' ? 'shared' : 'private';
  document.getElementById('access-item-title').textContent = `${isFolder ? 'Folder' : 'File'}: ${name}`;

  const folderNote = document.getElementById('access-folder-note');
  if (isFolder) {
    folderNote.classList.remove('d-none');
  } else {
    folderNote.classList.add('d-none');
  }

  new bootstrap.Modal(document.getElementById('accessModal')).show();
}

function openShareModal(fileId, fileName) {
  document.getElementById('share-file-id').value = fileId;
  document.getElementById('share-file-title').textContent = `Bagikan file: ${fileName}`;
  document.getElementById('share-result-container').classList.add('d-none');
  
  // Make inputs editable again
  document.getElementById('share-access').removeAttribute('disabled');
  document.getElementById('share-password').removeAttribute('readonly');
  document.getElementById('share-expiry').removeAttribute('readonly');
  document.getElementById('share-limit').removeAttribute('readonly');
  
  // Reset values
  document.getElementById('share-password').value = '';
  document.getElementById('share-expiry').value = '';
  document.getElementById('share-limit').value = '';
  document.getElementById('share-access').value = 'public';
  toggleSharePasswordInput();
  
  // Restore generate button state
  const btn = document.getElementById('btn-generate-share');
  btn.removeAttribute('disabled');
  btn.style.removeProperty('display');
  
  new bootstrap.Modal(document.getElementById('shareModal')).show();
}

function toggleSharePasswordInput() {
  const access = document.getElementById('share-access').value;
  const passwordContainer = document.getElementById('share-password-container');
  if (access === 'password') {
    passwordContainer.classList.remove('d-none');
    document.getElementById('share-password').setAttribute('required', 'required');
  } else {
    passwordContainer.classList.add('d-none');
    document.getElementById('share-password').removeAttribute('required');
  }
}

async function generateShareLink(e) {
  e.preventDefault();
  const fileId = document.getElementById('share-file-id').value;
  const accessType = document.getElementById('share-access').value;
  const password = document.getElementById('share-password').value;
  const expiresInDays = document.getElementById('share-expiry').value;
  const downloadLimit = document.getElementById('share-limit').value;
  const csrf = document.querySelector('input[name="_csrf"]').value;

  try {
    const response = await fetch('/shares/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrf
      },
      body: JSON.stringify({ fileId, accessType, password, expiresInDays, downloadLimit })
    });
    
    const data = await response.json();
    if (data.url) {
      // Prepend window.location.origin to supply the full absolute URL
      const fullUrl = window.location.origin + data.url;
      document.getElementById('generated-share-url').value = fullUrl;
      document.getElementById('share-result-container').classList.remove('d-none');
      
      // Make all inputs readonly/disabled
      document.getElementById('share-access').setAttribute('disabled', 'disabled');
      document.getElementById('share-password').setAttribute('readonly', 'readonly');
      document.getElementById('share-expiry').setAttribute('readonly', 'readonly');
      document.getElementById('share-limit').setAttribute('readonly', 'readonly');
      
      // Hide the generate button completely
      const btn = document.getElementById('btn-generate-share');
      btn.style.setProperty('display', 'none', 'important');
    } else {
      Swal.fire('Error', data.error || 'Gagal membuat link sharing.', 'error');
    }
  } catch(err) {
    Swal.fire('Error', 'Gagal menghubungi server.', 'error');
  }
}

function copyShareUrl() {
  const urlEl = document.getElementById('generated-share-url');
  urlEl.select();
  urlEl.setSelectionRange(0, 99999);
  navigator.clipboard.writeText(urlEl.value);
  
  Swal.fire({
    toast: true,
    position: 'top-end',
    icon: 'success',
    title: 'Link disalin ke clipboard!',
    showConfirmButton: false,
    timer: 2000
  });
}

// Open Item Actions Modal
function openItemActions(id, name, isFolder, mimeType = '', accessType = 'private', canModify = true) {
  document.getElementById('actions-modal-title').textContent = name;
  const container = document.getElementById('actions-container');
  container.innerHTML = '';

  if (isFolder) {
    const btnOpen = document.createElement('button');
    btnOpen.className = 'btn btn-outline-primary rounded-pill text-start py-2 px-3 fw-semibold small';
    btnOpen.innerHTML = '<i class="bi bi-folder2-open me-2"></i> Buka Folder';
    btnOpen.onclick = () => {
      bootstrap.Modal.getInstance(document.getElementById('itemActionsModal')).hide();
      window.location.href = `/files?folder=${id}`;
    };
    container.appendChild(btnOpen);
  }

  if (!isFolder) {
    // 1. Lihat File (Preview)
    const btnPreview = document.createElement('button');
    btnPreview.className = 'btn btn-outline-primary rounded-pill text-start py-2 px-3 fw-semibold small';
    btnPreview.innerHTML = '<i class="bi bi-eye me-2"></i> Lihat File';
    btnPreview.onclick = () => {
      bootstrap.Modal.getInstance(document.getElementById('itemActionsModal')).hide();
      previewFile(id, name, mimeType);
    };
    container.appendChild(btnPreview);

    // 2. Download File
    const btnDownload = document.createElement('a');
    btnDownload.className = 'btn btn-outline-dark rounded-pill text-start py-2 px-3 fw-semibold small';
    btnDownload.href = `/files/download/${id}`;
    btnDownload.innerHTML = '<i class="bi bi-download me-2"></i> Unduh File';
    btnDownload.onclick = () => {
      bootstrap.Modal.getInstance(document.getElementById('itemActionsModal')).hide();
    };
    container.appendChild(btnDownload);

    if (canModify) {
      // 3. Bagikan Link
      const btnShare = document.createElement('button');
      btnShare.className = 'btn btn-outline-success rounded-pill text-start py-2 px-3 fw-semibold small';
      btnShare.innerHTML = '<i class="bi bi-share me-2"></i> Bagikan Link';
      btnShare.onclick = () => {
        bootstrap.Modal.getInstance(document.getElementById('itemActionsModal')).hide();
        openShareModal(id, name);
      };
      container.appendChild(btnShare);
    }
  }

  if (window.isFamilyWorkspace && canModify) {
    const btnAccess = document.createElement('button');
    btnAccess.className = 'btn btn-outline-primary rounded-pill text-start py-2 px-3 fw-semibold small';
    btnAccess.innerHTML = '<i class="bi bi-shield-lock me-2"></i> Jenis Akses';
    btnAccess.onclick = () => {
      bootstrap.Modal.getInstance(document.getElementById('itemActionsModal')).hide();
      openAccessModal(id, name, isFolder, accessType);
    };
    container.appendChild(btnAccess);
  }

  if (!canModify) {
    new bootstrap.Modal(document.getElementById('itemActionsModal')).show();
    return;
  }

  // 4. Rename
  const btnRename = document.createElement('button');
  btnRename.className = 'btn btn-outline-secondary rounded-pill text-start py-2 px-3 fw-semibold small';
  btnRename.innerHTML = '<i class="bi bi-pencil me-2"></i> Ganti Nama';
  btnRename.onclick = () => {
    bootstrap.Modal.getInstance(document.getElementById('itemActionsModal')).hide();
    openRenameModal(id, name, isFolder);
  };
  container.appendChild(btnRename);

  // 5. Pindahkan / Salin
  const btnMove = document.createElement('button');
  btnMove.className = 'btn btn-outline-secondary rounded-pill text-start py-2 px-3 fw-semibold small';
  btnMove.innerHTML = '<i class="bi bi-folder-symlink me-2"></i> Pindahkan / Salin';
  btnMove.onclick = () => {
    bootstrap.Modal.getInstance(document.getElementById('itemActionsModal')).hide();
    openMoveModal(id, isFolder);
  };
  container.appendChild(btnMove);

  // Divider
  const hr = document.createElement('hr');
  hr.className = 'my-1 text-muted';
  container.appendChild(hr);

  // 6. Delete
  const btnDelete = document.createElement('button');
  btnDelete.className = 'btn btn-danger rounded-pill text-start py-2 px-3 fw-semibold small';
  btnDelete.innerHTML = '<i class="bi bi-trash me-2"></i> Hapus';
  btnDelete.onclick = () => {
    bootstrap.Modal.getInstance(document.getElementById('itemActionsModal')).hide();
    deleteItem(id, isFolder);
  };
  container.appendChild(btnDelete);

  new bootstrap.Modal(document.getElementById('itemActionsModal')).show();
}

// Open File Preview Modal
function previewFile(id, name, mimeType) {
  document.getElementById('preview-modal-title').textContent = name;
  const container = document.getElementById('preview-content-container');
  container.innerHTML = '<div class="spinner-border text-primary my-4" role="status"><span class="visually-hidden">Loading...</span></div>';
  
  new bootstrap.Modal(document.getElementById('filePreviewModal')).show();

  const previewUrl = `/files/preview/${id}`;

  setTimeout(() => {
    container.innerHTML = '';
    
    if (mimeType.startsWith('image/')) {
      const img = document.createElement('img');
      img.src = previewUrl;
      img.className = 'img-fluid rounded shadow-sm';
      img.style.maxHeight = '65vh';
      img.alt = name;
      container.appendChild(img);
    } 
    else if (mimeType === 'application/pdf') {
      const iframe = document.createElement('iframe');
      iframe.src = previewUrl;
      iframe.style.width = '100%';
      iframe.style.height = '60vh';
      iframe.style.border = 'none';
      container.appendChild(iframe);
    } 
    else if (mimeType.startsWith('video/')) {
      const video = document.createElement('video');
      video.src = previewUrl;
      video.controls = true;
      video.autoplay = true;
      video.className = 'w-100 rounded shadow-sm';
      video.style.maxHeight = '60vh';
      container.appendChild(video);
    } 
    else if (mimeType.startsWith('audio/')) {
      const audio = document.createElement('audio');
      audio.src = previewUrl;
      audio.controls = true;
      audio.autoplay = true;
      audio.className = 'w-75 my-5';
      container.appendChild(audio);
    } 
    else if (mimeType.startsWith('text/')) {
      fetch(previewUrl)
        .then(res => res.text())
        .then(text => {
          const pre = document.createElement('pre');
          pre.className = 'text-start bg-light p-3 rounded border text-wrap mb-0 text-dark';
          pre.style.maxHeight = '60vh';
          pre.style.overflowY = 'auto';
          pre.textContent = text;
          container.appendChild(pre);
        })
        .catch(err => {
          container.innerHTML = '<div class="text-danger py-4">Gagal memuat pratinjau teks.</div>';
        });
    } 
    else {
      const div = document.createElement('div');
      div.className = 'py-5 text-center text-white';
      div.innerHTML = `
        <i class="bi bi-file-earmark-lock-fill text-white-50" style="font-size: 4rem;"></i>
        <h5 class="mt-3 text-white">Pratinjau Tidak Tersedia</h5>
        <p class="text-white-50 small">Pratinjau langsung untuk tipe file ini (${mimeType}) belum didukung.</p>
        <a href="/files/download/${id}" class="btn btn-primary rounded-pill px-4 btn-sm mt-2">
          <i class="bi bi-download"></i> Unduh untuk Membuka
        </a>
      `;
      container.appendChild(div);
    }
  }, 300);
}

// Check/Uncheck all files in table
function toggleCheckAllFiles(master) {
  const checkboxes = document.querySelectorAll('.file-checkbox');
  checkboxes.forEach(cb => {
    cb.checked = master.checked;
  });
  updateBulkActions();
}

// Update floating bulk actions bar display
function updateBulkActions() {
  const folderCbs = document.querySelectorAll('.folder-checkbox:checked');
  const fileCbs = document.querySelectorAll('.file-checkbox:checked');
  const total = folderCbs.length + fileCbs.length;
  
  const bar = document.getElementById('bulk-actions-bar');
  const countSpan = document.getElementById('bulk-select-count');
  
  if (bar && countSpan) {
    if (total > 0) {
      countSpan.textContent = total;
      bar.classList.remove('d-none');
    } else {
      bar.classList.add('d-none');
    }
  }
}

// Execute mass bulk delete via API
async function executeBulkDelete() {
  const folderCbs = document.querySelectorAll('.folder-checkbox:checked');
  const fileCbs = document.querySelectorAll('.file-checkbox:checked');
  
  const folderIds = Array.from(folderCbs).map(cb => cb.value);
  const fileIds = Array.from(fileCbs).map(cb => cb.value);

  if (folderIds.length === 0 && fileIds.length === 0) return;

  Swal.fire({
    title: 'Hapus Massal?',
    text: `Apakah Anda yakin ingin memindahkan ${folderIds.length + fileIds.length} item terpilih ke Recycle Bin?`,
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#ea4335',
    cancelButtonColor: '#aaa',
    confirmButtonText: 'Ya, Hapus Semua',
    cancelButtonText: 'Batal'
  }).then(async (result) => {
    if (result.isConfirmed) {
      try {
        const csrfToken = document.querySelector('input[name="_csrf"]')?.value || '';
        const response = await fetch('/files/bulk-delete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-csrf-token': csrfToken
          },
          body: JSON.stringify({ folderIds, fileIds })
        });
        
        const data = await response.json();
        if (data.success) {
          Swal.fire({
            icon: 'success',
            title: 'Berhasil dihapus',
            text: 'Item terpilih telah dipindahkan ke Recycle Bin.',
            showConfirmButton: false,
            timer: 1500
          }).then(() => {
            window.location.reload();
          });
        } else {
          Swal.fire('Error', data.error || 'Gagal melakukan hapus massal.', 'error');
        }
      } catch (err) {
        Swal.fire('Error', 'Gagal berkomunikasi dengan server.', 'error');
      }
    }
  });
}

// Set View Mode (grid / list) and save to localStorage
function setViewMode(mode) {
  localStorage.setItem('letcloud_view_mode', mode);
  applyViewMode();
}

function applyViewMode() {
  const mode = localStorage.getItem('letcloud_view_mode') || 'grid';
  const gridView = document.getElementById('explorer-grid-view');
  const listView = document.getElementById('explorer-list-view');
  
  const btnGrid = document.getElementById('btn-view-grid');
  const btnList = document.getElementById('btn-view-list');
  
  if (!gridView || !listView) return;

  if (mode === 'list') {
    gridView.classList.add('d-none');
    listView.classList.remove('d-none');
    if (btnList && btnGrid) {
      btnList.classList.add('active', 'btn-primary');
      btnList.classList.remove('btn-outline-secondary');
      btnGrid.classList.remove('active', 'btn-primary');
      btnGrid.classList.add('btn-outline-secondary');
    }
  } else {
    gridView.classList.remove('d-none');
    listView.classList.add('d-none');
    if (btnGrid && btnList) {
      btnGrid.classList.add('active', 'btn-primary');
      btnGrid.classList.remove('btn-outline-secondary');
      btnList.classList.remove('active', 'btn-primary');
      btnList.classList.add('btn-outline-secondary');
    }
  }
}

// Initialize layout and register keydown shortcuts on DOM load
document.addEventListener('DOMContentLoaded', () => {
  applyViewMode();

  // CTRL + A / CMD + A Select All Shortcut
  document.addEventListener('keydown', (e) => {
    // If user is focused on input/textarea, let the default select text behavior run
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      
      const checkboxes = document.querySelectorAll('.folder-checkbox, .file-checkbox');
      if (checkboxes.length === 0) return;

      const allChecked = Array.from(checkboxes).every(cb => cb.checked);
      
      checkboxes.forEach(cb => {
        cb.checked = !allChecked;
      });
      
      // Update check-all headers
      const checkAllGrid = document.getElementById('check-all-files');
      const checkAllList = document.getElementById('check-all-files-list');
      if (checkAllGrid) checkAllGrid.checked = !allChecked;
      if (checkAllList) checkAllList.checked = !allChecked;

      updateBulkActions();
    }
  });
});
