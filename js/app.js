import { detectDrinks, preloadModel } from "./detect.js";
import { eraseDrink } from "./inpaint.js";

const STORAGE_KEY = "drinks-wheel-v1";
const COLOURS = ["#9c2f3b", "#c47b3a", "#2c6e62", "#2f5577", "#6d4c7d", "#b5523a", "#3e6846", "#8a3e55", "#3d6d86", "#8d5a32", "#5a4d78", "#3c6e6a"];

const state = {
  screen: "setup",
  players: ["Raul", "Jacob", "Aayush", "Jujhar"],
  turn: 0,
  drinks: [],
  layout: null,
  log: [],
  pendingId: null,
  photo: null,
  original: null,
  status: "",
  error: "",
  selectedId: null,
  undo: null,
  spinning: false,
  resetArmed: false,
  newArmed: false,
};

let nextId = 1;
let loadToken = 0;
let audioCtx = null;
let saveTimer = 0;

const app = document.querySelector("#app");
preloadModel();
boot();

async function boot() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) await restore(JSON.parse(raw));
  } catch {
    state.screen = "setup";
  }
  render();
}

function render() {
  app.innerHTML = "";
  if (state.screen === "setup") renderSetup();
  else if (state.screen === "detecting") renderDetecting();
  else if (state.screen === "review") renderReview();
  else if (state.screen === "wheel") renderWheel();
  else if (state.screen === "result") renderResult();
  else if (state.screen === "done") renderDone();
}

function renderSetup() {
  const root = el("div", "stack");
  root.append(card(`
    <h2>Who's playing?</h2>
    <p class="lede">Turns go down this list, then back to the top.</p>
    <div id="players"></div>
    <div class="player-row">
      <input id="new-name" type="text" maxlength="24" placeholder="Add a player" autocomplete="off" />
      <button type="button" class="btn btn-ghost" id="add-player">Add</button>
    </div>
  `));
  const photoCard = card(`
    <h2>The table</h2>
    <p class="lede">Take a photo or choose one. The page numbers the glasses on your phone.</p>
    <div class="btn-row">
      <label class="btn btn-primary" for="take-photo">Take a photo</label>
      <label class="btn btn-ghost" for="choose-photo">Choose a photo</label>
    </div>
    <input id="take-photo" class="file" type="file" accept="image/*" capture="environment" />
    <input id="choose-photo" class="file" type="file" accept="image/*" />
    <button type="button" class="btn btn-ghost" id="example" style="width:100%">Try the example photo</button>
    <p id="error" class="error" hidden></p>
  `);
  root.append(photoCard);
  app.append(root);
  paintPlayers();
  document.querySelector("#add-player").addEventListener("click", addPlayer);
  document.querySelector("#new-name").addEventListener("keydown", (event) => {
    if (event.key === "Enter") addPlayer();
  });
  document.querySelector("#take-photo").addEventListener("change", (event) => useFile(event.target.files[0]));
  document.querySelector("#choose-photo").addEventListener("change", (event) => useFile(event.target.files[0]));
  document.querySelector("#example").addEventListener("click", useExample);
  showError(state.error);
}

function paintPlayers() {
  const box = document.querySelector("#players");
  if (!box) return;
  box.innerHTML = "";
  state.players.forEach((name, index) => {
    const row = el("div", "player-row");
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 24;
    input.value = name;
    input.setAttribute("aria-label", `Player ${index + 1}`);
    input.addEventListener("input", () => {
      state.players[index] = input.value;
      scheduleSave();
    });
    const up = smallButton("Up", "Move up", () => movePlayer(index, -1));
    const down = smallButton("Down", "Move down", () => movePlayer(index, 1));
    const remove = smallButton("Remove", `Remove ${name || "player"}`, () => {
      state.players.splice(index, 1);
      scheduleSave();
      paintPlayers();
    });
    up.disabled = index === 0;
    down.disabled = index === state.players.length - 1;
    row.append(input, up, down, remove);
    box.append(row);
  });
}

