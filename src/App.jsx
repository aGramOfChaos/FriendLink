import { useState, useEffect, useRef, useMemo } from "react";

const STORAGE_KEY = "friendlink_v1";

const CREATURE_TYPES = ["🐣", "🐱", "🐶", "🐸", "🦋", "🐲"];
const FRIEND_EMOJIS = ["😊", "🥰", "😎", "🤗", "🌟", "💫", "🌸", "🎀", "🦊", "🐻"];

const FREQUENCY_MS = {
  daily: 86400000,
  weekly: 604800000,
  biweekly: 1209600000,
  monthly: 2592000000,
};

const DECAY_PER_DAY = {
  daily: 20,
  weekly: 20 / 7,
  biweekly: 20 / 14,
  monthly: 20 / 30,
};

const CHECK_ACTIONS = [
  { key: "texted", label: "💬", title: "Texted", hp: 25, friendXP: 10, playerXP: 5 },
  { key: "called", label: "📞", title: "Called", hp: 40, friendXP: 20, playerXP: 10 },
  { key: "hungout", label: "🤝", title: "Hung Out", hp: 70, friendXP: 40, playerXP: 20 },
  { key: "planned", label: "📅", title: "Planned Hangout", hp: 15, friendXP: 8, playerXP: 4, freezeStreak: true },
];

const ACHIEVEMENTS_DEF = [
  { id: "first_sprout", emoji: "🌱", name: "First Sprout", desc: "Add your first friend" },
  { id: "first_touch", emoji: "💌", name: "First Touch", desc: "Log your first check-in" },
  { id: "social_butterfly", emoji: "🦋", name: "Social Butterfly", desc: "Check in with 3 friends in one day" },
  { id: "on_fire", emoji: "🔥", name: "On Fire", desc: "Reach a 7-period streak with any friend" },
  { id: "legendary_bond", emoji: "👑", name: "Legendary Bond", desc: "Reach Level 5 with any friend" },
  { id: "full_party", emoji: "🌈", name: "Full Party", desc: "5+ friends all above 70 HP at once" },
  { id: "dedicated", emoji: "🏆", name: "Dedicated", desc: "Log 50 total check-ins" },
  { id: "comeback", emoji: "💪", name: "Comeback", desc: "Restore a friend from critical to full HP" },
];

const DEFAULT_STATE = {
  friends: [],
  playerXP: 0,
  playerLevel: 1,
  achievements: [],
  totalCheckIns: 0,
  lastSavedAt: Date.now(),
  xpHistory: [],
};

// =========================
// V2: FRIEND MEANING LAYER
// =========================

function getFriendTitle(level) {
  if (level <= 1) return "Acquaintance";
  if (level === 2) return "Regular Contact";
  if (level === 3) return "Close Friend";
  if (level === 4) return "Strong Bond";
  return "Legendary Connection";
}

function getHpMoodLabel(hp) {
  if (hp <= 10) return "💔 Drifting Away";
  if (hp <= 40) return "😕 Needs Attention";
  if (hp <= 70) return "🙂 Stable";
  return "💖 Thriving";
}

function getLevelFromXP(xp) {
  if (xp >= 1500) return 5;
  if (xp >= 700) return 4;
  if (xp >= 300) return 3;
  if (xp >= 100) return 2;
  return 1;
}

function xpForLevel(level) {
  const thresholds = [0, 100, 300, 700, 1500];
  return thresholds[level - 1] ?? 0;
}

function xpProgressInLevel(xp) {
  const level = getLevelFromXP(xp);
  const current = xpForLevel(level);
  const next = level < 5 ? xpForLevel(level + 1) : 1500 + 500;
  const span = next - current;
  const progress = span > 0 ? ((xp - current) / span) * 100 : 100;
  return { level, progress: Math.min(100, Math.max(0, progress)) };
}

function applyDecay(friends, elapsedMs) {
  const elapsedDays = elapsedMs / 86400000;
  return friends.map((f) => {
    const rate = DECAY_PER_DAY[f.contactFrequency] ?? 20;
    const loss = rate * elapsedDays;
    const newHp = Math.max(0, Math.round(f.hp - loss));
    let streak = f.streak;
    if (newHp <= 0) streak = 0;
    return { ...f, hp: newHp, streak, level: getLevelFromXP(f.xp) };
  });
}

function daysAgo(ts) {
  if (!ts) return "never";
  const d = Math.floor((Date.now() - ts) / 86400000);
  if (d === 0) return "today";
  if (d === 1) return "1 day ago";
  return `${d} days ago`;
}

