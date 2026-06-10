import { initializeApp } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-app.js";
import { getAuth, onAuthStateChanged, 
         createUserWithEmailAndPassword, 
         signInWithEmailAndPassword, 
         signOut } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-auth.js";
import { getDatabase, ref, set, onValue, push, update, remove } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-database.js";
import { firebaseConfig } from "./config.js";

// Firebase 初期化
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

let currentUser = null;
let unsubscribeNotes = null;
let unsubscribeGoals = null;
let activeEditNoteId = null;
let activeEditGoalId = null;

// LocalStorage からの安全なデータ読込
let notes = [];
try {
  notes = JSON.parse(localStorage.getItem("notes")) || [];
  if (!Array.isArray(notes)) notes = [];
  // IDのない古いデータにIDを付与
  notes.forEach(note => {
    if (!note.id) {
      note.id = 'local_' + Math.random().toString(36).substr(2, 9);
    }
  });
} catch (e) {
  console.error("LocalStorage notes parse error:", e);
  notes = [];
}

let goals = [];
try {
  goals = JSON.parse(localStorage.getItem("goals")) || [];
  if (!Array.isArray(goals)) goals = [];
  goals.forEach(goal => {
    if (!goal.id) {
      goal.id = 'local_' + Math.random().toString(36).substr(2, 9);
    }
  });
} catch (e) {
  console.error("LocalStorage goals parse error:", e);
  goals = [];
}

// 認証系のUIメッセージ出力
const showMessage = (msg, color="green") => {
  const div = document.getElementById('message');
  if (div) {
    div.style.color = color;
    div.innerText = msg;
  }
};

// ログイン状態の変化を監視
onAuthStateChanged(auth, async (user) => {
  currentUser = user || null;
  const authContainer = document.getElementById("auth-container");
  const appEl = document.getElementById("app");

  if (currentUser) {
    if (authContainer) authContainer.style.display = "none";
    if (appEl) appEl.style.display = "block";
    
    // ログイン成功時にローカルの未同期データを Firebase にマージ
    await syncLocalDataToFirebase();
    
    // ユーザー別のデータを Firebase から読込監視
    loadNotesFromFirebase();
    loadGoalsFromFirebase();
  } else {
    if (unsubscribeNotes) {
      unsubscribeNotes();
      unsubscribeNotes = null;
    }
    if (unsubscribeGoals) {
      unsubscribeGoals();
      unsubscribeGoals = null;
    }
    if (authContainer) authContainer.style.display = "block";
    if (appEl) appEl.style.display = "none";
    displayNotes();
    displayGoals();
  }
});

// ローカル未同期データの Firebase 同期 (マージ処理)
async function syncLocalDataToFirebase() {
  if (!currentUser || !db) return;

  const unsyncedNotes = notes.filter(n => !n.id || n.id.startsWith('local_'));
  const unsyncedGoals = goals.filter(g => !g.id || g.id.startsWith('local_'));

  if (unsyncedNotes.length > 0 || unsyncedGoals.length > 0) {
    console.log(`未同期のデータを検出しました。同期を開始します... (ノート: ${unsyncedNotes.length} 件, 目標: ${unsyncedGoals.length} 件)`);
  }

  // ノートの同期
  for (const note of unsyncedNotes) {
    const oldId = note.id;
    try {
      const notesRef = ref(db, `users/${currentUser.uid}/notes`);
      const newRef = push(notesRef);
      const newId = newRef.key;

      note.id = newId;
      await set(newRef, note);

      notes = notes.filter(n => n.id !== oldId);
      notes.push(note);
    } catch (e) {
      console.error(`ノート (${oldId}) の同期に失敗しました:`, e);
    }
  }

  // 目標の同期
  for (const goal of unsyncedGoals) {
    const oldId = goal.id;
    try {
      const goalsRef = ref(db, `users/${currentUser.uid}/goals`);
      const newRef = push(goalsRef);
      const newId = newRef.key;

      goal.id = newId;
      await set(newRef, goal);

      goals = goals.filter(g => g.id !== oldId);
      goals.push(goal);
    } catch (e) {
      console.error(`目標 (${oldId}) の同期に失敗しました:`, e);
    }
  }

  // 同期後 LocalStorage 更新
  try {
    localStorage.setItem("notes", JSON.stringify(notes));
    localStorage.setItem("goals", JSON.stringify(goals));
  } catch (e) {
    console.error("同期後のLocalStorage保存に失敗しました:", e);
  }
}

// 保存処理（個別更新）
function saveNotes(noteId = null, action = 'update') {
  try {
    localStorage.setItem("notes", JSON.stringify(notes));
  } catch (error) {
    console.error("LocalStorage保存エラー:", error);
    if (error.name === 'QuotaExceededError') {
      alert("ローカルストレージの容量制限を超えました。ログインしてクラウドに保存するか、不要な画像を削除してください。");
      return;
    }
  }

  displayNotes();

  if (currentUser && db) {
    if (noteId) {
      const noteRef = ref(db, `users/${currentUser.uid}/notes/${noteId}`);
      if (action === 'delete') {
        remove(noteRef)
          .then(() => console.log(`Firebaseからノート ${noteId} を削除しました`))
          .catch(error => console.error("Firebase削除エラー:", error));
      } else {
        const note = notes.find(n => n.id === noteId);
        if (note) {
          set(noteRef, note)
            .then(() => console.log(`Firebaseにノート ${noteId} を保存しました`))
            .catch(error => console.error("Firebase保存エラー:", error));
        }
      }
    } else {
      // 一括更新用フォールバック
      const notesRef = ref(db, `users/${currentUser.uid}/notes`);
      const notesObj = {};
      notes.forEach(n => {
        if (n.id) notesObj[n.id] = n;
      });
      set(notesRef, notesObj)
        .then(() => console.log("Firebaseにノート一覧を全同期しました"))
        .catch(error => console.error("Firebase全同期エラー:", error));
    }
  }

  // リマインダーチェック初期化
  if (!reminderIntervalSet) {
    reminderIntervalSet = true;
    setInterval(checkReminders, 1000);
  }

  if (Notification && Notification.permission === "default") {
    Notification.requestPermission();
  }
}

