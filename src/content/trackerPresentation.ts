import { reportedEventConfidence, type BlockedEvent } from '../core/types';
import { t } from '../utils/i18n';

export interface TrackerEventSummary {
  confirmedPixelCount: number;
  confirmedLinkCount: number;
  suspectedCount: number;
}

/** One confidence-aware presentation contract shared by every webmail adapter. */
export function summarizeTrackerEvents(events: readonly BlockedEvent[]): TrackerEventSummary {
  let confirmedPixelCount = 0;
  let confirmedLinkCount = 0;
  let suspectedCount = 0;

  for (const event of events) {
    if (reportedEventConfidence(event) !== 'confirmed') {
      suspectedCount += 1;
    } else if (event.type === 'pixel') {
      confirmedPixelCount += 1;
    } else {
      confirmedLinkCount += 1;
    }
  }

  return { confirmedPixelCount, confirmedLinkCount, suspectedCount };
}

export function trackerEyeTooltip(event: BlockedEvent): string {
  const source = event.trackerVendor ?? event.sender?.vendor ?? event.domain;
  return reportedEventConfidence(event) === 'confirmed'
    ? t('in_page_eye_confirmed', [source])
    : t('in_page_eye_suspected', [source]);
}

export function openedBannerBody(summary: TrackerEventSummary): string {
  const pixels = String(summary.confirmedPixelCount);
  const links = String(summary.confirmedLinkCount);
  const suspected = String(summary.suspectedCount);
  const confirmedCount = summary.confirmedPixelCount + summary.confirmedLinkCount;

  if (confirmedCount === 0) {
    return t('in_page_banner_suspected_only', [suspected]);
  }
  if (summary.suspectedCount > 0) {
    return t('in_page_banner_mixed', [pixels, links, suspected]);
  }
  return t('in_page_banner_confirmed', [pixels, links]);
}
