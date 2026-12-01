const config = window.MATHESIS_CONFIG || {};
const authView = document.querySelector('#auth-view');
const dashboardView = document.querySelector('#dashboard-view');
const authMessage = document.querySelector('#auth-message');
const incomingUrl = new URL(window.location.href);
const callbackUrl = incomingUrl.hash.startsWith('#')
  ? incomingUrl.hash.slice(1)
  : incomingUrl.search.slice(1);
let recoveryMode = ['recovery', 'invite'].includes(new URLSearchParams(callbackUrl).get('type'));

// Credentials never belong in URLs. Remove accidental email/password query values immediately.
if (incomingUrl.searchParams.has('email') || incomingUrl.searchParams.has('password')) {
  incomingUrl.searchParams.delete('email');
  incomingUrl.searchParams.delete('password');
  history.replaceState(history.state, '', incomingUrl.pathname + incomingUrl.search + incomingUrl.hash);
}

// Supabase's publishable/anon key is intentionally public. Keep secret and service-role keys server-side.
if (!config.supabaseUrl || !config.supabaseAnonKey) {
  setMessage(authMessage, 'Add your Supabase project URL and publishable key to .env to enable sign-in.', 'error');
} else if (typeof window.supabase?.createClient !== 'function') {
  setMessage(authMessage, 'The sign-in service could not load. Refresh the page and try again.', 'error');
}
const supabase = config.supabaseUrl && config.supabaseAnonKey && typeof window.supabase?.createClient === 'function'
  ? window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  })
  : null;

document.querySelector('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!supabase) return setMessage(authMessage, 'The sign-in service is unavailable. Refresh the page and try again.', 'error');
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  setMessage(authMessage, 'Signing in…', '');
  const { error } = await supabase.auth.signInWithPassword({
    email: document.querySelector('#email').value.trim(),
    password: document.querySelector('#password').value,
  });
  button.disabled = false;
  if (error) return setMessage(authMessage, explainSignInError(error), 'error');
  setMessage(authMessage, '', '');
});

