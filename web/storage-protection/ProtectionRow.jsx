import React from 'react';
import { StatusLabel } from '../system.jsx';
import { ShieldCheck, ShieldOff, ShieldQuestion, Minus } from '../icons.jsx';
import { IconExternalLink } from '@tabler/icons-react';
import { PROTECTION_DOCS, protectionView } from './model.js';
import './protection.css';

export const PROTECTION_ICONS = { 'shield-check': ShieldCheck, 'shield-off': ShieldOff, 'shield-question': ShieldQuestion, minus: Minus };

export function ProtectionRow({ protection }) {
  const view = protectionView(protection);
  return <div className="def-row sp-row"><dt>Delete protection</dt><dd><StatusLabel state={view.tone} icon={PROTECTION_ICONS[view.icon]}>{view.label}</StatusLabel></dd></div>;
}

export function ProtectionNote({ protection }) {
  const view = protectionView(protection);
  return <p className="sp-note t-caption">{view.note} <a href={PROTECTION_DOCS} target="_blank" rel="noopener noreferrer">About delete protection<IconExternalLink size={14} stroke={2} aria-hidden="true" /></a></p>;
}
