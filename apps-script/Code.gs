/**
 * Sanctus Weekly Service Debrief: backend
 *
 * Receives voice answers from the debrief form (hosted on GitHub Pages),
 * transcribes them with OpenAI, and writes finished submissions to the
 * Service Debrief Data sheet.
 *
 * Audio is never saved: it lives only in memory for the length of one
 * transcription request, then is gone.
 *
 * Setup (one time):
 *   Project Settings > Script properties > add
 *     OPENAI_API_KEY      your key (paste it yourself; never in code)
 *     TRANSCRIBE_MODEL    optional, defaults to whisper-1
 *   Deploy > New deployment > Web app
 *     Execute as: Me    Who has access: Anyone
 */

const SHEET_ID = '1aVL52XiaVNmqj4FkDl2-tov6Cmh0xQLojCpVLxYlU30';
const TZ = 'America/Toronto';
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;      // about 8 minutes of iPhone audio
const TRANSCRIBE_LIMIT = 120;                  // per 10 minutes, across everyone
const ROLES = ['Site Pastor', 'Service Lead', 'Service Host', 'Worship Leader', 'Music Director', 'Guest Services Lead'];
const SITES = ['Ajax', 'Bowmanville', 'Pickering', 'Port Perry'];

/* ---------- entry points ---------- */

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'config';
    if (action === 'config') return json_(getConfig_());
    if (action === 'ping') return json_({ ok: true, time: new Date().toISOString() });
    return json_({ ok: false, error: 'Unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

// The form posts text/plain JSON so the browser sends a simple request (no CORS preflight).
function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || '{}');
    if (body.action === 'transcribe') return json_(transcribe_(body));
    if (body.action === 'submit') return json_(submit_(body));
    return json_({ ok: false, error: 'Unknown action' });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

/* ---------- config: questions, intro line, roster names ---------- */

function getConfig_() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const weekend = currentWeekend_();
  return {
    ok: true,
    weekend: weekend,
    weekendLabel: Utilities.formatDate(parseDate_(weekend), TZ, 'MMMM d, yyyy'),
    intro: readIntro_(ss),
    questions: activeQuestions_(ss),
    sites: SITES,
    roles: ROLES
  };
}

// The weekend a debrief belongs to: the most recent Sunday (today, if it is Sunday).
function currentWeekend_() {
  const now = new Date();
  const dow = Number(Utilities.formatDate(now, TZ, 'u')) % 7; // 0 = Sunday
  const sunday = new Date(now.getTime() - dow * 24 * 3600 * 1000);
  return Utilities.formatDate(sunday, TZ, 'yyyy-MM-dd');
}

function parseDate_(ymd) {
  const p = ymd.split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2], 12);
}

function asYmd_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return String(v || '').trim().slice(0, 10);
}

function readIntro_(ss) {
  const rows = ss.getSheetByName('Questions').getDataRange().getValues();
  const row = rows.find(r => String(r[0]).trim() === 'Form intro line');
  return row ? String(row[3]) : "Answer what stands out; skip what doesn't. 30 to 90 seconds per question is plenty.";
}

// The current version of each question: active-from on or before today, no active-to (or later).
function activeQuestions_(ss) {
  const rows = table_(ss.getSheetByName('Questions'));
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const byId = {};
  rows.forEach(r => {
    const id = String(r['Question ID']).trim();
    if (!/^Q\d+$/.test(id)) return;
    const from = asYmd_(r['Active from']);
    const to = asYmd_(r['Active to']);
    if (from && from > today) return;
    if (to && to < today) return;
    const version = Number(r['Version']) || 1;
    if (!byId[id] || version > byId[id].version) {
      byId[id] = {
        id: id,
        order: Number(r['Order']) || 0,
        value: String(r['Value']),
        question: String(r['Question']),
        helper: String(r['Helper text'] || ''),
        roles: String(r['Roles'] || 'All'),
        version: version,
        private: String(r['Private to Adam']).toLowerCase().startsWith('y')
      };
    }
  });
  return Object.keys(byId).map(k => byId[k]).sort((a, b) => a.order - b.order);
}

function rosterFor_(ss, weekend) {
  return table_(ss.getSheetByName('Roster'))
    .filter(r => asYmd_(r['Weekend (Sunday)']) === weekend && String(r['Name']).trim())
    .map((r, i) => ({
      key: [weekend, r['Site'], r['Debrief role'], r['Name']].join('|'),
      name: String(r['Name']).trim(),
      site: String(r['Site']).trim(),
      role: String(r['Debrief role']).trim(),
      email: String(r['Email'] || '').trim(),
      type: String(r['Staff or volunteer'] || '').trim()
    }));
}

/* ---------- transcription ---------- */

