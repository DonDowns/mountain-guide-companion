import { clearPrivateFields, createCompanionStore } from './companion-state.js';
import {
  activateWaitingUpdate, activeOfflineRelease, checkForCompanionUpdate, installPromptAvailable, isIosBrowser, isStandalone, registerProductionServiceWorker,
  copyPreparedMessage, repairOfflineCopy, requestInstall, sharePreparedMessage, sharePublicCompanion,
  storageEstimate, verifyOfflineResources, watchInstallPrompt
} from './companion-install.js';
import {
  buildCompanionDiagnostics, buildFeatureRequest, buildProblemReport, companionOnboardingStepCount,
  COMPANION_ONBOARDING_VERSION, deriveCompanionStatus, renderCompanionHelpTopics, renderCompanionOnboarding,
  renderCompanionSupportStatus
} from './companion-help.js';
import {
  companionData, createMilestoneMessage, currentCompanionView, navigateHome, navigateTo, parseOperationalDateTimeInput, releaseMetadata,
  renderArtifactDocument, renderArtifacts, renderCompanionHome, renderEmergency, renderObjectiveContext, refreshElapsed,
  renderBuildStamp, renderQrCodeSvg, renderRoutes, renderSetupPanel, renderStaticIdentity, renderTimeline, scrollCurrentViewToTop, setRedDisplay, showToast
} from './companion-ui.js';

const store = createCompanionStore(companionData.objectives[0].id);
let editObjectiveId = '';
let startObjectiveId = '';
let objectiveSelectorOpen = false;
// Where the objective selector was opened. When that is not Timeline, the selector is shown over Timeline
// as a temporary overlay that does not get its own history entry, so Cancel leaves history untouched.
let objectiveSelectorOrigin = null;
let pendingObjectiveId = '';
let editMilestoneKey = '';
let offlineResult = { checking: true, complete: false, attempted: false };
let storageInfo = null;
let workerState = { supported: 'serviceWorker' in navigator, controlled: Boolean(navigator.serviceWorker?.controller), updateAvailable: false, updateStatus: 'current' };
let setupPanelRequested = false;
let onboardingStep = 0;
let onboardingReturnFocus = null;

try { history.scrollRestoration = 'manual'; } catch {}

function historyDepth() {
  return Number(history.state?.mgcDepth) || 0;
}

// Depth of the history entry the page is showing; used to undo a Back/Forward that arrives while a dialog is open.
let knownHistoryDepth = 0;
let ignoreNextPopstate = false;
// History depth beneath an open dialog's own history entry (null when no dialog entry exists).
let dialogBaseDepth = null;
let scrollSaveTimer = 0;
// Latest scroll position of each history entry seen in this page session, keyed by the entry's mgcKey. It is
// written synchronously on scroll, so a Back pressed before the debounced history write still keeps the position.
const scrollByEntry = new Map();
let activeEntryKey = null;
let entryKeyCounter = 0;
// Set when the page loads on a dialog's history entry; that entry is collapsed with one history.back().
let reloadCollapsePending = false;
// First visit of this tutorial version: a dismissible tour card on Home (never an automatic pop-up).
let tourCardActive = false;

function newEntryKey() {
  entryKeyCounter += 1;
  return Date.now().toString(36) + '-' + entryKeyCounter;
}

function syncKnownHistoryDepth() {
  knownHistoryDepth = historyDepth();
}

function openDialogOverlay() {
  return document.querySelector('#companion-qr-overlay:not([hidden]), #companion-onboarding:not([hidden])');
}

function rememberCurrentEntry(view, scrollY) {
  try {
    history.replaceState({ ...(history.state || {}), mgcView: view, mgcScroll: scrollY }, '', globalThis.location.href);
  } catch {}
}

// Keep the active entry's scroll position current so browser Back/Forward traversal restores the latest position.
function saveActiveScroll() {
  globalThis.clearTimeout(scrollSaveTimer);
  if (ignoreNextPopstate || reloadCollapsePending || openDialogOverlay()) return;
  const state = history.state || {};
  if (state.mgcDialog || state.artifact) return;
  const view = currentCompanionView();
  if (view === 'artifact' || (state.mgcView || 'home') !== view) return;
  if (state.mgcScroll === globalThis.scrollY) return;
  rememberCurrentEntry(view, globalThis.scrollY);
}

function noteActiveScroll() {
  if (!activeEntryKey || ignoreNextPopstate || reloadCollapsePending || openDialogOverlay()) return;
  const state = history.state || {};
  if (state.mgcDialog || state.artifact || state.mgcKey !== activeEntryKey) return;
  const view = currentCompanionView();
  if (view === 'artifact' || (state.mgcView || 'home') !== view) return;
  scrollByEntry.set(activeEntryKey, globalThis.scrollY);
}

