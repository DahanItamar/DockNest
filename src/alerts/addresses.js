import { BlockList, isIP } from 'node:net';

const refused4 = new BlockList(), private4 = new BlockList(), refused6 = new BlockList(), private6 = new BlockList(), global6 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['198.51.100.0', 24], ['203.0.113.0', 24], ['198.18.0.0', 15], ['192.88.99.0', 24],
  ['100.100.100.200', 32], ['100.100.100.100', 32], ['168.63.129.16', 32],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]) refused4.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]]) private4.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['fd00:ec2::', 32],
  ['2001::', 32], ['2001:2::', 48], ['2001:10::', 28], ['2001:20::', 28], ['2001:db8::', 32], ['3fff::', 20],
]) refused6.addSubnet(address, prefix, 'ipv6');
private6.addSubnet('fc00::', 7, 'ipv6');
global6.addSubnet('2000::', 3, 'ipv6');

export const REFUSED_NAMES = Object.freeze(['localhost', 'metadata', 'metadata.google.internal', 'instance-data', 'instance-data.ec2.internal']);
export const nameRefused = host => { const name = String(host).toLowerCase().replace(/\.$/, ''); return REFUSED_NAMES.includes(name) || name.endsWith('.localhost'); };

function ipv6Words(address) {
  let text = address.toLowerCase();
  const quad = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (quad) { const [a, b, c, d] = quad.slice(1).map(Number); text = `${text.slice(0, quad.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`; }
  const [head, tail] = text.split('::'), words = part => (part ? part.split(':').map(word => parseInt(word, 16)) : []);
  return tail === undefined ? words(head) : [...words(head), ...Array(8 - words(head).length - words(tail).length).fill(0), ...words(tail)];
}
const quadOf = (high, low) => [high >> 8, high & 255, low >> 8, low & 255].join('.');
const zeros = (words, from, to) => words.slice(from, to).every(word => word === 0);

function classify4(address) {
  if (refused4.check(address, 'ipv4')) return 'refused';
  return private4.check(address, 'ipv4') ? 'private' : 'public';
}
function classify6(address) {
  const words = ipv6Words(address);
  if (words.length !== 8) return 'refused';
  if (zeros(words, 0, 5) && words[5] === 0xffff) return classify4(quadOf(words[6], words[7]));
  if (zeros(words, 0, 4) && words[4] === 0xffff && words[5] === 0) return classify4(quadOf(words[6], words[7]));
  if (zeros(words, 0, 6)) return 'refused';
  if (words[0] === 0x64 && words[1] === 0xff9b && zeros(words, 2, 6)) return classify4(quadOf(words[6], words[7]));
  if (words[0] === 0x64 && words[1] === 0xff9b) return 'refused';
  if (words[0] === 0x2002) return classify4(quadOf(words[1], words[2]));
  if (refused6.check(address, 'ipv6')) return 'refused';
  if (private6.check(address, 'ipv6')) return 'private';
  return global6.check(address, 'ipv6') ? 'public' : 'refused';
}
export function canonicalAddress(value) {
  const address = String(value ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(address) !== 6 || address.includes('%')) return isIP(address) === 4 ? address : null;
  const words = ipv6Words(address), mapped = zeros(words, 0, 5) && words[5] === 0xffff || zeros(words, 0, 4) && words[4] === 0xffff && words[5] === 0 || words[0] === 0x64 && words[1] === 0xff9b && zeros(words, 2, 6);
  return mapped ? quadOf(words[6], words[7]) : words.map(word => word.toString(16)).join(':');
}
export function classify(address) {
  if (typeof address !== 'string' || address.includes('%')) return 'refused';
  const family = isIP(address);
  return family === 4 ? classify4(address) : family === 6 ? classify6(address) : 'refused';
}