function saveGoals(goalId = null, action = 'update') {
  try {
    localStorage.setItem("goals", JSON.stringify(goals));
  } catch (error) {
    console.error("LocalStorage目標保存エラー:", error);
  }

  displayGoals();

  if (currentUser && db) {
    if (goalId) {
      const goalRef = ref(db, `users/${currentUser.uid}/goals/${goalId}`);
      if (action === 'delete') {
        remove(goalRef)
          .then(() => console.log(`Firebaseから目標 ${goalId} を削除しました`))
          .catch(error => console.error("Firebase目標削除エラー:", error));
      } else {
        const goal = goals.find(g => g.id === goalId);
        if (goal) {
          set(goalRef, goal)
            .then(() => console.log(`Firebaseに目標 ${goalId} を保存しました`))
            .catch(error => console.error("Firebase目標保存エラー:", error));
        }
      }
    } else {
      // 一括更新用フォールバック
      const goalsRef = ref(db, `users/${currentUser.uid}/goals`);
      const goalsObj = {};
      goals.forEach(g => {
        if (g.id) goalsObj[g.id] = g;
      });
      set(goalsRef, goalsObj)
        .then(() => console.log("Firebaseに目標一覧を全同期しました"))
        .catch(error => console.error("Firebase目標全同期エラー:", error));
    }
  }
}

// Firebase から読込
function loadNotesFromFirebase() {
  if (!currentUser || !db) return;
  if (unsubscribeNotes) {
    unsubscribeNotes();
    unsubscribeNotes = null;
  }
  const notesRef = ref(db, `users/${currentUser.uid}/notes`);
  unsubscribeNotes = onValue(notesRef, (snap) => {
    const data = snap.val();
    notes = [];
    if (data) {
      if (Array.isArray(data)) {
        // 旧仕様（配列保存）互換処理
        data.forEach((item, index) => {
          if (item) {
            notes.push({ id: item.id || `old_${index}`, ...item });
          }
        });
      } else if (typeof data === 'object') {
        Object.keys(data).forEach(key => {
          notes.push({ id: key, ...data[key] });
        });
      }
    }
    try {
      localStorage.setItem("notes", JSON.stringify(notes));
    } catch (e) {
      console.error("LocalStorage同期保存失敗:", e);
    }
    displayNotes();
  }, (error) => {
    console.error("Firebaseノート読込エラー:", error);
  });
}

function loadGoalsFromFirebase() {
  if (!currentUser || !db) return;
  if (unsubscribeGoals) {
    unsubscribeGoals();
    unsubscribeGoals = null;
  }
  const goalsRef = ref(db, `users/${currentUser.uid}/goals`);
  unsubscribeGoals = onValue(goalsRef, (snap) => {
    const data = snap.val();
    goals = [];
    if (data) {
      if (Array.isArray(data)) {
        data.forEach((item, index) => {
          if (item) {
            goals.push({ id: item.id || `old_${index}`, ...item });
          }
        });
      } else if (typeof data === 'object') {
        Object.keys(data).forEach(key => {
          goals.push({ id: key, ...data[key] });
        });
      }
    }
    try {
      localStorage.setItem("goals", JSON.stringify(goals));
    } catch (e) {
      console.error("LocalStorage目標同期保存失敗:", e);
    }
    displayGoals();
  }, (error) => {
    console.error("Firebase目標読込エラー:", error);
  });
}

