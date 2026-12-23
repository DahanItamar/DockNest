import {backupStatesFromLists} from '../web/backup-states.js';

export const withBackupStates=state=>({...state,backupStates:{...backupStatesFromLists(state),...state.backupStates}});
