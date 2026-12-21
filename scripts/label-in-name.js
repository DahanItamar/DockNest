export const labelViolations=page=>page.evaluate(()=>{
 const norm=value=>value.replace(/\s+/g,' ').trim().toLowerCase();
 const shown=element=>{let text='';for(const node of element.childNodes){if(node.nodeType===3)text+=node.textContent;else if(node.nodeType===1&&node.getAttribute('aria-hidden')!=='true')text+=shown(node)}return text};
 return [...document.querySelectorAll('main button[aria-label],main a[aria-label],main [role="button"][aria-label],main [role="menuitem"][aria-label]')].filter(element=>element.getClientRects().length).map(element=>({label:element.getAttribute('aria-label'),text:norm(shown(element))})).filter(item=>item.text&&!norm(item.label).includes(item.text)).map(item=>`"${item.label}" does not contain its visible text "${item.text}"`);
});