function saveActiveScrollSoon() {
  noteActiveScroll();
  globalThis.clearTimeout(scrollSaveTimer);
  scrollSaveTimer = globalThis.setTimeout(saveActiveScroll, 150);
}

// A dialog gets its own same-document history entry, so Back/edge swipe closes it even on the first app entry.
// Dialogs open only from a tap, so browsers keep this entry for Back.
function pushDialogEntry(id) {
  dialogBaseDepth = historyDepth();
  try {
    const key = newEntryKey();
    history.pushState({ ...(history.state || {}), mgcDialog: id, mgcDepth: dialogBaseDepth + 1, mgcKey: key }, '', globalThis.location.href);
    activeEntryKey = key;
  } catch {
    dialogBaseDepth = null;
    return;
  }
  syncKnownHistoryDepth();
}

// When a dialog closes by its own button or Escape, remove its history entry so Back is never a dead press.
function releaseDialogEntry() {
  dialogBaseDepth = null;
  if (!history.state?.mgcDialog) return;
  ignoreNextPopstate = true;
  history.back();
  globalThis.setTimeout(() => { ignoreNextPopstate = false; }, 1500);
}

function commitViewChange(before, beforeScroll) {
  const after = currentCompanionView();
  if (after === before || after === 'artifact' || before === 'artifact') return;
  rememberCurrentEntry(before, beforeScroll);
  if (activeEntryKey) scrollByEntry.set(activeEntryKey, beforeScroll);
  try {
    const key = newEntryKey();
    history.pushState({ mgcView: after, mgcDepth: historyDepth() + 1, mgcKey: key }, '', globalThis.location.pathname + globalThis.location.search);
    activeEntryKey = key;
  } catch {}
  syncKnownHistoryDepth();
}

function restoreScroll(top) {
  const apply = () => globalThis.scrollTo({ top, left: 0, behavior: 'instant' });
  apply();
  globalThis.requestAnimationFrame(() => {
    apply();
    globalThis.requestAnimationFrame(apply);
  });
}

function dismissObjectiveSelector() {
  objectiveSelectorOpen = false;
  pendingObjectiveId = '';
  objectiveSelectorOrigin = null;
}

function focusObjectiveTrigger() {
  document.querySelector('[data-action="change-objective"]')?.focus({ preventScroll: true });
}

function objectiveSelectorOverlayOrigin() {
  const origin = objectiveSelectorOrigin;
  return objectiveSelectorOpen && origin && origin.view !== 'timeline' ? origin : null;
}

// Closes the selector overlay and shows the section it was opened from, without touching history.
function returnToObjectiveSelectorOrigin(origin) {
  dismissObjectiveSelector();
  renderState();
  navigateTo(origin.view);
  focusObjectiveTrigger();
  restoreScroll(origin.scroll);
}

// Turns the overlay into a real Timeline entry (origin entry kept, Timeline pushed) before Timeline-only actions.
function materializeObjectiveSelectorEntry() {
  const origin = objectiveSelectorOverlayOrigin();
  if (!origin) return;
  commitViewChange(origin.view, origin.scroll);
  objectiveSelectorOrigin = { view: 'timeline', scroll: globalThis.scrollY };
}

function resetTransientHomeState() {
  editObjectiveId = '';
  startObjectiveId = '';
  dismissObjectiveSelector();
  editMilestoneKey = '';
}

function setupOptions(state = store.getState()) {
  return {
    standalone: isStandalone(),
    ios: isIosBrowser(),
    promptAvailable: installPromptAvailable(),
    offlineResult,
    storageInfo,
    workerState,
    state
  };
}

function renderState(state = store.getState()) {
  renderTimeline(state, { editObjectiveId, startObjectiveId, objectiveSelectorOpen, pendingObjectiveId, editMilestoneKey });
  renderObjectiveContext(state);
  setRedDisplay(state.redDisplay);
  renderSetupPanel(document.querySelector('#install-panel'), setupOptions(state));
  const derived = renderCompanionSupportStatus(setupOptions(state));
  document.querySelector('#install-panel').hidden = derived.setup === 'complete' && !setupPanelRequested;
  renderCompanionHome(store.getState(), isStandalone(), workerState, offlineResult);
  renderTourCard();
}

let qrReturnFocus = null;

function setOnboardingBackgroundInert(inert) {
  for (const child of document.body.children) {
    if (child.id === 'companion-onboarding' || child.id === 'companion-qr-overlay' || child.tagName === 'SCRIPT') continue;
    if (inert && !child.inert) {
      child.inert = true;
      child.dataset.onboardingInert = 'true';
    } else if (!inert && child.dataset.onboardingInert === 'true') {
      child.inert = false;
      delete child.dataset.onboardingInert;
    }
  }
}

