import { claimJob, executeJob } from './engine.js';
import { claimInstall, executeInstall } from './installs.js';
import { claimLaunch } from './launches/claim.js';
import { executeLaunchStep } from './launches/engine.js';
import { holdingJob, holdingServer } from './lane-holds.js';

export const laneWork = holder => ({
  claimJob: () => claimJob(),
  executeJob: holdingJob(executeJob, holder),
  claimInstall: () => claimInstall(),
  executeInstall: holdingServer(executeInstall, install => install.server_id, holder),
  claimLaunch: () => claimLaunch(),
  executeLaunch: holdingServer(executeLaunchStep, step => step.serverId, holder),
});