function addPlayer() {
  const input = document.querySelector("#new-name");
  const name = input.value.trim();
  if (!name) return;
  if (state.players.length >= 12) {
    state.error = "That's enough names for one table.";
    showError(state.error);
    return;
  }
  state.players.push(name);
  input.value = "";
  state.error = "";
  scheduleSave();
  paintPlayers();
  showError("");
}

function movePlayer(index, delta) {
  const next = index + delta;
  if (next < 0 || next >= state.players.length) return;
  const [row] = state.players.splice(index, 1);
  state.players.splice(next, 0, row);
  scheduleSave();
  paintPlayers();
}

function renderDetecting() {
  const root = el("div", "stack");
  root.append(card(`
    <h2>Finding the drinks…</h2>
    <div class="spinner" aria-hidden="true"></div>
    <p class="hint center" id="status-line"></p>
  `));
  app.append(root);
  const line = document.querySelector("#status-line");
  if (line) line.textContent = state.status || "Looking at the photo…";
}

function renderReview() {
  const root = el("div", "stack");
  const count = state.drinks.length;
  root.append(card(`
    <h2>Check the numbers</h2>
    <p class="lede">${count ? `We marked ${count} ${count === 1 ? "drink" : "drinks"}.` : "No drinks marked yet."} Tap an empty spot to add one, tap a number to remove it, and drag a number to move it.</p>
    <p class="hint">Any numbers already printed on the photo are just part of the picture. The wheel uses the red markers with a white rim.</p>
  `));
  root.append(stageBlock(false));
  root.append(card(`
    <div class="btn-row compact">
      <button type="button" class="btn btn-ghost" id="smaller">Smaller</button>
      <button type="button" class="btn btn-ghost" id="larger">Larger</button>
      <button type="button" class="btn btn-ghost" id="undo" ${state.undo ? "" : "disabled"}>Undo</button>
    </div>
    <p class="hint" id="size-hint"></p>
    <button type="button" class="btn btn-primary" id="start" style="width:100%">Start game</button>
    <button type="button" class="btn btn-ghost" id="back" style="width:100%">Choose a different photo</button>
    <p id="error" class="error" hidden></p>
  `));
  app.append(root);
  mountPhoto(false);
  document.querySelector("#smaller").addEventListener("click", () => resizeSelected(0.88));
  document.querySelector("#larger").addEventListener("click", () => resizeSelected(1.12));
  document.querySelector("#undo").addEventListener("click", undoEdit);
  document.querySelector("#start").addEventListener("click", startGame);
  document.querySelector("#back").addEventListener("click", newTable);
  updateSizeHint();
  showError(state.error);
}

function renderWheel() {
  const left = activeDrinks();
  const root = el("div", "stack");
  root.append(card(`
    <div class="turn-row" id="pills"></div>
    <p class="whose" id="whose"></p>
    <div class="wheel-wrap"><canvas id="wheel" aria-label="Drink wheel"></canvas></div>
    <button type="button" class="btn btn-primary" id="spin" style="width:100%">Spin the wheel</button>
  `));
  root.append(photoAndLists(false));
  root.append(gameButtons());
  app.append(root);
  paintPills();
  const whose = document.querySelector("#whose");
  whose.textContent = left.length ? `${currentName()}'s turn` : "All drinks done";
  const canvas = document.querySelector("#wheel");
  const numbers = left.map((d) => d.n);
  requestAnimationFrame(() => drawWheel(canvas, numbers, 0));
  canvas.addEventListener("click", () => spin(canvas, numbers));
  document.querySelector("#spin").addEventListener("click", () => spin(canvas, numbers));
  mountPhoto(true);
  bindGameButtons();
}

