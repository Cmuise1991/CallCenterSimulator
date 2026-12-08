// Loads the base prompt and the caller profiles from prompts/, and assembles the
// system prompt for one call. prompts/ is the source of truth; nothing is copied.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clampLevel, levelName } from './levels.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = path.join(__dirname, '..', 'prompts');

// "key: value" frontmatter between two --- lines, then the body.
export function parseProfile(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error('profile is missing its frontmatter block');
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i === -1) continue;
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const startingLevel = clampLevel(meta.starting_level);
  for (const key of ['id', 'name', 'card_line']) {
    if (!meta[key]) throw new Error(`profile is missing "${key}"`);
  }
  if (startingLevel === null) throw new Error(`profile "${meta.id}" has no valid starting_level`);
  return {
    id: meta.id,
    name: meta.name,
    cardLine: meta.card_line,
    startingLevel,
    voiceHint: meta.voice ?? '',
    voiceProvider: meta.voice_provider ?? '',
    voiceId: meta.voice_id ?? '',
    voiceName: meta.voice_name ?? '',
    voiceSpeed: Number(meta.voice_speed) || null,
    elevenLabsVoiceId: meta.elevenlabs_voice_id ?? '',
    elevenLabsVoiceName: meta.elevenlabs_voice_name ?? '',
    repOffer: meta.rep_offer ?? '',
    body: m[2].trim(),
  };
}

// Pull "Sore spot" / "Soft spot" lines out of a profile body for the result screen.
export function extractSpots(body) {
  const grab = (label) => {
    const m = new RegExp(`\\*\\*${label}:\\*\\*\\s*([\\s\\S]*?)(?=\\n- \\*\\*|\\n## |$)`).exec(body);
    return m ? m[1].replace(/\s+/g, ' ').trim() : '';
  };
  return { soreSpot: grab('Sore spot'), softSpot: grab('Soft spot') };
}

// The "What you want" paragraph of a profile, for the caller brief on the page.
export function extractWants(body) {
  const m = /## What you want\s*\n([\s\S]*?)(?=\n## |$)/.exec(body);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

// The two trigger tables in the base prompt, as lists the page can show as a playbook.
export function extractPlaybook(base) {
  const rows = (heading) => {
    const start = base.indexOf(heading);
    if (start === -1) return [];
    const section = base.slice(start + heading.length).split(/\n#{2,3} /)[0];
    return section.split(/\r?\n/)
      .filter((line) => line.startsWith('|'))
      .slice(2) // header row and the |---| row
      .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()))
      .filter((cells) => cells.length >= 2 && cells[0])
      .map(([behaviour, example]) => ({ behaviour, example }));
  };
  return { calming: rows('### Calming triggers'), escalating: rows('### Escalating triggers') };
}

export function loadProfiles(dir = path.join(PROMPTS_DIR, 'profiles')) {
  const files = fs.readdirSync(dir).filter((f) => /^\d+.*\.md$/.test(f)).sort();
  const profiles = files.map((f) => {
    const p = parseProfile(fs.readFileSync(path.join(dir, f), 'utf8'));
    return { ...p, ...extractSpots(p.body), wants: extractWants(p.body) };
  });
  const ids = new Set(profiles.map((p) => p.id));
  if (ids.size !== profiles.length) throw new Error('two profiles share the same id');
  return profiles;
}

// With provider "11labs" (the server's default) each caller uses their ElevenLabs voice and the
// profile's own voice becomes the fallback. Anything else, such as VOICE_PROVIDER=cartesia,
// leaves the profile as written.
export function withVoiceProvider(profile, provider) {
  if (String(provider ?? '').trim().toLowerCase() !== '11labs' || !profile.elevenLabsVoiceId) return profile;
  return {
    ...profile,
    voiceProvider: '11labs',
    voiceId: profile.elevenLabsVoiceId,
    voiceName: profile.elevenLabsVoiceName,
    fallbackVoiceProvider: profile.voiceProvider,
    fallbackVoiceId: profile.voiceId,
  };
}

export function loadBasePrompt(file = path.join(PROMPTS_DIR, 'customer.md')) {
  return fs.readFileSync(file, 'utf8');
}

// Remove everything that is a note to humans rather than an instruction to the agent:
// HTML comments, the title line, and the DRAFT / PROPOSED status markers.
export function cleanBasePrompt(base) {
  return base
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^# .*\r?\n/, '')
    .replace(/ \((?:PROPOSED|DRAFT)\)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// The addition for typed conversations (prompts/text-chat.md), without its notes to humans.
export function loadTextChatPrompt(file = path.join(PROMPTS_DIR, 'text-chat.md')) {
  return cleanBasePrompt(fs.readFileSync(file, 'utf8'));
}

export function assemblePrompt(base, profile) {
  const filled = cleanBasePrompt(base)
    .replaceAll('{{caller_name}}', profile.name)
    .replaceAll('{{starting_level}}', `${profile.startingLevel} (${levelName(profile.startingLevel)})`)
    .replaceAll('{{profile}}', profile.body);
  const leftover = /\{\{[^}]*\}\}/.exec(filled);
  if (leftover) throw new Error(`unfilled slot in prompt: ${leftover[0]}`);
  return filled;
}

// What the web page is allowed to know about a profile.
export function publicProfile(p) {
  return {
    id: p.id,
    name: p.name,
    cardLine: p.cardLine,
    startingLevel: p.startingLevel,
    startingLevelName: levelName(p.startingLevel),
    // The caller brief: shown on the page so the rep can prepare.
    wants: p.wants ?? '',
    softSpot: p.softSpot ?? '',
    soreSpot: p.soreSpot ?? '',
    repOffer: p.repOffer ?? '',
  };
}
