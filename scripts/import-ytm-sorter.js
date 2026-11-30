#!/usr/bin/env node
/**
 * Load one person's ytm_sorter output into their account.
 * Run it by hand. It does not start with the server, and it does not commit the files it reads.
 *
 *   DATA_STORE=supabase node scripts/import-ytm-sorter.js --user-id <uuid> --dir /path/to/ytm_sorter/out
 *
 * The folder can contain sorted_tracks.csv, sync_plan.json, and other CSV or JSON exports.
 * Country and Language stay separate: Country is artist_country, Language is sung_language.
 */

const fs = require('node:fs');
const path = require('node:path');
const { loadEnv, dataStoreMode } = require('../db/config');
const { createLibraryStore } = require('../db/library-store');
const { playlistsFromSorterFiles } = require('../db/sorter-rows');
const { UUID } = require('../db/actor');

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] || '' : '';
}

function collect(dir, out = [], depth = 0) {
  if (depth > 3 || !fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collect(full, out, depth + 1);
      continue;
    }
    if (!/\.(csv|json|txt)$/i.test(entry.name)) continue;
    const stat = fs.statSync(full);
    if (stat.size > 20 * 1024 * 1024) continue;
    out.push({ name: entry.name, content: fs.readFileSync(full, 'utf8') });
  }
  return out;
}

async function main() {
  loadEnv();
  const userId = argument('--user-id').trim();
  const dir = argument('--dir').trim();
  if (!userId || !dir) {
    console.error('Usage: node scripts/import-ytm-sorter.js --user-id <auth-user-uuid> --dir <folder>');
    process.exit(1);
  }
  if (!UUID.test(userId)) {
    console.error('--user-id must be the person\'s Supabase Auth user id.');
    process.exit(1);
  }
  if (dataStoreMode() !== 'supabase') {
    console.error('Refusing to import. Set DATA_STORE=supabase first. Memory mode is left unchanged.');
    process.exit(1);
  }
  const files = collect(path.resolve(dir));
  if (!files.length) {
    console.error('No CSV or JSON files were found in that folder.');
    process.exit(1);
  }
  const { playlists, plans } = playlistsFromSorterFiles(files);
  const store = createLibraryStore({ mode: 'supabase' });
  if (!store.enabled()) {
    console.error('Supabase URL and secret key are missing, so nothing was written.');
    process.exit(1);
  }
  const user = { id: userId };
  let trackCount = 0;
  let labelCount = 0;
  for (const playlist of playlists) {
    const saved = await store.saveTracks(user, {
      id: `${userId}:file:${playlist.title}`.slice(0, 180),
      source: 'file',
      title: playlist.title,
      externalId: playlist.title,
      tracks: playlist.tracks,
    });
    if (!saved.ok) throw new Error(saved.error || `Could not save ${playlist.title}`);
    trackCount += saved.tracks.length;
    const labels = saved.tracks.map((row) => {
      const track = playlist.tracks[row.position] || {};
      return {
        libraryTrackId: row.id,
        artistCountry: track.artistCountry,
        sungLanguage: track.sungLanguage,
        genre: track.genre,
        emotion: track.emotion,
        confidence: track.confidence || (track.artistCountry && track.sungLanguage ? 'high' : 'low'),
        source: 'rules',
      };
    });
    const labeled = await store.saveLabels(user, saved.playlistId, labels);
    if (!labeled.ok) throw new Error(labeled.error || 'Could not save labels');
    labelCount += labeled.count || 0;
  }
  let planCount = 0;
  for (const plan of plans) {
    const saved = await store.savePlan(user, {
      kind: 'suggest',
      source: 'file',
      playlistTitle: plan.title,
      engine: 'rules',
      items: plan.items,
    });
    if (saved.ok) planCount += 1;
  }
  console.log(`Imported ${playlists.length} playlists, ${trackCount} tracks, ${labelCount} labels, ${planCount} plans for ${userId}.`);
  console.log('The source folder was not copied into the repository. Do not commit it.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}

module.exports = { collect };
