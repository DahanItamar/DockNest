import React from 'react';
import { CheckCircle2, CircleX, TriangleAlert, InfoCircle } from '../icons.jsx';
import { SEVERITY_LABEL } from './model.js';

const ICON = { error: CircleX, warning: TriangleAlert, info: InfoCircle, success: CheckCircle2 };
export function SeverityIcon({ severity, size = 20 }) {
  const Icon = ICON[severity] || InfoCircle;
  return <Icon className={'nc-sev nc-sev-' + severity} size={size} stroke={2} aria-hidden="true" />;
}
export function SeverityLabel({ severity }) {
  return <span className={'nc-sev-label nc-sev-' + severity}><SeverityIcon severity={severity} size={16} />{SEVERITY_LABEL[severity] || 'Info'}</span>;
}
