export const deploymentHoldMessage='Deployment verification is in progress. Retry after it completes.';
export const deploymentHeld=database=>!!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get()&&database.prepare("SELECT value FROM settings WHERE key='deployment_hold'").get()?.value==='true';
export function requireNoDeploymentHold(database){if(deploymentHeld(database))throw Object.assign(new Error(deploymentHoldMessage),{status:409});}