function sameDay(a, b) {
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

function hasAchievement(achievements, id) {
  return achievements.some((a) => a.id === id);
}

function unlockAchievement(achievements, id) {
  if (hasAchievement(achievements, id)) return achievements;
  return [...achievements, { id, unlockedAt: Date.now() }];
}

function evaluateAchievements(state, context = {}) {
  let { achievements } = state;
  const { friends, totalCheckIns, playerXP } = state;
  const { friendId, wasCritical, nowFull, checkInDayFriends } = context;

  if (friends.length >= 1) achievements = unlockAchievement(achievements, "first_sprout");
  if (totalCheckIns >= 1) achievements = unlockAchievement(achievements, "first_touch");
  if (totalCheckIns >= 50) achievements = unlockAchievement(achievements, "dedicated");

  if (checkInDayFriends && checkInDayFriends.size >= 3) {
    achievements = unlockAchievement(achievements, "social_butterfly");
  }

  if (friends.some((f) => f.streak >= 7)) {
    achievements = unlockAchievement(achievements, "on_fire");
  }

  if (friends.some((f) => getLevelFromXP(f.xp) >= 5)) {
    achievements = unlockAchievement(achievements, "legendary_bond");
  }

  if (friends.length >= 5 && friends.every((f) => f.hp > 70)) {
    achievements = unlockAchievement(achievements, "full_party");
  }

  if (wasCritical && nowFull) {
    achievements = unlockAchievement(achievements, "comeback");
  }

  return achievements;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE, lastSavedAt: Date.now() };
    const parsed = JSON.parse(raw);
    const elapsed = Date.now() - (parsed.lastSavedAt || Date.now());
    const friends = applyDecay(parsed.friends || [], elapsed);
    const playerLevel = getLevelFromXP(parsed.playerXP || 0);
    return {
      ...DEFAULT_STATE,
      ...parsed,
      friends: friends.map((f) => ({ ...f, level: getLevelFromXP(f.xp) })),
      playerLevel,
      lastSavedAt: Date.now(),
    };
  } catch {
    return { ...DEFAULT_STATE, lastSavedAt: Date.now() };
  }
}

function hpBarColor(hp) {
  if (hp > 70) return "var(--mint)";
  if (hp > 40) return "var(--peach)";
  if (hp > 10) return "var(--coral)";
  return "var(--rose)";
}

