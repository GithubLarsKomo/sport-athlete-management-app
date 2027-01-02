import {saved,isDirty,allowDiscard} from './workspace.js';
const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>\"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[ch]));
const numberOrNull = (value) => value === '' || value == null ? null : Number(value);

let todaySession = null;
let activeProfile = null;
let latestDecision = null;
let weekStart = startOfWeek(new Date());

function targetAthleteId() {
  return new URLSearchParams(window.location.search).get('athlete')?.trim() || '';
}

async function api(path, options = {}) {
  const target = targetAthleteId();
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(target ? { 'x-sam-target-athlete': target } : {}),
      ...(options.headers || {})
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

function setMessage(selector, text, ok = true) {
  const el = $(selector);
  el.textContent = text;
  el.className = `message ${ok ? 'ok' : 'error'}`;
}

function localIsoDate(date) {
  const copy = new Date(date);
  const year = copy.getFullYear();
  const month = String(copy.getMonth() + 1).padStart(2, '0');
  const day = String(copy.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function startOfWeek(date) {
  const copy = new Date(date);
  copy.setHours(12, 0, 0, 0);
  const day = copy.getDay();
  const delta = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + delta);
  return copy;
}

function shiftWeek(days) {
  const next = new Date(weekStart);
  next.setDate(next.getDate() + days);
  weekStart = next;
  return loadWeek();
}

function formatDate(value, options = { weekday: 'short', day: '2-digit', month: '2-digit' }) {
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat('de-DE', options).format(date);
}

function formatNumber(value, digits = 1) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '–';
  return Number(value).toLocaleString('de-DE', { maximumFractionDigits: digits });
}

function formatDurationMin(value) {
  return value == null ? '–' : `${formatNumber(value, 1)} min`;
}

function expectationLabel(value) {
  return ({ easier:'leichter', as_expected:'wie erwartet', harder:'härter' })[value] || '–';
}

function coachNotesHtml(notes = []) {
  if (!notes.length) return '<span class="muted">keine Coach-Notiz</span>';
  return notes.map(note => `<div class="coach-note"><b>Coach</b><span>${esc(note.note)}</span></div>`).join('');
}

function comparisonActualHtml(actual) {
  if (!actual) return '<p class="muted">Noch keine Ist-Daten.</p>';
  const s = actual.subjective || {};
  const e = actual.evidence || {};
  const providers = (actual.provenance?.activity_sources || []).map(source =>
    `<span class="source-badge source-${esc(source.provider)}">${esc(String(source.provider).toUpperCase())}</span>`
  ).join('');
  const deviations = (s.deviations || []).length ? s.deviations.map(value => esc(String(value).replaceAll('_',' '))).join(', ') : '–';
  const work = e.work_kj == null ? '–' : `${formatNumber(e.work_kj, 0)} kJ`;
  const pace = e.pace_500_s == null ? '–' : `${Math.floor(e.pace_500_s / 60)}:${String(Math.round(e.pace_500_s % 60)).padStart(2,'0')} /500 m`;
  return `<div class="comparison-actual">
    <dl class="comparison-facts">
      <div><dt>Dauer Ist</dt><dd>${esc(formatDurationMin(actual.duration_min))}</dd></div>
      <div><dt>RPE Ist</dt><dd>${esc(actual.session_rpe ?? '–')}</dd></div>
      <div><dt>Erwartung</dt><dd>${esc(expectationLabel(s.expectation_match))}</dd></div>
      <div><dt>Schmerz</dt><dd>${esc(s.pain_0_10 ?? '–')}</dd></div>
      <div><dt>Distanz</dt><dd>${esc(e.distance_m == null ? '–' : `${formatNumber(e.distance_m / 1000, 2)} km`)}</dd></div>
      <div><dt>Ø Leistung</dt><dd>${esc(e.avg_power_w == null ? '–' : `${formatNumber(e.avg_power_w, 0)} W`)}</dd></div>
      <div><dt>Ø HF</dt><dd>${esc(e.avg_hr_bpm == null ? '–' : `${formatNumber(e.avg_hr_bpm, 0)} bpm`)}</dd></div>
      <div><dt>Pace</dt><dd>${esc(pace)}</dd></div>
      <div><dt>Arbeit</dt><dd>${esc(work)}</dd></div>
      <div><dt>Intervalle</dt><dd>${esc(e.interval_count ?? '–')}</dd></div>
    </dl>
    <p><b>Abweichungen:</b> ${deviations}</p>
    <p><b>Athlete-Kommentar:</b> ${esc(s.comment || '–')}</p>
    <p class="muted">Athlete-Autor: ${esc(s.authored_by_subject || '–')} · Status: ${esc(actual.completion_status || '–')}</p>
    <div class="source-badges">${providers || '<span class="muted">manuelle Completion</span>'}</div>
    <div class="coach-notes">${coachNotesHtml(actual.coach_notes)}</div>
    ${document.body.dataset.role === 'coach' && actual.completed_session_id ? `
      <form class="coach-note-form" data-completed-session-id="${esc(actual.completed_session_id)}">
        <label>Coach-Notiz <input name="note" maxlength="4000" required placeholder="Separate Coach-Beobachtung"></label>
        <button class="secondary" type="submit">Coach-Notiz speichern</button>
      </form>` : ''}
  </div>`;
}

function renderWeekComparison(result) {
  const summary = result.summary || {};
  $('#weekComparisonSummary').innerHTML = `<div class="comparison-summary-grid">
    <div><span>Sessions Soll</span><b>${esc(summary.planned_sessions ?? 0)}</b></div>
    <div><span>abgeschlossen</span><b>${esc(summary.completed_planned_sessions ?? 0)}</b></div>
    <div><span>zusätzlich</span><b>${esc(summary.unplanned_sessions ?? 0)}</b></div>
    <div><span>Dauer Soll</span><b>${esc(formatDurationMin(summary.planned_duration_min))}</b></div>
    <div><span>Dauer Ist</span><b>${esc(formatDurationMin(summary.actual_duration_min))}</b></div>
    <div><span>Ø RPE Soll / Ist</span><b>${esc(formatNumber(summary.planned_rpe_average,1))} / ${esc(formatNumber(summary.actual_rpe_average,1))}</b></div>
  </div><p class="muted">Transparente Soll/Ist-Daten; kein zusammenfassender Compliance-Score.</p>`;

  const planned = (result.sessions || []).map(record => {
    const p = record.plan;
    const items = (p.items || []).length ? `${p.items.length} Plan-Item(s)` : 'keine strukturierten Items';
    return `<article class="comparison-row" data-plan-date="${esc(p.local_date)}">
      <div class="comparison-plan">
        <span class="mini-state ${esc(p.status || 'planned')}">${esc(p.status || 'planned')}</span>
        <h3>${esc(p.objective)}</h3>
        <p class="muted">${esc(formatDate(`${p.local_date}T12:00:00`))} · ${esc(p.session_type)} · v${esc(p.version)}</p>
        <dl class="comparison-facts">
          <div><dt>Dauer Soll</dt><dd>${esc(formatDurationMin(p.planned_duration_min))}</dd></div>
          <div><dt>RPE Soll</dt><dd>${esc(p.planned_rpe ?? '–')}</dd></div>
          <div><dt>Intensität</dt><dd>${esc(p.intensity_rule || '–')}</dd></div>
          <div><dt>Items</dt><dd>${esc(items)}</dd></div>
        </dl>
      </div>
      ${comparisonActualHtml(record.actual)}
    </article>`;
  }).join('');

  const unplanned = (result.unplanned || []).map(record => `<article class="comparison-row unplanned">
    <div class="comparison-plan"><span class="mini-state">ungeplant</span><h3>Zusätzliche Einheit</h3><p class="muted">${esc(record.actual.session_type || 'Training')}</p></div>
    ${comparisonActualHtml(record.actual)}
  </article>`).join('');

  $('#weekComparisonDetails').innerHTML = planned + unplanned || '<p class="muted">Noch keine Soll/Ist-Daten in dieser Woche.</p>';
}

function formValue(form, name, value) {
  const input = form.elements.namedItem(name);
  if (!input) return;
  input.value = value ?? '';
}

function renderProfile(profile) {
  const form = $('#profileForm');
  if(isDirty(form))return;
  activeProfile = profile;
  const missing = !profile;
  $('#todayOnboarding').hidden=!missing;
  $('#profileStatus').textContent = missing ? 'Onboarding offen' : `${profile.sport} · ${profile.discipline}`;
  $('#profileStatus').className = `profile-status ${missing ? 'attention' : 'ready'}`;
  $('#profileVersion').textContent = missing ? 'Neu' : `Version ${profile.profile_version}`;
  $('#profileCard').classList.toggle('needs-onboarding', missing);

  if (!profile) return;

  formValue(form, 'sport', profile.sport);
  formValue(form, 'discipline', profile.discipline);
  formValue(form, 'age_band', profile.age_band);
  formValue(form, 'training_age_years', profile.training_age_years);
  formValue(form, 'sessions_per_week', profile.availability?.sessions_per_week);
  formValue(form, 'weekday_minutes', profile.availability?.weekday_minutes);
  formValue(form, 'sex_at_birth', profile.sex_at_birth);
  formValue(form, 'physiology_context', profile.optional_sex_specific_context?.context);
  formValue(form, 'physiology_symptoms', profile.optional_sex_specific_context?.symptoms?.join(', '));
}

function revisionSummary(decision) {
  const command = decision?.revised_plan;
  if (!command || command.entity_type !== 'planned_session' || !command.entity_id || !command.patch) return null;
  const patch = command.patch;
  const lines = [
    ['Session', command.entity_id],
    ['Erwartete Version', command.expected_version],
    ['Neue Dauer', patch.planned_duration_min == null ? null : `${patch.planned_duration_min} min`],
    ['Neue Ziel-RPE', patch.planned_rpe],
    ['Neues Ziel', patch.objective],
    ['Neuer Termin', patch.planned_start ? formatDate(patch.planned_start, { weekday:'short', day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' }) : null]
  ].filter(([, value]) => value !== null && value !== undefined && value !== '');
  return { command, lines };
}

function renderDecision(decision) {
  latestDecision = decision;
  const badge = $('#statusBadge');
  const box = $('#decision');
  const state = $('#decisionState');
  const applyButton = $('#applyDecision');
  const preview = $('#revisionPreview');

  preview.classList.add('hidden');
  applyButton.classList.add('hidden');
  $('#decisionMessage').textContent = '';

  if (!decision) {
    badge.textContent = 'Kein Entscheid';
    badge.className = 'status neutral';
    box.textContent = 'Noch keine Entscheidung.';
    state.textContent = 'Kein Vorschlag';
    return;
  }

  badge.textContent = `${decision.safety_state} · ${decision.action}`;
  badge.className = `status ${decision.safety_state}`;
  const applied = Boolean(decision.applied_at);
  state.textContent = applied ? `Angewandt ${formatDate(decision.applied_at, { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' })}` : 'Nicht angewandt';
  state.className = `pill ${applied ? 'applied' : ''}`;

  box.innerHTML = `
    <strong>${esc(String(decision.action || '').replaceAll('_',' '))}</strong>
    <div>${esc(decision.rationale)}</div>
    <p class="muted">Sicherheit: ${esc(decision.safety_state)} · Confidence: ${Math.round((decision.confidence || 0) * 100)}% · ${esc(decision.engine_version || '')}</p>`;

  const revision = revisionSummary(decision);
  if (revision) {
    preview.classList.remove('hidden');
    preview.innerHTML = `<h3>Vorgeschlagene Planänderung</h3><dl class="facts compact">${revision.lines.map(([k,v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
  }

  if (revision && !applied && decision.safety_state !== 'RED') {
    applyButton.classList.remove('hidden');
  }
}

function renderHistory(decisions) {
  $('#history').innerHTML = decisions.length
    ? decisions.map(d => {
        const applied = d.applied_at ? '<span class="mini-state applied">angewandt</span>' : '<span class="mini-state">offen</span>';
        return `<div class="history-item">
          <span>${esc(formatDate(d.generated_at, { day:'2-digit', month:'2-digit', year:'2-digit' }))}</span>
          <b>${esc(d.safety_state)}</b>
          <span>${esc(String(d.action || '').replaceAll('_',' '))} — ${esc(d.rationale)}</span>
          ${applied}
        </div>`;
      }).join('')
    : '<p class="muted">Noch keine Entscheidungen.</p>';
}

let selectedWeekDay=null;
function filterWeek(){
  const target=$('#weekComparisonDetails');let count=0;
  for(const row of target.querySelectorAll('.comparison-row')){
    const show=!selectedWeekDay||!row.dataset.planDate||row.dataset.planDate===selectedWeekDay;
    row.hidden=!show;if(show)count++;
  }
  for(const b of $('#weekSessions').querySelectorAll('button[data-day]'))b.setAttribute('aria-pressed',String(b.dataset.day===selectedWeekDay));
  $('#weekAllDays').setAttribute('aria-pressed',String(!selectedWeekDay));
  $('#weekFilterStatus').textContent=selectedWeekDay?selectedWeekDay+' · '+count+' Einträge (zusätzliche Einheiten separat sichtbar)':'Alle geplanten und zusätzlichen Einheiten der Woche';
}
function renderWeek(sessions) {
  const end = new Date(weekStart);
  end.setDate(end.getDate() + 6);
  $('#weekRange').textContent = `${formatDate(weekStart, { day:'2-digit', month:'2-digit' })} – ${formatDate(end, { day:'2-digit', month:'2-digit', year:'numeric' })}`;
  if(selectedWeekDay&&(selectedWeekDay<localIsoDate(weekStart)||selectedWeekDay>localIsoDate(end)))selectedWeekDay=null;
  const today=localIsoDate(new Date());
  $('#weekSessions').innerHTML=Array.from({length:7},(_,i)=>{
    const date=new Date(weekStart);date.setDate(date.getDate()+i);const key=localIsoDate(date);
    const planned=sessions.filter(session=>session.local_date===key);
    const titles=planned.map(session=>esc(session.objective)).join(' · ');
    const count=planned.length,complete=planned.filter(session=>session.status==='completed').length;
    return `<button type="button" class="week-day session-tile${key===today?' current-day':''}" data-day="${esc(key)}" aria-pressed="${selectedWeekDay===key}" aria-label="${esc(formatDate(date))}, ${count} geplante Einheiten" title="${titles}">
      <span>${esc(formatDate(date,{weekday:'short'}))}</span><strong>${date.getDate()}.</strong><small>${count?count+' geplant':'Kein Plan'}${complete?' · '+complete+' fertig':''}</small>
    </button>`;
  }).join('');
}
$('#weekSessions').addEventListener('click',event=>{const b=event.target.closest('button[data-day]');if(!b)return;selectedWeekDay=selectedWeekDay===b.dataset.day?null:b.dataset.day;filterWeek();});
$('#weekAllDays').addEventListener('click',()=>{selectedWeekDay=null;filterWeek();});

async function loadWeek() {
  if(Array.from(document.querySelectorAll('.coach-note-form')).some(isDirty))return;
  try {
    const result = await api(`/api/v1/training/week-comparison?from=${encodeURIComponent(localIsoDate(weekStart))}`);
    renderWeek((result.sessions || []).map(record => record.plan));
    renderWeekComparison(result);
    filterWeek();
    if(localIsoDate(weekStart)===localIsoDate(startOfWeek(new Date()))){const s=result.summary||{};$('#todayWeekSummary').textContent=[s.completed_planned_sessions,s.planned_sessions,s.unplanned_sessions].every(Number.isFinite)?s.completed_planned_sessions+' von '+s.planned_sessions+' geplanten Einheiten abgeschlossen · '+s.unplanned_sessions+' zusätzlich.':'Wochenübersicht nicht vollständig verfügbar.';}
  } catch (error) {
    if(localIsoDate(weekStart)===localIsoDate(startOfWeek(new Date())))$('#todayWeekSummary').textContent='Wochenplan nicht verfügbar.';
    $('#weekSessions').innerHTML = `<p class="message error">${esc(error.message)}</p>`;
    $('#weekComparisonSummary').innerHTML = '';
    $('#weekComparisonDetails').innerHTML = '';
    $('#weekFilterStatus').textContent='Wochenplan nicht verfügbar.';
  }
}

function renderPlanImports(imports) {
  const target = $('#planImportHistory');
  if (!imports.length) {
    target.innerHTML = '<p class="muted">Noch kein kanonischer Trainingsplan importiert.</p>';
    return;
  }
  target.innerHTML = imports.map(record => {
    const source = record.producer?.source_ref || record.source_refs?.[0] || '–';
    const importedAt = record.imported_at
      ? formatDate(record.imported_at, { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' })
      : '–';
    return `<article class="plan-import-row">
      <div><span class="mini-state">Revision ${esc(record.revision)}</span><strong>${esc(record.content_hash?.slice(0, 12) || '–')}</strong></div>
      <div><span>Quelle</span><b>${esc(source)}</b></div>
      <div><span>Importiert</span><b>${esc(importedAt)}</b></div>
    </article>`;
  }).join('');
}

async function loadPlanImports() {
  try {
    const result = await api('/api/v1/planning/imports?limit=8');
    renderPlanImports(result.imports || []);
  } catch (error) {
    $('#planImportHistory').innerHTML = `<p class="message error">${esc(error.message)}</p>`;
  }
}

function setCoachReadOnly(enabled) {
  document.body.dataset.role = enabled ? 'coach' : 'athlete';
  for (const selector of ['#profileForm', '#checkinForm', '#sessionForm']) {
    const form = $(selector);
    if (!form) continue;
    for (const control of form.querySelectorAll('input, select, button')) control.disabled = enabled;
  }
  if (enabled) {
    setMessage('#profileMessage', 'Coach-Ansicht: athlete-eigene Profildaten sind schreibgeschützt.');
    setMessage('#checkinMessage', 'Coach-Ansicht: Morning Check bleibt eine athlete-eigene Eingabe.');
    setMessage('#sessionMessage', 'Coach-Ansicht: Session-Abschluss und RPE bleiben athlete-eigene Eingaben.');
  }
}

async function configurePrincipal(me) {
  $('#identity').textContent = me.role === 'coach'
    ? `${me.displayName || me.subject} · Coach`
    : (me.displayName || me.subject);
  setCoachReadOnly(me.role === 'coach');

  const context = $('#coachContext');
  const select = $('#coachAthlete');
  if (me.role !== 'coach') {
    context?.classList.add('hidden');
    return true;
  }

  const { athletes } = await api('/api/v1/coach/athletes');
  if (!athletes.length) throw new Error('coach_has_no_assigned_athletes');

  const requested = targetAthleteId();
  const selected = athletes.find(athlete => athlete.athlete_id === requested);
  if (!selected) {
    const next = new URL(window.location.href);
    next.searchParams.set('athlete', athletes[0].athlete_id);
    window.location.replace(next);
    return false;
  }

  select.innerHTML = athletes.map(athlete =>
    `<option value="${esc(athlete.athlete_id)}">${esc(athlete.display_name || athlete.email || athlete.athlete_id)}</option>`
  ).join('');
  select.value = selected.athlete_id;
  context.classList.remove('hidden');
  select.onchange = () => {
    const next = new URL(window.location.href);
    next.searchParams.set('athlete', select.value);
    window.location.assign(next);
  };
  return true;
}

async function load() {
  try {
    const me = await api('/api/v1/me');
    if (!await configurePrincipal(me)) return;

    const [profileResult, context, training, latest, history, checkin] = await Promise.all([
      api('/api/v1/athlete/profile'),
      api('/api/v1/context'),
      api('/api/v1/training/today'),
      api('/api/v1/adaptation/latest'),
      api('/api/v1/adaptation/history?limit=10'),
      api('/api/v1/checkins/today')
    ]);

    renderProfile(profileResult.profile);

    todaySession = training.session;
    $('#sessionTitle').textContent = todaySession ? todaySession.objective : 'Heute keine Einheit geplant';
    $('#sessionMeta').textContent = todaySession
      ? `${todaySession.session_type} · ${Number(todaySession.planned_duration_min)} min · Ziel-RPE ${todaySession.planned_rpe ?? '–'} · v${todaySession.version}`
      : 'Der Mikrozyklus enthält für heute keine aktive Session.';

    const facts = [
      ['Ziel', context.active_goal?.description || '–'],
      ['Wettkampf', context.next_competition ? `${context.next_competition.name} · ${String(context.next_competition.competition_date).slice(0,10)}` : '–'],
      ['Saison', context.season ? `${context.season.name || context.season.id} · v${context.season.version}` : '–'],
      ['Mesoziel', context.mesocycle ? `${context.mesocycle.primary_adaptation} · v${context.mesocycle.version}` : '–'],
      ['Mikrofokus', context.microcycle ? `${context.microcycle.focus} · v${context.microcycle.version}` : '–']
    ];
    $('#context').innerHTML = facts.map(([k,v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');

    renderDecision(latest.decision);
    $('#todayDecisionSummary').textContent=latest.decision?(latest.decision.applied_at?'Letzte Entscheidung angewandt.':'Eine Entscheidung liegt vor. Details und Status unter Adaptation.'):'Noch keine Entscheidung vorhanden.';
    renderHistory(history.decisions || []);
    if (checkin.checkin) setMessage('#checkinMessage', 'Morning Check für heute ist gespeichert.');
    await Promise.all([loadWeek(), loadPlanImports()]);
  } catch (error) {
    document.body.innerHTML = `<main class="shell"><section class="card"><h1>Zugriff nicht möglich</h1><p>${esc(error.message)}</p></section></main>`;
  }
}

$('#planImportForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const textarea = $('#planImportJson');
  let bundle;
  try {
    bundle = JSON.parse(textarea.value);
  } catch {
    return setMessage('#planImportMessage', 'Das JSON ist syntaktisch ungültig.', false);
  }

  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await api('/api/v1/planning/import', {
      method: 'POST',
      body: JSON.stringify(bundle)
    });
    saved($('#planImportForm'));
    const record = result.imported;
    const state = record.disposition === 'unchanged'
      ? `bereits als Revision ${record.revision} vorhanden`
      : `als Revision ${record.revision} importiert`;
    setMessage('#planImportMessage', `Plan ${state} · SHA-256 ${record.content_hash.slice(0, 12)}…`);
    await Promise.all([loadPlanImports(), loadWeek()]);
  } catch (error) {
    setMessage('#planImportMessage', error.message, false);
  } finally {
    button.disabled = false;
  }
});

$('#profileForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const f = new FormData(event.currentTarget);
  const physiologyContext = String(f.get('physiology_context') || '').trim();
  const symptoms = String(f.get('physiology_symptoms') || '').split(',').map(v => v.trim()).filter(Boolean);
  const payload = {
    profile_version: activeProfile?.profile_version || 1,
    sport: String(f.get('sport') || '').trim(),
    discipline: String(f.get('discipline') || '').trim(),
    age_band: f.get('age_band'),
    training_age_years: numberOrNull(f.get('training_age_years')),
    sex_at_birth: String(f.get('sex_at_birth') || '') || null,
    availability: {
      sessions_per_week: Number(f.get('sessions_per_week')),
      weekday_minutes: numberOrNull(f.get('weekday_minutes'))
    },
    equipment: activeProfile?.equipment || [],
    performance_history: activeProfile?.performance_history || [],
    health_constraints: activeProfile?.health_constraints || [],
    preferences: activeProfile?.preferences || {},
    optional_sex_specific_context: physiologyContext ? { context: physiologyContext, symptoms } : null
  };

  try {
    const result = await api('/api/v1/athlete/profile', { method:'PUT', body: JSON.stringify(payload) });
    saved($('#profileForm'));
    renderProfile(result.profile);
    setMessage('#profileMessage', `Profil Version ${result.profile.profile_version} gespeichert.`);
  } catch (error) {
    setMessage('#profileMessage', error.message, false);
  }
});

$('#checkinForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const f = new FormData(event.currentTarget);
  const number = (name) => numberOrNull(f.get(name));
  const symptoms = String(f.get('illness_symptoms') || '').split(',').map(v=>v.trim()).filter(Boolean);
  try {
    await api('/api/v1/checkins', {
      method:'POST',
      body: JSON.stringify({
        sleep_duration_min:number('sleep_duration_min'),
        sleep_quality_1_5:number('sleep_quality_1_5'),
        fatigue_1_5:number('fatigue_1_5'),
        soreness_1_5:number('soreness_1_5'),
        stress_1_5:number('stress_1_5'),
        motivation_1_5:number('motivation_1_5'),
        pain_0_10:number('pain_0_10'),
        pain_locations:[],
        illness_symptoms:symptoms,
        objective_metrics:[]
      })
    });
    saved($('#checkinForm'));
    setMessage('#checkinMessage','Gespeichert. Adaptation wird erst beim expliziten Auswerten/Session-Abschluss angestoßen.');
  } catch (error) {
    setMessage('#checkinMessage', error.message, false);
  }
});

$('#sessionForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!todaySession) return setMessage('#sessionMessage','Keine geplante Session für heute vorhanden.',false);
  const f = new FormData(event.currentTarget);
  const now = new Date();
  const duration = Number(f.get('duration_min'));
  const started = new Date(now.getTime() - duration * 60000);
  try {
    await api(`/api/v1/sessions/${encodeURIComponent(todaySession.id)}/complete`, {
      method:'POST',
      body: JSON.stringify({
        started_at: started.toISOString(),
        completed_at: now.toISOString(),
        duration_min: duration,
        session_rpe: Number(f.get('session_rpe')),
        expectation_match: f.get('expectation_match'),
        completion_status: f.get('completion_status'),
        pain_0_10: f.get('pain_0_10') === '' ? null : Number(f.get('pain_0_10')),
        pain_during: f.get('pain_0_10') === '' ? null : Number(f.get('pain_0_10')),
        pain_after: null,
        comment: String(f.get('comment') || ''),
        deviations: [...event.currentTarget.querySelectorAll('input[name="deviations"]:checked')].map(input => input.value)
      })
    });
    saved($('#sessionForm'));
    setMessage('#sessionMessage','Session gespeichert; keine automatische Adaptation ausgelöst. Bei Bedarf unter Adaptation fortfahren.');
    await load();
  } catch (error) {
    setMessage('#sessionMessage',error.message,false);
  }
});

$('#weekComparisonDetails').addEventListener('submit', async (event) => {
  const form = event.target.closest('.coach-note-form');
  if (!form) return;
  event.preventDefault();
  const completedSessionId = form.dataset.completedSessionId;
  const data = new FormData(form);
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api(`/api/v1/completed-sessions/${encodeURIComponent(completedSessionId)}/coach-note`, {
      method:'PUT',
      body:JSON.stringify({ note: String(data.get('note') || '') })
    });
    saved(form);
    setMessage('#weekNoteMessage', 'Coach-Notiz separat gespeichert.');
    if(allowDiscard(document.querySelectorAll('.coach-note-form')))await loadWeek();
  } catch (error) {
    setMessage('#weekNoteMessage', error.message, false);
  } finally {
    button.disabled = false;
  }
});

$('#applyDecision').addEventListener('click', async () => {
  const decision = latestDecision;
  const revision = revisionSummary(decision);
  if (!decision || !revision || decision.applied_at) return;

  const patchText = revision.lines.slice(2).map(([k,v]) => `${k}: ${v}`).join('\n');
  const confirmed = window.confirm(`Adaptationsvorschlag auf Session ${revision.command.entity_id} anwenden?\n\n${patchText}\n\nDie Planversion wird auditierbar erhöht.`);
  if (!confirmed) return;

  const button = $('#applyDecision');
  button.disabled = true;
  try {
    const result = await api(`/api/v1/adaptation/${encodeURIComponent(decision.adaptation_decision_id)}/apply`, { method:'POST', body:'{}' });
    setMessage('#decisionMessage', `Angewandt: Session ${result.revision.session_id} v${result.revision.prior_version} → v${result.revision.new_version}.`);
    await load();
  } catch (error) {
    setMessage('#decisionMessage', error.message, false);
  } finally {
    button.disabled = false;
  }
});

$('#downloadDataExport').addEventListener('click', async () => {
  const button = $('#downloadDataExport');
  button.disabled = true;
  try {
    const dataExport = await api('/api/v1/data/export');
    const blob = new Blob([JSON.stringify(dataExport, null, 2)], { type:'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `sport-athlete-data-export-${localIsoDate(new Date())}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    const counts = dataExport.manifest?.record_counts || {};
    const total = Object.values(counts).reduce((sum, value) => sum + Number(value || 0), 0);
    setMessage('#dataExportMessage', `Export erstellt · ${total} Datensätze/Einträge · Provider-Rohdateien nicht enthalten.`);
  } catch (error) {
    setMessage('#dataExportMessage', error.message, false);
  } finally {
    button.disabled = false;
  }
});

$('#weekPrev').addEventListener('click', () => {if(allowDiscard(document.querySelectorAll('.coach-note-form')))shiftWeek(-7);});
$('#weekNext').addEventListener('click', () => {if(allowDiscard(document.querySelectorAll('.coach-note-form')))shiftWeek(7);});
$('#weekToday').addEventListener('click', () => {
  if(!allowDiscard(document.querySelectorAll('.coach-note-form')))return;
  weekStart = startOfWeek(new Date());
  loadWeek();
});

load();
