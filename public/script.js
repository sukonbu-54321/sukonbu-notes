import { initializeApp } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-app.js";
import { 
  getAuth, 
  onAuthStateChanged, 
  createUserWithEmailAndPassword, 
  signInWithEmailAndPassword, 
  signOut 
} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-auth.js";
import { 
  getDatabase, 
  ref, 
  set, 
  onValue, 
  push, 
  remove 
} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-database.js";
import { firebaseConfig } from "./config.js";

// ============================================================================
// Firebase 初期化
// ============================================================================
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

let currentUser = null;
let unsubscribeNotes = null;
let unsubscribeGoals = null;

// ============================================================================
// アプリケーション状態 (State)
// ============================================================================
let notes = [];
let goals = [];

// フィルター・ソート状態
let currentFilterType = 'all'; // 'all' | 'important' | 'external' | 'image'
let currentTagFilter = null;
let currentSortOption = 'date-desc'; // 'date-desc' | 'date-asc' | 'title'
let currentSearchKeyword = '';

// ============================================================================
// セキュリティ & サニタイズ ユーティリティ
// ============================================================================

/**
 * XSS防止: HTML特殊文字を安全にエスケープ
 */
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * URLサニタイズ: javascript: や data: スキーム等を遮断し http/https のみを許可
 */
function sanitizeUrl(url) {
  if (!url || typeof url !== 'string') return '#';
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch (e) {
    if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(trimmed)) {
      try {
        const parsed = new URL('https://' + trimmed);
        return parsed.href;
      } catch (err) {}
    }
  }
  return '#';
}

/**
 * 画像Srcサニタイズ: 安全な画像Data URLまたはhttp/httpsのみ許可
 */
function sanitizeImageSrc(src) {
  if (!src || typeof src !== 'string') return '';
  if (src.startsWith('data:image/') || /^https?:\/\//i.test(src)) {
    return src;
  }
  return '';
}

/**
 * 画像圧縮 & リサイズ: LocalStorage容量制限対策およびDoS防止
 */
async function compressImageFile(file, maxWidth = 1200, maxHeight = 1200, quality = 0.82) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      return reject(new Error('画像ファイルを選択してください。'));
    }
    // 10MB以上の巨大ファイルは拒絶
    if (file.size > 10 * 1024 * 1024) {
      return reject(new Error('ファイルサイズが大きすぎます (最大10MB)。'));
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('ファイルの読み込みに失敗しました。'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('画像データのデコードに失敗しました。'));
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > maxWidth || height > maxHeight) {
          const ratio = Math.min(maxWidth / width, maxHeight / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        const format = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        const dataUrl = canvas.toDataURL(format, quality);
        resolve(dataUrl);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Firebase Auth エラーコードの日本語変換
 */
function getAuthErrorMessage(errorCode) {
  switch (errorCode) {
    case 'auth/invalid-email':
      return '有効なメールアドレス形式を入力してください。';
    case 'auth/user-disabled':
      return 'このアカウントは利用が停止されています。';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'メールアドレスまたはパスワードが正しくありません。';
    case 'auth/email-already-in-use':
      return 'このメールアドレスは既に登録されています。';
    case 'auth/weak-password':
      return 'パスワードは6文字以上で設定してください。';
    case 'auth/too-many-requests':
      return 'ログイン試行回数が多すぎます。しばらく時間をおいて再試行してください。';
    case 'auth/network-request-failed':
      return 'ネットワークエラーが発生しました。接続状況を確認してください。';
    default:
      return '認証処理中にエラーが発生しました。';
  }
}

// ============================================================================
// UI 通知 (Toast) & 確認ダイアログ (Modal)
// ============================================================================

export function showToast(message, type = 'info', duration = 3500) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;

  const icon = type === 'success' ? '✓' : type === 'error' ? '✕' : type === 'warning' ? '⚠' : 'ℹ';
  toast.innerHTML = `
    <span class="toast-icon">${icon}</span>
    <span class="toast-message">${escapeHtml(message)}</span>
  `;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

function showConfirmDialog({ title = '確認', message = '', confirmText = '実行', cancelText = 'キャンセル', isDanger = true }) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('confirm-modal-overlay');
    const titleEl = document.getElementById('confirm-modal-title');
    const msgEl = document.getElementById('confirm-modal-message');
    const confirmBtn = document.getElementById('confirm-modal-ok');
    const cancelBtn = document.getElementById('confirm-modal-cancel');

    if (!overlay || !confirmBtn || !cancelBtn) {
      return resolve(window.confirm(message));
    }

    titleEl.textContent = title;
    msgEl.textContent = message;
    confirmBtn.textContent = confirmText;
    cancelBtn.textContent = cancelText;

    confirmBtn.className = isDanger ? 'btn btn-danger' : 'btn btn-primary';
    overlay.style.display = 'flex';

    const cleanUp = () => {
      overlay.style.display = 'none';
      confirmBtn.onclick = null;
      cancelBtn.onclick = null;
    };

    confirmBtn.onclick = () => {
      cleanUp();
      resolve(true);
    };
    cancelBtn.onclick = () => {
      cleanUp();
      resolve(false);
    };
  });
}

// ============================================================================
// LocalStorage 管理
// ============================================================================
function loadLocalData() {
  try {
    notes = JSON.parse(localStorage.getItem("notes")) || [];
    if (!Array.isArray(notes)) notes = [];
    notes.forEach(note => {
      if (!note.id) note.id = 'local_' + Math.random().toString(36).substr(2, 9);
    });
  } catch (e) {
    console.error("LocalStorage notes parse error:", e);
    notes = [];
  }

  try {
    goals = JSON.parse(localStorage.getItem("goals")) || [];
    if (!Array.isArray(goals)) goals = [];
    goals.forEach(goal => {
      if (!goal.id) goal.id = 'local_' + Math.random().toString(36).substr(2, 9);
    });
  } catch (e) {
    console.error("LocalStorage goals parse error:", e);
    goals = [];
  }
}
loadLocalData();

function saveLocalNotes() {
  try {
    localStorage.setItem("notes", JSON.stringify(notes));
  } catch (error) {
    console.error("LocalStorage save error:", error);
    if (error.name === 'QuotaExceededError') {
      showToast("ローカルストレージの上限に達しました。不要な画像を整理してください。", "warning");
    }
  }
}

function saveLocalGoals() {
  try {
    localStorage.setItem("goals", JSON.stringify(goals));
  } catch (error) {
    console.error("LocalStorage goals save error:", error);
  }
}

// ============================================================================
// 認証 & ユーザー状態監視
// ============================================================================
onAuthStateChanged(auth, async (user) => {
  currentUser = user || null;
  const authContainer = document.getElementById("auth-container");
  const appEl = document.getElementById("app");
  const userBadge = document.getElementById("userBadge");
  const userEmailText = document.getElementById("userEmailText");

  if (currentUser) {
    if (authContainer) authContainer.style.display = "none";
    if (appEl) appEl.style.display = "block";
    if (userBadge) userBadge.style.display = "flex";
    if (userEmailText) userEmailText.textContent = currentUser.email || "ユーザー";

    // 未同期ローカルデータをクラウドに反映
    await syncLocalDataToFirebase();

    // クラウドリスナー開始
    loadNotesFromFirebase();
    loadGoalsFromFirebase();
    showToast(`ログインしました: ${currentUser.email}`, "success");
  } else {
    // ログアウト時の安全なクリーンアップ (データ漏洩防止)
    if (unsubscribeNotes) { unsubscribeNotes(); unsubscribeNotes = null; }
    if (unsubscribeGoals) { unsubscribeGoals(); unsubscribeGoals = null; }

    if (authContainer) authContainer.style.display = "block";
    if (appEl) appEl.style.display = "none";
    if (userBadge) userBadge.style.display = "none";

    displayNotes();
    displayGoals();
    updateProgress();
  }
});