function renderResult() {
  const drink = state.drinks.find((d) => d.id === state.pendingId);
  const root = el("div", "stack");
  if (!drink) {
    state.screen = "wheel";
    renderWheel();
    return;
  }
  root.append(card(`
    <p class="announce" id="announce">${esc(currentName())}, drink number ${drink.n}!</p>
  `));
  root.append(stageBlock(true));
  root.append(card(`
    <p class="whose">Has drink ${drink.n} been drunk?</p>
    <div class="btn-row">
      <button type="button" class="btn btn-danger" id="yes">Yes, remove ${drink.n}</button>
      <button type="button" class="btn btn-ghost" id="no">No, keep it on the wheel</button>
    </div>
    <p class="hint center" id="clearing" hidden>Clearing the glass…</p>
  `));
  root.append(listsCard());
  root.append(gameButtons());
  app.append(root);
  mountPhoto(true, drink);
  document.querySelector("#yes").addEventListener("click", () => answer(true));
  document.querySelector("#no").addEventListener("click", () => answer(false));
  bindGameButtons();
}

function renderDone() {
  const root = el("div", "stack");
  root.append(card(`
    <h2>All drinks done</h2>
    <p class="lede">The table's clear. Reset to play the same photo again, or start with a new one.</p>
  `));
  root.append(stageBlock(true));
  root.append(listsCard());
  root.append(gameButtons());
  app.append(root);
  mountPhoto(true);
  bindGameButtons();
}

function photoAndLists() {
  const block = el("div", "stack");
  block.append(stageBlock(true));
  block.append(listsCard());
  return block;
}

function stageBlock() {
  return card(`<div class="stage" id="stage"><canvas id="photo"></canvas><div class="overlay" id="overlay"></div></div>`);
}

function listsCard() {
  const left = activeDrinks().map((d) => d.n);
  const node = card(`
    <h2>Still on the wheel</h2>
    <p class="numbers" id="remaining"></p>
    <h2 style="margin-top:14px">What's been picked</h2>
    <div class="log" id="log"></div>
  `);
  queueMicrotask(() => {
    const remaining = document.querySelector("#remaining");
    const log = document.querySelector("#log");
    if (remaining) remaining.textContent = left.length ? left.join(", ") : "None left.";
    if (log) {
      if (!state.log.length) log.innerHTML = `<p>Nothing picked yet.</p>`;
      else log.innerHTML = state.log.map((row) => `<p>${esc(row.text)}</p>`).join("");
    }
  });
  return node;
}

function gameButtons() {
  const node = card(`
    <div class="btn-row">
      <button type="button" class="btn btn-ghost" id="reset">${state.resetArmed ? "Tap again to reset" : "Reset game"}</button>
      <button type="button" class="btn btn-ghost" id="new-table">${state.newArmed ? "Tap again for a new table" : "New table"}</button>
    </div>
  `);
  return node;
}

function bindGameButtons() {
  document.querySelector("#reset").addEventListener("click", () => {
    if (!state.resetArmed) {
      state.resetArmed = true;
      state.newArmed = false;
      render();
      clearTimeout(bindGameButtons._timer);
      bindGameButtons._timer = setTimeout(() => {
        state.resetArmed = false;
        if (document.querySelector("#reset")) render();
      }, 2800);
      return;
    }
    resetGame();
  });
  document.querySelector("#new-table").addEventListener("click", () => {
    if (!state.newArmed) {
      state.newArmed = true;
      state.resetArmed = false;
      render();
      clearTimeout(bindGameButtons._newTimer);
      bindGameButtons._newTimer = setTimeout(() => {
        state.newArmed = false;
        if (document.querySelector("#new-table")) render();
      }, 2800);
      return;
    }
    newTable();
  });
}