// 類似度比較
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

      if ((base.image && !target.image) || (!base.image && target.image)) {
        return titleMatch && contentMatch;
      }
    }
    return false;
  }

  if (base.type === "normal") {
    const titleMatch = base.title && target.title &&
      (base.title.toLowerCase().includes(target.title.toLowerCase()) ||
       target.title.toLowerCase().includes(base.title.toLowerCase()));

    const contentMatch = similarity(base.content, target.content) >= contentThreshold;

    if (base.image && target.image) {
      return base.image === target.image && titleMatch && contentMatch;
    } else {
      return titleMatch && contentMatch;
    }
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

// ノート追加
function addNote() {
  const title = document.getElementById("noteTitle").value;
  const content = document.getElementById("noteContent").value;
  const imageInput = document.getElementById("textImageInput");
  const file = imageInput.files[0];
  const imageTitle = document.getElementById("imageTitle").value;
  const imageDesc = document.getElementById("imageDesc").value;
  const isImportant = document.getElementById("importantCheckbox").checked;

  const tagsInput = document.getElementById("noteTags").value;
  const tags = tagsInput ? tagsInput.split(',').map(t => t.trim()).filter(t => t) : [];

  if (!title || (!content && !file)) return alert("タイトルと内容または画像は必須です。");

  const similar = notes.find(n => isSimilarNote({title, content, type:"normal"}, n));
  if (similar && !confirm("タイトルが似ていて内容が80%以上一致するノートがあります。追加しますか？")) return;

  let noteId;
  if (currentUser && db) {
    try {
      noteId = push(ref(db, `users/${currentUser.uid}/notes`)).key;
    } catch (e) {
      noteId = 'local_' + Math.random().toString(36).substr(2, 9);
    }
  } else {
    noteId = 'local_' + Math.random().toString(36).substr(2, 9);
  }

  const newNote = { id: noteId, type: "normal", title, content, imageTitle, imageDesc, isImportant, tags, reminder: null, date: new Date().toISOString() };

  const clearForm = () => {
    document.getElementById("noteTitle").value = "";
    document.getElementById("noteContent").value = "";
    imageInput.value = "";
    document.getElementById("imageTitle").value = "";
    document.getElementById("imageDesc").value = "";
    document.getElementById("importantCheckbox").checked = false;
    document.getElementById("noteTags").value = "";
  };

  if (file) {
    const reader = new FileReader();
    reader.onload = function (e) {
      newNote.image = e.target.result;
      notes.push(newNote);
      saveNotes(noteId, 'insert');
      clearForm();
    };
    reader.onerror = () => alert("ファイルの読み込みに失敗しました。");
    reader.readAsDataURL(file);
  } else {
    notes.push(newNote);
    saveNotes(noteId, 'insert');
    clearForm();
  }
}

// 外部リンクノート追加
function saveExternalNote() {
  const title = document.getElementById("externalTitle").value;
  const url = document.getElementById("externalUrl").value;
  const comment = document.getElementById("externalComment").value;
  const isImportant = document.getElementById("externalImportantCheckbox").checked;

  if (!title || !url) return alert("タイトルとURLは必須です。");

  const tagsInput = document.getElementById("externalTags").value;
  const tags = tagsInput ? tagsInput.split(',').map(t => t.trim()).filter(t => t) : [];

  let noteId;
  if (currentUser && db) {
    try {
      noteId = push(ref(db, `users/${currentUser.uid}/notes`)).key;
    } catch (e) {
      noteId = 'local_' + Math.random().toString(36).substr(2, 9);
    }
  } else {
    noteId = 'local_' + Math.random().toString(36).substr(2, 9);
  }

  const newNote = { id: noteId, type: "external", title, url, comment, isImportant, tags, date: new Date().toISOString() };
  notes.push(newNote);
  saveNotes(noteId, 'insert');

  document.getElementById("externalTitle").value = "";
  document.getElementById("externalUrl").value = "";
  document.getElementById("externalComment").value = "";
  document.getElementById("externalTags").value = "";
  document.getElementById("externalImportantCheckbox").checked = false;
}

// 画像ノート追加
function addImageNote() {
  const fileInput = document.getElementById("imageFileInput");
  const file = fileInput.files[0];
  const isImportant = document.getElementById("imageImportantCheckbox").checked;
  if (!file) return alert("画像を選択してください。");

  const tagsInput = document.getElementById("imageTags").value;
  const tags = tagsInput ? tagsInput.split(',').map(t => t.trim()).filter(t => t) : [];

  let noteId;
  if (currentUser && db) {
    try {
      noteId = push(ref(db, `users/${currentUser.uid}/notes`)).key;
    } catch (e) {
      noteId = 'local_' + Math.random().toString(36).substr(2, 9);
    }
  } else {
    noteId = 'local_' + Math.random().toString(36).substr(2, 9);
  }

  const reader = new FileReader();
  reader.onload = function(e) {
    const newNote = {
      id: noteId,
      type: "image",
      image: e.target.result,
      imageTitle: document.getElementById("imageTitleInput").value, 
      imageDesc: document.getElementById("imageDescInput").value,  
      isImportant: isImportant,
      tags,
      date: new Date().toISOString()
    };
    notes.push(newNote);
    saveNotes(noteId, 'insert');

    fileInput.value = "";
    document.getElementById("imageTitleInput").value = "";
    document.getElementById("imageDescInput").value = "";
    document.getElementById("imageTags").value = "";
    document.getElementById("imageImportantCheckbox").checked = false;
  };
  reader.onerror = () => alert("ファイルの読み込みに失敗しました。");
  reader.readAsDataURL(file);
}

// ノート削除
function deleteNote(id) {
  if (!confirm("削除してよいですか？")) return;
  const index = notes.findIndex(n => n.id === id);
  if (index !== -1) {
    notes.splice(index, 1);
    saveNotes(id, 'delete');
    updateProgress();
  }
}

// 重要フラグ切替
function toggleImportant(id) {
  const note = notes.find(n => n.id === id);
  if (note) {
    note.isImportant = !note.isImportant;
    saveNotes(id, 'update');
    updateProgress();
  }
}

// 現在時刻表示
function updateCurrentTime() {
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

// 編集フォーム動的生成
function createEditForm(id) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  let existingForm = document.getElementById(`editNoteForm${id}`);
  if (existingForm) return;

  const container = document.getElementById(`note-card-${id}`);
  if (!container) return;

  const form = document.createElement("div");
  form.id = `editNoteForm${id}`;
  form.style.display = "none";
  form.className = "edit-note-form";

  let innerHTML = "";

  if(note.type === "normal") {
    innerHTML = `
      <input id="editTitle${id}" value="${note.title || ''}" placeholder="タイトル">
      <textarea id="editContent${id}" placeholder="内容">${note.content || ''}</textarea>
      <input id="editImageTitle${id}" value="${note.imageTitle || ''}" placeholder="画像タイトル">
      <textarea id="editImageDesc${id}" placeholder="画像説明文">${note.imageDesc || ''}</textarea>
      <input id="editTags${id}" value="${note.tags ? note.tags.join(',') : ''}" placeholder="タグ (カンマ区切り)">
      <input type="file" id="editImageFile${id}" accept="image/*">
      <button id="btnSaveText${id}">保存</button>
      <button id="btnCancelText${id}">キャンセル</button>
    `;
  } else if(note.type === "external") {
    innerHTML = `
      <input id="editExternalTitle${id}" value="${note.title || ''}" placeholder="タイトル">
      <textarea id="editExternalComment${id}" placeholder="コメント">${note.comment || ''}</textarea>
      <input id="editExternalTags${id}" value="${note.tags ? note.tags.join(',') : ''}" placeholder="タグ (カンマ区切り)">
      <button id="btnSaveExternal${id}">保存</button>
      <button id="btnCancelExternal${id}">キャンセル</button>
    `;
  } else if(note.type === "image") {
    innerHTML = `
      <input id="editImageTitle${id}" value="${note.imageTitle || ''}" placeholder="画像タイトル">
      <textarea id="editImageDesc${id}" placeholder="画像説明文">${note.imageDesc || ''}</textarea>
      <input id="editImageTags${id}" value="${note.tags ? note.tags.join(',') : ''}" placeholder="タグ (カンマ区切り)">
      <input type="file" id="editImageFile${id}" accept="image/*">
      <button id="btnSaveImage${id}">保存</button>
      <button id="btnCancelImage${id}">キャンセル</button>
    `;
  }

  form.innerHTML = innerHTML;
  container.appendChild(form);

  // イベントリスナーの付与（インライン onclick 排除のため動的に付与）
  if (note.type === "normal") {
    document.getElementById(`btnSaveText${id}`).addEventListener('click', () => updateText(id));
    document.getElementById(`btnCancelText${id}`).addEventListener('click', () => toggleTextEdit(id));
  } else if (note.type === "external") {
    document.getElementById(`btnSaveExternal${id}`).addEventListener('click', () => updateExternal(id));
    document.getElementById(`btnCancelExternal${id}`).addEventListener('click', () => toggleTextEdit(id));
  } else if (note.type === "image") {
    document.getElementById(`btnSaveImage${id}`).addEventListener('click', () => updateImage(id));
    document.getElementById(`btnCancelImage${id}`).addEventListener('click', () => toggleTextEdit(id));
  }
}

// 類似ノート統合
function mergeSimilarNotes(id) {
  const base = notes.find(n => n.id === id);
  if (!base) return;
  const merged = [];

  notes.forEach((n) => {
    if (n.id !== id && isSimilarNote(base, n)) {
      merged.push({ ...n, originalId: n.id });
    }
  });

  if (merged.length === 0) {
    alert("統合対象の類似ノートはありません。");
    return;
  }

  let mergedSection = "\n\n====================\n📌 統合されたノート\n====================\n";
  merged.forEach((n, idx) => {
    mergedSection += `\n#${idx + 1} ${n.title || "(無題)"}\n`;

    if (n.content) mergedSection += `${n.content}\n`;
    if (n.comment) mergedSection += `${n.comment}\n`;
    if (n.url) mergedSection += `🔗 ${n.url}\n`;
    if (n.image || n.dataUrl) mergedSection += `[画像あり]\n`;
  });

  base.content = (base.content || "") + mergedSection;

  merged.forEach(m => {
    if (!base.image && (m.image || m.dataUrl)) {
      base.image = m.image || m.dataUrl;
    }
  });

  // 統合された旧ノートの削除
  merged.forEach(m => {
    notes = notes.filter(n => n.id !== m.originalId);
    saveNotes(m.originalId, 'delete');
  });

  saveNotes(base.id, 'update');
  alert(`${merged.length} 件のノートを統合しました。`);
}

// ノート表示
function displayNotes(filterImportant = false, customNotes = null, sortOption = 'date') {
  const container = document.getElementById("notesContainer");
  if (!container) return;
  container.innerHTML = "";

  const targetNotes = customNotes ? [...customNotes] : [...notes];

  // ソート
  if (sortOption === 'date') {
    targetNotes.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  } else if (sortOption === 'title') {
    const getCategoryPriority = (char) => {
      if (!char) return 5;
      const code = char.charCodeAt(0);
      if (char >= '0' && char <= '9') return 1;
      if ((char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z')) return 2;
      if ((code >= 33 && code <= 47) || (code >= 58 && code <= 64) ||
          (code >= 91 && code <= 96) || (code >= 123 && code <= 126)) return 3;
      if ((code >= 0x3040 && code <= 0x30FF) || (code >= 0x4E00 && code <= 0x9FFF)) return 4;
      return 5;
    };
    targetNotes.sort((a, b) => {
      const tA = (a.title || a.imageTitle || '').trim();
      const tB = (b.title || b.imageTitle || '').trim();
      const pA = getCategoryPriority(tA[0]);
      const pB = getCategoryPriority(tB[0]);
      if (pA !== pB) return pA - pB;
      return tA.localeCompare(tB, 'ja', { numeric: true });
    });
  }

  targetNotes.forEach((note) => {
    if (filterImportant && !note.isImportant) return;

    const div = document.createElement("div");
    div.id = `note-card-${note.id}`;
    div.className = "note" + (note.isImportant ? " important" : "");

    let innerHTML = '';
    if (note.type === "normal") {
      innerHTML += `
        <h3 class="note-title">${note.title}</h3>
        <p class="note-content">${note.content}</p>
        ${note.image ? `<img src="${note.image}" style="max-width:100%; max-height:350px;">` : ""}
        ${note.imageTitle ? `<strong>${note.imageTitle}</strong>` : ""}
        ${note.imageDesc ? `<p>${note.imageDesc}</p>` : ""}
        ${note.tags && note.tags.length ? `<p><em>タグ: ${note.tags.join(", ")}</em></p>` : ''}
        <label><input type="checkbox" onchange="toggleImportant('${note.id}')" ${note.isImportant ? "checked" : ""}/> 重要</label>
        <button onclick="createEditForm('${note.id}'); toggleTextEdit('${note.id}')">編集</button>
        <button onclick="mergeSimilarNotes('${note.id}')">統合</button>
        <button onclick="deleteNote('${note.id}')">削除</button>
      `;
    } else if (note.type === "external") {
      innerHTML += `
        <h3 class="note-title">${note.title}</h3>
        <p><a href="${note.url}" target="_blank">▶️ 外部リンク</a></p>
        <p class="note-content">${note.comment}</p>
        ${note.tags && note.tags.length ? `<p><em>タグ: ${note.tags.join(", ")}</em></p>` : ''}
        <label><input type="checkbox" onchange="toggleImportant('${note.id}')" ${note.isImportant ? "checked" : ""}/> 重要</label>
        <button onclick="createEditForm('${note.id}'); toggleTextEdit('${note.id}')">編集</button>
         <button onclick="mergeSimilarNotes('${note.id}')">統合</button>
        <button onclick="deleteNote('${note.id}')">削除</button>
      `;
    } else if (note.type === "image") {
      innerHTML += `
        <img src="${note.image || ''}" style="max-width:100%; max-height:350px;">
        <h3 class="note-title">${note.imageTitle || ''}</h3>
        <p class="note-content">${note.imageDesc || ''}</p>
        ${note.tags && note.tags.length ? `<p><em>タグ: ${note.tags.join(", ")}</em></p>` : ''}
        <label><input type="checkbox" onchange="toggleImportant('${note.id}')" ${note.isImportant ? "checked" : ""}/> 重要</label>
        <button onclick="createEditForm('${note.id}'); toggleTextEdit('${note.id}')">編集</button>
         <button onclick="mergeSimilarNotes('${note.id}')">統合</button>
        <button onclick="deleteNote('${note.id}')">削除</button>
      `;
    }

    // リマインダー表示
    innerHTML += `
      ${note.reminder?.enabled 
        ? `<p><em>⏰ ${new Date(note.reminder.timestamp).toLocaleString()} ${note.reminder.repeat==='daily' ? '(毎日)' 
            : note.reminder.repeat==='weekly' ? '(' + (note.reminder.weekdays || []).map(d=>['日','月','火','水','木','金','土'][d]).join(',') + '曜日)' 
            : ''}</em></p>` 
        : ''}
      <button onclick="toggleReminderTab('${note.id}')">リマインド設定</button>
      <div id="reminderTab${note.id}" class="reminder-tab" style="display:none; margin-top:5px;">
        <label>
          日時:
          <input type="datetime-local" value="${note.reminder?.timestamp ? new Date(note.reminder.timestamp).toISOString().slice(0,16) : ''}" onchange="setReminder('${note.id}', this.value)" />
        </label>
        <label>
          繰り返し:
          <select onchange="setReminderRepeat('${note.id}', this.value)">
            <option value="none" ${!note.reminder?.repeat ? 'selected' : ''}>なし</option>
            <option value="daily" ${note.reminder?.repeat === 'daily' ? 'selected' : ''}>毎日</option>
            <option value="weekly" ${note.reminder?.repeat === 'weekly' ? 'selected' : ''}>特定曜日</option>
          </select>
        </label>
        <div id="weekdaySelect${note.id}" style="display: ${note.reminder?.repeat === 'weekly' ? 'block' : 'none'}; margin-top:3px;">
          ${[1, 2, 3, 4, 5, 6, 0].map(d => `
            <label><input type="checkbox" onchange="toggleWeekday('${note.id}',${d})" ${note.reminder?.weekdays?.includes(d)?'checked':''}/> ${['日','月','火','水','木','金','土'][d]}</label>
          `).join('')}
        </div>
        <button onclick="saveReminder('${note.id}')">保存</button>
        <button onclick="cancelReminder('${note.id}')">削除</button>
      </div>
    `;

    div.innerHTML = innerHTML;
    container.appendChild(div);

    if (note.id === activeEditNoteId) {
      createEditForm(note.id);
      const form = document.getElementById(`editNoteForm${note.id}`);
      if (form) form.style.display = "block";
    }
  });

  updateProgress();
}

// ノート検索
function searchNotes() {
  const keyword = document.getElementById("noteSearch").value.toLowerCase();
  const filtered = notes.filter(note => {
    const tags = note.tags ? note.tags.join(", ").toLowerCase() : "";

    if (note.type === "normal") {
      const titleMatch = note.title && note.title.toLowerCase().includes(keyword);
      const contentMatch = note.content && note.content.toLowerCase().includes(keyword);
      const tagMatch = tags.includes(keyword);
      return titleMatch || contentMatch || tagMatch;
    }

    if (note.type === "external") {
      const titleMatch = note.title && note.title.toLowerCase().includes(keyword);
      const commentMatch = note.comment && note.comment.toLowerCase().includes(keyword);
      const tagMatch = tags.includes(keyword);
      return titleMatch || commentMatch || tagMatch;
    }

    if (note.type === "image") {
      const tagMatch = tags.includes(keyword);
      return tagMatch;
    }

    return false;
  });

  displayNotes(false, filtered);
}

function searchByTag() {
  const keyword = document.getElementById("tagSearchInput").value.trim().toLowerCase();
  if (!keyword) {
    alert("タグを入力してください。");
    return;
  }

  const filtered = notes.filter(note => {
    if (!note.tags || !Array.isArray(note.tags)) return false;
    return note.tags.some(tag => tag.toLowerCase() === keyword);
  });

  displayNotes(false, filtered);
}

// 重要フィルター
function filterNotes(onlyImportant = false) {
  displayNotes(onlyImportant);
}

// Web検索機能
function performWebSearch() {
  const query = document.getElementById("webSearchInput").value.trim();
  if (!query) return alert("検索ワードを入力してください。");
  const url = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
  window.open(url, "_blank");
}

function updateProgress() {
  const progress = document.getElementById("noteProgress");
  const progressText = document.getElementById("noteProgressText");
  if (!progress || !progressText) return;

  const total = notes.length;
  const important = notes.filter(n => n.isImportant).length;
  const percent = total > 0 ? Math.round((important / total) * 100) : 0;

  progress.value = percent;       // 進捗バー
  progressText.textContent = `${percent}%`; // %表示
}

// フォーム表示・非表示切替
function toggleTextEdit(id) {
  const form = document.getElementById(`editNoteForm${id}`);
  if (!form) return;
  const isOpening = form.style.display === "none";
  form.style.display = isOpening ? "block" : "none";

  if (isOpening) {
    activeEditNoteId = id;
    const note = notes.find(n => n.id === id);
    if (!note) return;
    if (note.type === "normal") {
      const editTitle = document.getElementById(`editTitle${id}`);
      const editContent = document.getElementById(`editContent${id}`);
      const editImageTitle = document.getElementById(`editImageTitle${id}`);
      const editImageDesc = document.getElementById(`editImageDesc${id}`);
      const editTags = document.getElementById(`editTags${id}`);
      if (editTitle) editTitle.value = note.title || '';
      if (editContent) editContent.value = note.content || '';
      if (editImageTitle) editImageTitle.value = note.imageTitle || '';
      if (editImageDesc) editImageDesc.value = note.imageDesc || '';
      if (editTags) editTags.value = note.tags ? note.tags.join(',') : '';
      const fileInput = document.getElementById(`editImageFile${id}`);
      if (fileInput) fileInput.value = "";
    } else if (note.type === "external") {
      const editTitle = document.getElementById(`editExternalTitle${id}`);
      const editComment = document.getElementById(`editExternalComment${id}`);
      const editTags = document.getElementById(`editExternalTags${id}`);
      if (editTitle) editTitle.value = note.title || '';
      if (editComment) editComment.value = note.comment || '';
      if (editTags) editTags.value = note.tags ? note.tags.join(',') : '';
    } else if (note.type === "image") {
      const editImageTitle = document.getElementById(`editImageTitle${id}`);
      const editImageDesc = document.getElementById(`editImageDesc${id}`);
      const editTags = document.getElementById(`editImageTags${id}`);
      if (editImageTitle) editImageTitle.value = note.imageTitle || '';
      if (editImageDesc) editImageDesc.value = note.imageDesc || '';
      if (editTags) editTags.value = note.tags ? note.tags.join(',') : '';
      const fileInput = document.getElementById(`editImageFile${id}`);
      if (fileInput) fileInput.value = "";
    }
  } else {
    if (activeEditNoteId === id) {
      activeEditNoteId = null;
    }
  }
}

// 文字情報更新
function updateText(id) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  note.title = document.getElementById(`editTitle${id}`).value;
  note.content = document.getElementById(`editContent${id}`).value;
  note.imageTitle = document.getElementById(`editImageTitle${id}`).value;
  note.imageDesc = document.getElementById(`editImageDesc${id}`).value;
  const tags = document.getElementById(`editTags${id}`).value;
  note.tags = tags ? tags.split(',').map(t => t.trim()).filter(t=>t) : [];

  const fileInput = document.getElementById(`editImageFile${id}`);
  if(fileInput && fileInput.files[0]) {
    const reader = new FileReader();
    reader.onload = e => {
      note.image = e.target.result;
      saveNotes(id, 'update');
      toggleTextEdit(id);
    };
    reader.onerror = () => alert("ファイルの読み込みに失敗しました。");
    reader.readAsDataURL(fileInput.files[0]);
  } else {
    saveNotes(id, 'update');
    toggleTextEdit(id);
  }
}

function setReminder(id, datetimeStr) {
  const timestamp = new Date(datetimeStr).getTime();
  if (isNaN(timestamp)) return alert("無効な日時です。");

  const note = notes.find(n => n.id === id);
  if (note) {
    if (!note.reminder) {
      note.reminder = { enabled: true, timestamp };
    } else {
      note.reminder.enabled = true;
      note.reminder.timestamp = timestamp;
    }
  }
}

// URLノート更新
function updateExternal(id) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  note.title = document.getElementById(`editExternalTitle${id}`).value;
  note.comment = document.getElementById(`editExternalComment${id}`).value;
  const tags = document.getElementById(`editExternalTags${id}`).value;
  note.tags = tags ? tags.split(',').map(t => t.trim()).filter(t=>t) : [];

  saveNotes(id, 'update');
  toggleTextEdit(id);
}

// 画像情報更新
function updateImage(id) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  note.imageTitle = document.getElementById(`editImageTitle${id}`).value;
  note.imageDesc = document.getElementById(`editImageDesc${id}`).value;
  const tags = document.getElementById(`editImageTags${id}`).value;
  note.tags = tags ? tags.split(',').map(t => t.trim()).filter(t=>t) : [];

  const fileInput = document.getElementById(`editImageFile${id}`);
  if(fileInput && fileInput.files[0]) {
    const reader = new FileReader();
    reader.onload = e => {
      note.image = e.target.result;
      saveNotes(id, 'update');
      toggleTextEdit(id);
    };
    reader.onerror = () => alert("ファイルの読み込みに失敗しました。");
    reader.readAsDataURL(fileInput.files[0]);
  } else {
    saveNotes(id, 'update');
    toggleTextEdit(id);
  }
}

