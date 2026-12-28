// Video types a user can allow or block, the presets that fill them in, and the
// prompt text built from a user's choices.

// `yt` = YouTube's own category. When that type is blocked, videos in the category
// are blocked instantly without asking the AI.
export const TYPES = [
  { id: "lectures", label: "Lectures & courses", desc: "university lectures, online courses, exam prep, worked problems" },
  { id: "tutorials", label: "Tutorials & how-tos", desc: "step-by-step instructions for a skill, tool, software or task" },
  { id: "talks", label: "Talks & conferences", desc: "conference talks, keynotes, TED-style talks" },
  { id: "documentaries", label: "Documentaries", desc: "long-form factual films about real events, science, history or people" },
  { id: "news", label: "News & current events", desc: "news reports, briefings and current-affairs coverage" },
  { id: "podcasts", label: "Podcasts & interviews", desc: "long-form conversations, interview shows, podcast episodes" },
  { id: "essays", label: "Video essays & commentary", desc: "opinion, analysis, drama and commentary channels" },
  { id: "reviews", label: "Product & tech reviews", desc: "reviews, unboxings and comparisons of products" },
  { id: "edutainment", label: "Edutainment & trivia", desc: "fun-fact compilations, \"I tried X for 30 days\", educational-sounding videos made mainly to entertain" },
  { id: "vlogs", label: "Vlogs & lifestyle", desc: "vlogs, day-in-the-life, lifestyle and personal channels" },
  { id: "reactions", label: "Reactions & stream clips", desc: "reaction videos, livestream highlights and clips" },
  { id: "film", label: "Movies, TV & trailers", desc: "film and TV clips, trailers, scenes and recaps" },
  { id: "comedy", label: "Comedy & sketches", desc: "stand-up, sketches, pranks and funny compilations", yt: "Comedy" },
  { id: "music", label: "Music", desc: "music videos, songs, performances and playlists", yt: "Music" },
  { id: "gaming", label: "Gaming", desc: "gameplay, let's plays, game reviews and esports", yt: "Gaming" },
  { id: "sports", label: "Sports", desc: "highlights, matches, analysis and sports personalities", yt: "Sports" },
];

const only = (...ids) => Object.fromEntries(TYPES.map((t) => [t.id, ids.includes(t.id)]));
const allBut = (...ids) => Object.fromEntries(TYPES.map((t) => [t.id, !ids.includes(t.id)]));

export const PRESETS = {
  student: { label: "Student", types: only("lectures", "tutorials") },
  developer: { label: "Software developer", types: only("lectures", "tutorials", "talks") },
  researcher: { label: "Researcher / writer", types: only("lectures", "tutorials", "talks", "documentaries", "news", "podcasts") },
  creator: { label: "Creator / media industry", types: allBut("gaming", "sports") },
};

export const DEFAULT_PREFS = {
  profile: "student",
  types: PRESETS.student.types,
  topics: "",
  allowChannels: "",
  blockChannels: "",
  notes: "",
  whenUnsure: "block",
};

const list = (text) => text.split(/[\n,]/).map((s) => s.trim().toLowerCase()).filter(Boolean);

// Deterministic checks that run before any AI call. Returns a decision or null.
export function ruleDecision(prefs, { channel = "", category = "" }) {
  const ch = channel.trim().toLowerCase();
  if (ch && list(prefs.blockChannels).includes(ch)) return { allow: false, reason: `You've blocked the channel ${channel}.` };
  if (ch && list(prefs.allowChannels).includes(ch)) return { allow: true, reason: `${channel} is on your always-allow list.` };
  const type = TYPES.find((t) => t.yt && t.yt === category);
  if (type && !prefs.types[type.id]) return { allow: false, reason: `YouTube files this under "${category}", and you've blocked ${type.label}.` };
  return null;
}

// The user's preferences as plain-English rules for the model.
export function rulesText(prefs) {
  const allowed = TYPES.filter((t) => prefs.types[t.id]);
  const blocked = TYPES.filter((t) => !prefs.types[t.id]);
  const fmt = (ts) => ts.map((t) => `- ${t.label}: ${t.desc}`).join("\n") || "- (none)";
  const parts = [`ALLOW these kinds of videos:\n${fmt(allowed)}`, `BLOCK these kinds of videos:\n${fmt(blocked)}`];
  if (prefs.topics.trim()) {
    parts.push(`What they're working on or learning right now: ${prefs.topics.trim()}. Videos that genuinely help with this are what they come to YouTube for.`);
  }
  if (prefs.notes.trim()) parts.push(`Their own notes (these take priority):\n${prefs.notes.trim()}`);
  parts.push(prefs.whenUnsure === "allow" ? "When unsure, ALLOW." : "When unsure, BLOCK.");
  return parts.join("\n\n");
}
