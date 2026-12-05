import React, { useEffect, useRef } from 'react';
import './notifications.css';

export function Sheet({ title, onClose, children }) {
  const box = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    box.current?.querySelector('button,[tabindex]')?.focus();
    const key = event => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus?.(); };
  }, []);
  function trap(event) {
    if (event.key !== 'Tab') return;
    const items = [...box.current.querySelectorAll('button,input,a[href],select,textarea,[tabindex]')]
      .filter(element => !element.disabled && element.tabIndex >= 0 && element.offsetParent !== null);
    if (!items.length) { event.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !box.current.contains(active))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (active === last || !box.current.contains(active))) { event.preventDefault(); first.focus(); }
  }
  return <div className="nc-sheet-wrap" onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="nc-sheet" role="dialog" aria-modal="true" aria-label={title} ref={box} onKeyDown={trap}>
      <h2>{title}</h2>
      {children}
    </section>
  </div>;
}

export function Choices({ label, value, options, onChange }) {
  return <div role="radiogroup" aria-label={label} className="nc-choices">
    {options.map(([id, text, extra]) => <button key={id} type="button" role="radio" aria-checked={value === id} className="nc-choice" onClick={() => onChange(id)}>
      <span>{text}</span>{extra ? <span className="nc-muted">{extra}</span> : null}{value === id ? <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg> : <i />}
    </button>)}
  </div>;
}