document.querySelector('#forgot-password').addEventListener('click', async () => {
  if (!supabase) return;
  const email = document.querySelector('#email').value.trim();
  if (!email) return setMessage(authMessage, 'Enter your email address first, then request a reset link.', 'error');
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/` });
  setMessage(authMessage, error ? explainResetError(error) : 'If that account exists, a password reset link is on its way.', error ? 'error' : 'success');
});

const learningDialog = document.querySelector('#learning-dialog');
const learningNav = document.querySelector('#learning-nav');
const learningList = document.querySelector('#learning-path-list');
const learningMessage = document.querySelector('#learning-message');
const pathForm = document.querySelector('#path-form');
const entityForm = document.querySelector('#entity-form');
const subjectList = document.querySelector('#subject-list');
const topicList = document.querySelector('#topic-list');
let editingPathId = null;
let currentPath = null;
let currentSubject = null;
let activeLearningLevel = 'paths';
let editingEntity = null;

learningNav.addEventListener('click', async (event) => {
  event.preventDefault();
  learningNav.classList.add('active');
  document.querySelector('.nav-item[href="#dashboard"]').classList.remove('active');
  learningDialog.showModal();
  showPathList();
  await loadLearningPaths();
});

document.querySelector('#close-learning').addEventListener('click', () => learningDialog.close());
learningDialog.addEventListener('close', () => {
  learningNav.classList.remove('active');
  document.querySelector('.nav-item[href="#dashboard"]').classList.add('active');
});
document.querySelector('#new-path').addEventListener('click', () => showPathForm());
document.querySelector('#cancel-path').addEventListener('click', showPathList);
document.querySelector('#learning-back').addEventListener('click', learningBack);
document.querySelector('#new-subject').addEventListener('click', () => showEntityForm('subject'));
document.querySelector('#new-topic').addEventListener('click', () => showEntityForm('topic'));
document.querySelector('#cancel-entity').addEventListener('click', returnToLearningList);

learningDialog.addEventListener('click', (event) => {
  if (event.target === learningDialog) learningDialog.close();
});

document.querySelector('#path-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const saveButton = document.querySelector('#save-path');
  saveButton.disabled = true;
  const formMessage = document.querySelector('#path-form-message');
  setMessage(formMessage, editingPathId ? 'Saving changes…' : 'Creating path…', '');
  const payload = {
    name: document.querySelector('#path-name').value,
    category: document.querySelector('#path-category').value,
    description: document.querySelector('#path-description').value,
    status: document.querySelector('#path-status').value,
  };
  try {
    const response = await authenticatedFetch(
      editingPathId ? `/api/learning-paths/${editingPathId}` : '/api/learning-paths',
      { method: editingPathId ? 'PATCH' : 'POST', body: JSON.stringify(payload) },
    );
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The path could not be saved.');
    showPathList();
    await loadLearningPaths();
    await showDashboard();
  } catch (error) {
    setMessage(formMessage, error.message || 'The path could not be saved.', 'error');
  } finally {
    saveButton.disabled = false;
  }
});

learningList.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const path = button.closest('[data-path-id]');
  if (!path) return;
  if (button.dataset.action === 'open') {
    currentPath = JSON.parse(path.dataset.path);
    await loadSubjects();
    return;
  }
  if (button.dataset.action === 'edit') {
    const data = JSON.parse(path.dataset.path);
    showPathForm(data);
    return;
  }
  if (button.dataset.action === 'delete' && window.confirm('Delete this learning path? Its subjects and topics will also be removed.')) {
    button.disabled = true;
    try {
      const response = await authenticatedFetch(`/api/learning-paths/${path.dataset.pathId}`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'The path could not be deleted.');
      await loadLearningPaths();
      await showDashboard();
    } catch (error) {
      setMessage(learningMessage, error.message || 'The path could not be deleted.', 'error');
    } finally {
      button.disabled = false;
    }
  }
});

subjectList.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  const row = button?.closest('[data-subject-id]');
  if (!button || !row) return;
  const subject = JSON.parse(row.dataset.subject);
  if (button.dataset.action === 'open') {
    currentSubject = subject;
    await loadTopics();
  } else if (button.dataset.action === 'edit') {
    showEntityForm('subject', subject);
  } else if (button.dataset.action === 'delete' && window.confirm('Delete this subject and all of its topics?')) {
    await deleteEntity(`/api/subjects/${subject.id}`, button, loadSubjects, 'Subject');
  }
});

topicList.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  const row = button?.closest('[data-topic-id]');
  if (!button || !row) return;
  const topic = JSON.parse(row.dataset.topic);
  if (button.dataset.action === 'edit') {
    showEntityForm('topic', topic);
  } else if (button.dataset.action === 'delete' && window.confirm('Delete this topic?')) {
    await deleteEntity(`/api/topics/${topic.id}`, button, loadTopics, 'Topic');
  }
});

entityForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const saveButton = document.querySelector('#save-entity');
  saveButton.disabled = true;
  const message = document.querySelector('#entity-form-message');
  setMessage(message, 'Saving…', '');
  const type = editingEntity.type;
  const payload = { name: document.querySelector('#entity-name').value };
  if (type === 'subject') payload.description = document.querySelector('#entity-description').value;
  if (type === 'topic') payload.status = document.querySelector('#entity-status').value;
  const url = editingEntity.id
    ? `/api/${type === 'subject' ? 'subjects' : 'topics'}/${editingEntity.id}`
    : type === 'subject'
      ? `/api/learning-paths/${currentPath.id}/subjects`
      : `/api/subjects/${currentSubject.id}/topics`;
  try {
    const response = await authenticatedFetch(url, { method: editingEntity.id ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `The ${type} could not be saved.`);
    returnToLearningList();
    if (type === 'subject') await loadSubjects(); else await loadTopics();
    await showDashboard();
  } catch (error) {
    setMessage(message, error.message || `The ${type} could not be saved.`, 'error');
  } finally {
    saveButton.disabled = false;
  }
});

async function deleteEntity(url, button, reload, type) {
  button.disabled = true;
  try {
    const response = await authenticatedFetch(url, { method: 'DELETE' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `${type} could not be deleted.`);
    await reload();
    await showDashboard();
  } catch (error) {
    const target = type === 'Subject' ? document.querySelector('#subject-message') : document.querySelector('#topic-message');
    setMessage(target, error.message || `${type} could not be deleted.`, 'error');
  } finally {
    button.disabled = false;
  }
}

async function authenticatedFetch(url, options = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Your session expired. Sign in again to continue.');
  return fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
}

async function loadLearningPaths() {
  setMessage(learningMessage, 'Loading your paths…', '');
  try {
    const response = await authenticatedFetch('/api/learning-paths');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Your paths could not be loaded.');
    renderLearningPaths(data.paths);
    setMessage(learningMessage, '', '');
  } catch (error) {
    setMessage(learningMessage, error.message || 'Your paths could not be loaded.', 'error');
  }
}

function renderLearningPaths(paths) {
  learningList.replaceChildren();
  document.querySelector('#learning-empty').hidden = paths.length > 0;
  paths.forEach((path, index) => {
    const row = document.createElement('article');
    row.className = 'learning-path-item';
    row.dataset.pathId = path.id;
    row.dataset.path = JSON.stringify(path);
    const marker = document.createElement('span');
    marker.className = `path-marker marker-${index % 4}`;
    marker.textContent = ['◌', '⌘', '✳', '◍'][index % 4];
    const info = document.createElement('div');
    info.className = 'learning-path-info';
    const name = document.createElement('strong');
    name.textContent = path.name;
    const description = document.createElement('p');
    description.textContent = path.description || 'No description yet.';
    const meta = document.createElement('span');
    meta.className = 'learning-path-meta';
    meta.textContent = `${path.category || 'General'} · ${path.status}`;
    info.append(name, description, meta);
    const actions = document.createElement('div');
    actions.className = 'learning-path-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'secondary-button';
    edit.dataset.action = 'edit';
    edit.textContent = 'Edit';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'secondary-button';
    open.dataset.action = 'open';
    open.textContent = 'Open';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'small-danger';
    remove.dataset.action = 'delete';
    remove.textContent = 'Delete';
    actions.append(open, edit, remove);
    row.append(marker, info, actions);
    learningList.append(row);
  });
}

function showPathList() {
  editingPathId = null;
  currentPath = null;
  pathForm.reset();
  entityForm.hidden = true;
  document.querySelector('#learning-list-view').hidden = false;
  document.querySelector('#subject-view').hidden = true;
  document.querySelector('#topic-view').hidden = true;
  pathForm.hidden = true;
  activeLearningLevel = 'paths';
  document.querySelector('#learning-back').hidden = true;
  document.querySelector('#learning-title').textContent = 'My learning';
  document.querySelector('#path-form-message').textContent = '';
}

function showPathForm(path = null) {
  editingPathId = path?.id || null;
  document.querySelector('#learning-list-view').hidden = true;
  document.querySelector('#subject-view').hidden = true;
  document.querySelector('#topic-view').hidden = true;
  entityForm.hidden = true;
  pathForm.hidden = false;
  document.querySelector('#learning-back').hidden = false;
  document.querySelector('#learning-title').textContent = editingPathId ? 'Edit learning path' : 'New learning path';
  document.querySelector('#path-name').value = path?.name || '';
  document.querySelector('#path-category').value = path?.category || '';
  document.querySelector('#path-description').value = path?.description || '';
  document.querySelector('#path-status').value = path?.status || 'active';
  document.querySelector('#path-form-message').textContent = '';
  document.querySelector('#path-name').focus();
}

async function loadSubjects() {
  activeLearningLevel = 'subjects';
  document.querySelector('#learning-title').textContent = currentPath?.name || 'Subjects';
  document.querySelector('#learning-back').hidden = false;
  document.querySelector('#learning-list-view').hidden = true;
  document.querySelector('#topic-view').hidden = true;
  document.querySelector('#subject-view').hidden = false;
  document.querySelector('#selected-path-name').textContent = `Subjects in ${currentPath?.name || 'this path'}`;
  setMessage(document.querySelector('#subject-message'), 'Loading subjects…', '');
  try {
    const response = await authenticatedFetch(`/api/learning-paths/${currentPath.id}/subjects`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Subjects could not be loaded.');
    renderSubjects(data.subjects);
    setMessage(document.querySelector('#subject-message'), '', '');
  } catch (error) {
    setMessage(document.querySelector('#subject-message'), error.message || 'Subjects could not be loaded.', 'error');
  }
}

function renderSubjects(subjects) {
  subjectList.replaceChildren();
  document.querySelector('#subject-empty').hidden = subjects.length > 0;
  subjects.forEach((subject, index) => {
    const row = createEntityRow(subject, 'subject', index);
    const actions = row.querySelector('.learning-path-actions');
    const open = document.createElement('button');
    open.type = 'button'; open.className = 'secondary-button'; open.dataset.action = 'open'; open.textContent = 'Topics';
    actions.prepend(open);
    subjectList.append(row);
  });
}

async function loadTopics() {
  activeLearningLevel = 'topics';
  document.querySelector('#learning-title').textContent = currentSubject?.name || 'Topics';
  document.querySelector('#learning-back').hidden = false;
  document.querySelector('#learning-list-view').hidden = true;
  document.querySelector('#subject-view').hidden = true;
  document.querySelector('#topic-view').hidden = false;
  document.querySelector('#selected-subject-name').textContent = `Topics in ${currentSubject?.name || 'this subject'}`;
  setMessage(document.querySelector('#topic-message'), 'Loading topics…', '');
  try {
    const response = await authenticatedFetch(`/api/subjects/${currentSubject.id}/topics`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Topics could not be loaded.');
    renderTopics(data.topics);
    setMessage(document.querySelector('#topic-message'), '', '');
  } catch (error) {
    setMessage(document.querySelector('#topic-message'), error.message || 'Topics could not be loaded.', 'error');
  }
}

function renderTopics(topics) {
  topicList.replaceChildren();
  document.querySelector('#topic-empty').hidden = topics.length > 0;
  topics.forEach((topic, index) => {
    const row = createEntityRow(topic, 'topic', index);
    const status = document.createElement('span');
    status.className = `path-status status-${topic.status}`;
    status.textContent = topic.status;
    row.querySelector('.learning-path-info').append(status);
    topicList.append(row);
  });
}

function createEntityRow(entity, type, index) {
  const row = document.createElement('article');
  row.className = 'learning-path-item';
  row.dataset[`${type}Id`] = entity.id;
  row.dataset[type] = JSON.stringify(entity);
  const marker = document.createElement('span');
  marker.className = `path-marker marker-${index % 4}`;
  marker.textContent = type === 'subject' ? '⌘' : '◌';
  const info = document.createElement('div');
  info.className = 'learning-path-info';
  const name = document.createElement('strong'); name.textContent = entity.name;
  info.append(name);
  if (type === 'subject') {
    const description = document.createElement('p'); description.textContent = entity.description || 'No description yet.'; info.append(description);
  }
  const actions = document.createElement('div'); actions.className = 'learning-path-actions';
  for (const [action, label, className] of [['edit', 'Edit', 'secondary-button'], ['delete', 'Delete', 'small-danger']]) {
    const button = document.createElement('button'); button.type = 'button'; button.dataset.action = action; button.className = className; button.textContent = label; actions.append(button);
  }
  row.append(marker, info, actions);
  return row;
}

function showEntityForm(type, entity = null) {
  editingEntity = { type, id: entity?.id || null };
  document.querySelector('#learning-list-view').hidden = true;
  document.querySelector('#subject-view').hidden = true;
  document.querySelector('#topic-view').hidden = true;
  pathForm.hidden = true;
  entityForm.hidden = false;
  document.querySelector('#learning-back').hidden = false;
  document.querySelector('#learning-title').textContent = `${entity ? 'Edit' : 'New'} ${type}`;
  document.querySelector('#entity-name-label').textContent = type === 'topic' ? 'Topic name' : 'Subject name';
  document.querySelector('#entity-name').maxLength = type === 'topic' ? 180 : 120;
  document.querySelector('#entity-name').value = entity?.name || '';
  document.querySelector('#entity-description-wrap').hidden = type !== 'subject';
  document.querySelector('#entity-description').value = entity?.description || '';
  document.querySelector('#entity-status-wrap').hidden = type !== 'topic';
  document.querySelector('#entity-status').value = entity?.status || 'pending';
  document.querySelector('#save-entity').textContent = entity ? 'Save changes' : `Add ${type}`;
  document.querySelector('#entity-form-message').textContent = '';
  document.querySelector('#entity-name').focus();
}

function returnToLearningList() {
  entityForm.reset();
  entityForm.hidden = true;
  if (activeLearningLevel === 'subjects') {
    document.querySelector('#subject-view').hidden = false;
    document.querySelector('#learning-list-view').hidden = true;
    document.querySelector('#topic-view').hidden = true;
    document.querySelector('#learning-title').textContent = currentPath?.name || 'Subjects';
  } else {
    document.querySelector('#topic-view').hidden = false;
    document.querySelector('#learning-list-view').hidden = true;
    document.querySelector('#subject-view').hidden = true;
    document.querySelector('#learning-title').textContent = currentSubject?.name || 'Topics';
  }
}

function learningBack() {
  if (!entityForm.hidden) return returnToLearningList();
  if (!pathForm.hidden) return showPathList();
  if (activeLearningLevel === 'topics') return loadSubjects();
  showPathList();
  loadLearningPaths();
}

document.querySelector('#reset-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!supabase) return;
  const password = document.querySelector('#new-password').value;
  if (password !== document.querySelector('#confirm-password').value) {
    return setMessage(document.querySelector('#reset-message'), 'Those passwords don’t match yet.', 'error');
  }
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  const { error } = await supabase.auth.updateUser({ password });
  button.disabled = false;
  if (error) return setMessage(document.querySelector('#reset-message'), 'We couldn’t update the password. Request a fresh reset link and try again.', 'error');
  setMessage(document.querySelector('#reset-message'), 'Password updated. Taking you to your dashboard…', 'success');
  window.setTimeout(showDashboard, 700);
});

document.querySelector('#sign-out').addEventListener('click', async () => {
  if (!supabase) return;
  await supabase.auth.signOut();
  showLogin();
});

const profileDialog = document.querySelector('#profile-dialog');
document.querySelector('#edit-profile').addEventListener('click', async () => {
  profileDialog.showModal();
  document.querySelector('#password-change-form').reset();
  setMessage(document.querySelector('#password-change-message'), '', '');
  setMessage(document.querySelector('#profile-message'), 'Loading profile…', '');
  try {
    const response = await authenticatedFetch('/api/profile');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Profile could not be loaded.');
    document.querySelector('#profile-email-input').value = document.querySelector('#profile-email').textContent;
    document.querySelector('#profile-full-name').value = data.profile.full_name || '';
    const timezoneSelect = document.querySelector('#profile-timezone');
    const timezone = data.profile.timezone || 'Asia/Kolkata';
    if (![...timezoneSelect.options].some((option) => option.value === timezone)) {
      const savedTimezone = new Option(timezone, timezone);
      timezoneSelect.add(savedTimezone, 0);
    }
    timezoneSelect.value = timezone;
    setMessage(document.querySelector('#profile-message'), '', '');
  } catch (error) {
    setMessage(document.querySelector('#profile-message'), error.message || 'Profile could not be loaded.', 'error');
  }
});

document.querySelector('#close-profile').addEventListener('click', () => profileDialog.close());
document.querySelector('#cancel-profile').addEventListener('click', () => profileDialog.close());
profileDialog.addEventListener('close', () => document.querySelector('#password-change-form').reset());
profileDialog.addEventListener('click', (event) => {
  if (event.target === profileDialog) profileDialog.close();
});

document.querySelector('#profile-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = document.querySelector('#save-profile');
  button.disabled = true;
  const message = document.querySelector('#profile-message');
  setMessage(message, 'Saving profile…', '');
  try {
    const response = await authenticatedFetch('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify({
        full_name: document.querySelector('#profile-full-name').value,
        timezone: document.querySelector('#profile-timezone').value,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Profile could not be saved.');
    profileDialog.close();
    await showDashboard();
  } catch (error) {
    setMessage(message, error.message || 'Profile could not be saved.', 'error');
  } finally {
    button.disabled = false;
  }
});

document.querySelector('#password-change-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = document.querySelector('#change-password');
  const message = document.querySelector('#password-change-message');
  const currentPassword = document.querySelector('#current-password').value;
  const newPassword = document.querySelector('#profile-new-password').value;
  const confirmPassword = document.querySelector('#profile-confirm-password').value;
  if (newPassword.length < 8) return setMessage(message, 'Use at least 8 characters for your new password.', 'error');
  if (newPassword !== confirmPassword) return setMessage(message, 'The new passwords do not match.', 'error');
  if (newPassword === currentPassword) return setMessage(message, 'Choose a new password that differs from your current one.', 'error');
  if (!supabase) return setMessage(message, 'The sign-in service is unavailable. Refresh the page and try again.', 'error');

  button.disabled = true;
  setMessage(message, 'Updating password…', '');
  try {
    const { error } = await supabase.auth.updateUser({ password: newPassword, current_password: currentPassword });
    if (error) throw error;
    form.reset();
    setMessage(message, 'Your password has been updated.', 'success');
  } catch (error) {
    setMessage(message, 'Password could not be updated. Check your current password and try again.', 'error');
  } finally {
    button.disabled = false;
  }
});

if (supabase) {
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY' && session) {
      recoveryMode = true;
      clearAuthCallbackFromAddressBar();
      window.setTimeout(showPasswordReset, 0);
    }
    else if (event === 'SIGNED_IN' && session) {
      if (recoveryMode) clearAuthCallbackFromAddressBar();
      window.setTimeout(recoveryMode ? showPasswordReset : showDashboard, 0);
    }
    else if (event === 'SIGNED_OUT') window.setTimeout(showLogin, 0);
  });
  const { data: { session } } = await supabase.auth.getSession();
  if (recoveryMode && session) {
    clearAuthCallbackFromAddressBar();
    showPasswordReset();
  }
  else if (session) await showDashboard();
  else showLogin();
}

function showLogin() {
  document.querySelector('#login-form-wrap').hidden = false;
  document.querySelector('#reset-form-wrap').hidden = true;
  dashboardView.hidden = true;
  authView.hidden = false;
}

function showPasswordReset() {
  document.querySelector('#login-form-wrap').hidden = true;
  document.querySelector('#reset-form-wrap').hidden = false;
  dashboardView.hidden = true;
  authView.hidden = false;
}

function clearAuthCallbackFromAddressBar() {
  history.replaceState(history.state, '', window.location.pathname);
}

async function showDashboard() {
  if (!supabase) return showLogin();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return showLogin();
  authView.hidden = true;
  dashboardView.hidden = false;
  const date = new Date();
  document.querySelector('#today-date').textContent = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
  const response = await fetch('/api/dashboard', { headers: { Authorization: `Bearer ${session.access_token}` } });
  const data = await response.json();
  if (!response.ok) {
    setMessage(document.querySelector('#dashboard-message'), data.error || 'Could not load your dashboard.', 'error');
    return;
  }
  const name = data.display_name || 'Learner';
  document.querySelector('#welcome-name').textContent = name.split(' ')[0];
  document.querySelector('#profile-name').textContent = name;
  document.querySelector('#profile-email').textContent = data.email;
  document.querySelector('#avatar-initials').textContent = name.trim().charAt(0).toUpperCase();
  document.querySelector('#path-count').textContent = data.path_count;
  document.querySelector('#topic-count').textContent = `${data.completed_topics} / ${data.total_topics}`;
  document.querySelector('#progress-number').textContent = data.overall_progress;
  document.querySelector('#progress-bar').style.width = `${data.overall_progress}%`;
  document.querySelector('#path-counter').textContent = `${data.path_count} ${data.path_count === 1 ? 'path' : 'paths'}`;
  renderPaths(data.paths);
}

function renderPaths(paths) {
  const list = document.querySelector('#paths-list');
  list.replaceChildren();
  document.querySelector('#empty-paths').hidden = paths.length > 0;
  paths.slice(0, 5).forEach((path, index) => {
    const row = document.createElement('div');
    row.className = 'path-row';
    const marker = document.createElement('span');
    marker.className = `path-marker marker-${index % 4}`;
    marker.textContent = ['◌', '⌘', '✳', '◍'][index % 4];
    const copy = document.createElement('div');
    copy.className = 'path-copy';
    const title = document.createElement('strong');
    title.textContent = path.name;
    const meta = document.createElement('span');
    meta.textContent = path.category || 'Learning path';
    copy.append(title, meta);
    const badge = document.createElement('span');
    badge.className = `path-status status-${path.status || 'active'}`;
    badge.textContent = (path.status || 'active').replaceAll('_', ' ');
    row.append(marker, copy, badge);
    list.append(row);
  });
}

function setMessage(element, message, kind) {
  element.textContent = message;
  element.className = `message ${kind}`;
}

function explainSignInError(error) {
  const detail = String(error.message || '').toLowerCase();
  if (detail.includes('invalid login credentials')) {
    return 'Supabase did not accept that email and password. Check Authentication → Users to confirm the invite was sent. If you have not set a password yet, use Forgot password? and open the email link.';
  }
  if (detail.includes('email not confirmed')) {
    return 'This email is not confirmed yet. Open the Supabase invitation or confirmation email first, then try signing in again.';
  }
  if (detail.includes('invalid api key') || detail.includes('apikey')) {
    return 'Supabase rejected the project key. Check that SUPABASE_ANON_KEY in .env contains the project publishable key, then restart Flask.';
  }
  if (detail.includes('failed to fetch') || detail.includes('network')) {
    return 'The browser could not reach Supabase. Check your internet connection and the SUPABASE_URL in .env, then restart Flask.';
  }
  return error.message || 'Sign-in failed. Please try again.';
}

function explainResetError(error) {
  const detail = String(error.message || '').toLowerCase();
  if (detail.includes('rate limit') || detail.includes('too many requests') || detail.includes('over_email_send_rate_limit')) {
    return 'Supabase’s email limit was reached. Wait an hour before requesting another link; repeated requests will not speed it up.';
  }
  if (detail.includes('not authorized') || detail.includes('email_address_not_authorized')) {
    return 'Supabase’s built-in email service only sends to addresses on your Supabase organization team. Use a team email for testing or configure custom SMTP.';
  }
  if (detail.includes('redirect') || detail.includes('url not allowed')) {
    return 'Supabase blocked the return address. In Authentication → URL Configuration, add http://127.0.0.1:5000/ to Redirect URLs.';
  }
  return error.message || 'Supabase could not send the reset email. Check the Auth logs in your Supabase dashboard.';
}

const journalDialog = document.querySelector('#journal-dialog');
const analyticsDialog = document.querySelector('#analytics-dialog');
let journalEntries = [];
let journalEditingId = null;
let journalPaths = [];
let journalSubjects = [];
const analyticsCharts = {};

for (const [navId, dialog, loader] of [
  ['journal-nav', journalDialog, loadJournal],
  ['analytics-nav', analyticsDialog, loadAnalytics],
]) {
  const nav = document.querySelector(`#${navId}`);
  nav.addEventListener('click', async (event) => {
    event.preventDefault();
    document.querySelectorAll('.sidebar .nav-item').forEach((item) => item.classList.remove('active'));
    nav.classList.add('active');
    dialog.showModal();
    try { await loader(); } catch (error) { setMessage(dialog.querySelector('.message'), error.message, 'error'); }
  });
  dialog.addEventListener('close', () => {
    nav.classList.remove('active');
    document.querySelector('.nav-item[href="#dashboard"]').classList.add('active');
  });
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
}

document.querySelectorAll('[data-close-dialog]').forEach((button) => {
  button.addEventListener('click', () => document.querySelector(`#${button.dataset.closeDialog}`).close());
});

document.querySelector('#new-journal-entry').addEventListener('click', async () => {
  journalEditingId = null;
  document.querySelector('#journal-form').reset();
  document.querySelector('#journal-date').value = localDateInput();
  document.querySelector('#journal-list-view').hidden = true;
  document.querySelector('#journal-form').hidden = false;
  document.querySelector('#journal-title-input').focus();
  await loadJournalOptions();
});
document.querySelector('#cancel-journal').addEventListener('click', showJournalList);
document.querySelector('#journal-path').addEventListener('change', () => updateJournalSubjects());
document.querySelector('#journal-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = document.querySelector('#save-journal'); button.disabled = true;
  const payload = {
    title: document.querySelector('#journal-title-input').value,
    entry_date: document.querySelector('#journal-date').value,
    learning_path_id: document.querySelector('#journal-path').value || null,
    subject_id: document.querySelector('#journal-subject').value || null,
    what_learned: document.querySelector('#journal-learned').value,
    notes: document.querySelector('#journal-notes').value,
  };
  try {
    const response = await authenticatedFetch(journalEditingId ? `/api/journal/${journalEditingId}` : '/api/journal', {
      method: journalEditingId ? 'PATCH' : 'POST', body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The journal entry could not be saved.');
    showJournalList(); await loadJournal();
  } catch (error) { setMessage(document.querySelector('#journal-form-message'), error.message, 'error'); }
  finally { button.disabled = false; }
});

document.querySelector('#journal-list').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const entry = journalEntries.find((item) => item.id === button.dataset.entryId);
  if (!entry) return;
  if (button.dataset.action === 'edit') {
    journalEditingId = entry.id;
    await loadJournalOptions();
    document.querySelector('#journal-title-input').value = entry.title;
    document.querySelector('#journal-date').value = entry.entry_date;
    document.querySelector('#journal-path').value = entry.learning_path_id || '';
    updateJournalSubjects();
    document.querySelector('#journal-subject').value = entry.subject_id || '';
    document.querySelector('#journal-learned').value = entry.what_learned || '';
    document.querySelector('#journal-notes').value = entry.notes || '';
    document.querySelector('#journal-list-view').hidden = true;
    document.querySelector('#journal-form').hidden = false;
  } else if (button.dataset.action === 'delete' && window.confirm('Delete this journal entry?')) {
    button.disabled = true;
    try {
      const response = await authenticatedFetch(`/api/journal/${entry.id}`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'The entry could not be deleted.');
      await loadJournal();
    } catch (error) { setMessage(document.querySelector('#journal-message'), error.message, 'error'); }
    finally { button.disabled = false; }
  }
});