function mountPhoto(locked, highlight) {
  const canvas = document.querySelector("#photo");
  const overlay = document.querySelector("#overlay");
  const stage = document.querySelector("#stage");
  if (!canvas || !state.photo) return;
  canvas.width = state.photo.width;
  canvas.height = state.photo.height;
  canvas.getContext("2d").drawImage(state.photo, 0, 0);
  overlay.innerHTML = "";
  for (const drink of state.drinks) {
    if (drink.removed) continue;
    if (!locked) {
      const outline = document.createElement("button");
      outline.type = "button";
      outline.className = "ellipse" + (drink.id === state.selectedId ? " selected" : "");
      outline.setAttribute("aria-label", `Outline of drink ${drink.n}`);
      placeEllipse(outline, drink);
      outline.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        event.preventDefault();
        state.selectedId = drink.id;
        updateSizeHint();
        overlay.querySelectorAll(".ellipse").forEach((node) => node.classList.remove("selected"));
        outline.classList.add("selected");
      });
      overlay.append(outline);
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "marker";
      marker.textContent = String(drink.n);
      marker.setAttribute("aria-label", `Drink ${drink.n}. Drag to move, tap to remove.`);
      placePoint(marker, drink);
      marker.addEventListener("pointerdown", (event) => startDrag(event, drink, marker, stage));
      overlay.append(marker);
    } else {
      const marker = document.createElement("div");
      marker.className = "marker";
      marker.textContent = String(drink.n);
      placePoint(marker, drink);
      overlay.append(marker);
    }
  }
  if (highlight) {
    const ring = document.createElement("div");
    ring.className = "ring";
    placeEllipse(ring, highlight);
    overlay.append(ring);
  }
  if (!locked) {
    stage.addEventListener("pointerdown", (event) => {
      if (event.target !== overlay && event.target !== canvas) return;
      const point = pointInStage(event, stage);
      if (activeDrinks().some((drink) => inDrink(point.x, point.y, drink))) return;
      addDrink(point.x, point.y);
    });
  }
}

function startDrag(event, drink, marker, stage) {
  event.stopPropagation();
  event.preventDefault();
  remember();
  marker.setPointerCapture(event.pointerId);
  const origin = { x: event.clientX, y: event.clientY, cx: drink.cx, cy: drink.cy };
  let moved = false;
  state.selectedId = drink.id;
  const move = (ev) => {
    const rect = stage.getBoundingClientRect();
    const dx = (ev.clientX - origin.x) / rect.width;
    const dy = (ev.clientY - origin.y) / rect.height;
    if (Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) > 8) moved = true;
    drink.cx = clamp(origin.cx + dx, 0.02, 0.98);
    drink.cy = clamp(origin.cy + dy, 0.02, 0.98);
    placePoint(marker, drink);
    const outline = marker.previousSibling;
    if (outline && outline.classList.contains("ellipse")) placeEllipse(outline, drink);
  };
  const up = () => {
    marker.removeEventListener("pointermove", move);
    marker.removeEventListener("pointerup", up);
    marker.removeEventListener("pointercancel", up);
    if (!moved) {
      state.drinks = state.drinks.filter((item) => item.id !== drink.id);
      if (state.selectedId === drink.id) state.selectedId = null;
      renumber();
      scheduleSave();
      render();
      return;
    }
    renumber();
    scheduleSave();
    render();
  };
  marker.addEventListener("pointermove", move);
  marker.addEventListener("pointerup", up);
  marker.addEventListener("pointercancel", up);
}

function addDrink(nx, ny) {
  remember();
  const radii = activeDrinks();
  const rx = radii.length ? median(radii.map((d) => d.rx)) : 0.045;
  const ry = radii.length ? median(radii.map((d) => d.ry)) : rx * (state.photo.width / state.photo.height);
  const drink = {
    id: nextId++,
    n: 0,
    cx: clamp(nx, 0.03, 0.97),
    cy: clamp(ny, 0.03, 0.97),
    rx: clamp(rx, 0.02, 0.18),
    ry: clamp(ry, 0.015, 0.16),
    removed: false,
  };
  state.drinks.push(drink);
  state.selectedId = drink.id;
  renumber();
  state.error = "";
  scheduleSave();
  render();
}

