// ==========================================
// PRO INVENTORY - APP.JS (Firebase Auth + Firestore)
// All company / inventory / staff data lives in Firestore,
// so it can be opened from ANY Google account or device.
// ==========================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup,
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, RecaptchaVerifier, signInWithPhoneNumber
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import {
  getFirestore, collection, doc, addDoc, setDoc, getDoc, updateDoc, deleteDoc,
  getDocs, query, where, orderBy, serverTimestamp, onSnapshot, runTransaction, writeBatch, deleteField
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { initSuite } from "./suite.js?v=20261212-6";
import { initEnquiry, compressImage, claudeCall, AI_DEFAULT_MODEL } from "./enquiry.js?v=20261212-6";
import { initI18n } from "./i18n.js?v=20261212-6";
import { initShop, lotSummary, lotLabel, tileInfo, attDays, shiftFor, hm, SHOP_DEFAULTS, deadStock } from "./shop.js?v=20261212-6";
import { initMarketing } from "./marketing.js?v=20261212-6";
import { initUI, stockStatus } from "./ui.js?v=20261212-6";
import { initStudio } from "./studio.js?v=20261212-6";
import { pdfItems, pdfPhotos, parseOcrLines } from "./pdfstock.js?v=20261217-1";

const firebaseConfig = {
  apiKey: "AIzaSyA5T82D_9QzJZjCRS7_xU47TQJ9a8RKpOo",
  authDomain: "inventory-8c5ff.firebaseapp.com",
  projectId: "inventory-8c5ff",
  storageBucket: "inventory-8c5ff.firebasestorage.app",
  messagingSenderId: "728144406049",
  appId: "1:728144406049:web:623f346cb4a9a6416a2560",
  measurementId: "G-XXEXPLW49R"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const i18n = initI18n({ db, doc, getDoc, setDoc }); // 🌐 English / हिंदी / मराठी, chosen by each person
const googleProvider = new GoogleAuthProvider();
// FIX: always show the Google account chooser so a different account can be used
googleProvider.setCustomParameters({ prompt: "select_account" });

/* ---------- STATE ---------- */
let currentUser = null;
let companyID = "";
let companyData = null;
let inventory = [];
let selectedItem = null;
let currentRole = "";
let displayName = "";
let unsubs = [];
let devActive = false;
let staffList = [];
let historyList = []; // owner: stock history, used by the reports (last sold, day report)
let movementsList = []; // owner: employees leaving / entering the shop radius (for 🔔 notifications)
let trackPlace = "", trackWatchId = null, trackState = null, trackPending = 0, trackBusy = false, wakeLock = null;
let unreadMoves = 0;

/* ---------- HELPERS ---------- */
const $ = (id) => document.getElementById(id);
const show = (id) => $(id)?.classList.remove("hidden");
const hide = (id) => $(id)?.classList.add("hidden");
const loading = (on) => (on ? show("loadingOverlay") : hide("loadingOverlay"));
// phone-number accounts have no email, so fall back to the phone number
const contactOf = (u) => (u && (u.email || u.phoneNumber)) || "";
// ---- dates are ALWAYS shown as DD/MM/YYYY ----
const pad2 = (n) => String(n).padStart(2, "0");
const fmtD = (d) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" });
const fmtDT = (d) => d.toLocaleString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }).replace(",", "");

// date picker made of Day / Month / Year drop-downs + time, so the order is always DD / MM / YYYY
function dtPicker(id, ms, noTime) {
  const d = new Date(ms), y = new Date().getFullYear();
  const opts = (from, to, sel, f) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .map((v) => `<option value="${v}" ${v === sel ? "selected" : ""}>${f(v)}</option>`).join("");
  return `<div class="dt-picker">
    <select id="${id}D">${opts(1, 31, d.getDate(), pad2)}</select> /
    <select id="${id}M">${opts(1, 12, d.getMonth() + 1, pad2)}</select> /
    <select id="${id}Y">${opts(Math.min(y - 1, d.getFullYear()), Math.max(y + 5, d.getFullYear()), d.getFullYear(), String)}</select>
    ${noTime ? "" : `<input id="${id}T" type="time" value="${pad2(d.getHours())}:${pad2(d.getMinutes())}">`}
  </div>`;
}
function readDT(id) {
  const D = +$(id + "D").value, M = +$(id + "M").value, Y = +$(id + "Y").value;
  const tEl = $(id + "T");
  const [hh, mm] = tEl ? (tEl.value || "").split(":").map(Number) : [0, 0];
  if (isNaN(hh) || isNaN(mm)) return NaN;
  const dt = new Date(Y, M - 1, D, hh, mm);
  return dt.getDate() === D && dt.getMonth() === M - 1 ? dt.getTime() : NaN; // rejects e.g. 31/02
}

const normalizeString = (v) => (v === null || v === undefined ? "" : String(v).trim());

let toastTimer;
function toast(msg) {
  const t = $("toast");
  if (!t) return;
  t.innerText = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3500);
}

function escapeHTML(str) {
  if (str === null || str === undefined) return "";
  return String(str).replace(/[&<>'"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[c]));
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const PAGES = ["boot", "loginPage", "rolePage", "adminChoicePage", "createCompanyPage",
  "companyLoginPage", "adminPasswordPage", "employeePage", "devLoginPage", "developerPage", "app"];
let pageStack = []; // the pages the person has walked through, so BACK can go one step back
const showPage = (id) => { PAGES.forEach(hide); show(id); if (window.__uiPage) window.__uiPage(id); };
function showOnly(id) {
  showPage(id);
  if (id === "boot") return;
  ensureTrap();
  const i = pageStack.indexOf(id);
  if (i !== -1) pageStack = pageStack.slice(0, i + 1); // returning to a page already visited
  else pageStack.push(id);
  try { sessionStorage.setItem("pi_page", id); } catch (e) {}
}

/* ---------- keep the person signed in to their company after a refresh ---------- */
const SESSION_KEY = "pi_session";
// Employees stay signed in on their phone. The owner/admin (and developer) login is kept only while this
// browser tab is open (a refresh keeps you in); after closing the browser the admin password is asked again.
function saveSession(extra) {
  try {
    const data = JSON.stringify({ uid: currentUser.uid, companyID, role: currentRole, name: displayName, ...extra });
    const strong = currentRole === "ADMIN" || (extra && extra.dev);
    if (strong) { sessionStorage.setItem(SESSION_KEY, data); localStorage.removeItem(SESSION_KEY); }
    else { localStorage.setItem(SESSION_KEY, data); sessionStorage.removeItem(SESSION_KEY); }
  } catch (e) {}
}
function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); sessionStorage.removeItem("pi_page"); } catch (e) {}
}
async function restoreSession(user) {
  let s = null;
  try { s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY) || "null"); } catch (e) {}
  // an old saved owner login (from before this update) is not used: the password must be entered again
  if (s && (s.role === "ADMIN" || s.dev) && !sessionStorage.getItem(SESSION_KEY)) { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} return false; }
  if (!s || s.uid !== user.uid) return false;
  try {
    loading(true);
    if (s.dev) { // developer panel: the server still decides (developers/{uid} must exist)
      if (!(await getDoc(doc(db, "developers", user.uid))).exists()) return false;
      devActive = true; pageStack = ["rolePage"];
      showOnly("developerPage");
      await loadDevData();
      return true;
    }
    // the server must still list this account as admin / employee of the company
    const m = await getDoc(doc(db, "companies", s.companyID, "members", user.uid));
    const f = m.exists() ? m.data() : {};
    if (s.role === "ADMIN" ? f.admin !== true : f.employee !== true) return false;
    companyData = await loadCompany(s.companyID);
    companyID = s.companyID; currentRole = s.role; displayName = s.name;
    openDashboard();
    return true;
  } catch (e) {
    console.error("Could not restore the session", e);
    companyID = ""; companyData = null; devActive = false;
    return false;
  } finally { loading(false); }
}

/* ---------- phone BACK button: close a window, or go one step back, never out to the login ---------- */
const modalStack = [];
let trapN = 0, curN = 0, gestureTrap = false;
function pushTrap() { history.pushState({ pi: ++trapN }, ""); curN = trapN; }
// after BACK was pressed on the first screen we sit on the base entry; re-arm as soon as the person moves on
const ensureTrap = () => { if (curN === 0) pushTrap(); };
new MutationObserver((muts) => muts.forEach((m) => {
  const el = m.target, i = modalStack.indexOf(el.id);
  if (el.classList.contains("open")) { if (i === -1) { modalStack.push(el.id); ensureTrap(); } }
  else if (i !== -1) modalStack.splice(i, 1);
})).observe(document.body, { attributes: true, subtree: true, attributeFilter: ["class"] });

const TASK_PARENT = { assignType: "menu", pick: "assignType", assignAll: "assignType", assignSingle: "pick", adminTasks: "menu",
  approval: "menu", incomplete: "menu", alerts: "menu", assigned: "menu", editTask: "assigned" };
function taskBackStep() {
  if (taskView === "menu") return false;
  window.taskGo(TASK_PARENT[taskView] || "menu");
  return true;
}

// windows whose own Close does a little more than hiding the window
const CLOSE_FN = {
  scanItemsModal: () => { window.closeScanItems(); return true; },
  outScanModal: () => { window.closeOutScan(); return true; },
  kitModal: () => { if (!window.EQ) return false; window.EQ.closeKit(); return true; },
  aiChatModal: () => { if (!window.SU) return false; window.SU.closeAiChat(); return true; },
  noteModal: () => { if (!window.SH) return false; window.SH.closeNotes(); return true; },
  tileModal: () => { if (!window.SH) return false; window.SH.closeCalc(); return true; },
  shopModal: () => { if (!window.SH) return false; window.SH.close(); return true; },
  mktModal: () => { if (!window.MK) return false; window.MK.close(); return true; },
  suiteModal: () => { if (!window.SU) return false; window.SU.close(); return true; },
  myWorkModal: () => { if (!window.SU) return false; window.SU.closeMy(); return true; },
  photoModal: () => { window.closePhotoModal(); return true; },
  placesModal: () => { window.closePlacesModal(); return true; },
  empTaskModal: () => { window.closeEmpTaskModal(); return true; }
};
function appBack(opts) {
  const top = modalStack.filter((id) => $(id) && $(id).classList.contains("modal-overlay") && $(id).classList.contains("open")).pop();
  if (top) {
    if (top === "taskModal" && taskBackStep()) return true;
    if (top === "suiteModal" && window.SU && window.SU.back()) return true;
    if (top === "enquiryModal" && window.EQ && window.EQ.back()) return true;
    if (top === "confirmModal") window.confirmAnswer(false);
    else if (top === "promptModal") window.promptAnswer(false);
    else if (top === "formModal") window.SU.formClose();
    else if (top === "editModal") closeEditModal();
    else if (CLOSE_FN[top] && CLOSE_FN[top]()) { /* closed by its own Close */ }
    else $(top).classList.remove("open");
    return true;
  }
  // the Marketing Studio (full screen): its dialog, selection, then the Studio itself
  if (window.STUDIO && window.STUDIO.isOpen()) return window.STUDIO.escape();
  // inside the app: Inventory / Attendance Location -> Dashboard first
  if (pageStack[pageStack.length - 1] === "app" && window.__uiBack && window.__uiBack()) return true;
  if (opts && opts.esc && pageStack[pageStack.length - 1] === "app") return false; // Escape never logs out of the dashboard
  if (pageStack.length > 1) {
    const cur = pageStack.pop();
    if (cur === "app" || cur === "developerPage") { stopListeners(); resetSession(); clearSession(); }
    showPage(pageStack[pageStack.length - 1]);
    return true;
  }
  return false; // already on the first screen: let the browser handle it
}

(function initBackTrap() {
  const s = history.state;
  if (s && typeof s.pi === "number" && s.pi > 0) { trapN = curN = s.pi; }      // page was refreshed: entries are still there
  else { history.replaceState({ pi: 0 }, ""); curN = 0; trapN = 0; pushTrap(); }
  // Chrome ignores history entries added before the first tap, so add one after the first tap as well
  document.addEventListener("pointerdown", () => { if (!gestureTrap) { gestureTrap = true; pushTrap(); } }, { once: true, capture: true });
  window.addEventListener("popstate", (e) => {
    const n = e.state && typeof e.state.pi === "number" ? e.state.pi : null;
    if (n === null) return;
    const wasBack = n < curN;
    curN = n;
    if (!wasBack) return;
    const handled = appBack();
    if (handled && n === 0) pushTrap();  // re-arm so the next BACK press is caught too
  });
})();

// ⎋ Escape = one step back (close the top window, then the page, then the previous screen). Never logs out of the dashboard.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
  if (!$("loadingOverlay").classList.contains("hidden")) return;
  if (window.__uiEscape && window.__uiEscape()) { e.preventDefault(); return; } // an open menu / the side menu
  if (appBack({ esc: true })) e.preventDefault();
});

function stopListeners() { unsubs.forEach((u) => u()); unsubs = []; stopTracking(); }

/* ---------- AUTH STATE ---------- */
onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  i18n.onUser(user ? user.uid : null); // load THIS person's language
  if (user) {
    if (companyID || devActive) return; // already inside, nothing to do
    if (await restoreSession(user)) return; // refresh: go straight back to the dashboard
    pageStack = [];
    showOnly("rolePage");
    // refreshed on a step before the dashboard: stay on that step instead of starting again
    const last = sessionStorage.getItem("pi_page");
    const page = { adminPasswordPage: "companyLoginPage", devLoginPage: "employeePage" }[last] || last;
    const chains = { adminChoicePage: [], createCompanyPage: ["adminChoicePage"], companyLoginPage: ["adminChoicePage"], employeePage: [] };
    if (page in chains) { chains[page].forEach(showOnly); showOnly(page); }
  } else {
    stopListeners();
    resetSession();
    clearSession();
    pageStack = [];
    showOnly("loginPage");
  }
});

function resetSession() {
  companyID = ""; companyData = null; inventory = [];
  selectedItem = null; currentRole = ""; displayName = ""; devActive = false;
}

