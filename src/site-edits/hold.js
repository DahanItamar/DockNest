const HOLDING = "site_edits he WHERE he.result IS NULL AND he.state<>'needs_attention' AND json_extract(he.progress,'$.applyStarted')=1";
export const EDIT_HELD = serverExprs => `EXISTS(SELECT 1 FROM ${HOLDING} AND he.server_id IN (${serverExprs}))`;
export const EDIT_HOLDS = editExpr => `EXISTS(SELECT 1 FROM ${HOLDING} AND he.id=${editExpr})`;