const GLOBAL_STYLES = `
@import url('https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800&display=swap');

:root {
  --lavender: #e8dff5;
  --pink: #ffd6e8;
  --mint: #b8f5d4;
  --peach: #ffe4c9;
  --coral: #ffb4a2;
  --rose: #ff8fab;
  --purple: #9b8cff;
  --purple-dark: #6b5ce7;
  --text: #4a4063;
  --text-soft: #7d7394;
  --bg: linear-gradient(160deg, #fdf6ff 0%, #f0fff8 50%, #fff5f0 100%);
  --card: rgba(255, 255, 255, 0.85);
  --radius: 22px;
  --shadow: 0 4px 20px rgba(0, 0, 0, 0.08);
}

* { box-sizing: border-box; margin: 0; padding: 0; }

body {
  font-family: 'Nunito', system-ui, sans-serif;
  background: var(--bg);
  background-attachment: fixed;
  color: var(--text);
  min-height: 100vh;
}

#root { min-height: 100vh; padding-bottom: 88px; }

.app { max-width: 920px; margin: 0 auto; padding: 16px; }

.header {
  background: var(--card);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 20px 24px;
  margin-bottom: 20px;
  backdrop-filter: blur(8px);
}

.header h1 {
  font-size: 1.75rem;
  font-weight: 800;
  background: linear-gradient(90deg, var(--purple-dark), #ff7eb9);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
}

.header-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  margin-top: 12px;
  font-size: 0.9rem;
  color: var(--text-soft);
}

.level-pill {
  background: var(--lavender);
  color: var(--purple-dark);
  font-weight: 700;
  padding: 4px 12px;
  border-radius: 999px;
}

.xp-bar-wrap {
  flex: 1;
  min-width: 140px;
}

.xp-bar-wrap label {
  font-size: 0.75rem;
  font-weight: 600;
  display: block;
  margin-bottom: 4px;
}

.xp-bar {
  height: 10px;
  background: var(--lavender);
  border-radius: 999px;
  overflow: hidden;
}

.xp-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--purple), #ff9ecd);
  border-radius: 999px;
  transition: width 0.5s ease;
}

.friends-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 16px;
}

@media (max-width: 640px) {
  .friends-grid { grid-template-columns: 1fr; }
}

.friend-card {
  background: var(--card);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  transition: transform 0.2s ease, box-shadow 0.2s ease;
}

.friend-card.critical {
  animation: pulse-red 1.5s ease-in-out infinite;
  border: 2px solid var(--rose);
}

@keyframes pulse-red {
  0%, 100% { box-shadow: 0 4px 20px rgba(255, 143, 171, 0.2); }
  50% { box-shadow: 0 4px 28px rgba(255, 80, 120, 0.45); }
}

.card-top {
  display: flex;
  gap: 14px;
  align-items: flex-start;
}

.creature-wrap {
  position: relative;
  flex-shrink: 0;
  width: 72px;
  height: 72px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.creature {
  position: relative;
  line-height: 1;
  transition: transform 0.3s ease, filter 0.3s ease;
}

.creature.bounce { animation: creature-bounce 0.6s ease; }

@keyframes creature-bounce {
  0%, 100% { transform: translateY(0) scale(1); }
  40% { transform: translateY(-12px) scale(1.08); }
  70% { transform: translateY(-4px) scale(1.02); }
}

.creature.lvl-1 { font-size: 1.5rem; filter: grayscale(0.7) brightness(0.9); }
.creature.lvl-2 { font-size: 1.75rem; }
.creature.lvl-3 { font-size: 2.25rem; filter: drop-shadow(0 0 8px rgba(155, 140, 255, 0.5)); }
.creature.lvl-4 { font-size: 2.75rem; filter: drop-shadow(0 0 12px rgba(255, 158, 205, 0.7)); }
.creature.lvl-5 {
  font-size: 2.75rem;
  animation: rainbow-glow 2s linear infinite;
}

@keyframes rainbow-glow {
  0% { filter: drop-shadow(0 0 10px #ff9ecd); }
  33% { filter: drop-shadow(0 0 14px #9b8cff); }
  66% { filter: drop-shadow(0 0 14px #b8f5d4); }
  100% { filter: drop-shadow(0 0 10px #ff9ecd); }
}

.creature.hp-neutral { filter: grayscale(0.35) brightness(0.95) !important; }
.creature.hp-sad { filter: grayscale(0.6) brightness(0.85) !important; }
.creature.hp-critical { filter: grayscale(0.85) brightness(0.75) scale(0.92) !important; }

.creature-overlay {
  position: absolute;
  font-size: 0.85rem;
  pointer-events: none;
}

.creature-overlay.q { top: 0; right: -4px; opacity: 0.7; }
.creature-overlay.sparkle { top: -6px; right: -8px; font-size: 1rem; }
.creature-overlay.crown { top: -14px; left: 50%; transform: translateX(-50%); font-size: 1.1rem; }
.creature-overlay.sleep { bottom: 2px; right: -6px; }
.creature-overlay.alert { top: 50%; left: 50%; transform: translate(-50%, -50%); font-size: 1.2rem; }

.card-info { flex: 1; min-width: 0; }

.friend-name {
  font-weight: 800;
  font-size: 1.1rem;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.level-badge {
  font-size: 0.7rem;
  background: var(--pink);
  color: var(--purple-dark);
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 700;
}

.streak {
  font-size: 0.85rem;
  font-weight: 700;
  color: #e85d04;
  margin-top: 4px;
}

.hp-wrap label {
  font-size: 0.7rem;
  font-weight: 600;
  color: var(--text-soft);
}

.hp-bar {
  height: 8px;
  background: var(--lavender);
  border-radius: 999px;
  overflow: hidden;
  margin-top: 4px;
}

.hp-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.5s ease, background 0.4s ease;
}

.last-seen {
  font-size: 0.75rem;
  color: var(--text-soft);
}

.action-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.action-btn {
  border: none;
  background: var(--lavender);
  border-radius: 14px;
  padding: 10px 4px;
  font-size: 1.25rem;
  cursor: pointer;
  transition: transform 0.15s ease, background 0.15s ease;
}

.action-btn:hover {
  transform: scale(1.06);
  background: var(--pink);
}

.action-btn:active { transform: scale(0.96); }

.bottom-nav {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  background: rgba(255, 255, 255, 0.95);
  backdrop-filter: blur(12px);
  box-shadow: 0 -4px 24px rgba(0, 0, 0, 0.06);
  display: flex;
  justify-content: space-around;
  padding: 10px 8px 14px;
  z-index: 100;
}

.nav-btn {
  border: none;
  background: none;
  font-family: inherit;
  font-size: 0.7rem;
  font-weight: 700;
  color: var(--text-soft);
  cursor: pointer;
  padding: 6px 12px;
  border-radius: 14px;
  transition: all 0.2s ease;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.nav-btn span.icon { font-size: 1.35rem; }

.nav-btn.active {
  color: var(--purple-dark);
  background: var(--lavender);
}

.panel {
  background: var(--card);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 20px;
  margin-bottom: 16px;
}

.panel h2 {
  font-size: 1.2rem;
  margin-bottom: 16px;
  color: var(--purple-dark);
}

.empty-state {
  text-align: center;
  padding: 40px 20px;
  color: var(--text-soft);
}

.empty-state p { margin-top: 8px; font-size: 0.95rem; }

.achievements-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 12px;
}

.achievement-card {
  background: var(--lavender);
  border-radius: 18px;
  padding: 14px;
  text-align: center;
  transition: transform 0.2s ease;
}

.achievement-card.unlocked:hover { transform: translateY(-2px); }

.achievement-card.locked {
  background: #ece8f0;
  opacity: 0.65;
}

.achievement-card .emoji { font-size: 2rem; filter: none; }
.achievement-card.locked .emoji { filter: grayscale(1) brightness(0.5); }

.achievement-card h3 {
  font-size: 0.8rem;
  margin-top: 8px;
  font-weight: 700;
}

.achievement-card p {
  font-size: 0.65rem;
  color: var(--text-soft);
  margin-top: 4px;
}

.achievement-date {
  font-size: 0.6rem;
  color: var(--purple);
  margin-top: 6px;
  font-weight: 600;
}

.stat-row {
  display: flex;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--lavender);
  font-size: 0.9rem;
}

.stat-row:last-child { border-bottom: none; }

.chart {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  height: 120px;
  margin-top: 16px;
  padding-top: 8px;
}

.chart-bar {
  flex: 1;
  background: linear-gradient(180deg, var(--purple), var(--pink));
  border-radius: 6px 6px 0 0;
  min-height: 4px;
  transition: height 0.4s ease;
}

.settings-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.settings-form label {
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--text-soft);
}

.settings-form input,
.settings-form select {
  font-family: inherit;
  padding: 10px 14px;
  border: 2px solid var(--lavender);
  border-radius: 14px;
  font-size: 0.95rem;
  margin-top: 4px;
  width: 100%;
}

.emoji-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}

.emoji-opt {
  font-size: 1.4rem;
  border: 2px solid transparent;
  background: var(--lavender);
  border-radius: 12px;
  padding: 6px 10px;
  cursor: pointer;
}

.emoji-opt.selected {
  border-color: var(--purple);
  background: var(--pink);
}

.btn {
  font-family: inherit;
  font-weight: 700;
  border: none;
  border-radius: 14px;
  padding: 12px 18px;
  cursor: pointer;
  transition: transform 0.15s ease, opacity 0.15s ease;
}

.btn:active { transform: scale(0.97); }

.btn-primary {
  background: linear-gradient(135deg, var(--purple), #ff9ecd);
  color: white;
}

.btn-secondary {
  background: var(--lavender);
  color: var(--purple-dark);
}

.btn-danger {
  background: var(--rose);
  color: white;
}

.btn-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }

.friend-list-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px;
  background: var(--lavender);
  border-radius: 14px;
  margin-bottom: 8px;
}

.toast-container {
  position: fixed;
  top: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 200;
  pointer-events: none;
}

.xp-toast {
  background: var(--card);
  box-shadow: var(--shadow);
  padding: 10px 20px;
  border-radius: 999px;
  font-weight: 800;
  color: var(--purple-dark);
  animation: toast-float 1.8s ease forwards;
  margin-bottom: 8px;
}

@keyframes toast-float {
  0% { opacity: 0; transform: translateY(20px); }
  15% { opacity: 1; transform: translateY(0); }
  70% { opacity: 1; transform: translateY(-30px); }
  100% { opacity: 0; transform: translateY(-50px); }
}

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(74, 64, 99, 0.4);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 150;
  padding: 16px;
}

.modal {
  background: white;
  border-radius: var(--radius);
  padding: 24px;
  max-width: 400px;
  width: 100%;
  box-shadow: var(--shadow);
}

.friend-card.level-up {
  animation: levelUpGlow 0.8s ease;
}

@keyframes levelUpGlow {
  0% { transform: scale(1); box-shadow: 0 4px 20px rgba(0,0,0,0.08); }
  50% { transform: scale(1.02); box-shadow: 0 0 25px rgba(155,140,255,0.6); }
  100% { transform: scale(1); }
}

.modal h3 { margin-bottom: 12px; color: var(--purple-dark); }

.modal p { font-size: 0.9rem; color: var(--text-soft); margin-bottom: 16px; }
`;