/* ---------- EMAIL / GOOGLE AUTH ---------- */
window.signup = async function () {
  const email = normalizeString($("email")?.value);
  const password = normalizeString($("password")?.value);
  if (!email || !password) return toast("Enter email and password");
  try {
    loading(true);
    await createUserWithEmailAndPassword(auth, email, password);
    toast("Account created successfully");
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};

window.emailLogin = async function () {
  const email = normalizeString($("email")?.value);
  const password = normalizeString($("password")?.value);
  if (!email || !password) return toast("Enter email and password");
  try {
    loading(true);
    await signInWithEmailAndPassword(auth, email, password);
    toast("Login Successful");
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};

window.googleLogin = async function () {
  try {
    loading(true);
    await signInWithPopup(auth, googleProvider);
    toast("Google Login Successful");
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};


/* ---------- MOBILE NUMBER (OTP) LOGIN ---------- */
let confirmationResult = null, recaptchaVerifier = null, otpTimer = null;

function resetRecaptcha() {
  try { recaptchaVerifier && recaptchaVerifier.clear(); } catch (e) {}
  recaptchaVerifier = null;
}

function phoneError(err) {
  const m = {
    "auth/invalid-phone-number": "Invalid mobile number. Use the country code, e.g. +919876543210",
    "auth/missing-phone-number": "Enter your mobile number",
    "auth/too-many-requests": "Too many attempts. Please wait a while and try again",
    "auth/quota-exceeded": "SMS limit reached for today. Try again later",
    "auth/invalid-verification-code": "Wrong OTP. Check the code and try again",
    "auth/code-expired": "OTP expired. Tap Send OTP again",
    "auth/operation-not-allowed": "Phone sign-in is not enabled in Firebase (Authentication > Sign-in method > Phone)",
    "auth/captcha-check-failed": "reCAPTCHA failed. Refresh the page and try again",
    "auth/billing-not-enabled": "Firebase needs the Blaze plan to send real SMS. Use a test number or enable billing"
  };
  return m[err.code] || err.message;
}

window.sendOtp = async function () {
  let phone = normalizeString($("phone")?.value).replace(/[\s()-]/g, "");
  if (/^\d{10}$/.test(phone)) phone = "+91" + phone; // 10-digit numbers are treated as Indian numbers
  if (!/^\+\d{8,15}$/.test(phone)) return toast("Enter the number with country code, e.g. +919876543210");

  try {
    loading(true);
    if (!recaptchaVerifier) recaptchaVerifier = new RecaptchaVerifier(auth, "recaptcha-container", { size: "invisible" });
    confirmationResult = await signInWithPhoneNumber(auth, phone, recaptchaVerifier);
    show("otpBox");
    $("otp").value = "";
    $("otp").focus();
    toast("OTP sent to " + phone);

    // 30 second wait before the button can be used again
    const btn = $("sendOtpBtn");
    let left = 30;
    btn.disabled = true;
    clearInterval(otpTimer);
    otpTimer = setInterval(() => {
      btn.innerText = `Resend OTP (${left--}s)`;
      if (left < 0) { clearInterval(otpTimer); btn.disabled = false; btn.innerText = "Resend OTP"; }
    }, 1000);
  } catch (err) {
    console.error(err);
    resetRecaptcha();
    toast(phoneError(err));
  } finally { loading(false); }
};

window.verifyOtp = async function () {
  const code = normalizeString($("otp")?.value);
  if (!confirmationResult) return toast("Tap Send OTP first");
  if (!/^\d{6}$/.test(code)) return toast("Enter the 6-digit OTP");
  try {
    loading(true);
    await confirmationResult.confirm(code); // onAuthStateChanged takes over from here
    confirmationResult = null;
    clearInterval(otpTimer);
    hide("otpBox");
    $("phone").value = "";
    toast("Mobile login successful");
  } catch (err) { console.error(err); toast(phoneError(err)); }
  finally { loading(false); }
};

window.logout = async function () {
  try {
    clearTimeout(lunchTimer);
    stopListeners();
    resetSession();
    clearSession();
    pageStack = [];
    confirmationResult = null;
    await signOut(auth);
    toast("Logged Out");
  } catch (err) { console.error(err); toast(err.message); }
};

/* ---------- NAVIGATION ---------- */
window.chooseAdmin = () => showOnly("adminChoicePage");
window.chooseEmployee = () => showOnly("employeePage");
window.backToRole = () => showOnly("rolePage");
window.showCreateCompany = () => showOnly("createCompanyPage");
window.showCompanyLogin = () => showOnly("companyLoginPage");
window.backToAdminChoice = () => showOnly("adminChoicePage");

/* =====================================================================
   SECURE ACCESS MODEL
   companyDirectory/{sha256(name)} -> {companyId, companyName, ownerUid}   (look up by name only)
   companies/{id}/private/access   -> {adminPassHash, joinCodeHash}        (owner can read; rules compare)
   companies/{id}/members/{uid}    -> {role: ADMIN | EMPLOYEE, accessCode} (decides what a user may do)
   The password / join code are never stored as plain data that other users can read.
   ===================================================================== */
// phones sometimes add invisible characters or special spaces; remove them so typing never breaks a match
const cleanTyped = (v) => String(v === null || v === undefined ? "" : v).replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ").trim();
const nameKey = (name) => sha256(normalizeString(name).toLowerCase());
const codeHash = (cid, kind, secret) => sha256(`${cid}:${kind}:${secret}`);
let pending = null; // company found by name, waiting for the admin password

async function lookupCompany(name) {
  // exact name first, then the same name with extra spaces squeezed out (double spaces, spaces around commas)
  const raw = cleanTyped(name), tries = [raw, raw.replace(/\s+/g, " "), raw.replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ")];
  for (const t of [...new Set(tries)]) {
    const dir = await getDoc(doc(db, "companyDirectory", await nameKey(t)));
    if (dir.exists()) return { id: dir.data().companyId, name: dir.data().companyName };
  }
  return null;
}

async function loadCompany(id) {
  const snap = await getDoc(doc(db, "companies", id));
  if (!snap.exists()) throw new Error("Company data not found");
  return snap.data();
}

/* ---------- CREATE COMPANY ---------- */
window.createCompany = async function () {
  const companyName = normalizeString($("companyName")?.value);
  const adminPassword = normalizeString($("adminPassword")?.value);
  const code = normalizeString($("joinCode")?.value);
  if (!companyName || !adminPassword || !code) return toast("Please fill all fields");

  try {
    loading(true);
    const dirRef = doc(db, "companyDirectory", await nameKey(companyName));
    if ((await getDoc(dirRef)).exists()) return toast("Company already exists");

    const compRef = doc(collection(db, "companies"));
    const id = compRef.id;
    const uid = currentUser.uid;
    const adminHash = await codeHash(id, "admin", adminPassword);

    await setDoc(dirRef, { companyId: id, companyName, ownerUid: uid });
    const payload = {
      companyName, companyNameLower: companyName.toLowerCase(),
      ownerUid: uid, geo: null, shopGeo: null, createdAt: serverTimestamp()
    };
    await setDoc(compRef, payload);
    await setDoc(doc(db, "companies", id, "private", "access"), {
      adminPassHash: adminHash, joinCodeHash: await codeHash(id, "join", code), joinCode: code
    });
    await setDoc(doc(db, "companies", id, "members", uid), {
      uid, admin: true, adminCode: adminHash, email: contactOf(currentUser), createdAt: serverTimestamp()
    });

    companyID = id; companyData = payload; currentRole = "ADMIN"; displayName = "Owner";
    openDashboard();
    toast("Company Created Successfully");
  } catch (err) { console.error(err); toast("Could not create company: " + err.message); }
  finally { loading(false); }
};

/* ---------- ADMIN LOGIN (company name + password, ANY Google account) ---------- */
window.findCompany = async function () {
  const name = cleanTyped($("loginCompany")?.value);
  if (!name) return toast("Enter Company Name");
  try {
    loading(true);
    const found = await lookupCompany(name);
    if (found) pending = { ...found, legacy: null };
    else {
      // company made before the security upgrade: only the Google account that created it can open it once
      const snap = await getDocs(query(collection(db, "companies"), where("adminUID", "==", currentUser.uid)));
      const m = snap.docs.find((d) => normalizeString(d.data().companyName).toLowerCase() === name.toLowerCase());
      if (!m) return toast("Company not found");
      pending = { id: m.id, name: m.data().companyName, legacy: m.data() };
    }
    $("companyLabel").innerText = pending.name;
    showOnly("adminPasswordPage");
  } catch (err) { console.error(err); toast("Could not look up company: " + err.message); }
  finally { loading(false); }
};

async function migrateLegacy(id, d, password) {
  const uid = currentUser.uid;
  const adminHash = await codeHash(id, "admin", password);
  const join = normalizeString(d.companyCode || d.joinCode);
  await setDoc(doc(db, "companyDirectory", await nameKey(d.companyName)), { companyId: id, companyName: d.companyName, ownerUid: uid });
  await updateDoc(doc(db, "companies", id), {
    ownerUid: uid, adminPassHash: deleteField(), adminSalt: deleteField(), adminPassword: deleteField(),
    joinCode: deleteField(), companyCode: deleteField()
  });
  await setDoc(doc(db, "companies", id, "private", "access"), {
    adminPassHash: adminHash, joinCodeHash: join ? await codeHash(id, "join", join) : "", joinCode: join
  });
  await setDoc(doc(db, "companies", id, "members", uid), {
    uid, admin: true, adminCode: adminHash, email: contactOf(currentUser), createdAt: serverTimestamp()
  });
}

window.adminLogin = async function () {
  const password = normalizeString($("loginAdminPassword")?.value);
  if (!pending) return toast("Enter the company name first");
  if (!password) return toast("Enter admin password");

  try {
    loading(true);
    const id = pending.id;
    if (pending.legacy) {
      const d = pending.legacy;
      const ok = d.adminPassHash ? (await sha256(d.adminSalt + password)) === d.adminPassHash : password === d.adminPassword;
      if (!ok) return toast("Wrong Password");
      await migrateLegacy(id, d, password);
      toast("Company upgraded to the secure format. Employees must join again with the join code.");
    } else {
      const hash = await codeHash(id, "admin", password);
      // The password must match EXACTLY (capital letters, @ # and other symbols all count).
      // An account that is already admin/owner can read the stored hash: compare it here first,
      // so a wrong password never opens the dashboard.
      let stored = null;
      try { const sec = await getDoc(doc(db, "companies", id, "private", "access")); if (sec.exists()) stored = sec.data().adminPassHash || null; }
      catch (e) { stored = null; } // not readable yet (new admin): the database rule below decides
      if (stored !== null && stored !== hash) return toast("Wrong Password");
      try {
        // the Firestore rules accept this write ONLY if the hash matches the stored admin password
        await setDoc(doc(db, "companies", id, "members", currentUser.uid),
          { uid: currentUser.uid, admin: true, adminCode: hash, email: contactOf(currentUser) }, { merge: true });
      } catch (err) {
        if (err.code === "permission-denied") return toast("Wrong Password");
        throw err;
      }
    }
    companyData = await loadCompany(id);
    companyID = id; currentRole = "ADMIN"; displayName = "Owner"; pending = null;
    $("loginAdminPassword").value = "";
    openDashboard();
  } catch (err) { console.error(err); toast("Login failed: " + err.message); }
  finally { loading(false); }
};

/* ---------- EMPLOYEE LOGIN ---------- */
// the different ways a phone keyboard may have changed the join code (auto-capital first letter, caps lock)
function joinCodeVariants(code) {
  const v = [code, code.toLowerCase(), code.toUpperCase(), code.charAt(0).toLowerCase() + code.slice(1), code.charAt(0).toUpperCase() + code.slice(1), code.replace(/\s+/g, "")];
  return [...new Set(v.filter(Boolean))];
}
function joinErrorText(err) {
  const c = err && err.code;
  if (c === "unavailable" || c === "deadline-exceeded" || (err && /network|offline|Failed to fetch/i.test(err.message || "")))
    return "No internet connection. Check the connection and try again.";
  if (c === "permission-denied")
    return "The database refused this step. The owner must publish the latest firestore.rules in Firebase, then try again.";
  if (c === "unauthenticated") return "You are signed out. Please sign in again.";
  return "Could not join: " + ((err && err.message) || "unknown error") + (c ? " (" + c + ")" : "");
}

window.employeeLogin = async function () {
  const name = cleanTyped($("employeeName")?.value);
  const companyName = cleanTyped($("employeeCompanyName")?.value);
  const code = cleanTyped($("employeeJoinCode")?.value);
  if (name && !companyName && !code && (await isDevName(name))) return startDevFlow();
  if (!name || !companyName || !code) return toast("Please fill all fields");
  if (!currentUser) return toast("You are signed out. Please sign in again.");

  try {
    loading(true);
    let found;
    try { found = await lookupCompany(companyName); }
    catch (err) { console.error("Company lookup", err); return toast(joinErrorText(err)); }
    if (!found) return toast(`No company called "${companyName}" was found. Type the name exactly as the owner set it (the owner can see it in ⚙ Settings).`);

    // the database accepts this ONLY when the join code is right; try the ways a keyboard may have changed it
    const memRef = doc(db, "companies", found.id, "members", currentUser.uid);
    let joined = false, lastErr = null;
    for (const v of joinCodeVariants(code)) {
      try {
        await setDoc(memRef, { uid: currentUser.uid, employee: true, joinCode: await codeHash(found.id, "join", v), email: contactOf(currentUser) }, { merge: true });
        joined = true;
        break;
      } catch (err) {
        lastErr = err;
        if (err.code !== "permission-denied") break; // a real problem (internet etc.), not a wrong code
      }
    }
    if (!joined) {
      console.error("Join refused", lastErr);
      if (lastErr && lastErr.code !== "permission-denied") return toast(joinErrorText(lastErr));
      return toast("The join code is wrong. Ask the owner for the current code (shown in ⚙ Settings → Employee join code). Note: the admin password is not the join code.");
    }

    try { companyData = await loadCompany(found.id); }
    catch (err) { console.error("Company read", err); return toast(joinErrorText(err)); }
    companyID = found.id; currentRole = "EMPLOYEE"; displayName = name;

    try {
      await setDoc(doc(db, "companies", companyID, "staff", currentUser.uid),
        { uid: currentUser.uid, name, email: contactOf(currentUser), joinedAt: serverTimestamp() }, { merge: true });
    } catch (err) { console.warn("Staff list not updated (the dashboard still opens)", err); }

    openDashboard();
  } catch (err) { console.error(err); toast(joinErrorText(err)); }
  finally { loading(false); }
};

/* ---------- DASHBOARD ---------- */
function openDashboard() {
  pageStack = ["rolePage"]; // BACK from the dashboard goes to "Select Role", never to the login
  showOnly("app");
  saveSession();
  $("companyTitle").innerText = companyData.companyName;
  if ($("tbCompany")) $("tbCompany").innerText = companyData.companyName;
  $("roleBadge").innerText = currentRole;

  const admin = currentRole === "ADMIN";
  // Admin-only controls: history, attendance log, geo-fence, Excel import
  ["staffDisplay", "viewAttBtn", "adminGeoPanel", "adminShopPanel", "movementBtn", "taskMgmtBtn", "suiteBtn", "placesBtn", "settingsBtn", "historyBtn", "importBtn", "templateBtn", "studioBtn"].forEach(admin ? show : hide);
  if (!admin) closeHistoryModal();
  admin ? hide("markAttBtn") : show("markAttBtn");
  admin ? hide("markOutBtn") : show("markOutBtn");
  admin ? hide("lunchBtn") : show("lunchBtn");
  admin ? hide("taskEmpBtn") : show("taskEmpBtn");
  admin ? hide("myWorkBtn") : show("myWorkBtn");
  admin ? show("shopBtn") : hide("shopBtn");
  admin ? show("noteBtn") : hide("noteBtn");
  admin ? show("mktBtn") : hide("mktBtn");

  if (admin && companyData.geo) {
    $("geoLat").value = companyData.geo.lat;
    $("geoLng").value = companyData.geo.lng;
    $("geoRadius").value = companyData.geo.radius;
  }
  if (admin && companyData.shopGeo) {
    $("shopLat").value = companyData.shopGeo.lat;
    $("shopLng").value = companyData.shopGeo.lng;
    $("shopRadius").value = companyData.shopGeo.radius;
  }
  startRealtime();
  startTasks();
  suite.start();
  enquiry.start();
  shop.start();
  marketing.start();
  ui.start();
  if (!admin) {
    startTracking(); watchMembership(); checkLocationAccess(); refreshAttendanceButton();
    const h = setInterval(refreshAttendanceButton, 300000); // a new day: the button works again
    unsubs.push(() => clearInterval(h));
  }
}

function startRealtime() {
  stopListeners();
  const base = ["companies", companyID];
  unreadMoves = 0;
  updateMoveBadge();

  // extra attendance places added by the owner
  unsubs.push(onSnapshot(collection(db, ...base, "places"), (snap) => {
    placesList = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderPlaces();
  }, (e) => console.error("Places listener:", e)));

  // live company settings (so a changed shop radius reaches employees immediately)
  unsubs.push(onSnapshot(doc(db, ...base), (s) => {
    if (s.exists()) {
      companyData = { ...companyData, ...s.data() };
      if ($("companyTitle")) $("companyTitle").innerText = companyData.companyName || "";
      if ($("tbCompany")) $("tbCompany").innerText = companyData.companyName || "";
      ui.refresh();
      if (currentRole === "EMPLOYEE") updateTrackNow();
    }
  }, (e) => console.error("Company listener:", e)));

  unsubs.push(onSnapshot(collection(db, ...base, "inventory"), (snap) => {
    inventory = snap.docs.map((d) => { const x = d.data(); return { id: d.id, ...x, createdMs: x.createdAt?.toDate ? x.createdAt.toDate().getTime() : 0 }; });
    filterInventory();
    if (selectedItem && $("editModal").classList.contains("open")) refreshItemWindow();
    updateDashboard();
  }, (e) => console.error("Inventory listener:", e)));

  if (currentRole === "ADMIN") {
    unsubs.push(onSnapshot(query(collection(db, ...base, "history"), orderBy("time", "desc")), (snap) => {
      historyList = snap.docs.map((d) => { const x = d.data(); return { ...x, ms: x.time?.toDate ? x.time.toDate().getTime() : Date.now() }; });
      ui.refresh(); // dashboard charts and the Transactions page
    }, (e) => console.error("History listener:", e)));

    unsubs.push(onSnapshot(collection(db, ...base, "staff"), (snap) => {
      // the document id is the employee's account id; older records may miss the uid / name fields
      staffList = snap.docs.map((d) => { const x = d.data() || {}; return { ...x, uid: x.uid || d.id, name: x.name || x.email || "Employee", _id: d.id }; });
      syncTeam();
      const names = staffList.map((s) => escapeHTML(s.name));
      $("staffNames").innerHTML = names.length ? names.join(", ") : "None";
      if ($("staffCount")) $("staffCount").innerText = staffList.length || "";
      renderPresence();
      ui.refresh();
    }, (e) => console.error("Staff listener:", e)));

    // employee left / entered shop radius events
    let firstMoveSnap = true;
    unsubs.push(onSnapshot(query(collection(db, ...base, "movements"), orderBy("time", "desc")), (snap) => {
      movementsList = snap.docs.map((d) => d.data());
      setTimeout(() => shop.bump(), 0);
      $("movementBody").innerHTML = snap.docs.map((d) => {
        const m = d.data();
        const left = m.type === "LEFT";
        return `<tr><td>${escapeHTML(m.name)}</td>
          <td><span class="${left ? "badge-low" : "badge-in"}">${left ? "LEFT radius" : "ENTERED radius"}</span>${m.place && m.place !== "Shop" ? "<br><small>" + escapeHTML(m.place) + "</small>" : ""}</td>
          <td>${fmtTime(m.time)}</td><td>${Math.round(m.distance ?? 0)} m${m.note ? " <small>(" + escapeHTML(m.note) + ")</small>" : ""}</td></tr>`;
      }).join("") || '<tr><td colspan="4">No movement recorded yet</td></tr>';

      if (!firstMoveSnap) {
        snap.docChanges().forEach((c) => {
          if (c.type === "added" && !c.doc.metadata.hasPendingWrites) notifyMovement(c.doc.data());
        });
      }
      firstMoveSnap = false;
    }, (e) => console.error("Movement listener:", e)));

    const onAtt = (snap) => {
      lastAttSnap = snap;
      // In time of each employee for each day, so an Out row can show how long they worked
      const inTimes = {};
      snap.docs.forEach((d) => { const a = d.data(); if (a.type !== "OUT" && a.time?.toDate) inTimes[a.uid + "_" + a.date] = a.time.toDate(); });
      attSnapCache = snap.docs.map((d) => { const a = d.data(); return { ...a, ms: a.time?.toDate ? a.time.toDate().getTime() : 0 }; });
      const flags = {};
      attDays([...attSnapCache, ...shop.getLunches()], shop.getSettings()).forEach((r) => { flags[r.uid + "_" + r.date] = r; });
      setTimeout(() => shop.bump(), 0);
      ui.refresh();
      $("attendanceBody").innerHTML = snap.docs.map((d) => {
        const a = d.data(), out = a.type === "OUT";
        const t = a.time?.toDate ? fmtDT(a.time.toDate()) : "";
        const dist = a.distance !== undefined && a.distance !== null
          ? Math.round(a.distance) + " m" + (a.accuracy ? " (±" + Math.round(a.accuracy) + ")" : "") : "-";
        let worked = "";
        const tin = inTimes[a.uid + "_" + a.date], fl = flags[a.uid + "_" + a.date];
        if (out && tin && a.time?.toDate) {
          const mins = Math.max(0, Math.round((a.time.toDate() - tin) / 60000));
          worked = `<div class="att-worked">${Math.floor(mins / 60)}h ${mins % 60}m</div>`;
          if (fl && fl.otMin) worked += `<div class="ot-tag">Overtime: ${Math.floor(fl.otMin / 60)}h ${fl.otMin % 60}m</div>`;
        }
        if (!out && fl && fl.late) worked += `<div class="late-tag">⚠ Late: ${Math.floor(fl.lateMin / 60)}h ${fl.lateMin % 60}m</div>`;
        if (!out && fl && fl.lunchAt) worked += `<div class="ot-tag">🍱 Lunch: ${clock(new Date(fl.lunchAt))} – ${clock(new Date(fl.lunchAt + LUNCH_MS))}</div>`;
        const badge = out ? `<span class="att-tag att-out">Attendance Out</span>` : `<span class="att-tag att-in">Attendance In</span>`;
        return `<tr><td>${escapeHTML(a.name)}</td><td>${badge}${worked}</td><td>${t}</td><td>${dist}</td></tr>`;
      }).join("");
    };
    unsubs.push(onSnapshot(query(collection(db, ...base, "attendance"), orderBy("time", "desc")), onAtt, (e) => console.error("Attendance listener:", e)));
    reAtt = () => { if (lastAttSnap) onAtt(lastAttSnap); };
  }
}

/* ---------- ADD / EDIT / DELETE PRODUCT ---------- */
window.addItem = async function () {
  const name = normalizeString($("itemName")?.value);
  if (!name) return toast("Enter Product Name");
  try {
    loading(true);
    const itemRef = await addDoc(collection(db, "companies", companyID, "inventory"), {
      name,
      category: normalizeString($("itemCategory")?.value) || "General",
      size: normalizeString($("itemSize")?.value) || "-",
      unit: normalizeString($("itemUnit")?.value) || "-",
      qty: Math.max(0, Number($("itemQty")?.value) || 0),
      hold: 0,
      broken: 0,
      photoUrl: "",
      photo: newItemPhoto ? newItemPhoto.thumb : "",
      price: Math.max(0, Number($("itemPrice")?.value) || 0),
      minQty: Math.max(0, Number($("itemMinQty")?.value) || 5),
      createdBy: currentUser.uid,
      createdAt: serverTimestamp()
    });
    if (newItemPhoto) {
      try { await setDoc(doc(db, "companies", companyID, "itemPhotos", itemRef.id), { img: newItemPhoto.full, updatedAt: serverTimestamp() }); }
      catch (e) { console.error("Full-size photo not saved", e); }
    }
    ["itemName", "itemCategory", "itemSize", "itemUnit", "itemQty", "itemPrice"].forEach((i) => ($(i).value = ""));
    $("itemMinQty").value = 5;
    window.clearNewItemPhoto();
    toast("Product Added");
  } catch (err) { console.error(err); toast("Failed to add product: " + err.message); }
  finally { loading(false); }
};

window.editItem = function (id) {
  selectedItem = inventory.find((i) => i.id === id);
  if (!selectedItem) return;
  $("modalTitle").innerText = "Item: " + (selectedItem.name || "Unnamed Item");
  $("currentStock").innerText = selectedItem.qty ?? 0;
  $("currentHold").innerText = selectedItem.hold ?? 0;
  $("currentBroken").innerText = selectedItem.broken ?? 0;
  $("transactionQty").value = "";
  if ($("stockAfter")) $("stockAfter").innerHTML = "";
  $("moveGodown").value = "";
  lotPick = "_";
  clearNewShadePhoto();
  fillLots();

  if (currentRole === "ADMIN") {
    show("adminEditGroup"); show("adminDeleteGroup");
    $("editName").value = selectedItem.name || "";
    $("editCategory").value = selectedItem.category || "General";
    $("editSize").value = selectedItem.size || "-";
    $("editUnit").value = selectedItem.unit || "-";
    $("editPrice").value = selectedItem.price ?? 0;
    $("editMinQty").value = selectedItem.minQty ?? 5;
    $("editTileL").value = selectedItem.tileL || "";
    $("editTileW").value = selectedItem.tileW || "";
    $("editPcsBox").value = selectedItem.pcsPerBox || "";
    $("editBoxSqft").value = selectedItem.boxSqft || "";
    $("editSupplier").value = selectedItem.supplier || "";
    $("editSupplierPhone").value = selectedItem.supplierPhone || "";
    const ti = tileInfo(selectedItem);
    $("editTileHint").innerText = ti.boxSqft ? `One box covers ${Math.round(ti.boxSqft * 100) / 100} sq ft` + (ti.guessed ? " (tile size read from Size)" : "") : "Set the tile size and pieces per box to use the tile calculator.";
    showEditPhoto(selectedItem.photo || selectedItem.photoUrl || "");
  } else {
    hide("adminEditGroup"); hide("adminDeleteGroup");
  }
  $("editModal").classList.add("open");
};

/* ---------- shade / batch / godown of the open item ---------- */
let lotPick = "_"; // "_" = stock without a shade / batch, "+" = new shade / batch (Stock IN), else the batch id
window.selectedItemId = () => (selectedItem ? selectedItem.id : undefined);
function godownNames() {
  const g = new Set();
  inventory.forEach((i) => Object.values(i.lots || {}).forEach((l) => { if (l.godown) g.add(String(l.godown).trim()); }));
  return [...g].filter(Boolean).sort();
}
function fillLots() {
  const it = selectedItem;
  if (!it) return;
  const sum = lotSummary(it), lots = Object.entries(it.lots || {}).sort((a, b) => lotLabel(a[1]).localeCompare(lotLabel(b[1])));
  if (lotPick !== "_" && lotPick !== "+" && !(it.lots || {})[lotPick]) lotPick = "_";
  const opt = (v, label) => `<option value="${escapeHTML(v)}" ${lotPick === v ? "selected" : ""}>${label}</option>`;
  $("lotSel").innerHTML = opt("_", `No shade / batch – stock ${sum.genQty}${sum.genHold ? ", hold " + sum.genHold : ""}`)
    + lots.map(([id, l]) => opt(id, `${escapeHTML(lotLabel(l))} – stock ${Number(l.qty) || 0}${Number(l.hold) ? ", hold " + Number(l.hold) : ""}`)).join("")
    + opt("+", "➕ New shade / batch (for Stock IN)");
  $("godownList").innerHTML = godownNames().map((g) => `<option value="${escapeHTML(g)}">`).join("");
  lotChangedUI();
}
function lotChangedUI() { $("newLotBox").classList.toggle("hidden", lotPick !== "+"); renderShades(); }

/* ---------- 🎨 shades of the open item: add / remove, with a photo (owner and employees) ---------- */
let newShadePhoto = null, shadePhotoFor = null;
const shadePhotoId = (itemId, lotId) => itemId + "_" + lotId;
function renderShades() {
  const el = $("shadeList");
  if (!el || !selectedItem) return;
  const lots = Object.entries(selectedItem.lots || {}).sort((a, b) => lotLabel(a[1]).localeCompare(lotLabel(b[1])));
  $("shadeCount").innerText = lots.length;
  el.innerHTML = lots.length ? lots.map(([id, l]) => `<div class="shade-card">
      ${l.photo ? `<img src="${escapeHTML(l.photo)}" alt="" class="shade-thumb" onclick="viewShadePhoto('${escapeHTML(id)}')" title="Tap to see the full photo">` : `<div class="shade-thumb shade-empty">🎨</div>`}
      <div class="shade-info"><b class="notr">${escapeHTML(lotLabel(l))}</b><div class="lot-line">Stock: ${Number(l.qty) || 0}${Number(l.hold) ? " · Hold: " + Number(l.hold) : ""}</div></div>
      <div class="shade-btns"><button class="edit-btn btn-sm" onclick="pickShadePhotoFor('${escapeHTML(id)}')">📷 Photo</button>
        <button class="bin btn-sm" onclick="removeShade('${escapeHTML(id)}')">🗑 Remove</button></div></div>`).join("")
    : `<p class="hint">No shades yet. Add the shades of this tile below (with a photo), then choose the shade when you do Stock IN / OUT.</p>`;
}
window.pickNewShadePhoto = async function (input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  try { loading(true); newShadePhoto = await makeItemPhoto(file); $("newShadePreview").src = newShadePhoto.thumb; show("newShadePreview"); show("newShadePhotoClear"); }
  catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};
window.clearNewShadePhoto = () => { newShadePhoto = null; $("newShadePreview").src = ""; hide("newShadePreview"); hide("newShadePhotoClear"); };
const photoErr = (err) => (err && err.code === "permission-denied" ? "The owner must publish the latest firestore.rules in Firebase first" : (err && err.message) || "Error");
window.addShade = async function () {
  if (!selectedItem) return;
  const l = { shade: normalizeString($("newShadeName").value), batch: normalizeString($("newShadeBatch").value), godown: normalizeString($("newShadeGodown").value) };
  if (!l.shade && !l.batch) return toast("Type the shade name (or batch)");
  const same = Object.values(selectedItem.lots || {}).some((x) => (x.shade || "") === l.shade && (x.batch || "") === l.batch && (x.godown || "") === l.godown);
  if (same) return toast("This shade is already there");
  const id = newLotId();
  try {
    loading(true);
    await updateDoc(doc(db, "companies", companyID, "inventory", selectedItem.id), {
      ["lots." + id]: { ...l, qty: 0, hold: 0, keep: true, photo: newShadePhoto ? newShadePhoto.thumb : "", addedAt: Date.now(), addedBy: displayName || "" }
    });
    if (newShadePhoto) {
      try { await setDoc(doc(db, "companies", companyID, "itemPhotos", shadePhotoId(selectedItem.id, id)), { img: newShadePhoto.full, updatedAt: serverTimestamp() }); }
      catch (e) { console.warn("Full-size shade photo not saved", e); }
    }
    addHistory("ADD SHADE [" + lotLabel(l, true) + "]", 0, selectedItem.name);
    ["newShadeName", "newShadeBatch", "newShadeGodown"].forEach((i) => ($(i).value = ""));
    clearNewShadePhoto();
    toast("Shade added");
  } catch (err) { console.error(err); toast(photoErr(err)); }
  finally { loading(false); }
};
window.pickShadePhotoFor = (id) => { shadePhotoFor = id; $("shadePhotoFile").click(); };
window.setShadePhoto = async function (input) {
  const file = input.files && input.files[0];
  input.value = "";
  const id = shadePhotoFor;
  if (!file || !selectedItem || !id || !(selectedItem.lots || {})[id]) return;
  try {
    loading(true);
    const p = await makeItemPhoto(file);
    await updateDoc(doc(db, "companies", companyID, "inventory", selectedItem.id), { ["lots." + id + ".photo"]: p.thumb, ["lots." + id + ".keep"]: true });
    try { await setDoc(doc(db, "companies", companyID, "itemPhotos", shadePhotoId(selectedItem.id, id)), { img: p.full, updatedAt: serverTimestamp() }); }
    catch (e) { console.warn("Full-size shade photo not saved", e); }
    toast("Photo saved");
  } catch (err) { console.error(err); toast(photoErr(err)); }
  finally { loading(false); }
};
window.removeShade = async function (id) {
  if (!selectedItem) return;
  const l = (selectedItem.lots || {})[id];
  if (!l) return;
  const q = (Number(l.qty) || 0) + (Number(l.hold) || 0);
  const msg = q > 0 ? `Remove ${lotLabel(l)}? Its ${q} box(es) stay in stock as "No shade / batch".` : `Remove ${lotLabel(l)}?`;
  if (!(await askConfirm(msg))) return;
  try {
    loading(true);
    await updateDoc(doc(db, "companies", companyID, "inventory", selectedItem.id), { ["lots." + id]: deleteField() });
    deleteDoc(doc(db, "companies", companyID, "itemPhotos", shadePhotoId(selectedItem.id, id))).catch(() => {});
    addHistory("REMOVE SHADE [" + lotLabel(l, true) + "]", q, selectedItem.name);
    toast("Shade removed");
  } catch (err) { console.error(err); toast(photoErr(err)); }
  finally { loading(false); }
};
window.viewShadePhoto = async function (id) {
  const l = selectedItem && (selectedItem.lots || {})[id];
  if (!l) return;
  $("photoBigTitle").innerText = (selectedItem.name || "") + " – " + lotLabel(l);
  $("photoBig").src = l.photo || "";
  $("photoModal").classList.add("open");
  try {
    const d = await getDoc(doc(db, "companies", companyID, "itemPhotos", shadePhotoId(selectedItem.id, id)));
    if (d.exists() && d.data().img && $("photoModal").classList.contains("open")) $("photoBig").src = d.data().img;
  } catch (e) { /* the small photo stays */ }
};
window.lotChanged = () => { lotPick = $("lotSel").value; lotChangedUI(); };
function refreshItemWindow() {
  const fresh = inventory.find((i) => i.id === selectedItem.id);
  if (!fresh) return;
  selectedItem = fresh;
  $("currentStock").innerText = fresh.qty ?? 0;
  $("currentHold").innerText = fresh.hold ?? 0;
  $("currentBroken").innerText = fresh.broken ?? 0;
  const keep = lotPick;
  lotPick = keep; fillLots();
}

window.closeEditModal = function () {
  $("editModal").classList.remove("open");
  selectedItem = null;
};

window.saveItem = async function () {
  if (!selectedItem || currentRole !== "ADMIN") return;
  try {
    loading(true);
    await updateDoc(doc(db, "companies", companyID, "inventory", selectedItem.id), {
      name: normalizeString($("editName").value) || "Unnamed Item",
      category: normalizeString($("editCategory").value) || "General",
      size: normalizeString($("editSize").value) || "-",
      unit: normalizeString($("editUnit").value) || "-",
      price: Math.max(0, Number($("editPrice").value) || 0),
      minQty: Math.max(0, Number($("editMinQty").value) || 0),
      tileL: Math.max(0, Number($("editTileL").value) || 0),
      tileW: Math.max(0, Number($("editTileW").value) || 0),
      pcsPerBox: Math.max(0, Math.round(Number($("editPcsBox").value) || 0)),
      boxSqft: Math.max(0, Number($("editBoxSqft").value) || 0),
      supplier: normalizeString($("editSupplier").value),
      supplierPhone: normalizeString($("editSupplierPhone").value)
    });
    await addHistory("UPDATE DETAILS", 0, normalizeString($("editName").value));
    toast("Product Updated");
    closeEditModal();
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};

// delete from the list or the details window (same checks and history as the Update window)
window.deleteItemById = (id) => { selectedItem = inventory.find((i) => i.id === id); return window.deleteItem(); };
window.deleteItem = async function () {
  if (!selectedItem || currentRole !== "ADMIN") return;
  if (!(await askConfirm("Delete this product?"))) return;
  try {
    loading(true);
    const { id, name, qty } = selectedItem;
    await deleteDoc(doc(db, "companies", companyID, "inventory", id));
    deleteDoc(doc(db, "companies", companyID, "itemPhotos", id)).catch(() => {});
    await addHistory("DELETE ITEM", qty, name);
    toast("Product Deleted");
    closeEditModal();
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};

/* ---------- STOCK: IN / OUT / HOLD / RELEASE / FINAL OUT ----------
   FIXES:
   - RELEASE now releases only the quantity typed (empty = whole hold) instead of always everything
   - reads fresh data inside a transaction, so two users can't overwrite each other
   - FINAL OUT permanently removes held stock (hold goes down, stock is NOT changed)
   - negative / zero / decimal amounts are rejected                                      */
const ACTION_LABEL = { IN: "STOCK IN", OUT: "STOCK OUT", HOLD: "HOLD", RELEASE: "RELEASE HOLD", FINAL: "FINAL OUT", BROKEN: "BROKEN STOCK", BROKENOUT: "BROKEN OUT" };

const newLotId = () => "L" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// 🔔 tell the owner when an item goes low or runs out (written by whoever changed the stock)
async function stockEvent(itemId, name, before, after, min) {
  min = Number(min ?? 5) || 0;
  let type = null;
  if (after <= 0 && before > 0) type = "OUT";
  else if (min > 0 && after <= min && before > min) type = "LOW";
  if (!type) return;
  try {
    await addDoc(collection(db, "companies", companyID, "notifications"), { type, item: name || "", itemId, qty: after, min,
      by: currentUser.uid, byName: displayName || contactOf(currentUser) || "", at: serverTimestamp() });
  } catch (e) { console.warn("Notification not saved", e); }
}
window.__stockEvent = stockEvent;
// ---- what a stock action will do (shown live under the amount, and in the confirmation) ----
const CONFIRM_TYPES = ["HOLD", "RELEASE", "FINAL", "BROKEN", "BROKENOUT", "MOVE"];
const ACTION_WORD = { IN: "Stock IN", OUT: "Stock OUT", HOLD: "HOLD", RELEASE: "RELEASE (hold back to stock)", FINAL: "FINAL OUT (hold delivered)", BROKEN: "BROKEN (stock to broken)", BROKENOUT: "BROKEN OUT (remove broken)", MOVE: "MOVE to another godown" };
function stockPreview(type, qty) {
  const i = selectedItem; if (!i) return null;
  const lots = i.lots || {}, sum = lotSummary(i), lot = lotPick !== "_" && lotPick !== "+" ? lots[lotPick] : null;
  const avail = lot ? Number(lot.qty) || 0 : sum.genQty, onHold = lot ? Number(lot.hold) || 0 : sum.genHold;
  const amt = qty === null ? onHold : qty;
  let s = Number(i.qty) || 0, h = Number(i.hold) || 0, b = Number(i.broken) || 0, err = "";
  switch (type) {
    case "IN": s += amt; break;
    case "OUT": if (avail < amt) err = `Only ${avail} available`; s -= amt; break;
    case "HOLD": if (avail < amt) err = `Only ${avail} available`; s -= amt; h += amt; break;
    case "RELEASE": if (onHold < amt) err = `Only ${onHold} on hold`; h -= amt; s += amt; break;
    case "FINAL": if (onHold < amt) err = `Only ${onHold} on hold`; h -= amt; break;
    case "BROKEN": if (avail < amt) err = `Only ${avail} available`; s -= amt; b += amt; break;
    case "BROKENOUT": if (b < amt) err = `Only ${b} in broken stock`; b -= amt; break;
    case "MOVE": if (avail < amt) err = `Only ${avail} available`; break;
  }
  if (!(amt > 0)) err = type === "RELEASE" || type === "FINAL" ? "Nothing is on hold" : "Enter the amount";
  const where = lot ? " [" + lotLabel(lot) + "]" : "";
  const target = type === "MOVE" ? " → 🏬 " + normalizeString($("moveGodown").value) : "";
  return { error: err, text: `${ACTION_WORD[type]}\nAmount: ${amt} × ${i.name}${where}${target}\nStock: ${Number(i.qty) || 0} → ${s}\nHold: ${Number(i.hold) || 0} → ${h}\nBroken: ${Number(i.broken) || 0} → ${b}\n\nContinue?` };
}
window.stockHint = () => {
  const el = $("stockAfter"); if (!el || !selectedItem) return;
  const raw = normalizeString($("transactionQty").value), q = Number(raw);
  if (!raw || !(q > 0)) { el.innerHTML = ""; return; }
  const i = selectedItem, s = Number(i.qty) || 0, h = Number(i.hold) || 0;
  el.innerHTML = `<span>After IN: ${s + q}</span> · <span>After OUT: ${s - q}</span> · <span>After HOLD: ${s - q} + ${h + q}</span>` + (q > s ? ` <span class="txt-red">Only ${s} in stock</span>` : "");
};

async function updateStock(type) {
  if (!selectedItem) return;
  const raw = normalizeString($("transactionQty")?.value);
  const useAllHold = raw === "" && (type === "RELEASE" || type === "FINAL");
  const qty = Number(raw);

  if (!useAllHold && (!Number.isInteger(qty) || qty <= 0)) {
    return toast("Enter a valid whole-number quantity");
  }
  // which shade / batch
  let pick = lotPick, newLot = null;
  if (pick === "+") {
    if (type !== "IN") return toast("Choose an existing shade / batch for this. A new shade / batch is only for Stock IN");
    newLot = { shade: normalizeString($("lotShade").value), batch: normalizeString($("lotBatch").value), godown: normalizeString($("lotGodown").value) };
    if (!newLot.shade && !newLot.batch && !newLot.godown) return toast("Type the shade, batch or godown of the new stock");
  }
  if (type === "MOVE") {
    const target = normalizeString($("moveGodown").value);
    if (!target) return toast("Type the godown to move the stock to");
  }

  // important operations: show what will happen and ask first (the transaction below still checks the live stock)
  if (CONFIRM_TYPES.includes(type)) {
    const p = stockPreview(type, useAllHold ? null : qty);
    if (p && p.error) return toast(p.error);
    if (!(await askConfirm(p ? p.text : "Continue?"))) return;
  }
  const itemRef = doc(db, "companies", companyID, "inventory", selectedItem.id);
  try {
    loading(true);
    let lotText = "", ev = null;
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(itemRef);
      if (!snap.exists()) throw new Error("This item no longer exists");
      const d = snap.data();
      let stock = Number(d.qty) || 0;
      let hold = Number(d.hold) || 0;
      let broken = Number(d.broken) || 0;
      const lots = JSON.parse(JSON.stringify(d.lots || {}));
      const sum = lotSummary({ ...d, lots });
      let lot = null, id = pick;
      if (newLot) {
        // same shade + batch + godown already there: add to it
        id = Object.keys(lots).find((k) => (lots[k].shade || "") === newLot.shade && (lots[k].batch || "") === newLot.batch && (lots[k].godown || "") === newLot.godown) || newLotId();
        lots[id] = lots[id] || { ...newLot, qty: 0, hold: 0, addedAt: Date.now() };
      }
      if (id !== "_") { lot = lots[id]; if (!lot) throw new Error("This shade / batch no longer exists. Choose again"); lot.qty = Number(lot.qty) || 0; lot.hold = Number(lot.hold) || 0; }
      const avail = lot ? lot.qty : sum.genQty, onHold = lot ? lot.hold : sum.genHold;
      const amt = useAllHold ? onHold : qty;
      lotText = lot ? " [" + lotLabel(lot, true) + "]" : "";
      const tooFew = () => new Error(lot ? `Only ${avail} in ${lotLabel(lot)}. Do not mix shades: choose another shade / batch or a smaller amount` : `Only ${avail} without a shade / batch. Choose the shade / batch to take the stock from`);

      if (amt <= 0) throw new Error("Nothing is on hold");

      switch (type) {
        case "IN": stock += amt; if (lot) lot.qty += amt; break;
        case "OUT":
          if (avail < amt) throw tooFew();
          stock -= amt; if (lot) lot.qty -= amt; break;
        case "HOLD":
          if (avail < amt) throw tooFew();
          stock -= amt; hold += amt; if (lot) { lot.qty -= amt; lot.hold += amt; } break;
        case "RELEASE":
          if (onHold < amt) throw new Error("Only " + onHold + " on hold");
          hold -= amt; stock += amt; if (lot) { lot.hold -= amt; lot.qty += amt; } break;
        case "FINAL":
          if (onHold < amt) throw new Error("Only " + onHold + " on hold");
          hold -= amt; if (lot) lot.hold -= amt; break;
        case "BROKEN": // move from good stock to broken stock
          if (avail < amt) throw tooFew();
          stock -= amt; broken += amt; if (lot) lot.qty -= amt; break;
        case "BROKENOUT": // remove from broken stock permanently
          if (broken < amt) throw new Error("Only " + broken + " in broken stock");
          broken -= amt; break;
        case "MOVE": { // move part of a shade / batch to another godown (totals stay the same)
          const target = normalizeString($("moveGodown").value);
          if (avail < amt) throw tooFew();
          const src = lot || { shade: "", batch: "", godown: "" };
          const tid = Object.keys(lots).find((k) => (lots[k].shade || "") === (src.shade || "") && (lots[k].batch || "") === (src.batch || "") && (lots[k].godown || "") === target) || newLotId();
          if (tid === id) throw new Error("The stock is already in this godown");
          lots[tid] = lots[tid] || { shade: src.shade || "", batch: src.batch || "", godown: target, qty: 0, hold: 0, addedAt: Date.now() };
          lots[tid].qty = (Number(lots[tid].qty) || 0) + amt;
          if (lot) lot.qty -= amt;
          lotText = (lot ? " [" + lotLabel(lot, true) + "]" : "") + " → 🏬 " + target;
          break;
        }
      }
      // empty shades / batches are removed
      Object.keys(lots).forEach((k) => { if ((Number(lots[k].qty) || 0) <= 0 && (Number(lots[k].hold) || 0) <= 0 && !lots[k].keep && !lots[k].photo) delete lots[k]; });
      const upd = { qty: stock, hold, broken, lots };
      if (type === "OUT" || type === "FINAL") upd.lastOutAt = Date.now();
      ev = [Number(d.qty) || 0, stock, d.minQty, d.name];
      tx.update(itemRef, upd);
      tx.set(doc(collection(db, "companies", companyID, "history")), {
        action: (type === "MOVE" ? "MOVE GODOWN" : ACTION_LABEL[type]) + lotText, qty: amt, item: d.name, itemId: selectedItem.id,
        user: displayName || contactOf(currentUser) || "Unknown", time: serverTimestamp()
      });
    });
    toast("Stock Updated");
    if (ev) stockEvent(selectedItem.id, ev[3], ev[0], ev[1], ev[2]);
    ["lotShade", "lotBatch", "lotGodown"].forEach((i) => ($(i).value = ""));
    closeEditModal();
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
}

window.stockIn = () => updateStock("IN");
window.stockOut = () => updateStock("OUT");
window.holdStock = () => updateStock("HOLD");
window.releaseStock = () => updateStock("RELEASE");
window.finalOut = () => updateStock("FINAL");
window.brokenStock = () => updateStock("BROKEN");
window.brokenOut = () => updateStock("BROKENOUT");
window.moveStock = () => updateStock("MOVE");

async function addHistory(action, qty, item) {
  try {
    await addDoc(collection(db, "companies", companyID, "history"), {
      action, qty, item, user: displayName || contactOf(currentUser) || "Unknown", time: serverTimestamp()
    });
  } catch (err) { console.error("Audit log error:", err); }
}

/* ---------- MODALS ---------- */
window.showHistoryModal = () => { if (currentRole === "ADMIN") $("historyModal").classList.add("open"); };
window.closeHistoryModal = () => $("historyModal").classList.remove("open");
window.showAttendanceModal = () => { if (currentRole === "ADMIN") $("attendanceModal").classList.add("open"); };
window.closeAttendanceModal = () => $("attendanceModal").classList.remove("open");

/* ---------- ATTENDANCE + GEO-FENCE ---------- */
function distanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000, rad = (x) => (x * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// GPS readings jitter by 10-30 m, especially at first fix. Instead of trusting the first
// reading, watch for a few seconds and keep the MOST ACCURATE one.
function getPosition({ targetAccuracy = 15, maxWait = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("Geolocation not supported"));
    let best = null, done = false, watchId, timer;

    const finish = () => {
      if (done) return;
      done = true;
      navigator.geolocation.clearWatch(watchId);
      clearTimeout(timer);
      best ? resolve(best) : reject(new Error("Could not get your location. Turn on GPS and allow location access."));
    };

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!best || pos.coords.accuracy < best.coords.accuracy) best = pos;
        if (best.coords.accuracy <= targetAccuracy) finish();
      },
      (e) => { if (!best) { done = true; navigator.geolocation.clearWatch(watchId); clearTimeout(timer); reject(Object.assign(new Error("Location Error: " + e.message), { code: e.code })); } },
      { enableHighAccuracy: true, maximumAge: 0, timeout: maxWait }
    );
    timer = setTimeout(finish, maxWait);
  });
}

async function fetchInto(latId, lngId) {
  try {
    loading(true);
    toast("Getting precise location... stay still for a few seconds");
    const p = await getPosition({ targetAccuracy: 10, maxWait: 15000 });
    $(latId).value = p.coords.latitude;
    $(lngId).value = p.coords.longitude;
    toast(`Location fetched (accuracy ±${Math.round(p.coords.accuracy)} m)` +
      (p.coords.accuracy > 25 ? " - weak signal! Move outdoors and fetch again before saving" : ""));
  } catch (err) { toast(err.message); }
  finally { loading(false); }
}
window.getCurrentLocation = () => fetchInto("geoLat", "geoLng");
window.getShopLocation = () => fetchInto("shopLat", "shopLng");

window.saveGeoSettings = async function () {
  const lat = parseFloat($("geoLat").value), lng = parseFloat($("geoLng").value);
  const radius = parseFloat($("geoRadius").value);
  if (isNaN(lat) || isNaN(lng) || isNaN(radius) || radius <= 0) return toast("Enter valid latitude, longitude and radius");
  try {
    await updateDoc(doc(db, "companies", companyID), { geo: { lat, lng, radius } });
    companyData.geo = { lat, lng, radius };
    toast("Geo-fence saved");
  } catch (err) { console.error(err); toast(err.message); }
};

const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const attendanceRef = () => doc(db, "companies", companyID, "attendance", `${currentUser.uid}_${todayKey()}`);
// Attendance Out is its own record next to the In record:  userId_date_out  (also once per day)
const attendanceOutRef = () => doc(db, "companies", companyID, "attendance", `${currentUser.uid}_${todayKey()}_out`);
// 🍱 lunch break: one record a day (userId_date), always 1 hour
const LUNCH_MS = 60 * 60000;
const lunchRef = () => doc(db, "companies", companyID, "lunches", `${currentUser.uid}_${todayKey()}`);
let lunchTimer = null;
const clock = (t) => t ? t.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true }) : "";
const tsDate = (s) => s && s.exists() && s.data().time && s.data().time.toDate ? s.data().time.toDate() : null;