async function loadJournal() {
  setMessage(document.querySelector('#journal-message'), 'Loading your journal…', '');
  await loadJournalOptions();
  const response = await authenticatedFetch('/api/journal');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Journal entries could not be loaded.');
  journalEntries = data.entries;
  renderJournal();
  setMessage(document.querySelector('#journal-message'), '', '');
}

async function loadJournalOptions() {
  const response = await authenticatedFetch('/api/learning-paths');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Learning paths could not be loaded.');
  journalPaths = data.paths;
  journalSubjects = [];
  const groups = await Promise.all(journalPaths.map(async (path) => {
    const result = await authenticatedFetch(`/api/learning-paths/${path.id}/subjects`);
    const body = await result.json();
    if (!result.ok) throw new Error(body.error || 'Subjects could not be loaded.');
    return body.subjects;
  }));
  journalSubjects = groups.flat();
  replaceOptions(document.querySelector('#journal-path'), journalPaths, 'None');
  updateJournalSubjects();
}

function updateJournalSubjects() {
  const pathId = document.querySelector('#journal-path').value;
  const select = document.querySelector('#journal-subject');
  const current = select.value;
  replaceOptions(select, journalSubjects.filter((subject) => !pathId || subject.learning_path_id === pathId), 'None');
  if ([...select.options].some((option) => option.value === current)) select.value = current;
}

