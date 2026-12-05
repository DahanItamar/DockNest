export const DATABASE_ENGINES = Object.freeze([
  { id: 'postgres', onlineCopy: true, label: 'PostgreSQL', check: 'table', releaseEvidence: 'engines' },
  { id: 'mysql', onlineCopy: true, label: 'MySQL', check: 'table', releaseEvidence: 'engines' },
  { id: 'mariadb', onlineCopy: true, label: 'MariaDB', check: 'table', releaseEvidence: 'engines' },
  { id: 'redis', onlineCopy: true, label: 'Redis', check: 'key', releaseEvidence: 'redis' },
  { id: 'mongo', onlineCopy: false, onlineCopyReason: 'has no online copy yet', label: 'MongoDB', check: 'collection', releaseEvidence: 'mongo', testedVersions: Object.freeze(['6.0', '7.0', '8.0']) },
].map(engine => Object.freeze(engine)));

export const ENGINE_IDS = Object.freeze(DATABASE_ENGINES.map(engine => engine.id));
export const SQL_ENGINE_IDS = Object.freeze(DATABASE_ENGINES.filter(engine => engine.check === 'table').map(engine => engine.id));

const byId = new Map(DATABASE_ENGINES.map(engine => [engine.id, engine]));
export const engineLabel = id => byId.get(id)?.label;
export const engineCheckField = id => byId.get(id)?.check;
export const engineTestedVersions = id => byId.get(id)?.testedVersions ?? [];
export const releaseEvidenceIds = kind => DATABASE_ENGINES.filter(engine => engine.releaseEvidence === kind).map(engine => engine.id);

export const engineOnlineCopy = id => byId.get(id)?.onlineCopy === true;
export const engineCapabilities = () => DATABASE_ENGINES.map(engine => ({ id: engine.id, label: engine.label, onlineCopy: engine.onlineCopy === true, ...(engine.onlineCopy ? {} : { reason: engine.onlineCopyReason ?? 'has no online copy yet' }) }));