function openQrModal(trigger = null) {
  const overlay = document.querySelector('#companion-qr-overlay');
  if (!overlay) return;
  const active = trigger || document.activeElement;
  qrReturnFocus = active && active !== document.body ? active : document.querySelector('#home-primary-action');
  const container = document.querySelector('#companion-qr-container');
  const urlDisplay = document.querySelector('#companion-qr-url');
  if (urlDisplay) urlDisplay.textContent = releaseMetadata.pwa_url;
  if (container) renderQrCodeSvg(container, releaseMetadata.pwa_url);
  const wasHidden = overlay.hidden;
  overlay.hidden = false;
  setOnboardingBackgroundInert(true);
  document.body.style.overflow = 'hidden';
  if (wasHidden) pushDialogEntry('qr');
  globalThis.setTimeout(() => overlay.querySelector('button[data-action="dismiss-qr"]')?.focus(), 0);
}

function closeQrModal({ fromHistory = false } = {}) {
  const overlay = document.querySelector('#companion-qr-overlay');
  if (!overlay || overlay.hidden) return;
  overlay.hidden = true;
  setOnboardingBackgroundInert(false);
  document.body.style.overflow = '';
  const target = qrReturnFocus?.isConnected ? qrReturnFocus : document.querySelector('#home-primary-action');
  target?.focus?.({ preventScroll: true });
  if (!fromHistory) releaseDialogEntry();
}

function openOnboarding(trigger = null) {
  const overlay = document.querySelector('#companion-onboarding');
  if (!overlay) return;
  const active = trigger || document.activeElement;
  onboardingReturnFocus = active && active !== document.body ? active : document.querySelector('#home-primary-action');
  onboardingStep = 0;
  renderCompanionOnboarding(onboardingStep);
  const wasHidden = overlay.hidden;
  overlay.hidden = false;
  setOnboardingBackgroundInert(true);
  document.body.style.overflow = 'hidden';
  if (wasHidden) pushDialogEntry('onboarding');
  globalThis.setTimeout(() => document.querySelector('#companion-onboarding-next')?.focus(), 0);
}

function closeOnboarding(status, { fromHistory = false } = {}) {
  const overlay = document.querySelector('#companion-onboarding');
  if (!overlay || overlay.hidden) return;
  overlay.hidden = true;
  setOnboardingBackgroundInert(false);
  document.body.style.overflow = '';
  store.update(state => {
    state.setup.onboarding = { version: COMPANION_ONBOARDING_VERSION, status, recordedAt: new Date().toISOString() };
  });
  const target = onboardingReturnFocus?.isConnected ? onboardingReturnFocus : document.querySelector('#home-primary-action');
  target?.focus?.({ preventScroll: true });
  if (!fromHistory) releaseDialogEntry();
}

// Option A (owner decision, Dec 4): a short first-visit tour card on Home with a visible X. Nothing opens by itself.
function renderTourCard() {
  const card = document.querySelector('#companion-tour-card');
  if (card) card.hidden = !tourCardActive;
}

function recordTourStatus(status) {
  store.update(state => {
    state.setup.onboarding = { version: COMPANION_ONBOARDING_VERSION, status, recordedAt: new Date().toISOString() };
  });
}

function dismissTourCard() {
  if (!tourCardActive) return;
  const card = document.querySelector('#companion-tour-card');
  const hadFocus = Boolean(card?.contains(document.activeElement));
  tourCardActive = false;
  renderTourCard();
  recordTourStatus('dismissed');
  if (hadFocus) document.querySelector('#home-primary-action')?.focus({ preventScroll: true });
}

function startTourFromCard() {
  tourCardActive = false;
  renderTourCard();
  openOnboarding(document.querySelector('#home-primary-action'));
}

async function copySupportText(text, previewSelector, statusSelector) {
  const result = await copyPreparedMessage(text);
  const preview = document.querySelector(previewSelector);
  preview.textContent = text;
  preview.hidden = false;
  document.querySelector(statusSelector).textContent = result.completed
    ? 'Structured text copied. Paste it into the support channel you choose.'
    : 'Automatic copy was unavailable. Select and copy the preview below.';
  return result;
}