// ローカル未同期データのクラウド同期
async function syncLocalDataToFirebase() {
  if (!currentUser || !db) return;

  const unsyncedNotes = notes.filter(n => !n.id || n.id.startsWith('local_'));
  const unsyncedGoals = goals.filter(g => !g.id || g.id.startsWith('local_'));

  for (const note of unsyncedNotes) {
    const oldId = note.id;
    try {
      const notesRef = ref(db, `users/${currentUser.uid}/notes`);
      const newRef = push(notesRef);
      note.id = newRef.key;
      await set(newRef, note);
      notes = notes.filter(n => n.id !== oldId);
      notes.push(note);
    } catch (e) {
      console.error(`ノート同期エラー (${oldId}):`, e);
    }
  }

  for (const goal of unsyncedGoals) {
    const oldId = goal.id;
    try {
      const goalsRef = ref(db, `users/${currentUser.uid}/goals`);
      const newRef = push(goalsRef);
      goal.id = newRef.key;
      await set(newRef, goal);
      goals = goals.filter(g => g.id !== oldId);
      goals.push(goal);
    } catch (e) {
      console.error(`目標同期エラー (${oldId}):`, e);
    }
  }

  saveLocalNotes();
  saveLocalGoals();
}

// クラウド読込
function loadNotesFromFirebase() {
  if (!currentUser || !db) return;
  if (unsubscribeNotes) { unsubscribeNotes(); unsubscribeNotes = null; }

  const notesRef = ref(db, `users/${currentUser.uid}/notes`);
  unsubscribeNotes = onValue(notesRef, (snap) => {
    const data = snap.val();
    notes = [];
    if (data) {
      if (Array.isArray(data)) {
        data.forEach((item, index) => {
          if (item) notes.push({ id: item.id || `old_${index}`, ...item });
        });
      } else if (typeof data === 'object') {
        Object.keys(data).forEach(key => {
          notes.push({ id: key, ...data[key] });
        });
      }
    }
    saveLocalNotes();
    renderFilteredNotes();
  }, (error) => {
    console.error("Firebaseノート同期エラー:", error);
  });
}

function loadGoalsFromFirebase() {
  if (!currentUser || !db) return;
  if (unsubscribeGoals) { unsubscribeGoals(); unsubscribeGoals = null; }

  const goalsRef = ref(db, `users/${currentUser.uid}/goals`);
  unsubscribeGoals = onValue(goalsRef, (snap) => {
    const data = snap.val();
    goals = [];
    if (data) {
      if (Array.isArray(data)) {
        data.forEach((item, index) => {
          if (item) goals.push({ id: item.id || `old_${index}`, ...item });
        });
      } else if (typeof data === 'object') {
        Object.keys(data).forEach(key => {
          goals.push({ id: key, ...data[key] });
        });
      }
    }
    saveLocalGoals();
    displayGoals();
    updateProgress();
  }, (error) => {
    console.error("Firebase目標同期エラー:", error);
  });
}

// クラウド書き込み
function saveNotes(noteId = null, action = 'update') {
  saveLocalNotes();
  renderFilteredNotes();
  updateProgress();

  if (currentUser && db && noteId) {
    const noteRef = ref(db, `users/${currentUser.uid}/notes/${noteId}`);
    if (action === 'delete') {
      remove(noteRef).catch(e => console.error("Firebase削除エラー:", e));
    } else {
      const note = notes.find(n => n.id === noteId);
      if (note) {
        set(noteRef, note).catch(e => console.error("Firebase保存エラー:", e));
      }
    }
  }
}

function saveGoals(goalId = null, action = 'update') {
  saveLocalGoals();
  displayGoals();
  updateProgress();

  if (currentUser && db && goalId) {
    const goalRef = ref(db, `users/${currentUser.uid}/goals/${goalId}`);
    if (action === 'delete') {
      remove(goalRef).catch(e => console.error("Firebase目標削除エラー:", e));
    } else {
      const goal = goals.find(g => g.id === goalId);
      if (goal) {
        set(goalRef, goal).catch(e => console.error("Firebase目標保存エラー:", e));
      }
    }
  }
}

// ============================================================================
// 類似度比較 & ノート統合ロジック
// ============================================================================
function similarity(a, b) {
  if (!a || !b) return 0;
  const normalize = str => str.toLowerCase().replace(/\s+/g, '');
  const s1 = normalize(a);
  const s2 = normalize(b);
  let matches = 0;
  for (let i = 0; i < Math.min(s1.length, s2.length); i++) {
    if (s1[i] === s2[i]) matches++;
  }
  return matches / Math.max(s1.length, s2.length);
}

function isSimilarNote(base, target, contentThreshold = 0.8) {
  if (base.type !== target.type) {
    if (base.type === "normal" && target.type === "normal") {
      const titleMatch = base.title && target.title &&
        (base.title.toLowerCase().includes(target.title.toLowerCase()) ||
         target.title.toLowerCase().includes(base.title.toLowerCase()));
      const contentMatch = similarity(base.content, target.content) >= contentThreshold;
      return titleMatch && contentMatch;
    }
    return false;
  }

  if (base.type === "normal") {
    const titleMatch = base.title && target.title &&
      (base.title.toLowerCase().includes(target.title.toLowerCase()) ||
       target.title.toLowerCase().includes(base.title.toLowerCase()));
    const contentMatch = similarity(base.content, target.content) >= contentThreshold;
    return titleMatch && contentMatch;
  }

  if (base.type === "external") {
    return base.url === target.url &&
           similarity(base.comment || "", target.comment || "") >= contentThreshold;
  }

  if (base.type === "image") {
    return base.image === target.image;
  }

  return false;
}

export async function mergeSimilarNotes(id) {
  const base = notes.find(n => n.id === id);
  if (!base) return;

  const merged = notes.filter(n => n.id !== id && isSimilarNote(base, n));
  if (merged.length === 0) {
    showToast("統合対象の類似ノートはありません。", "info");
    return;
  }

  const ok = await showConfirmDialog({
    title: '類似ノートの統合',
    message: `${merged.length} 件の一致するノートが見つかりました。本文を統合し、重複したノートを削除しますか？`,
    confirmText: '統合を実行',
    isDanger: false
  });
  if (!ok) return;

  let mergedSection = "\n\n====================\n📌 統合されたノート\n====================\n";
  merged.forEach((n, idx) => {
    mergedSection += `\n#${idx + 1} ${n.title || "(無題)"}\n`;
    if (n.content) mergedSection += `${n.content}\n`;
    if (n.comment) mergedSection += `${n.comment}\n`;
    if (n.url) mergedSection += `🔗 ${n.url}\n`;
    if (n.image) mergedSection += `[画像あり]\n`;
  });

  base.content = (base.content || "") + mergedSection;

  merged.forEach(m => {
    if (!base.image && m.image) {
      base.image = m.image;
    }
    notes = notes.filter(n => n.id !== m.id);
    saveNotes(m.id, 'delete');
  });

  saveNotes(base.id, 'update');
  showToast(`${merged.length} 件のノートを正常に統合しました`, "success");
}

// ============================================================================
// ノート追加処理
// ============================================================================