function resizeSelected(factor) {
  const drink = state.drinks.find((d) => d.id === state.selectedId && !d.removed);
  if (!drink) {
    state.error = "Tap a glass outline, or add one, then change the size.";
    showError(state.error);
    return;
  }
  remember();
  drink.rx = clamp(drink.rx * factor, 0.015, 0.2);
  drink.ry = clamp(drink.ry * factor, 0.012, 0.2);
  state.error = "";
  scheduleSave();
  render();
}

function updateSizeHint() {
  const hint = document.querySelector("#size-hint");
  if (!hint) return;
  const drink = state.drinks.find((d) => d.id === state.selectedId);
  hint.textContent = drink
    ? `Smaller and larger change drink ${drink.n}.`
    : "Tap a glass outline to resize it.";
}

function startGame() {
  const names = state.players.map((name) => name.trim()).filter(Boolean);
  if (!names.length) {
    state.error = "Add at least one player.";
    showError(state.error);
    return;
  }
  if (!activeDrinks().length) {
    state.error = "Mark at least one drink before you start. Tap the photo where a glass is sitting.";
    showError(state.error);
    return;
  }
  state.players = names;
  state.turn = 0;
  state.log = [];
  state.pendingId = null;
  state.layout = state.drinks.map((drink) => ({ ...drink, removed: false }));
  state.original = cloneCanvas(state.photo);
  state.screen = "wheel";
  state.error = "";
  state.undo = null;
  saveNow();
  render();
}

function resetGame() {
  if (!state.original || !state.layout) {
    newTable();
    return;
  }
  state.photo = cloneCanvas(state.original);
  state.drinks = state.layout.map((drink) => ({ ...drink, removed: false }));
  state.turn = 0;
  state.log = [];
  state.pendingId = null;
  state.screen = "wheel";
  state.resetArmed = false;
  state.spinning = false;
  saveNow();
  render();
}

function newTable() {
  state.screen = "setup";
  state.photo = null;
  state.original = null;
  state.drinks = [];
  state.layout = null;
  state.log = [];
  state.pendingId = null;
  state.turn = 0;
  state.undo = null;
  state.error = "";
  state.newArmed = false;
  state.resetArmed = false;
  saveNow();
  render();
}