async function runOfflineCheck({ record = true } = {}) {
  offlineResult = { checking: true, complete: false, attempted: true };
  renderState();
  const workerResult = await verifyOfflineResources();
  const runtimeChecks = [
    workerResult.complete === true,
    workerResult.bundleId === releaseMetadata.bundle_id,
    workerResult.identity?.manifestSha256 === companionData.identity.manifestSha256,
    workerResult.identity?.dataVersion === companionData.identity.dataVersion,
    workerResult.identity?.sourceRelease === companionData.identity.sourceRelease,
    workerResult.identity?.sourceCommit === companionData.identity.sourceCommit,
    Number.isInteger(workerResult.entryCount) && workerResult.entryCount > 0,
    workerResult.emergencyPhoneCount === 6,
    workerResult.pdfsPresent === true,
    companionData.contacts.flatMap(contact => contact.phones).length === 6,
    document.querySelector('#timeline-view')?.textContent.length > 100,
    document.querySelector('#route-view')?.textContent.length > 100,
    document.querySelector('#emergency-view')?.textContent.includes('CALL 911 FIRST')
  ];
  offlineResult = {
    ...workerResult,
    attempted: true,
    complete: runtimeChecks.every(Boolean),
    error: runtimeChecks.every(Boolean) ? '' : workerResult.error || 'Required Companion resources did not verify.'
  };
  if (record) {
    store.update(state => {
      state.setup.offlineVerifiedAt = offlineResult.complete ? new Date().toISOString() : '';
      state.setup.offlineVerifiedBundleId = offlineResult.complete ? releaseMetadata.bundle_id : '';
    });
  } else {
    renderState();
  }
  storageInfo = await storageEstimate();
  renderState();
  return offlineResult;
}

function recordActualStart(objectiveId, date = new Date()) {
  const startedAt = date.toISOString();
  store.update(state => {
    state.actualStarts[objectiveId] = startedAt;
    state.elapsedBasis[objectiveId] = {
      startedAt,
      deviceTimeZoneOffsetMinutes: date.getTimezoneOffset()
    };
  });
}

