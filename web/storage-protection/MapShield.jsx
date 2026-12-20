import React from 'react';
import { PROTECTION_ICONS } from './ProtectionRow.jsx';
import { protectionView } from './model.js';

const BADGE_TONE = { success: 'ok', 'needs-review': 'warn' };

export function ProtectionBadge({ protection }) {
  if (!protection || protection.state === 'not-applicable') return null;
  const view = protectionView(protection), Icon = PROTECTION_ICONS[view.icon];
  return <Icon className={'map-badge' + (BADGE_TONE[view.tone] ? ' ' + BADGE_TONE[view.tone] : '')} size={16} stroke={2} aria-hidden="true" />;
}
export const protectionLabel = protection => protectionView(protection).label;