async function useFile(file) {
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    state.error = "Choose a picture of the table.";
    showError(state.error);
    return;
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    await beginPhoto(img);
  } catch {
    state.error = "Couldn't read that picture. Try another.";
    state.screen = "setup";
    render();
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function useExample() {
  state.error = "";
  state.screen = "detecting";
  state.status = "Loading the example…";
  render();
  try {
    const img = await loadImage("assets/numbered_drinks.jpg");
    await beginPhoto(img, loadToken);
  } catch {
    state.error = "Couldn't load the example photo.";
    state.screen = "setup";
    render();
  }
}

async function beginPhoto(img, token = ++loadToken) {
  loadToken = token;
  state.photo = canvasFromImage(img, 1400);
  state.original = null;
  state.layout = null;
  state.drinks = [];
  state.log = [];
  state.pendingId = null;
  state.screen = "detecting";
  state.status = "Looking for glasses…";
  render();
  try {
    const found = await detectDrinks(state.photo, (text) => {
      state.status = text;
      const line = document.querySelector("#status-line");
      if (line) line.textContent = text;
    });
    if (token !== loadToken) return;
    const w = state.photo.width;
    const h = state.photo.height;
    state.drinks = found.map((drink) => ({
      id: nextId++,
      n: 0,
      cx: drink.cx / w,
      cy: drink.cy / h,
      rx: drink.rx / w,
      ry: drink.ry / h,
      removed: false,
    }));
    renumber();
    state.selectedId = null;
    state.undo = null;
    state.screen = "review";
    state.error = found.length
      ? ""
      : "We couldn't see any glasses. Tap the photo wherever a drink is sitting.";
    saveNow();
    render();
  } catch {
    if (token !== loadToken) return;
    state.error = "Something went wrong while looking for drinks. You can still tap the photo to mark them.";
    state.screen = "review";
    render();
  }
}

async function spin(canvas, numbers) {
  if (state.spinning || state.screen !== "wheel") return;
  const left = activeDrinks();
  if (!left.length) return;
  state.spinning = true;
  const button = document.querySelector("#spin");
  if (button) {
    button.disabled = true;
    button.textContent = "Spinning…";
  }
  ensureAudio();
  const n = left.length;
  const pick = Math.floor(Math.random() * n);
  const seg = (Math.PI * 2) / n;
  const jitter = n === 1 ? 0 : (Math.random() - 0.5) * seg * 0.55;
  const center = n === 1 ? 0 : pick * seg + seg / 2 + jitter;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const turns = reduce ? 1 : 5 + Math.floor(Math.random() * 3);
  const duration = reduce ? 450 : 4800;
  const start = performance.now();
  let angle0 = 0;
  const delta = normaliseAngle(-Math.PI / 2 - center - angle0);
  const total = delta + turns * Math.PI * 2;
  let lastIndex = 0;
  const frame = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - (1 - t) ** 4;
    const angle = angle0 + total * eased;
    drawWheel(canvas, numbers, angle);
    const idx = segmentIndex(angle, n);
    if (idx !== lastIndex) {
      tick();
      lastIndex = idx;
    }
    if (t < 1) {
      requestAnimationFrame(frame);
      return;
    }
    const landed = left[segmentIndex(angle, n)];
    state.pendingId = landed.id;
    state.spinning = false;
    state.screen = "result";
    saveNow();
    render();
  };
  requestAnimationFrame(frame);
}

async function answer(remove) {
  const drink = state.drinks.find((d) => d.id === state.pendingId);
  if (!drink || state.screen !== "result") return;
  const yes = document.querySelector("#yes");
  const no = document.querySelector("#no");
  if (yes) yes.disabled = true;
  if (no) no.disabled = true;
  const name = currentName();
  if (remove) {
    const note = document.querySelector("#clearing");
    if (note) note.hidden = false;
    try {
      const ctx = state.photo.getContext("2d", { willReadFrequently: true });
      const image = ctx.getImageData(0, 0, state.photo.width, state.photo.height);
      const others = state.drinks.filter((item) => !item.removed && item.id !== drink.id).map(toPixels);
      await eraseDrink(image, toPixels(drink), others);
      ctx.putImageData(image, 0, 0);
    } catch {
      state.error = "We took it off the wheel, but couldn't retouch the photo.";
    }
    drink.removed = true;
    state.log.unshift({ text: `${name} picked ${drink.n} and it was drunk.` });
  } else {
    state.log.unshift({ text: `${name} picked ${drink.n} and left it on the wheel.` });
  }
  state.turn = (state.turn + 1) % state.players.length;
  state.pendingId = null;
  state.screen = activeDrinks().length ? "wheel" : "done";
  saveNow();
  render();
}

