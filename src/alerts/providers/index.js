import telegram from './telegram.js';
import email from './email.js';
import whatsapp from './whatsapp.js';
import discord from './discord.js';
import slack from './slack.js';
import teams from './teams.js';
import googlechat from './googlechat.js';
import mattermost from './mattermost.js';
import ntfy from './ntfy.js';
import gotify from './gotify.js';
import pushover from './pushover.js';
import matrix from './matrix.js';
import webhook from './webhook.js';

export const providers = Object.freeze({ telegram, email, whatsapp, discord, slack, teams, googlechat, mattermost, ntfy, gotify, pushover, matrix, webhook });
export const providerIds = Object.freeze(Object.keys(providers));
export const provider = id => (typeof id === 'string' && Object.hasOwn(providers, id) ? providers[id] : null);
const sealedKeys = item => item.fields.filter(field => field.secret || field.sealed).map(field => field.key);
export function split(id, values) {
  const sealed = new Set(sealedKeys(provider(id))), secret = {}, settings = {};
  for (const [key, value] of Object.entries(values ?? {})) (sealed.has(key) ? secret : settings)[key] = value;
  return { secret, settings };
}
export function sealedView(id, secret) {
  const item = provider(id); if (item.view) return item.view(secret);
  return Object.fromEntries(item.fields.filter(field => field.secret).map(field => [`${field.key}Set`, Boolean(secret?.[field.key])]));
}
export const providerList = () => Object.values(providers).map(({ id, label, icon, group, fields, testNote, adminOnly, destination, host }) => ({ id, label, icon, group, fields: fields.map(field => ({ ...field })), destination: [...destination], host: [...host], ...(testNote ? { testNote } : {}), ...(adminOnly ? { adminOnly: true } : {}) }));