function transcribe_(body) {
  if (!body.audio) return { ok: false, error: 'No audio received' };
  rateLimit_();

  const bytes = Utilities.base64Decode(body.audio);
  if (bytes.length > MAX_AUDIO_BYTES) return { ok: false, error: 'That recording is too long. Try a shorter answer.' };
  if (bytes.length < 1500) return { ok: true, text: '' }; // a stray tap, not speech

  const mime = String(body.mimeType || 'audio/mp4').split(';')[0];
  const ext = mime.indexOf('webm') >= 0 ? 'webm' : mime.indexOf('ogg') >= 0 ? 'ogg' : mime.indexOf('wav') >= 0 ? 'wav' : 'm4a';
  const blob = Utilities.newBlob(bytes, mime, 'answer.' + ext);

  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('OPENAI_API_KEY');
  if (!key) return { ok: false, error: 'Transcription is not set up yet (missing API key).' };

  const res = UrlFetchApp.fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'post',
    headers: { Authorization: 'Bearer ' + key },
    payload: {
      file: blob,
      model: props.getProperty('TRANSCRIBE_MODEL') || 'whisper-1',
      language: 'en',
      response_format: 'json',
      // Helps the model spell church and Sanctus words correctly.
      prompt: 'Sanctus Church debrief. Ajax, Bowmanville, Pickering, Port Perry. Worship, communion, Scripture, Holy Spirit, ' +
              'Service Host, Site Pastor, Guest Services, production, FOH, ProPresenter, Planning Center.'
    },
    muteHttpExceptions: true
  });

  const code = res.getResponseCode();
  if (code !== 200) {
    console.error('Transcription failed', code, res.getContentText());
    return { ok: false, error: 'Transcription failed. You can type your answer instead.' };
  }
  return { ok: true, text: String(JSON.parse(res.getContentText()).text || '').trim() };
}

// A simple guard so a leaked link can't run up the OpenAI bill.
function rateLimit_() {
  const cache = CacheService.getScriptCache();
  const bucket = 'tx_' + Math.floor(Date.now() / 600000);
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const n = Number(cache.get(bucket) || 0) + 1;
    if (n > TRANSCRIBE_LIMIT) throw new Error('The form is busy right now. Please try again in a few minutes, or type your answer.');
    cache.put(bucket, String(n), 900);
  } finally {
    lock.releaseLock();
  }
}

/* ---------- submission ---------- */

function submit_(body) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const weekend = currentWeekend_();
  const answers = body.answers || {};

  // People type their name, email and site. Behind the scenes we match them to
  // this weekend's PCO list (by email, then by name) to fill in role and staff/volunteer.
  const u = body.person || body.unlisted || {};
  const name = clean_(u.name, 120), email = clean_(u.email, 200).toLowerCase(), site = clean_(u.site, 40);
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) return { ok: false, error: 'Please add your full name and a valid email.' };
  if (!site) return { ok: false, error: 'Please choose your site.' };

  const roster = rosterFor_(ss, weekend);
  const norm = x => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
  const match = roster.find(r => r.email && r.email.toLowerCase() === email) ||
                roster.find(r => norm(r.name) === norm(name) && (!site || r.site === site));
  const person = {
    name: name,
    email: email,
    site: site,
    role: match ? match.role : '',
    type: match && match.type ? match.type : (/@sanctuschurch\.com$/.test(email) ? 'Staff' : 'Volunteer'),
    inRoster: match ? 'Yes' : 'No'
  };

  const sheet = ss.getSheetByName('Submissions');
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const id = Utilities.getUuid().slice(0, 8);
  const values = {
    'Submission ID': id,
    'Submitted at': Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'),
    'Weekend (Sunday)': weekend,
    'Site': person.site,
    'Debrief role': person.role,
    'Name': person.name,
    'Email': person.email,
    'In PCO roster': person.inRoster,
    'Staff or volunteer': person.type
  };
  // Answer columns are named like "Q1 Welcome answer" and "Q1 version".
  headers.forEach(h => {
    const m = h.match(/^(Q\d+) .*answer$/);
    if (m && answers[m[1]]) values[h] = clean_(answers[m[1]].text, 20000);
    const v = h.match(/^(Q\d+) version$/);
    if (v && answers[v[1]]) values[h] = Number(answers[v[1]].version) || '';
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    sheet.appendRow(headers.map(h => (h in values ? values[h] : '')));
  } finally {
    lock.releaseLock();
  }
  return { ok: true, id: id, name: person.name.split(' ')[0] };
}

/* ---------- helpers ---------- */

function table_(sheet) {
  const rows = sheet.getDataRange().getValues();
  const head = rows.shift().map(String);
  return rows.map(r => {
    const o = {};
    head.forEach((h, i) => (o[h] = r[i]));
    return o;
  });
}

function clean_(s, max) {
  // A leading apostrophe keeps an answer starting with = + - @ from running as a Sheets formula.
  const t = String(s || '').trim().slice(0, max);
  return /^[=+\-@]/.test(t) ? "'" + t : t;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- run once from the editor to check setup ---------- */

function testSetup() {
  const cfg = getConfig_();
  console.log('Weekend:', cfg.weekend, '| questions:', cfg.questions.length, '| roster names:', rosterFor_(SpreadsheetApp.openById(SHEET_ID), cfg.weekend).length);
  console.log('API key set:', !!PropertiesService.getScriptProperties().getProperty('OPENAI_API_KEY'));
}