export async function addNote() {
  const title = document.getElementById("noteTitle").value.trim();
  const content = document.getElementById("noteContent").value.trim();
  const imageInput = document.getElementById("textImageInput");
  const file = imageInput?.files[0];
  const imageTitle = document.getElementById("imageTitle").value.trim();
  const imageDesc = document.getElementById("imageDesc").value.trim();
  const isImportant = document.getElementById("importantCheckbox").checked;

  const tagsInput = document.getElementById("noteTags").value.trim();
  const tags = tagsInput ? tagsInput.split(',').map(t => t.trim()).filter(t => t) : [];

  if (!title || (!content && !file)) {
    showToast("タイトルと本文、または画像を入力してください。", "warning");
    return;
  }

  const similar = notes.find(n => isSimilarNote({ title, content, type: "normal" }, n));
  if (similar) {
    const ok = await showConfirmDialog({
      title: '類似ノートの検知',
      message: '似たタイトルかつ内容が80%以上一致するノートが既に存在します。そのまま追加しますか？',
      confirmText: '追加する',
      isDanger: false
    });
    if (!ok) return;
  }

  let noteId = (currentUser && db) 
    ? push(ref(db, `users/${currentUser.uid}/notes`)).key 
    : 'local_' + Math.random().toString(36).substr(2, 9);

  let imageData = null;
  if (file) {
    try {
      imageData = await compressImageFile(file);
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const newNote = {
    id: noteId,
    type: "normal",
    title,
    content,
    image: imageData,
    imageTitle,
    imageDesc,
    isImportant,
    tags,
    reminder: null,
    date: new Date().toISOString()
  };

  notes.unshift(newNote);
  saveNotes(noteId, 'insert');

  // フォーム初期化 & 閉じる
  document.getElementById("noteTitle").value = "";
  document.getElementById("noteContent").value = "";
  if (imageInput) imageInput.value = "";
  const preview = document.getElementById("textImagePreview");
  if (preview) { preview.src = ""; preview.style.display = "none"; }
  document.getElementById("imageTitle").value = "";
  document.getElementById("imageDesc").value = "";
  document.getElementById("importantCheckbox").checked = false;
  document.getElementById("noteTags").value = "";
  toggleForm('textForm');

  showToast("ノートを追加しました", "success");
}

export async function addImageNote() {
  const fileInput = document.getElementById("imageFileInput");
  const file = fileInput?.files[0];
  const isImportant = document.getElementById("imageImportantCheckbox").checked;
  const imageTitle = document.getElementById("imageTitleInput").value.trim();
  const imageDesc = document.getElementById("imageDescInput").value.trim();

  if (!file) {
    showToast("画像を選択してください。", "warning");
    return;
  }

  const tagsInput = document.getElementById("imageTags").value.trim();
  const tags = tagsInput ? tagsInput.split(',').map(t => t.trim()).filter(t => t) : [];

  let imageData;
  try {
    imageData = await compressImageFile(file);
  } catch (err) {
    showToast(err.message, "error");
    return;
  }

  let noteId = (currentUser && db) 
    ? push(ref(db, `users/${currentUser.uid}/notes`)).key 
    : 'local_' + Math.random().toString(36).substr(2, 9);

  const newNote = {
    id: noteId,
    type: "image",
    image: imageData,
    imageTitle,
    imageDesc,
    isImportant,
    tags,
    date: new Date().toISOString()
  };

  notes.unshift(newNote);
  saveNotes(noteId, 'insert');

  fileInput.value = "";
  const preview = document.getElementById("imageFilePreview");
  if (preview) { preview.src = ""; preview.style.display = "none"; }
  document.getElementById("imageTitleInput").value = "";
  document.getElementById("imageDescInput").value = "";
  document.getElementById("imageTags").value = "";
  document.getElementById("imageImportantCheckbox").checked = false;
  toggleForm('imageForm');

  showToast("画像ノートを追加しました", "success");
}

export function saveExternalNote() {
  const title = document.getElementById("externalTitle").value.trim();
  const url = document.getElementById("externalUrl").value.trim();
  const comment = document.getElementById("externalComment").value.trim();
  const isImportant = document.getElementById("externalImportantCheckbox").checked;

  if (!title || !url) {
    showToast("タイトルとリンクURLは必須です。", "warning");
    return;
  }

  const safeUrl = sanitizeUrl(url);
  if (safeUrl === '#') {
    showToast("有効なWebリンク (http:// または https://) を入力してください。", "error");
    return;
  }

  const tagsInput = document.getElementById("externalTags").value.trim();
  const tags = tagsInput ? tagsInput.split(',').map(t => t.trim()).filter(t => t) : [];

  let noteId = (currentUser && db) 
    ? push(ref(db, `users/${currentUser.uid}/notes`)).key 
    : 'local_' + Math.random().toString(36).substr(2, 9);

  const newNote = {
    id: noteId,
    type: "external",
    title,
    url: safeUrl,
    comment,
    isImportant,
    tags,
    date: new Date().toISOString()
  };

  notes.unshift(newNote);
  saveNotes(noteId, 'insert');

  document.getElementById("externalTitle").value = "";
  document.getElementById("externalUrl").value = "";
  document.getElementById("externalComment").value = "";
  document.getElementById("externalTags").value = "";
  document.getElementById("externalImportantCheckbox").checked = false;
  toggleForm('externalForm');

  showToast("外部リンクを保存しました", "success");
}

export async function deleteNote(id) {
  const note = notes.find(n => n.id === id);
  const title = note?.title || note?.imageTitle || 'このノート';

  const ok = await showConfirmDialog({
    title: 'ノートの削除',
    message: `「${title}」を削除してもよろしいですか？この操作は取り消せません。`,
    confirmText: '削除する',
    isDanger: true
  });
  if (!ok) return;

  const index = notes.findIndex(n => n.id === id);
  if (index !== -1) {
    notes.splice(index, 1);
    saveNotes(id, 'delete');
    showToast("ノートを削除しました", "info");
  }
}

export function toggleImportant(id) {
  const note = notes.find(n => n.id === id);
  if (note) {
    note.isImportant = !note.isImportant;
    saveNotes(id, 'update');
    showToast(note.isImportant ? "⭐ 重要ノートに追加しました" : "重要マークを解除しました", "info");
  }
}

// ============================================================================
// ノート表示 & フィルタリング & ソート
// ============================================================================

export function renderFilteredNotes() {
  let filtered = [...notes];

  // 1. タイプ/重要フィルター
  if (currentFilterType === 'important') {
    filtered = filtered.filter(n => n.isImportant);
  } else if (currentFilterType === 'external') {
    filtered = filtered.filter(n => n.type === 'external');
  } else if (currentFilterType === 'image') {
    filtered = filtered.filter(n => n.type === 'image' || (n.type === 'normal' && n.image));
  }

  // 2. タグフィルター
  if (currentTagFilter) {
    filtered = filtered.filter(n => n.tags && n.tags.some(t => t.toLowerCase() === currentTagFilter.toLowerCase()));
  }

  // 3. キーワード検索フィルター
  if (currentSearchKeyword) {
    const kw = currentSearchKeyword.toLowerCase();
    filtered = filtered.filter(note => {
      const title = (note.title || note.imageTitle || '').toLowerCase();
      const content = (note.content || note.comment || note.imageDesc || '').toLowerCase();
      const tags = (note.tags ? note.tags.join(' ') : '').toLowerCase();
      return title.includes(kw) || content.includes(kw) || tags.includes(kw);
    });
  }

  // 4. ソート
  if (currentSortOption === 'date-desc') {
    filtered.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  } else if (currentSortOption === 'date-asc') {
    filtered.sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
  } else if (currentSortOption === 'title') {
    filtered.sort((a, b) => {
      const tA = (a.title || a.imageTitle || '').trim();
      const tB = (b.title || b.imageTitle || '').trim();
      return tA.localeCompare(tB, 'ja', { numeric: true });
    });
  }

  displayNotes(filtered);
}

export function displayNotes(notesToDisplay = notes) {
  const container = document.getElementById("notesContainer");
  if (!container) return;
  container.innerHTML = "";

  if (notesToDisplay.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📭</div>
        <div class="empty-text">該当するノートが見つかりませんでした</div>
        <button class="btn btn-secondary btn-sm" onclick="clearAllFilters()">フィルターをリセット</button>
      </div>
    `;
    updateProgress();
    return;
  }

  notesToDisplay.forEach((note) => {
    const card = document.createElement("div");
    card.id = `note-card-${note.id}`;
    card.className = "note-card" + (note.isImportant ? " important" : "");

    // 日時フォーマット
    const dateStr = note.date ? new Date(note.date).toLocaleDateString('ja-JP', {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    }) : '';

    // バッジ
    let badgeHtml = '';
    if (note.type === 'normal') {
      badgeHtml = `<span class="badge badge-text">📝 メモ</span>`;
    } else if (note.type === 'external') {
      badgeHtml = `<span class="badge badge-link">🔗 リンク</span>`;
    } else if (note.type === 'image') {
      badgeHtml = `<span class="badge badge-image">🖼️ 画像</span>`;
    }
    if (note.isImportant) {
      badgeHtml += `<span class="badge badge-important">⭐ 重要</span>`;
    }

    // タグ
    let tagsHtml = '';
    if (note.tags && note.tags.length > 0) {
      tagsHtml = `<div class="note-tag-list">${note.tags.map(t => 
        `<span class="tag-pill" data-action="filter-tag" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</span>`
      ).join('')}</div>`;
    }

    // リマインダーバッジ
    let reminderHtml = '';
    if (note.reminder?.enabled && note.reminder.timestamp) {
      const rDate = new Date(note.reminder.timestamp);
      const repeatText = note.reminder.repeat === 'daily' ? ' (毎日)' : note.reminder.repeat === 'weekly' ? ' (特定曜日)' : '';
      reminderHtml = `<div class="reminder-chip">⏰ ${rDate.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}${repeatText}</div>`;
    }

    // 本文コンテンツ
    let bodyHtml = '';
    if (note.type === 'normal') {
      bodyHtml = `
        <div class="note-card-title">${escapeHtml(note.title)}</div>
        <p class="note-content-text">${escapeHtml(note.content)}</p>
        ${note.image ? `<img src="${sanitizeImageSrc(note.image)}" class="note-image-preview" alt="添付画像" loading="lazy">` : ''}
        ${note.imageTitle ? `<p style="font-weight:600; font-size:13px; margin-top:6px;">${escapeHtml(note.imageTitle)}</p>` : ''}
        ${note.imageDesc ? `<p style="font-size:12px; color:var(--text-secondary);">${escapeHtml(note.imageDesc)}</p>` : ''}
      `;
    } else if (note.type === 'external') {
      const safeUrl = sanitizeUrl(note.url);
      bodyHtml = `
        <div class="note-card-title">${escapeHtml(note.title)}</div>
        <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="external-link-card">
          <span>🔗</span>
          <span style="flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(safeUrl)}</span>
          <span>↗</span>
        </a>
        ${note.comment ? `<p class="note-content-text" style="margin-top:8px;">${escapeHtml(note.comment)}</p>` : ''}
      `;
    } else if (note.type === 'image') {
      bodyHtml = `
        ${note.image ? `<img src="${sanitizeImageSrc(note.image)}" class="note-image-preview" alt="画像ノート" loading="lazy">` : ''}
        ${note.imageTitle ? `<div class="note-card-title" style="margin-top:8px;">${escapeHtml(note.imageTitle)}</div>` : ''}
        ${note.imageDesc ? `<p class="note-content-text">${escapeHtml(note.imageDesc)}</p>` : ''}
      `;
    }

    card.innerHTML = `
      <div>
        <div class="note-card-header">
          <div class="note-title-wrap">
            <div class="note-badge-row">${badgeHtml}</div>
          </div>
          <button class="star-toggle-btn ${note.isImportant ? 'active' : ''}" data-action="toggle-important" data-id="${note.id}" title="${note.isImportant ? '重要解除' : '重要マーク'}">★</button>
        </div>
        <div class="note-card-body">
          ${bodyHtml}
          ${tagsHtml}
          ${reminderHtml}
        </div>
      </div>
      <div class="note-card-footer">
        <span class="note-date">${escapeHtml(dateStr)}</span>
        <div class="note-actions">
          <button class="icon-btn" data-action="open-reminder" data-id="${note.id}" title="リマインダー設定">⏰</button>
          <button class="icon-btn" data-action="edit-note" data-id="${note.id}" title="編集">✏️</button>
          <button class="icon-btn" data-action="merge-note" data-id="${note.id}" title="類似ノートを統合">🔗</button>
          <button class="icon-btn icon-btn-danger" data-action="delete-note" data-id="${note.id}" title="削除">🗑️</button>
        </div>
      </div>
    `;

    container.appendChild(card);
  });

  updateProgress();
}

// イベントデリゲーションによる安全な操作ハンドリング
document.addEventListener('click', (e) => {
  const target = e.target.closest('[data-action]');
  if (!target) return;

  const action = target.getAttribute('data-action');
  const id = target.getAttribute('data-id');

  if (action === 'toggle-important') {
    toggleImportant(id);
  } else if (action === 'edit-note') {
    openEditModal('note', id);
  } else if (action === 'delete-note') {
    deleteNote(id);
  } else if (action === 'merge-note') {
    mergeSimilarNotes(id);
  } else if (action === 'open-reminder') {
    openReminderModal(id);
  } else if (action === 'filter-tag') {
    const tag = target.getAttribute('data-tag');
    filterByTag(tag);
  }
});

// ============================================================================
// 検索・フィルタリング制御
// ============================================================================

export function searchNotes() {
  const input = document.getElementById("noteSearch");
  const clearBtn = document.getElementById("searchClearBtn");
  currentSearchKeyword = input ? input.value.trim() : '';

  if (clearBtn) {
    clearBtn.style.display = currentSearchKeyword ? 'block' : 'none';
  }
  renderFilteredNotes();
}

export function clearSearch() {
  const input = document.getElementById("noteSearch");
  const clearBtn = document.getElementById("searchClearBtn");
  if (input) input.value = '';
  if (clearBtn) clearBtn.style.display = 'none';
  currentSearchKeyword = '';
  renderFilteredNotes();
}

export function setNoteFilter(type) {
  currentFilterType = type;
  document.querySelectorAll('.filter-pill').forEach(btn => btn.classList.remove('active'));

  if (type === 'all') document.getElementById('filterAll')?.classList.add('active');
  if (type === 'important') document.getElementById('filterImportant')?.classList.add('active');
  if (type === 'external') document.getElementById('filterLinks')?.classList.add('active');
  if (type === 'image') document.getElementById('filterImages')?.classList.add('active');

  renderFilteredNotes();
}

export function filterByTag(tag) {
  currentTagFilter = tag;
  const wrap = document.getElementById("activeTagFilterWrap");
  const name = document.getElementById("activeTagName");
  if (wrap && name) {
    wrap.style.display = 'flex';
    name.textContent = `#${tag}`;
  }
  renderFilteredNotes();
}

export function clearTagFilter() {
  currentTagFilter = null;
  const wrap = document.getElementById("activeTagFilterWrap");
  if (wrap) wrap.style.display = 'none';
  renderFilteredNotes();
}

export function clearAllFilters() {
  clearSearch();
  clearTagFilter();
  setNoteFilter('all');
}

export function handleSortChange(sortVal) {
  currentSortOption = sortVal;
  renderFilteredNotes();
}

// 互換性関数
export function filterNotes(onlyImportant = false) {
  setNoteFilter(onlyImportant ? 'important' : 'all');
}

export function searchByTag(tag = null) {
  if (typeof tag === 'string' && tag.trim()) {
    filterByTag(tag.trim());
    return;
  }
  const input = document.getElementById("tagSearchInput") || document.getElementById("noteSearch");
  if (input && input.value.trim()) {
    filterByTag(input.value.trim());
  }
}

// ============================================================================
// 進捗バー & ダッシュボード更新
// ============================================================================

export function updateProgress() {
  const totalNotes = notes.length;
  const importantNotes = notes.filter(n => n.isImportant).length;
  const notePercent = totalNotes > 0 ? Math.round((importantNotes / totalNotes) * 100) : 0;

  const metricTotalNotes = document.getElementById("metricTotalNotes");
  const metricImportantNotes = document.getElementById("metricImportantNotes");
  const noteProgressFill = document.getElementById("noteProgressFill");
  const noteProgressText = document.getElementById("noteProgressText");

  if (metricTotalNotes) metricTotalNotes.textContent = totalNotes;
  if (metricImportantNotes) metricImportantNotes.textContent = `⭐ ${importantNotes}件`;
  if (noteProgressFill) noteProgressFill.style.width = `${notePercent}%`;
  if (noteProgressText) noteProgressText.textContent = `重要ノート比率: ${notePercent}% (${importantNotes}/${totalNotes})`;

  // 目標トラッカーメトリクス
  let totalSubtasks = 0;
  let doneSubtasks = 0;
  goals.forEach(g => {
    if (g.subtasks) {
      totalSubtasks += g.subtasks.length;
      doneSubtasks += g.subtasks.filter(st => st.done).length;
    }
  });

  const goalPercent = totalSubtasks > 0 ? Math.round((doneSubtasks / totalSubtasks) * 100) : 0;
  const metricGoalTotal = document.getElementById("metricGoalTotal");
  const metricGoalPercent = document.getElementById("metricGoalPercent");
  const metricGoalFill = document.getElementById("metricGoalFill");
  const metricGoalDetails = document.getElementById("metricGoalDetails");

  if (metricGoalTotal) metricGoalTotal.textContent = goals.length;
  if (metricGoalPercent) metricGoalPercent.textContent = `${goalPercent}%`;
  if (metricGoalFill) metricGoalFill.style.width = `${goalPercent}%`;
  if (metricGoalDetails) metricGoalDetails.textContent = `${doneSubtasks} / ${totalSubtasks} サブタスク完了`;
}

// ============================================================================
// 目標トラッカー (Goals Tracker)
// ============================================================================

export function addGoal() {
  const title = document.getElementById("goalTitle").value.trim();
  const description = document.getElementById("goalDescription").value.trim();
  const deadline = document.getElementById("goalDeadline").value;
  const subtaskInput = document.getElementById("goalSubtasks").value.trim();

  if (!title) {
    showToast("目標タイトルを入力してください。", "warning");
    return;
  }

  const subtasks = subtaskInput 
    ? subtaskInput.split("、").map(t => ({ text: t.trim(), done: false })).filter(t => t.text)
    : [];

  let goalId = (currentUser && db) 
    ? push(ref(db, `users/${currentUser.uid}/goals`)).key 
    : 'local_' + Math.random().toString(36).substr(2, 9);

  const newGoal = { id: goalId, title, description, deadline, subtasks };
  goals.unshift(newGoal);
  saveGoals(goalId, 'insert');

  document.getElementById("goalTitle").value = "";
  document.getElementById("goalDescription").value = "";
  document.getElementById("goalDeadline").value = "";
  document.getElementById("goalSubtasks").value = "";
  toggleGoalForm();

  showToast("目標を追加しました", "success");
}

export function toggleSubtask(goalId, subIndex) {
  const goal = goals.find(g => g.id === goalId);
  if (goal && goal.subtasks && goal.subtasks[subIndex]) {
    goal.subtasks[subIndex].done = !goal.subtasks[subIndex].done;
    saveGoals(goalId, 'update');
  }
}

export async function deleteGoal(goalId) {
  const goal = goals.find(g => g.id === goalId);
  const title = goal?.title || 'この目標';

  const ok = await showConfirmDialog({
    title: '目標の削除',
    message: `「${title}」を削除してもよろしいですか？`,
    confirmText: '削除する',
    isDanger: true
  });
  if (!ok) return;

  const index = goals.findIndex(g => g.id === goalId);
  if (index !== -1) {
    goals.splice(index, 1);
    saveGoals(goalId, 'delete');
    showToast("目標を削除しました", "info");
  }
}

export function displayGoals() {
  const container = document.getElementById("goalsContainer");
  if (!container) return;
  container.innerHTML = "";

  if (goals.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🎯</div>
        <div class="empty-text">現在設定されている目標はありません</div>
      </div>
    `;
    return;
  }

  goals.forEach((goal) => {
    const div = document.createElement("div");
    div.id = `goal-card-${goal.id}`;
    div.className = "goal-card";

    const total = goal.subtasks ? goal.subtasks.length : 0;
    const done = goal.subtasks ? goal.subtasks.filter(t => t.done).length : 0;
    const progress = total ? Math.round((done / total) * 100) : 0;

    let deadlineBadgeHtml = '';
    if (goal.deadline) {
      const now = new Date();
      now.setHours(0, 0, 0, 0);
      const end = new Date(goal.deadline);
      end.setHours(0, 0, 0, 0);
      const diff = Math.ceil((end - now) / (1000 * 60 * 60 * 24));

      if (diff < 0) {
        deadlineBadgeHtml = `<span class="goal-deadline-badge danger">⚠️ 期限切れ (${Math.abs(diff)}日超過)</span>`;
      } else if (diff === 0) {
        deadlineBadgeHtml = `<span class="goal-deadline-badge warning">🔥 本日締切</span>`;
      } else if (diff <= 3) {
        deadlineBadgeHtml = `<span class="goal-deadline-badge warning">⏳ 残り ${diff} 日</span>`;
      } else {
        deadlineBadgeHtml = `<span class="goal-deadline-badge">📅 期日: ${goal.deadline}</span>`;
      }
    }

    const subtasksHtml = (goal.subtasks && goal.subtasks.length > 0) ? `
      <div class="subtasks-list">
        ${goal.subtasks.map((sub, idx) => `
          <label class="subtask-item ${sub.done ? 'done' : ''}">
            <input type="checkbox" onchange="toggleSubtask('${goal.id}', ${idx})" ${sub.done ? 'checked' : ''} />
            <span>${escapeHtml(sub.text)}</span>
          </label>
        `).join('')}
      </div>
    ` : '';

    div.innerHTML = `
      <div>
        <div style="display:flex; justify-content:space-between; align-items:flex-start;">
          <h3 class="goal-title">${escapeHtml(goal.title)}</h3>
          <div style="display:flex; gap:4px;">
            <button class="icon-btn" onclick="openEditModal('goal', '${goal.id}')" title="編集">✏️</button>
            <button class="icon-btn icon-btn-danger" onclick="deleteGoal('${goal.id}')" title="削除">🗑️</button>
          </div>
        </div>
        ${goal.description ? `<p class="goal-desc">${escapeHtml(goal.description)}</p>` : ''}
        ${deadlineBadgeHtml}
        ${subtasksHtml}
      </div>
      <div class="goal-progress-wrap">
        <div class="goal-progress-header">
          <span>進捗率</span>
          <span>${progress}% (${done}/${total})</span>
        </div>
        <div class="metric-progress">
          <div class="metric-progress-fill" style="width: ${progress}%;"></div>
        </div>
      </div>
    `;

    container.appendChild(div);
  });
}

// ============================================================================
// 編集モーダル管理
// ============================================================================

export function openEditModal(type, id) {
  const overlay = document.getElementById("editModalOverlay");
  const titleEl = document.getElementById("editModalTitle");
  const bodyEl = document.getElementById("editModalBody");
  const saveBtn = document.getElementById("editModalSaveBtn");
  if (!overlay || !bodyEl) return;

  if (type === 'note') {
    const note = notes.find(n => n.id === id);
    if (!note) return;

    titleEl.textContent = "ノートの編集";
    let fields = '';

    if (note.type === 'normal') {
      fields = `
        <div class="form-group">
          <label class="form-label">タイトル</label>
          <input id="modalEditTitle" value="${escapeHtml(note.title || '')}" />
        </div>
        <div class="form-group">
          <label class="form-label">内容</label>
          <textarea id="modalEditContent">${escapeHtml(note.content || '')}</textarea>
        </div>
        <div class="form-group">
          <label class="form-label">タグ (カンマ区切り)</label>
          <input id="modalEditTags" value="${escapeHtml(note.tags ? note.tags.join(',') : '')}" />
        </div>
        <div class="form-group">
          <label class="form-label">画像キャプション</label>
          <input id="modalEditImageTitle" value="${escapeHtml(note.imageTitle || '')}" />
        </div>
        <div class="form-group">
          <label class="form-label">画像説明文</label>
          <textarea id="modalEditImageDesc">${escapeHtml(note.imageDesc || '')}</textarea>
        </div>
      `;
    } else if (note.type === 'external') {
      fields = `
        <div class="form-group">
          <label class="form-label">タイトル</label>
          <input id="modalEditTitle" value="${escapeHtml(note.title || '')}" />
        </div>
        <div class="form-group">
          <label class="form-label">URLリンク</label>
          <input id="modalEditUrl" value="${escapeHtml(note.url || '')}" />
        </div>
        <div class="form-group">
          <label class="form-label">コメント</label>
          <textarea id="modalEditComment">${escapeHtml(note.comment || '')}</textarea>
        </div>
        <div class="form-group">
          <label class="form-label">タグ (カンマ区切り)</label>
          <input id="modalEditTags" value="${escapeHtml(note.tags ? note.tags.join(',') : '')}" />
        </div>
      `;
    } else if (note.type === 'image') {
      fields = `
        <div class="form-group">
          <label class="form-label">画像タイトル</label>
          <input id="modalEditImageTitle" value="${escapeHtml(note.imageTitle || '')}" />
        </div>
        <div class="form-group">
          <label class="form-label">画像説明</label>
          <textarea id="modalEditImageDesc">${escapeHtml(note.imageDesc || '')}</textarea>
        </div>
        <div class="form-group">
          <label class="form-label">タグ (カンマ区切り)</label>
          <input id="modalEditTags" value="${escapeHtml(note.tags ? note.tags.join(',') : '')}" />
        </div>
      `;
    }

    bodyEl.innerHTML = fields;
    overlay.style.display = 'flex';

    saveBtn.onclick = () => {
      if (note.type === 'normal') {
        note.title = document.getElementById("modalEditTitle").value.trim();
        note.content = document.getElementById("modalEditContent").value.trim();
        note.imageTitle = document.getElementById("modalEditImageTitle").value.trim();
        note.imageDesc = document.getElementById("modalEditImageDesc").value.trim();
      } else if (note.type === 'external') {
        note.title = document.getElementById("modalEditTitle").value.trim();
        note.url = sanitizeUrl(document.getElementById("modalEditUrl").value.trim());
        note.comment = document.getElementById("modalEditComment").value.trim();
      } else if (note.type === 'image') {
        note.imageTitle = document.getElementById("modalEditImageTitle").value.trim();
        note.imageDesc = document.getElementById("modalEditImageDesc").value.trim();
      }

      const tagsVal = document.getElementById("modalEditTags")?.value.trim();
      note.tags = tagsVal ? tagsVal.split(',').map(t => t.trim()).filter(t => t) : [];

      saveNotes(note.id, 'update');
      closeEditModal();
      showToast("ノートを更新しました", "success");
    };
  } else if (type === 'goal') {
    const goal = goals.find(g => g.id === id);
    if (!goal) return;

    titleEl.textContent = "目標の編集";
    const subtasksText = goal.subtasks ? goal.subtasks.map(st => st.text).join("、") : "";

    bodyEl.innerHTML = `
      <div class="form-group">
        <label class="form-label">目標タイトル</label>
        <input id="modalEditGoalTitle" value="${escapeHtml(goal.title || '')}" />
      </div>
      <div class="form-group">
        <label class="form-label">詳細</label>
        <textarea id="modalEditGoalDesc">${escapeHtml(goal.description || '')}</textarea>
      </div>
      <div class="form-group">
        <label class="form-label">期日</label>
        <input type="date" id="modalEditGoalDeadline" value="${escapeHtml(goal.deadline || '')}" />
      </div>
      <div class="form-group">
        <label class="form-label">サブタスク (「、」区切り)</label>
        <input id="modalEditGoalSubtasks" value="${escapeHtml(subtasksText)}" />
      </div>
    `;
    overlay.style.display = 'flex';

    saveBtn.onclick = () => {
      goal.title = document.getElementById("modalEditGoalTitle").value.trim();
      goal.description = document.getElementById("modalEditGoalDesc").value.trim();
      goal.deadline = document.getElementById("modalEditGoalDeadline").value;

      const subtasksRaw = document.getElementById("modalEditGoalSubtasks").value.trim();
      const newItems = subtasksRaw ? subtasksRaw.split("、").map(t => t.trim()).filter(t => t) : [];

      goal.subtasks = newItems.map(text => {
        const found = goal.subtasks ? goal.subtasks.find(st => st.text === text) : null;
        return { text, done: found ? found.done : false };
      });

      saveGoals(goal.id, 'update');
      closeEditModal();
      showToast("目標を更新しました", "success");
    };
  }
}

export function closeEditModal() {
  const overlay = document.getElementById("editModalOverlay");
  if (overlay) overlay.style.display = 'none';
}

// リマインダー設定モーダル
function openReminderModal(id) {
  const note = notes.find(n => n.id === id);
  if (!note) return;

  const overlay = document.getElementById("editModalOverlay");
  const titleEl = document.getElementById("editModalTitle");
  const bodyEl = document.getElementById("editModalBody");
  const saveBtn = document.getElementById("editModalSaveBtn");
  if (!overlay || !bodyEl) return;

  titleEl.textContent = `⏰ リマインダー設定: ${note.title || note.imageTitle || '無題'}`;

  const currentTs = note.reminder?.timestamp ? new Date(note.reminder.timestamp).toISOString().slice(0, 16) : '';
  const currentRepeat = note.reminder?.repeat || 'none';
  const weekdays = note.reminder?.weekdays || [];

  bodyEl.innerHTML = `
    <div class="form-group">
      <label class="form-label">通知日時</label>
      <input type="datetime-local" id="modalReminderTime" value="${currentTs}" />
    </div>
    <div class="form-group">
      <label class="form-label">繰り返しの設定</label>
      <select id="modalReminderRepeat">
        <option value="none" ${currentRepeat === 'none' ? 'selected' : ''}>なし (1回のみ)</option>
        <option value="daily" ${currentRepeat === 'daily' ? 'selected' : ''}>毎日同じ時刻</option>
        <option value="weekly" ${currentRepeat === 'weekly' ? 'selected' : ''}>指定した曜日</option>
      </select>
    </div>
    <div id="modalWeekdayGroup" class="form-group" style="display: ${currentRepeat === 'weekly' ? 'block' : 'none'};">
      <label class="form-label">曜日選択</label>
      <div style="display: flex; gap: 8px; flex-wrap: wrap;">
        ${['日', '月', '火', '水', '木', '金', '土'].map((name, d) => `
          <label class="checkbox-label" style="font-size: 13px;">
            <input type="checkbox" class="modal-weekday-cb" value="${d}" ${weekdays.includes(d) ? 'checked' : ''} />
            <span>${name}</span>
          </label>
        `).join('')}
      </div>
    </div>
    ${note.reminder?.enabled ? `
      <div style="margin-top: 10px;">
        <button type="button" id="modalBtnCancelReminder" class="btn btn-danger btn-sm">リマインダーを解除する</button>
      </div>
    ` : ''}
  `;

  document.getElementById("modalReminderRepeat")?.addEventListener('change', (e) => {
    const wg = document.getElementById("modalWeekdayGroup");
    if (wg) wg.style.display = e.target.value === 'weekly' ? 'block' : 'none';
  });

  const cancelReminderBtn = document.getElementById("modalBtnCancelReminder");
  if (cancelReminderBtn) {
    cancelReminderBtn.onclick = () => {
      note.reminder = { enabled: false };
      saveNotes(id, 'update');
      closeEditModal();
      showToast("リマインダーを解除しました", "info");
    };
  }

  overlay.style.display = 'flex';

  saveBtn.onclick = () => {
    const dtVal = document.getElementById("modalReminderTime").value;
    if (!dtVal) {
      showToast("通知日時を選択してください。", "warning");
      return;
    }
    const timestamp = new Date(dtVal).getTime();
    if (isNaN(timestamp)) {
      showToast("無効な日時です。", "error");
      return;
    }

    const repeat = document.getElementById("modalReminderRepeat").value;
    const selectedWeekdays = [];
    document.querySelectorAll('.modal-weekday-cb:checked').forEach(cb => {
      selectedWeekdays.push(parseInt(cb.value));
    });

    note.reminder = {
      enabled: true,
      timestamp,
      repeat,
      weekdays: selectedWeekdays
    };

    saveNotes(id, 'update');
    closeEditModal();

    if (Notification && Notification.permission === "default") {
      Notification.requestPermission();
    }
    showToast("リマインダーを設定しました", "success");
  };
}

// ============================================================================
// 現在時刻 & リマインダー監視 (非ブロッキング)
// ============================================================================

export function updateCurrentTime() {
  const now = new Date();
  const year = now.getFullYear();
  const month = (now.getMonth() + 1).toString().padStart(2, '0');
  const date = now.getDate().toString().padStart(2, '0');
  const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
  const day = dayNames[now.getDay()];
  const hours = now.getHours().toString().padStart(2, '0');
  const minutes = now.getMinutes().toString().padStart(2, '0');
  const formatted = `${year}/${month}/${date} (${day}) ${hours}:${minutes}`;

  const timeEl = document.getElementById("currentTimeDisplay");
  if (timeEl) {
    timeEl.textContent = `現在時刻：${formatted}`;
  }
}

const reminderSound = new Audio('alarm.mp3');
reminderSound.load();

function playAlarm() {
  reminderSound.currentTime = 0;
  reminderSound.play().catch(e => console.log("アラーム再生失敗:", e));
}

function checkReminders() {
  const now = Date.now();

  notes.forEach((note) => {
    if (!note.reminder?.enabled || !note.reminder.timestamp) return;

    if (now >= note.reminder.timestamp) {
      const originalTimestamp = note.reminder.timestamp;
      const title = note.title || note.imageTitle || 'リマインダー通知';
      const desc = note.content || note.comment || note.imageDesc || '設定したリマインダー時刻になりました。';

      // 多重発火を防ぐため次回時刻を更新
      if (note.reminder.repeat === 'daily') {
        let nextTime = originalTimestamp;
        while (nextTime <= now) nextTime += 86400000;
        note.reminder.timestamp = nextTime;
      } else if (note.reminder.repeat === 'weekly') {
        if (!note.reminder.weekdays || note.reminder.weekdays.length === 0) {
          note.reminder.enabled = false;
        } else {
          const next = new Date(originalTimestamp);
          next.setDate(next.getDate() + 1);
          while (next.getTime() <= now || !note.reminder.weekdays.includes(next.getDay())) {
            next.setDate(next.getDate() + 1);
          }
          note.reminder.timestamp = next.getTime();
        }
      } else {
        note.reminder.enabled = false;
      }

      saveNotes(note.id, 'update');

      // アラーム音と非同期トースト通知
      playAlarm();
      showToast(`⏰ リマインダー: ${title}`, "warning", 6000);

      // Web Notification API
      if (window.Notification && Notification.permission === "granted") {
        try {
          new Notification(`リマインダー: ${title}`, { body: desc, icon: '🦊' });
        } catch (e) {
          console.error("Notification API failed:", e);
        }
      }
    }
  });
}

// ============================================================================
// ポモドーロタイマー
// ============================================================================

let workMinutes = 25;
let breakMinutes = 5;
let timer = null;
let remainingSeconds = workMinutes * 60;
let isWork = true;
let isRunning = false;

function updateTimerDisplay() {
  const timerDisplay = document.getElementById("timerDisplay");
  const metricTimerDigits = document.getElementById("metricTimerDigits");
  const minutes = Math.floor(remainingSeconds / 60).toString().padStart(2, "0");
  const seconds = (remainingSeconds % 60).toString().padStart(2, "0");
  const timeStr = `${minutes}:${seconds}`;

  if (timerDisplay) timerDisplay.textContent = timeStr;
  if (metricTimerDigits) metricTimerDigits.textContent = timeStr;
}

function updateTimerStatus(statusText, badgeClass) {
  const timerStatus = document.getElementById("timerStatus");
  const metricTimerBadge = document.getElementById("metricTimerBadge");

  if (timerStatus) {
    timerStatus.textContent = statusText;
    timerStatus.className = `timer-phase-badge ${badgeClass}`;
  }
  if (metricTimerBadge) {
    metricTimerBadge.textContent = statusText;
  }
}

function switchPomodoroPhase() {
  const workAudio = document.getElementById("workEndAudio");
  const breakAudio = document.getElementById("breakEndAudio");

  if (isWork) {
    if (breakAudio) breakAudio.play().catch(e => console.log("音声再生失敗:", e));
    remainingSeconds = breakMinutes * 60;
    isWork = false;
    updateTimerStatus("休憩中", "phase-break");
    showToast("作業時間が終了しました！ひと息入れましょう ☕", "info", 5000);
  } else {
    if (workAudio) workAudio.play().catch(e => console.log("音声再生失敗:", e));
    remainingSeconds = workMinutes * 60;
    isWork = true;
    updateTimerStatus("作業中", "phase-work");
    showToast("休憩が終了しました！作業を再開しましょう 🎯", "success", 5000);
  }
}

function timerTick() {
  if (remainingSeconds > 0) {
    remainingSeconds--;
    updateTimerDisplay();
  } else {
    switchPomodoroPhase();
    updateTimerDisplay();
  }
}

export function setTimerPreset(work, rest) {
  if (isRunning) return showToast("タイマーを一時停止またはリセットしてからプリセットを選択してください。", "warning");
  workMinutes = work;
  breakMinutes = rest;
  const workInput = document.getElementById("workTime");
  const breakInput = document.getElementById("breakTime");
  if (workInput) workInput.value = work;
  if (breakInput) breakInput.value = rest;
  remainingSeconds = workMinutes * 60;
  isWork = true;
  updateTimerDisplay();
  updateTimerStatus("作業中", "phase-work");
  showToast(`プリセットを設定しました: ${work}分作業 / ${rest}分休憩`, "info");
}

// ============================================================================
// タブ切り替え & UI トグル
// ============================================================================

export function switchMainTab(tabName) {
  const tabs = ['notes', 'goals', 'pomodoro', 'search'];
  tabs.forEach(tab => {
    const capitalized = tab.charAt(0).toUpperCase() + tab.slice(1);
    const btn = document.getElementById(`navTab${capitalized}`);
    const section = document.getElementById(`section${capitalized}`);

    if (tab === tabName) {
      if (btn) btn.classList.add('active');
      if (section) section.style.display = 'block';
    } else {
      if (btn) btn.classList.remove('active');
      if (section) section.style.display = 'none';
    }
  });
}

export function toggleForm(id) {
  const formMap = [
    { formId: 'textForm', btnId: 'btnTriggerText' },
    { formId: 'imageForm', btnId: 'btnTriggerImage' },
    { formId: 'externalForm', btnId: 'btnTriggerExternal' }
  ];

  const targetForm = document.getElementById(id);
  const isTargetAlreadyActive = targetForm ? targetForm.classList.contains('active') : false;

  formMap.forEach(item => {
    const formEl = document.getElementById(item.formId);
    const btnEl = document.getElementById(item.btnId);

    if (item.formId === id) {
      if (isTargetAlreadyActive) {
        formEl?.classList.remove('active');
        btnEl?.classList.remove('active');
      } else {
        formEl?.classList.add('active');
        btnEl?.classList.add('active');
      }
    } else {
      formEl?.classList.remove('active');
      btnEl?.classList.remove('active');
    }
  });
}

export function toggleGoalForm() {
  const form = document.getElementById("goalForm");
  if (form) form.classList.toggle('active');
}

// ============================================================================
// Webナレッジ検索
// ============================================================================

export function performWebSearch() {
  const input = document.getElementById("webSearchInput");
  const query = input ? input.value.trim() : '';
  if (!query) {
    showToast("検索キーワードを入力してください。", "warning");
    return;
  }
  const url = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
  window.open(url, "_blank", "noopener,noreferrer");
}

// ============================================================================
// 認証アクション (ログイン / 新規登録 / ログアウト)
// ============================================================================

const showAuthMessage = (msg, isError = true) => {
  const div = document.getElementById('message');
  if (div) {
    div.className = isError ? 'auth-msg error' : 'auth-msg success';
    div.textContent = msg;
  }
};

export const signUp = async () => {
  const emailInput = document.getElementById("email");
  const passwordInput = document.getElementById("password");
  const email = emailInput?.value.trim();
  const password = passwordInput?.value;

  if (!email || !password) {
    showAuthMessage("メールアドレスとパスワードを入力してください。", true);
    return;
  }
  if (password.length < 6) {
    showAuthMessage("パスワードは6文字以上で設定してください。", true);
    return;
  }

  try {
    await createUserWithEmailAndPassword(auth, email, password);
    showAuthMessage("アカウント作成に成功しました！ログインしています...", false);
  } catch (e) {
    showAuthMessage(getAuthErrorMessage(e.code) || e.message, true);
  }
};

export const login = async () => {
  const emailInput = document.getElementById("email");
  const passwordInput = document.getElementById("password");
  const email = emailInput?.value.trim();
  const password = passwordInput?.value;

  if (!email || !password) {
    showAuthMessage("メールアドレスとパスワードを入力してください。", true);
    return;
  }

  try {
    await signInWithEmailAndPassword(auth, email, password);
    showAuthMessage("ログイン成功！", false);
  } catch (e) {
    showAuthMessage(getAuthErrorMessage(e.code) || e.message, true);
  }
};

export const logout = async () => {
  const ok = await showConfirmDialog({
    title: 'ログアウトの確認',
    message: 'ログアウトしますか？端末内の個人データは安全にクリアされます。',
    confirmText: 'ログアウト',
    isDanger: false
  });
  if (!ok) return;

  try {
    if (unsubscribeNotes) { unsubscribeNotes(); unsubscribeNotes = null; }
    if (unsubscribeGoals) { unsubscribeGoals(); unsubscribeGoals = null; }

    await signOut(auth);
    currentUser = null;
    notes = [];
    goals = [];
    localStorage.removeItem("notes");
    localStorage.removeItem("goals");

    renderFilteredNotes();
    displayGoals();
    updateProgress();
    showToast("安全にログアウトしました", "info");
  } catch (e) {
    showToast("ログアウトに失敗しました: " + e.message, "error");
  }
};

// ============================================================================
// DOMロード時の初期化
// ============================================================================

document.addEventListener('DOMContentLoaded', () => {
  // 認証タブ切り替え
  const tabLogin = document.getElementById("authTabLogin");
  const tabSignup = document.getElementById("authTabSignup");
  const authSubmitBtn = document.getElementById("authSubmitBtn");
  let isSignupMode = false;

  if (tabLogin && tabSignup && authSubmitBtn) {
    tabLogin.onclick = () => {
      isSignupMode = false;
      tabLogin.classList.add('active');
      tabSignup.classList.remove('active');
      authSubmitBtn.textContent = 'ログイン';
      document.getElementById('message').style.display = 'none';
    };
    tabSignup.onclick = () => {
      isSignupMode = true;
      tabSignup.classList.add('active');
      tabLogin.classList.remove('active');
      authSubmitBtn.textContent = 'アカウント新規登録';
      document.getElementById('message').style.display = 'none';
    };
    authSubmitBtn.onclick = () => {
      if (isSignupMode) signUp();
      else login();
    };

    const authForm = document.getElementById("authForm");
    if (authForm) {
      authForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (isSignupMode) signUp();
        else login();
      });
    }
  }

  // パスワード表示トグル
  const btnTogglePassword = document.getElementById("btnTogglePassword");
  const passwordInput = document.getElementById("password");
  if (btnTogglePassword && passwordInput) {
    btnTogglePassword.onclick = () => {
      const isPassword = passwordInput.type === 'password';
      passwordInput.type = isPassword ? 'text' : 'password';
      btnTogglePassword.textContent = isPassword ? '🙈' : '👁️';
    };
  }

  // 画像ファイル入力のライブプレビュー
  const textImageInput = document.getElementById("textImageInput");
  const textImagePreview = document.getElementById("textImagePreview");
  if (textImageInput && textImagePreview) {
    textImageInput.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (file) {
        try {
          const previewUrl = await compressImageFile(file, 600, 600, 0.7);
          textImagePreview.src = previewUrl;
          textImagePreview.style.display = 'block';
        } catch (err) {
          showToast(err.message, 'warning');
        }
      } else {
        textImagePreview.src = '';
        textImagePreview.style.display = 'none';
      }
    });
  }

  const imageFileInput = document.getElementById("imageFileInput");
  const imageFilePreview = document.getElementById("imageFilePreview");
  if (imageFileInput && imageFilePreview) {
    imageFileInput.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (file) {
        try {
          const previewUrl = await compressImageFile(file, 600, 600, 0.7);
          imageFilePreview.src = previewUrl;
          imageFilePreview.style.display = 'block';
        } catch (err) {
          showToast(err.message, 'warning');
        }
      } else {
        imageFilePreview.src = '';
        imageFilePreview.style.display = 'none';
      }
    });
  }

  // ポモドーロタイマーのイベントリスナー
  const startPauseBtn = document.getElementById("startPauseBtn");
  const resetBtn = document.getElementById("resetBtn");

  if (startPauseBtn) {
    startPauseBtn.addEventListener("click", () => {
      const workInput = document.getElementById("workTime");
      const breakInput = document.getElementById("breakTime");
      const inputWork = workInput ? (parseInt(workInput.value) || 25) : 25;
      const inputBreak = breakInput ? (parseInt(breakInput.value) || 5) : 5;

      if (!isRunning && (workMinutes !== inputWork || breakMinutes !== inputBreak)) {
        workMinutes = inputWork;
        breakMinutes = inputBreak;
        remainingSeconds = isWork ? workMinutes * 60 : breakMinutes * 60;
        updateTimerDisplay();
      }

      if (!isRunning) {
        timer = setInterval(timerTick, 1000);
        isRunning = true;
        startPauseBtn.textContent = "一時停止";
        startPauseBtn.className = "btn btn-secondary";
        updateTimerStatus(isWork ? "作業中" : "休憩中", isWork ? "phase-work" : "phase-break");
      } else {
        clearInterval(timer);
        isRunning = false;
        startPauseBtn.textContent = "再開";
        startPauseBtn.className = "btn btn-primary";
        updateTimerStatus("一時停止中", "phase-paused");
      }
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      clearInterval(timer);
      isRunning = false;
      isWork = true;
      const workInput = document.getElementById("workTime");
      const breakInput = document.getElementById("breakTime");
      workMinutes = workInput ? (parseInt(workInput.value) || 25) : 25;
      breakMinutes = breakInput ? (parseInt(breakInput.value) || 5) : 5;
      remainingSeconds = workMinutes * 60;
      updateTimerDisplay();
      updateTimerStatus("待機中", "phase-work");
      if (startPauseBtn) {
        startPauseBtn.textContent = "スタート";
        startPauseBtn.className = "btn btn-primary";
      }
    });
  }

  // 時計更新
  updateCurrentTime();
  setInterval(updateCurrentTime, 10000);

  // 初期レンダリング
  updateTimerDisplay();
  renderFilteredNotes();
  displayGoals();
  updateProgress();

  // リマインダー監視 (5秒間隔)
  setInterval(checkReminders, 5000);
});

// HTML の inline 呼び出しとの後方互換性担保
window.signUp = signUp;
window.login = login;
window.logout = logout;
window.switchMainTab = switchMainTab;
window.toggleForm = toggleForm;
window.toggleGoalForm = toggleGoalForm;
window.addNote = addNote;
window.addImageNote = addImageNote;
window.saveExternalNote = saveExternalNote;
window.deleteNote = deleteNote;
window.toggleImportant = toggleImportant;
window.mergeSimilarNotes = mergeSimilarNotes;
window.searchNotes = searchNotes;
window.clearSearch = clearSearch;
window.setNoteFilter = setNoteFilter;
window.filterByTag = filterByTag;
window.clearTagFilter = clearTagFilter;
window.clearAllFilters = clearAllFilters;
window.handleSortChange = handleSortChange;
window.searchByTag = searchByTag;
window.filterNotes = filterNotes;
window.displayNotes = displayNotes;
window.performWebSearch = performWebSearch;
window.addGoal = addGoal;
window.deleteGoal = deleteGoal;
window.toggleSubtask = toggleSubtask;
window.displayGoals = displayGoals;
window.openEditModal = openEditModal;
window.closeEditModal = closeEditModal;
window.setTimerPreset = setTimerPreset;