function useInjectStyles() {
  useEffect(() => {
    const id = "friendlink-styles";
    if (document.getElementById(id)) return;
    const el = document.createElement("style");
    el.id = id;
    el.textContent = GLOBAL_STYLES;
    document.head.appendChild(el);
    return () => {
      const existing = document.getElementById(id);
      if (existing) existing.remove();
    };
  }, []);
}

function Creature({ creatureType, level, hp, bouncing }) {
  const mood =
    hp <= 10 ? "critical" : hp <= 40 ? "sad" : hp <= 70 ? "neutral" : "happy";
  const hpClass =
    mood === "critical"
      ? "hp-critical"
      : mood === "sad"
        ? "hp-sad"
        : mood === "neutral"
          ? "hp-neutral"
          : "";

  return (
    <div className="creature-wrap">
      <div
        className={`creature lvl-${level} ${hpClass} ${bouncing ? "bounce" : ""}`}
        aria-hidden
      >
        {creatureType}
      </div>
      {level === 1 && <span className="creature-overlay q">?</span>}
      {level >= 4 && level < 5 && (
        <span className="creature-overlay sparkle">✨</span>
      )}
      {level >= 5 && <span className="creature-overlay crown">👑</span>}
      {mood === "sad" && <span className="creature-overlay sleep">💤</span>}
      {mood === "critical" && (
        <span className="creature-overlay alert">❗</span>
      )}
    </div>
  );
}