async function handleAction(action, button) {
  if (action === 'open-companion') {
    store.update(state => { state.setup.companionOpened = true; });
    navigateTo('timeline');
    document.querySelector('#app-main').focus({ preventScroll: true });
  }
  if (action === 'home') {
    resetTransientHomeState();
    navigateHome();
  }
  if (action === 'app-back') {
    const overlayOrigin = objectiveSelectorOverlayOrigin();
    if (overlayOrigin) {
      // In-app Back over the selector overlay behaves like Cancel: back to the source section, no history step.
      returnToObjectiveSelectorOrigin(overlayOrigin);
      return;
    }
    if (historyDepth() > 0) {
      history.back();
    } else {
      resetTransientHomeState();
      navigateHome();
    }
  }
  if (action === 'open-artifact') {
    const url = button.dataset.url || '';
    rememberCurrentEntry(currentCompanionView(), globalThis.scrollY);
    const depth = historyDepth() + 1;
    renderArtifactDocument(url);
    navigateTo('artifact');
    const key = newEntryKey();
    history.pushState({ artifact: url, mgcDepth: depth, mgcKey: key }, '', '#artifact=' + encodeURIComponent(url));
    activeEntryKey = key;
    syncKnownHistoryDepth();
  }
  if (action === 'back-to-companion') {
    if (history.state?.artifact && historyDepth() > 0) {
      history.back();
      return;
    }
    navigateHome({ focus: false });
    const overview = document.querySelector('.artifact-overview') || document.querySelector('#artifact-cards');
    overview?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  if (action === 'show-setup') {
    setupPanelRequested = true;
    navigateHome({ focus: false });
    renderState();
    document.querySelector('#install-panel').scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  if (action === 'top') scrollCurrentViewToTop();
  if (action === 'toggle-red') {
    store.update(state => { state.redDisplay = !state.redDisplay; });
  }
  if (action === 'share' || action === 'share-companion') {
    const result = await sharePublicCompanion(releaseMetadata.pwa_url, 'Mountain Guide Companion', companionData.identity.release.shareText);
    if (result.completed) showToast(result.method === 'share' ? 'Share sheet opened with the public Companion link.' : 'Public Companion link copied.');
  }
  if (action === 'show-qr') {
    openQrModal(button);
  }
  if (action === 'dismiss-qr') {
    closeQrModal();
  }
  if (action === 'install') {
    const result = await requestInstall();
    renderState();
    showToast(result.outcome === 'accepted' ? 'Install accepted. Open the installed Companion once while online.' : 'Install was not completed.');
  }
  if (action === 'offline-check') {
    setupPanelRequested = true;
    await runOfflineCheck();
  }
  if (action === 'repair-offline') {
    offlineResult = { checking: true, complete: false, attempted: true };
    renderState();
    if (!navigator.onLine) {
      offlineResult = { complete: false, attempted: true, error: 'Reconnect to the internet and retry Companion update/install.' };
      renderState();
      return;
    }
    const result = await repairOfflineCopy();
    offlineResult = result;
    await runOfflineCheck();
  }
  if (action === 'record-airplane-test') {
    if (!globalThis.confirm('Record that you completed every Airplane Mode test step on this phone? This is a local record, not a check of mountain conditions.')) return;
    store.update(state => { state.setup.airplaneModeTestCompletedAt = new Date().toISOString(); });
  }
  if (action === 'clear-airplane-test') {
    if (!globalThis.confirm('Clear the recorded Airplane Mode test from this phone?')) return;
    store.update(state => { state.setup.airplaneModeTestCompletedAt = ''; });
  }
  if (action === 'activate-update') {
    try { sessionStorage.setItem('mgc-update-installed-toast', 'true'); } catch {}
    const activated = await activateWaitingUpdate();
    if (!activated) showToast('No downloaded update is waiting.');
  }
  if (action === 'check-shared-update') {
    const result = await checkForCompanionUpdate();
    if (result.status === 'current') showToast('No newer verified package is downloaded. Recheck changing facts before relying on them.');
    if (result.status === 'offline') showToast('Update check unavailable offline. The last complete package remains available.');
    if (result.status === 'failed') showToast('Update check failed. The last complete package remains available.');
  }
  if (action === 'replay-tutorial') openOnboarding(button);
  if (action === 'dismiss-tour-card') dismissTourCard();
  if (action === 'start-tour') startTourFromCard();
  if (action === 'tutorial-back') {
    onboardingStep = Math.max(0, onboardingStep - 1);
    renderCompanionOnboarding(onboardingStep);
  }
  if (action === 'tutorial-next') {
    if (onboardingStep < companionOnboardingStepCount - 1) {
      onboardingStep += 1;
      renderCompanionOnboarding(onboardingStep);
    } else closeOnboarding('completed');
  }
  if (action === 'dismiss-tutorial') closeOnboarding('dismissed');
  if (action === 'copy-problem-report') {
    const report = buildProblemReport({
      section: document.querySelector('#problem-section').value,
      description: document.querySelector('#problem-description').value,
      steps: document.querySelector('#problem-steps').value
    }, buildCompanionDiagnostics(setupOptions()));
    await copySupportText(report, '#problem-report-preview', '#problem-report-status');
  }
  if (action === 'copy-feature-request') {
    const report = buildFeatureRequest({
      problem: document.querySelector('#feature-problem').value,
      who: document.querySelector('#feature-who').value,
      when: document.querySelector('#feature-when').value,
      frequency: document.querySelector('#feature-frequency').value,
      behavior: document.querySelector('#feature-behavior').value
    });
    await copySupportText(report, '#feature-request-preview', '#feature-request-status');
  }
  if (action === 'start-objective') {
    startObjectiveId = button.dataset.objectiveId;
    editObjectiveId = '';
    renderState();
    document.querySelector('.start-confirmation')?.focus?.();
  }
  if (action === 'back-from-start') {
    startObjectiveId = '';
    renderState();
    document.querySelector('[data-action="start-objective"]')?.focus();
  }
  if (action === 'confirm-start') {
    startObjectiveId = '';
    recordActualStart(button.dataset.objectiveId);
    showToast('Actual start recorded on this phone.');
  }
  if (action === 'resume-objective') {
    const target = document.querySelector('.decision-section');
    target?.scrollIntoView({ block: 'start' });
    target?.focus?.({ preventScroll: true });
  }
  if (action === 'replace-start') {
    if (!globalThis.confirm('Replace the existing actual start and elapsed basis with the current time?')) return;
    recordActualStart(button.dataset.objectiveId);
    showToast('Actual start replaced with the current time.');
  }
  if (action === 'edit-start') {
    editObjectiveId = button.dataset.objectiveId;
    startObjectiveId = '';
    renderState();
    document.querySelector('#actual-start-input')?.focus();
  }
  if (action === 'cancel-edit-start') {
    editObjectiveId = '';
    renderState();
  }
  if (action === 'save-start') {
    const input = document.querySelector('#actual-start-input');
    const parsed = parseOperationalDateTimeInput(input?.value || '');
    if (!parsed || Number.isNaN(parsed.getTime())) {
      showToast('Enter an actual start date and time.');
      return;
    }
    editObjectiveId = '';
    recordActualStart(button.dataset.objectiveId, parsed);
  }
  if (action === 'reset-start') {
    if (!globalThis.confirm('Reset this objective’s actual start and elapsed basis on this phone? This removes the saved start time.')) return;
    editObjectiveId = '';
    store.update(state => {
      delete state.actualStarts[button.dataset.objectiveId];
      delete state.elapsedBasis[button.dataset.objectiveId];
    });
  }
  if (action === 'change-objective') {
    if (!objectiveSelectorOpen) {
      objectiveSelectorOrigin = { view: currentCompanionView(), scroll: globalThis.scrollY };
    }
    if (currentCompanionView() !== 'timeline') navigateTo('timeline');
    objectiveSelectorOpen = true;
    pendingObjectiveId = store.getState().selectedObjectiveId;
    editObjectiveId = '';
    startObjectiveId = '';
    renderState();
    document.querySelector('[name="pending-objective"]:checked')?.focus();
  }
  if (action === 'confirm-objective') {
    const checkedRadio = document.querySelector('input[name="pending-objective"]:checked');
    const targetId = checkedRadio ? checkedRadio.value : pendingObjectiveId;
    const objective = companionData.objectives.find(item => item.id === targetId);
    if (!objective) return;
    dismissObjectiveSelector();
    editObjectiveId = '';
    startObjectiveId = '';
    store.update(state => { state.selectedObjectiveId = objective.id; });
    showToast(`Current objective: ${objective.name}. Saved state was preserved.`);
  }
  if (action === 'cancel-objective') {
    const origin = objectiveSelectorOrigin;
    if (objectiveSelectorOverlayOrigin()) {
      returnToObjectiveSelectorOrigin(origin);
      return;
    }
    dismissObjectiveSelector();
    renderState();
    focusObjectiveTrigger();
    if (origin) restoreScroll(origin.scroll);
  }
  if (action === 'mark-milestone') {
    const markedAt = new Date().toISOString();
    store.update(state => {
      state.checkedMilestones[button.dataset.milestone] = true;
      state.milestoneMarks[button.dataset.milestone] = markedAt;
    });
  }
  if (action === 'clear-milestone') {
    editMilestoneKey = '';
    store.update(state => {
      delete state.checkedMilestones[button.dataset.milestone];
      delete state.milestoneMarks[button.dataset.milestone];
    });
    showToast('Local milestone mark removed.');
  }
  if (action === 'edit-milestone') {
    editMilestoneKey = button.dataset.milestone;
    renderState();
    document.querySelector(`#milestone-time-${editMilestoneKey}`)?.focus();
  }
  if (action === 'cancel-milestone-edit') {
    editMilestoneKey = '';
    renderState();
  }
  if (action === 'save-milestone') {
    const key = button.dataset.milestone;
    const parsed = parseOperationalDateTimeInput(document.querySelector(`#milestone-time-${key}`)?.value || '');
    if (!parsed) {
      showToast('Enter a local milestone date and time.');
      return;
    }
    editMilestoneKey = '';
    store.update(state => {
      state.checkedMilestones[key] = true;
      state.milestoneMarks[key] = parsed.toISOString();
    });
  }
  if (action === 'copy-message' || action === 'share-message') {
    const milestoneIndex = Number(button.dataset.milestone);
    const state = store.getState();
    const message = createMilestoneMessage(milestoneIndex, state.selectedObjectiveId, new Date());
    if (action === 'copy-message') {
      const result = await copyPreparedMessage(message);
      showToast(result.completed ? 'Message copied.' : 'Copy the prepared message from the prompt.');
    } else {
      const result = await sharePreparedMessage(message);
      if (result.method === 'share' && result.completed) showToast('Confirm delivery in the sending app.');
      else if (result.cancelled) showToast('Share canceled. Milestone unchanged.');
      else if (result.completed) showToast('Message copied. Share is unavailable on this device.');
      else showToast('Copy the prepared message from the prompt.');
    }
  }
  if (action === 'clear-private') {
    if (!globalThis.confirm('Clear all optional private contact fields on this device?')) return;
    store.update(clearPrivateFields);
    showToast('Private fields cleared from this device.');
  }
}

function bindEvents() {
  document.addEventListener('click', event => {
    const nav = event.target.closest('[data-nav]');
    const button = nav ? null : event.target.closest('[data-action]');
    const overlayOrigin = objectiveSelectorOverlayOrigin();
    if (overlayOrigin) {
      const action = button?.dataset.action;
      if (nav && nav.dataset.nav !== 'timeline') {
        // Leaving the overlay for another section: navigate from the source section's entry.
        dismissObjectiveSelector();
        renderState();
        navigateTo(overlayOrigin.view);
        globalThis.scrollTo({ top: overlayOrigin.scroll, left: 0, behavior: 'instant' });
      } else if (nav || (button && !['change-objective', 'cancel-objective', 'app-back'].includes(action))) {
        materializeObjectiveSelectorEntry();
      }
    }
    // While the selector overlay is open, the current history entry still represents its source section.
    const entryOrigin = objectiveSelectorOverlayOrigin();
    const viewBefore = entryOrigin ? entryOrigin.view : currentCompanionView();
    const scrollBefore = entryOrigin ? entryOrigin.scroll : globalThis.scrollY;
    if (nav) {
      if (objectiveSelectorOpen && nav.dataset.nav !== 'timeline') {
        dismissObjectiveSelector();
        renderState();
      }
      document.body.classList.add('companion-open');
      document.body.getBoundingClientRect();
      navigateTo(nav.dataset.nav);
      commitViewChange(viewBefore, scrollBefore);
      return;
    }
    if (button) {
      event.preventDefault();
      handleAction(button.dataset.action, button);
      // The selector overlay shares its source section's history entry; opening or cancelling it adds no entry.
      if (!objectiveSelectorOverlayOrigin()) commitViewChange(viewBefore, scrollBefore);
    }
  });

  document.addEventListener('change', event => {
    if (event.target.name === 'pending-objective') pendingObjectiveId = event.target.value;
  });

  document.addEventListener('input', event => {
    if (event.target.name === 'pending-objective') pendingObjectiveId = event.target.value;
    if (event.target.id === 'companion-help-search') renderCompanionHelpTopics(event.target.value);
    if (event.target.matches('[data-local-field="statusNote"]')) {
      const value = event.target.value;
      store.update(state => { state.statusNote = value; }, { notify: false });
    }
    if (event.target.matches('[data-private-field]')) {
      const key = event.target.dataset.privateField;
      const value = event.target.value;
      store.update(state => { state.privateContact[key] = value; }, { notify: false });
    }
  });

  document.addEventListener('toggle', event => {
    if (event.target.matches('details')) {
      event.target.querySelector(':scope > summary')?.setAttribute('aria-expanded', String(event.target.open));
    }
  }, true);

  const searchInput = document.querySelector('#companion-help-search');
  const clearSearchBtn = document.querySelector('#clear-help-search');
  if (searchInput) {
    searchInput.addEventListener('input', (event) => {
      renderCompanionHelpTopics(event.target.value);
      if (clearSearchBtn) {
        clearSearchBtn.hidden = event.target.value.length === 0;
      }
    });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        renderCompanionHelpTopics(searchInput.value);
        searchInput.blur();
      }
    });
  }
  if (clearSearchBtn) {
    clearSearchBtn.addEventListener('click', () => {
      if (searchInput) {
        searchInput.value = '';
        renderCompanionHelpTopics('');
        clearSearchBtn.hidden = true;
        searchInput.focus();
      }
    });
  }

  document.addEventListener('keydown', event => {
    const qrOverlay = document.querySelector('#companion-qr-overlay');
    if (qrOverlay && !qrOverlay.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeQrModal();
        return;
      }
      if (event.key === 'Tab') {
        const controls = [...qrOverlay.querySelectorAll('button:not([hidden]):not([disabled])')];
        const first = controls[0];
        const last = controls.at(-1);
        if (!controls.includes(document.activeElement)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
      return;
    }

    const overlay = document.querySelector('#companion-onboarding');
    if (!overlay || overlay.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeOnboarding('dismissed');
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = [...overlay.querySelectorAll('button:not([hidden]):not([disabled])')];
    const first = controls[0];
    const last = controls.at(-1);
    if (!controls.includes(document.activeElement)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
}

renderStaticIdentity();
renderArtifacts();
renderRoutes();
renderEmergency();
renderCompanionHelpTopics();
renderState();
bindEvents();
watchInstallPrompt(() => renderState());
store.subscribe(renderState);

try {
  if (sessionStorage.getItem('mgc-update-installed-toast') === 'true') {
    sessionStorage.removeItem('mgc-update-installed-toast');
    showToast('Update successfully installed.');
  }
} catch {}

if (store.getState().setup.onboarding.version !== COMPANION_ONBOARDING_VERSION) {
  // First visit of this tutorial version: show the card for this visit only. Recording it now means an ordinary
  // reopen never brings the card (or the tutorial) back; Help > Replay Tutorial still opens it on request.
  tourCardActive = true;
  recordTourStatus('offered');
  renderTourCard();
}

// A reload on a dialog's history entry: the dialog is gone, so that entry is collapsed (see below).
reloadCollapsePending = Boolean(history.state?.mgcDialog) && historyDepth() > 0;

const initialHash = globalThis.location.hash;
if (initialHash.startsWith('#artifact=')) {
  const url = decodeURIComponent(initialHash.slice(10));
  renderArtifactDocument(url);
  navigateTo('artifact');
} else if (!reloadCollapsePending && history.state?.mgcView && history.state.mgcView !== 'home') {
  // A reload always opens Home; keep this entry's history depth but record the view actually shown.
  try {
    history.replaceState({ mgcView: 'home', mgcDepth: historyDepth() }, '', globalThis.location.href);
  } catch {}
}
if (reloadCollapsePending) {
  // Step back off the stale dialog entry to the entry it was opened over; the popstate handler finishes the reload.
  history.back();
} else {
  try {
    const { mgcDialog, ...state } = history.state || {};
    if (mgcDialog || !state.mgcKey) history.replaceState({ ...state, mgcKey: state.mgcKey || newEntryKey() }, '', globalThis.location.href);
  } catch {}
  activeEntryKey = history.state?.mgcKey || null;
}
syncKnownHistoryDepth();

globalThis.addEventListener('online', () => renderState());
globalThis.addEventListener('offline', () => renderState());

globalThis.addEventListener('scroll', saveActiveScrollSoon, { passive: true });
globalThis.addEventListener('pagehide', saveActiveScroll);

globalThis.addEventListener('popstate', (event) => {
  globalThis.clearTimeout(scrollSaveTimer);
  activeEntryKey = event.state?.mgcKey || null;
  if (reloadCollapsePending) {
    // Finish a reload that happened while a dialog was open: now on the entry the dialog was opened over.
    reloadCollapsePending = false;
    try {
      const state = history.state || {};
      const isArtifact = globalThis.location.hash.startsWith('#artifact=');
      const next = { ...state, mgcKey: state.mgcKey || newEntryKey() };
      if (!isArtifact && next.mgcView && next.mgcView !== 'home') {
        next.mgcView = 'home';
        delete next.mgcScroll;
      }
      history.replaceState(next, '', globalThis.location.href);
      activeEntryKey = next.mgcKey;
    } catch {}
    syncKnownHistoryDepth();
    return;
  }
  if (ignoreNextPopstate) {
    ignoreNextPopstate = false;
    syncKnownHistoryDepth();
    return;
  }
  const dialog = openDialogOverlay();
  if (dialog) {
    // Back (or the edge swipe) while a dialog is open closes the dialog and leaves the view underneath unchanged.
    const target = dialogBaseDepth ?? knownHistoryDepth;
    const delta = target - historyDepth();
    if (dialog.id === 'companion-qr-overlay') closeQrModal({ fromHistory: true });
    else closeOnboarding('dismissed', { fromHistory: true });
    dialogBaseDepth = null;
    if (delta !== 0) {
      ignoreNextPopstate = true;
      history.go(delta);
      globalThis.setTimeout(() => { ignoreNextPopstate = false; }, 1500);
    } else {
      syncKnownHistoryDepth();
    }
    return;
  }
  if (event.state?.mgcDialog) {
    // Forward onto the entry of a dialog that is already closed: step back off it instead of showing a dead entry.
    ignoreNextPopstate = true;
    history.back();
    globalThis.setTimeout(() => { ignoreNextPopstate = false; }, 1500);
    return;
  }
  const overlayOrigin = objectiveSelectorOverlayOrigin();
  if (overlayOrigin) {
    // Back (or Forward) over the selector overlay closes it and returns to the section it was opened from.
    const delta = knownHistoryDepth - historyDepth();
    returnToObjectiveSelectorOrigin(overlayOrigin);
    if (delta !== 0) {
      ignoreNextPopstate = true;
      history.go(delta);
      globalThis.setTimeout(() => { ignoreNextPopstate = false; }, 1500);
    }
    return;
  }
  syncKnownHistoryDepth();
  const hash = globalThis.location.hash;
  if (hash.startsWith('#artifact=')) {
    const url = decodeURIComponent(hash.slice(10));
    renderArtifactDocument(url);
    navigateTo('artifact');
    return;
  }
  const state = event.state || {};
  const returnToObjectiveTrigger = objectiveSelectorOpen;
  if (objectiveSelectorOpen) {
    dismissObjectiveSelector();
    renderState();
  }
  const leavingArtifact = Boolean(document.querySelector('#artifact-view:not([hidden])'));
  const view = state.mgcView && state.mgcView !== 'artifact' ? state.mgcView : 'home';
  if (view === 'home') {
    resetTransientHomeState();
    navigateHome({ focus: false });
  } else {
    navigateTo(view);
  }
  if (returnToObjectiveTrigger && view !== 'home') focusObjectiveTrigger();
  const remembered = scrollByEntry.get(state.mgcKey);
  const savedTop = typeof remembered === 'number' ? remembered : state.mgcScroll;
  if (typeof savedTop === 'number') {
    restoreScroll(savedTop);
  } else if (leavingArtifact) {
    const overview = document.querySelector('.artifact-overview') || document.querySelector('#artifact-cards');
    overview?.scrollIntoView({ block: 'start', behavior: 'instant' });
  } else if (view === 'home') {
    restoreScroll(0);
  }
});

let lastForegroundCheck = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && navigator.onLine) {
    const now = Date.now();
    if (now - lastForegroundCheck > 3000) {
      lastForegroundCheck = now;
      checkForCompanionUpdate();
    }
  }
});

let buildStampController = null;
async function refreshBuildStamp() {
  const controller = navigator.serviceWorker?.controller || null;
  buildStampController = controller;
  renderBuildStamp(controller ? await activeOfflineRelease() : null);
}

registerProductionServiceWorker(state => {
  workerState = state;
  renderState();
  if ((navigator.serviceWorker?.controller || null) !== buildStampController) refreshBuildStamp();
}).then(async registration => {
  if (registration) {
    await runOfflineCheck({ record: false });
    await refreshBuildStamp();
  }
  else {
    offlineResult = { complete: false, attempted: true, error: 'Offline setup is unavailable.' };
    renderState();
  }
});

globalThis.setInterval(() => refreshElapsed(store.getState()), 30000);