function renderJournal() {
  const list = document.querySelector('#journal-list'); list.replaceChildren();
  const empty = document.querySelector('#journal-empty'); empty.hidden = journalEntries.length > 0;
  const pathNames = new Map(journalPaths.map((path) => [path.id, path.name]));
  const subjectNames = new Map(journalSubjects.map((subject) => [subject.id, subject.name]));
  journalEntries.forEach((entry) => {
    const article = document.createElement('article'); article.className = 'journal-entry';
    const head = document.createElement('div'); head.className = 'journal-entry-head';
    const copy = document.createElement('div');
    const title = document.createElement('h3'); title.className = 'journal-entry-title'; title.textContent = entry.title;
    const date = document.createElement('span'); date.className = 'journal-entry-date';
    date.textContent = `${entry.entry_date}${entry.learning_path_id ? ` · ${pathNames.get(entry.learning_path_id) || 'Learning path'}` : ''}${entry.subject_id ? ` / ${subjectNames.get(entry.subject_id) || 'Subject'}` : ''}`;
    copy.append(title, date);
    const actions = document.createElement('div'); actions.className = 'journal-entry-actions';
    for (const [action, label, className] of [['edit', 'Edit', 'secondary-button'], ['delete', 'Delete', 'small-danger']]) {
      const btn = document.createElement('button'); btn.type = 'button'; btn.dataset.action = action; btn.dataset.entryId = entry.id; btn.className = className; btn.textContent = label; actions.append(btn);
    }
    head.append(copy, actions); article.append(head);
    if (entry.what_learned) { const learned = document.createElement('p'); learned.className = 'journal-entry-content'; learned.textContent = entry.what_learned; article.append(learned); }
    if (entry.notes) { const notes = document.createElement('p'); notes.className = 'journal-entry-content'; notes.textContent = entry.notes; article.append(notes); }
    list.append(article);
  });
}