function toggleForm(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.display = el.style.display === "none" ? "block" : "none";
}

let workMinutes = 25;
let breakMinutes = 5;
let timer = null;
let remainingSeconds = workMinutes * 60;
let isWork = true;
let isRunning = false;

// UI 要素のキャッシュ
let timerDisplay = null;
let timerStatus = null;
let startPauseBtn = null;
let resetBtn = null;
let workAudio = null;
let breakAudio = null;

function updateDisplay() {
  if (!timerDisplay) return;
  const minutes = Math.floor(remainingSeconds / 60).toString().padStart(2,"0");
  const seconds = (remainingSeconds % 60).toString().padStart(2,"0");
  timerDisplay.textContent = `${minutes}:${seconds}`;
}

function switchPhase() {
  if (isWork) {
    if (breakAudio) {
      breakAudio.play().catch(e => console.log("休憩音再生失敗:", e));
    }
    remainingSeconds = breakMinutes * 60;
  } else {
    if (workAudio) {
      workAudio.play().catch(e => console.log("作業音再生失敗:", e));
    }
    remainingSeconds = workMinutes * 60;
  }
  isWork = !isWork;
}

function tick() {
  if (remainingSeconds > 0) {
    remainingSeconds--;
    updateDisplay();
  } else {
    switchPhase();
    updateDisplay();
  }
}

