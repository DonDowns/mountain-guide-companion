// Single source for the words the Companion uses to disclose its release status.
// build-pwa.mjs copies them into js/companion-data.js; the structural and live-site checks read them from here.
// Trip dates always come from the canonical manifest: no date is written by hand in this file or in index.html.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function formatDay(isoDate) {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${isoDate.slice(0, 10)}T00:00:00Z`));
}

const PRESENTATIONS = Object.freeze({
  candidate: () => ({
    badgeLabel: 'Test version',
    notice: 'Physical phone testing is still required. This is not yet a field release.',
    banner: 'CANDIDATE · PHYSICAL PHONE TESTING REQUIRED',
    diagnostic: 'Preview candidate · physical phone testing required',
    diagnosticReport: 'Preview candidate — physical phone testing required',
    metaDescription: 'Mountain Guide Companion — a lightweight field reference for the current trip.',
    manifestDescription: 'A lightweight crew-facing field reference for the current Mountain Guide trip.',
    homeEyebrowInstalled: 'CURRENT TRIP',
    homeSummaryBrowser: 'Recommended for trip partners. This keeps the trip plan, emergency information, communication milestones, Field Guide, and Pocket Card available when there is no service.',
    homeSummaryInstalled: 'Open the trip companion, verify the offline copy, or use the Field Guide and Pocket Card.',
    setupEyebrowBrowser: 'RECOMMENDED FOR TRIP PARTNERS',
    setupIntroBrowser: 'Install for offline use so key trip and emergency information remains available when there is no service.',
    purposeTitle: 'The field instrument, not the full Mountain Guide',
    purposeBody: 'Use it to orient the crew, compare the plan with actual conditions, and reach emergency information quickly.',
    helpShared: 'This is a public, trip-scoped field reference shared by the Mountain Guide owner. It includes the packaged trip plan, decision prompts, communication milestones, emergency information, Field Guide, and Pocket Card.',
    helpOffline: 'Install before departure, run Offline Check while connected, then force-quit and reopen from the Home Screen in Airplane Mode. Open Timeline, Route, Emergency, Help, the Field Guide, and the Pocket Card during the test.',
    tourShared: 'The trip owner controls the published shared facts; your operational entries stay on this phone.',
    shareText: 'Open the Mountain Guide Companion for the current trip.'
  }),
  // A field release is kept as the record of the one trip it was built and verified for. Every screen that would
  // otherwise invite someone to prepare for a trip says instead that this is a record and not for another trip.
  field_release: trip => {
    const range = `${formatDay(trip.start_date)} – ${formatDay(trip.end_date)}`;
    return {
      badgeLabel: 'Trip record',
      notice: 'Record of a completed trip. Do not use it to plan or run another trip.',
      banner: `FIELD RELEASE · TRIP RECORD · ${range.toUpperCase()}`,
      diagnostic: `Field release · trip record · ${range}`,
      diagnosticReport: `Field release — trip record, ${range}; not updated for a later trip`,
      metaDescription: 'Mountain Guide Companion — the record of a completed trip. Not updated for a later trip.',
      manifestDescription: 'The record of a completed Mountain Guide trip. Not updated for a later trip.',
      homeEyebrowInstalled: 'TRIP RECORD',
      homeSummaryBrowser: 'This is the record of a completed trip. You can keep it on this phone for reference. Do not use it to plan or run another trip.',
      homeSummaryInstalled: 'Record of a completed trip. Open the timeline, verify the offline copy, or view the Field Guide and Pocket Card. Do not use it for another trip.',
      setupEyebrowBrowser: 'OPTIONAL · TRIP RECORD',
      setupIntroBrowser: 'You can install this trip record for offline reference. It is not prepared for another trip.',
      purposeTitle: 'The record of one trip, not a guide for the next',
      purposeBody: 'It shows the plan, decision prompts, and emergency information as packaged for that trip. A later trip needs its own verified Companion.',
      helpShared: 'This is the record of a completed trip, kept as the Mountain Guide owner packaged it for that trip: the trip plan, decision prompts, communication milestones, emergency information, Field Guide, and Pocket Card. It is not updated, so do not use it to plan or run another trip.',
      helpOffline: 'This record is not prepared for a departure. To keep it for reference without service, run Offline Check while connected, then force-quit and reopen from the Home Screen in Airplane Mode and open Timeline, Route, Emergency, Help, the Field Guide, and the Pocket Card.',
      tourShared: 'This is now the record of that completed trip. It is not updated for a later trip; your own entries stay on this phone.',
      shareText: 'Open the Mountain Guide Companion record of a completed trip. It is not updated for a later trip.'
    };
  }
});

export const RELEASE_STATUSES = Object.freeze(Object.keys(PRESENTATIONS));

export function isReleaseStatus(status) {
  return Object.hasOwn(PRESENTATIONS, status);
}

/** The disclosure words for one release status. Throws on a status this repository does not define. */
export function releasePresentation(status, trip) {
  if (!isReleaseStatus(status)) throw new Error(`Unknown release status: ${String(status)}`);
  if (status === 'field_release' && !(trip?.start_date && trip?.end_date)) {
    throw new Error('A field release needs the canonical trip start and end dates');
  }
  return Object.freeze(PRESENTATIONS[status](trip));
}

/** The disclosure words for the release status committed in a checkout (release.json plus the canonical trip dates). */
export function committedReleasePresentation(repoRoot) {
  const release = JSON.parse(readFileSync(resolve(repoRoot, 'release.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'data/trip-manifest.json'), 'utf8'));
  return { status: release.release_status, ...releasePresentation(release.release_status, manifest.trip) };
}
