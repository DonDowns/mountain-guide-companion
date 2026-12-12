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
    diagnosticReport: 'Preview candidate — physical phone testing required'
  }),
  // A field release is kept as the record of the one trip it was built and verified for.
  field_release: trip => {
    const range = `${formatDay(trip.start_date)} – ${formatDay(trip.end_date)}`;
    return {
      badgeLabel: 'Trip record',
      notice: 'Field release kept as the record of this trip. Not updated for a later trip.',
      banner: `FIELD RELEASE · TRIP RECORD · ${range.toUpperCase()}`,
      diagnostic: `Field release · trip record · ${range}`,
      diagnosticReport: `Field release — trip record, ${range}; not updated for a later trip`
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