let reminderIntervalSet = false; 
const reminderSound = new Audio('alarm.mp3');
reminderSound.load();
document.body.addEventListener('click', () => {
  reminderSound.play().catch(() => {});
  reminderSound.pause();
  reminderSound.currentTime = 0;
}, { once: true });

function playAlarm() {
  reminderSound.currentTime = 0;
  reminderSound.play().catch(e => console.log("音再生失敗:", e));
}

function setReminderRepeat(id, repeat) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  if (!note.reminder) note.reminder = {};
  note.reminder.repeat = repeat;
  if (repeat === 'weekly' && !note.reminder.weekdays) {
    note.reminder.weekdays = [];
  }

  const weekdayDiv = document.getElementById(`weekdaySelect${id}`);
  if (weekdayDiv) {
    weekdayDiv.style.display = (repeat === 'weekly') ? 'block' : 'none';
  }
}

function toggleWeekday(id, day) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  if (!note.reminder) note.reminder = {};
  if (!note.reminder.weekdays) note.reminder.weekdays = [];

  const i = note.reminder.weekdays.indexOf(day);
  if (i >= 0) {
    note.reminder.weekdays.splice(i, 1);
  } else {
    note.reminder.weekdays.push(day);
  }
}

function cancelReminder(id) {
  const note = notes.find(n => n.id === id);
  if (note && note.reminder) {
    note.reminder.enabled = false;
    saveNotes(id, 'update');
  }
}

