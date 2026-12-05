import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parts, plainText, cut, htmlEscape, noMention, serverUrl, failure, field, freeze } from './common.js';

const token = z.string().trim().regex(/^[\x21-\x7e]{8,512}$/, 'Paste the access token exactly as your Matrix client shows it.');
const room = z.string().trim().max(255).refine(value => !/^[#@]/.test(value), 'Use the room ID that starts with !, not the room alias. In Element: Room settings, Advanced.')
  .refine(value => /^![A-Za-z0-9._~=+/-]{1,200}(?::[A-Za-z0-9.[\]:-]{1,100})?$/.test(value), 'Enter the room ID, for example !abc123:matrix.example.org.');

export default freeze({
  id: 'matrix', label: 'Matrix', icon: 'brand-matrix', group: 'common',
  fields: freeze([
    field({ key: 'server', label: 'Homeserver', type: 'url', required: true, help: 'For example https://matrix.example.org. A server on your own network needs "Allow private network" in Connections settings.' }),
    field({ key: 'room', label: 'Room ID', type: 'text', required: true, help: 'Starts with !, from Room settings, Advanced. Invite the bot user to the room first.' }),
    field({ key: 'token', label: 'Access token', type: 'password', secret: true, required: true, help: 'The access token of the account that posts the alerts.' }),
  ]),
  secretSchema: z.object({ token }).strict(),
  settingsSchema: z.object({ server: serverUrl('homeserver address'), room }).strict(),
  destination: freeze(['server', 'room']),
  host: freeze(['server']),
  target: values => ({ hosts: 'user', base: values?.server }),
  format: (message, values) => {
    const { title, where, reason, url } = parts(message);
    const html = [`<b>${htmlEscape(title)}</b>`, where && htmlEscape(where), reason && htmlEscape(reason), url && `<a href="${htmlEscape(url)}">Open job</a>`].filter(Boolean).join('<br>');
    const body = cut(noMention(plainText(message, { link: 'Open the job' })), 8000), formatted = cut(noMention(html), 12000);
    const item = String(message?.id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'docknest';
    const txn = `${item}-${createHash('sha256').update(JSON.stringify([message?.at ?? '', body, formatted])).digest('hex').slice(0, 16)}`;
    return {
      method: 'PUT', path: `/_matrix/client/v3/rooms/${encodeURIComponent(values.room).replace(/!/g, '%21')}/send/m.room.message/${encodeURIComponent(txn)}`, headers: { Authorization: `Bearer ${values.token}` },
      json: { msgtype: 'm.text', body, format: 'org.matrix.custom.html', formatted_body: formatted, 'm.mentions': {} },
    };
  },
  explain: status => failure('Matrix', status, { login: [401], loginText: 'Matrix does not accept this access token.', gone: [403, 404, 410], goneText: 'Matrix could not post to this room. Check the room ID and that the account was invited and joined.', otherText: 'Matrix refused the message.' }),
  unreachable: 'The Matrix server could not be reached.',
});