function setAttendanceButton(done, time) {
  const b = $("markAttBtn");
  if (!b) return;
  b.disabled = done;
  b.innerText = done ? "✅ Attendance In" + (time ? ": " + time : "") : "✅ Attendance In";
  b.style.opacity = done ? "0.7" : "1";
}
function setAttendanceOutButton(inDone, outDone, time) {
  const b = $("markOutBtn");
  if (!b) return;
  b.disabled = outDone;
  b.innerText = outDone ? "🚪 Attendance Out" + (time ? ": " + time : "") : "🚪 Attendance Out";
  b.style.opacity = outDone || !inDone ? "0.7" : "1";
  b.title = inDone ? "" : "Mark Attendance In first";
}
function setLunchButton(inDone, outDone, startAt) {
  const b = $("lunchBtn");
  if (!b) return;
  clearTimeout(lunchTimer);
  b.classList.remove("on-lunch");
  if (startAt) {
    const end = new Date(startAt.getTime() + LUNCH_MS), on = Date.now() < end.getTime();
    b.disabled = true;
    b.innerText = on ? `🍱 On lunch till ${clock(end)}` : `🍱 Lunch: ${clock(startAt)} – ${clock(end)}`;
    b.style.opacity = on ? "1" : "0.7";
    if (on) {
      b.classList.add("on-lunch");
      // when the hour is over: tell the employee and update the button
      lunchTimer = setTimeout(() => { pushAlert(`<b>⏰ Your lunch hour is over</b><br><small>Please get back to work.</small>`, "left"); setLunchButton(inDone, outDone, startAt); }, end.getTime() - Date.now() + 500);
    }
    b.title = "";
    return;
  }
  b.disabled = !inDone || outDone;
  b.innerText = "🍱 Lunch time";
  b.style.opacity = !inDone || outDone ? "0.7" : "1";
  b.title = !inDone ? "Mark Attendance In first" : outDone ? "Attendance Out is already marked" : "Start your 1-hour lunch break";
}
async function refreshAttendanceButton() {
  if (currentRole !== "EMPLOYEE" || !companyID) return;
  let inS = null, outS = null, luS = null;
  try { inS = await getDoc(attendanceRef()); } catch (e) {}
  try { outS = await getDoc(attendanceOutRef()); } catch (e) {}
  try { luS = await getDoc(lunchRef()); } catch (e) {}
  const inDone = !!(inS && inS.exists()), outDone = !!(outS && outS.exists());
  setAttendanceButton(inDone, clock(tsDate(inS)));
  setAttendanceOutButton(inDone, outDone, clock(tsDate(outS)));
  setLunchButton(inDone, outDone, luS && luS.exists() ? (tsDate(luS) || new Date()) : null);
}
window.refreshAttendanceButton = refreshAttendanceButton;
// 🍱 employee starts the 1-hour lunch break; the owner gets a notification with the time
window.startLunch = async function () {
  if (currentRole !== "EMPLOYEE" || !companyID) return;
  try {
    loading(true);
    let inS = null, outS = null, luS = null;
    try { inS = await getDoc(attendanceRef()); } catch (e) {}
    if (!inS || !inS.exists()) return toast("Mark Attendance In first, then start your lunch break.");
    try { outS = await getDoc(attendanceOutRef()); } catch (e) {}
    if (outS && outS.exists()) return toast("Your Attendance Out is already marked today.");
    try { luS = await getDoc(lunchRef()); } catch (e) {}
    if (luS && luS.exists()) { refreshAttendanceButton(); return toast("You have already taken your lunch break today."); }
    const back = clock(new Date(Date.now() + LUNCH_MS));
    if (!(await askConfirm(`Start your lunch break now? Lunch is 1 hour (back by ${back}). The owner will be told. It can be taken once a day.`))) return;
    await setDoc(lunchRef(), {
      type: "LUNCH", minutes: 60,
      name: displayName || contactOf(currentUser) || "Employee",
      uid: currentUser.uid,
      date: todayKey(),
      time: serverTimestamp()
    });
    toast(`Enjoy your lunch! Please be back by ${back}.`);
    refreshAttendanceButton();
  } catch (err) {
    console.error(err);
    toast(err.code === "permission-denied" ? "Lunch is already marked today, or Attendance In is missing. If this keeps happening, ask the owner to publish the latest firestore.rules." : err.message);
  } finally { loading(false); }
};

// GPS reading + geo-fence check, shared by Attendance In and Attendance Out. Returns null (after a message) if not allowed.
async function readShopLocation() {
  toast("Getting precise location... stay still for a few seconds");
  const pos = await getPosition({ targetAccuracy: 10, maxWait: 15000 });
  const acc = pos.coords.accuracy;
  // a small fence is only meaningful if the reading itself is reasonably precise
  if (acc > 30) {
    toast(`GPS signal too weak (±${Math.round(acc)} m). Move near a window or outdoors, keep GPS on, and try again.`);
    return null;
  }
  const fresh = (await getDoc(doc(db, "companies", companyID))).data(); // latest geo-fence
  let distance = null;
  if (fresh && fresh.geo) {
    distance = distanceMeters(pos.coords.latitude, pos.coords.longitude, fresh.geo.lat, fresh.geo.lng);
    // both the saved point and this reading have GPS error, so allow for it
    if (distance > fresh.geo.radius + acc) {
      toast(`You are about ${Math.round(distance)} m away (allowed ${fresh.geo.radius} m + GPS error ±${Math.round(acc)} m).`);
      return null;
    }
  }
  return { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: acc, distance };
}

window.markAttendance = async function () {
  try {
    loading(true);
    // ONE Attendance In per day: the record id is  userId_date,  so a second one is refused (also by the server rules)
    let existing = null;
    try { existing = await getDoc(attendanceRef()); } catch (e) {}
    if (existing && existing.exists()) {
      refreshAttendanceButton();
      return toast("Your Attendance In is already marked today. You can mark it again tomorrow.");
    }
    const loc = await readShopLocation();
    if (!loc) return;
    await setDoc(attendanceRef(), {
      type: "IN",
      name: displayName || contactOf(currentUser) || "Employee",
      uid: currentUser.uid,
      ...loc,
      date: todayKey(),
      time: serverTimestamp()
    });
    toast("Attendance In marked");
    refreshAttendanceButton();
  } catch (err) {
    console.error(err);
    if (err.code === 1) handleLocDenied();
    toast(err.code === "permission-denied" ? "Your Attendance In is already marked today." : err.message);
  } finally { loading(false); }
};

window.markAttendanceOut = async function () {
  try {
    loading(true);
    let inS = null, outS = null;
    try { inS = await getDoc(attendanceRef()); } catch (e) {}
    if (!inS || !inS.exists()) return toast("Mark Attendance In first. Attendance Out is for when you leave the shop after your shift.");
    try { outS = await getDoc(attendanceOutRef()); } catch (e) {}
    if (outS && outS.exists()) {
      refreshAttendanceButton();
      return toast("Your Attendance Out is already marked today.");
    }
    if (!(await askConfirm("Mark Attendance Out now? Do this only when you are leaving the shop after your shift. It can be marked once a day."))) return;
    const loc = await readShopLocation();
    if (!loc) return;
    await setDoc(attendanceOutRef(), {
      type: "OUT",
      name: displayName || contactOf(currentUser) || "Employee",
      uid: currentUser.uid,
      ...loc,
      date: todayKey(),
      time: serverTimestamp()
    });
    toast("Attendance Out marked. Have a good evening!");
    refreshAttendanceButton();
  } catch (err) {
    console.error(err);
    if (err.code === 1) handleLocDenied();
    toast(err.code === "permission-denied" ? "Your Attendance Out is already marked today (or Attendance In is missing)." : err.message);
  } finally { loading(false); }
};

/* ---------- EXTRA GEO-FENCE PLACES (owner) ---------- */
let placesList = [], editPlaceId = null;
function renderPlaces() {
  const el = $("placesBody");
  if (!el) return;
  el.innerHTML = placesList.length ? placesList.map((p) => `<tr><td><b>${escapeHTML(p.name)}</b></td>
    <td>${Number(p.lat).toFixed(5)}, ${Number(p.lng).toFixed(5)}</td><td>${escapeHTML(p.radius)} m</td>
    <td style="white-space:nowrap"><button class="edit-btn" onclick="editPlace('${escapeHTML(p.id)}')">✏</button>
    <button class="bin" onclick="deletePlace('${escapeHTML(p.id)}')">🗑</button></td></tr>`).join("")
    : '<tr><td colspan="4">No extra places yet</td></tr>';
}
function resetPlaceForm() {
  editPlaceId = null;
  ["placeName", "placeLat", "placeLng"].forEach((i) => ($(i).value = ""));
  $("placeRadius").value = 50;
  $("placeSaveBtn").innerText = "➕ Add Place";
}
window.showPlacesModal = () => { if (currentRole !== "ADMIN") return; renderPlaces(); $("placesModal").classList.add("open"); };
window.closePlacesModal = () => $("placesModal").classList.remove("open");
window.getPlaceLocation = () => fetchInto("placeLat", "placeLng");
window.savePlace = async function () {
  const name = normalizeString($("placeName").value);
  const lat = parseFloat($("placeLat").value), lng = parseFloat($("placeLng").value), radius = parseFloat($("placeRadius").value);
  if (!name) return toast("Enter the name of the place");
  if (isNaN(lat) || isNaN(lng) || isNaN(radius) || radius <= 0) return toast("Enter a valid latitude, longitude and radius");
  try {
    loading(true);
    const data = { name, lat, lng, radius, updatedAt: serverTimestamp() };
    if (editPlaceId) await updateDoc(doc(db, "companies", companyID, "places", editPlaceId), data);
    else await addDoc(collection(db, "companies", companyID, "places"), { ...data, createdAt: serverTimestamp() });
    toast(editPlaceId ? "Place updated" : "Place added");
    resetPlaceForm();
  } catch (err) { console.error(err); toast("Could not save place: " + err.message); }
  finally { loading(false); }
};
window.editPlace = (id) => {
  const p = placesList.find((x) => x.id === id);
  if (!p) return;
  editPlaceId = id;
  $("placeName").value = p.name; $("placeLat").value = p.lat; $("placeLng").value = p.lng; $("placeRadius").value = p.radius;
  $("placeSaveBtn").innerText = "💾 Update Place";
};
window.deletePlace = async (id) => {
  const p = placesList.find((x) => x.id === id);
  if (!p || !(await askConfirm(`Delete the place "${p.name}"? Employees will no longer be able to mark attendance there.`))) return;
  try { await deleteDoc(doc(db, "companies", companyID, "places", id)); toast("Place deleted"); if (editPlaceId === id) resetPlaceForm(); }
  catch (err) { console.error(err); toast(err.message); }
};



/* ---------- SHOP RADIUS (employee movement tracking) ---------- */
window.saveShopRadius = async function () {
  const lat = parseFloat($("shopLat").value), lng = parseFloat($("shopLng").value);
  const radius = parseFloat($("shopRadius").value);
  if (isNaN(lat) || isNaN(lng) || isNaN(radius) || radius <= 0) return toast("Enter valid latitude, longitude and radius");
  try {
    await updateDoc(doc(db, "companies", companyID), { shopGeo: { lat, lng, radius } });
    companyData.shopGeo = { lat, lng, radius };
    toast("Shop radius saved. Employees are now tracked against it.");
  } catch (err) { console.error(err); toast(err.message); }
};

window.disableShopTracking = async function () {
  try {
    await updateDoc(doc(db, "companies", companyID), { shopGeo: null });
    companyData.shopGeo = null;
    ["shopLat", "shopLng"].forEach((i) => ($(i).value = ""));
    toast("Employee tracking turned off");
  } catch (err) { console.error(err); toast(err.message); }
};

/* ---------- EMPLOYEE SIDE: watch position, log LEFT / ENTERED ----------
   Works only while the employee has this page open (browsers pause web pages in the background). */
function setTrackStatus(text) { const el = $("trackStatus"); if (el) { el.innerText = text; show("trackStatus"); } }

function startTracking() {
  stopTracking();
  if (currentRole !== "EMPLOYEE") return;
  if (!navigator.geolocation) return setTrackStatus("📍 Location is not supported on this device");
  trackState = null; trackPending = 0;
  trackWatchId = navigator.geolocation.watchPosition((p) => { hide("locBanner"); onTrackPosition(p); },
    (e) => {
      setTrackStatus("📍 Location error: " + e.message + ". Allow location access to continue.");
      if (e.code === 1) handleLocDenied();
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
  requestWakeLock();
  setTrackStatus("📍 Starting location tracking...");
}


/* ---------- LOCATION ACCESS (employees) ----------
   - permission "prompt"  : the button makes the browser show its Allow popup (same popup as the first login)
   - permission "denied"  : the browser itself refuses to show the popup again, so the person must switch it on once
                            in the browser's site settings. The page says so and carries on by itself afterwards.      */
function setLocBanner(msg, mode) { // mode: "ask" or "blocked"
  const m = $("locMsg"); if (m) m.innerText = msg;
  const b = $("locBtn"); if (b) b.innerText = mode === "blocked" ? "🔄 I allowed it, check again" : "📍 Allow location";
  const hb = $("locHelpBtn"); if (hb) hb.classList.toggle("hidden", mode !== "blocked");
  if (mode !== "blocked") hide("locHelp");
  show("locBanner");
}
const showLocBanner = (msg) => setLocBanner(msg, "ask");

function locHelpText() {
  const ua = navigator.userAgent || "";
  if (/FBAN|FBAV|Instagram|Line\/|MicroMessenger|Snapchat|WhatsApp/i.test(ua)) return "This page is open inside another app. Open it in Chrome or Safari, then allow location.";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iPhone: tap the “aA” icon in the address bar > Website Settings > Location > Allow. Also check Settings > Privacy > Location Services is On.";
  if (/Android/i.test(ua)) return "Android: tap the lock (or ⓘ) icon next to the web address > Permissions > Location > Allow. Also make sure the phone's Location is switched on.";
  return "Click the lock icon next to the web address > Site settings (or Permissions) > Location > Allow.";
}
function showLocBlocked(openHelp) {
  setLocBanner("Your browser has blocked location for this website, so it cannot show the Allow popup again.", "blocked");
  const h = $("locHelp"); if (h) h.innerText = locHelpText();
  if (openHelp) show("locHelp");
}
async function locState() {
  try { return (await navigator.permissions.query({ name: "geolocation" })).state; } catch (e) { return "unknown"; }
}
async function handleLocDenied() { // something reported "denied": work out whether the popup can still be shown
  if ((await locState()) === "denied") showLocBlocked(); else showLocBanner("Please allow location access to mark attendance.");
}
window.toggleLocHelp = () => { const h = $("locHelp"); if (h) h.classList.toggle("hidden"); };

async function checkLocationAccess() {
  if (currentRole !== "EMPLOYEE" || !navigator.geolocation) return;
  if (!window.isSecureContext) return showLocBanner("Location only works on a secure address. Please open this website with https://");
  if (!navigator.permissions || !navigator.permissions.query) return;
  try {
    const perm = await navigator.permissions.query({ name: "geolocation" });
    const apply = () => {
      if (perm.state === "granted") { hide("locBanner"); if (trackWatchId === null && currentRole === "EMPLOYEE") startTracking(); }
      else if (perm.state === "denied") showLocBlocked();
      else showLocBanner("Please allow location access to mark attendance.");
    };
    perm.onchange = apply; // reacts the moment the person changes the setting in the browser
    apply();
  } catch (e) { /* older browsers: the banner shows when an error happens */ }
}
// coming back from the browser settings: check again without any tap
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && currentRole === "EMPLOYEE" && $("locBanner") && !$("locBanner").classList.contains("hidden")) checkLocationAccess();
});