function saveReminder(id) {
  const note = notes.find(n => n.id === id);
  if (!note || !note.reminder || !note.reminder.timestamp) {
    alert("日時を設定してください。");
    return;
  }
  note.reminder.enabled = true;

  const tab = document.getElementById(`reminderTab${id}`);
  if (tab) tab.style.display = 'none';
  saveNotes(id, 'update');
}

function toggleReminderTab(id) {
  const tab = document.getElementById(`reminderTab${id}`);
  if (tab) {
    tab.style.display = tab.style.display === 'none' ? 'block' : 'none';
  }
}

function checkReminders() {
  const now = Date.now();

  notes.forEach((note) => {
    if (!note.reminder?.enabled || !note.reminder.timestamp) return;

    if (now >= note.reminder.timestamp) {
      const originalTimestamp = note.reminder.timestamp;
      const reminderTime = new Date(originalTimestamp);

      // 1. 次回予定時刻の更新（多重通知を防ぐため、通知前に同期的に状態変更する）
      if (note.reminder.repeat === 'daily') {
        let nextTime = originalTimestamp;
        while (nextTime <= now) {
          nextTime += 86400000;
        }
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

      // 即座に保存して状態変更を確定
      saveNotes(note.id, 'update');

      // 2. アラーム音の再生
      playAlarm();

      // 3. HTML5 デスクトップ通知の送信
      if (window.Notification && Notification.permission === "granted") {
        try {
          new Notification(`リマインダー: ${note.title || note.imageTitle || '無題'}`, {
            body: note.content || note.imageDesc || note.comment || "",
          });
        } catch (e) {
          console.error("Notification creation failed:", e);
        }
      }

      // 4. アラートの表示（非同期にしてアラーム音が鳴り始めてからポップアップするようにする）
      setTimeout(() => {
        alert(`リマインダー: ${note.title || note.imageTitle || '無題'}`);
      }, 50);
    }
  });
}

function addGoal() {
  const title = document.getElementById("goalTitle").value;
  const description = document.getElementById("goalDescription").value;
  const deadline = document.getElementById("goalDeadline").value;
  const subtaskInput = document.getElementById("goalSubtasks").value;
  if (!title) return alert("目標タイトルは必須です。");

  const subtasks = subtaskInput.split("、").map(t => ({ text: t.trim(), done: false })).filter(t => t.text);
  
  let goalId;
  if (currentUser && db) {
    try {
      goalId = push(ref(db, `users/${currentUser.uid}/goals`)).key;
    } catch (e) {
      goalId = 'local_' + Math.random().toString(36).substr(2, 9);
    }
  } else {
    goalId = 'local_' + Math.random().toString(36).substr(2, 9);
  }

  goals.push({ id: goalId, title, description, deadline, subtasks });
  saveGoals(goalId, 'insert');

  document.getElementById("goalTitle").value = "";
  document.getElementById("goalDescription").value = "";
  document.getElementById("goalDeadline").value = "";
  document.getElementById("goalSubtasks").value = "";
}

function editGoal(goalId) {
  activeEditGoalId = goalId;
  displayGoals();
}

function saveGoalEdit(goalId) {
  const goal = goals.find(g => g.id === goalId);
  if (!goal) return;
  goal.title = document.getElementById(`editTitle${goalId}`).value;
  goal.description = document.getElementById(`editDesc${goalId}`).value;
  goal.deadline = document.getElementById(`editDeadline${goalId}`).value;

  const subtasksText = document.getElementById(`editSubtasks${goalId}`).value;
  const newSubtasks = subtasksText.split("、").map(t => t.trim()).filter(t => t);

  goal.subtasks = newSubtasks.map(text => {
    const existing = goal.subtasks.find(st => st.text === text);
    return { text, done: existing ? existing.done : false };
  });

  activeEditGoalId = null;
  saveGoals(goalId, 'update');
}

function toggleSubtask(goalId, subIndex) {
  const goal = goals.find(g => g.id === goalId);
  if (goal && goal.subtasks[subIndex]) {
    goal.subtasks[subIndex].done = !goal.subtasks[subIndex].done;
    saveGoals(goalId, 'update');
  }
}

function toggleGoalForm() {
  const form = document.getElementById("goalForm");
  if (form) {
    form.style.display = form.style.display === "none" ? "block" : "none";
  }
}

function deleteGoal(goalId) {
  if (!confirm("本当に削除しますか？")) return;
  const index = goals.findIndex(g => g.id === goalId);
  if (index !== -1) {
    goals.splice(index, 1);
    saveGoals(goalId, 'delete');
  }
}

function displayGoals() {
  const container = document.getElementById("goalsContainer");
  if (!container) return;
  container.innerHTML = "";

  goals.forEach((goal) => {
    const div = document.createElement("div");
    div.id = `goal-card-${goal.id}`;
    div.className = "goal";

    if (goal.id === activeEditGoalId) {
      const subtasksText = goal.subtasks.map(st => st.text).join("、");
      div.innerHTML = `
        <input type="text" id="editTitle${goal.id}" value="${goal.title}" placeholder="タイトル">
        <textarea id="editDesc${goal.id}" class="text-input" placeholder="説明">${goal.description}</textarea>
        <input type="date" id="editDeadline${goal.id}" value="${goal.deadline}">
        <input type="text" id="editSubtasks${goal.id}" value="${subtasksText}" placeholder="サブタスクを、で区切る">
        <button id="btnSaveGoal${goal.id}">保存</button>
        <button id="btnCancelGoal${goal.id}">キャンセル</button>
      `;
      container.appendChild(div);
      
      document.getElementById(`btnSaveGoal${goal.id}`).addEventListener('click', () => saveGoalEdit(goal.id));
      document.getElementById(`btnCancelGoal${goal.id}`).addEventListener('click', () => {
        activeEditGoalId = null;
        displayGoals();
      });
    } else {
      const total = goal.subtasks.length;
      const done = goal.subtasks.filter(t => t.done).length;
      const progress = total ? Math.round((done / total) * 100) : 0;

      let daysLeft = "";
      if (goal.deadline) {
        const now = new Date();
        const end = new Date(goal.deadline);
        const diff = Math.ceil((end - now) / (1000 * 60 * 60 * 24));
        daysLeft = isNaN(diff) ? "" : `<p>残り日数: ${diff >= 0 ? diff + "日" : "期限切れ"}</p>`;
      }

      div.innerHTML = `
        <h3>${goal.title}</h3>
        <p>${goal.description}</p>
        <p>締切: ${goal.deadline || "未設定"}</p>
        ${daysLeft}
        <div class="subtasks">
          ${goal.subtasks.map((sub, subIndex) => `
            <label><input type="checkbox" onchange="toggleSubtask('${goal.id}', ${subIndex})" ${sub.done ? "checked" : ""}/> ${sub.text}</label>
          `).join("")}
        </div>
        <div class="progress-bar"><div class="progress-fill" style="width: ${progress}%"></div></div>
        <p>進捗: ${progress}%</p>
        <button onclick="deleteGoal('${goal.id}')">削除</button>
        <button onclick="editGoal('${goal.id}')">編集</button>
      `;
      container.appendChild(div);
    }
  });
}

// DOM読み込み完了時の処理
document.addEventListener('DOMContentLoaded', () => {
  // 追加フォームは初期状態で閉じる
  ['textForm', 'imageForm', 'externalForm'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });

  const timeEl = document.getElementById('currentTimeDisplay');
  if (timeEl) timeEl.style.display = 'block';

  // UI 要素キャッシュのセット
  timerDisplay = document.getElementById("timerDisplay");
  timerStatus = document.getElementById("timerStatus");
  startPauseBtn = document.getElementById("startPauseBtn");
  resetBtn = document.getElementById("resetBtn");
  workAudio = document.getElementById("workEndAudio");
  breakAudio = document.getElementById("breakEndAudio");

  updateCurrentTime();
  if (!window.__clockStarted) {
    setInterval(updateCurrentTime, 10000);
    window.__clockStarted = true;
  }

  // ポモドーロタイマーのイベントリスナー
  if (startPauseBtn) {
    startPauseBtn.addEventListener("click", () => {
      const workTimeInput = document.getElementById("workTime");
      const breakTimeInput = document.getElementById("breakTime");
      const inputWork = workTimeInput ? (parseInt(workTimeInput.value) || 25) : 25;
      const inputBreak = breakTimeInput ? (parseInt(breakTimeInput.value) || 5) : 5;

      // 設定時間が変更された場合のみ更新
      if (!isRunning && (workMinutes !== inputWork || breakMinutes !== inputBreak)) {
        workMinutes = inputWork;
        breakMinutes = inputBreak;
        remainingSeconds = isWork ? workMinutes * 60 : breakMinutes * 60;
        updateDisplay();
      }

      if (!isRunning) {
        timer = setInterval(tick, 1000);
        isRunning = true;
        startPauseBtn.textContent = "一時停止";
        if (timerStatus) timerStatus.textContent = isWork ? "作業中" : "休憩中";
      } else {
        clearInterval(timer);
        isRunning = false;
        startPauseBtn.textContent = "スタート";
        if (timerStatus) timerStatus.textContent = "一時停止中";
      }
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      clearInterval(timer);
      isRunning = false;
      isWork = true;
      const workTimeInput = document.getElementById("workTime");
      const breakTimeInput = document.getElementById("breakTime");
      workMinutes = workTimeInput ? (parseInt(workTimeInput.value) || 25) : 25;
      breakMinutes = breakTimeInput ? (parseInt(breakTimeInput.value) || 5) : 5;
      remainingSeconds = workMinutes * 60;
      updateDisplay();
      if (timerStatus) timerStatus.textContent = "作業中";
      if (startPauseBtn) startPauseBtn.textContent = "スタート";
    });
  }

  // 初期表示
  updateDisplay();
  displayNotes();
  displayGoals();
  updateProgress();

  // リマインダーチェック開始
  if (!reminderIntervalSet) {
    reminderIntervalSet = true;
    setInterval(checkReminders, 1000);
  }
});

