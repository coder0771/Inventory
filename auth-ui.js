/* Sign-in screens: the moving background, the story on the left, sign-in method tabs, show/hide
   password, Caps Lock warning, live previews while typing, a join-code suggestion and button ripples.
   Works only on the screens' own elements; the sign-in logic stays in app.js. */
(function () {
  const $ = (id) => document.getElementById(id);
  const boxes = [...document.querySelectorAll(".auth-box")];
  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const FINE = matchMedia("(pointer: fine)").matches;
  const STEP = { loginPage: 1, rolePage: 2, adminChoicePage: 3, employeePage: 3, devLoginPage: 3, createCompanyPage: 4, companyLoginPage: 4, adminPasswordPage: 4 };

  // step dots at the top of each card
  boxes.forEach((b) => {
    if (!STEP[b.id]) return;
    const d = document.createElement("div"); d.className = "auth-steps"; d.setAttribute("aria-hidden", "true");
    d.innerHTML = "<i></i><i></i><i></i><i></i>";
    [...d.children].forEach((i, k) => i.classList.toggle("on", k < STEP[b.id]));
    b.prepend(d);
  });

  // body.auth-on while any sign-in screen is open
  let open = null;
  function sync() {
    const vis = boxes.find((b) => !b.classList.contains("hidden"));
    document.body.classList.toggle("auth-on", !!vis);
    if (vis && vis !== open && FINE) {
      // put the cursor in the first empty box (not on phones: it would pop the keyboard)
      const inp = [...vis.querySelectorAll("input")].find((i) => i.offsetParent && !i.value);
      if (inp) setTimeout(() => inp.focus({ preventScroll: true }), 120);
    }
    if (vis !== open && vis) { vis.style.animation = "none"; void vis.offsetWidth; vis.style.animation = ""; }
    open = vis || null;
    if (vis && vis.id === "loginPage") moveKnob();
  }
  new MutationObserver(sync).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] });
  sync();

  // the background follows the pointer a little
  if (FINE && !REDUCED) addEventListener("pointermove", (e) => {
    if (!document.body.classList.contains("auth-on")) return;
    const x = e.clientX / innerWidth - .5, y = e.clientY / innerHeight - .5;
    $("authStage").style.transform = `translate(${x * -30}px, ${y * -30}px)`;
  }, { passive: true });

  // sign-in method tabs: Google / Email / Mobile
  const tabs = [...document.querySelectorAll(".auth-tabs [data-tab]")], knob = document.querySelector(".auth-knob");
  function moveKnob() { const i = tabs.findIndex((t) => t.getAttribute("aria-selected") === "true"); if (knob && i >= 0) knob.style.transform = `translateX(${i * 100}%)`; }
  function pickTab(name, focus) {
    tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === name)));
    document.querySelectorAll(".auth-panel").forEach((p) => p.classList.toggle("hidden", p.dataset.panel !== name));
    moveKnob();
    try { localStorage.setItem("pi_login_tab", name); } catch (e) {}
    if (focus && FINE) { const inp = document.querySelector(`.auth-panel[data-panel="${name}"] input`); if (inp) inp.focus(); }
  }
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => pickTab(t.dataset.tab, true));
    t.addEventListener("keydown", (e) => { const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0; if (!d) return; const n = tabs[(i + d + tabs.length) % tabs.length]; pickTab(n.dataset.tab); n.focus(); });
  });
  let lastTab = "google"; try { lastTab = localStorage.getItem("pi_login_tab") || "google"; } catch (e) {}
  pickTab(tabs.some((t) => t.dataset.tab === lastTab) ? lastTab : "google");
  // the OTP box opens inside the Mobile tab
  const otpBox = $("otpBox");
  if (otpBox) new MutationObserver(() => { if (!otpBox.classList.contains("hidden")) { pickTab("phone"); setTimeout(() => $("otp") && $("otp").focus(), 50); } }).observe(otpBox, { attributes: true, attributeFilter: ["class"] });

  // show / hide password + Caps Lock warning
  const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><path d="m2 2 20 20"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/></svg>';
  document.querySelectorAll(".auth-box input[type=password]").forEach((inp) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "eye"; b.innerHTML = EYE; b.setAttribute("aria-label", "Show password"); b.title = "Show password";
    b.addEventListener("click", () => {
      const show = inp.type === "password"; inp.type = show ? "text" : "password";
      b.innerHTML = show ? EYE_OFF : EYE; b.title = show ? "Hide password" : "Show password"; b.setAttribute("aria-label", b.title);
      inp.focus();
    });
    inp.after(b);
    const caps = inp.closest(".auth-box").querySelector(".caps");
    if (caps) ["keydown", "keyup"].forEach((ev) => inp.addEventListener(ev, (e) => { if (e.getModifierState) caps.classList.toggle("hidden", !e.getModifierState("CapsLock")); }));
  });

  // a tick when the email looks right
  const email = $("email");
  if (email) email.addEventListener("input", () => email.closest(".afld").classList.toggle("ok", /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.value.trim())));

  // create company: live preview, password strength, join-code suggestion
  const initials = (s) => s.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  const pop = (el) => { el.classList.add("pop"); setTimeout(() => el.classList.remove("pop"), 260); };
  const cName = $("companyName"), cPass = $("adminPassword"), cCode = $("joinCode");
  function coPreview() {
    const ava = $("coAva"), n = cName.value.trim();
    if (ava.textContent !== initials(n)) { ava.textContent = initials(n); pop(ava); }
    $("coName").textContent = n || "Your company";
    $("coCode").textContent = cCode.value.trim() ? "Join code: " + cCode.value.trim() : "";
  }
  if (cName) { cName.addEventListener("input", coPreview); cCode.addEventListener("input", coPreview); }
  if (cPass) cPass.addEventListener("input", () => {
    const v = cPass.value; let sc = 0;
    if (v.length >= 6) sc++; if (v.length >= 10) sc++; if (/[A-Z]/.test(v) && /[a-z]/.test(v)) sc++; if (/\d/.test(v)) sc++; if (/[^A-Za-z0-9]/.test(v)) sc++;
    const lvl = !v ? 0 : sc <= 1 ? 1 : sc <= 3 ? 2 : 3;
    const bar = document.querySelector("#createCompanyPage .meter i");
    bar.style.width = [0, 34, 67, 100][lvl] + "%";
    bar.style.background = ["", "#FF5D73", "#FF9F1C", "#22C3A6"][lvl];
    $("pwTxt").textContent = ["", "Weak password", "OK password", "Strong password"][lvl];
  });
  const sug = $("suggestCode");
  if (sug) sug.addEventListener("click", () => {
    const base = (cName.value.trim().split(/\s+/).map((w) => w[0] || "").join("") || "shop").toLowerCase().replace(/[^a-z]/g, "").slice(0, 4) || "shop";
    cCode.value = base + (100 + Math.floor(Math.random() * 900));
    cCode.dispatchEvent(new Event("input")); pop(sug);
  });

  // employee join: say hello with their initial
  const eName = $("employeeName"), eCo = $("employeeCompanyName");
  function empPreview() {
    const n = eName.value.trim(), ava = $("empAva");
    if (ava.textContent !== initials(n)) { ava.textContent = initials(n); pop(ava); }
    $("empHello").textContent = n ? "Hello, " + n.split(/\s+/)[0] + "!" : "Hello!";
    $("empWhere").textContent = eCo.value.trim() ? "Joining " + eCo.value.trim() : "";
  }
  if (eName) { eName.addEventListener("input", empPreview); eCo.addEventListener("input", empPreview); }

  // choice cards lean towards the pointer
  document.querySelectorAll(".pick-card").forEach((c) => {
    if (!FINE || REDUCED) return;
    c.addEventListener("pointermove", (e) => { const r = c.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height; c.style.transform = `perspective(700px) rotateY(${(x - .5) * 10}deg) rotateX(${(.5 - y) * 10}deg) translateY(-2px)`; c.style.setProperty("--mx", x * 100 + "%"); c.style.setProperty("--my", y * 100 + "%"); });
    c.addEventListener("pointerleave", () => (c.style.transform = ""));
  });

  // ripple where a button is pressed
  document.addEventListener("pointerdown", (e) => {
    const b = e.target.closest && e.target.closest(".auth-box .auth-btn, .auth-box .google-btn, .auth-box .pick-card");
    if (!b || REDUCED) return;
    const r = b.getBoundingClientRect(), s = Math.max(r.width, r.height), x = document.createElement("span");
    x.className = "rip"; x.style.width = x.style.height = s + "px"; x.style.left = e.clientX - r.left - s / 2 + "px"; x.style.top = e.clientY - r.top - s / 2 + "px";
    b.appendChild(x); setTimeout(() => x.remove(), 650);
  });

  // the left side: what happens in a business, one card after another
  const live = $("asLive");
  const NOTES = [["📦", "Stock In: 40 boxes", "From a PDF bill"], ["🍱", "Lunch break: Ravi", "Back in 1 hour"], ["📞", "New enquiry: Patil", "Follow-up on Monday"], ["⚠️", "Low stock: LED Bulb 9W", "8 left"], ["🧾", "Bill saved", "Stock lowered by itself"], ["✅", "Attendance In: Sita", "Inside the workplace"]];
  if (live) {
    let k = 0, cnt = 2;
    const cards = [0, 1, 2].map(() => { const n = document.createElement("div"); n.className = "n"; live.appendChild(n); return n; });
    function fill(n, i) { const v = NOTES[i % NOTES.length]; n.innerHTML = `<span>${v[0]}</span><b>${v[1]}</b><small>${v[2]}</small>`; }
    function lay() { cards.forEach((n, i) => { const pos = (i - k % 3 + 3) % 3; n.style.transform = `translateY(${pos * 76}px) scale(${1 - pos * .05})`; n.style.opacity = String(1 - pos * .3); n.style.zIndex = String(3 - pos); }); }
    cards.forEach((n, i) => fill(n, i)); lay();
    if (!REDUCED) setInterval(() => {
      if (!document.body.classList.contains("auth-on") || innerWidth < 1000) return;
      const top = cards[(k + 2) % 3]; k = (k + 2) % 3; fill(top, ++cnt); lay();
    }, 2600);
  }
})();