window.allowLocation = async function () {
  if (!navigator.geolocation) return toast("This device does not support location");
  if (!window.isSecureContext) return showLocBanner("Location only works on a secure address. Please open this website with https://");

  const state = await locState();
  if (state === "denied") return showLocBlocked(true); // no popup is possible: say what to do, and keep checking
  if (state === "granted") { hide("locBanner"); if (trackWatchId === null) startTracking(); }

  // "prompt" (or unknown): this call makes the browser show its Allow popup, exactly like the first login
  const t0 = Date.now();
  if (state !== "granted") setLocBanner("Please tap “Allow” in the browser popup…", "ask");
  navigator.geolocation.getCurrentPosition(
    () => { hide("locBanner"); toast("Location allowed"); if (trackWatchId === null) startTracking(); },
    async (e) => {
      if (e.code === 1) {
        const instant = Date.now() - t0 < 600; // answered too fast for a person: the browser refused without asking
        if (instant || (await locState()) === "denied") showLocBlocked(true);
        else showLocBanner("Location was not allowed. Tap Allow location, then choose Allow in the popup.");
      } else if (e.code === 2) showLocBanner("The phone's location (GPS) is switched off or unavailable. Turn it on, then tap Allow location.");
      else showLocBanner("Getting the location is taking too long. Tap Allow location to try again.");
    },
    { enableHighAccuracy: false, timeout: 30000, maximumAge: 0 });
};

function stopTracking() {
  if (trackWatchId !== null) { navigator.geolocation.clearWatch(trackWatchId); trackWatchId = null; }
  releaseWakeLock();
  hide("trackStatus");
  hide("locBanner");
}

let lastTrackPos = null;
function updateTrackNow() { if (lastTrackPos) onTrackPosition(lastTrackPos); }

// every zone an employee may be in: the main shop radius + the extra places the owner added with the top-right Geo-Fence button
function trackZones() {
  const z = [];
  const g = companyData && companyData.shopGeo;
  if (g) z.push({ name: "Shop", lat: g.lat, lng: g.lng, radius: g.radius });
  placesList.forEach((p) => z.push({ name: p.name, lat: p.lat, lng: p.lng, radius: p.radius }));
  return z;
}
// nearest zone (by how far outside its edge the person is). GPS error is used as a safety margin before calling someone "outside".
function evalZones(zones, lat, lng, acc) {
  let best = null;
  zones.forEach((z) => {
    const d = distanceMeters(lat, lng, z.lat, z.lng), over = d - z.radius;
    if (!best || over < best.over) best = { name: z.name, d, over };
  });
  return { name: best.name, d: best.d, inside: best.over <= 0, outsideSure: best.over - acc > 0 };
}

async function onTrackPosition(pos) {
  lastTrackPos = pos;
  const zones = trackZones();
  if (!zones.length) { trackState = null; return setTrackStatus("📍 Tracking is off (the owner has not set a shop radius)"); }
  const acc = pos.coords.accuracy;
  if (acc > 50) return setTrackStatus(`📍 Waiting for a better GPS signal (±${Math.round(acc)} m)`);
  if (trackBusy) return;
  trackBusy = true;
  try {
    const r = evalZones(zones, pos.coords.latitude, pos.coords.longitude, acc);

    if (trackState === null) {
      // first reading: compare with the last saved state so reloads don't create duplicate events
      const computed = r.outsideSure ? "OUT" : "IN";
      let stored = null;
      try { stored = (await getDoc(doc(db, "companies", companyID, "staff", currentUser.uid))).data()?.presence ?? null; } catch (e) {}
      trackState = computed;
      if (computed === "IN") trackPlace = r.name;
      if (stored !== computed && !(stored === null && computed === "IN")) {
        await logMovement(computed, r.d, acc, stored === null ? "outside when app opened" : "", computed === "IN" ? r.name : "");
      }
    } else {
      // Needs 2 readings in a row to change state, and uses GPS error as margin, to avoid false alerts.
      // Being inside ANY zone counts as inside, so walking from the shop to another added place is not a "left" alert.
      const want = trackState === "IN" ? (r.outsideSure ? "OUT" : "IN") : (r.inside ? "IN" : "OUT");
      if (want === trackState) { trackPending = 0; if (want === "IN") trackPlace = r.name; }
      else if (++trackPending >= 2) {
        const placeForLog = want === "IN" ? r.name : trackPlace;
        trackState = want; trackPending = 0;
        if (want === "IN") trackPlace = r.name;
        await logMovement(want, r.d, acc, "", placeForLog);
      }
    }
    setTrackStatus(`📍 Tracking on: you are ${trackState === "IN" ? "inside" : "outside"} the shop radius${trackState === "IN" && zones.length > 1 ? " (" + trackPlace + ")" : ""} - ${Math.round(r.d)} m from ${r.name}`);
  } finally { trackBusy = false; }
}

async function logMovement(state, distance, accuracy, note, place) {
  try {
    await addDoc(collection(db, "companies", companyID, "movements"), {
      uid: currentUser.uid, name: displayName || contactOf(currentUser) || "Employee",
      type: state === "OUT" ? "LEFT" : "ENTERED", distance, accuracy, note, place: place || "", time: serverTimestamp()
    });
    await setDoc(doc(db, "companies", companyID, "staff", currentUser.uid),
      { presence: state, presenceAt: serverTimestamp() }, { merge: true });
  } catch (err) { console.error("Movement log error:", err); }
}

async function requestWakeLock() {
  try { if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen"); } catch (e) {}
}
function releaseWakeLock() { try { wakeLock?.release(); } catch (e) {} wakeLock = null; }
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && trackWatchId !== null) requestWakeLock();
});

/* ---------- ADMIN SIDE: alerts + movement log ---------- */
function fmtTime(t) { return fmtDT(t?.toDate ? t.toDate() : new Date()); }

function updateMoveBadge() {
  const b = $("moveBadge");
  if (!b) return;
  b.innerText = unreadMoves;
  unreadMoves > 0 ? b.classList.remove("hidden") : b.classList.add("hidden");
}

function notifyMovement(m) {
  const left = m.type === "LEFT";
  const card = document.createElement("div");
  card.className = "move-alert " + (left ? "left" : "enter");
  card.innerHTML = `<b>${left ? "🚪 Left" : "✅ Entered"}</b> - ${escapeHTML(m.name)}<br>
    <small>${left ? "left" : "came inside"} ${m.place && m.place !== "Shop" ? escapeHTML(m.place) : "the shop"} radius at ${fmtTime(m.time)} (${Math.round(m.distance ?? 0)} m)</small>`;
  card.onclick = () => card.remove();
  $("alertStack").prepend(card);
  setTimeout(() => card.remove(), 20000);
  unreadMoves++;
  updateMoveBadge();
}

function renderPresence() {
  const el = $("presenceList");
  if (!el) return;
  el.innerHTML = staffList.length ? staffList.map((s) => {
    const st = s.presence === "OUT" ? '<span class="badge-low">Outside</span>'
      : s.presence === "IN" ? '<span class="badge-in">Inside</span>' : '<span class="badge-cat" style="background:#888">No data</span>';
    return `<div style="margin:4px 0">${escapeHTML(s.name)} ${st}</div>`;
  }).join("") : "No staff have joined yet";
  renderStaffTable();
}

/* ---------- STAFF TABLE: view and remove employees ---------- */
function renderStaffTable() {
  const el = $("staffTableBody");
  if (!el) return;
  el.innerHTML = staffList.length ? staffList.map((s, n) => {
    const st = s.presence === "OUT" ? '<span class="badge-low">Outside</span>'
      : s.presence === "IN" ? '<span class="badge-in">Inside</span>' : '<span class="badge-cat" style="background:#888">No data</span>';
    return `<tr><td>${n + 1}</td><td><b>${escapeHTML(s.name)}</b></td><td>${escapeHTML(s.email || "-")}</td>
      <td>${s.joinedAt?.toDate ? fmtD(s.joinedAt.toDate()) : "-"}</td><td>${st}</td>
      <td><button class="bin" onclick="removeEmployee('${escapeHTML(s.uid)}')">🗑 Remove</button></td></tr>`;
  }).join("") : '<tr><td colspan="6">No employees have joined yet</td></tr>';
}
window.showStaffModal = () => { if (currentRole !== "ADMIN") return; renderStaffTable(); $("staffModal").classList.add("open"); };
window.closeStaffModal = () => $("staffModal").classList.remove("open");

window.removeEmployee = async (uid) => {
  const s = staffList.find((x) => x.uid === uid || x._id === uid);
  if (!s) return toast("This employee is already removed. Refresh the page if they still show.");
  const self = currentUser && s.uid === currentUser.uid;
  if (!(await askConfirm(`Remove ${s.name} from your company? They will lose access immediately. Their past attendance, tasks and payslips are kept.` +
    (self ? " (This is your own account: only its employee access is removed, you stay the owner.)" : " To stop them joining again, change the employee join code in ⚙ Settings.")))) return;
  const denied = (e) => e && e.code === "permission-denied";
  try {
    loading(true);
    const memberRef = doc(db, "companies", companyID, "members", s.uid);
    // 1) take away the employee access. Never delete the owner's own record (that would remove the owner too)
    let accessOff = false, lastErr = null;
    if (self) {
      try { await setDoc(memberRef, { uid: s.uid, employee: false }, { merge: true }); accessOff = true; } catch (e) { lastErr = e; }
    } else {
      try { await updateDoc(memberRef, { employee: false }); accessOff = true; }
      catch (e1) {
        lastErr = e1;
        // no record (old employee) or an older rule: delete the record instead
        try { await deleteDoc(memberRef); accessOff = true; } catch (e2) { lastErr = e2; }
      }
    }
    // 2) take them off the employee list (also an old record kept under another id)
    const ids = [...new Set([s._id, s.uid].filter(Boolean))];
    for (const id of ids) await deleteDoc(doc(db, "companies", companyID, "staff", id));
    try { await deleteDoc(doc(db, "companies", companyID, "team", s.uid)); } catch (e) {}
    staffList = staffList.filter((x) => x !== s);
    renderStaffTable(); ui.refresh();
    if (accessOff) toast(s.name + " removed");
    else {
      console.error("Employee access not removed", lastErr);
      toast(denied(lastErr) ? `${s.name} was taken off the list, but the database refused to remove their access. Publish the latest firestore.rules in Firebase (Firestore → Rules), then remove again.`
        : `${s.name} was taken off the list, but their access could not be removed: ${lastErr && lastErr.message}`);
    }
  } catch (err) {
    console.error(err);
    toast(denied(err) ? "Could not remove: the database refused. Publish the latest firestore.rules in Firebase (Firestore → Rules) and try again." : "Could not remove: " + err.message);
  }
  finally { loading(false); }
};

// employee side: if the owner removes this employee, sign them out of the company straight away
function watchMembership() {
  unsubs.push(onSnapshot(doc(db, "companies", companyID, "members", currentUser.uid), (s) => {
    if (currentRole === "EMPLOYEE" && (!s.exists() || s.data().employee !== true)) {
      toast("You were removed from this company by the owner");
      logout();
    }
  }, () => {}));
}

window.showMovementModal = () => {
  if (currentRole !== "ADMIN") return;
  unreadMoves = 0; updateMoveBadge(); renderPresence();
  $("movementModal").classList.add("open");
};
window.closeMovementModal = () => $("movementModal").classList.remove("open");


/* ---------- RENDER / SEARCH / CATEGORY FILTER ---------- */
function updateDashboard() {
  let low = 0, total = 0;
  inventory.forEach((i) => {
    if ((i.qty ?? 0) <= (i.minQty ?? 5)) low++;
    total += ((Number(i.qty) || 0) + (Number(i.hold) || 0)) * (Number(i.price) || 0);
  });
  $("totalItems").innerText = inventory.length;
  $("lowStock").innerText = low;
  $("totalValue").innerText = total.toLocaleString("en-IN");
  ui.refresh();
}

function updateCategoryDropdown() {
  const sel = $("categoryFilter");
  const prev = sel.value;
  const cats = [...new Set(inventory.map((i) => i.category || "General"))].sort();
  sel.innerHTML = '<option value="ALL">All Categories</option>' +
    cats.map((c) => `<option value="${escapeHTML(c)}">${escapeHTML(c)}</option>`).join("");
  sel.value = cats.includes(prev) ? prev : "ALL";
}

// status of a product: Out of Stock > Low Stock > On Hold > In Stock
const STATUS_CHIP = { out: '<span class="st st-out">Out of Stock</span>', low: '<span class="st st-low">Low Stock</span>', hold: '<span class="st st-hold">On Hold</span>', ok: '<span class="st st-ok">In Stock</span>' };
const PAGE_SIZE = 25;
let invPage = 1, invShown = [];
function renderInventory(list) {
  invShown = list;
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (invPage > pages) invPage = pages;
  const from = (invPage - 1) * PAGE_SIZE, slice = list.slice(from, from + PAGE_SIZE);
  const admin = currentRole === "ADMIN";
  $("inventoryBody").innerHTML = slice.length ? slice.map((i) => {
    const qty = Number(i.qty) || 0, hold = Number(i.hold) || 0, broken = Number(i.broken) || 0, price = Number(i.price) || 0;
    const min = i.minQty ?? 5;
    const status = stockStatus(i), low = status === "low" || status === "out";
    const pic = i.photo || i.photoUrl, id = escapeHTML(i.id);
    const photoHtml = pic
      ? `<img src="${escapeHTML(pic)}" alt="" class="inv-thumb" onclick="viewPhoto('${id}')" title="Tap to see the full photo">`
      : `<span class="inv-thumb ph"><svg class="ic"><use href="#i-package"/></svg></span>`;
    const size = [i.size, i.unit].filter((x) => x && x !== "-").map(escapeHTML).join(" · ") || "-";
    return `<tr class="${low ? "low-stock-row" : ""}">
      <td data-l="Product"><div class="prod-cell">${photoHtml}<div><strong class="notr">${escapeHTML(i.name)}</strong>
        <div class="code notr">#${escapeHTML(String(i.id).slice(0, 6).toUpperCase())}${min ? ` · <span class="hint">Min ${min}</span>` : ""}</div>${lotLine(i)}</div></div></td>
      <td data-l="Category"><span class="badge-cat notr">${escapeHTML(i.category || "General")}</span></td>
      <td data-l="Size / Unit" class="notr">${size}</td>
      <td data-l="Available" class="num"><b class="${low ? "txt-red" : ""}">${qty}</b></td>
      <td data-l="Hold" class="num"><b class="${hold ? "txt-amber" : "txt-mute"}">${hold}</b></td>
      <td data-l="Broken" class="num"><b class="${broken ? "txt-red" : "txt-mute"}">${broken}</b></td>
      <td data-l="Price" class="num">₹${price.toLocaleString("en-IN")}</td>
      <td data-l="Total Value" class="num"><b>₹${((qty + hold) * price).toLocaleString("en-IN")}</b></td>
      <td data-l="Status">${STATUS_CHIP[status]}</td>
      <td data-l="Action"><div class="row-act">
        <button class="edit-btn main-nav" onclick="editItem('${id}')" title="Stock IN / OUT / HOLD / RELEASE / Broken"><svg class="ic"><use href="#i-arrow-left-right"/></svg>Update</button>
        <button class="icon-btn sm" onclick="UI.details('${id}')" title="Details"><svg class="ic"><use href="#i-eye"/></svg></button>
        <button class="icon-btn sm" onclick="shareItemWhatsApp('${id}')" title="Share this product and its photo on WhatsApp" aria-label="Share on WhatsApp"><svg class="ic" viewBox="0 0 24 24" fill="#25D366" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.3-.15-1.263-.465-2.403-1.485-.888-.795-1.484-1.77-1.66-2.07-.174-.3-.019-.465.13-.615.136-.135.301-.345.451-.523.146-.181.194-.301.297-.496.1-.21.049-.375-.025-.524-.075-.15-.672-1.62-.922-2.206-.24-.584-.487-.51-.672-.51-.172-.015-.371-.015-.571-.015-.2 0-.523.074-.797.359-.273.3-1.045 1.02-1.045 2.475s1.07 2.865 1.219 3.075c.149.18 2.095 3.195 5.076 4.483.709.3 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg></button>
        ${admin ? `<button class="icon-btn sm danger" onclick="deleteItemById('${id}')" title="Delete Item"><svg class="ic"><use href="#i-trash-2"/></svg></button>` : ""}
      </div></td>
    </tr>`;
  }).join("") : `<tr><td colspan="10" class="empty-row"><svg class="ic"><use href="#i-package-x"/></svg><div>${inventory.length ? "No product matches the search or filters." : "No products yet. Add your first product with “Add Product”."}</div></td></tr>`;
  renderPager(list.length, pages);
}
function renderPager(n, pages) {
  const el = $("invPager"); if (!el) return;
  if (!n) { el.innerHTML = ""; return; }
  const from = (invPage - 1) * PAGE_SIZE + 1, to = Math.min(n, invPage * PAGE_SIZE);
  let nums = "";
  for (let k = 1; k <= pages; k++) {
    if (k === 1 || k === pages || Math.abs(k - invPage) <= 1) nums += `<button class="${k === invPage ? "on" : ""}" onclick="invGo(${k})">${k}</button>`;
    else if (Math.abs(k - invPage) === 2) nums += `<span class="hint">…</span>`;
  }
  el.innerHTML = `<span class="hint">Showing ${from}–${to} of ${n}</span><div class="pager-btns">
    <button ${invPage <= 1 ? "disabled" : ""} onclick="invGo(${invPage - 1})" title="Previous"><svg class="ic"><use href="#i-chevron-left"/></svg></button>${nums}
    <button ${invPage >= pages ? "disabled" : ""} onclick="invGo(${invPage + 1})" title="Next"><svg class="ic"><use href="#i-chevron-right"/></svg></button></div>`;
}
window.invGo = (k) => { invPage = k; renderInventory(invShown); const t = document.querySelector(".inv-card"); if (t && t.getBoundingClientRect().top < 0) t.scrollIntoView({ behavior: "smooth" }); };

function lotLine(i) {
  const lots = Object.values(i.lots || {});
  if (!lots.length) return "";
  const shades = new Set(lots.map((l) => [l.shade, l.batch].filter(Boolean).join("/")).filter(Boolean));
  const gd = [...new Set(lots.map((l) => l.godown).filter(Boolean))];
  return `<div class="lot-line">${shades.size ? "🎨 Shades / batches: " + shades.size : ""}${gd.length ? (shades.size ? " · " : "") + "🏬 " + gd.map(escapeHTML).join(", ") : ""}</div>`;
}
const lotSearchText = (i) => Object.values(i.lots || {}).map((l) => [l.shade, l.batch, l.godown].join(" ")).join(" ").toLowerCase();