// HTML のインライン event 用に window に関数を公開
window.signUp = async () => {
  const email = document.getElementById("email").value;
  const password = document.getElementById("password").value;
  if(!email || !password) { showMessage("メールとパスワードを入力してください", "red"); return; }
  try {
    await createUserWithEmailAndPassword(auth, email, password);
    showMessage("登録成功！ログインしてください", "green");
  } catch (e) {
    showMessage("エラー: " + e.message, "red");
  }
};

window.login = async () => {
  const email = document.getElementById("email").value;
  const password = document.getElementById("password").value;
  if(!email || !password) { showMessage("メールとパスワードを入力してください", "red"); return; }
  try {
    await signInWithEmailAndPassword(auth, email, password);
    showMessage("ログイン成功！", "green");
  } catch (e) {
    showMessage("エラー: " + e.message, "red");
  }
};

window.logout = async () => {
  try {
    await signOut(auth);
    showMessage("ログアウトしました", "green");
  } catch (e) {
    showMessage("エラー: " + e.message, "red");
  }
};

window.toggleForm = toggleForm;
window.addNote = addNote;
window.addImageNote = addImageNote;
window.saveExternalNote = saveExternalNote;
window.deleteNote = deleteNote;
window.toggleImportant = toggleImportant;
window.createEditForm = createEditForm;
window.toggleTextEdit = toggleTextEdit;
window.updateText = updateText;
window.updateExternal = updateExternal;
window.updateImage = updateImage;
window.toggleReminderTab = toggleReminderTab;
window.setReminder = setReminder;
window.setReminderRepeat = setReminderRepeat;
window.toggleWeekday = toggleWeekday;
window.saveReminder = saveReminder;
window.cancelReminder = cancelReminder;
window.searchNotes = searchNotes;
window.searchByTag = searchByTag;
window.filterNotes = filterNotes;
window.displayNotes = displayNotes;
window.performWebSearch = performWebSearch;
window.toggleGoalForm = toggleGoalForm;
window.addGoal = addGoal;
window.deleteGoal = deleteGoal;
window.editGoal = editGoal;
window.saveGoalEdit = saveGoalEdit;
window.toggleSubtask = toggleSubtask;
window.displayGoals = displayGoals;
window.mergeSimilarNotes = mergeSimilarNotes;