function showJournalList() {
  document.querySelector('#journal-form').reset();
  document.querySelector('#journal-form').hidden = true;
  document.querySelector('#journal-list-view').hidden = false;
  journalEditingId = null;
}

async function loadAnalytics() {
  setMessage(document.querySelector('#analytics-message'), 'Loading your analytics…', '');
  const response = await authenticatedFetch('/api/analytics');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Analytics could not be loaded.');
  renderAnalytics(data);
  setMessage(document.querySelector('#analytics-message'), window.Chart ? '' : 'Charts need an internet connection to load Chart.js.', window.Chart ? '' : 'error');
}

function renderAnalytics(data) {
  const topicCounts = Object.fromEntries(['pending', 'ongoing', 'completed'].map((status) => [
    status, data.topics.filter((topic) => topic.status === status).length,
  ]));
  document.querySelector('#analytics-topics').textContent = `${topicCounts.completed} / ${data.topics.length}`;
  document.querySelector('#analytics-ongoing-summary').textContent = String(topicCounts.ongoing);
  document.querySelector('#analytics-path-summary').textContent = String(data.paths.length);
  document.querySelector('#analytics-pending-note').textContent = topicCounts.pending
    ? `${topicCounts.pending} pending ${topicCounts.pending === 1 ? 'topic is' : 'topics are'} not included in this comparison.`
    : 'Showing topics in progress and completed topics.';
  const pathNames = new Map(data.paths.map((path) => [path.id, path.name]));
  const subjectsById = new Map(data.subjects.map((subject) => [subject.id, subject]));
  renderAnalyticsTopicList('ongoing', data.topics.filter((topic) => topic.status === 'ongoing'), subjectsById, pathNames);
  renderAnalyticsTopicList('completed', data.topics.filter((topic) => topic.status === 'completed'), subjectsById, pathNames);
  if (!window.Chart) return;
  const chartOptions = { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { color: '#aab3a7', boxWidth: 10, font: { size: 10 } } } }, scales: { x: { ticks: { color: '#929c91', maxRotation: 0, autoSkip: true }, grid: { color: '#29302a' } }, y: { beginAtZero: true, ticks: { color: '#929c91', precision: 0 }, grid: { color: '#29302a' } } } };
  makeChart('topics', '#topics-chart', 'doughnut', { labels: ['Ongoing', 'Completed'], datasets: [{ data: [topicCounts.ongoing, topicCounts.completed], backgroundColor: ['#d2ad76', '#86abc3'], borderColor: '#171b18', borderWidth: 3 }] }, { responsive: true, maintainAspectRatio: false, plugins: chartOptions.plugins });
  const subjectPath = new Map(data.subjects.map((subject) => [subject.id, subject.learning_path_id]));
  const pathStats = data.paths.map((path) => {
    const pathTopics = data.topics.filter((topic) => subjectPath.get(topic.subject_id) === path.id);
    return { name: path.name, percent: pathTopics.length ? Math.round(pathTopics.filter((topic) => topic.status === 'completed').length * 100 / pathTopics.length) : 0 };
  });
  makeChart('paths', '#paths-chart', 'bar', { labels: pathStats.map((path) => path.name), datasets: [{ label: 'Progress %', data: pathStats.map((path) => path.percent), backgroundColor: '#86abc3', borderRadius: 4 }] }, { ...chartOptions, indexAxis: 'y', scales: { x: { beginAtZero: true, max: 100, ticks: { color: '#929c91', callback: (value) => `${value}%` }, grid: { color: '#29302a' } }, y: { ticks: { color: '#c4cbc1' }, grid: { display: false } } } });
}

