import test from 'node:test';
import assert from 'node:assert/strict';
import ssh2 from 'ssh2';
import { generateKeyPairSync } from 'node:crypto';
import { storageConnectionError, storageErrorClass, SFTP_ERROR_CLASSES } from '../src/storage-errors.js';
import { SFTP_CLASSES } from '../web/report/builders.js';
import * as sftp from '../src/storage/sftp.js';
import { generateHostKey } from './sftp-fixture.js';
test('storage diagnostics distinguish connection stages without exposing remote error text',()=>{
 const secret='private fixture password';
 const cases=[ [{level:'client-authentication'}, {}, /authentication failed/], [{}, {hostRejected:true}, /fingerprint does not match/], [{code:'ENOTFOUND'}, {}, /hostname/], [{code:'ECONNREFUSED'}, {}, /refused/], [{level:'client-timeout'}, {}, /timed out/], [{}, {phase:'sftp'}, /authentication succeeded/], [{}, {}, /SSH connection failed/] ];
 for(const [error,context,pattern] of cases){const message=storageConnectionError({...error,message:secret},context);assert.match(message,pattern);assert.ok(!message.includes(secret));}
});
test('storage diagnostics name key, early close and algorithm problems instead of the generic SSH message',()=>{
 const cases=[
  [{message:'Cannot parse privateKey: Encrypted OpenSSH private key detected, but no passphrase given'},'key-encrypted',/passphrase/],
  [{message:'Cannot parse privateKey: Unsupported key format'},'key-invalid',/whole private key file/],
  [{message:'privateKey value does not contain a (valid) private key'},'key-invalid',/not the \.pub file/],
  [{code:'SSH_CLOSED_BEFORE_READY'},'closed',/closed the SSH connection/],
  [{code:'ECONNRESET',level:'client-socket'},'closed',/closed the SSH connection/],
  [{message:'Connection lost before handshake',level:'protocol'},'closed',/closed the SSH connection/],
  [{message:'Handshake failed: no matching key exchange algorithm',level:'handshake'},'ssh-compat',/no SSH algorithm/],
  [{message:'something else'},'other',/failed before SFTP started/]
 ];
 for(const [error,errorClass,pattern] of cases){assert.equal(storageErrorClass(error),errorClass);assert.match(storageConnectionError(error),pattern);assert.ok(SFTP_ERROR_CLASSES.includes(errorClass));}
 assert.equal(storageErrorClass({code:'SSH_CLOSED_BEFORE_READY'},{phase:'sftp'}),'sftp-start');
 assert.equal(storageErrorClass({message:'Cannot parse privateKey: x'},{hostRejected:true}),'host-key-mismatch');
});
test('report builder accepts every storage error class the API returns',()=>{assert.deepEqual(SFTP_CLASSES,[...SFTP_ERROR_CLASSES]);});
const ed25519PublicLine=()=>{const x=Buffer.from(generateKeyPairSync('ed25519').publicKey.export({format:'jwk'}).x,'base64url'),field=value=>{const bytes=Buffer.from(value),length=Buffer.alloc(4);length.writeUInt32BE(bytes.length);return Buffer.concat([length,bytes]);};return 'ssh-ed25519 '+Buffer.concat([field('ssh-ed25519'),field(x)]).toString('base64')+' docknest-test';};
const keyOptions=privateKey=>({host:'127.0.0.1',port:1,username:'fixture',hostKey:'00'.repeat(32),root:'/backups',privateKey});
test('a passphrase-protected, public or mangled storage key is reported as a key problem before any connection',async()=>{
 const encrypted=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs1',format:'pem',cipher:'aes-256-cbc',passphrase:'fixture'},publicKeyEncoding:{type:'spki',format:'pem'}}).privateKey;
 const plain=generateHostKey();
 for(const [key,errorClass] of [[encrypted,'key-encrypted'],[ed25519PublicLine(),'key-invalid'],[plain.replace(/\n/g,' '),'key-invalid']])
  await assert.rejects(sftp.test(keyOptions(key)),error=>error.errorClass===errorClass&&!error.message.includes(key.slice(40,80)));
});
test('a storage server that closes the connection before sign-in finishes is reported instead of hanging',async()=>{
 const server=new ssh2.Server({hostKeys:[generateHostKey()]},client=>{client.on('error',()=>{}).on('authentication',()=>client.end());});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const hostKey=await new Promise((resolve,reject)=>{const probe=new ssh2.Client();probe.on('error',()=>{}).on('close',()=>{});probe.connect({host:'127.0.0.1',port:server.address().port,username:'fixture',password:'x',hostHash:'sha256',hostVerifier:hash=>{resolve(hash);return false;}});setTimeout(()=>reject(new Error('no host key')),5000);});
  const started=Date.now();
  await assert.rejects(sftp.test({...keyOptions(generateHostKey()),port:server.address().port,hostKey}),error=>error.errorClass==='closed');
  assert.ok(Date.now()-started<10000);
 }finally{server.close();}
});