function FriendCard({ friend, onCheckIn, bouncingId }) {
  const level = getLevelFromXP(friend.xp);
  const critical = friend.hp <= 10;

  return (
    <article className={`friend-card ${critical ? "critical" : ""}`}>
      <div className="card-top">
        <Creature
          creatureType={friend.creatureType}
          level={level}
          hp={friend.hp}
          bouncing={bouncingId === friend.id}
        />
        <div className="card-info">
          <div className="friend-name">
            <span>{friend.emoji}</span>
            <span>{friend.name}</span>
            <span className="level-badge">
              Lv {level} · {getFriendTitle(level)}
           </span>
          </div>
          
          {friend.streak > 0 && (
            <div className="streak">
              🔥 {friend.streak}
            </div>
          )}
          <div className="hp-wrap">
            <label>HP {friend.hp}/100 · {getHpMoodLabel(friend.hp)}</label>
            <div className="hp-bar">
              <div
                className="hp-fill"
                style={{
                  width: `${friend.hp}%`,
                  background: hpBarColor(friend.hp),
                }}
              />
            </div>
          </div>
        </div>
      </div>
      <p className="last-seen">Last seen {daysAgo(friend.lastCheckin)}</p>
      <div className="action-row">
        {CHECK_ACTIONS.map((action) => (
          <button
            key={action.key}
            type="button"
            className="action-btn"
            title={action.title}
            onClick={() => onCheckIn(friend.id, action.key)}
          >
            {action.label}
          </button>
        ))}
      </div>
    </article>
  );
}