function renderAnalyticsTopicList(status, topics, subjectsById, pathNames) {
  const list = document.querySelector(`#${status}-topic-list`);
  const empty = document.querySelector(`#${status}-topic-empty`);
  document.querySelector(`#${status}-topic-count`).textContent = String(topics.length);
  list.replaceChildren();
  empty.hidden = topics.length > 0;
  topics.forEach((topic) => {
    const row = document.createElement('div'); row.className = 'analytics-record';
    const copy = document.createElement('div'); copy.className = 'analytics-record-copy';
    const name = document.createElement('strong'); name.textContent = topic.name;
    const subject = subjectsById.get(topic.subject_id);
    const context = document.createElement('span');
    context.textContent = `${subject?.name || 'Subject'} · ${pathNames.get(subject?.learning_path_id) || 'Learning path'}`;
    copy.append(name, context); row.append(copy); list.append(row);
  });
}

function makeChart(name, selector, type, chartData, options) {
  if (analyticsCharts[name]) analyticsCharts[name].destroy();
  analyticsCharts[name] = new window.Chart(document.querySelector(selector), { type, data: chartData, options });
}

function replaceOptions(select, items, emptyLabel) {
  select.replaceChildren();
  const emptyOption = document.createElement('option'); emptyOption.value = ''; emptyOption.textContent = emptyLabel; select.append(emptyOption);
  items.forEach((item) => { const option = document.createElement('option'); option.value = item.id; option.textContent = item.name; select.append(option); });
}

function localDateInput(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