let lastFilterKey = "";
const SORTS = {
  name: (a, b) => (a.name || "").localeCompare(b.name || ""),
  new: (a, b) => (b.createdMs || 0) - (a.createdMs || 0),
  qtyAsc: (a, b) => (Number(a.qty) || 0) - (Number(b.qty) || 0),
  qtyDesc: (a, b) => (Number(b.qty) || 0) - (Number(a.qty) || 0),
  value: (a, b) => ((Number(b.qty) || 0) + (Number(b.hold) || 0)) * (Number(b.price) || 0) - ((Number(a.qty) || 0) + (Number(a.hold) || 0)) * (Number(a.price) || 0),
  cat: (a, b) => (a.category || "General").localeCompare(b.category || "General") || (a.name || "").localeCompare(b.name || "")
};
let sortDefaulted = false;
function filteredItems() {
  // the inventory opens sorted by Category (then name); the person can still pick another sort
  const sortEl = $("sortBy");
  if (sortEl && !sortDefaulted) { sortEl.value = "cat"; sortDefaulted = true; }
  const text = normalizeString($("search")?.value).toLowerCase();
  const cat = $("categoryFilter").value, stat = $("statusFilter") ? $("statusFilter").value : "ALL", sort = $("sortBy") ? $("sortBy").value : "name";
  const key = [text, cat, stat, sort].join("|");
  if (key !== lastFilterKey) { invPage = 1; lastFilterKey = key; } // new search / filter: back to page 1
  return inventory.filter((i) =>
    ((i.name || "").toLowerCase().includes(text) || lotSearchText(i).includes(text) || String(i.id).slice(0, 6).toLowerCase() === text.replace(/^#/, "")) &&
    (cat === "ALL" || (i.category || "General") === cat) &&
    (stat === "ALL" || stockStatus(i) === stat)).sort(SORTS[sort] || SORTS.name);
}
window.filterInventory = function () {
  updateCategoryDropdown();
  renderInventory(filteredItems());
};

/* ---------- IMPORT FROM EXCEL (admin only) ----------
   Columns (header names are case-insensitive): Name, Category, Size, Unit, Qty, Hold, MinQty, Price
   Rows with the same Name + Size as an existing item update that item; others are added.      */
const HEADER_MAP = {
  name: "name", item: "name", "item name": "name", product: "name",
  category: "category", cat: "category",
  size: "size", unit: "unit",
  qty: "qty", quantity: "qty", stock: "qty",
  hold: "hold", broken: "broken",
  minqty: "minQty", "min qty": "minQty", "min alert": "minQty", min: "minQty",
  price: "price", rate: "price"
};

window.downloadTemplate = function () {
  if (!window.XLSX) return toast("Excel library failed to load");
  const ws = XLSX.utils.aoa_to_sheet([
    ["Name", "Category", "Size", "Unit", "Qty", "Hold", "Broken", "MinQty", "Price"],
    ["Sample Item", "Snacks", "100", "g", 50, 0, 0, 5, 20]
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Inventory");
  XLSX.writeFile(wb, "inventory_template.xlsx");
};

window.importInventory = async function (input) {
  const file = input.files?.[0];
  input.value = ""; // allow re-selecting the same file later
  if (!file || currentRole !== "ADMIN") return;
  if (!window.XLSX) return toast("Excel library failed to load. Check your internet connection.");

  try {
    loading(true);
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });

    const items = [];
    let skipped = 0;
    rows.forEach((row) => {
      const r = {};
      Object.keys(row).forEach((k) => {
        const f = HEADER_MAP[k.toString().trim().toLowerCase()];
        if (f) r[f] = row[k];
      });
      const name = normalizeString(r.name);
      if (!name) { skipped++; return; }
      const num = (v, d) => { const n = Number(v); return v === "" || isNaN(n) ? d : Math.max(0, n); };
      items.push({
        name,
        category: normalizeString(r.category) || "General",
        size: normalizeString(r.size) || "-",
        unit: normalizeString(r.unit) || "-",
        qty: num(r.qty, 0),
        hold: r.hold === undefined ? undefined : num(r.hold, 0),
        broken: r.broken === undefined ? undefined : num(r.broken, 0),
        minQty: num(r.minQty, 5),
        price: num(r.price, 0)
      });
    });

    if (!items.length) return toast("No valid rows found. Needs a 'Name' column.");

    const key = (n, s) => (n + "|" + s).toLowerCase();
    const existing = new Map(inventory.map((i) => [key(i.name, i.size || "-"), i]));
    const updates = items.filter((i) => existing.has(key(i.name, i.size))).length;

    if (!(await askConfirm(`Import ${items.length} item(s)?\n${items.length - updates} new, ${updates} will update existing items.` +
      (skipped ? `\n${skipped} row(s) without a name will be skipped.` : "")))) return;

    // Firestore batches allow 500 writes; use 400 per batch to stay safe
    for (let i = 0; i < items.length; i += 400) {
      const batch = writeBatch(db);
      items.slice(i, i + 400).forEach((it) => {
        const match = existing.get(key(it.name, it.size));
        const data = { ...it };
        if (data.hold === undefined) delete data.hold;
        if (data.broken === undefined) delete data.broken;
        if (match) {
          batch.update(doc(db, "companies", companyID, "inventory", match.id), data);
        } else {
          batch.set(doc(collection(db, "companies", companyID, "inventory")),
            { hold: 0, broken: 0, ...data, createdBy: currentUser.uid, createdAt: serverTimestamp() });
        }
      });
      await batch.commit();
    }

    await addHistory("EXCEL IMPORT", items.length, file.name);
    toast(`Imported ${items.length} item(s)`);
  } catch (err) { console.error(err); toast("Import failed: " + err.message); }
  finally { loading(false); }
};

/* ---------- EXPORT CSV ---------- */
window.exportInventory = function () {
  if (!inventory.length) return toast("No inventory data to export");
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  let csv = "Name,Category,Size,Unit,Qty,Hold,Broken,MinQty,Price\n";
  inventory.forEach((i) => {
    csv += [q(i.name), q(i.category), q(i.size), q(i.unit), i.qty, i.hold, i.broken || 0, i.minQty, i.price].join(",") + "\n";
  });
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${companyData?.companyName || "inventory"}_export.csv`;
  a.click();
  URL.revokeObjectURL(url);
};


/* =====================================================================
   TASK MANAGEMENT
   companies/{id}/tasks      -> assigned tasks
   companies/{id}/adminTasks -> owner's private notes
   Every task has: assignees {uid:name}, completions {uid:{status,...}}, extensions {uid:endMs}
   status: SUBMITTED (waiting) | APPROVED | DECLINED
   ===================================================================== */
let tasks = [];
let adminTasks = [];
let taskView = "menu";
let taskDraft = {};
let extendTarget = null;
let confirmResolve = null;
const FORM_VIEWS = ["assignAll", "assignSingle", "adminTasks", "editTask"];
let editTaskId = null;
const isActiveStaff = (uid) => staffList.some((s) => s.uid === uid);
let teamList = [];          // {uid, name} of every employee (names only), so employees can give tasks to each other
let empView = "list";       // employee task window: "list" or "give"
// a task title (or any text someone typed) shown in the reader's own language
const ut = (t) => i18n.userHTML(t.title || t.text || "", t.tr);
const byEmp = (t) => t.byEmployee === true;
const givenBy = (t) => byEmp(t) ? `📤 Given by: <span class="notr">${escapeHTML(t.createdByName || "an employee")}</span>` : "";
// translations of a typed text into English / Hindi / Marathi (saved with the task; empty if offline)
async function trOf(text) { try { return await i18n.translateAll(text); } catch (e) { return {}; } }

const fmtMs = (ms) => (ms ? fmtDT(new Date(ms)) : "-");
const effEnd = (t, uid) => (t.extensions && t.extensions[uid]) || t.endAt;

function pushAlert(html, cls) {
  const card = document.createElement("div");
  card.className = "move-alert " + cls;
  card.innerHTML = html;
  card.onclick = () => card.remove();
  $("alertStack").prepend(card);
  setTimeout(() => card.remove(), 20000);
}

// a question asked while "Loading..." is showing (e.g. Attendance Out) must be answerable:
// the loading screen is taken away while the question is open and comes back after the answer
function pauseLoading(res) {
  const busy = !$("loadingOverlay").classList.contains("hidden");
  if (busy) loading(false);
  return (v) => { if (busy) loading(true); res(v); };
}
function askConfirm(msg) {
  return new Promise((res0) => {
    if (confirmResolve) confirmResolve(false); // an older question still open: that one is a No
    const res = pauseLoading(res0);
    $("confirmText").innerText = msg;
    $("confirmText").classList.toggle("multi", String(msg).includes("\n"));
    $("confirmModal").classList.add("open");
    confirmResolve = res;
    setTimeout(() => { const y = document.querySelector("#confirmModal .btn-danger"); if (y) y.focus(); }, 30); // Enter = Yes, Escape = No
  });
}
// a text box in our own window (instead of the browser's prompt). Resolves to the text, or null for Cancel
let promptResolve = null;
function askText(msg, value) {
  return new Promise((res0) => {
    if (promptResolve) promptResolve(null);
    const res = pauseLoading(res0);
    $("promptText").innerText = msg;
    $("promptInput").value = value || "";
    $("promptModal").classList.add("open");
    promptResolve = res;
    setTimeout(() => { $("promptInput").focus(); $("promptInput").select(); }, 30);
  });
}
window.promptAnswer = (ok) => {
  $("promptModal").classList.remove("open");
  if (promptResolve) promptResolve(ok ? $("promptInput").value : null);
  promptResolve = null;
};
// the same questions for any part of the page (and for checks)
window.askConfirm = askConfirm; window.askText = askText;
window.confirmAnswer = (yes) => {
  $("confirmModal").classList.remove("open");
  if (confirmResolve) confirmResolve(yes);
  confirmResolve = null;
};

function startTasks() {
  tasks = []; adminTasks = []; taskView = "menu"; extendTarget = null;
  const base = ["companies", companyID];
  const admin = currentRole === "ADMIN";
  const col = collection(db, ...base, "tasks");
  // employees run two simple queries (tasks for everyone + their own private ones) and the results are merged
  const sources = admin ? [["all", col]] : [
    ["pub", query(col, where("visibleTo", "array-contains", "ALL"))],
    ["mine", query(col, where("visibleTo", "array-contains", currentUser.uid))]
  ];

  const parts = {}, firstSnap = {}, prevStatus = {}, prevExt = {}, prevDone = {};
  sources.forEach(([key, q]) => {
    firstSnap[key] = true;
    unsubs.push(onSnapshot(q, (snap) => {
      parts[key] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const seen = {};
      tasks = Object.values(parts).flat().filter((t) => !seen[t.id] && (seen[t.id] = true));

      // owner: an employee gave a task / someone finished a task and it waits for approval
      if (admin) {
        snap.docChanges().forEach((c) => {
          const t = c.doc.data(), live = !firstSnap[key] && !c.doc.metadata.hasPendingWrites;
          if (live && c.type === "added" && byEmp(t))
            pushAlert(`<b>📤 New task given by: <span class="notr">${escapeHTML(t.createdByName || "an employee")}</span></b><br><small>${ut(t)}</small>`, "enter");
          Object.entries(t.completions || {}).forEach(([u, cc]) => {
            const k = c.doc.id + "|" + u;
            if (live && cc.status === "SUBMITTED" && prevDone[k] !== "SUBMITTED")
              pushAlert(`<b>✅ Task completed - waiting for your approval</b><br><small><span class="notr">${escapeHTML(cc.name || "Employee")}</span>: ${ut(t)}</small>`, "enter");
            prevDone[k] = cc.status;
          });
        });
      }
      if (!admin) {
        const uid = currentUser.uid;
        snap.docChanges().forEach((c) => {
          const t = c.doc.data();
          // the employee who GAVE this task hears about progress
          if (byEmp(t) && t.createdBy === uid) {
            Object.entries(t.completions || {}).forEach(([u, cc]) => {
              const k = c.doc.id + "|" + u, live = !firstSnap[key] && !c.doc.metadata.hasPendingWrites;
              if (live && prevDone[k] !== cc.status) {
                const who = `<span class="notr">${escapeHTML(cc.name || "Employee")}</span>`;
                if (cc.status === "SUBMITTED") pushAlert(`<b>📨 Completed the task you gave: ${who}</b><br><small>${ut(t)}<br>Waiting for owner approval</small>`, "enter");
                else if (cc.status === "APPROVED") pushAlert(`<b>✅ Owner approved the task you gave</b><br><small>${who}: ${ut(t)}</small>`, "enter");
                else if (cc.status === "DECLINED") pushAlert(`<b>❌ Owner declined the task you gave</b><br><small>${who}: ${ut(t)}</small>`, "left");
              }
              prevDone[k] = cc.status;
            });
            return;
          }
          const my = t.completions && t.completions[uid] ? t.completions[uid].status : null;
          const ext = t.extensions ? t.extensions[uid] : null;
          if (!firstSnap[key] && !c.doc.metadata.hasPendingWrites) {
            if (c.type === "added") pushAlert(`<b>📋 New task</b><br><small>${ut(t)}</small>${byEmp(t) ? `<br><small>${givenBy(t)}</small>` : ""}`, "enter");
            else if (c.type === "modified") {
              if (my === "DECLINED" && prevStatus[c.doc.id] !== "DECLINED")
                pushAlert(`<b>❌ Task declined</b><br><small>${ut(t)}<br>Please do it again and re-submit.</small>`, "left");
              else if (my === "APPROVED" && prevStatus[c.doc.id] !== "APPROVED")
                pushAlert(`<b>✅ Task approved</b><br><small>${ut(t)}</small>`, "enter");
              if (ext && ext !== prevExt[c.doc.id])
                pushAlert(`<b>⏳ Deadline extended</b><br><small>${ut(t)}<br>New end: ${fmtMs(ext)}</small>`, "enter");
            }
          }
          prevStatus[c.doc.id] = my; prevExt[c.doc.id] = ext;
        });
      }
      firstSnap[key] = false;
      refreshTaskUI();
    }, (e) => console.error("Task listener:", e)));
  });

  // names of all employees (everyone in the company can read this short list)
  teamList = []; empView = "list";
  unsubs.push(onSnapshot(collection(db, ...base, "team"), (snap) => {
    teamList = snap.docs.map((d) => d.data()).filter((x) => x && x.uid && x.name);
    if (admin) syncTeam();
  }, (e) => console.warn("Team list:", e)));
  if (!admin && displayName) {
    setDoc(doc(db, ...base, "team", currentUser.uid), { uid: currentUser.uid, name: displayName, updatedAt: Date.now() }, { merge: true })
      .catch((e) => console.warn("Team name not saved", e));
  }

  if (admin) {
    unsubs.push(onSnapshot(collection(db, ...base, "adminTasks"), (snap) => {
      adminTasks = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((x, y) => (y.createdAt?.toMillis?.() || Date.now()) - (x.createdAt?.toMillis?.() || Date.now()));
      renderAdminTaskList();
    }, (e) => console.error("Admin task listener:", e)));
  }
  const h = setInterval(refreshTaskUI, 30000); // so expired tasks move to "Incompleted" by themselves
  unsubs.push(() => clearInterval(h));
}

function refreshTaskUI() { updateTaskBadges(); renderTaskAdmin(false); renderEmpTasks(); if (currentRole === "ADMIN") shop.bump(); }

let teamSyncBusy = false;
async function syncTeam() {
  if (currentRole !== "ADMIN" || !companyID || teamSyncBusy) return;
  teamSyncBusy = true;
  try {
    for (const st of staffList) {
      if (!st.uid || !st.name) continue;
      const cur = teamList.find((x) => x.uid === st.uid);
      if (!cur || cur.name !== st.name) await setDoc(doc(db, "companies", companyID, "team", st.uid), { uid: st.uid, name: st.name, updatedAt: Date.now() });
    }
    for (const tm of teamList) if (!staffList.some((x) => x.uid === tm.uid)) await deleteDoc(doc(db, "companies", companyID, "team", tm.uid));
  } catch (e) { console.warn("Team sync", e); }
  finally { teamSyncBusy = false; }
}

/* one row per (task, employee) */
function taskRows() {
  const rows = [];
  tasks.forEach((t) => {
    const ids = new Set([...Object.keys(t.assignees || {}), ...Object.keys(t.completions || {})]);
    ids.forEach((uid) => {
      const c = t.completions ? t.completions[uid] : null;
      rows.push({
        t, uid, c,
        name: (t.assignees && t.assignees[uid]) || (c && c.name) || "Employee",
        assigned: !!(t.assignees && t.assignees[uid]),
        end: effEnd(t, uid),
        status: c ? c.status : "PENDING"
      });
    });
  });
  return rows;
}
const isIncomplete = (r) => r.assigned && isActiveStaff(r.uid) && Date.now() > r.end && r.status !== "SUBMITTED" && r.status !== "APPROVED";

function alertList() {
  const m = {};
  taskRows().filter(isIncomplete).forEach((r) => {
    if (!m[r.uid]) m[r.uid] = { name: r.name, titles: [], list: [] };
    m[r.uid].titles.push(r.t.title); m[r.uid].list.push(r.t);
  });
  return Object.values(m).filter((x) => x.titles.length >= 3);
}

function setBadge(id, n) {
  const b = $(id);
  if (!b) return;
  b.innerText = n;
  n > 0 ? b.classList.remove("hidden") : b.classList.add("hidden");
}

function updateTaskBadges() {
  if (currentRole === "ADMIN") {
    setBadge("taskBadge", taskRows().filter((r) => r.status === "SUBMITTED").length + alertList().length);
  } else if (currentRole === "EMPLOYEE" && currentUser) {
    const uid = currentUser.uid, now = Date.now();
    setBadge("taskEmpBadge", tasks.filter((t) => {
      const st = t.completions && t.completions[uid] ? t.completions[uid].status : "PENDING";
      const mine = (t.scope === "ALL" || (t.assignees && t.assignees[uid])) && !(byEmp(t) && t.createdBy === uid);
      return mine && st !== "SUBMITTED" && st !== "APPROVED" && now >= t.startAt && now <= effEnd(t, uid);
    }).length);
  }
}

/* ---------- ADMIN: Task Management window ---------- */
window.showTaskModal = () => {
  if (currentRole !== "ADMIN") return;
  taskView = "menu"; extendTarget = null;
  $("taskModal").classList.add("open");
  renderTaskAdmin(true);
};
window.closeTaskModal = () => $("taskModal").classList.remove("open");
window.taskGo = (v) => { taskView = v; extendTarget = null; renderTaskAdmin(true); };

const backBtn = (to) => `<button class="auth-btn" style="background:#666; width:100%; margin-top:12px" onclick="taskGo('${to}')">← Back</button>`;

function infoHTML(r) {
  const t = r.t;
  const type = t.scope === "ALL" ? "All employees" : "Single employee - " + (t.privacy === "PUBLIC" ? "Public" : "Private");
  return `<div class="task-title">${ut(t)}</div>
    <div class="task-meta">${byEmp(t) ? givenBy(t) + "<br>" : ""}👤 <span class="notr">${escapeHTML(r.name)}</span> &middot; ${type}<br>
    🟢 Start: ${fmtMs(t.startAt)}<br>🔴 End: ${fmtMs(r.end)}
    ${r.c && r.c.submittedAt ? "<br>📨 Submitted: " + fmtMs(r.c.submittedAt) : ""}</div>`;
}

function renderTaskAdmin(force) {
  const body = $("taskBody");
  if (!body || !$("taskModal").classList.contains("open")) return;
  if (!force && (FORM_VIEWS.includes(taskView) || extendTarget)) return; // never wipe what the owner is typing

  const rows = taskRows();
  const approvals = rows.filter((r) => r.c).sort((x, y) => (y.c.submittedAt || 0) - (x.c.submittedAt || 0));
  const incomplete = rows.filter(isIncomplete);
  const alerts = alertList();
  const titles = { menu: "📋 Task Management", assignType: "📝 Task Assignment", pick: "Choose Employee", assignAll: "Task for All Employees",
    assignSingle: "Task for " + (taskDraft.name || ""), adminTasks: "🔒 Admin Task (only you can see)",
    approval: "✅ Task Complete Approval", incomplete: "⏰ Incompleted Tasks", alerts: "🚨 Alerts", assigned: "📑 Assigned Tasks", editTask: "✏ Edit Task" };
  $("taskTitle").innerText = titles[taskView] || "Task Management";
  let h = "";

  if (taskView === "menu") {
    const pend = approvals.filter((r) => r.status === "SUBMITTED").length;
    h = `<button class="role-btn" onclick="taskGo('assignType')">1. Task Assignment</button>
      <button class="role-btn" onclick="taskGo('adminTasks')">2. Admin Task</button>
      <button class="role-btn" onclick="taskGo('approval')">3. Task Complete Approval ${pend ? `<span class="badge-low">${pend}</span>` : ""}</button>
      <button class="role-btn" onclick="taskGo('incomplete')">4. Incompleted Task ${incomplete.length ? `<span class="badge-low">${incomplete.length}</span>` : ""}</button>
      <button class="role-btn" onclick="taskGo('alerts')">5. Alert ${alerts.length ? `<span class="badge-low">${alerts.length}</span>` : ""}</button>
      <button class="role-btn" onclick="taskGo('assigned')">6. Assigned Tasks ${tasks.length ? `<span class="badge-cat">${tasks.length}</span>` : ""}</button>`;
  }

  else if (taskView === "assignType") {
    h = `<p>Is this task for a single employee or for all employees?</p>
      <button class="role-btn" style="background:#6f42c1" onclick="taskGo('pick')">👤 Single Employee</button>
      <button class="role-btn" style="background:var(--primary)" onclick="taskGo('assignAll')">👥 All Employees</button>${backBtn("menu")}`;
  }

  else if (taskView === "pick") {
    h = staffList.length
      ? staffList.map((s) => `<button class="role-btn notr" style="background:#222" onclick="pickEmployee('${escapeHTML(s.uid)}')">${escapeHTML(s.name)}</button>`).join("")
      : "<p>No employees have joined yet.</p>";
    h += backBtn("assignType");
  }

  else if (taskView === "assignAll" || taskView === "assignSingle") {
    const single = taskView === "assignSingle";
    h = `<textarea id="taskText" class="task-input" rows="3" placeholder="Type the task here..."></textarea>
      <label class="task-label">Start (DD / MM / YYYY and time)</label>
      ${dtPicker("taskStart", Date.now())}
      <label class="task-label">End (DD / MM / YYYY and time) - task must be completed by</label>
      ${dtPicker("taskEnd", Date.now() + 86400000)}
      ${single ? `<label class="task-label">Privacy</label>
        <div class="task-radio"><label><input type="radio" name="taskPrivacy" value="PUBLIC" checked> Public (all employees can see it)</label><br>
        <label><input type="radio" name="taskPrivacy" value="PRIVATE"> Private (only that employee can see it)</label></div>` : ""}
      <button class="role-btn" style="background:var(--primary)" onclick="submitTask('${single ? "SINGLE" : "ALL"}')">Submit Task</button>
      ${backBtn(single ? "pick" : "assignType")}`;
  }

  else if (taskView === "adminTasks") {
    h = `<div style="display:flex; gap:6px"><input id="adminTaskText" class="task-input" style="flex:1; margin:0" placeholder="Type your own task...">
      <button class="auth-btn" style="background:var(--primary)" onclick="addAdminTask()">Add</button></div>
      <div id="adminTaskList" style="margin-top:12px"></div>${backBtn("menu")}`;
  }

  else if (taskView === "approval") {
    h = approvals.length ? approvals.map((r) => {
      const ok = r.status === "APPROVED", no = r.status === "DECLINED";
      return `<div class="task-card">
        <button class="bin" title="Delete" onclick="deleteRow('${r.t.id}','${escapeHTML(r.uid)}')">🗑</button>
        <div class="task-info">${infoHTML(r)}<div class="task-note">${ok ? "✅ Approved" : no ? "❌ Declined" : "⏳ Waiting for your decision"}</div></div>
        <div class="decide-col">
          <div class="decide"><div class="dlabel ok">✔</div><div class="dbox ${ok ? "on-ok" : ""}" onclick="decideTask('${r.t.id}','${escapeHTML(r.uid)}','APPROVED')">${ok ? "✔" : ""}</div></div>
          <div class="decide"><div class="dlabel no">✖</div><div class="dbox ${no ? "on-no" : ""}" onclick="decideTask('${r.t.id}','${escapeHTML(r.uid)}','DECLINED')">${no ? "✖" : ""}</div></div>
        </div></div>`;
    }).join("") : "<p>No tasks have been completed by employees yet.</p>";
    h += backBtn("menu");
  }

  else if (taskView === "incomplete") {
    h = incomplete.length ? incomplete.map((r) => {
      const open = extendTarget && extendTarget.id === r.t.id && extendTarget.uid === r.uid;
      return `<div class="task-card" style="flex-wrap:wrap">
        <div class="task-info">${infoHTML(r)}<div class="task-note">❌ Not completed before the end time</div></div>
        <div class="decide-col">
          <button class="edit-btn" onclick="openExtend('${r.t.id}','${escapeHTML(r.uid)}')">⏳ Extend end time</button>
          <button class="bin" title="Delete" onclick="deleteRow('${r.t.id}','${escapeHTML(r.uid)}')">🗑</button>
        </div>
        ${open ? `<div style="width:100%; margin-top:8px"><label class="task-label">New end date &amp; time</label>
          ${dtPicker("extendEnd", Date.now() + 86400000)}
          <button class="auth-btn" style="background:var(--primary)" onclick="submitExtend()">Submit</button>
          <button class="auth-btn" style="background:#666" onclick="closeExtend()">Cancel</button></div>` : ""}
      </div>`;
    }).join("") : "<p>No incompleted tasks 🎉</p>";
    h += backBtn("menu");
  }

  else if (taskView === "alerts") {
    h = alerts.length ? alerts.map((a) => `<div class="task-card" style="border-left:6px solid #dc3545">
      <div class="task-info"><div class="task-title">🚨 <span class="notr">${escapeHTML(a.name)}</span></div>
      <div class="task-meta"><span class="notr">${escapeHTML(a.name)}</span> - tasks not completed: ${a.titles.length}<br>• ${a.list.map(ut).join("<br>• ")}</div></div></div>`).join("")
      : "<p>No alerts. No employee has 3 or more incompleted tasks.</p>";
    h += backBtn("menu");
  }

  else if (taskView === "assigned") {
    const list = [...tasks].sort((x, y) => (y.createdAt?.toMillis?.() || y.startAt || 0) - (x.createdAt?.toMillis?.() || x.startAt || 0));
    h = list.length ? list.map((t) => {
      const type = t.scope === "ALL" ? "All employees" : "Single employee - " + (t.privacy === "PUBLIC" ? "Public (everyone can see)" : "Private (only that employee)");
      const people = rows.filter((r) => r.t.id === t.id);
      const label = (r) => !isActiveStaff(r.uid) ? "🚫 Removed from company" : r.status === "APPROVED" ? "✅ Approved" : r.status === "SUBMITTED" ? "🕒 Submitted, waiting for approval"
        : r.status === "DECLINED" ? "❌ Declined" : Date.now() > r.end ? "⏰ Overdue" : Date.now() < t.startAt ? "🗓 Not started" : "⏳ Pending";
      const done = people.filter((r) => r.status === "APPROVED").length;
      return `<div class="task-card" style="flex-direction:column; align-items:stretch">
        <div class="task-title">${ut(t)}</div>
        <div class="task-meta">${byEmp(t) ? givenBy(t) + "<br>" : ""}📌 ${type}<br>
          🗓 Created: ${t.createdAt?.toDate ? fmtDT(t.createdAt.toDate()) : "just now"}<br>
          🟢 Start: ${fmtMs(t.startAt)}<br>🔴 End: ${fmtMs(t.endAt)}<br>
          ✅ Approved: ${done} / ${people.length || 0}</div>
        <div class="task-meta" style="margin-top:6px">${people.length ? people.map((r) =>
          `<div>👤 <b class="notr">${escapeHTML(r.name)}</b> - ${label(r)}${effEnd(t, r.uid) !== t.endAt ? " (extended to " + fmtMs(effEnd(t, r.uid)) + ")" : ""}</div>`).join("") : "<div>No employee has joined yet.</div>"}</div>
        <div style="display:flex; gap:8px; margin-top:10px; justify-content:flex-end">
          <button class="edit-btn" onclick="editTask('${t.id}')">✏ Edit</button>
          <button class="bin" onclick="deleteTask('${t.id}')">🗑 Delete</button>
        </div>
      </div>`;
    }).join("") : "<p>No tasks have been assigned yet.</p>";
    h += backBtn("menu");
  }

  else if (taskView === "editTask") {
    const t = tasks.find((x) => x.id === editTaskId);
    if (!t) h = "<p>This task no longer exists.</p>" + backBtn("assigned");
    else {
      const single = t.scope === "SINGLE";
      const curUid = Object.keys(t.assignees || {})[0];
      h = `<textarea id="editTaskText" class="task-input" rows="3">${escapeHTML(t.title)}</textarea>
        <label class="task-label">Task is for</label>
        <div class="task-radio"><label><input type="radio" name="editScope" value="ALL" ${single ? "" : "checked"} onchange="editScopeChanged()"> All employees</label><br>
        <label><input type="radio" name="editScope" value="SINGLE" ${single ? "checked" : ""} onchange="editScopeChanged()"> Single employee</label></div>
        <div id="editSingleBox" class="${single ? "" : "hidden"}">
          <label class="task-label">Employee</label>
          <select id="editEmployee" style="width:95%">${staffList.map((s) => `<option value="${escapeHTML(s.uid)}" ${s.uid === curUid ? "selected" : ""}>${escapeHTML(s.name)}</option>`).join("")}</select>
          <label class="task-label">Privacy</label>
          <div class="task-radio"><label><input type="radio" name="editPrivacy" value="PUBLIC" ${t.privacy === "PRIVATE" ? "" : "checked"}> Public (all employees can see it)</label><br>
          <label><input type="radio" name="editPrivacy" value="PRIVATE" ${t.privacy === "PRIVATE" ? "checked" : ""}> Private (only that employee can see it)</label></div>
        </div>
        <label class="task-label">Start (DD / MM / YYYY and time)</label>${dtPicker("editStart", t.startAt)}
        <label class="task-label">End (DD / MM / YYYY and time)</label>${dtPicker("editEnd", t.endAt)}
        <button class="role-btn" style="background:var(--primary)" onclick="saveTaskEdit()">💾 Save Changes</button>${backBtn("assigned")}`;
    }
  }

  body.innerHTML = h;
  if (taskView === "adminTasks") renderAdminTaskList();
}

window.pickEmployee = (uid) => {
  const s = staffList.find((x) => x.uid === uid);
  if (!s) return;
  taskDraft = { uid: s.uid, name: s.name };
  taskGo("assignSingle");
};

window.submitTask = async (scope) => {
  const title = normalizeString($("taskText")?.value);
  const s = readDT("taskStart"), e = readDT("taskEnd");
  if (!title) return toast("Type the task first");
  if (isNaN(s) || isNaN(e)) return toast("Set a valid start and end date & time");
  if (e <= s) return toast("End time must be after the start time");
  if (e <= Date.now()) return toast("End time has already passed. Choose a future time");

  const assignees = {};
  let privacy = "ALL", visibleTo = ["ALL"];
  if (scope === "ALL") {
    staffList.forEach((x) => (assignees[x.uid] = x.name));
  } else {
    assignees[taskDraft.uid] = taskDraft.name;
    privacy = document.querySelector('input[name="taskPrivacy"]:checked')?.value || "PUBLIC";
    visibleTo = privacy === "PRIVATE" ? [taskDraft.uid] : ["ALL"];
  }
  try {
    loading(true);
    const tr = await trOf(title);
    await addDoc(collection(db, "companies", companyID, "tasks"), {
      title, tr, scope, privacy, visibleTo, assignees, completions: {}, extensions: {},
      startAt: s, endAt: e, createdAt: serverTimestamp(), createdBy: currentUser.uid, createdByName: "Owner"
    });
    toast("Task submitted to " + (scope === "ALL" ? "all employees" : taskDraft.name));
    taskGo("menu");
  } catch (err) { console.error(err); toast("Could not save task: " + err.message); }
  finally { loading(false); }
};

/* admin-only notes */
function renderAdminTaskList() {
  const el = $("adminTaskList");
  if (!el) return;
  el.innerHTML = adminTasks.length ? adminTasks.map((t) => `<div class="task-card">
      <div class="task-info"><div class="task-title">${ut(t)}</div></div>
      <button class="edit-btn" title="Edit" onclick="editAdminTask('${t.id}')">✏</button>
      <button class="bin" title="Delete" onclick="delAdminTask('${t.id}')">🗑</button></div>`).join("")
    : "<p>No admin tasks yet.</p>";
}
window.addAdminTask = async () => {
  const text = normalizeString($("adminTaskText")?.value);
  if (!text) return toast("Type a task first");
  try {
    await addDoc(collection(db, "companies", companyID, "adminTasks"), { text, tr: await trOf(text), createdAt: serverTimestamp() });
    $("adminTaskText").value = "";
  } catch (err) { console.error(err); toast(err.message); }
};
window.delAdminTask = async (id) => {
  if (!(await askConfirm("Are you sure you want to delete this task?"))) return;
  try { await deleteDoc(doc(db, "companies", companyID, "adminTasks", id)); toast("Task deleted"); }
  catch (err) { console.error(err); toast(err.message); }
};

/* approve / decline */
window.decideTask = async (id, uid, status) => {
  const t = tasks.find((x) => x.id === id);
  if (!t || !t.completions || !t.completions[uid] || t.completions[uid].status === status) return;
  try {
    await updateDoc(doc(db, "companies", companyID, "tasks", id), {
      [`completions.${uid}.status`]: status, [`completions.${uid}.decidedAt`]: Date.now()
    });
    toast(status === "APPROVED" ? "Task approved" : "Task declined - employee notified");
  } catch (err) { console.error(err); toast(err.message); }
};

/* delete one employee's task row (a task for everyone stays for the others) */
window.deleteRow = async (id, uid) => {
  const t = tasks.find((x) => x.id === id);
  if (!t) return;
  if (!(await askConfirm("Are you sure you want to delete this task?"))) return;
  try {
    const ref = doc(db, "companies", companyID, "tasks", id);
    const others = Object.keys(t.assignees || {}).filter((k) => k !== uid).length;
    if (t.scope === "SINGLE" || others === 0) await deleteDoc(ref);
    else await updateDoc(ref, {
      [`assignees.${uid}`]: deleteField(), [`completions.${uid}`]: deleteField(), [`extensions.${uid}`]: deleteField()
    });
    toast("Task deleted");
  } catch (err) { console.error(err); toast(err.message); }
};


/* ---------- edit / delete an assigned task ---------- */
window.editTask = (id) => { editTaskId = id; taskView = "editTask"; extendTarget = null; renderTaskAdmin(true); };
window.editScopeChanged = () => {
  const single = document.querySelector('input[name="editScope"]:checked')?.value === "SINGLE";
  $("editSingleBox").classList.toggle("hidden", !single);
};

window.saveTaskEdit = async () => {
  const t = tasks.find((x) => x.id === editTaskId);
  if (!t) return toast("This task no longer exists");
  const title = normalizeString($("editTaskText")?.value);
  const s = readDT("editStart"), e = readDT("editEnd");
  if (!title) return toast("The task cannot be empty");
  if (isNaN(s) || isNaN(e)) return toast("Set a valid start and end date & time");
  if (e <= s) return toast("End time must be after the start time");

  const scope = document.querySelector('input[name="editScope"]:checked')?.value || t.scope;
  const assignees = {};
  let privacy = "ALL", visibleTo = ["ALL"];
  if (scope === "ALL") {
    staffList.forEach((x) => (assignees[x.uid] = x.name));
  } else {
    const uid = $("editEmployee")?.value;
    const emp = staffList.find((x) => x.uid === uid);
    if (!emp) return toast("Choose an employee");
    assignees[uid] = emp.name;
    privacy = document.querySelector('input[name="editPrivacy"]:checked')?.value || "PUBLIC";
    visibleTo = privacy === "PRIVATE" ? [uid] : ["ALL"];
  }

  // keep each employee's progress where it still applies
  const completions = {};
  Object.entries(t.completions || {}).forEach(([uid, c]) => { if (scope === "ALL" || assignees[uid]) completions[uid] = c; });
  // personal extensions only survive if the end time was not changed
  const extensions = {};
  if (e === t.endAt) Object.entries(t.extensions || {}).forEach(([uid, v]) => { if (assignees[uid]) extensions[uid] = v; });

  try {
    loading(true);
    const tr = title === t.title && t.tr ? t.tr : await trOf(title);
    await updateDoc(doc(db, "companies", companyID, "tasks", editTaskId), {
      title, tr, scope, privacy, visibleTo, assignees, completions, extensions,
      startAt: s, endAt: e, updatedAt: serverTimestamp()
    });
    toast("Task updated");
    taskGo("assigned");
  } catch (err) { console.error(err); toast("Could not update task: " + err.message); }
  finally { loading(false); }
};

window.deleteTask = async (id) => {
  if (!(await askConfirm("Are you sure you want to delete this task for everyone?"))) return;
  try { await deleteDoc(doc(db, "companies", companyID, "tasks", id)); toast("Task deleted"); }
  catch (err) { console.error(err); toast(err.message); }
};

window.editAdminTask = async (id) => {
  const t = adminTasks.find((x) => x.id === id);
  if (!t) return;
  const text = await askText("Edit task", t.text);
  if (text === null) return;
  if (!normalizeString(text)) return toast("The task cannot be empty");
  try { await updateDoc(doc(db, "companies", companyID, "adminTasks", id), { text: normalizeString(text), tr: await trOf(normalizeString(text)) }); toast("Task updated"); }
  catch (err) { console.error(err); toast(err.message); }
};

/* extend end time */
window.openExtend = (id, uid) => { extendTarget = { id, uid }; renderTaskAdmin(true); };
window.closeExtend = () => { extendTarget = null; renderTaskAdmin(true); };
window.submitExtend = async () => {
  const ms = readDT("extendEnd");
  if (isNaN(ms) || ms <= Date.now()) return toast("Choose a new end time in the future");
  try {
    await updateDoc(doc(db, "companies", companyID, "tasks", extendTarget.id), { [`extensions.${extendTarget.uid}`]: ms });
    toast("End time extended - employee notified");
    extendTarget = null;
    renderTaskAdmin(true);
  } catch (err) { console.error(err); toast(err.message); }
};

/* ---------- EMPLOYEE: My Tasks window ---------- */
window.showEmpTaskModal = () => { if (currentRole === "EMPLOYEE") { empView = "list"; $("empTaskModal").classList.add("open"); renderEmpTasks(true); } };
window.closeEmpTaskModal = () => { empView = "list"; $("empTaskModal").classList.remove("open"); };

function empCard(t, uid) {
  const mine = t.scope === "ALL" || !!(t.assignees && t.assignees[uid]);
  const c = t.completions ? t.completions[uid] : null;
  const st = c ? c.status : "PENDING";
  const end = effEnd(t, uid), now = Date.now();
  const declined = st === "DECLINED" ? "❌ Declined by owner. " : "";
  let cls = "open", mark = "", note = declined;
  if (!mine) { cls = "locked"; note = `🔒 Only this person can complete it: <span class="notr">${escapeHTML(Object.values(t.assignees || {})[0] || "another employee")}</span>`; }
  else if (st === "SUBMITTED") { cls = "done"; mark = "✔"; note = "Submitted - waiting for owner approval"; }
  else if (st === "APPROVED") { cls = "approved"; mark = "✔"; note = "✅ Approved by owner"; }
  else if (now < t.startAt) { cls = "locked"; note += "Starts " + fmtMs(t.startAt); }
  else if (now > end) { cls = "locked"; note += "⏰ Time is over"; }
  else if (!declined) note = "Tap the box when you finish";
  else note += "Do it again and tap the box to re-submit";

  const forWho = t.scope === "SINGLE" && t.privacy === "PUBLIC" ? `👤 For: <span class="notr">${escapeHTML(Object.values(t.assignees || {})[0] || "")}</span><br>` : "";
  return `<div class="task-card">
    <div class="task-info"><div class="task-title">${ut(t)}</div>
    <div class="task-meta">${byEmp(t) ? givenBy(t) + "<br>" : ""}${forWho}🟢 Start: ${fmtMs(t.startAt)}<br>🔴 End: ${fmtMs(end)}</div>
    <div class="task-note">${note}</div></div>
    <div class="tbox ${cls}" ${cls === "open" ? `onclick="completeTask('${t.id}')"` : ""}>${mark}</div></div>`;
}

// a task this employee gave to others: progress of each person, and a delete button
function givenCard(t) {
  const now = Date.now();
  const people = new Map();
  Object.entries(t.assignees || {}).forEach(([u, n]) => people.set(u, n));
  Object.entries(t.completions || {}).forEach(([u, c]) => people.set(u, people.get(u) || c.name || "Employee"));
  const stat = (u) => {
    const c = t.completions && t.completions[u];
    if (c && c.status === "APPROVED") return "✅ Approved by owner";
    if (c && c.status === "SUBMITTED") return "🕒 Done, waiting for owner approval";
    if (c && c.status === "DECLINED") return "❌ Declined by owner";
    return now > effEnd(t, u) ? "⏰ Overdue" : now < t.startAt ? "🗓 Not started" : "⏳ Pending";
  };
  const who = t.scope === "ALL" ? "👥 For: everyone" : `👤 For: <span class="notr">${escapeHTML(Object.values(t.assignees || {})[0] || "")}</span>`;
  const list = [...people.entries()].map(([u, n]) => `<div>👤 <b class="notr">${escapeHTML(n)}</b> - ${stat(u)}</div>`).join("");
  return `<div class="task-card given" style="flex-direction:column; align-items:stretch">
    <div class="task-title">${ut(t)}</div>
    <div class="task-meta">${who}<br>🟢 Start: ${fmtMs(t.startAt)}<br>🔴 End: ${fmtMs(t.endAt)}</div>
    <div class="task-meta" style="margin-top:6px">${list || "<div>No employee has joined yet.</div>"}</div>
    <div style="display:flex; justify-content:flex-end; margin-top:8px"><button class="bin" onclick="deleteGivenTask('${t.id}')">🗑 Delete</button></div>
  </div>`;
}

function renderEmpTasks(force) {
  const el = $("empTaskBody");
  if (!el || currentRole !== "EMPLOYEE" || !currentUser) return;
  if (empView === "give") { if (force) renderGiveForm(); return; } // never wipe what the employee is typing
  const uid = currentUser.uid;
  const notMine = (t) => !(byEmp(t) && t.createdBy === uid);
  const sections = [
    ["📢 Public tasks (for all employees)", (t) => notMine(t) && t.scope === "ALL"],
    ["👥 Tasks given to employees (everyone can see)", (t) => notMine(t) && t.scope === "SINGLE" && t.privacy === "PUBLIC"],
    ["🔒 My private tasks", (t) => notMine(t) && t.scope === "SINGLE" && t.privacy === "PRIVATE"]
  ];
  const given = tasks.filter((t) => !notMine(t)).sort((x, y) => (y.startAt || 0) - (x.startAt || 0));
  el.innerHTML = `<button class="role-btn give-btn" onclick="openGiveTask()">➕ Give a task to other employees</button>`
    + sections.map(([title, f]) => {
      const list = tasks.filter(f).sort((x, y) => (x.endAt || 0) - (y.endAt || 0));
      return `<h4 class="task-sec">${title}</h4>` + (list.map((t) => empCard(t, uid)).join("") || '<p class="empty">No tasks</p>');
    }).join("")
    + `<h4 class="task-sec">📤 Tasks I gave to others</h4>` + (given.map(givenCard).join("") || '<p class="empty">No tasks</p>');
}

/* ---------- EMPLOYEE: give a task to everyone or to one employee (everyone can see it; the owner approves it) ---------- */
window.openGiveTask = () => { empView = "give"; renderGiveForm(); };
window.closeGiveTask = () => { empView = "list"; renderEmpTasks(true); };
function renderGiveForm() {
  const el = $("empTaskBody");
  if (!el) return;
  const others = teamList.filter((x) => x.uid !== currentUser.uid).sort((a, b) => a.name.localeCompare(b.name));
  el.innerHTML = `<h4 class="task-sec">➕ Give a task</h4>
    <textarea id="giveText" class="task-input" rows="3" placeholder="Type the task here..."></textarea>
    <label class="task-label">Task is for</label>
    <div class="task-radio"><label><input type="radio" name="giveScope" value="ALL" checked onchange="giveScopeChanged()"> Everyone (all employees)</label><br>
    <label><input type="radio" name="giveScope" value="SINGLE" onchange="giveScopeChanged()"> A particular employee</label></div>
    <div id="giveOneBox" class="hidden">
      <label class="task-label">Employee</label>
      ${others.length ? `<select id="giveEmployee" class="notr" style="width:95%">${others.map((x) => `<option value="${escapeHTML(x.uid)}">${escapeHTML(x.name)}</option>`).join("")}</select>`
        : `<p class="hint">No other employees found yet. They appear here after they open the app once.</p>`}
    </div>
    <label class="task-label">Start (DD / MM / YYYY and time)</label>
    ${dtPicker("giveStart", Date.now())}
    <label class="task-label">End (DD / MM / YYYY and time) - task must be completed by</label>
    ${dtPicker("giveEnd", Date.now() + 86400000)}
    <p class="hint">Everyone in the company can see this task. When it is completed, it goes to the owner for approval.</p>
    <button class="role-btn" style="background:var(--primary)" onclick="submitGiveTask()">Submit Task</button>
    <button class="auth-btn" style="background:#666; width:100%; margin-top:12px" onclick="closeGiveTask()">← Back</button>`;
}
window.giveScopeChanged = () => {
  const one = document.querySelector('input[name="giveScope"]:checked')?.value === "SINGLE";
  $("giveOneBox").classList.toggle("hidden", !one);
};
window.submitGiveTask = async () => {
  const title = normalizeString($("giveText")?.value);
  const s = readDT("giveStart"), e = readDT("giveEnd");
  if (!title) return toast("Type the task first");
  if (isNaN(s) || isNaN(e)) return toast("Set a valid start and end date & time");
  if (e <= s) return toast("End time must be after the start time");
  if (e <= Date.now()) return toast("End time has already passed. Choose a future time");
  const me = currentUser.uid;
  const scope = document.querySelector('input[name="giveScope"]:checked')?.value === "SINGLE" ? "SINGLE" : "ALL";
  const assignees = {};
  let toName = "all employees";
  if (scope === "ALL") {
    teamList.forEach((x) => { if (x.uid !== me) assignees[x.uid] = x.name; });
  } else {
    const uid = $("giveEmployee")?.value, emp = teamList.find((x) => x.uid === uid);
    if (!emp || uid === me) return toast("Choose an employee");
    assignees[uid] = emp.name; toName = emp.name;
  }
  try {
    loading(true);
    const tr = await trOf(title);
    await addDoc(collection(db, "companies", companyID, "tasks"), {
      title, tr, scope, privacy: scope === "ALL" ? "ALL" : "PUBLIC", visibleTo: ["ALL"], assignees, completions: {}, extensions: {},
      startAt: s, endAt: e, createdAt: serverTimestamp(), createdBy: me,
      createdByName: displayName || contactOf(currentUser) || "Employee", byEmployee: true
    });
    toast("Task submitted to " + toName);
    empView = "list"; renderEmpTasks(true);
  } catch (err) {
    console.error(err);
    toast(err.code === "permission-denied" ? "The owner must publish the latest firestore.rules in Firebase first." : "Could not save task: " + err.message);
  } finally { loading(false); }
};
window.deleteGivenTask = async (id) => {
  const t = tasks.find((x) => x.id === id);
  if (!t || t.createdBy !== currentUser.uid) return;
  if (!(await askConfirm("Are you sure you want to delete this task for everyone?"))) return;
  try { await deleteDoc(doc(db, "companies", companyID, "tasks", id)); toast("Task deleted"); }
  catch (err) { console.error(err); toast(err.message); }
};

window.completeTask = async (id) => {
  const t = tasks.find((x) => x.id === id);
  if (!t || !currentUser) return;
  const uid = currentUser.uid, now = Date.now();
  const st = t.completions && t.completions[uid] ? t.completions[uid].status : null;
  if (st === "SUBMITTED" || st === "APPROVED") return;
  if (!(t.scope === "ALL" || (t.assignees && t.assignees[uid]))) return toast("This task is not assigned to you");
  if (byEmp(t) && t.createdBy === uid) return toast("You gave this task. Another employee completes it");
  if (now < t.startAt) return toast("This task has not started yet");
  if (now > effEnd(t, uid)) return toast("Time is over for this task");
  try {
    await updateDoc(doc(db, "companies", companyID, "tasks", id), {
      [`completions.${uid}`]: { name: displayName || contactOf(currentUser) || "Employee", status: "SUBMITTED", submittedAt: now }
    });
    toast("Task submitted for approval");
  } catch (err) { console.error(err); toast(err.message); }
};



/* =====================================================================
   DEVELOPER CONSOLE
   Step checks below only compare HASHES (no passwords in this file).
   The real protection is on the server: the Firestore rules give developer
   powers only to an account whose proof matches appConfig/developer.
   ===================================================================== */
const DEV_STEPS = [
  { label: "Enter developer name", secret: false, lower: true, hash: "992c8c79e7568f0fcded18b890311ecbc0f5182347f08118177ae6b9b686d8ce" },
  { label: "Enter developer password 1", secret: true, lower: false, hash: "5790c19241fd40d679a2dc25ef848f849c45e659e167a0f8683d2c25998fb6f3" },
  { label: "Enter developer password 2", secret: true, lower: false, hash: "6b7d61e562b96f19e67f276d213c0157af5d53f96ae9878d54cf834d0554ca8c" },
  { label: "Enter website name", secret: false, lower: true, hash: "fc33fd094cd5722535875017c04174e17d2940e09ac5ba870b71aeb5e42412d0" }
];
let devStep = 0, devAnswers = [], devFails = 0, devCompanies = [];

// Name "Dhairya" or "ByteMaster" typed on the employee form with no company name and no join code starts the developer check.
// The name is already known at that point, so the questions begin with password 1.
// The name typed on the employee form must be EXACTLY  Dhairya/ByteMaster  (one name, with the slash) and
// the company name and join code must be empty. "Dhairya" or "ByteMaster" on their own do nothing special.
// Only a hash is stored here. The questions then continue with password 1, password 2 and the website name.
const DEV_NAME_HASH = "dc353906a86f2ab7d1e58b5cee28a2ef92af767d92d8e9a80e6381f042c84316";
const isDevName = async (name) => (await sha256(`PI-DEV|0|${name.trim()}`)) === DEV_NAME_HASH;
function startDevFlow() { devStep = 1; devAnswers = ["dhairya"]; devFails = 0; showOnly("devLoginPage"); renderDevStep(); }

function renderDevStep() {
  const st = DEV_STEPS[devStep], input = $("devInput");
  $("devPrompt").innerText = st.label;
  input.type = st.secret ? "password" : "text";
  input.placeholder = st.label;
  input.value = "";
  input.focus();
}

window.devNext = async () => {
  const st = DEV_STEPS[devStep];
  let val = normalizeString($("devInput").value);
  if (st.lower) val = val.toLowerCase();
  if ((await sha256(`PI-DEV|${devStep}|${val}`)) !== st.hash) {
    devFails++;
    if (devFails >= 5) { toast("Too many wrong attempts"); return backToRole(); }
    return toast(devStep === 0 ? "Developer not recognised" : "Wrong entry. Try again");
  }
  devAnswers.push(val);
  devStep++;
  if (devStep < DEV_STEPS.length) return renderDevStep();

  try {
    loading(true);
    // the server checks this proof against appConfig/developer before it allows developer access
    const proof = await sha256("PI-DEV-PROOF|" + devAnswers.join("|"));
    await setDoc(doc(db, "developers", currentUser.uid), { uid: currentUser.uid, proof, email: contactOf(currentUser) });
    devActive = true;
    pageStack = ["rolePage"];
    showOnly("developerPage");
    saveSession({ dev: true });
    await loadDevData();
  } catch (err) {
    console.error(err);
    toast("Server refused developer access. Create the appConfig/developer document first (see setup steps).");
  } finally { loading(false); }
};

window.devExit = () => { devActive = false; clearSession(); showOnly("rolePage"); };

window.loadDevData = async function () {
  try {
    loading(true);
    const snap = await getDocs(collection(db, "companies"));
    devCompanies = [];
    for (const c of snap.docs) {
      const [staff, members, ai] = await Promise.all([
        getDocs(collection(db, "companies", c.id, "staff")),
        getDocs(collection(db, "companies", c.id, "members")),
        getDoc(doc(db, "companies", c.id, "aiConfig", "main")).catch(() => null)
      ]);
      devCompanies.push({
        id: c.id, ...c.data(),
        staff: staff.docs.map((d) => d.data()),
        admins: members.docs.map((d) => d.data()).filter((m) => m.admin === true || m.role === "ADMIN"),
        ai: ai && ai.exists() && ai.data().key ? { last4: String(ai.data().key).slice(-4), model: ai.data().model || "" } : null
      });
    }
    renderDevData();
  } catch (err) { console.error(err); toast("Could not load companies: " + err.message); }
  finally { loading(false); }
};

function renderDevData() {
  $("devCount").innerText = devCompanies.length;
  const on = devCompanies.filter((c) => c.ai).length;
  const allBox = `<div class="task-card dev-ai" style="flex-direction:column; align-items:stretch; text-align:left">
      <div class="task-title" style="font-size:1.1em">🤖 Photo reading – AI key for all companies</div>
      <div class="task-meta">Used for the enquiry memo scan, "Add from photo / PDF" in Inventory and "Tally bill photo" in Billing. Only developers can set it; owners and employees cannot see or change it here.
        On in ${on} of ${devCompanies.length} companies.</div>
      <div class="task-meta">📷 Without a key, photos are read by the free reader on the phone (printed bills only, no cost). The AI key reads handwriting and messy photos better.</div>
      ${on && on < devCompanies.length ? `<div class="dev-ai-row"><button class="btn btn-primary" onclick="devFillAi()">✅ Turn on where it is off – same key (${devCompanies.length - on})</button></div>` : ""}
      <div class="dev-ai-row"><input id="devAiKeyAll" type="password" autocomplete="off" placeholder="Anthropic API key (sk-ant-...)">
        <input id="devAiModelAll" placeholder="Model (empty = claude-haiku-5-5)">
        <button class="btn btn-primary" onclick="devSaveAi('ALL')">Save for all companies</button>
        <button class="btn btn-ghost" onclick="devTestAi('ALL')">🧪 Test key</button>
        <button class="btn btn-danger" onclick="devRemoveAi('ALL')">Turn off for all</button></div></div>`;
  $("devBody").innerHTML = allBox + (devCompanies.length ? devCompanies.map((c) => `
    <div class="task-card" style="flex-direction:column; align-items:stretch; background:rgba(255,255,255,0.95); text-align:left">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap">
        <div><div class="task-title" style="font-size:1.15em">🏢 ${escapeHTML(c.companyName || "(no name)")}</div>
          <div class="task-meta">ID: ${escapeHTML(c.id)}<br>Created: ${c.createdAt?.toDate ? fmtDT(c.createdAt.toDate()) : "-"}<br>
          Admins: ${c.admins.length ? c.admins.map((m) => escapeHTML(m.email || m.uid)).join(", ") : "-"}</div></div>
        <button class="bin" onclick="devDeleteCompany('${escapeHTML(c.id)}')">🗑 Delete Company</button>
      </div>
      <table style="width:100%; margin:10px 0 0; font-size:0.85em; color:#333">
        <thead><tr><th>#</th><th>Employee</th><th>Email / Phone</th><th>Joined</th></tr></thead>
        <tbody>${c.staff.length ? c.staff.map((s, n) => `<tr><td>${n + 1}</td><td>${escapeHTML(s.name)}</td><td>${escapeHTML(s.email || "-")}</td>
          <td>${s.joinedAt?.toDate ? fmtD(s.joinedAt.toDate()) : "-"}</td></tr>`).join("") : '<tr><td colspan="4">No employees</td></tr>'}</tbody>
      </table>
      <div class="dev-ai-co"><b>🤖 Photo reading:</b> ${c.ai ? `<span class="st st-ok">On</span> <span class="task-meta">key …${escapeHTML(c.ai.last4)}${c.ai.model ? " · " + escapeHTML(c.ai.model) : ""}</span>` : `<span class="st st-out">Off</span>`}
        <div class="dev-ai-row"><input id="devAiKey_${escapeHTML(c.id)}" type="password" autocomplete="off" placeholder="${c.ai ? "New key (empty = keep the saved one)" : "Anthropic API key (sk-ant-...)"}">
          <input id="devAiModel_${escapeHTML(c.id)}" placeholder="Model (empty = claude-haiku-5-5)" value="${c.ai ? escapeHTML(c.ai.model) : ""}">
          <button class="btn btn-primary sm" onclick="devSaveAi('${escapeHTML(c.id)}')">Save</button>
          ${c.ai ? `<button class="btn btn-ghost sm" onclick="devTestAi('${escapeHTML(c.id)}')">🧪 Test</button>` : ""}
          ${c.ai ? `<button class="btn btn-danger sm" onclick="devRemoveAi('${escapeHTML(c.id)}')">Turn off</button>` : ""}</div></div></div>`).join("") : "<p>No companies exist.</p>");
}

// 🤖 photo reading key: only the developer sets it (database rule: aiConfig is written by developers only)
window.devSaveAi = async (id) => {
  const all = id === "ALL", key = normalizeString($(all ? "devAiKeyAll" : "devAiKey_" + id)?.value), model = normalizeString($(all ? "devAiModelAll" : "devAiModel_" + id)?.value);
  const targets = all ? devCompanies : devCompanies.filter((c) => c.id === id);
  if (!key && (all || !targets[0] || !targets[0].ai)) return toast("Paste the API key first");
  if (key && !/^sk-ant-/.test(key)) return toast("This does not look like an Anthropic API key (it starts with sk-ant-)");
  if (all && !(await askConfirm(`Use this key for photo reading in all ${targets.length} companies?`))) return;
  try {
    loading(true);
    for (const c of targets) await setDoc(doc(db, "companies", c.id, "aiConfig", "main"), { ...(key ? { key } : {}), model, updatedAt: serverTimestamp(), setBy: "developer" }, { merge: true });
    toast(all ? "Photo reading is on for all companies" : "Photo reading saved");
    await loadDevData();
  } catch (err) { console.error(err); toast(err.code === "permission-denied" ? "Publish the latest firestore.rules in Firebase first" : "Could not save: " + err.message); }
  finally { loading(false); }
};
// copy a saved key to every company that has none (for example companies made after "Save for all")
window.devFillAi = async () => {
  const from = devCompanies.find((c) => c.ai), targets = devCompanies.filter((c) => !c.ai);
  if (!from || !targets.length) return;
  if (!(await askConfirm(`Turn on photo reading in ${targets.length} more ${targets.length === 1 ? "company" : "companies"} with the key …${from.ai.last4}?`))) return;
  try {
    loading(true);
    const a = await getDoc(doc(db, "companies", from.id, "aiConfig", "main"));
    const { key, model } = a.data() || {};
    if (!key) return toast("Paste the API key first");
    for (const c of targets) await setDoc(doc(db, "companies", c.id, "aiConfig", "main"), { key, model: model || "", updatedAt: serverTimestamp(), setBy: "developer" }, { merge: true });
    toast("Photo reading is on for all companies");
    await loadDevData();
  } catch (err) { console.error(err); toast(err.code === "permission-denied" ? "Publish the latest firestore.rules in Firebase first" : "Could not save: " + err.message); }
  finally { loading(false); }
};
// 🧪 try the key (typed or saved) with a tiny request and say plainly whether photo reading will work
window.devTestAi = async (id) => {
  const all = id === "ALL", typedKey = normalizeString($(all ? "devAiKeyAll" : "devAiKey_" + id)?.value), typedModel = normalizeString($(all ? "devAiModelAll" : "devAiModel_" + id)?.value);
  let cfg = typedKey ? { key: typedKey, model: typedModel } : null;
  if (!cfg && !all) { const c = devCompanies.find((x) => x.id === id); if (c && c.ai) { const a = await getDoc(doc(db, "companies", id, "aiConfig", "main")); if (a.exists()) cfg = { ...a.data(), model: typedModel || a.data().model }; } }
  if (!cfg || !cfg.key) return toast("Paste the API key first, then press Test");
  try {
    loading(true);
    const r = await claudeCall(cfg, [{ type: "text", text: 'Reply with only this JSON: {"ok":true}' }], 50, "the test");
    const used = r.model, asked = (cfg.model || "").trim() || AI_DEFAULT_MODEL;
    toast(used === asked ? `✅ The key works (model ${used}). Photo reading is ready.` : `✅ The key works, but the model "${asked}" was not found, so ${used} was used. Clear the model box and save.`);
  } catch (err) { toast("❌ " + err.message); }
  finally { loading(false); }
};
window.devRemoveAi = async (id) => {
  const all = id === "ALL", targets = all ? devCompanies : devCompanies.filter((c) => c.id === id);
  if (!(await askConfirm(all ? "Turn off photo reading and delete the key in ALL companies?" : "Turn off photo reading and delete the key for this company?"))) return;
  try {
    loading(true);
    for (const c of targets) await deleteDoc(doc(db, "companies", c.id, "aiConfig", "main"));
    toast("Photo reading turned off");
    await loadDevData();
  } catch (err) { console.error(err); toast(err.code === "permission-denied" ? "Publish the latest firestore.rules in Firebase first" : "Could not turn off: " + err.message); }
  finally { loading(false); }
};

window.devDeleteCompany = async (id) => {
  const c = devCompanies.find((x) => x.id === id);
  if (!c) return;
  if (!(await askConfirm(`Delete "${c.companyName}" and ALL its inventory, employees, tasks and history permanently?`))) return;
  try {
    loading(true);
    for (const sub of ["advances", "lunches", "mktAssets", "mktAssetData", "mktDesigns", "mktDesignData", "mktTemplates", "notifications", "inventory", "history", "attendance", "movements", "staff", "members", "adminTasks", "tasks", "private",
      "leads", "tickets", "docs", "candidates", "salaries", "payslips", "leaves", "templates", "rules", "posts", "counters", "calls", "places", "enquiries", "brand", "aiConfig", "itemPhotos"]) {
      const docs = (await getDocs(collection(db, "companies", id, sub))).docs;
      for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(db);
        docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }
    if (c.companyName) await deleteDoc(doc(db, "companyDirectory", await nameKey(c.companyName)));
    await deleteDoc(doc(db, "companies", id));
    toast("Company deleted");
    await loadDevData();
  } catch (err) { console.error(err); toast("Delete failed: " + err.message); }
  finally { loading(false); }
};



/* ---------- BUSINESS SUITE (see suite.js) ---------- */
async function createTaskDoc({ title, assignees, scope, privacy, startAt, endAt }) {
  const map = {};
  assignees.forEach((x) => (map[x.uid] = x.name));
  const visibleTo = scope === "SINGLE" && privacy === "PRIVATE" ? [assignees[0].uid] : ["ALL"];
  return addDoc(collection(db, "companies", companyID, "tasks"), {
    title, scope, privacy: scope === "ALL" ? "ALL" : privacy, visibleTo, assignees: map, completions: {}, extensions: {},
    startAt, endAt, createdAt: serverTimestamp(), createdBy: currentUser.uid
  });
}

const enquiry = initEnquiry({
  db, $, toast, askConfirm, loading, esc: escapeHTML, fmtD, dtPicker, readDT, pushAlert,
  getState: () => ({ companyID, role: currentRole, user: currentUser, name: displayName, inventory }),
  addUnsub: (fn) => unsubs.push(fn)
});

const suite = initSuite({
  db, $, toast, askConfirm, loading, esc: escapeHTML, fmtDT, fmtD, dtPicker, readDT, pushAlert,
  getState: () => ({ companyID, role: currentRole, user: currentUser, name: displayName, staff: staffList, inventory, companyName: companyData ? companyData.companyName : "" }),
  addUnsub: (fn) => unsubs.push(fn),
  createTask: createTaskDoc,
  shopSettings: () => shop.getSettings(),
  lunches: () => shop.getLunches(),
  attDays, shiftFor, hm, SHOP_DEFAULTS, lotSummary, lotLabel,
  readPhoto: (img, prompt, n) => enquiry.readPhoto(img, prompt, n), aiOn: () => enquiry.aiOn(), freePhotoItems, compressImage
});



let attSnapCache = [], lastAttSnap = null, reAtt = () => {};
const shop = initShop({
  db, $, toast, askConfirm, loading, esc: escapeHTML, fmtDT, fmtD, pushAlert,
  onLunch: () => reAtt(),
  getState: () => ({ companyID, role: currentRole, user: currentUser, name: displayName, staff: staffList, inventory, history: historyList, companyName: companyData ? companyData.companyName : "",
    movements: movementsList, attendance: attSnapCache, tasks }),
  addUnsub: (fn) => unsubs.push(fn),
  getDocs: () => suite.getDocs(),
  getLeaves: () => suite.getLeaves(),
  userHTML: (t, tr) => i18n.userHTML(t, tr),
  addBillLine: (line) => suite.addBillLine(line)
});

const marketing = initMarketing({
  db, $, toast, askConfirm, loading, esc: escapeHTML, fmtD, fmtDT, pushAlert, deadStock,
  getState: () => ({ companyID, role: currentRole, user: currentUser, name: displayName, inventory, history: historyList, companyName: companyData ? companyData.companyName : "" }),
  addUnsub: (fn) => unsubs.push(fn)
});

// 🖥 the new layout: sidebar, pages, dashboard charts, Transactions, exports, theme (ui.js)
const ui = initUI({
  $, esc: escapeHTML, fmtD, fmtDT, toast, attDays, shiftFor, lotLabel, lotSummary, askConfirm, db, doc, getDoc, setDoc,
  getState: () => ({ companyID, role: currentRole, user: currentUser, name: displayName, staff: staffList, inventory, history: historyList,
    attendance: attSnapCache, companyName: companyData ? companyData.companyName : "", geo: companyData && companyData.geo, shopGeo: companyData && companyData.shopGeo }),
  shopSettings: () => shop.getSettings(),
  lunches: () => shop.getLunches(),
  visibleItems: () => (document.getElementById("pg-inventory") && !$("pg-inventory").classList.contains("hidden") ? filteredItems() : inventory)
});
window.__uiPage = (id) => ui.page(id);

// 🎨 AI Marketing Studio (studio.js)
const studio = initStudio({
  db, $, toast, askConfirm, loading, esc: escapeHTML, fmtD, askText: (m, v) => askText(m, v),
  getState: () => ({ companyID, role: currentRole, user: currentUser, name: displayName, inventory, companyName: companyData ? companyData.companyName : "" }),
  mkt: () => marketing.mkt(), aiJSON: (p, n) => enquiry.aiJSON(p, n), aiOn: () => enquiry.aiOn()
});

/* ---------- STOCK ITEM PHOTOS: take with the camera or upload ----------
   A small copy is kept with the item (for the table); the large copy is saved separately and loaded only when you tap it. */
let newItemPhoto = null;
async function makeItemPhoto(file) {
  return { thumb: await compressImage(file, 160, 0.7, 40000), full: await compressImage(file, 1280, 0.78, 900000) };
}
window.pickNewItemPhoto = async function (input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  try {
    loading(true);
    newItemPhoto = await makeItemPhoto(file);
    $("newItemPreview").src = newItemPhoto.thumb;
    show("newItemPhotoBox");
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};
window.clearNewItemPhoto = function () { newItemPhoto = null; $("newItemPreview").src = ""; hide("newItemPhotoBox"); };

/* ---------- 📸 ADD ITEMS FROM A PHOTO ----------
   Photo of a supplier bill, delivery challan, stock list or handwritten list -> Claude AI reads the lines ->
   the person checks / corrects every line -> new products are added, existing products get Stock IN. Nothing is saved without "Add to inventory". */
let scanRows = [];
const scanKey = (v) => normalizeString(v).toLowerCase().replace(/\s+/g, " ");
// closest product by shared words (for lines the free reader read a little wrong); only a clear winner counts
function scanNear(r) {
  const words = (v) => scanKey(v).split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  const want = words(r.name + " " + (r.size || ""));
  if (!want.length) return "";
  let best = null, second = 0;
  inventory.forEach((i) => {
    const have = words(i.name + " " + (i.size && i.size !== "-" ? i.size : ""));
    if (!have.length) return;
    // sizes must agree (one misread digit is allowed): 300x450 is never 300x600
    const digs = (ws) => ws.filter((w) => /\d/.test(w)).map((w) => w.replace(/\D/g, ""));
    const dw = digs(want), dh = digs(have);
    if (dw.length && dh.length && !dw.some((a) => dh.some((b) => a.length === b.length && [...a].filter((ch, k) => ch !== b[k]).length <= 1))) return;
    const hit = want.filter((w) => have.some((h) => h === w || (w.length > 3 && h.length > 3 && (h.startsWith(w.slice(0, 4)) || w.startsWith(h.slice(0, 4)))))).length;
    const score = hit / Math.max(want.length, have.length);
    if (!best || score > best.score) { second = best ? best.score : 0; best = { id: i.id, score }; } else if (score > second) second = score;
  });
  return best && best.score >= 0.5 && best.score - second >= 0.2 ? best.id : "";
}
function scanMatch(r) {
  const n = scanKey(r.stockName || r.name), sz = scanKey(r.size);
  if (!n) return "";
  const same = inventory.filter((i) => scanKey(i.name) === n);
  const bySize = same.find((i) => !sz || scanKey(i.size) === sz || scanKey(i.size) === "-");
  if (bySize) return bySize.id;
  if (same.length === 1 && !sz) return same[0].id;
  // "Glossy Marble 600x600" written with the size inside the name
  const full = inventory.find((i) => scanKey(i.name + " " + (i.size && i.size !== "-" ? i.size : "")) === scanKey(r.name + " " + (r.size || "")));
  return full ? full.id : "";
}
// what the AI is asked to read from a photo or a PDF of a bill / challan / stock list
function scanPrompt(what) {
  const stock = inventory.map((i) => i.name + (i.size && i.size !== "-" ? " | " + i.size : "")).slice(0, 400);
  return what + " is from an Indian shop, showroom or business (for example tiles, ceramics, sanitaryware, plumbing, hardware or any other goods). It can be a supplier bill / purchase invoice, a delivery challan, " +
    "a price list, a printed or handwritten stock list, or product boxes with labels. List every product line you can read" + (what === "This PDF" ? " on every page" : "") + ".\n" +
    "For each line give: name (product name, spelling corrected, without the quantity), category (only if clear, e.g. Floor Tiles, Wall Tiles, Sanitary, Plumbing, Hardware, Electrical; else empty), " +
    "size (e.g. 600x600, 1 inch; else empty), unit (box, pcs, nos, sqft, kg...; else empty), qty (number of units received or listed, as a number; 0 if not written), " +
    "price (rate per unit as a number, 0 if not written), and stockName: the exact name from our product list below if it is clearly the same product, else empty.\n" +
    "Copy numbers exactly. Never invent a product or a number. Skip totals, taxes, transport and discount lines.\n" +
    (stock.length ? "Our product list (name | size): " + stock.join("; ") + "\n" : "") +
    'Reply with ONLY this JSON: {"supplier":"","billNo":"","items":[{"name":"","category":"","size":"","unit":"","qty":0,"price":0,"stockName":""}]}';
}
// the products that were read -> the review screen (nothing is saved until the owner presses Save)
let scanSource = "photo"; // shown in the stock history: photo or PDF
function showScanResult(r, note, source) {
  scanSource = source || "photo";
  const items = (r && Array.isArray(r.items) ? r.items : []).filter((x) => x && normalizeString(x.name));
  if (!items.length) return false;
  scanRows = items.map((x) => {
    const row = { on: true, name: normalizeString(x.name), category: normalizeString(x.category), size: normalizeString(x.size), unit: normalizeString(x.unit),
      qty: Math.max(0, Number(x.qty) || 0), price: Math.max(0, Number(x.price) || 0), stockName: normalizeString(x.stockName), supplier: normalizeString(r.supplier) };
    row.match = scanMatch(row) || (String(note || "").includes(FREE_NOTE) ? scanNear(row) : "");
    // 🖼 the product's photo from the PDF: used for new products and for products that have no photo yet
    if (x.photo) { row.photo = x.photo; try { row.photoUrl = URL.createObjectURL(x.photo); } catch (e) {} row.usePhoto = scanPhotoDefault(row); }
    return row;
  });
  $("scanSupplier").innerText = [r.supplier ? "Supplier: " + normalizeString(r.supplier) : "", r.billNo ? "Bill no.: " + normalizeString(r.billNo) : "", note || ""].filter(Boolean).join(" · ");
  renderScanRows();
  $("scanItemsModal").classList.add("open");
  return true;
}
/* 📷 FREE photo reader (no AI key, no cost): reads the printed words on the phone itself, rebuilds the lines and
   columns of the bill and takes the product, quantity and rate from them. Works best on printed bills; handwriting
   needs the AI reader. Used when photo reading with AI is not turned on, or when the AI cannot be used right now. */
async function freePhotoItems(img, why) {
  // progress on the loading screen ("Reading… 40%"), back to "Loading..." when done
  const status = (t) => { const el = $("loadingOverlay"); if (el) el.innerText = t || "Loading..."; };
  toast(why ? why + " Using the free reader instead." : "Reading with the free reader. The first time can take a minute.");
  let o;
  try { o = await enquiry.readWordsFree(img, status); } finally { status(""); }
  // words of each line, left to right -> products (a line can hold more than one product)
  return parseOcrLines(o.lines.map((line) => [...line].sort((a, b) => a.x0 - b.x0).map((w) => w.text)));
}
// AI when it is on (and working), else the free reader. Returns { r, free, why } (why = the reason the AI was not used).
async function readItemsPhoto(img, prompt, maxTokens) {
  let why = "";
  if (await enquiry.aiOn()) {
    try { return { r: await enquiry.readPhoto(img, prompt, maxTokens), free: false }; }
    catch (err) { console.warn(err); why = err.message; }
  } else if (enquiry.aiBlocked() && currentRole === "ADMIN") {
    // a key may be saved but the database rules stop the app reading it: say so, then read for free
    why = "Photo reading is blocked by the database rules. Publish the latest firestore.rules in Firebase, then try again.";
  }
  return { r: { items: await freePhotoItems(img, why) }, free: true, why };
}
const freeNote = (why) => (why ? "⚠️ " + why + "\n" : "") + FREE_NOTE;
const FREE_NOTE = "📷 Read with the free reader. Check every line: it can misread some letters and numbers.";
const FREE_NONE = "The free reader could not find product lines. Take a straight, close photo of a printed bill in good light (handwriting needs photo reading with AI).";
window.freePhotoItems = freePhotoItems;
window.scanItemsPhoto = async function (input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  try {
    loading(true);
    const img = await compressImage(file, 1600, 0.85, 4000000);
    const { r, free, why } = await readItemsPhoto(img, scanPrompt("This photo"), 4000);
    if (!showScanResult(r, free ? freeNote(why) : "")) toast(free ? FREE_NONE : "No products could be read. Take a clear, straight photo in good light and try again.");
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};
// 📄 products from a PDF: the AI reads any PDF (also scanned ones); without AI the text inside the PDF is read
const fileBase64 = (file) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(",")[1] || ""); fr.onerror = () => rej(new Error("The file could not be read.")); fr.readAsDataURL(file); });
window.scanItemsPdf = async function (input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  if (!/pdf/i.test(file.type) && !/\.pdf$/i.test(file.name)) return toast("Choose a PDF file.");
  if (file.size > 15 * 1024 * 1024) return toast("This PDF is too big. Use a PDF under 15 MB, or split it into parts.");
  try {
    loading(true);
    let local = null;
    try { local = await pdfItems(file); } catch (e) { console.warn(e); }
    // products in boxes with their photos: read here, so every photo stays with its product
    if (local && local.cards) {
      const pics = local.photos ? `${local.items.length} products, ${local.photos} photo(s). Please check every line.` : `${local.items.length} products. Please check every line.`;
      const why = !local.photos ? `⚠️ The PDF has ${local.pictures} pictures, but they could not be opened on this phone (${local.photoError || "unknown reason"}). Try on a computer, or add photos by hand.` : "";
      if (showScanResult({ items: local.items }, [`📄 ${file.name} · ${pics}`, why].filter(Boolean).join("\n"), "PDF")) return;
    }
    if (await enquiry.aiOn()) {
      const r = await enquiry.readPdf(await fileBase64(file), scanPrompt("This PDF"), 8000);
      let note = "📄 " + file.name;
      // the pictures in the PDF go with the products the AI read (matched by the product's name and its place on the page)
      try {
        const names = r && Array.isArray(r.items) ? r.items.map((x) => (x && x.name) || "") : [];
        if (names.some(Boolean)) {
          const got = await pdfPhotos(file, names);
          let n = 0;
          got.photos.forEach((ph, k) => { if (ph && r.items[k]) { r.items[k].photo = ph; n++; } });
          if (n) note += ` · ${n} photo(s) found in the PDF`;
          else if (got.pictures) note += ` · ⚠️ The PDF has ${got.pictures} picture(s), but none could be matched to a product${got.error ? " (" + got.error + ")" : ""}. Add the photos by hand.`;
        }
      } catch (e) { console.warn("PDF photos", e); }
      if (!showScanResult(r, note, "PDF")) toast("No products could be read from this PDF.");
      return;
    }
    const r = local || await pdfItems(file);
    if (r.scanned) return toast("This PDF is a scanned picture with no text inside. Upload a PDF made by your billing software, or take a photo instead.");
    if (!showScanResult({ items: r.items }, `📄 ${file.name} · ${r.items.length} lines read${r.photos ? `, ${r.photos} photo(s) found` : ""}. Please check every line.`, "PDF")) toast("No product lines were found in this PDF. It needs a table with the product name and quantity or rate.");
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};

function scanPhotoDefault(row) {
  if (!row.match) return true;
  if (currentRole !== "ADMIN") return false;
  const it = inventory.find((i) => i.id === row.match);
  return !(it && (it.photo || it.photoUrl));
}
function renderScanRows() {
  const opts = [...inventory].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  $("scanItemsBody").innerHTML = scanRows.map((r, k) => `<div class="scan-row ${r.on ? "" : "off"}">
    <label class="scan-on"><input type="checkbox" ${r.on ? "checked" : ""} onchange="scanSet(${k},'on',this.checked)"></label>
    <div class="scan-fields">
      <select onchange="scanSet(${k},'match',this.value)" title="Add as a new product, or add the quantity to a product you already have">
        <option value="">➕ New product</option>${opts.map((i) => `<option value="${escapeHTML(i.id)}" ${r.match === i.id ? "selected" : ""}>📦 ${escapeHTML(i.name)}${i.size && i.size !== "-" ? " " + escapeHTML(i.size) : ""} (stock ${Number(i.qty) || 0})</option>`).join("")}</select>
      <div class="scan-grid">
        <label class="fld s2"><span>Product name</span><input value="${escapeHTML(r.name)}" oninput="scanSet(${k},'name',this.value)" ${r.match ? "disabled" : ""}></label>
        <label class="fld"><span>Category</span><input value="${escapeHTML(r.category)}" oninput="scanSet(${k},'category',this.value)" ${r.match ? "disabled" : ""}></label>
        <label class="fld"><span>Size</span><input value="${escapeHTML(r.size)}" oninput="scanSet(${k},'size',this.value)" ${r.match ? "disabled" : ""}></label>
        <label class="fld"><span>Unit</span><input value="${escapeHTML(r.unit)}" oninput="scanSet(${k},'unit',this.value)" ${r.match ? "disabled" : ""}></label>
        <label class="fld"><span>${r.match ? "Stock IN qty" : "Opening stock"}</span><input type="number" min="0" value="${r.qty}" oninput="scanSet(${k},'qty',this.value)"></label>
        <label class="fld"><span>Price (₹)</span><input type="number" min="0" value="${r.price}" oninput="scanSet(${k},'price',this.value)" ${r.match ? "disabled" : ""}></label>
      </div>
      ${r.photo ? (r.match && currentRole !== "ADMIN" ? `<div class="scan-photo"><img src="${escapeHTML(r.photoUrl || "")}" alt=""><span class="hint">Only the owner can change the photo of a product that already exists.</span></div>`
        : `<label class="scan-photo"><img src="${escapeHTML(r.photoUrl || "")}" alt="">
        <span><input type="checkbox" ${r.usePhoto ? "checked" : ""} onchange="scanSet(${k},'usePhoto',this.checked)"> ${r.match && !scanPhotoDefault({ match: r.match }) ? "📷 Replace the product's photo with this one" : "📷 Save this photo with the product"}</span></label>`) : ""}
      <div class="hint">${r.match ? "Adds the quantity to this product as Stock IN. Its price is not changed." : "A new product will be added with this opening stock."}</div>
    </div></div>`).join("");
  const n = scanRows.filter((r) => r.on).length;
  $("scanSaveBtn").innerText = `Add ${n} to inventory`;
  $("scanSaveBtn").disabled = !n;
}
window.scanSet = (k, f, v) => {
  const r = scanRows[k]; if (!r) return;
  if (f === "on") r.on = !!v; else if (f === "usePhoto") r.usePhoto = !!v; else if (f === "qty" || f === "price") r[f] = Math.max(0, Number(v) || 0); else r[f] = v;
  if (f === "match" && r.photo) r.usePhoto = scanPhotoDefault(r);
  if (f === "on" || f === "match") renderScanRows();
  else { const n = scanRows.filter((x) => x.on).length; $("scanSaveBtn").innerText = `Add ${n} to inventory`; }
};
window.closeScanItems = () => { $("scanItemsModal").classList.remove("open"); scanRows.forEach((r) => { if (r.photoUrl) try { URL.revokeObjectURL(r.photoUrl); } catch (e) {} }); scanRows = []; };
window.saveScanItems = async function () {
  const rows = scanRows.filter((r) => r.on);
  if (!rows.length) return toast("Tick at least one line");
  const bad = rows.find((r) => !r.match && !normalizeString(r.name));
  if (bad) return toast("Every new product needs a name");
  const user = displayName || contactOf(currentUser) || "Unknown";
  let added = 0, stocked = 0, pics = 0;
  // small copy with the product, large copy in itemPhotos (the same as taking a photo by hand)
  let picFail = "";
  const savePhoto = async (id, p) => {
    try {
      await updateDoc(doc(db, "companies", companyID, "inventory", id), { photo: p.thumb });
      try { await setDoc(doc(db, "companies", companyID, "itemPhotos", id), { img: p.full, updatedAt: serverTimestamp() }); } catch (e) { console.warn("large photo not saved", e); }
      pics++;
    } catch (e) { console.warn("photo not saved", e); picFail = e.code === "permission-denied" ? "Only the owner can change the photo of a product that already exists." : e.message; }
  };
  try {
    loading(true);
    for (const r of rows) {
      const pic = r.photo && r.usePhoto ? await makeItemPhoto(r.photo).catch((e) => { console.warn(e); picFail = "A photo could not be prepared: " + e.message; return null; }) : null;
      if (r.match) {
        if (!(r.qty > 0)) { if (pic) { await savePhoto(r.match, pic); scanRows = scanRows.filter((x) => x !== r); } continue; }
        const ref = doc(db, "companies", companyID, "inventory", r.match);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists()) throw new Error("A product you chose no longer exists. Choose again");
          const d = snap.data();
          tx.update(ref, { qty: (Number(d.qty) || 0) + r.qty });
          tx.set(doc(collection(db, "companies", companyID, "history")), { action: `STOCK IN (${scanSource})`, qty: r.qty, item: d.name, itemId: r.match, user, time: serverTimestamp() });
        });
        if (pic) await savePhoto(r.match, pic);
        stocked++; scanRows = scanRows.filter((x) => x !== r);
      } else {
        const ref = await addDoc(collection(db, "companies", companyID, "inventory"), {
          name: normalizeString(r.name), category: normalizeString(r.category) || "General", size: normalizeString(r.size) || "-", unit: normalizeString(r.unit) || "-",
          qty: r.qty, hold: 0, broken: 0, photoUrl: "", photo: pic ? pic.thumb : "", price: r.price, minQty: 5,
          ...(r.supplier ? { supplier: r.supplier } : {}), createdBy: currentUser.uid, createdAt: serverTimestamp()
        });
        if (pic) { try { await setDoc(doc(db, "companies", companyID, "itemPhotos", ref.id), { img: pic.full, updatedAt: serverTimestamp() }); } catch (e) { console.warn("large photo not saved", e); } pics++; }
        if (r.qty > 0) await addDoc(collection(db, "companies", companyID, "history"), { action: `STOCK IN (new product, ${scanSource})`, qty: r.qty, item: normalizeString(r.name), itemId: ref.id, user, time: serverTimestamp() });
        added++; scanRows = scanRows.filter((x) => x !== r);
      }
    }
    window.closeScanItems();
    toast(`Done: ${added} new product(s) added, ${stocked} product(s) got Stock IN` + (pics ? `, ${pics} photo(s) saved` : "") + (picFail ? ". " + picFail : ""));
  } catch (err) { console.error(err); toast(err.message + (added + stocked ? ` (${added + stocked} line(s) were saved and removed from this list)` : "")); renderScanRows(); }
  finally { loading(false); }
};

/* ---------- 📤 STOCK OUT FROM A PHOTO / PDF ----------
   Photo or PDF of a sale bill, delivery challan, estimate, gate pass or handwritten slip -> the lines are read ->
   each line is matched to a product (and shade / batch) -> the person checks everything -> the stock goes out.
   Every line is a separate checked transaction: a line never takes more than what is in that shade / batch. */
let outRows = [], outSource = "photo", outNote = "";
function outPrompt(what) {
  const stock = inventory.map((i) => i.name + (i.size && i.size !== "-" ? " | " + i.size : "")).slice(0, 400);
  return what + " is from an Indian shop, showroom or business (tiles, ceramics, sanitaryware, plumbing, hardware or any other goods). It shows goods GOING OUT to a customer: " +
    "a sale bill / tax invoice, a delivery challan, an estimate, a gate pass, a packing slip or a handwritten list" + (what === "This PDF" ? " (read every page)" : "") + ".\n" +
    "For each product line give: name (spelling corrected, without the quantity), size (e.g. 600x600, 1 inch; else empty), unit (box, pcs, nos, sqft, kg...; else empty), " +
    "qty (how many units go out, as a number; 0 if not written), shade (shade / batch / lot number if written, else empty), " +
    "and stockName: the exact name from our product list below if it is clearly the same product, else empty.\n" +
    "Copy numbers exactly. Never invent a product or a number. Skip totals, taxes, transport, labour and discount lines.\n" +
    (stock.length ? "Our product list (name | size): " + stock.join("; ") + "\n" : "") +
    'Reply with ONLY this JSON: {"customer":"","billNo":"","items":[{"name":"","size":"","unit":"","qty":0,"shade":"","stockName":""}]}';
}
// where the stock of a line comes from: "_" = stock without a shade / batch, else the shade / batch id
function outLotChoices(item) {
  const sum = lotSummary(item), lots = item.lots || {};
  const list = Object.entries(lots).filter(([, l]) => (Number(l.qty) || 0) > 0).sort((a, b) => lotLabel(a[1]).localeCompare(lotLabel(b[1])))
    .map(([id, l]) => ({ id, label: lotLabel(l), avail: Number(l.qty) || 0, lot: l }));
  if (sum.genQty > 0 || !list.length) list.unshift({ id: "_", label: list.length ? lotLabel({}) : "", avail: sum.genQty, lot: null });
  return list;
}
function outPickLot(row) {
  const item = inventory.find((i) => i.id === row.match);
  if (!item) { row.lot = "_"; return; }
  const ch = outLotChoices(item), sh = scanKey(row.shade);
  const byShade = sh && ch.find((c) => c.lot && [c.lot.shade, c.lot.batch].some((v) => scanKey(v) === sh));
  const most = ch.reduce((m, c) => (!m || c.avail > m.avail ? c : m), null);
  row.lot = (byShade || ch.find((c) => c.avail >= row.qty) || most || { id: "_" }).id;
}
// the bill can ask for more than we have: only what is in stock goes out
const outTake = (row) => Math.max(0, Math.min(row.qty, outAvail(row)));
const outAvailText = (row, item) => {
  const a = outAvail(row), u = item && item.unit && item.unit !== "-" ? " " + item.unit : "", t = outTake(row);
  if (!item) return "Not found in your stock. This line will be skipped, or choose the product.";
  if (a <= 0) return `Nothing in stock here. This line will be skipped.`;
  if (row.qty > a) return `Bill asks ${row.qty}${u}, only ${a}${u} in stock here → will take ${t}${u} (after: ${a - t}${u}).`;
  return `In stock: ${a}${u} → after: ${a - t}${u}`;
};
const outAvail = (row) => { const item = inventory.find((i) => i.id === row.match); if (!item) return 0; const c = outLotChoices(item).find((x) => x.id === row.lot); return c ? c.avail : 0; };
function showOutScan(r, note, source) {
  outSource = source || "photo";
  const items = (r && Array.isArray(r.items) ? r.items : []).filter((x) => x && normalizeString(x.name));
  if (!items.length) return false;
  outRows = items.map((x) => {
    const row = { name: normalizeString(x.name), size: normalizeString(x.size), unit: normalizeString(x.unit), qty: Math.max(0, Math.round(Number(x.qty) || 0)),
      shade: normalizeString(x.shade), stockName: normalizeString(x.stockName) };
    row.match = scanMatch(row) || scanNear(row);
    outPickLot(row);
    row.on = !!row.match && row.qty > 0 && outAvail(row) > 0;
    return row;
  });
  const cust = normalizeString(r.customer), bill = normalizeString(r.billNo);
  outNote = [cust && "Customer: " + cust, bill && "Bill no.: " + bill].filter(Boolean).join(" · ");
  $("outScanInfo").innerText = [outNote, note || ""].filter(Boolean).join(" · ");
  renderOutRows();
  $("outScanModal").classList.add("open");
  return true;
}
function outCount() {
  const n = outRows.filter((r) => r.on && r.match && outTake(r) > 0).length;
  $("outScanSaveBtn").innerText = n ? `Take ${n} out of stock` : "Take out of stock";
  $("outScanSaveBtn").disabled = !n;
}
function renderOutRows() {
  const opts = [...inventory].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  $("outScanBody").innerHTML = outRows.map((r, k) => {
    const item = inventory.find((i) => i.id === r.match), ch = item ? outLotChoices(item) : [], avail = outAvail(r), unit = item && item.unit && item.unit !== "-" ? " " + escapeHTML(item.unit) : "";
    const short = item && (r.qty > avail || avail <= 0);
    return `<div class="scan-row ${r.on ? "" : "off"} ${!item ? "need" : ""}">
    <label class="scan-on"><input type="checkbox" ${r.on ? "checked" : ""} onchange="outSet(${k},'on',this.checked)"></label>
    <div class="scan-fields">
      <div class="hint notr">📝 ${escapeHTML(r.name)}${r.size ? " · " + escapeHTML(r.size) : ""}${r.shade ? " · " + escapeHTML(r.shade) : ""}${r.unit ? " · " + escapeHTML(r.unit) : ""}</div>
      <select onchange="outSet(${k},'match',this.value)" title="The product in your stock">
        <option value="">⚠️ Choose the product</option>${opts.map((i) => `<option value="${escapeHTML(i.id)}" ${r.match === i.id ? "selected" : ""}>📦 ${escapeHTML(i.name)}${i.size && i.size !== "-" ? " " + escapeHTML(i.size) : ""} (stock ${Number(i.qty) || 0})</option>`).join("")}</select>
      <div class="scan-grid">
        ${ch.length > 1 || (ch[0] && ch[0].lot) ? `<label class="fld s2"><span>Shade / batch</span><select onchange="outSet(${k},'lot',this.value)">${ch.map((c) => `<option value="${escapeHTML(c.id)}" ${c.id === r.lot ? "selected" : ""}>${escapeHTML(c.label)} (${c.avail})</option>`).join("")}</select></label>` : ""}
        <label class="fld"><span>Stock OUT qty</span><input type="number" min="0" step="1" value="${r.qty}" oninput="outSet(${k},'qty',this.value)"></label>
      </div>
      <div class="out-avail ${short ? "bad" : ""}">${outAvailText(r, item)}</div>
    </div></div>`; }).join("");
  outCount();
}
window.outSet = (k, f, v) => {
  const r = outRows[k]; if (!r) return;
  if (f === "on") r.on = !!v;
  else if (f === "qty") { r.qty = Math.max(0, Math.round(Number(v) || 0)); const el = $("outScanBody").children[k]; if (el) { const a = outAvail(r), it = inventory.find((i) => i.id === r.match), d = el.querySelector(".out-avail");
    if (d && it) { d.classList.toggle("bad", r.qty > a || a <= 0); d.innerText = outAvailText(r, it); } } return outCount(); }
  else if (f === "match") { r.match = v; if (v) { r.on = true; outPickLot(r); } else r.on = false; }
  else r[f] = v;
  renderOutRows();
};
window.closeOutScan = () => { $("outScanModal").classList.remove("open"); outRows = []; };
window.outScanPhoto = async function (input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  try {
    loading(true);
    const img = await compressImage(file, 1600, 0.85, 4000000);
    const { r, free, why } = await readItemsPhoto(img, outPrompt("This photo"), 4000);
    if (!showOutScan(r, free ? freeNote(why) : "")) toast(free ? FREE_NONE : "No products could be read. Take a clear, straight photo in good light and try again.");
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};
window.outScanPdf = async function (input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  if (!/pdf/i.test(file.type) && !/\.pdf$/i.test(file.name)) return toast("Choose a PDF file.");
  if (file.size > 15 * 1024 * 1024) return toast("This PDF is too big. Use a PDF under 15 MB, or split it into parts.");
  try {
    loading(true);
    let local = null;
    try { local = await pdfItems(file); } catch (e) { console.warn(e); }
    if (local && local.cards && showOutScan({ items: local.items }, `📄 ${file.name} · ${local.items.length} products. Please check every line.`, "PDF")) return;
    if (await enquiry.aiOn()) {
      const r = await enquiry.readPdf(await fileBase64(file), outPrompt("This PDF"), 8000);
      if (!showOutScan(r, "📄 " + file.name, "PDF")) toast("No products could be read from this PDF.");
      return;
    }
    const r = local || await pdfItems(file);
    if (r.scanned) return toast("This PDF is a scanned picture with no text inside. Upload a PDF made by your billing software, or take a photo instead.");
    if (!showOutScan({ items: r.items }, `📄 ${file.name} · ${r.items.length} lines read. Please check every line.`, "PDF")) toast("No product lines were found in this PDF. It needs a table with the product name and quantity or rate.");
  } catch (err) { console.error(err); toast(err.message); }
  finally { loading(false); }
};
window.saveOutScan = async function () {
  // lines without a product in stock, or with nothing left, are skipped; a line that asks for more than we have takes what is there
  const ticked = outRows.filter((r) => r.on);
  if (!ticked.length) return toast("Tick at least one line");
  const left = {};   // what is still free in each shade / batch while the lines are added up
  const plan = [];
  let skipped = 0;
  ticked.forEach((r) => {
    if (!r.match || !(r.qty > 0)) { skipped++; return; }
    const k = r.match + "|" + r.lot;
    if (left[k] === undefined) left[k] = outAvail(r);
    const take = Math.min(r.qty, left[k]);
    if (take <= 0) { skipped++; return; }
    left[k] -= take;
    plan.push({ r, take });
  });
  if (!plan.length) return toast("Nothing in stock for the ticked lines");
  const lines = plan.map(({ r, take }) => { const it = inventory.find((i) => i.id === r.match), c = outLotChoices(it).find((x) => x.id === r.lot);
    return `• ${it.name}${it.size && it.size !== "-" ? " " + it.size : ""}${c && c.lot ? " [" + lotLabel(c.lot) + "]" : ""}: ${take}${it.unit && it.unit !== "-" ? " " + it.unit : ""}${take < r.qty ? ` (bill asks ${r.qty}, only ${take} in stock)` : ""}`; });
  if (!(await askConfirm(`Take these ${plan.length} line(s) out of stock?\n${lines.join("\n")}${skipped ? `\n${skipped} line(s) will be skipped (not in stock).` : ""}`))) return;
  const user = displayName || contactOf(currentUser) || "Unknown";
  let done = 0, lessCount = 0;
  try {
    loading(true);
    for (const { r, take } of plan) {
      const ref = doc(db, "companies", companyID, "inventory", r.match);
      let ev = null, took = 0;
      await runTransaction(db, async (tx) => {
        ev = null; took = 0;
        const snap = await tx.get(ref);
        if (!snap.exists()) return;   // product was deleted meanwhile: skip this line
        const d = snap.data(), lots = JSON.parse(JSON.stringify(d.lots || {})), sum = lotSummary({ ...d, lots });
        let lot = null, lotText = "";
        if (r.lot !== "_") { lot = lots[r.lot]; if (!lot) return; lot.qty = Number(lot.qty) || 0; lotText = " [" + lotLabel(lot, true) + "]"; }
        const avail = lot ? lot.qty : sum.genQty;
        took = Math.min(take, avail);   // somebody may have sold some meanwhile: take what is left
        if (took <= 0) return;
        const before = Number(d.qty) || 0, after = before - took;
        if (lot) lot.qty -= took;
        Object.keys(lots).forEach((k) => { if ((Number(lots[k].qty) || 0) <= 0 && (Number(lots[k].hold) || 0) <= 0 && !lots[k].keep && !lots[k].photo) delete lots[k]; });
        tx.update(ref, { qty: after, hold: Number(d.hold) || 0, broken: Number(d.broken) || 0, lots, lastOutAt: Date.now() });
        tx.set(doc(collection(db, "companies", companyID, "history")), {
          action: `STOCK OUT (${outSource})` + lotText, qty: took, item: d.name, itemId: r.match, user, time: serverTimestamp(), ...(outNote ? { note: outNote } : {})
        });
        ev = [d.name, before, after, d.minQty];
      });
      if (ev) stockEvent(r.match, ev[0], ev[1], ev[2], ev[3]);
      if (took > 0) { done++; if (took < r.qty) lessCount++; } else skipped++;
      outRows = outRows.filter((x) => x !== r);
    }
    window.closeOutScan();
    toast(`Done: ${done} line(s) taken out of stock` + (lessCount ? `. ${lessCount} line(s) had less stock than the bill, so only the available quantity was taken` : "") + (skipped ? `. ${skipped} line(s) skipped (not in stock)` : ""));
  } catch (err) { console.error(err); toast(err.message + (done ? ` (${done} line(s) were saved and removed from this list)` : "")); renderOutRows(); }
  finally { loading(false); }
};

function showEditPhoto(src) {
  const img = $("editPhotoPreview");
  if (src) { img.src = src; show("editPhotoPreview"); show("editPhotoRemove"); } else { img.src = ""; hide("editPhotoPreview"); hide("editPhotoRemove"); }
}
window.setItemPhoto = async function (input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file || !selectedItem || currentRole !== "ADMIN") return;
  try {
    loading(true);
    const p = await makeItemPhoto(file);
    await updateDoc(doc(db, "companies", companyID, "inventory", selectedItem.id), { photo: p.thumb });
    await setDoc(doc(db, "companies", companyID, "itemPhotos", selectedItem.id), { img: p.full, updatedAt: serverTimestamp() });
    selectedItem.photo = p.thumb;
    showEditPhoto(p.thumb);
    toast("Photo saved");
  } catch (err) { console.error(err); toast("Could not save the photo: " + err.message); }
  finally { loading(false); }
};
window.removeItemPhoto = async function () {
  if (!selectedItem || currentRole !== "ADMIN" || !(await askConfirm("Remove this item's photo?"))) return;
  try {
    await updateDoc(doc(db, "companies", companyID, "inventory", selectedItem.id), { photo: "", photoUrl: "" });
    deleteDoc(doc(db, "companies", companyID, "itemPhotos", selectedItem.id)).catch(() => {});
    selectedItem.photo = ""; selectedItem.photoUrl = "";
    showEditPhoto("");
    toast("Photo removed");
  } catch (err) { toast(err.message); }
};
window.viewPhoto = async function (id) {
  const it = inventory.find((x) => x.id === id);
  if (!it) return;
  $("photoBigTitle").innerText = it.name || "";
  $("photoBig").src = it.photo || it.photoUrl || "";
  $("photoModal").classList.add("open");
  try {
    const d = await getDoc(doc(db, "companies", companyID, "itemPhotos", id));
    if (d.exists() && d.data().img && $("photoModal").classList.contains("open")) $("photoBig").src = d.data().img;
  } catch (e) { /* the small photo stays */ }
};
window.closePhotoModal = () => $("photoModal").classList.remove("open");

/* ---------- 💬 SHARE A PRODUCT AND ITS PHOTO ON WHATSAPP ----------
   On a phone the share sheet opens with the photo and the details already attached: pick WhatsApp, then a contact or group.
   Where the browser cannot share a photo (some computers), WhatsApp opens with the details as a message instead. */
window.shareItemWhatsApp = async function (id) {
  const it = inventory.find((x) => x.id === id);
  if (!it) return;
  const shop = (typeof companyData !== "undefined" && companyData && companyData.companyName) || "";
  // only the shop name, the product name and its size are shared (no price, stock or category)
  const text = [
    shop ? `*${shop}*` : "",
    `*${it.name}*`,
    it.size && it.size !== "-" ? `Size: ${it.size}` : ""
  ].filter(Boolean).join("\n");
  let file = null;
  try {
    loading(true);
    let src = it.photo || it.photoUrl || "";
    // the full-size photo is better, but do not wait long for it (sharing must start right after the tap)
    try {
      const d = await Promise.race([getDoc(doc(db, "companies", companyID, "itemPhotos", id)), new Promise((res) => setTimeout(() => res(null), 2500))]);
      if (d && d.exists() && d.data().img) src = d.data().img;
    } catch (e) { /* the small photo is used */ }
    if (src) {
      const blob = await (await fetch(src)).blob();
      const ext = (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
      file = new File([blob], (it.name || "product").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 40) + "." + ext, { type: blob.type || "image/jpeg" });
    }
  } catch (e) { console.warn("photo could not be prepared", e); }
  finally { loading(false); }
  try {
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text, title: it.name });
      return;
    }
  } catch (e) {
    if (e && e.name === "AbortError") return;   // the person closed the share sheet
    console.warn("share failed", e);
  }
  window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank", "noopener");
  if (file) toast("WhatsApp opened with the details. This device cannot attach the photo automatically; attach it from the product's photo.");
  else if (!(it.photo || it.photoUrl)) toast("This product has no photo yet, so only the details were shared.");
};

/* ---------- COMPANY SETTINGS: change the company name, admin password and employee join code (owner / admins) ---------- */
async function readSecrets() {
  const s = await getDoc(doc(db, "companies", companyID, "private", "access"));
  return s.exists() ? s.data() : null;
}
// every change needs the CURRENT admin password again
async function confirmAdminPassword() {
  const pw = normalizeString($("setCurPass").value);
  if (!pw) { toast("Enter your current admin password first"); return false; }
  const secrets = await readSecrets();
  if (!secrets || secrets.adminPassHash !== (await codeHash(companyID, "admin", pw))) { toast("The current admin password is wrong"); return false; }
  return true;
}
window.showSettingsModal = async function () {
  if (currentRole !== "ADMIN") return;
  ["setCurPass", "setNewPass", "setNewPass2", "setJoin"].forEach((i) => ($(i).value = ""));
  $("setNewName").value = (companyData && companyData.companyName) || "";
  $("setJoinNow").innerText = "...";
  $("settingsModal").classList.add("open");
  try { const s = await readSecrets(); $("setJoinNow").innerText = s && s.joinCode ? s.joinCode : "(not available)"; }
  catch (e) { $("setJoinNow").innerText = "(not available)"; }
};
window.closeSettingsModal = () => $("settingsModal").classList.remove("open");

window.saveCompanyName = async function () {
  const newName = normalizeString($("setNewName").value);
  if (!newName) return toast("Enter the new company name");
  if (newName === companyData.companyName) return toast("That is already the company name");
  try {
    loading(true);
    if (!(await confirmAdminPassword())) return;
    const oldKey = await nameKey(companyData.companyName), newKey = await nameKey(newName);
    if (newKey !== oldKey) {
      const taken = await getDoc(doc(db, "companyDirectory", newKey));
      if (taken.exists() && taken.data().companyId !== companyID) return toast("A company with that name already exists");
      await setDoc(doc(db, "companyDirectory", newKey), { companyId: companyID, companyName: newName, ownerUid: companyData.ownerUid || currentUser.uid });
    } else {
      await updateDoc(doc(db, "companyDirectory", oldKey), { companyName: newName }); // only the capital letters changed
    }
    await updateDoc(doc(db, "companies", companyID), { companyName: newName, companyNameLower: newName.toLowerCase() });
    if (newKey !== oldKey) { try { await deleteDoc(doc(db, "companyDirectory", oldKey)); } catch (e) { console.warn("Old name entry not removed", e); } }
    await addHistory("CHANGED COMPANY NAME", 0, newName);
    companyData.companyName = newName;
    $("companyTitle").innerText = newName;
    toast("Company name changed. People now log in with the new name.");
  } catch (err) { console.error(err); toast("Could not change the name: " + err.message); }
  finally { loading(false); }
};

window.changeAdminPassword = async function () {
  const p1 = normalizeString($("setNewPass").value), p2 = normalizeString($("setNewPass2").value);
  if (p1.length < 6) return toast("The new password needs at least 6 characters");
  if (p1 !== p2) return toast("The two new passwords do not match");
  try {
    loading(true);
    if (!(await confirmAdminPassword())) return;
    await updateDoc(doc(db, "companies", companyID, "private", "access"), { adminPassHash: await codeHash(companyID, "admin", p1) });
    await addHistory("CHANGED ADMIN PASSWORD", 0, "");
    ["setCurPass", "setNewPass", "setNewPass2"].forEach((i) => ($(i).value = ""));
    toast("Admin password changed. Use the new one the next time you log in.");
  } catch (err) { console.error(err); toast("Could not change the password: " + err.message); }
  finally { loading(false); }
};

window.changeJoinCode = async function () {
  const code = normalizeString($("setJoin").value);
  if (code.length < 4) return toast("The new join code needs at least 4 characters");
  try {
    loading(true);
    if (!(await confirmAdminPassword())) return;
    await updateDoc(doc(db, "companies", companyID, "private", "access"), { joinCodeHash: await codeHash(companyID, "join", code), joinCode: code });
    await addHistory("CHANGED JOIN CODE", 0, "");
    $("setJoinNow").innerText = code; $("setJoin").value = "";
    toast("Join code changed. New employees need the new code.");
  } catch (err) { console.error(err); toast("Could not change the join code: " + err.message); }
  finally { loading(false); }
};

/* ---------- KEYBOARD NAVIGATION ---------- */
document.addEventListener("keydown", (e) => {
  const modalOpen = $("editModal").classList.contains("open");
  if (document.activeElement.id === "search" && e.key === "ArrowDown") {
    e.preventDefault();
    document.querySelector("#inventoryBody .edit-btn")?.focus();
    return;
  }
  const els = [...document.querySelectorAll(modalOpen ? ".modal-nav" : ".main-nav")].filter((el) => el.offsetParent !== null || el === document.activeElement);
  const i = els.indexOf(document.activeElement);
  if (i === -1) return;
  if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); (els[i + 1] || els[0]).focus(); }
  if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); (els[i - 1] || els[els.length - 1]).focus(); }
});


/* ---------- ▾ CHOOSE AN EXISTING CATEGORY / SIZE / UNIT (Add Product) ----------
   A small arrow inside each of the three boxes lists the values that products already have; a tap fills that box. */
function setupExistingValuePickers() {
  if (!document.getElementById("sugStyle")) {
    const st = document.createElement("style"); st.id = "sugStyle";
    st.textContent = `.sug-box{position:relative;display:block;width:100%}
.sug-box>input{width:100%;box-sizing:border-box;padding-right:38px}
.sug-arrow{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:inherit;cursor:pointer;font-size:16px;line-height:1;display:grid;place-items:center;opacity:.75;padding:0}
.sug-arrow:hover,.sug-arrow:focus-visible{background:rgba(127,127,127,.18);opacity:1}
.sug-pop{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:60;max-height:220px;overflow-y:auto;background:var(--surface,#fff);color:var(--text,#222);border:1px solid var(--border,#cfd6dd);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.18);padding:4px}
.sug-pop button{display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;text-align:left;border:0;background:transparent;color:inherit;padding:8px 10px;border-radius:7px;font:inherit;font-size:.9rem;cursor:pointer}
.sug-pop button:hover,.sug-pop button:focus-visible{background:rgba(127,127,127,.16)}
.sug-pop small{opacity:.6;white-space:nowrap}
.sug-empty{padding:8px 10px;opacity:.7;font-size:.85rem}`;
    document.head.appendChild(st);
  }
  [["itemCategory", (i) => i.category, "category"], ["itemSize", (i) => i.size, "size"], ["itemUnit", (i) => i.unit, "unit"]].forEach(([id, get, word]) => {
    const inp = document.getElementById(id);
    if (!inp || inp.dataset.sug) return;
    inp.dataset.sug = "1";
    const box = document.createElement("span"); box.className = "sug-box";
    inp.parentNode.insertBefore(box, inp); box.appendChild(inp);
    const btn = document.createElement("button"); btn.type = "button"; btn.className = "sug-arrow"; btn.textContent = "▾";
    btn.title = `Choose an existing ${word}`; btn.setAttribute("aria-label", btn.title); btn.setAttribute("aria-haspopup", "listbox");
    box.appendChild(btn);
    let pop = null;
    const close = () => { if (pop) { pop.remove(); pop = null; } };
    const open = () => {
      close();
      const counts = {};
      inventory.forEach((i) => { const v = normalizeString(get(i)); if (v && v !== "-") counts[v] = (counts[v] || 0) + 1; });
      const vals = Object.keys(counts).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      pop = document.createElement("div"); pop.className = "sug-pop"; pop.setAttribute("role", "listbox");
      pop.innerHTML = vals.length
        ? vals.map((v, k) => `<button type="button" role="option" data-k="${k}"><span>${escapeHTML(v)}</span><small>${counts[v]} item${counts[v] > 1 ? "s" : ""}</small></button>`).join("")
        : `<div class="sug-empty">No ${word} is saved in any product yet.</div>`;
      pop.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-k]"); if (!b) return;
        inp.value = vals[Number(b.dataset.k)];
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        close(); inp.focus();
      });
      box.appendChild(pop);
    };
    btn.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); pop ? close() : open(); });
    document.addEventListener("click", (e) => { if (pop && !box.contains(e.target)) close(); });
    inp.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  });
}
try { setupExistingValuePickers(); } catch (e) { console.warn("pickers", e); }