function drawWheel(canvas, numbers, angle) {
  if (!canvas) return;
  const css = canvas.clientWidth || 320;
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  const size = Math.max(2, Math.round(css * dpr));
  if (canvas.width !== size) {
    canvas.width = size;
    canvas.height = size;
  }
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  const radius = size / 2 - 16 * dpr;
  const n = numbers.length;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  if (n === 0) {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fillStyle = "#3a2a22";
    ctx.fill();
  } else if (n === 1) {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fillStyle = COLOURS[numbers[0] % COLOURS.length];
    ctx.fill();
    ctx.fillStyle = "#fffaf3";
    ctx.font = `700 ${Math.round(radius * 0.28)}px Outfit, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(numbers[0]), 0, 0);
  } else {
    const seg = (Math.PI * 2) / n;
    const fontPx = Math.max(11 * dpr, Math.min(22 * dpr, radius / Math.max(n, 8) * 1.7));
    for (let i = 0; i < n; i++) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, radius, i * seg, (i + 1) * seg);
      ctx.closePath();
      ctx.fillStyle = COLOURS[numbers[i] % COLOURS.length];
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.35)";
      ctx.lineWidth = Math.max(1, dpr);
      ctx.stroke();
      ctx.save();
      ctx.rotate(i * seg + seg / 2);
      ctx.fillStyle = "#fffaf3";
      ctx.font = `700 ${fontPx}px Outfit, sans-serif`;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(String(numbers[i]), radius - 10 * dpr, 0);
      ctx.restore();
    }
  }
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.strokeStyle = "#e2a23a";
  ctx.lineWidth = 4 * dpr;
  ctx.stroke();
  if (n !== 1) {
    ctx.beginPath();
    ctx.arc(0, 0, 16 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = "#1a120e";
    ctx.fill();
    ctx.strokeStyle = "#e2a23a";
    ctx.lineWidth = 3 * dpr;
    ctx.stroke();
  }
  ctx.restore();
  const tip = cy - radius + 8 * dpr;
  ctx.beginPath();
  ctx.moveTo(cx, tip);
  ctx.lineTo(cx - 12 * dpr, Math.max(2, tip - 20 * dpr));
  ctx.lineTo(cx + 12 * dpr, Math.max(2, tip - 20 * dpr));
  ctx.closePath();
  ctx.fillStyle = "#f2c14e";
  ctx.fill();
  ctx.strokeStyle = "#1a120e";
  ctx.lineWidth = 1.5 * dpr;
  ctx.stroke();
}

function segmentIndex(angle, n) {
  if (n <= 1) return 0;
  const seg = (Math.PI * 2) / n;
  let local = -Math.PI / 2 - angle;
  local = ((local % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  return Math.min(n - 1, Math.floor(local / seg + 1e-9));
}

function normaliseAngle(angle) {
  const tau = Math.PI * 2;
  return ((angle % tau) + tau) % tau;
}

function paintPills() {
  const row = document.querySelector("#pills");
  if (!row) return;
  state.players.forEach((name, index) => {
    const pill = el("span", "pill" + (index === state.turn ? " on" : ""));
    pill.textContent = name;
    row.append(pill);
  });
}

function renumber() {
  const items = state.drinks.filter((d) => !d.removed).sort((a, b) => a.cy - b.cy || a.cx - b.cx);
  const rows = [];
  for (const drink of items) {
    const row = rows.find((entry) => Math.abs(entry.cy - drink.cy) < 0.04);
    if (!row) rows.push({ cy: drink.cy, items: [drink] });
    else {
      row.items.push(drink);
      row.cy = row.items.reduce((sum, item) => sum + item.cy, 0) / row.items.length;
    }
  }
  rows.sort((a, b) => a.cy - b.cy);
  let n = 1;
  for (const row of rows) {
    row.items.sort((a, b) => a.cx - b.cx);
    for (const drink of row.items) drink.n = n++;
  }
}

function activeDrinks() {
  return state.drinks.filter((d) => !d.removed).sort((a, b) => a.n - b.n);
}

function currentName() {
  return state.players[state.turn] || "Someone";
}

function toPixels(drink) {
  return {
    cx: drink.cx * state.photo.width,
    cy: drink.cy * state.photo.height,
    rx: drink.rx * state.photo.width,
    ry: drink.ry * state.photo.height,
  };
}

function inDrink(nx, ny, drink) {
  const dx = (nx - drink.cx) / drink.rx;
  const dy = (ny - drink.cy) / drink.ry;
  return dx * dx + dy * dy <= 1;
}

function placePoint(node, drink) {
  node.style.left = `${drink.cx * 100}%`;
  node.style.top = `${drink.cy * 100}%`;
}

function placeEllipse(node, drink) {
  node.style.left = `${drink.cx * 100}%`;
  node.style.top = `${drink.cy * 100}%`;
  node.style.width = `${drink.rx * 2 * 100}%`;
  node.style.height = `${drink.ry * 2 * 100}%`;
}

function pointInStage(event, stage) {
  const rect = stage.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) / rect.width,
    y: (event.clientY - rect.top) / rect.height,
  };
}

function remember() {
  state.undo = JSON.stringify(state.drinks);
}

function undoEdit() {
  if (!state.undo) return;
  state.drinks = JSON.parse(state.undo);
  state.undo = null;
  nextId = state.drinks.reduce((max, drink) => Math.max(max, drink.id), 0) + 1;
  scheduleSave();
  render();
}

function canvasFromImage(img, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function cloneCanvas(source) {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  canvas.getContext("2d", { willReadFrequently: true }).drawImage(source, 0, 0);
  return canvas;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image"));
    img.src = src;
  });
}

function ensureAudio() {
  if (!audioCtx) audioCtx = new AudioContext();
  if (audioCtx.state === "suspended") audioCtx.resume();
}

function tick() {
  if (!audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = "square";
  osc.frequency.value = 720;
  gain.gain.setValueAtTime(0.035, audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.03);
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.start();
  osc.stop(audioCtx.currentTime + 0.035);
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 180);
}

function saveNow() {
  try {
    const payload = {
      v: 1,
      screen: state.screen === "detecting" ? "setup" : state.screen,
      players: state.players,
      turn: state.turn,
      drinks: state.drinks,
      layout: state.layout,
      log: state.log,
      pendingId: state.pendingId,
      nextId,
      photo: state.photo ? state.photo.toDataURL("image/jpeg", 0.82) : null,
      original: state.original ? state.original.toDataURL("image/jpeg", 0.82) : null,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    state.error = "This browser couldn't store the round. It will keep going until you refresh.";
  }
}

async function restore(data) {
  if (!data || data.v !== 1) return;
  state.players = Array.isArray(data.players) && data.players.length ? data.players : state.players;
  state.turn = data.turn || 0;
  state.drinks = Array.isArray(data.drinks) ? data.drinks : [];
  state.layout = data.layout || null;
  state.log = Array.isArray(data.log) ? data.log : [];
  state.pendingId = data.pendingId || null;
  nextId = data.nextId || state.drinks.reduce((max, drink) => Math.max(max, drink.id), 0) + 1;
  if (data.photo) state.photo = canvasFromImage(await loadImage(data.photo), 2000);
  if (data.original) state.original = canvasFromImage(await loadImage(data.original), 2000);
  const screen = data.screen || "setup";
  if (["review", "wheel", "result", "done"].includes(screen) && state.photo) {
    state.screen = screen;
    if (screen === "result" && !state.drinks.some((d) => d.id === state.pendingId && !d.removed)) {
      state.screen = "wheel";
      state.pendingId = null;
    }
    if ((screen === "wheel" || screen === "done" || screen === "result") && !state.original) {
      state.original = cloneCanvas(state.photo);
    }
  } else {
    state.screen = "setup";
  }
}

function showError(message) {
  const node = document.querySelector("#error");
  if (!node) return;
  node.hidden = !message;
  node.textContent = message || "";
}

function card(html) {
  const node = el("section", "card");
  node.innerHTML = html;
  return node;
}

function el(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function smallButton(label, aria, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-btn";
  button.textContent = label;
  button.setAttribute("aria-label", aria);
  button.addEventListener("click", onClick);
  return button;
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

window.addEventListener("resize", () => {
  if (state.screen === "wheel" && !state.spinning) {
    const canvas = document.querySelector("#wheel");
    if (canvas) drawWheel(canvas, activeDrinks().map((d) => d.n), 0);
  }
});