function FriendLinkApp() {
  useInjectStyles();
  const [state, setState] = useState(loadState);
  const [tab, setTab] = useState("friends");
  const [toasts, setToasts] = useState([]);
  const [bouncingId, setBouncingId] = useState(null);
  const [showResetModal, setShowResetModal] = useState(false);
  const [editingFriend, setEditingFriend] = useState(null);
  const [form, setForm] = useState({
    name: "",
    emoji: FRIEND_EMOJIS[0],
    creatureType: CREATURE_TYPES[0],
    contactFrequency: "weekly",
  });

  const getFriendTitle = (level) => {
    if (level <= 1) return "Acquaintance";
    if (level === 2) return "Regular Contact";
    if (level === 3) return "Close Friend";
    if (level === 4) return "Strong Bond";
    return "Legendary Connection";
  };
  const importRef = useRef(null);
  const toastId = useRef(0);

  useEffect(() => {
    setState((prev) => {
      const achievements = evaluateAchievements(prev);
      if (achievements.length === prev.achievements.length) return prev;
      return { ...prev, achievements };
    });
  }, []);

  useEffect(() => {
    const toSave = { ...state, lastSavedAt: Date.now() };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave));
  }, [state]);

  const addToast = (text) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => {
      setToasts((t) => t.filter((x) => x.id !== id));
    }, 1900);
  };

  const totalStreakDays = useMemo(
    () => state.friends.reduce((s, f) => s + (f.streak || 0), 0),
    [state.friends]
  );

  const playerProgress = xpProgressInLevel(state.playerXP);

  const handleCheckIn = (friendId, actionKey) => {
    const action = CHECK_ACTIONS.find((a) => a.key === actionKey);
    if (!action) return;

    const now = Date.now();

    setState((prev) => {
      const checkInDayFriends = new Set();
      const friend = prev.friends.find((f) => f.id === friendId);
      if (!friend) return prev;

      const wasCritical = friend.hp <= 10;
      const period = FREQUENCY_MS[friend.contactFrequency];
      const withinWindow =
        friend.lastCheckin && now - friend.lastCheckin <= period;

      let streak = friend.streak;
      if (action.freezeStreak) {
        // freeze — keep streak as-is
      } else if (withinWindow) {
        streak = (friend.streak || 0) + 1;
      } else {
        streak = 1;
      }

      const newHp = Math.min(100, friend.hp + action.hp);
      const newXp = friend.xp + action.friendXP;

      const oldLevel = friend.level;
      const newLevel = getLevelFromXP(newXp);
      const leveledUp = newLevel > oldLevel;

      const checkIns = [
        ...friend.checkIns,
        { type: actionKey, timestamp: now },
      ];

      const updatedFriend = {
        ...friend,
        hp: newHp,
        xp: newXp,
        level: newLevel,
        streak,
        lastCheckin: now,
        checkIns,
      };

      if (leveledUp) {
        addToast(`🎉 ${friend.name} reached Level ${newLevel}: ${getFriendTitle(newLevel)}`);
      }

      const friends = prev.friends.map((f) =>
        f.id === friendId ? updatedFriend : f
      );

      const newPlayerXP = prev.playerXP + action.playerXP;
      
      const oldPlayerLevel = prev.playerLevel;
      const newPlayerLevel = getLevelFromXP(newPlayerXP);
      
      if (newPlayerLevel > oldPlayerLevel) {
        setTimeout(() => {
          addToast(`⭐ You reached Player Level ${newPlayerLevel}!`);
        }, 300);
      }

      const newTotal = prev.totalCheckIns + 1;

      friends.forEach((f) => {
        if (f.checkIns?.some((c) => sameDay(c.timestamp, now))) {
          checkInDayFriends.add(f.id);
        }
      });

      const xpHistory = [
        ...(prev.xpHistory || []),
        { timestamp: now, playerXP: newPlayerXP },
      ].slice(-30);

      let next = {
        ...prev,
        friends,
        playerXP: newPlayerXP,
        playerLevel: getLevelFromXP(newPlayerXP),
        totalCheckIns: newTotal,
        xpHistory,
      };

      next.achievements = evaluateAchievements(next, {
        friendId,
        wasCritical,
        nowFull: wasCritical && newHp >= 100,
        checkInDayFriends,
      });

      return next;
    });

    setBouncingId(friendId);
    setTimeout(() => setBouncingId(null), 600);
    addToast(`+${action.playerXP} XP`);
  };

  const saveFriend = () => {
    if (!form.name.trim()) return;
    if (editingFriend) {
      setState((prev) => ({
        ...prev,
        friends: prev.friends.map((f) =>
          f.id === editingFriend
            ? {
                ...f,
                name: form.name.trim(),
                emoji: form.emoji,
                creatureType: form.creatureType,
                contactFrequency: form.contactFrequency,
              }
            : f
        ),
      }));
      setEditingFriend(null);
    } else {
      const id = `f_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const friend = {
        id,
        name: form.name.trim(),
        emoji: form.emoji,
        creatureType: form.creatureType,
        contactFrequency: form.contactFrequency,
        hp: 100,
        xp: 0,
        level: 1,
        streak: 0,
        lastCheckin: null,
        createdAt: Date.now(),
        checkIns: [],
      };
      setState((prev) => {
        const next = {
          ...prev,
          friends: [...prev.friends, friend],
        };
        next.achievements = evaluateAchievements(next);
        return next;
      });
    }
    setForm({
      name: "",
      emoji: FRIEND_EMOJIS[0],
      creatureType: CREATURE_TYPES[0],
      contactFrequency: "weekly",
    });
  };

  const startEdit = (friend) => {
    setEditingFriend(friend.id);
    setForm({
      name: friend.name,
      emoji: friend.emoji,
      creatureType: friend.creatureType,
      contactFrequency: friend.contactFrequency,
    });
    setTab("settings");
  };

  const deleteFriend = (id) => {
    if (!confirm("Remove this friend?")) return;
    setState((prev) => ({
      ...prev,
      friends: prev.friends.filter((f) => f.id !== id),
    }));
    if (editingFriend === id) setEditingFriend(null);
  };

  const exportData = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `friendlink-backup-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importData = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const elapsed = Date.now() - (parsed.lastSavedAt || Date.now());
        const friends = applyDecay(parsed.friends || [], elapsed);
        const merged = {
          ...DEFAULT_STATE,
          ...parsed,
          friends,
          playerLevel: getLevelFromXP(parsed.playerXP || 0),
          lastSavedAt: Date.now(),
        };
        setState(merged);
        alert("Import successful!");
      } catch {
        alert("Invalid JSON file.");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const resetAll = () => {
    localStorage.removeItem(STORAGE_KEY);
    setState({ ...DEFAULT_STATE, lastSavedAt: Date.now() });
    setShowResetModal(false);
    setEditingFriend(null);
  };

  const stats = useMemo(() => {
    const { friends, totalCheckIns, xpHistory } = state;
    const mostNeglected =
      friends.length === 0
        ? null
        : [...friends].sort(
            (a, b) => (a.lastCheckin || 0) - (b.lastCheckin || 0)
          )[0];
    const longestStreak = friends.reduce(
      (max, f) => Math.max(max, f.streak || 0),
      0
    );
    const chartData = (xpHistory || []).slice(-14);
    const maxXp = Math.max(...chartData.map((d) => d.playerXP), 1);
    return { mostNeglected, longestStreak, totalCheckIns, chartData, maxXp };
  }, [state]);

  return (
    <div className="app">
      <header className="header">
        <h1>FriendLink</h1>
        <div className="header-meta">
          <span className="level-pill">Player Lv {playerProgress.level}</span>
          <div className="xp-bar-wrap">
            <label>{state.playerXP} XP</label>
            <div className="xp-bar">
              <div
                className="xp-bar-fill"
                style={{ width: `${playerProgress.progress}%` }}
              />
            </div>
          </div>
          <span>🔥 {totalStreakDays} streak days</span>
        </div>
      </header>

      {tab === "friends" && (
        <>
          {state.friends.length === 0 ? (
            <div className="panel empty-state">
              <span style={{ fontSize: "3rem" }}>🐣</span>
              <p>No friends yet! Add one in Settings to hatch your first creature.</p>
              <button
                type="button"
                className="btn btn-primary"
                style={{ marginTop: 16 }}
                onClick={() => setTab("settings")}
              >
                Go to Settings
              </button>
            </div>
          ) : (
            <div className="friends-grid">
              {state.friends.map((f) => (
                <FriendCard
                  key={f.id}
                  friend={f}
                  onCheckIn={handleCheckIn}
                  bouncingId={bouncingId}
                />
              ))}
            </div>
          )}
        </>
      )}

      {tab === "achievements" && (
        <div className="panel">
          <h2>🏆 Achievements</h2>
          <div className="achievements-grid">
            {ACHIEVEMENTS_DEF.map((def) => {
              const unlocked = state.achievements.find((a) => a.id === def.id);
              return (
                <div
                  key={def.id}
                  className={`achievement-card ${unlocked ? "unlocked" : "locked"}`}
                >
                  <div className="emoji">{def.emoji}</div>
                  <h3>{def.name}</h3>
                  <p>{def.desc}</p>
                  {unlocked && (
                    <div className="achievement-date">
                      {new Date(unlocked.unlockedAt).toLocaleDateString()}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === "stats" && (
        <div className="panel">
          <h2>📊 Stats</h2>
          <div className="stat-row">
            <span>Total check-ins</span>
            <strong>{stats.totalCheckIns}</strong>
          </div>
          <div className="stat-row">
            <span>Longest streak</span>
            <strong>🔥 {stats.longestStreak}</strong>
          </div>
          <div className="stat-row">
            <span>Most neglected</span>
            <strong>
              {stats.mostNeglected
                ? `${stats.mostNeglected.emoji} ${stats.mostNeglected.name}`
                : "—"}
            </strong>
          </div>
          {stats.chartData.length > 0 && (
            <>
              <p style={{ marginTop: 16, fontSize: "0.85rem", fontWeight: 700 }}>
                Player XP over time
              </p>
              <div className="chart">
                {stats.chartData.map((d, i) => (
                  <div
                    key={i}
                    className="chart-bar"
                    title={`${d.playerXP} XP`}
                    style={{
                      height: `${(d.playerXP / stats.maxXp) * 100}%`,
                    }}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {tab === "settings" && (
        <>
          <div className="panel">
            <h2>{editingFriend ? "✏️ Edit Friend" : "➕ Add Friend"}</h2>
            <div className="settings-form">
              <label>
                Name
                <input
                  value={form.name}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, name: e.target.value }))
                  }
                  placeholder="Friend's name"
                />
              </label>
              <label>
                Friend emoji
                <div className="emoji-picker">
                  {FRIEND_EMOJIS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      className={`emoji-opt ${form.emoji === em ? "selected" : ""}`}
                      onClick={() => setForm((f) => ({ ...f, emoji: em }))}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </label>
              <label>
                Creature type
                <div className="emoji-picker">
                  {CREATURE_TYPES.map((em) => (
                    <button
                      key={em}
                      type="button"
                      className={`emoji-opt ${form.creatureType === em ? "selected" : ""}`}
                      onClick={() =>
                        setForm((f) => ({ ...f, creatureType: em }))
                      }
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </label>
              <label>
                Contact frequency
                <select
                  value={form.contactFrequency}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      contactFrequency: e.target.value,
                    }))
                  }
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="biweekly">Biweekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </label>
              <div className="btn-row">
                <button type="button" className="btn btn-primary" onClick={saveFriend}>
                  {editingFriend ? "Save changes" : "Add friend"}
                </button>
                {editingFriend && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      setEditingFriend(null);
                      setForm({
                        name: "",
                        emoji: FRIEND_EMOJIS[0],
                        creatureType: CREATURE_TYPES[0],
                        contactFrequency: "weekly",
                      });
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </div>

          {state.friends.length > 0 && (
            <div className="panel">
              <h2>Your friends</h2>
              {state.friends.map((f) => (
                <div key={f.id} className="friend-list-item">
                  <span>
                    {f.emoji} {f.name} · {f.creatureType}
                  </span>
                  <div className="btn-row" style={{ margin: 0 }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: "6px 12px", fontSize: "0.8rem" }}
                      onClick={() => startEdit(f)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      style={{ padding: "6px 12px", fontSize: "0.8rem" }}
                      onClick={() => deleteFriend(f.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="panel">
            <h2>Data</h2>
            <div className="btn-row">
              <button type="button" className="btn btn-secondary" onClick={exportData}>
                Export JSON
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => importRef.current?.click()}
              >
                Import JSON
              </button>
              <input
                ref={importRef}
                type="file"
                accept=".json,application/json"
                style={{ display: "none" }}
                onChange={importData}
              />
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setShowResetModal(true)}
              >
                Reset all
              </button>
            </div>
          </div>
        </>
      )}

      <nav className="bottom-nav" aria-label="Main">
        {[
          { id: "friends", icon: "🏠", label: "Friends" },
          { id: "achievements", icon: "🏆", label: "Achievements" },
          { id: "stats", icon: "📊", label: "Stats" },
          { id: "settings", icon: "⚙️", label: "Settings" },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            className={`nav-btn ${tab === t.id ? "active" : ""}`}
            onClick={() => setTab(t.id)}
          >
            <span className="icon">{t.icon}</span>
            {t.label}
          </button>
        ))}
      </nav>

      <div className="toast-container">
        {toasts.map((t) => (
          <div key={t.id} className="xp-toast">
            {t.text}
          </div>
        ))}
      </div>

      {showResetModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal">
            <h3>Reset everything?</h3>
            <p>
              This deletes all friends, progress, and achievements. This cannot
              be undone.
            </p>
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-danger"
                onClick={resetAll}
              >
                Yes, reset
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowResetModal(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default FriendLinkApp;